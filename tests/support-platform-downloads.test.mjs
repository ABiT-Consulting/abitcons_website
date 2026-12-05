import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, symlinkSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { once } from "node:events";
import { createSupportDownloadCatalog, validateSupportDownloadManifest } from "../server/support-platform-downloads.js";
import { createSupportPlatformService, createSupportPlatformRoutes } from "../server/support-platforms.js";
import { renderSupportPlatformControls, downloadSupportPlatformPackage, saveSupportDownload } from "../src/support-platforms-ui.js";

const ORIGIN = "https://support.abit.ai", APP = "ai.abit.supportportal", SITE = "https://downloads-erp.fixture.test";
const staff = { erpSite: SITE, erpUser: "staff@downloads.test", accountKind: "Staff",
  roles: ["Assignee"], capabilities: ["staff:tasks:read"] };
const client = { erpSite: SITE, erpUser: "client@downloads.test", accountKind: "Client",
  roles: ["Client"], capabilities: ["client:portal"] };
const windows = Buffer.from("MZ-synthetic-release-file-not-a-real-installer");
const apk = Buffer.from("PK\x03\x04-synthetic-release-file-not-a-real-installer");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const entry = (id = "windows-x64", extra = {}) => ({
  id, version: "1.0.0", fileName: id === "android" ? "ABiT-Support-1.0.0.apk" : "ABiT-Support-1.0.0-x64.exe",
  bytes: id === "android" ? apk.length : windows.length, sha256: sha(id === "android" ? apk : windows),
  packageKind: "release", buildId: "123", sourceRevision: "a".repeat(40), configurationSha256: "b".repeat(64),
  signing: id === "android" ? "signed" : "unsigned-internal", notarized: false,
  ...(id === "android" ? { signerSha256: "c".repeat(64) } : {}), ...extra,
});
const manifest = entries => ({ schemaVersion: 1, environment: "PRODUCTION", applicationId: APP, origin: ORIGIN,
  reviewed: true, reviewId: "synthetic-release-fixture", reviewedBy: "automated-fixture",
  entries: entries || [entry(), entry("android")] });
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "support-downloads-")), downloads = join(root, "packages"),
    manifestFile = join(root, "downloads.json");
  mkdirSync(downloads);
  const value = manifest();
  for (const item of value.entries) writeFileSync(join(downloads, item.fileName), item.id === "android" ? apk : windows, { mode: 0o400 });
  writeFileSync(manifestFile, JSON.stringify(value), { mode: 0o400 });
  const options = { manifestFile, downloadRoot: downloads, expectedOrigin: ORIGIN,
    applicationId: APP, expectedEnvironment: "PRODUCTION" };
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, downloads, manifestFile, options, value, catalog: createSupportDownloadCatalog(options),
    writeManifest(next) { chmodSync(manifestFile, 0o600); writeFileSync(manifestFile, JSON.stringify(next)); chmodSync(manifestFile, 0o400); } };
}

test("download inventory cannot substitute DEV/debug/simulator, another origin, credentials or an unsigned APK", () => {
  assert.equal(validateSupportDownloadManifest(manifest(), { expectedOrigin: ORIGIN, applicationId: APP }).entries.length, 2);
  for (const bad of [
    { environment: "DEV" }, { applicationId: "ai.abit.supportportal.dev" }, { origin: "https://devpulse.abit.ai" },
    { reviewed: false }, { apiKey: "must-not-be-accepted" },
    { entries: [entry("android", { signing: "unsigned-internal", signerSha256: undefined })] },
    { entries: [entry("windows-x64", { fileName: "../outside.exe" })] },
    { entries: [entry("windows-x64", { fileName: "ABiT-Support-DEV.exe" })] },
    { entries: [entry("windows-x64", { packageKind: "simulator" })] },
    { entries: [entry("windows-x64", { bytes: 513 * 1024 * 1024 })] },
    { entries: [entry(), entry()] },
    { entries: [entry("constructor", { fileName: "packageundefined" })] },
    { entries: [entry("__proto__", { fileName: "packageundefined" })] },
  ]) assert.throws(() => validateSupportDownloadManifest({ ...manifest(), ...bad }, { expectedOrigin: ORIGIN, applicationId: APP }));
});

test("catalog verifies exact release bytes independently of PWA and closes tampered/missing packages only", async t => {
  const f = fixture(t), state = await f.catalog.getState();
  assert.equal(state.available, true); assert.equal(state.entries.filter(item => item.available).length, 2);
  const path = join(f.downloads, f.value.entries[0].fileName);
  chmodSync(path, 0o600); writeFileSync(path, Buffer.from("MZ" + "x".repeat(windows.length - 2))); chmodSync(path, 0o400);
  const changed = await f.catalog.getState();
  assert.equal(changed.entries[0].available, false); assert.equal(changed.entries[0].url, null);
  assert.equal(changed.entries[1].available, true);
  await assert.rejects(f.catalog.openDownload("windows-x64"), /checksum/);
  rmSync(join(f.downloads, f.value.entries[1].fileName));
  assert.equal((await f.catalog.getState()).available, false);
});

test("symlink paths, writable release files and unknown download IDs cannot expose another file", async t => {
  const f = fixture(t), path = join(f.downloads, f.value.entries[0].fileName);
  const other = join(f.root, "outside.exe"); renameSync(path, other); symlinkSync(other, path);
  await assert.rejects(f.catalog.openDownload("windows-x64"));
  await assert.rejects(f.catalog.openDownload("../outside"), failure => failure.status === 404);
  await assert.rejects(f.catalog.openDownload("%2e%2e"), failure => failure.status === 404);
  rmSync(path); renameSync(other, path); chmodSync(path, 0o600);
  await assert.rejects(f.catalog.openDownload("windows-x64"), /differs/);
  chmodSync(path, 0o400);
  f.writeManifest({ ...f.value, origin: "https://different.fixture.test" });
  assert.equal((await f.catalog.getState()).reason, "DOWNLOAD_INVENTORY_VERIFICATION_REQUIRED");
});

test("Staff bearer identity is checked for every streamed GET and HEAD; Client/revoked/cross-site access is denied", async t => {
  const f = fixture(t);
  let current = staff, authorizations = 0;
  const service = createSupportPlatformService({ rootDir: f.root, erpSite: SITE,
    expectedEnvironment: "PRODUCTION", expectedOrigin: ORIGIN, applicationId: APP,
    downloadManifestFile: f.manifestFile, downloadRoot: f.downloads,
    authorizeStaff: async request => {
      authorizations++;
      if (request.headers.authorization !== "Bearer synthetic-session") throw Object.assign(new Error("Sign in."), { status: 401 });
      return current;
    } });
  const routes = createSupportPlatformRoutes({ service, sendJson(response, status, value) {
    response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value));
  } });
  const server = createServer((request, response) => {
    void routes(request, response, new URL(request.url, ORIGIN)).then(handled => {
      if (!handled) { response.writeHead(404); response.end(); }
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = "http://127.0.0.1:" + server.address().port;
  const get = (path, method = "GET", authorized = true) => fetch(base + path, { method,
    headers: authorized ? { authorization: "Bearer synthetic-session" } : {} });
  const stateResponse = await get("/api/support/platforms"), state = await stateResponse.json();
  assert.equal(state.available, false); assert.equal(state.downloads.available, true);
  const url = "/api/support/platforms/downloads/windows-x64";
  const file = await get(url);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "application/vnd.microsoft.portable-executable");
  assert.equal(file.headers.get("content-length"), String(windows.length));
  assert.equal(file.headers.get("vary"), "Authorization, Cookie");
  assert.equal(file.headers.get("cache-control"), "private, no-store");
  assert.equal(file.headers.get("content-disposition"), 'attachment; filename="ABiT-Support-1.0.0-x64.exe"');
  assert.equal(file.headers.get("etag"), '"sha256-' + sha(windows) + '"');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), windows);
  const head = await get(url, "HEAD"); assert.equal(head.status, 200); assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await get(url, "GET", false)).status, 401);
  current = client; assert.equal((await get(url)).status, 403);
  current = { ...staff, erpSite: "https://another.fixture.test" }; assert.equal((await get(url)).status, 403);
  current = staff; assert.equal((await get(url, "POST")).status, 405);
  assert.equal(authorizations, 6);
});

function uiState() {
  return { identity: staff, environment: "PRODUCTION", applicationId: APP, available: false,
    downloads: { available: true, origin: ORIGIN, applicationId: APP,
      entries: manifest().entries.map(value => ({ ...value, available: true, url: "/api/support/platforms/downloads/" + value.id })) } };
}
const responseFor = (item, bytes = windows, headers = {}) => new Response(bytes, { headers: {
  "content-type": "application/vnd.microsoft.portable-executable", "content-length": String(item.bytes),
  "content-disposition": 'attachment; filename="' + item.fileName + '"', etag: '"sha256-' + item.sha256 + '"', ...headers } });

test("App Downloads shows verified installers while PWA is unavailable and has no bearerless download anchors", () => {
  const state = uiState(), html = renderSupportPlatformControls({ identity: staff, state });
  assert.match(html, /App Downloads/); assert.match(html, /data-platform-download="windows-x64"/);
  assert.match(html, /data-platform-download="android"/); assert.match(html, /No verified publisher · Internal distribution/);
  assert.match(html, /Signed APK/); assert.match(html, /iPhone &amp; iPad/); assert.match(html, /native iOS IPA is not published/);
  assert.doesNotMatch(html, /href="\/api\/support\/platforms\/downloads/);
  assert.doesNotMatch(html, /data-support-platform-action="install-pwa"/);
  assert.equal(renderSupportPlatformControls({ identity: client, state }), "");
  const mismatched = renderSupportPlatformControls({ identity: staff, state: { ...state, identity: { ...staff, erpUser: "other@test" } } });
  assert.doesNotMatch(mismatched, /data-platform-download=/);
});

test("binary helper uses the authenticated callback and verifies headers, bytes and SHA before offering a file", async () => {
  const state = uiState(), item = state.downloads.entries[0], downloads = [], requests = [];
  const result = await downloadSupportPlatformPackage({ identity: staff, state, id: item.id, crypto: webcrypto,
    fetchPackage: async path => { requests.push(path); return responseFor(item); },
    onDownload: (blob, name) => downloads.push({ blob, name }) });
  assert.deepEqual(requests, [item.url]); assert.equal(result.downloaded, true);
  assert.equal(result.installedWorkflowVerified, false); assert.equal(downloads[0].name, item.fileName);
  assert.deepEqual(Buffer.from(await downloads[0].blob.arrayBuffer()), windows);
  for (const response of [
    responseFor(item, windows, { "content-type": "text/html" }),
    responseFor(item, windows, { etag: '"wrong"' }),
    responseFor(item, windows.subarray(0, -1)),
    responseFor(item, Buffer.alloc(windows.length)),
  ]) await assert.rejects(downloadSupportPlatformPackage({ identity: staff, state, id: item.id, crypto: webcrypto,
    fetchPackage: async () => response, onDownload: () => assert.fail("Unverified binary must not be offered") }));
});

test("download helper cannot bypass changed Staff identity, unavailable entries, another URL or rejected authorization", async () => {
  const state = uiState(), item = state.downloads.entries[0];
  for (const changed of [
    { ...state, identity: client }, { ...state, identity: { ...staff, erpUser: "different@test" } },
    { ...state, downloads: { ...state.downloads, entries: [{ ...item, available: false }] } },
    { ...state, downloads: { ...state.downloads, entries: [{ ...item, url: "https://other.test/file.exe" }] } },
  ]) await assert.rejects(downloadSupportPlatformPackage({ identity: staff, state: changed, id: item.id, crypto: webcrypto,
    fetchPackage: () => assert.fail("Invalid catalog must not trigger a request"), onDownload: () => assert.fail() }));
  await assert.rejects(downloadSupportPlatformPackage({ identity: staff, state, id: item.id, crypto: webcrypto,
    fetchPackage: async () => new Response(JSON.stringify({ error: "Sign in again." }), { status: 401 }),
    onDownload: () => assert.fail() }), failure => failure.status === 401);
  await assert.rejects(downloadSupportPlatformPackage({ identity: staff, state, id: item.id, crypto: webcrypto,
    fetchPackage: async () => responseFor(item), onDownload: () => { throw new Error("Session changed before saving."); } }),
    /Session changed/);
});

function saveBrowser() {
  const value={clicks:[],blobs:[],revoked:[],removed:0,timers:new Map()}, anchor={hidden:false,
    click(){value.clicks.push({href:this.href,download:this.download});},remove(){value.removed++;}};
  const browser={Blob,crypto:webcrypto,document:{body:{append(node){assert.equal(node,anchor);}},createElement(name){assert.equal(name,"a");return anchor;}},
    URL:{createObjectURL(blob){value.blobs.push(blob);return "blob:https://support.fixture/verified";},revokeObjectURL(url){value.revoked.push(url);}},
    setTimeout(fn){value.timers.set(1,fn);return 1;},clearTimeout(id){value.timers.delete(id);}};
  return{value,browser};
}
test("shared browser save verifies checksum and reports requested without inventing filesystem completion",async()=>{
  const {value,browser}=saveBrowser();
  const result=await saveSupportDownload({bytes:windows,mimeType:"application/octet-stream",fileName:"../fixture:download.txt",sha256:sha(windows)},browser);
  assert.equal(result.state,"requested");assert.equal(result.saved,false);assert.equal(value.clicks.length,1);
  assert.equal(value.clicks[0].download,".._fixture_download.txt");
  assert.deepEqual(Buffer.from(await value.blobs[0].arrayBuffer()),windows);
  assert.equal(value.revoked.length,0);value.timers.get(1)();assert.equal(value.revoked.length,1);
});
test("shared save rejects bad hashes and cancellation before any download link is clicked",async()=>{
  const {value,browser}=saveBrowser(), cancellation=new AbortController();
  await assert.rejects(saveSupportDownload({bytes:windows,mimeType:"application/octet-stream",fileName:"fixture.txt",sha256:"0".repeat(64)},browser),/checksum/i);
  cancellation.abort();await assert.rejects(saveSupportDownload({bytes:windows,mimeType:"application/octet-stream",fileName:"fixture.txt",signal:cancellation.signal},browser),{name:"AbortError"});
  assert.equal(value.clicks.length,0);assert.equal(value.blobs.length,0);
});
test("shared save releases its object URL when the current account is cancelled",async()=>{
  const {value,browser}=saveBrowser(), cancellation=new AbortController();
  await saveSupportDownload({bytes:windows,mimeType:"application/octet-stream",fileName:"fixture.txt",signal:cancellation.signal},browser);
  cancellation.abort();assert.equal(value.revoked.length,1);assert.equal(value.timers.size,0);
});
