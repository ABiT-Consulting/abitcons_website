import test from "node:test";
import assert from "node:assert/strict";
import {
  createSupportOperationsController, renderSupportAssignments, renderSupportAssignmentDialog, renderSupportTime, supportTimeNeedsRefresh,
  createSupportTaskStatusController, renderSupportTaskStatusDialog, renderSupportTaskStatusRecovery,
} from "../src/support-operations-ui.js";

const SITE = "https://erp.fixture.test";
const USER = "admin@example.test";
const TASK = "TASK-OPERATIONS-1";
const TARGET = "worker@example.test";
const VERSION = "a".repeat(64);
const staff = { accountKind: "Staff", roles: ["Assignee"], erpUser: TARGET, erpSite: SITE,
  capabilities: ["staff:tasks:read", "staff:task:create", "staff:time:record"] };
const admin = { ...staff, erpUser: USER, roles: ["Assignee", "Admin"],
  capabilities: [...staff.capabilities, "admin:manage"] };
const client = { accountKind: "Client", roles: ["Client"], erpUser: "client@example.test", erpSite: SITE,
  capabilities: ["client:portal", "client:task:create"] };
const identityFor = identity => ({ erpUser: identity.erpUser, erpSite: identity.erpSite });
const options = (identity = admin) => ({
  ...identityFor(identity), complete: true, writesAvailable: true,
  tasks: [{ id: TASK, title: "Existing Support ticket", approvalState: "PENDING_REVIEW" }],
  assignees: [{ erpUser: TARGET, fullName: "Eligible Worker" }, { erpUser: USER, fullName: "Admin personal work" }],
});
const assignment = () => ({
  taskId: TASK, version: VERSION, state: "READY", approved: false, assignee: null, nativeAssignments: [],
});
const time = (identity = admin) => ({
  ...identityFor(identity), available: true, active: [], history: [],
  activities: [{ name: "Development" }],
  catalog: { ...identityFor(identity), status: "complete", complete: true, freshness: "fresh", readOnly: false, tasks: [
    { id: TASK, title: "Approved assigned task", canStart: true, application: { id: "APP-1" } },
    { id: "TASK-PENDING", title: "Pending approval task", canStart: false, application: { id: "APP-1" } },
  ] },
});
const started = (identity = admin) => ({
  ...identityFor(identity), verified: true, id: "SESSION-1", taskId: TASK, status: "running", elapsedSeconds: 0, saveState: "NOT_REQUESTED",
});
const verifiedAssignment = (requestId, patch = {}) => ({
  requestId, taskId: TASK, assignee: TARGET, state: "VERIFIED", verified: true,
  nativeToDoId: "TODO-1", eventId: "assignment:event-1", version: "b".repeat(64), ...patch,
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function fixture({ identity = admin, handle, onAccessLost } = {}) {
  const calls = [], changes = [], verified = [];
  let counter = 0;
  const state = { options: options(identity), assignment: assignment(), time: time(identity) };
  const controller = createSupportOperationsController({
    randomId: () => "operations-request-" + (++counter),
    onChange: value => changes.push(value), onVerified: value => verified.push(value), onAccessLost,
    request: async (path, args = {}) => {
      calls.push({ path, ...args });
      if (handle) {
        const result = await handle(path, args, state);
        if (result !== undefined) return result;
      }
      if (path === "/api/support/admin/assignment-options") return structuredClone(state.options);
      if (path === "/api/support/tasks/" + TASK + "/assignment" && !args.method) return structuredClone(state.assignment);
      if (path === "/api/support/time" && !args.method) return structuredClone(state.time);
      if (path.endsWith("/assignment") && args.method === "POST") return verifiedAssignment(args.payload.requestId);
      if (path === "/api/support/time" && args.method === "POST") return started(identity);
      throw new Error("Unexpected fixture request " + path);
    },
  });
  controller.setIdentity(identity, "session-one");
  return { controller, state, calls, changes, verified };
}
async function assignmentReady(extra = {}) {
  const f = fixture(extra);
  await f.controller.loadAssignments();
  await f.controller.selectTask(TASK);
  return f;
}
async function timeReady(extra = {}) {
  const f = fixture(extra);
  await f.controller.loadTime();
  return f;
}
const startInput = () => ({ taskId: TASK, activity: "Development", description: "Authorized work" });

test("Client and inconsistent identities cannot render or call staff operations", async () => {
  const f = fixture();
  for (const identity of [client, { ...client, isSupportAdmin: true }, null,
    { ...admin, roles: ["Admin"] }, { ...staff, capabilities: ["staff:tasks:read", "admin:manage"] }]) {
    assert.equal(f.controller.setIdentity(identity, "session-one"), false);
    assert.equal(renderSupportAssignments(f.controller.getState()), "");
    assert.equal(renderSupportTime(f.controller.getState()), "");
    await assert.rejects(f.controller.loadTime(), /Sign in/);
    await assert.rejects(f.controller.loadAssignments(), /Sign in/);
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.controller.setIdentity(admin, ""), false);
});

test("Admin inherits the staff timer while ordinary Assignee has no approval controls", async () => {
  const ordinary = fixture({ identity: staff });
  assert.equal(ordinary.controller.getState().authorized, true);
  assert.equal(ordinary.controller.getState().admin, false);
  assert.equal(renderSupportAssignments(ordinary.controller.getState()), "");
  await assert.rejects(ordinary.controller.loadAssignments(), /Admin permission/);
  await ordinary.controller.loadTime();
  assert.match(renderSupportTime(ordinary.controller.getState()), /My Time/);
  const f = await assignmentReady();
  await f.controller.loadTime();
  assert.match(renderSupportAssignments(f.controller.getState()), /Approve and Assign/);
  assert.match(renderSupportTime(f.controller.getState()), /My Time/);
});

test("assignment workspace rejects another canonical account, site or incomplete native catalog", async () => {
  for (const patch of [{ erpUser: "other@example.test" }, { erpSite: "https://other.fixture.test" },
    { complete: false }, { assignees: null }]) {
    const f = fixture();
    Object.assign(f.state.options, patch);
    assert.equal(await f.controller.loadAssignments(), null);
    assert.equal(f.controller.getState().options, null);
    assert.match(f.controller.getState().error, /could not be verified/);
  }
});

test("an in-flight assignment workspace cannot cross account or session changes", async () => {
  const pending = deferred();
  const f = fixture({ handle: path => path.endsWith("assignment-options") ? pending.promise : undefined });
  const first = f.controller.loadAssignments();
  f.controller.setIdentity({ ...admin, erpUser: "other@example.test" }, "session-two");
  pending.resolve(options(admin));
  assert.equal(await first, null);
  assert.equal(f.controller.getState().options, null);
  assert.equal(f.controller.getState().error, "");
  assert.equal(f.controller.getState().busy, false);
});

test("assignment success requires exact task, recipient, ToDo, event and command proof", async () => {
  for (const patch of [
    { verified: false }, { state: "PENDING" }, { taskId: "TASK-OTHER" }, { assignee: "other@example.test" },
    { nativeToDoId: "" }, { eventId: "" }, { requestId: "unrelated-request" }, { version: "" },
  ]) {
    const f = await assignmentReady({ handle: (path, args) => path.endsWith("/assignment") && args.method
      ? verifiedAssignment(args.payload.requestId, patch) : undefined });
    assert.equal(await f.controller.assign({ assignee: TARGET }), null);
    assert.equal(f.verified.length, 0);
    assert.equal(f.controller.getState().assignmentCommand.state, "PENDING");
    assert.doesNotMatch(f.controller.getState().notice, /Assignment verified/);
  }
});

test("native writes remain unavailable until the environment exposes an authorized adapter", async () => {
  const f = await assignmentReady();
  f.state.options.writesAvailable = false;
  await f.controller.loadAssignments();
  const before = f.calls.length;
  assert.equal(await f.controller.assign({ assignee: TARGET }), null);
  assert.equal(f.calls.length, before);
  assert.match(renderSupportAssignments(f.controller.getState()), /Native assignment is not enabled/);
});

test("pending native assignment preserves its request and reconciliation cannot resend the command", async () => {
  let requestId, ready = false;
  const f = await assignmentReady({ handle: (path, args) => {
    if (path.endsWith("/assignment") && args.method === "POST") {
      requestId = args.payload.requestId;
      throw Object.assign(new Error("Pending exact native readback"), { status: 503,
        assignment: { requestId, state: "PENDING", verified: false, taskId: TASK } });
    }
    if (path.includes("/assignment-requests/")) {
      if (!ready) throw Object.assign(new Error("Still pending"), { status: 503 });
      return verifiedAssignment(requestId);
    }
  } });
  await f.controller.assign({ assignee: TARGET });
  assert.equal(f.controller.getState().assignmentCommand.payload.requestId, requestId);
  assert.match(renderSupportAssignments(f.controller.getState()), /Assignment pending verification/);
  await f.controller.reconcileAssignment();
  assert.equal(f.verified.length, 0);
  assert.equal(f.calls.filter(row => row.method === "POST").length, 1);
  await f.controller.selectTask("TASK-DIFFERENT");
  assert.match(f.controller.getState().error, /Reconcile the existing assignment/);
  ready = true;
  assert.equal((await f.controller.reconcileAssignment()).verified, true);
  assert.equal(f.verified.length, 1);
  assert.equal(f.calls.filter(row => row.method === "POST").length, 1);
  assert.equal(f.controller.getState().assignmentCommand.state, "VERIFIED");
});

test("stale version rejection clears only the unaccepted command and requires a fresh native read", async () => {
  const f = await assignmentReady({ handle: (path, args) => {
    if (path.endsWith("/assignment") && args.method) throw Object.assign(new Error("Refresh native version"), { status: 409 });
  } });
  await f.controller.assign({ assignee: TARGET });
  assert.equal(f.controller.getState().assignmentCommand, null);
  assert.equal(f.controller.getState().assignment, null);
  assert.equal(f.verified.length, 0);
  const before = f.calls.length;
  await f.controller.assign({ assignee: TARGET });
  assert.equal(f.calls.length, before);
});

test("unknown assignee and missing reassignment reason are rejected before a native command", async () => {
  const f = await assignmentReady(), before = f.calls.length;
  await f.controller.assign({ assignee: "unknown@example.test" });
  assert.match(f.controller.getState().error, /eligible current Assignee/);
  await f.controller.assign({ assignee: TARGET, action: "REASSIGN", reason: "" });
  assert.match(f.controller.getState().error, /reason/);
  assert.equal(f.calls.length, before);
});

test("a verified assignment arriving after a role change cannot produce a notice or callback", async () => {
  const response = deferred();
  let originalRequest;
  const f = await assignmentReady({ handle: (path, args) => {
    if (path.endsWith("/assignment") && args.method) {
      originalRequest = args.payload.requestId;
      return response.promise;
    }
  } });
  const running = f.controller.assign({ assignee: TARGET });
  f.controller.setIdentity(staff, "session-two");
  response.resolve(verifiedAssignment(originalRequest));
  assert.equal(await running, null);
  assert.equal(f.verified.length, 0);
  assert.equal(f.controller.getState().assignmentCommand, null);
  assert.equal(f.controller.getState().notice, "");
});

test("only an approved task from the complete current catalog can start", async () => {
  for (const patch of [
    { available: false }, { catalog: { ...time().catalog, status: "incomplete" } },
    { catalog: { ...time().catalog, readOnly: true } },
  ]) {
    const f = await timeReady();
    Object.assign(f.state.time, patch);
    await f.controller.loadTime();
    const before = f.calls.length;
    await f.controller.startTime(startInput());
    assert.equal(f.calls.length, before);
  }
  const f = await timeReady(), before = f.calls.length;
  await f.controller.startTime({ ...startInput(), taskId: "TASK-PENDING" });
  assert.equal(f.calls.length, before);
  assert.match(f.controller.getState().error, /approved, currently assigned/);
  assert.doesNotMatch(renderSupportTime(f.controller.getState()), /value="TASK-PENDING"/);
});

test("uncertain Start retries keep one request ID and reject changed task or description", async () => {
  let attempts = 0;
  const f = await timeReady({ handle: (path, args) => {
    if (path === "/api/support/time" && args.method === "POST" && ++attempts === 1) {
      throw Object.assign(new Error("Native timer acknowledgement uncertain"), { status: 503 });
    }
  } });
  assert.equal(await f.controller.startTime(startInput()), null);
  const saved = f.controller.getState().startCommand;
  assert.ok(saved.requestId);
  const before = f.calls.length;
  await f.controller.startTime({ ...startInput(), description: "Changed details" });
  assert.equal(f.calls.length, before);
  assert.match(f.controller.getState().error, /Reconcile the existing timer Start/);
  const result = await f.controller.startTime(startInput());
  assert.equal(result.status, "running");
  const posts = f.calls.filter(row => row.path === "/api/support/time" && row.method === "POST");
  assert.equal(posts.length, 2);
  assert.equal(posts[0].payload.requestId, posts[1].payload.requestId);
  assert.equal(f.controller.getState().startCommand, null);
});

test("Start rejects mismatched native identity, task or session state without discarding the request", async () => {
  for (const patch of [
    { erpUser: "other@example.test" }, { erpSite: "https://other.fixture.test" },
    { taskId: "TASK-OTHER" }, { id: "" }, { status: "completed" }, { verified: false },
  ]) {
    const f = await timeReady({ handle: (path, args) => path === "/api/support/time" && args.method
      ? { ...started(), ...patch } : undefined });
    assert.equal(await f.controller.startTime(startInput()), null);
    assert.ok(f.controller.getState().startCommand);
    assert.equal(f.controller.getState().time.active.length, 0);
    assert.equal(f.verified.length, 0);
  }
});

test("timer responses for an old session cannot populate another user's time", async () => {
  const response = deferred();
  const f = await timeReady({ handle: (path, args) => path === "/api/support/time" && args.method ? response.promise : undefined });
  const running = f.controller.startTime(startInput());
  f.controller.setIdentity(staff, "session-worker");
  response.resolve(started(admin));
  assert.equal(await running, null);
  assert.equal(f.controller.getState().time, null);
  assert.equal(f.controller.getState().notice, "");
});

test("Stop never claims ERP success without exact completed and verified save evidence", async () => {
  for (const patch of [{ verified: false }, { saveState: "PENDING" }, { timesheet: "" }]) {
    const f = await timeReady({ handle: path => path.endsWith("/stop")
      ? { ...started(), status: "completed", verified: true, saveState: "VERIFIED", timesheet: "TS-1", ...patch } : undefined });
    await f.controller.startTime(startInput());
    assert.equal(await f.controller.timerAction("SESSION-1", "stop"), null);
    assert.match(f.controller.getState().error, /ERP time has not been verified/);
    assert.equal(f.verified.length, 0);
    assert.equal(f.controller.getState().time.active[0].id, "SESSION-1");
    assert.equal(f.controller.getState().time.history.length, 0);
  }
});

test("verified Draft non-billable Stop moves the exact session into history once", async () => {
  const result = { ...started(), status: "completed", elapsedSeconds: 123,
    verified: true, saveState: "VERIFIED", timesheet: "TS-EXACT-1" };
  const f = await timeReady({ handle: path => path.endsWith("/stop") ? result : undefined });
  await f.controller.startTime(startInput());
  assert.deepEqual(await f.controller.timerAction("SESSION-1", "stop"), result);
  assert.equal(f.controller.getState().time.active.length, 0);
  assert.equal(f.controller.getState().time.history.length, 1);
  assert.equal(f.verified.length, 1);
  assert.match(f.controller.getState().notice, /Draft non-billable ERP time verified: TS-EXACT-1/);
});

test("Needs Review retains elapsed evidence and presents pending ERP confirmation", async () => {
  const f = await timeReady({ handle: path => path.endsWith("/stop")
    ? { ...started(), status: "needs_review", elapsedSeconds: 321, saveState: "UNCERTAIN", verified: false } : undefined });
  await f.controller.startTime(startInput());
  await f.controller.timerAction("SESSION-1", "stop");
  assert.equal(f.controller.getState().time.active[0].elapsedSeconds, 321);
  assert.match(f.controller.getState().notice, /Native ERP confirmation is pending/);
  assert.equal(f.verified.length, 0);
  assert.match(renderSupportTime(f.controller.getState()), /Verify ERP result/);
});

test("wrong timer ID and unsupported actions cannot call or overwrite a known session", async () => {
  const f = await timeReady();
  await f.controller.startTime(startInput());
  const before = f.calls.length;
  await f.controller.timerAction("UNRELATED-SESSION", "stop");
  await f.controller.timerAction("SESSION-1", "submit-and-bill");
  assert.equal(f.calls.length, before);
  assert.equal(f.controller.getState().time.active[0].id, "SESSION-1");
});

test("401 and 403 request failures invoke access-loss handling without verified success", async () => {
  const failures = [];
  for (const status of [401, 403]) {
    const f = await assignmentReady({ onAccessLost: error => failures.push(error.status),
      handle: (path, args) => {
        if (path.endsWith("/assignment") && args.method) throw Object.assign(new Error("Current permission revoked"), { status });
      } });
    await f.controller.assign({ assignee: TARGET });
    assert.equal(f.verified.length, 0);
  }
  assert.deepEqual(failures, [401, 403]);
});

test("assignment and timer renderers escape user-controlled text and attributes", async () => {
  const f = await assignmentReady();
  const malicious = '<img src=x onerror="alert(1)">';
  const data = f.controller.getState();
  data.error = malicious;
  data.notice = "<script>alert(1)</script>";
  data.taskId = malicious;
  data.options.tasks[0] = { id: malicious, title: malicious, approvalState: malicious };
  data.options.assignees[0] = { erpUser: malicious, fullName: malicious };
  data.assignment.nativeAssignments = [{ id: malicious, assignee: malicious }];
  const html = renderSupportAssignments(data);
  assert.doesNotMatch(html, /<img|<script>/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&quot;/);
  const state = { ...data, time: time() };
  state.time.active = [{ ...started(), id: malicious, taskId: malicious, timesheet: malicious, saveState: malicious }];
  state.time.activities = [{ name: malicious }];
  state.time.catalog.tasks[0].title = malicious;
  const timerHtml = renderSupportTime(state);
  assert.doesNotMatch(timerHtml, /<img|<script>/);
  assert.match(timerHtml, /&lt;img/);
});

const handoff = { requestId: "assignment-handoff-ui", taskId: TASK, boundaryMs: 1770000000000,
  receiptId: "assignment-time:fixture", verified: true, requiresReview: false };

test("single and independent frozen handoff intervals retain Stop but never render Resume", () => {
  for (const mode of ["SINGLE", "INDEPENDENT"]) {
    const state = { authorized: true, time: time() };
    state.time.active = [{ ...started(), mode, status: "paused", elapsedSeconds: 65, assignmentBoundary: handoff }];
    let html = renderSupportTime(state);
    assert.doesNotMatch(html, /data-time-action="resume"/);
    assert.match(html, /data-time-action="stop"/);
    assert.match(html, /Choose Stop and save before starting a new session/);
    assert.match(html, /0h 1m 5s/);
    delete state.time.active[0].assignmentBoundary;
    assert.match(renderSupportTime(state), /data-time-action="resume"/);
  }
});

test("shared frozen handoff intervals keep retained time, Stop and pending reconciliation controls", () => {
  const row = { ...started(), mode: "SHARED", requestId: "shared-handoff-ui",
    status: "paused", elapsedSeconds: 65, tasks: [{ taskId: TASK }], assignmentBoundary: handoff };
  const state = { authorized: true, time: { ...time(), multi: { ...identityFor(admin),
    available: true, complete: true, active: [row], history: [] } } };
  let html = renderSupportTime(state);
  assert.doesNotMatch(html, /data-multi-action="resume"/);
  assert.match(html, /data-multi-action="stop"/);
  assert.match(html, /This interval cannot resume/);
  row.status = "needs_review"; row.saveState = "PENDING";
  html = renderSupportTime(state);
  assert.match(html, /data-multi-action="reconcile"/);
  assert.match(html, /data-multi-action="stop"/);
  row.status = "paused"; row.assignmentBoundary = { ...handoff, verified: false, requiresReview: true };
  html = renderSupportTime(state);
  assert.match(html, /Review the assignment boundary before saving/);
  assert.doesNotMatch(html, /data-multi-action="resume"/);
});

test("known single and shared handoff intervals reject direct Resume requests while allowing Stop", async () => {
  for (const shared of [false, true]) {
    const row = { ...started(), status: "paused", elapsedSeconds: 65, assignmentBoundary: handoff,
      ...(shared ? { mode: "SHARED", requestId: "shared-handoff-controller", tasks: [{ taskId: TASK }] } : {}) };
    const f = fixture({ handle: path => path.endsWith("/stop")
      ? { ...row, status: "needs_review", verified: false, saveState: "PENDING" } : undefined });
    if (shared) f.state.time.multi = { ...identityFor(admin), available: true, complete: true, active: [row], history: [] };
    else f.state.time.active = [row];
    await f.controller.loadTime();
    const before = f.calls.length;
    const action = verb => shared ? f.controller.multiAction("SHARED", row.id, verb) : f.controller.timerAction(row.id, verb);
    assert.equal(await action("resume"), null);
    assert.equal(f.calls.length, before);
    assert.match(f.controller.getState().error, /cannot resume/);
    assert.equal((await action("stop")).id, row.id);
    assert.equal(f.calls.filter(call => call.path.endsWith("/stop")).length, 1);
  }
});

const pendingRecovery = (patch = {}) => ({
  requestId: "recovery-request-0001", taskId: TASK, assignee: TARGET, state: "PENDING", verified: false,
  intent: { action: "REASSIGN", expectedVersion: VERSION, reason: "Reviewed handoff", channel: "PORTAL" },
  recovery: { actor: USER, dispatchedStages: ["add"], canResume: false, outcomeSourceAvailable: false,
    originalAssignments: [{ id: "TODO-ORIGINAL", assignee: "previous@example.test" }],
    nativeAssignments: [{ id: "TODO-ORIGINAL", assignee: "previous@example.test" }], nativeReadbackVerified: true,
    timeBoundary: { boundaryMs: 1800000000000, frozenIntervalsRetained: true, oldAssignmentRemainsFenced: true },
    requiredEvidence: ["Exact native result for the original request; final operation journal for cancellation."],
    nextAction: "Ask the authorized ERP operator to verify the original operation before retrying." }, ...patch,
});
async function recoveryReady(receipt = pendingRecovery(), handle) {
  const f = fixture({ handle });
  Object.assign(f.state.assignment, { state: "PENDING", pendingRequestId: receipt.requestId, pendingCommand: receipt });
  await f.controller.loadAssignments();
  await f.controller.selectTask(TASK);
  return f;
}

test("Admin reload restores original pending immutable request and actionable native recovery without a new POST", async () => {
  const f = await recoveryReady();
  const pending = f.controller.getState().assignmentCommand;
  assert.equal(pending.payload.requestId, "recovery-request-0001");
  assert.equal(pending.payload.expectedVersion, VERSION);
  assert.equal(pending.payload.reason, "Reviewed handoff");
  const html = renderSupportAssignments(f.controller.getState());
  assert.match(html, /TODO-ORIGINAL/);
  assert.match(html, /Latest verified open native assignments/);
  assert.match(html, /Automatic cancellation is unavailable/);
  assert.match(html, /original assignment stays fenced/);
  assert.doesNotMatch(html, /data-assignment-resume/);
  const before = f.calls.length;
  await f.controller.resumeAssignment();
  assert.equal(f.calls.length, before);
  assert.match(f.controller.getState().error, /cannot be resent/);
  assert.equal(f.verified.length, 0);
});

test("pending command from another Admin or mismatched task cannot be restored into the current session", async () => {
  for (const receipt of [pendingRecovery({ taskId: "TASK-OTHER" }), pendingRecovery({
    recovery: { ...pendingRecovery().recovery, actor: "other@example.test" } }),
  pendingRecovery({ intent: { ...pendingRecovery().intent, expectedVersion: "invalid" } })]) {
    const f = await recoveryReady(receipt);
    assert.equal(f.controller.getState().assignmentCommand, null);
    assert.match(f.controller.getState().error, /could not be verified for this Admin/);
  }
});

test("another Admin sees the exact recovery owner and cannot start a competing native command", async () => {
  const f = fixture();
  Object.assign(f.state.assignment, { state: "PENDING", pendingRequestId: "foreign-request-0001", recoveryOwner: "owner@example.test" });
  await f.controller.loadAssignments(); await f.controller.selectTask(TASK);
  assert.match(renderSupportAssignments(f.controller.getState()), /original Admin: owner@example.test/);
  const before = f.calls.length;
  await f.controller.assign({ assignee: TARGET });
  assert.equal(f.calls.length, before);
  assert.match(f.controller.getState().error, /original Admin/);
});

test("reconciliation retains latest exact native readback while preserving original immutable request", async () => {
  const receipt = pendingRecovery();
  const latest = { ...receipt, recovery: { ...receipt.recovery, nativeAssignments: [] } };
  const f = await recoveryReady(receipt, path => {
    if (path.includes("/assignment-requests/")) throw Object.assign(new Error("Outcome still pending"), { status: 503, assignment: latest });
  });
  await f.controller.reconcileAssignment();
  assert.deepEqual(f.controller.getState().assignmentCommand.receipt.recovery.nativeAssignments, []);
  assert.equal(f.controller.getState().assignmentCommand.payload.requestId, receipt.requestId);
  assert.equal(f.controller.getState().assignmentCommand.payload.expectedVersion, VERSION);
  assert.equal(f.calls.filter(row => row.method === "POST").length, 0);
  assert.equal(f.verified.length, 0);
});

const cancelledOutcome = (patch = {}) => ({
  requestId: "recovery-request-0001", taskId: TASK, assignee: TARGET, state: "CANCELLED", verified: false,
  outcomeVerified: true, nativeOutcome: "REJECTED", outcomeEvidence: { sourceId: "NATIVE-OUTCOME-1", revision: "revision-1" },
  version: "b".repeat(64), frozenIntervalsRetained: true, oldAssignmentRemainsFenced: true, ...patch,
});

test("verified native rejected outcome unlocks only the local command and requires a fresh task read, never a success notice", async () => {
  const f = await recoveryReady(pendingRecovery(), path => path.includes("/assignment-requests/") ? cancelledOutcome() : undefined);
  const result = await f.controller.reconcileAssignment();
  assert.equal(result.outcomeVerified, true);
  assert.equal(f.controller.getState().assignmentCommand.state, "CANCELLED");
  assert.equal(f.controller.getState().assignment, null);
  assert.match(f.controller.getState().notice, /No assignment success was recorded/);
  assert.match(f.controller.getState().notice, /old assignment fences remain/);
  assert.equal(f.verified.length, 0);
  const before = f.calls.length;
  await f.controller.assign({ assignee: TARGET });
  assert.equal(f.calls.length, before);
  assert.equal(f.calls.filter(row => row.method === "POST").length, 0);
});

test("malformed native cancellation receipt cannot release the pending UI command", async () => {
  for (const patch of [{ verified: true }, { outcomeVerified: false }, { taskId: "OTHER" },
    { requestId: "other-request-0001" }, { assignee: "other@example.test" }, { nativeOutcome: "UNKNOWN" },
    { outcomeEvidence: { sourceId: "", revision: "" } }, { frozenIntervalsRetained: false }]) {
    const f = await recoveryReady(pendingRecovery(), path => path.includes("/assignment-requests/") ? cancelledOutcome(patch) : undefined);
    assert.equal(await f.controller.reconcileAssignment(), null);
    assert.equal(f.controller.getState().assignmentCommand.state, "PENDING");
    assert.equal(f.verified.length, 0);
    assert.match(f.controller.getState().error, /could not be verified/);
  }
});

test("messaging-origin pending request can be read in the portal but never resent as a different channel", async () => {
  const receipt = pendingRecovery();
  receipt.intent.channel = "EMAIL";
  receipt.recovery.dispatchedStages = [];
  const f = await recoveryReady(receipt);
  assert.match(renderSupportAssignments(f.controller.getState()), /Channel: EMAIL/);
  assert.doesNotMatch(renderSupportAssignments(f.controller.getState()), /data-assignment-resume/);
  const before = f.calls.length;
  await f.controller.resumeAssignment();
  assert.equal(f.calls.length, before);
});


test("single and independent failed pre-dispatch Stop retain exact time and retry the same save after refresh", async () => {
  for (const mode of ["SINGLE", "INDEPENDENT"]) {
    const row = { ...started(), mode, requestId: "original-start-request", projectId: "PROJECT-1",
      applicationId: "APP-1", company: "Fixture Company", activity: "Development", serverNow: "2026-12-02T10:00:00Z" };
    const retained = { ...row, verified: false, status: "syncing", elapsedSeconds: 65,
      saveState: "PENDING", serverNow: "2026-12-02T10:01:05Z" };
    const saved = { ...retained, verified: true, status: "completed", saveState: "VERIFIED", timesheet: "TS-RETRY-EXACT" };
    let attempts = 0;
    const f = fixture({ handle: path => {
      if (path.endsWith("/stop")) {
        if (++attempts === 1) throw Object.assign(Error("Pre-dispatch prerequisite unavailable"), { status: 503, timer: retained });
        return saved;
      }
    } });
    f.state.time.active = [row];
    await f.controller.loadTime();
    assert.equal(await f.controller.timerAction(row.id, "stop"), null);
    assert.deepEqual(f.controller.getState().time.active, [retained]);
    assert.equal(f.verified.length, 0);
    assert.match(f.controller.getState().notice, /Save has not been dispatched/);
    assert.match(renderSupportTime(f.controller.getState()), /data-time-action="stop"[^>]*>Retry same save/);
    // Refresh must keep the same durable save reachable after the old clock view is replaced.
    f.state.time.active = [retained];
    await f.controller.loadTime();
    assert.match(renderSupportTime(f.controller.getState()), /Retry same save/);
    assert.deepEqual(await f.controller.timerAction(row.id, "stop"), saved);
    assert.equal(f.controller.getState().time.active.length, 0);
    assert.equal(f.controller.getState().time.history[0].elapsedSeconds, 65);
    assert.equal(f.verified.length, 1);
    const posts = f.calls.filter(call => call.method === "POST");
    assert.equal(posts.length, 2);
    assert.ok(posts.every(call => call.path === "/api/support/time/" + row.id + "/stop" &&
      JSON.stringify(call.payload) === "{}"));
  }
});

test("dispatched or uncertain single and independent saves remain reconcile-only", async () => {
  for (const mode of ["SINGLE", "INDEPENDENT"]) for (const saveState of ["DISPATCHED", "UNCERTAIN"]) {
    const row = { ...started(), mode, verified: false, status: "needs_review", saveState, elapsedSeconds: 65 };
    const f = fixture({ handle: path => path.endsWith("/reconcile") ? row : undefined });
    f.state.time.active = [row];
    await f.controller.loadTime();
    const html = renderSupportTime(f.controller.getState());
    assert.doesNotMatch(html, /data-time-action="stop"|Retry same save/);
    assert.match(html, /data-time-action="reconcile"/);
    const before = f.calls.length;
    assert.equal(await f.controller.timerAction(row.id, "stop"), null);
    assert.equal(f.calls.length, before);
    assert.match(f.controller.getState().error, /Use Verify ERP result/);
    assert.equal((await f.controller.timerAction(row.id, "reconcile")).saveState, saveState);
    assert.equal(f.verified.length, 0);
  }
});

test("wrong identity binding and stale timer error receipts cannot replace the known session", async () => {
  const row = { ...started(), mode: "SINGLE", requestId: "original-start-request", projectId: "PROJECT-1",
    applicationId: "APP-1", company: "Fixture Company", activity: "Development", serverNow: "2026-12-02T10:00:00Z" };
  for (const patch of [{ id: "FOREIGN-SESSION" }, { erpUser: TARGET }, { erpSite: "https://foreign.fixture.test" },
    { taskId: "FOREIGN-TASK" }, { projectId: "FOREIGN-PROJECT" }, { applicationId: "FOREIGN-APP" },
    { mode: "INDEPENDENT" }, { requestId: "foreign-start-request" }, { elapsedSeconds: -1 },
    { verified: true }, { timesheet: "UNVERIFIED-SHEET" }, { serverNow: "2026-12-02T09:59:59Z" }]) {
    const receipt = { ...row, verified: false, status: "syncing", elapsedSeconds: 65,
      saveState: "PENDING", serverNow: "2026-12-02T10:01:05Z", ...patch };
    const f = fixture({ handle: path => {
      if (path.endsWith("/stop")) throw Object.assign(Error("Rejected receipt fixture"), { status: 503, timer: receipt });
    } });
    f.state.time.active = [row];
    await f.controller.loadTime();
    assert.equal(await f.controller.timerAction(row.id, "stop"), null);
    assert.deepEqual(f.controller.getState().time.active, [row]);
    assert.equal(f.controller.getState().time.history.length, 0);
    assert.equal(f.verified.length, 0);
    assert.match(f.controller.getState().notice, /retained timer receipt could not be verified/);
  }
});

test("a delayed Stop error cannot restore a retained timer after account or session change", async () => {
  const response = deferred();
  const f = fixture({ handle: path => path.endsWith("/stop") ? response.promise : undefined });
  f.state.time.active = [started()];
  await f.controller.loadTime();
  const stopping = f.controller.timerAction("SESSION-1", "stop");
  f.controller.setIdentity(staff, "session-worker-after-change");
  response.reject(Object.assign(Error("Old delayed Stop"), { status: 503,
    timer: { ...started(), verified: false, status: "syncing", elapsedSeconds: 65, saveState: "PENDING" } }));
  assert.equal(await stopping, null);
  assert.equal(f.controller.getState().time, null);
  assert.equal(f.controller.getState().error, "");
  assert.equal(f.verified.length, 0);
});


test("fresh partial catalogs allow eligible Staff/Admin single timers but deny affected or stale rows", async () => {
  for (const identity of [staff, admin]) {
    const f = await timeReady({ identity });
    Object.assign(f.state.time.catalog, { status: "partial", complete: false });
    await f.controller.loadTime();
    const result = await f.controller.startTime(startInput());
    assert.equal(result.status, "running");
    assert.equal(f.calls.filter(call => call.path === "/api/support/time" && call.method === "POST").length, 1);
  }
  for (const patch of [{ freshness: "stale" }, { complete: true }, { readOnly: true }]) {
    const f = await timeReady();
    Object.assign(f.state.time.catalog, { status: "partial", complete: false, ...patch });
    await f.controller.loadTime(); const before = f.calls.length;
    assert.equal(await f.controller.startTime(startInput()), null); assert.equal(f.calls.length, before);
  }
  const f = await timeReady();
  Object.assign(f.state.time.catalog, { status: "partial", complete: false });
  f.state.time.catalog.tasks[0].available = false;
  await f.controller.loadTime(); const before = f.calls.length;
  assert.equal(await f.controller.startTime(startInput()), null); assert.equal(f.calls.length, before);
});


test("Track time re-reads the exact eligible row and prefills only; Start remains one explicit POST", async () => {
  const f = await timeReady();
  const before = f.calls.length;
  const selected = await f.controller.selectTimeTask(TASK);
  assert.equal(selected.id, TASK);
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.calls.at(-1).path, "/api/support/time");
  assert.equal(f.calls.some(call => call.method === "POST"), false);
  assert.equal(f.controller.getState().selectedTimeTaskId, TASK);
  assert.match(renderSupportTime(f.controller.getState()), new RegExp('<option value="' + TASK + '" selected>'));
  await f.controller.startTime(startInput());
  const posts = f.calls.filter(call => call.method === "POST");
  assert.equal(posts.length, 1); assert.equal(posts[0].payload.taskId, TASK);
  const revoked = await timeReady();
  revoked.state.time.catalog.tasks[0].canStart = false;
  assert.equal(await revoked.controller.selectTimeTask(TASK), null);
  assert.equal(revoked.controller.getState().selectedTimeTaskId, "");
  assert.equal(revoked.calls.some(call => call.method === "POST"), false);
  const pending = await timeReady({ handle: (path, args) => {
    if (path === "/api/support/time" && args.method === "POST") throw Object.assign(new Error("Uncertain Start"), { status: 503 });
  } });
  await pending.controller.startTime(startInput());
  const requestId = pending.controller.getState().startCommand.requestId, attempts = pending.calls.length;
  assert.equal(await pending.controller.selectTimeTask("TASK-OTHER"), null);
  assert.equal(pending.calls.length, attempts);
  assert.equal(pending.controller.getState().startCommand.requestId, requestId);
  assert.match(renderSupportTime(pending.controller.getState()), /name="description" value="Authorized work"/);
});

test("a pending task-to-timer selection cannot cross an account or session change", async () => {
  const response = deferred();
  let pause = false;
  const f = await timeReady({ handle: (path, args) => pause && path === "/api/support/time" && !args.method ? response.promise : undefined });
  pause = true;
  const selecting = f.controller.selectTimeTask(TASK);
  f.controller.setIdentity({ ...staff, erpUser: "other@example.test" }, "other-session");
  response.resolve(time());
  assert.equal(await selecting, null);
  assert.equal(f.controller.getState().selectedTimeTaskId, "");
  assert.equal(f.controller.getState().time, null);
  assert.equal(f.calls.some(call => call.method === "POST"), false);
});


test("new single Start active-clock proof clears only the rejected command and stale success notice", async () => {
  let starts = 0;
  const f = await timeReady({ handle: (path, args) => {
    if (path !== "/api/support/time" || args.method !== "POST" || ++starts === 1) return;
    throw Object.assign(new Error("Finish the existing timer."), { status: 409, timer: {
      schemaVersion: 1, outcome: "NOT_STARTED", reason: "ACTIVE_TIMER_CONFLICT", verified: true,
      erpSite: SITE, erpUser: USER, mode: "SINGLE", requestId: args.payload.requestId,
      taskId: args.payload.taskId, applicationId: args.payload.applicationId,
    } });
  } });
  assert.ok(await f.controller.startTime(startInput()));
  assert.equal(f.controller.getState().notice, "Timer started.");
  assert.equal(await f.controller.startTime(startInput()), null);
  const state = f.controller.getState();
  assert.equal(state.notice, ""); assert.match(state.error, /Finish the existing timer/);
  assert.equal(state.startCommand, null); assert.equal(state.time.active[0].id, "SESSION-1");
});

test("single unknown dispatch remains immutable after a later known active-clock rejection", async () => {
  let starts = 0;
  const f = await timeReady({ handle: (path, args) => {
    if (path !== "/api/support/time" || args.method !== "POST") return;
    if (++starts === 1) throw new Error("Response lost");
    throw Object.assign(new Error("Finish the existing timer."), { status: 409, timer: {
      schemaVersion: 1, outcome: "NOT_STARTED", reason: "ACTIVE_TIMER_CONFLICT", verified: true,
      erpSite: SITE, erpUser: USER, mode: "SINGLE", requestId: args.payload.requestId,
      taskId: args.payload.taskId, applicationId: args.payload.applicationId,
    } });
  } });
  await f.controller.startTime(startInput());
  const pending = f.controller.getState().startCommand;
  await f.controller.startTime(startInput());
  assert.equal(f.controller.getState().startCommand.requestId, pending.requestId);
  assert.equal(f.controller.getState().startCommand.uncertain, true);
  const before = f.calls.length;
  await f.controller.startTime({ ...startInput(), description: "Different work" });
  assert.equal(f.calls.length, before); assert.equal(starts, 2);
});

test("single invalid activity or description is rejected before any Start command exists", async () => {
  for (const patch of [{ description: " " }, { description: "x".repeat(1001) }, { activity: "Unknown" }, { description: "Bad\u0000work" }]) {
    const f = await timeReady(), before = f.calls.length;
    assert.equal(await f.controller.startTime({ ...startInput(), ...patch }), null);
    assert.equal(f.calls.length, before); assert.equal(f.controller.getState().startCommand, null);
  }
});


test("row assignment dialog displays its exact native Task subject even when option catalog omits the internal task", async () => {
  const f = fixture();
  f.state.options.tasks = [];
  f.state.assignment.taskTitle = "QA internal task <script>literal</script>";
  await f.controller.openAssignmentTask(TASK);
  const html = renderSupportAssignmentDialog(f.controller.getState());
  assert.match(html, /<h3>QA internal task &lt;script&gt;literal&lt;\/script&gt;<\/h3>/);
  assert.match(html, new RegExp(TASK)); assert.doesNotMatch(html, /<h3>Selected task<\/h3>/);
  const changed = f.controller.getState(); changed.assignment.taskId = "FOREIGN-TASK";
  changed.assignment.taskTitle = "Foreign private subject";
  assert.doesNotMatch(renderSupportAssignmentDialog(changed), /Foreign private subject/);
});

test("background timer read replaces another tab's stopped state and clears only obsolete start success", async () => {
  const f=await timeReady();
  await f.controller.startTime(startInput());
  assert.equal(f.controller.getState().notice,"Timer started.");
  f.state.time.active=[{...started(),status:"needs_review",saveState:"UNCERTAIN",verified:false,elapsedSeconds:47}];
  const before=f.calls.length;await f.controller.refreshTime();
  const state=f.controller.getState(),html=renderSupportTime(state);
  assert.equal(state.time.active[0].status,"needs_review");assert.equal(state.notice,"");
  assert.match(state.timeSyncNotice,/ERP verification/);assert.match(html,/Verify ERP result/);
  assert.doesNotMatch(html,/data-time-action="pause"|data-time-action="stop"/);
  assert.deepEqual(f.calls.slice(before).map(row=>[row.path,row.method||"GET"]),[["/api/support/time","GET"]]);
});

test("concurrent focus and visible timer polls share one GET and preserve a newer failed action", async () => {
  const gate=deferred();let hold=false;
  const f=await timeReady({handle:async(path,args)=>{
    if(path==="/api/support/time"&&!args.method&&hold)return gate.promise;
    if(path==="/api/support/time/SESSION-1/pause")throw Object.assign(new Error("Newer pause could not be confirmed"),{status:503});
  }});
  await f.controller.startTime(startInput());hold=true;
  const first=f.controller.refreshTime(),second=f.controller.refreshTime();
  assert.equal(first,second);
  await f.controller.timerAction("SESSION-1","pause");
  gate.resolve({...time(),active:[{...started(),status:"completed",saveState:"VERIFIED",timesheet:"OLD",elapsedSeconds:1}]});
  await first;
  assert.equal(f.controller.getState().time.active[0].status,"running");
  assert.equal(f.controller.getState().error,"Newer pause could not be confirmed");
  assert.doesNotMatch(renderSupportTime(f.controller.getState()),/ERP Timesheet: OLD/);
});

test("background read skips a busy time action and cannot replay or reconcile pending work", async () => {
  const startGate=deferred();
  const f=await timeReady({handle:async(path,args)=>{
    if(path==="/api/support/time"&&args.method==="POST")return startGate.promise;
  }});
  const start=f.controller.startTime(startInput()),before=f.calls.length;
  assert.equal(await f.controller.refreshTime(),null);assert.equal(f.calls.length,before);
  startGate.resolve(started());await start;
  f.state.time.active=[{...started(),status:"needs_review",saveState:"UNCERTAIN",verified:false}];
  await f.controller.refreshTime();
  assert.equal(f.calls.filter(row=>row.method==="POST").length,1);
  assert.equal(f.calls.some(row=>row.path.endsWith("/reconcile")),false);
});

test("background timer failures retain action errors and records while surfacing stale-status feedback", async () => {
  let outage=false;
  const f=await timeReady({handle:async(path,args)=>{
    if(path==="/api/support/time"&&!args.method&&outage)throw Object.assign(new Error("Read unavailable"),{status:503});
  }});
  await f.controller.startTime(startInput());
  await f.controller.timerAction("SESSION-1","invalid-action");
  const old=f.controller.getState().error;outage=true;
  await f.controller.refreshTime();
  const state=f.controller.getState();
  assert.equal(state.error,old);assert.equal(state.time.active[0].status,"running");
  assert.match(state.timeRefreshError,/last shown state may be out of date/);
  assert.equal(state.busy,false);
});

test("late timer read after identity change is ignored and its transport is cancelled", async () => {
  const gate=deferred();let hold=false,signal;
  const f=await timeReady({handle:async(path,args)=>{
    if(path==="/api/support/time"&&!args.method&&hold){signal=args.signal;return gate.promise;}
  }});
  hold=true;const pending=f.controller.refreshTime();
  f.controller.setIdentity(staff,"new-session");
  gate.resolve({...time(),active:[started()]});await pending;
  assert.equal(signal.aborted,true);assert.equal(f.controller.getState().time,null);
});

test("timer read timeout settles without accepting a late response or touching pending commands", async () => {
  let timerCallback,cancelled=false;const gate=deferred(),changes=[];
  const controller=createSupportOperationsController({
    request:()=>gate.promise,onChange:state=>changes.push(state),
    scheduleReadTimeout:(callback,ms)=>{assert.equal(ms,15000);timerCallback=callback;return 1;},
    cancelReadTimeout:id=>{assert.equal(id,1);cancelled=true;}
  });
  controller.setIdentity(admin,"synthetic");
  const pending=controller.refreshTime();timerCallback();await pending;
  assert.equal(cancelled,true);assert.match(controller.getState().timeRefreshError,/could not be refreshed/);
  gate.resolve({...time(),active:[started()]});await Promise.resolve();await Promise.resolve();
  assert.equal(controller.getState().time,null);
});

test("visible status polling is needed only for authorized active or retained time", () => {
  assert.equal(supportTimeNeedsRefresh({authorized:false,time:{active:[started()]}}),false);
  assert.equal(supportTimeNeedsRefresh({authorized:true,time:{active:[],history:[]}}),false);
  for(const status of ["running","paused","syncing","needs_review"])
    assert.equal(supportTimeNeedsRefresh({authorized:true,time:{active:[{...started(),status}]}}),true);
  assert.equal(supportTimeNeedsRefresh({authorized:true,time:{history:[{...started(),status:"completed"}]}}),false);
  assert.equal(supportTimeNeedsRefresh({authorized:true,manualCommand:{requestId:"retained"}}),true);
});

test("time draft keystrokes retain raw values without repainting or sending requests", async () => {
  const f = await timeReady(), changes = f.changes.length, calls = f.calls.length;
  const raw = { taskId: TASK, activity: "Development", description: "  Unsent <work> & notes  " };
  assert.equal(f.controller.setTimeDraft("SINGLE", raw), true);
  assert.equal(f.controller.setTimeDraft("INDEPENDENT", { ...raw, description: "" }), true);
  assert.equal(f.changes.length, changes);
  assert.equal(f.calls.length, calls);
  assert.deepEqual(f.controller.getState().timeDrafts.SINGLE, raw);
  raw.description = "caller mutation";
  assert.equal(f.controller.getState().timeDrafts.SINGLE.description, "  Unsent <work> & notes  ");
  const snapshot = f.controller.getState();
  snapshot.timeDrafts.SINGLE.description = "snapshot mutation";
  assert.equal(f.controller.getState().timeDrafts.SINGLE.description, "  Unsent <work> & notes  ");
  assert.equal(f.controller.setTimeDraft("UNKNOWN", raw), false);
  assert.equal(f.controller.setTimeDraft("SINGLE", null), false);
  assert.equal(f.changes.length, changes);
  const html = renderSupportTime(f.controller.getState());
  assert.match(html, /value="  Unsent &lt;work&gt; &amp; notes  "/);
  assert.doesNotMatch(html, /<work>/);
});

test("foreground time refresh success and failure preserve all unsent form drafts", async () => {
  let unavailable = false;
  const f = await timeReady({ handle: (path, args) => {
    if (path === "/api/support/time" && !args.method && unavailable)
      throw Object.assign(new Error("Synthetic current-time failure"), { status: 503 });
  } });
  const drafts = {
    SINGLE: startInput(),
    SHARED: { tasks: [{ taskId: TASK, weight: "" }], weights: { [TASK]: "" },
      activity: "Development", description: "Shared unsent draft" },
    INDEPENDENT: { ...startInput(), description: "Independent unsent draft" },
    MANUAL: { tasks: [{ taskId: TASK, weight: "3" }], weights: { [TASK]: "3" },
      activity: "Development", description: "Manual unsent draft", minutes: "", endedAt: "2026-12-02T10:45" },
  };
  for (const [kind, draft] of Object.entries(drafts)) assert.equal(f.controller.setTimeDraft(kind, draft), true);
  await f.controller.loadTime();
  assert.deepEqual(f.controller.getState().timeDrafts, drafts);
  unavailable = true;
  assert.equal(await f.controller.loadTime(), null);
  const retained = f.controller.getState();
  assert.match(retained.error, /current-time failure/);
  assert.equal(retained.busy, false);
  assert.deepEqual(retained.timeDrafts, drafts);
  assert.deepEqual(retained.manualDraft, drafts.MANUAL);
  assert.equal(retained.startCommand, null);
  assert.equal(retained.multiCommand, null);
  assert.equal(retained.manualCommand, null);
  assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
  unavailable = false; await f.controller.loadTime();
  assert.deepEqual(f.controller.getState().timeDrafts, drafts);
});

test("an uncertain single Start freezes its original draft and only verified retry clears that form", async () => {
  let attempts = 0;
  const f = await timeReady({ handle: (path, args) => {
    if (path === "/api/support/time" && args.method === "POST" && ++attempts === 1)
      throw Object.assign(new Error("Synthetic lost Start response"), { status: 503 });
  } });
  const single = startInput(), other = { activity: "Development", description: "Separate manual draft",
    tasks: [{ taskId: TASK, weight: "" }], minutes: "", endedAt: "2026-12-02T10:45" };
  f.controller.setTimeDraft("SINGLE", single);
  f.controller.setTimeDraft("MANUAL", other);
  assert.equal(await f.controller.startTime(single), null);
  const pending = f.controller.getState().startCommand;
  assert.ok(pending?.requestId); assert.equal(pending.uncertain, true);
  const changes = f.changes.length;
  assert.equal(f.controller.setTimeDraft("SINGLE", { ...single, description: "replacement" }), false);
  assert.equal(f.changes.length, changes);
  assert.deepEqual(f.controller.getState().timeDrafts.SINGLE, single);
  await f.controller.loadTime();
  assert.deepEqual(f.controller.getState().startCommand, pending);
  assert.equal((await f.controller.startTime(pending.input)).verified, true);
  const completed = f.controller.getState();
  assert.equal(completed.startCommand, null);
  assert.equal(Object.hasOwn(completed.timeDrafts, "SINGLE"), false);
  assert.deepEqual(completed.timeDrafts.MANUAL, other);
  assert.deepEqual(completed.manualDraft, other);
  const posts = f.calls.filter(call => call.method === "POST");
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].payload, posts[0].payload);
});

test("busy capture is ignored and a late foreground read cannot restore another identity's drafts", async () => {
  const response = deferred(); let hold = false;
  const f = await timeReady({ handle: (path, args) => path === "/api/support/time" && !args.method && hold
    ? response.promise : undefined });
  f.controller.setTimeDraft("SINGLE", startInput());
  f.controller.setTimeDraft("MANUAL", { description: "Old account draft", minutes: "", endedAt: "2026-12-02T10:45" });
  hold = true;
  const work = f.controller.loadTime();
  assert.equal(f.controller.getState().busy, true);
  assert.equal(f.controller.setTimeDraft("SINGLE", { description: "disabled FormData" }), false);
  assert.equal(f.controller.setIdentity(staff, "different-session"), true);
  assert.deepEqual(f.controller.getState().timeDrafts, {});
  assert.equal(f.controller.getState().manualDraft, null);
  const currentDraft = { description: "New account draft", taskId: "CURRENT-TASK" };
  assert.equal(f.controller.setTimeDraft("SINGLE", currentDraft), true);
  response.resolve(time(admin));
  assert.equal(await work, null);
  assert.deepEqual(f.controller.getState().timeDrafts, { SINGLE: currentDraft });
  assert.equal(f.controller.getState().time, null);
  assert.equal(f.controller.getState().busy, false);
  assert.equal(f.controller.setIdentity(client, "client-session"), false);
  assert.deepEqual(f.controller.getState().timeDrafts, {});
  assert.equal(f.controller.setTimeDraft("SINGLE", currentDraft), false);
});


test("WF03 stopped single and independent interval-review receipts show no-write guidance without retrying a nonexistent intent", async () => {
  for (const mode of ["SINGLE", "INDEPENDENT"]) for (const errorCode of ["NATIVE_INTERVAL_LIMIT_EXCEEDED", "NATIVE_INTERVAL_REVIEW_REQUIRED"]) {
    const receipt = { ...started(), mode, status: "needs_review", saveState: "NOT_REQUESTED", verified: false,
      endedAt: "2026-12-05T09:00:00.000Z", elapsedSeconds: 2049, timesheet: null, errorCode };
    const f = await timeReady({ handle: path => path.endsWith("/stop") ? receipt : undefined });
    f.state.time.active = [{ ...started(), mode }]; await f.controller.loadTime();
    const result = await f.controller.timerAction(receipt.id, "stop");
    assert.equal(result.endedAt, receipt.endedAt); assert.equal(f.verified.length, 0);
    assert.match(f.controller.getState().notice, /No ERP write was sent/);
    const html = renderSupportTime(f.controller.getState());
    assert.match(html, /data-time-representation-review/); assert.match(html, /Review this timer/);
    assert.doesNotMatch(html, /data-time-action="(?:reconcile|stop|resume)"|Native ERP confirmation is pending/);
    const before = f.calls.length;
    assert.equal(await f.controller.timerAction(receipt.id, "reconcile"), null);
    assert.equal(await f.controller.timerAction(receipt.id, "stop"), null);
    assert.equal(f.calls.length, before, "Review cannot dispatch or reconcile a nonexistent native save intent");
    for (const external of [false, true]) {
      const retained = f.controller.getState(); retained.time.available = false;
      if (external) retained.externalTimeTracking = { mode: "EXTERNAL_DEVPULSE_EXISTING", origin: "https://devpulse.abit.ai",
        url: "https://devpulse.abit.ai/timelog", available: false, ownedTimeWriters: 0, migrationAccepted: false };
      const retainedHtml = renderSupportTime(retained);
      assert.match(retainedHtml, /No ERP write was sent/);
      if (external) assert.match(retainedHtml, /Continue your time tracking in DevPulse/);
      assert.doesNotMatch(retainedHtml, /data-time-action="reconcile"|Verify retained result/);
    }
  }
});
test("WF03 a review error code alone never labels a dispatched, ambiguous or incomplete receipt as no-write", async () => {
  const exact = { ...started(), mode: "SINGLE", status: "needs_review", saveState: "NOT_REQUESTED", verified: false,
    endedAt: "2026-12-05T09:00:00.000Z", elapsedSeconds: 2049, timesheet: null, errorCode: "NATIVE_INTERVAL_LIMIT_EXCEEDED" };
  for (const patch of [{ saveState: "PENDING" }, { saveState: "DISPATCHED" }, { saveState: "UNCERTAIN" },
    { verified: true }, { timesheet: "TS-EXISTING" }, { endedAt: null }, { endedAt: "invalid" },
    { errorCode: "OTHER_ERROR" }, { mode: "SHARED" }, { status: "syncing" }]) {
    const f = await timeReady(); f.state.time.active = [{ ...exact, ...patch }]; await f.controller.loadTime();
    const html = renderSupportTime(f.controller.getState());
    assert.doesNotMatch(html, /No ERP write was sent|data-time-representation-review/);
    assert.match(html, /data-time-action="reconcile"/);
  }
});

test("WF03 background transition to a known interval-review state does not instruct ERP reconciliation", async () => {
  const f = await timeReady();
  f.state.time.active = [{ ...started(), mode: "SINGLE", status: "needs_review", saveState: "NOT_REQUESTED",
    verified: false, endedAt: "2026-12-05T09:00:00.000Z", timesheet: null, errorCode: "NATIVE_INTERVAL_REVIEW_REQUIRED" }];
  await f.controller.refreshTime();
  assert.match(f.controller.getState().timeSyncNotice, /No ERP write was sent/);
  assert.doesNotMatch(renderSupportTime(f.controller.getState()), /Use Verify ERP result|data-time-action="reconcile"/);
});


const statusStaff = { ...staff, capabilities: [...staff.capabilities, "staff:task:status"] };
const statusAdmin = { ...admin, capabilities: [...admin.capabilities, "staff:task:status"] };
const rawStatusModified = "2026-12-05 10:15:32.123456";
const statusUuid = n => "a11c0000-0000-4000-8000-" + String(n).padStart(12, "0");
const taskStatusOptions = (identity = statusStaff) => ({ ...identityFor(identity),
  task: { taskId: TASK, projectId: "PROJECT-STATUS", company: "Fixture company", status: "Open", modified: rawStatusModified },
  options: ["Open", "Working", "Pending Review", "Completed", "Cancelled"], schemaRevision: "native-schema-v1",
  canChange: true, unavailableOptions: [] });
const statusReceipt = (payload, identity = statusStaff, patch = {}) => ({ version: 1, ...identityFor(identity),
  requestId: payload.requestId, taskId: TASK, projectId: "PROJECT-STATUS", company: "Fixture company",
  intent: { status: payload.status, expectedStatus: payload.expectedStatus, expectedModified: payload.expectedModified },
  intentHash: "c".repeat(64), state: "VERIFIED", code: "TASK_STATUS_VERIFIED", taskAccess: "ALLOWED",
  evidence: "NATIVE_RESPONSE", attribution: "THIS_REQUEST",
  result: { status: payload.status, modified: "2026-12-05 10:15:33.654321", observedAt: "2026-12-05T06:15:34.000Z" },
  dispatchedAt: "2026-12-05T06:15:33.000Z", createdAt: "2026-12-05T06:15:32.000Z", updatedAt: "2026-12-05T06:15:34.000Z", ...patch });
function statusFixture({ identity = statusStaff, handle, timer } = {}) {
  const calls = [], changes = [], denied = [], unknown = [], lost = [], settled = [], receipts = new Map(); let sequence = 0;
  const options = taskStatusOptions(identity);
  const controller = createSupportTaskStatusController({
    randomId: () => statusUuid(++sequence), onChange: (state, meta) => changes.push({ state, meta }),
    onTaskAccessLost: id => denied.push(id), onTaskScopeUnknown: id => unknown.push(id), onAccessLost: error => lost.push(error),
    onSettled: receipt => settled.push(receipt), ...(timer || {}),
    request: async (path, args) => {
      calls.push({ path, ...args });
      if (handle) { const value = await handle(path, args, { options, receipts }); if (value !== undefined) return value; }
      if (path === "/api/support/tasks/" + TASK + "/status" && args.method === "POST") {
        const receipt = statusReceipt(args.payload, identity); receipts.set(receipt.requestId, receipt); return { receipt };
      }
      if (path === "/api/support/tasks/" + TASK + "/status") return structuredClone(options);
      if (path.startsWith("/api/support/task-status/requests?")) return { ...identityFor(identity),
        requests: [...receipts.values()].map(row => ({ ...row, taskAccess: "UNKNOWN" })), nextCursor: null, pendingCount: 0 };
      if (path.startsWith("/api/support/task-status/requests/")) {
        const receipt = receipts.get(path.split("/").at(-1));
        if (receipt) return { receipt: structuredClone(receipt) };
        throw Object.assign(new Error("No recorded request yet."), { status: 404, code: "TASK_STATUS_REQUEST_NOT_FOUND" });
      }
      throw new Error("Unexpected Task status request " + path);
    },
  });
  controller.setIdentity(identity, "status-session");
  return { controller, calls, changes, denied, unknown, lost, settled, receipts, options };
}
const readyStatus = async extra => { const f = statusFixture(extra); await f.controller.openTask(TASK); f.controller.selectStatus("Working"); return f; };

test("Task status requires current Staff capability and exact canonical native choices/version", async () => {
  for (const identity of [null, client, staff, { ...statusStaff, roles: ["Client", "Assignee"] },
    { ...statusStaff, capabilities: [...statusStaff.capabilities, "admin:manage"] }]) {
    const f = statusFixture({ identity: identity || {} });
    await f.controller.openTask(TASK); await f.controller.save(); await f.controller.loadRecovery();
    assert.equal(f.controller.getState().authorized, false); assert.equal(f.calls.length, 0);
  }
  const f = await readyStatus({ identity: statusAdmin });
  assert.equal(f.controller.getState().canSave, true);
  assert.match(renderSupportTaskStatusDialog(f.controller.getState()), /Pending Review/);
  await f.controller.save();
  const post = f.calls.find(call => call.method === "POST");
  assert.deepEqual(post.payload, { requestId: statusUuid(1), status: "Working", expectedStatus: "Open", expectedModified: rawStatusModified });
  assert.equal(post.sessionToken, "status-session"); assert.ok(post.signal instanceof AbortSignal);
  assert.equal(f.settled[0].attribution, "THIS_REQUEST");
  assert.equal(f.controller.getState().canSave, false);
});

test("Task status keeps unavailable native options visible and suppresses unchanged, blocked and scope-unverified saves", async () => {
  const f = statusFixture(); f.options.unavailableOptions = [{ status: "Completed", code: "TASK_STATUS_TIME_ACTIVE", reason: "Finish your active timer first." }];
  await f.controller.openTask(TASK); assert.equal(f.controller.getState().canSave, false);
  f.controller.selectStatus("Completed"); assert.equal(f.controller.getState().canSave, false); await f.controller.save();
  assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
  const html = renderSupportTaskStatusDialog(f.controller.getState()); assert.match(html, /Completed[^<]*<\/option>/); assert.match(html, /Finish your active timer first/);
  f.controller.selectStatus("Pending Review"); f.controller.setTaskScope(TASK, false);
  assert.equal(f.controller.getState().canSave, false); await f.controller.save();
  assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
  f.controller.setTaskScope(TASK, true); assert.equal(f.controller.getState().canSave, true);
});

test("Task status duplicate submit freezes one UUID and native payload; changed selection cannot replace it", async () => {
  const gate = deferred();
  const f = await readyStatus({ handle: async (path, args) => args.method === "POST" ? gate.promise : undefined });
  const pending = f.controller.save(); await Promise.resolve(); await Promise.resolve();
  assert.equal(f.controller.selectStatus("Cancelled"), false); await f.controller.save();
  const post = f.calls.find(call => call.method === "POST"); assert.ok(post); assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
  gate.resolve({ receipt: statusReceipt(post.payload) }); await pending;
  assert.equal(f.controller.getState().command.intent.status, "Working");
  await f.controller.save(); assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
});

test("Lost status acknowledgement uses only original-request GET and recovers after ToDo closure", async () => {
  const f = await readyStatus({ handle: async (path, args, { receipts }) => {
    if (args.method === "POST") {
      receipts.set(args.payload.requestId, statusReceipt(args.payload, statusStaff, { taskAccess: "DENIED",
        evidence: "NATIVE_READBACK", attribution: "DESIRED_STATE_OBSERVED" }));
      throw new Error("Response lost after native save.");
    }
  } });
  f.controller.selectStatus("Completed"); await f.controller.save();
  assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
  assert.equal(f.calls.filter(call => call.path.includes("/requests/")).length, 1);
  assert.deepEqual(f.denied, [TASK]); assert.deepEqual(f.lost, []);
  const state = f.controller.getState(), html = renderSupportTaskStatusDialog(state);
  assert.equal(state.taskDenied, true); assert.match(html, /Task was observed as Completed/);
  assert.doesNotMatch(html, /Your request was verified|data-task-status-reload/); assert.match(html, /own update receipt remains available/);
  await f.controller.checkResult(); assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
});

test("Missing receipts and REQUEST_REUSED are never treated as proof that a status change was not sent", async () => {
  for (const failure of [new Error("Network lost"), new TypeError("Failed to fetch"), Object.assign(new Error("Same UUID conflict"), { status: 409, code: "TASK_STATUS_REQUEST_REUSED" }),
    Object.assign(new Error("Generic not found"), { status: 404 })]) {
    const f = await readyStatus({ handle: async (_path, args) => { if (args.method === "POST") throw failure; } });
    await f.controller.save(); const original = f.controller.getState().command;
    assert.ok(original); assert.equal(original.receipt, null); assert.equal(f.controller.getState().canSave, false);
    await f.controller.openTask(TASK); await f.controller.checkResult(); await f.controller.save();
    assert.equal(f.controller.getState().command.requestId, original.requestId);
    assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
    assert.match(renderSupportTaskStatusDialog(f.controller.getState()), /Check result/);
  }
});

test("Only exact pre-record status codes clear a proven unsent local attempt without fabricating a receipt", async () => {
  for (const [code, status] of [["TASK_STATUS_INPUT_INVALID", 422], ["TASK_STATUS_ACCESS_DENIED", 404], ["TASK_STATUS_TASK_BUSY", 409]]) {
    const f = await readyStatus({ handle: async (_path, args) => { if (args.method === "POST") throw Object.assign(new Error("Pre-record denial"), { status, code }); } });
    await f.controller.save(); assert.equal(f.controller.getState().command, null); assert.equal(f.controller.getState().requests.length, 0);
    assert.match(f.controller.getState().notice, /This attempt was not sent/); assert.deepEqual(f.lost, []);
    assert.equal(f.calls.filter(call => call.path.includes("/requests/")).length, 0);
    assert.deepEqual(f.denied, code === "TASK_STATUS_ACCESS_DENIED" ? [TASK] : []);
  }
});

test("Task-specific status access denial never clears the authenticated workspace", async () => {
  const f = statusFixture({ handle: async path => { if (path.endsWith("/status")) throw Object.assign(new Error("Task moved"),
    { status: 404, code: "TASK_STATUS_ACCESS_DENIED" }); } });
  await f.controller.openTask(TASK); assert.deepEqual(f.denied, [TASK]); assert.deepEqual(f.lost, []);
  assert.equal(f.controller.getState().authorized, true); assert.equal(f.controller.getState().taskDenied, true);
});

test("Status receipt binding rejects foreign scope, immutable intent and inconsistent verified evidence", async () => {
  const mutations = [r => ({ ...r, erpSite: "https://other.fixture.test" }), r => ({ ...r, erpUser: "other@example.test" }),
    r => ({ ...r, requestId: statusUuid(99) }), r => ({ ...r, taskId: "OTHER-TASK" }), r => ({ ...r, projectId: "OTHER-PROJECT" }),
    r => ({ ...r, company: "OTHER-COMPANY" }), r => ({ ...r, intent: { ...r.intent, expectedModified: rawStatusModified + "0" } }),
    r => ({ ...r, evidence: "NATIVE_READBACK", attribution: "THIS_REQUEST" }),
    r => ({ ...r, evidence: "NATIVE_RESPONSE", attribution: "DESIRED_STATE_OBSERVED" }),
    r => ({ ...r, result: { ...r.result, status: "Open" } })];
  for (const mutate of mutations) {
    const f = await readyStatus({ handle: async (_path, args) => args.method === "POST" ? { receipt: mutate(statusReceipt(args.payload)) } : undefined });
    await f.controller.save(); assert.equal(f.controller.getState().command.receipt, null); assert.equal(f.settled.length, 0);
    assert.equal(f.controller.getState().canSave, false); assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
  }
});

test("REJECTED, SUPERSEDED, CONFLICT and NOT_EXECUTED labels keep their distinct native outcomes", async () => {
  for (const [patch, expected, excluded] of [
    [{ state: "REJECTED", code: "TASK_STATUS_NATIVE_REJECTED", evidence: "NATIVE_REJECTION", attribution: "NONE", result: null }, /ERP rejected/, /was not sent|Status updated/],
    [{ state: "SUPERSEDED", evidence: "NATIVE_READBACK", attribution: "UNKNOWN", result: { status: "Pending Review", modified: "2026-12-05 10:15:35.987654", observedAt: "2026-12-05T06:15:36.000Z" } }, /Task changed again/, /was not sent|Your request was verified/],
    [{ state: "CONFLICT", code: "TASK_STATUS_VERSION_CONFLICT", evidence: "NATIVE_REJECTION", attribution: "NONE", result: null }, /task changed in ERP/, /Your request was verified/],
    [{ state: "NOT_EXECUTED", dispatchedAt: null, evidence: "LOCAL_PREFLIGHT", attribution: "NONE", result: null }, /status update was not sent/, /ERP rejected/],
  ]) {
    const f = await readyStatus({ handle: async (_path, args) => args.method === "POST" ? { receipt: statusReceipt(args.payload, statusStaff, patch) } : undefined });
    await f.controller.save(); const html = renderSupportTaskStatusDialog(f.controller.getState());
    assert.match(html, expected); assert.doesNotMatch(html, excluded); assert.match(html, /Load current status/);
    assert.equal(f.controller.getState().canSave, false); await f.controller.openTask(TASK);
    f.controller.selectStatus("Pending Review"); await f.controller.save();
    assert.equal(f.calls.filter(call => call.method === "POST").length, 2);
    assert.notEqual(f.calls.filter(call => call.method === "POST")[0].payload.requestId, f.calls.filter(call => call.method === "POST")[1].payload.requestId);
  }
});

test("Recovery pagination preserves exact pending count and actor intent binding without trusting list UNKNOWN as loss", async () => {
  const original = statusReceipt({ requestId: statusUuid(88), status: "Completed", expectedStatus: "Open", expectedModified: rawStatusModified });
  let page = 0;
  const f = statusFixture({ handle: async (path) => {
    if (path.includes("requests?")) return { ...identityFor(statusStaff), requests: page++ ? [] : [{ ...original, taskAccess: "UNKNOWN" }],
      pendingCount: 2, nextCursor: page === 1 ? "opaque-older-page" : null };
    if (path.endsWith("/" + original.requestId)) return { receipt: { ...original, intent: { ...original.intent, status: "Cancelled" } } };
  } });
  await f.controller.loadRecovery(); assert.deepEqual(f.denied, []); assert.deepEqual(f.unknown, []);
  assert.equal(f.controller.getState().pendingCount, 2); assert.match(renderSupportTaskStatusRecovery(f.controller.getState()), /not the complete history/);
  await f.controller.loadRecovery({ more: true }); assert.match(f.calls.at(-1).path, /cursor=opaque-older-page/);
  assert.equal(f.controller.getState().requests.length, 1); assert.equal(f.controller.getState().nextCursor, null);
  await f.controller.checkResult(original.requestId); assert.equal(f.controller.getState().command, null); assert.match(f.controller.getState().error, /does not match/);
});

test("Pending receipt UNKNOWN locks only its Task until canonical scope is refreshed", async () => {
  const f = await readyStatus({ handle: async (_path, args) => args.method === "POST" ? { receipt: statusReceipt(args.payload, statusStaff,
    { state: "PENDING", taskAccess: "UNKNOWN", result: null, evidence: null, attribution: null }) } : undefined });
  await f.controller.save(); assert.deepEqual(f.unknown, [TASK]); assert.deepEqual(f.denied, []); assert.deepEqual(f.lost, []);
  assert.equal(f.controller.getState().scopeReady, false); assert.equal(f.settled.length, 0);
  f.controller.setTaskScope(TASK, true); assert.equal(f.controller.getState().scopeReady, true);
  assert.equal(f.controller.getState().canSave, false); assert.equal(f.controller.getState().command.receipt.state, "PENDING");
});

test("Identity/token changes abort pending status work and cannot restore a previous user's private receipt", async () => {
  for (const nextIdentity of [null, { ...statusStaff, erpUser: "another@example.test" }, statusStaff]) {
    const gate = deferred(); const f = await readyStatus({ handle: async (_path, args) => args.method === "POST" ? gate.promise : undefined });
    const saving = f.controller.save(); await Promise.resolve(); await Promise.resolve();
    const post = f.calls.find(call => call.method === "POST"); assert.ok(post);
    f.controller.setIdentity(nextIdentity, "new-status-session"); assert.equal(post.signal.aborted, true);
    gate.resolve({ receipt: statusReceipt(post.payload) }); await saving;
    assert.equal(f.controller.getState().command, null); assert.equal(f.controller.getState().requests.length, 0);
    assert.equal(f.settled.length, 0); assert.deepEqual(f.lost, []);
  }
});

test("Status read deadlines end loading without enabling a stale save", async () => {
  let timeout; const gate = deferred();
  const f = statusFixture({ handle: async () => gate.promise,
    timer: { scheduleTimeout: fn => { timeout = fn; return 1; }, cancelTimeout: () => {} } });
  const loading = f.controller.openTask(TASK); await Promise.resolve(); timeout(); await loading;
  assert.equal(f.controller.getState().busy, ""); assert.equal(f.controller.getState().canSave, false);
  assert.equal(f.calls[0].signal.aborted, true);
});


test("An options blocker can recover only the same Task and a settled proof cannot regress to pending", async () => {
  const payload = { requestId: statusUuid(44), status: "Working", expectedStatus: "Open", expectedModified: rawStatusModified };
  const f = statusFixture(); f.options.canChange = false; f.options.blockingRequestId = payload.requestId;
  f.receipts.set(payload.requestId, statusReceipt(payload, statusStaff, { taskId: "OTHER-TASK" }));
  await f.controller.openTask(TASK); assert.equal(f.controller.getState().command, null); assert.match(f.controller.getState().error, /another Task/);
  const clean = await readyStatus(); await clean.controller.save();
  const receipt = clean.controller.getState().command.receipt;
  clean.receipts.set(receipt.requestId, { ...receipt, state: "PENDING", result: null, updatedAt: "2026-12-05T06:15:35.000Z" });
  await clean.controller.checkResult(); assert.equal(clean.controller.getState().command.receipt.state, "VERIFIED");
  assert.match(clean.controller.getState().error, /stale status receipt/); assert.equal(clean.calls.filter(row => row.method === "POST").length, 1);
});
