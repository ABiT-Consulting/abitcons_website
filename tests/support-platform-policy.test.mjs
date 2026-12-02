import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
import vm from "node:vm";
import { prepareDevConfiguration } from "../platforms/support-dev/scripts/prepare-config.mjs";
import { installSupportDevPwa } from "../platforms/support-dev/pwa/install.mjs";

const require = createRequire(import.meta.url);
const { validateDevConfig, navigationDecision, microphoneRequestAllowed } = require("../platforms/support-dev/runtime-policy.cjs");
const ORIGIN = "https://support-dev.fixture.test";
const configuration = extra => ({ schemaVersion: 1, environment: "DEV", reviewed: true,
  applicationId: "ai.abit.supportportal.dev", origin: ORIGIN, startPath: "/#support-portal", externalOrigins: [], ...extra });

test("platform config requires a reviewed HTTPS DEV target and distinct candidate app identity", () => {
  const result = validateDevConfig(configuration());
  assert.equal(result.startUrl, ORIGIN + "/#support-portal");
  assert.equal(result.applicationId, "ai.abit.supportportal.dev");
  assert.equal(Object.isFrozen(result), true);
  for (const bad of [{ reviewed: false }, { environment: "PRODUCTION" }, { applicationId: "ai.abit.devpulse.timelog" },
    { origin: "" }, { schemaVersion: 2 }, { password: "must-not-be-bundled" }, { token: "forbidden" }])
    assert.throws(() => validateDevConfig(configuration(bad)));
});

test("known production targets, origin credentials, paths and noncanonical tricks fail closed", () => {
  for (const origin of [
    "https://support.abit.ai", "https://abitask.abit.ai", "https://devpulse.abit.ai", "https://erp.abit.ai",
    "http://support-dev.fixture.test", "file:///tmp/data", "https://user:password@support-dev.fixture.test",
    ORIGIN + "/api", ORIGIN + "?token=value", ORIGIN + "#route", ORIGIN + ".", ORIGIN + "\\@evil.test",
    " https://support-dev.fixture.test", "https://SUPPORT-DEV.fixture.test", "https://support-dev.fixture.test:443",
  ]) assert.throws(() => validateDevConfig(configuration({ origin })), origin);
});

test("start path cannot switch origin or embed control characters", () => {
  for (const startPath of ["//evil.test", "https://evil.test", "/\\evil.test", "/\nother", "javascript:alert(1)"])
    assert.throws(() => validateDevConfig(configuration({ startPath })), startPath);
  assert.equal(validateDevConfig(configuration({ startPath: "/support-dev/#support-portal" })).startUrl,
    ORIGIN + "/support-dev/#support-portal");
});

test("exact origin navigation rejects userinfo, lookalikes, scheme changes and unapproved ports", () => {
  const c = validateDevConfig(configuration());
  assert.equal(navigationDecision(c, ORIGIN + "/api/support/tasks/1"), "IN_APP");
  for (const url of ["https://support-dev.fixture.test.evil.test", "http://support-dev.fixture.test",
    "https://support-dev.fixture.test:8443", "https://admin@support-dev.fixture.test", "file:///etc/passwd",
    "javascript:alert(1)", "data:text/html,test", ORIGIN + "/\\evil", ORIGIN + "/\nfoo"])
    assert.equal(navigationDecision(c, url, true), "DENY", url);
});

test("external destination requires an explicit reviewed origin and a user action before confirmation", () => {
  const c = validateDevConfig(configuration({ externalOrigins: ["https://erp-dev.fixture.test"] }));
  assert.equal(navigationDecision(c, "https://erp-dev.fixture.test/task/1", false), "DENY");
  assert.equal(navigationDecision(c, "https://erp-dev.fixture.test/task/1", true), "CONFIRM_EXTERNAL");
  assert.equal(navigationDecision(c, "https://erp-dev.fixture.test.evil.test/task/1", true), "DENY");
  assert.throws(() => validateDevConfig(configuration({ externalOrigins: [ORIGIN] })));
  assert.throws(() => validateDevConfig(configuration({ externalOrigins: ["https://erp.abit.ai"] })));
});

test("microphone permission is exact-origin audio-only and tied to user interaction", () => {
  const c = validateDevConfig(configuration()), request = { requestingOrigin: ORIGIN,
    currentUrl: ORIGIN + "/#support-portal", mediaTypes: ["audio"], userInitiated: true };
  assert.equal(microphoneRequestAllowed(c, request), true);
  for (const bad of [{ requestingOrigin: "https://evil.test" }, { currentUrl: "https://evil.test" },
    { mediaTypes: ["video"] }, { mediaTypes: ["audio", "video"] }, { mediaTypes: [] },
    { userInitiated: false }, { mediaTypes: undefined }])
    assert.equal(microphoneRequestAllowed(c, { ...request, ...bad }), false);
});

test("reviewed config generator binds iOS app domain and all native configs without credentials", async t => {
  const dir = await mkdtemp(join(tmpdir(), "support-platform-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const platform of ["desktop", "android", "ios", "pwa"])
    await prepareDevConfiguration({ config: configuration(), platform, targetRoot: dir });
  for (const path of ["desktop/configuration.json", "android/app/src/main/assets/configuration.json", "ios/SupportPortalDev/configuration.json"]) {
    const written = JSON.parse(await readFile(join(dir, path), "utf8"));
    assert.deepEqual(written, configuration());
    assert.equal(validateDevConfig(written).origin, ORIGIN);
  }
  const info = await readFile(join(dir, "ios/SupportPortalDev/Info.plist"), "utf8");
  assert.match(info, /<key>WKAppBoundDomains<\/key><array><string>support-dev\.fixture\.test<\/string><\/array>/);
  assert.doesNotMatch(info, /NSAllowsArbitraryLoads|NSExceptionDomains/);
  const manifest = JSON.parse(await readFile(join(dir, "pwa/manifest.webmanifest"), "utf8"));
  assert.equal(manifest.id, "/support-dev"); assert.equal(manifest.start_url, "/#support-portal");
  const copiedPolicy = await readFile(join(dir, "desktop/runtime-policy.cjs"), "utf8");
  assert.equal(copiedPolicy, await readFile(new URL("../platforms/support-dev/runtime-policy.cjs", import.meta.url), "utf8"));
});

test("generator does not create a production fallback or silently retarget a native package", async t => {
  const dir = await mkdtemp(join(tmpdir(), "support-platform-denied-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const bad of [{ reviewed: false }, { origin: "https://support.abit.ai" }, { applicationId: "ai.abit.devpulse.timelog" }])
    await assert.rejects(prepareDevConfiguration({ config: configuration(bad), platform: "ios", targetRoot: dir }));
  await assert.rejects(readFile(join(dir, "ios/SupportPortalDev/configuration.json")));
});

test("PWA installation reuses canonical Staff access and requires explicit same-origin action", async () => {
  const calls = [], browser = { location: { origin: ORIGIN }, navigator: { serviceWorker: {
    getRegistration: async () => undefined,
    register: async (...args) => { calls.push(args); return { scope: ORIGIN + "/" }; },
  } } };
  const identity = { accountKind: "Staff", roles: ["Assignee"], capabilities: ["staff:tasks:read"] };
  const result = await installSupportDevPwa({ configuration: configuration(), identity, browser, userInitiated: true });
  assert.equal(result.registered, true); assert.equal(result.nativeIos, false);
  assert.deepEqual(calls[0], ["/support-dev/sw.js", { scope: "/" }]);
  for (const bad of [
    { userInitiated: false },
    { identity: { accountKind: "Client", roles: ["Client"], capabilities: ["client:portal"] } },
    { identity: { ...identity, roles: ["Assignee", "Admin"] } },
    { configuration: configuration({ origin: "https://other-dev.fixture.test" }) },
  ]) await assert.rejects(installSupportDevPwa({ configuration: configuration(), identity, browser, userInitiated: true, ...bad }));
  assert.equal(calls.length, 1);
});

test("PWA installation never replaces another application service worker", async () => {
  const calls = [], serviceWorker = {
    getRegistration: async () => ({ active: { scriptURL: ORIGIN + "/devpulse/sw.js" } }),
    register: async (...args) => { calls.push(args); return { scope: ORIGIN + "/" }; },
  };
  const options = { configuration: configuration(),
    identity: { accountKind: "Staff", roles: ["Assignee"], capabilities: ["staff:tasks:read"] },
    browser: { location: { origin: ORIGIN }, navigator: { serviceWorker } }, userInitiated: true };
  await assert.rejects(installSupportDevPwa(options), /another application worker/);
  assert.equal(calls.length, 0);
  serviceWorker.getRegistration = async () => ({ active: { scriptURL: ORIGIN + "/support-dev/sw.js" } });
  assert.equal((await installSupportDevPwa(options)).registered, true);
  assert.equal(calls.length, 1);
});

const workerSource = await readFile(new URL("../platforms/support-dev/pwa/sw.js", import.meta.url), "utf8");
const icon = await readFile(new URL("../platforms/support-dev/pwa/icon-192.png", import.meta.url));
function workerFixture() {
  const events = {}, cache = new Map(), state = { fetches: [], puts: [], deleted: [], claims: 0, offline: false,
    bytes: icon, cacheControl: "public, max-age=3600", redirected: false };
  const storage = {
    keys: async () => ["abit-devpulse-timelog-v33", "unrelated-app", "abit-support-portal-dev-static-old", "abit-support-portal-dev-static-v1"],
    delete: async name => { state.deleted.push(name); return true; },
    open: async () => ({
      put: async (request, response) => { state.puts.push(request.url); cache.set(request.url, response); },
      match: async request => cache.get(request.url)?.clone(),
    }),
  };
  const self = { location: { origin: ORIGIN }, crypto: webcrypto, clients: { claim: async () => { state.claims++; } },
    skipWaiting: async () => {}, addEventListener: (name, callback) => { events[name] = callback; } };
  const fetch = async request => {
    state.fetches.push(request.url); if (state.offline) throw new Error("offline");
    const response = new Response(state.bytes, { status: 200, headers: { "cache-control": state.cacheControl } });
    Object.defineProperty(response, "url", { value: request.url });
    Object.defineProperty(response, "redirected", { value: state.redirected });
    return response;
  };
  vm.runInNewContext(workerSource, { self, caches: storage, URL, Response, fetch, Map, Uint8Array });
  const request = async extra => {
    let response;
    events.fetch({ request: { url: ORIGIN + "/support-dev/icon-192.png", method: "GET", mode: "cors", ...extra },
      respondWith: promise => { response = promise; } });
    return response ? await response : undefined;
  };
  return { state, events, request };
}

test("PWA worker never handles authenticated API, mutations, navigation, query variants or other origins", async () => {
  const f = workerFixture();
  for (const input of [
    { url: ORIGIN + "/api/support/overview" }, { url: ORIGIN + "/api/support/tasks/1/files" },
    { method: "POST" }, { mode: "navigate" }, { url: "https://other.test/support-dev/icon-192.png" },
    { url: ORIGIN + "/support-dev/icon-192.png?customer=private" },
  ]) assert.equal(await f.request(input), undefined);
  assert.equal(f.state.fetches.length, 0); assert.equal(f.state.puts.length, 0);
});

test("PWA caches only exact hashed static assets; private or modified responses are excluded", async () => {
  const good = workerFixture();
  assert.equal((await good.request()).status, 200); assert.equal(good.state.puts.length, 1);
  good.state.offline = true;
  assert.equal((await good.request()).status, 200);
  for (const changed of [{ bytes: Buffer.from("private customer response") }, { cacheControl: "private" }, { redirected: true }]) {
    const f = workerFixture(); Object.assign(f.state, changed);
    assert.equal((await f.request()).status, 200); assert.equal(f.state.puts.length, 0);
    f.state.offline = true; assert.equal((await f.request()).status, 0);
  }
});

test("PWA cache cleanup preserves DevPulse and every unrelated application namespace", async () => {
  const f = workerFixture(); let finished;
  f.events.activate({ waitUntil: promise => { finished = promise; } }); await finished;
  assert.deepEqual(f.state.deleted, ["abit-support-portal-dev-static-old"]);
  assert.equal(f.state.claims, 1);
});
