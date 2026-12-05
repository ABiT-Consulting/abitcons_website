import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSupportDevMutationProvenance } from "../server/support-dev-mutation-policy.js";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir, hostname } from "node:os";
import { reviewSupportTimerIntegration, createExternalDevPulseFactory } from "../server/support-external-devpulse.js";
import { readSupportProductionRuntime } from "../server/support-production-runtime.js";
import { createSupportDevRuntimeLifecycle } from "../server/support-dev-runtime-lifecycle.js";
import { createSupportOperationsController, renderSupportTime, renderSupportAssignments } from "../src/support-operations-ui.js";
import { supportExternalTimeUrl, renderSupportMyTasks } from "../src/support-staff-ui.js";
import { renderSupportInternalTask } from "../src/support-internal-ui.js";

const SITE = "https://erp.abit.ai", SOURCE = "a".repeat(40), DIGEST = "b".repeat(64);
const NOW = Date.UTC(2026, 11, 3, 9), EXPIRES = "2099-01-01T00:00:00Z";
const identity = { environment: "PRODUCTION", applicationId: "ai.abit.supportportal",
  runtimeId: "synthetic-external-runtime", sourceRevision: SOURCE };
const staff = { erpSite: SITE, erpUser: "synthetic-worker@example.test", accountKind: "Staff",
  roles: ["Assignee"], capabilities: ["staff:tasks:read", "staff:time:record", "staff:task:create"] };
const admin = { ...staff, roles: ["Assignee", "Admin"], capabilities: [...staff.capabilities, "admin:manage"] };
const client = { erpSite: SITE, erpUser: "synthetic-client@example.test", accountKind: "Client",
  roles: ["Client"], capabilities: ["client:portal"] };
const publicCapability = { mode: "EXTERNAL_DEVPULSE_EXISTING", origin: "https://devpulse.abit.ai",
  url: "https://devpulse.abit.ai/timelog", available: false, ownedTimeWriters: 0, migrationAccepted: false };
const config = () => ({
  version: 1, ...identity, releaseId: "synthetic-external-release", stateId: "synthetic-external-state",
  artifactDigest: DIGEST, reviewed: true, reviewId: "synthetic-only", reviewedBy: "synthetic-test",
  expiresAt: EXPIRES, publicOrigin: "https://support.abit.ai", bindHost: "127.0.0.1", port: 18190,
  host: { platform: "linux", hostname: hostname(), serviceName: "abit-support-backend-fixture.service" },
  nativeScope: { erpSite: SITE, approvedProjects: [{ projectId: "SYNTHETIC-PROJECT", company: "SYNTHETIC-COMPANY" }],
    allowedOperations: ["INTERNAL_TASK_CREATE", "ASSIGN_ADD"] },
  configurationReferences: {}, deployment: {},
  timerIntegration: { version: 1, ...identity, mode: "EXTERNAL_DEVPULSE_EXISTING", erpSite: SITE,
    origin: "https://devpulse.abit.ai", access: "LINK_ONLY", reviewed: true, reviewId: "synthetic-only",
    reviewedBy: "synthetic-test", evidenceSha256: "c".repeat(64), expiresAt: EXPIRES },
  approval: { releaseId: "synthetic-external-release", sourceRevision: SOURCE, artifactDigest: DIGEST,
    hostname: hostname(), publicOrigin: "https://support.abit.ai", approvedBy: "synthetic-test",
    approvedAt: "2026-12-03T08:00:00Z", rollbackVerified: true,
    acceptanceEvidenceSha256: "d".repeat(64), rollbackEvidenceSha256: "e".repeat(64) },
});

test("external time requires exact reviewed origin, ERP, runtime and current evidence", () => {
  const value = reviewSupportTimerIntegration(config(), { now: () => NOW });
  assert.equal(value.ownsTimerWriter, false);
  assert.equal(value.url, publicCapability.url);
  for (const alter of [
    v => { v.timerIntegration.mode = "EXTERNAL_ANY"; },
    v => { v.timerIntegration.origin = "http://devpulse.abit.ai"; },
    v => { v.timerIntegration.origin = "https://devpulse.abit.ai.evil.test"; },
    v => { v.timerIntegration.origin = "https://devpulse.abit.ai/"; },
    v => { v.timerIntegration.origin = "https://user@devpulse.abit.ai"; },
    v => { v.timerIntegration.erpSite = "https://foreign.test"; },
    v => { v.nativeScope.erpSite = "https://foreign.test"; },
    v => { v.timerIntegration.runtimeId = "other-runtime"; },
    v => { v.timerIntegration.sourceRevision = "f".repeat(40); },
    v => { v.timerIntegration.applicationId = "other-application"; },
    v => { v.environment = "DEV"; },
    v => { v.timerIntegration.reviewed = false; },
    v => { v.timerIntegration.evidenceSha256 = ""; },
    v => { v.timerIntegration.access = "DELEGATED_WRITER"; },
    v => { v.timerIntegration.expiresAt = "2020-01-01T00:00:00Z"; v.expiresAt = v.timerIntegration.expiresAt; },
  ]) {
    const changed = config(); alter(changed);
    assert.throws(() => reviewSupportTimerIntegration(changed, { now: () => NOW }),
      { code: "SUPPORT_EXTERNAL_TIME_REVIEW_REQUIRED" });
  }
});

test("external mode rejects every local timer reference and native time-write hybrid", () => {
  for (const alter of [
    v => { v.configurationReferences.timerConfigurationFile = "/must-not-open/ledger.json"; },
    v => { v.configurationReferences.legacyTimeReadConfigurationFile = "/must-not-open/legacy.json"; },
    v => { v.deployment.ledgerRoot = "/must-not-access/ledger"; },
    v => { v.deployment.ledgerRoot = null; },
    v => { v.nativeScope.allowedOperations.push("DRAFT_TIME_CREATE"); },
  ]) {
    const changed = config(); alter(changed);
    assert.throws(() => reviewSupportTimerIntegration(changed, { now: () => NOW }), /cannot own or read/);
  }
  const previous = config(); delete previous.timerIntegration;
  assert.deepEqual(reviewSupportTimerIntegration(previous), { mode: "PRODUCTION_HANDOFF", ownsTimerWriter: true });
});

test("external capability creates no writer/provider/session and preserves honest zero-writer shutdown", () => {
  let currentChecks = 0, providerReads = 0;
  const integration = reviewSupportTimerIntegration(config(), { now: () => NOW });
  const factory = createExternalDevPulseFactory(integration, { runtimeIdentity: identity,
    assertCurrent: () => { currentChecks++; } });
  const timer = factory({ erpSite: SITE, providers: new Proxy({}, { get() { providerReads++; throw Error("No provider access"); } }) });
  assert.equal(timer.available, false);
  assert.equal(timer.supportsIdempotency, false);
  assert.equal(timer.start, undefined);
  assert.equal(timer.stop, undefined);
  assert.equal(timer.freezeAssignment, undefined);
  assert.deepEqual(timer.externalTimeTracking(), publicCapability);
  assert.equal(providerReads, 0);
  assert.equal(currentChecks, 2);
  const receipt = timer.quiesce({ reason: "SHUTDOWN" });
  assert.equal(receipt.verified, true);
  assert.equal(receipt.admissionClosed, true);
  assert.equal(receipt.ownedTimeWriters, 0);
  assert.equal(receipt.nativeWrites, 0);
  assert.equal(receipt.timeLedgerAccess, false);
  assert.equal(receipt.externalServiceTouched, false);
  assert.equal(receipt.previousWriterFenced, undefined);
  assert.equal(receipt.remainingRunning, undefined);
  assert.strictEqual(timer.quiesce({ reason: "SHUTDOWN" }), receipt);
  assert.throws(() => timer.externalTimeTracking(), /closing/);
  timer.close();
  assert.equal(providerReads, 0);
});

test("unreviewed external claims and cross-site attachment cannot produce a capability", () => {
  const integration = reviewSupportTimerIntegration(config(), { now: () => NOW });
  const options = { runtimeIdentity: identity, assertCurrent() {} };
  assert.throws(() => createExternalDevPulseFactory({ ...integration }, options), /not bound/);
  assert.throws(() => createExternalDevPulseFactory(integration, {
    ...options, runtimeIdentity: { ...identity, runtimeId: "wrong-runtime" } }), /not bound/);
  const factory = createExternalDevPulseFactory(integration, options);
  assert.throws(() => factory({ erpSite: "https://foreign.test" }), /another ERP site/);
});

test("production runtime exposes external ownership truth without requiring or opening a time ledger", t => {
  const root = mkdtempSync(join(tmpdir(), "support-external-runtime-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const release = join(root, "release"), state = join(root, "state"), path = join(root, "runtime.json");
  mkdirSync(release, { mode: 0o700 }); mkdirSync(state, { mode: 0o700 });
  const value = { ...config(), stateRoot: state, initializeEmptyState: true,
    applicationDbPath: join(state, "app.sqlite"), sessionDbPath: join(state, "sessions.sqlite") };
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  const runtime = readSupportProductionRuntime({ rootDir: release, path, devPath: "", now: () => NOW,
    verifyCandidate: () => ({ verified: true, sourceCommit: SOURCE, contentDigest: DIGEST, buildId: "1234" }) });
  assert.equal(runtime.publicIdentity.timerMode, "EXTERNAL_DEVPULSE_EXISTING");
  assert.equal(runtime.publicIdentity.ownsTimerWriter, false);
  assert.equal(runtime.publicIdentity.nativeIntegrationAccepted, false);
  assert.equal(runtime.requiredOwnershipMode, null);
  assert.deepEqual(readdirSync(state), []);
  runtime.initializeState(); runtime.assertCurrent();
  assert.deepEqual(readdirSync(state), [".support-production-state.json"]);
  assert.equal(runtime.checkRequest({ method: "GET", headers: { host: "127.0.0.1:18190" },
    socket: { remoteAddress: "127.0.0.1" } }, "/api/health"), null);
  value.timerIntegration.origin = "https://different.test";
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  assert.throws(() => runtime.assertCurrent(), { code: "SUPPORT_PRODUCTION_ADMISSION_CLOSED" });
});

test("external mode drains Support HTTP work without stopping any external clock", () => {
  const integration = reviewSupportTimerIntegration(config(), { now: () => NOW });
  const timer = createExternalDevPulseFactory(integration, { runtimeIdentity: identity, assertCurrent() {} })({ erpSite: SITE });
  let httpClose, storesClosed = 0, closedReceipt = null;
  const lifecycle = createSupportDevRuntimeLifecycle({
    runtime: { publicIdentity: { mode: "PRODUCTION" }, expiresAtMs: Date.parse(EXPIRES) },
    service: { quiesceRuntime: (reason, deadlineMs) => timer.quiesce({ reason, deadlineMs }),
      taskStatusReadiness: () => ({ verified: true, complete: true, zeroWork: true, pendingRequests: 0, activeFences: 0 }) },
    server: { close(callback) { httpClose = callback; }, closeIdleConnections() {} },
    closeStores() { storesClosed++; timer.close(); }, onClosed(value) { closedReceipt = value; },
    timers: { setTimeout() { return { unref() {} }; }, clearTimeout() {}, setInterval() { throw Error("No blocked hold"); }, clearInterval() {} },
  });
  assert.equal(lifecycle.beginRequest(), true);
  const receipt = lifecycle.stop("SHUTDOWN");
  httpClose();
  assert.equal(storesClosed, 0);
  lifecycle.endRequest();
  assert.equal(storesClosed, 1);
  assert.equal(closedReceipt.ownedTimeWriters, 0);
  assert.strictEqual(closedReceipt, receipt);
});

test("Staff external time UI offers only the fixed link and cannot post timer commands", async () => {
  const requests = [];
  const controller = createSupportOperationsController({ request: async (path, options) => {
    requests.push({ path, options });
    return { ...staff, available: false, complete: false, active: [], history: [], activities: [],
      externalTimeTracking: publicCapability, catalog: { status: "complete", readOnly: false, tasks: [] } };
  } });
  controller.setIdentity(staff, "synthetic-session");
  await controller.loadTime();
  const html = renderSupportTime(controller.getState());
  assert.match(html, /https:\/\/devpulse\.abit\.ai\/timelog/);
  assert.match(html, /In-portal timers are not enabled/);
  assert.doesNotMatch(html, /data-time-start|data-time-shared-start|data-time-manual-save|data-time-action/);
  assert.equal(await controller.startTime({}), null);
  assert.match(controller.getState().error, /authoritative timer/);
  assert.equal(requests.length, 1);
  controller.setIdentity(client, "synthetic-client-session");
  assert.equal(renderSupportTime(controller.getState()), "");
  assert.equal(renderSupportInternalTask({ authorized: false, options: { externalTimeTracking: publicCapability } }), "");
});

test("external URLs cannot be substituted, and Client My Tasks cannot acquire a staff link", () => {
  assert.equal(supportExternalTimeUrl(publicCapability), publicCapability.url);
  for (const change of [{ url: "javascript:alert(1)" }, { url: "https://evil.test/" },
    { origin: "https://evil.test" }, { available: true }, { ownedTimeWriters: 1 }, { migrationAccepted: true }])
    assert.equal(supportExternalTimeUrl({ ...publicCapability, ...change }), "");
  const overview = { ...staff, tasks: [], externalTimeTracking: publicCapability };
  assert.match(renderSupportMyTasks(overview, staff), /Open DevPulse time tracking/);
  assert.doesNotMatch(renderSupportMyTasks({ ...overview, ...client }, client), /Open DevPulse time tracking/);
  assert.doesNotMatch(renderSupportTime({ authorized: true, time: {
    available: false, externalTimeTracking: { ...publicCapability, url: "javascript:alert(1)" } } }), /href=/);
});

test("external assignment controls keep initial assignment visible and disable reassignment", () => {
  const html = renderSupportAssignments({ authorized: true, admin: true, options: {
    writesAvailable: true, reassignmentAvailable: false, assignees: [], tasks: [],
    reassignmentUnavailableReason: "A verified timer handoff is required." },
    assignment: { state: "UNASSIGNED", nativeAssignments: [] } });
  assert.match(html, /<option value="ASSIGN">Approve and Assign/);
  assert.match(html, /<option value="REASSIGN" disabled>/);
  assert.match(html, /verified timer handoff/);
  assert.doesNotMatch(renderSupportAssignments({ authorized: true, admin: false }), /Approve and Assign/);
});


test("B06 production guard admits public cross-site document navigation and retains API/CSRF denials", t => {
  const root = mkdtempSync(join(tmpdir(), "support-production-navigation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const release = join(root, "release"), state = join(root, "state"), path = join(root, "runtime.json");
  mkdirSync(release, { mode: 0o700 }); mkdirSync(state, { mode: 0o700 });
  writeFileSync(path, JSON.stringify({ ...config(), stateRoot: state, initializeEmptyState: true,
    applicationDbPath: join(state, "app.sqlite"), sessionDbPath: join(state, "sessions.sqlite") }), { mode: 0o600 });
  const runtime = readSupportProductionRuntime({ rootDir: release, path, devPath: "", now: () => NOW,
    verifyCandidate: () => ({ verified: true, sourceCommit: SOURCE, contentDigest: DIGEST, buildId: "1234" }) });
  runtime.initializeState();
  const base = { method: "GET", socket: { remoteAddress: "127.0.0.1" }, headers: {
    host: "support.abit.ai", "x-forwarded-proto": "https", "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-user": "?1" } };
  assert.equal(runtime.checkRequest(base, "/"), null);
  assert.equal(runtime.checkRequest(base, "/about-us/"), null);
  for (const path of ["/api/support/overview", "/%2561pi/support/overview", "/server/index.js", "/private.php"]) {
    assert.equal(runtime.checkRequest(base, path)?.status, 403, path);
  }
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(runtime.checkRequest({ ...base, method }, "/")?.status, 403);
    assert.equal(runtime.checkRequest({ ...base, method, headers: { ...base.headers, origin: "https://support.abit.ai" } }, "/")?.status, 403);
  }
  for (const headers of [{ "sec-fetch-dest": "iframe" }, { "sec-fetch-mode": "cors" },
    { origin: "https://foreign.test" }]) {
    assert.equal(runtime.checkRequest({ ...base, headers: { ...base.headers, ...headers } }, "/")?.status, 403);
  }
  assert.equal(runtime.checkRequest({ ...base, headers: { ...base.headers, "sec-fetch-site": "same-origin",
    origin: "https://support.abit.ai" } }, "/api/support/overview"), null);
});

test("Production Task status admits only the reviewed operation, exact native payload and current project/runtime", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE support_internal_create_requests(erp_site TEXT,creator TEXT,request_id TEXT,payload_hash TEXT," +
    "payload_json TEXT,company TEXT,task_id TEXT,creation_status TEXT)");
  const prepare = includeStatus => {
    const root = mkdtempSync(join(tmpdir(), "support-production-status-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const release = join(root, "release"), state = join(root, "state"), path = join(root, "runtime.json");
    mkdirSync(release, { mode: 0o700 }); mkdirSync(state, { mode: 0o700 });
    const value = { ...config(), stateRoot: state, initializeEmptyState: true,
      applicationDbPath: join(state, "app.sqlite"), sessionDbPath: join(state, "sessions.sqlite") };
    if (includeStatus) value.nativeScope.allowedOperations.push("TASK_STATUS_UPDATE");
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    const runtime = readSupportProductionRuntime({ rootDir: release, path, devPath: "", now: () => NOW,
      verifyCandidate: () => ({ verified: true, sourceCommit: SOURCE, contentDigest: DIGEST, buildId: "1234" }) });
    runtime.initializeState();
    return { runtime, value, path };
  };
  const event = ({ runtimeIdentity = identity, site = SITE, project = "SYNTHETIC-PROJECT",
    company = "SYNTHETIC-COMPANY", bodyPatch = {} } = {}) => {
    const mint = createSupportDevMutationProvenance({ db, erpSite: site, runtimeIdentity });
    const statusIntent = { status: "Working", expectedStatus: "Open", expectedModified: "2026-12-05 12:14:32.123456" };
    const body = { status: statusIntent.status, modified: statusIntent.expectedModified, ...bodyPatch };
    const method = "PUT", path = "/api/resource/Task/SYNTHETIC-TASK";
    const provenance = mint({ operation: "TASK_STATUS_UPDATE", actorUserId: staff.erpUser, company,
      projectIds: [project], taskRefs: [{ taskId: "SYNTHETIC-TASK", projectId: project }],
      targetUserIds: [staff.erpUser], relatedUserIds: [], requestId: "21ed52a4-6a38-4c2b-8e34-7a9eed6793ba",
      statusIntent, body, method, path });
    return { method, path, body, provenance };
  };
  const existing = prepare(false);
  assert.throws(() => existing.runtime.assertNativeMutationAdmission(event()),
    { code: "SUPPORT_PRODUCTION_MUTATION_DENIED" }, "Adding code cannot silently expand a private runtime review");
  const approved = prepare(true);
  assert.equal(approved.runtime.assertNativeMutationAdmission(event()).operation, "TASK_STATUS_UPDATE");
  for (const patch of [{ project: "FOREIGN-PROJECT" }, { company: "FOREIGN-COMPANY" },
    { site: "https://foreign.fixture.test" }, { runtimeIdentity: { ...identity, sourceRevision: "f".repeat(40) } },
    { runtimeIdentity: { ...identity, runtimeId: "foreign-runtime" } }]) {
    assert.throws(() => approved.runtime.assertNativeMutationAdmission(event(patch)),
      { code: "SUPPORT_PRODUCTION_MUTATION_DENIED" });
  }
  for (const bodyPatch of [{ modified: "2026-12-05 12:14:33.123456" }, { status: "Completed" },
    { project: "FOREIGN-PROJECT" }, { assigned_to: "foreign@example.test" }]) {
    assert.throws(() => approved.runtime.assertNativeMutationAdmission(event({ bodyPatch })),
      { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  }
  assert.throws(() => approved.runtime.assertNativeMutationAdmission({ ...event(), stopping: true }),
    { code: "SUPPORT_PRODUCTION_ADMISSION_CLOSED" });
  approved.value.nativeScope.allowedOperations = ["INTERNAL_TASK_CREATE"];
  writeFileSync(approved.path, JSON.stringify(approved.value), { mode: 0o600 });
  assert.throws(() => approved.runtime.assertNativeMutationAdmission(event()),
    { code: "SUPPORT_PRODUCTION_ADMISSION_CLOSED" });
});
