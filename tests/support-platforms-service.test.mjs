import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { createSupportPlatformService, createSupportPlatformRoutes } from "../server/support-platforms.js";
import { renderSupportPlatformControls, createSupportPlatformInstallController } from "../src/support-platforms-ui.js";
import { loadSupportPlatformState } from "../platforms/support-dev/pwa/bootstrap.mjs";

const SITE = "https://platform-erp.fixture.test", ORIGIN = "https://support-dev.fixture.test";
const source = fileURLToPath(new URL("..", import.meta.url));
const staff = { erpSite: SITE, erpUser: "staff@platform.test", accountKind: "Staff",
  roles: ["Assignee"], capabilities: ["staff:tasks:read"] };
const client = { erpSite: SITE, erpUser: "client@platform.test", accountKind: "Client",
  roles: ["Client"], capabilities: ["client:portal"] };
const configuration = { schemaVersion: 1, reviewed: true, environment: "DEV",
  applicationId: "ai.abit.supportportal.dev", origin: ORIGIN, startPath: "/#support-portal", externalOrigins: [] };
function fixture(t, configured = configuration) {
  const directory = mkdtempSync(join(tmpdir(), "support-platform-service-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const assetRoot = join(directory, "pwa"); mkdirSync(assetRoot);
  for (const name of ["sw.js", "icon-192.png", "icon-512.png", "unconfigured.html"])
    copyFileSync(join(source, "platforms/support-dev/pwa", name), join(assetRoot, name));
  // Router fixture only. The real bootstrap is separately compiled by Azure Vite packaging.
  writeFileSync(join(assetRoot, "bootstrap.js"), "export const syntheticRouterFixture = true;\n");
  let current = staff, calls = 0;
  const service = createSupportPlatformService({ rootDir: source, erpSite: SITE, assetRoot,
    configuration: configured, authorizeStaff: async () => { calls++; return current; } });
  const routes = createSupportPlatformRoutes({ service, sendJson(response, status, value) {
    response.status = status; response.value = value;
  } });
  const route = async (path, method = "GET") => {
    const response = { writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(body) { this.body = body; } };
    response.handled = await routes({ method }, response, new URL(path, ORIGIN));
    return response;
  };
  return { service, route, directory, assetRoot, setIdentity(value) { current = value; }, calls: () => calls };
}

test("platform state requires fresh Staff identity, keeps Admin inclusion and denies Client/cross-site access", async t => {
  const f = fixture(t);
  const state = await f.service.getState({});
  assert.equal(state.available, true); assert.equal(state.configuration.origin, ORIGIN);
  assert.equal(Object.isFrozen(state.identity.roles), true);
  f.setIdentity({ ...staff, roles: ["Admin", "Assignee"], capabilities: ["admin:manage", "staff:tasks:read"] });
  assert.equal((await f.service.getState({})).available, true);
  f.setIdentity(client); assert.equal((await f.route("/api/support/platforms")).status, 403);
  f.setIdentity({ ...staff, erpSite: "https://different-erp.fixture.test" });
  assert.equal((await f.route("/api/support/platforms")).status, 403);
  assert.equal(f.calls(), 4);
});

test("missing reviewed config or installed PWA bundle stays explicitly unavailable without invented origin", async t => {
  const disabled = fixture(t, null), state = await disabled.service.getState({});
  assert.equal(state.available, false); assert.equal(state.configuration, null); assert.equal(state.manifestUrl, null);
  assert.equal(state.reason, "REVIEWED_DEV_CONFIGURATION_REQUIRED");
  const manifest = JSON.parse(disabled.service.staticAsset("/support-dev/manifest.webmanifest").body);
  assert.equal(manifest.start_url, "/support-dev/unconfigured.html");
  const missing = fixture(t); rmSync(join(missing.assetRoot, "bootstrap.js"));
  assert.equal((await missing.service.getState({})).reason, "PWA_ARTIFACT_INSTALLATION_REQUIRED");
  assert.equal((await missing.route("/support-dev/bootstrap.js")).status, 503);
  assert.throws(() => createSupportPlatformService({ rootDir: source, erpSite: SITE,
    authorizeStaff: async () => staff, configuration: { ...configuration, origin: "https://support.abit.ai" } }));
  assert.throws(() => createSupportPlatformService({ rootDir: source, erpSite: SITE,
    authorizeStaff: async () => staff, configuration: { ...configuration, apiToken: "forbidden-fixture-key" } }));
});

test("static route serves only exact public PWA assets, rejects path tricks/symlinks and cannot expose configuration files", async t => {
  const f = fixture(t), worker = await f.route("/support-dev/sw.js");
  assert.equal(worker.status, 200); assert.equal(worker.headers["Service-Worker-Allowed"], "/");
  assert.equal(worker.headers["Cache-Control"], "no-store");
  const manifest = await f.route("/support-dev/manifest.webmanifest");
  assert.equal(JSON.parse(manifest.body).start_url, "/#support-portal");
  assert.equal(manifest.headers["Content-Type"], "application/manifest+json; charset=utf-8");
  for (const path of ["/support-dev/configuration.json", "/support-dev/../server/erp-support.js",
    "/support-dev/%2e%2e/private.json", "/support-dev/bootstrap.js/extra"]) {
    assert.equal(f.service.staticAsset(path), null);
  }
  assert.equal((await f.route("/api/support/platforms", "POST")).status, 405);
  assert.equal((await f.route("/unrelated")).handled, false);
  rmSync(join(f.assetRoot, "bootstrap.js"));
  writeFileSync(join(f.directory, "private-fixture.txt"), "must-never-be-exposed");
  symlinkSync(join(f.directory, "private-fixture.txt"), join(f.assetRoot, "bootstrap.js"));
  const denied = await f.route("/support-dev/bootstrap.js");
  assert.equal(denied.status, 503); assert.equal(denied.body, undefined);
});

function browserFixture() {
  const nodes = [], listeners = new Map(), registrations = [];
  const page = { head: { appendChild: node => { nodes.push(node); } },
    createElement: () => ({ rel: "", href: "", remove() { const index = nodes.indexOf(this); if (index >= 0) nodes.splice(index, 1); } }),
    querySelector: () => nodes.find(node => node.rel === "manifest") || null };
  const browser = { location: { origin: ORIGIN }, document: page,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); },
    navigator: { serviceWorker: { getRegistration: async () => undefined,
      register: async (...args) => { registrations.push(args); return { scope: ORIGIN + "/" }; } } } };
  return { page, browser, nodes, listeners, registrations };
}
test("Staff install controls reuse the Client screen boundary and never auto-register a worker", async t => {
  const f = fixture(t), state = await f.service.getState({}), b = browserFixture();
  assert.equal(renderSupportPlatformControls({ identity: client, state }), "");
  assert.match(renderSupportPlatformControls({ identity: staff, state }), /data-support-platform-action="install-pwa"/);
  let refreshes = 0;
  const controller = createSupportPlatformInstallController({ identity: staff, state, browser: b.browser,
    refreshState: async () => { refreshes++; return state; } });
  assert.deepEqual(controller.prepare(), { prepared: true, workerRegistered: false });
  assert.equal(b.nodes.length, 1); assert.equal(b.registrations.length, 0);
  await assert.rejects(controller.install({ userInitiated: false }));
  assert.equal(refreshes, 0);
  const installed = await controller.install({ userInitiated: true });
  assert.equal(installed.installed, false); assert.equal(installed.state, "BROWSER_INSTALL_ACTION_REQUIRED");
  assert.equal(b.registrations.length, 1); assert.equal(refreshes, 1);
  controller.dispose(); assert.equal(b.nodes.length, 0); assert.equal(b.listeners.size, 0);
  await assert.rejects(controller.install({ userInitiated: true }));
});

test("PWA install rechecks current Staff and exact origin before browser registration", async t => {
  const f = fixture(t), state = await f.service.getState({}), b = browserFixture();
  assert.throws(() => createSupportPlatformInstallController({ identity: client, state, browser: b.browser }));
  assert.throws(() => createSupportPlatformInstallController({ identity: staff, state: { ...state,
    configuration: { ...configuration, origin: "https://different-dev.fixture.test" } }, browser: b.browser }));
  const controller = createSupportPlatformInstallController({ identity: staff, state, browser: b.browser,
    refreshState: async () => ({ ...state, identity: client }) });
  controller.prepare();
  await assert.rejects(controller.install({ userInitiated: true }));
  assert.equal(b.registrations.length, 0); controller.dispose();
});

test("PWA prompt acceptance and actual installation observation remain separate from workflow acceptance", async t => {
  const f = fixture(t), state = await f.service.getState({}), b = browserFixture();
  const controller = createSupportPlatformInstallController({ identity: staff, state, browser: b.browser,
    refreshState: async () => state });
  controller.prepare();
  let prevented = false, prompts = 0;
  b.listeners.get("beforeinstallprompt")({ preventDefault() { prevented = true; },
    prompt: async () => { prompts++; }, userChoice: Promise.resolve({ outcome: "accepted" }) });
  const result = await controller.install({ userInitiated: true });
  assert.equal(prevented, true); assert.equal(prompts, 1); assert.equal(result.promptAccepted, true);
  assert.equal(result.installed, false); assert.equal(result.state, "INSTALL_PROMPT_ACCEPTED");
  b.listeners.get("appinstalled")();
  assert.deepEqual(controller.status(), { installed: true, installedWorkflowVerified: false });
  controller.dispose();
});

test("Staff bootstrap preserves another manifest and delegates credentials to existing authenticated fetch", async t => {
  const f = fixture(t), state = await f.service.getState({}), b = browserFixture();
  const other = { rel: "manifest", href: ORIGIN + "/devpulse.webmanifest" }; b.nodes.push(other);
  const controller = createSupportPlatformInstallController({ identity: staff, state, browser: b.browser,
    refreshState: async () => state });
  assert.throws(() => controller.prepare(), /Another application manifest/);
  assert.equal(b.nodes[0], other); assert.equal(b.registrations.length, 0);
  const calls = [];
  assert.equal(await loadSupportPlatformState(async (...args) => { calls.push(args); return state; }), state);
  assert.deepEqual(calls, [["/api/support/platforms", { method: "GET" }]]);
  await assert.rejects(loadSupportPlatformState(null));
});

test("logout during awaited worker registration cannot open an install prompt for the next session", async t => {
  const f = fixture(t), state = await f.service.getState({}), b = browserFixture();
  let entered, release, prompts = 0;
  const registrationStarted = new Promise(resolve => { entered = resolve; });
  const registrationReleased = new Promise(resolve => { release = resolve; });
  b.browser.navigator.serviceWorker.register = async () => {
    entered(); await registrationReleased; return { scope: ORIGIN + "/" };
  };
  const controller = createSupportPlatformInstallController({ identity: staff, state, browser: b.browser,
    refreshState: async () => state });
  controller.prepare();
  b.listeners.get("beforeinstallprompt")({ preventDefault() {},
    prompt: async () => { prompts++; }, userChoice: Promise.resolve({ outcome: "accepted" }) });
  const installation = controller.install({ userInitiated: true });
  await registrationStarted;
  controller.dispose(); release();
  await assert.rejects(installation, /controller was closed/);
  assert.equal(prompts, 0); assert.equal(b.listeners.size, 0); assert.equal(b.nodes.length, 0);
  assert.deepEqual(controller.status(), { installed: false, installedWorkflowVerified: false });
});
