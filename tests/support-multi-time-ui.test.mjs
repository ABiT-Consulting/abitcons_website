import test from "node:test";
import assert from "node:assert/strict";
import { createSupportOperationsController, renderSupportTime, renderSupportMultiTime } from "../src/support-operations-ui.js";

const SITE = "https://erp.fixture.test", USER = "worker@example.test";
const staff = { erpSite: SITE, erpUser: USER, accountKind: "Staff", roles: ["Assignee"],
  capabilities: ["staff:tasks:read", "staff:time:record"] };
const admin = { ...staff, roles: ["Assignee", "Admin"], capabilities: [...staff.capabilities, "admin:manage"] };
const client = { erpSite: SITE, erpUser: "client@example.test", accountKind: "Client",
  roles: ["Client"], capabilities: ["client:portal"] };
const scope = { erpSite: SITE, erpUser: USER };
const task = index => ({ id: "TASK-" + index, title: "Assigned work " + index, projectId: "PROJ-" + index,
  company: "Fixture Company", application: { id: "APP-" + index }, canStart: true, available: true });
const baseTime = () => ({ ...scope, available: true, active: [], history: [],
  serverNow: "2026-12-02T08:00:00.000Z", activities: [{ name: "Development" }],
  catalog: { status: "complete", complete: true, freshness: "fresh", readOnly: false, tasks: [task(1), task(2), task(3)] },
  multi: { ...scope, available: true, complete: true, manualAvailable: true, active: [], history: [],
    serverNow: "2026-12-02T08:00:00.000Z" } });
const values = (patch = {}) => ({ tasks: [{ taskId: "TASK-1" }, { taskId: "TASK-2" }],
  activity: "Development", description: "Actual assigned work", ...patch });
const manualValues = (patch = {}) => ({ ...values(), minutes: 60, endedAt: "2026-12-02T10:00", ...patch });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function multiResult(kind, payload, patch = {}) {
  return {
    ...scope, id: kind === "SHARED" ? "SHARED-1" : "MANUAL-1", requestId: payload.requestId,
    mode: kind, status: kind === "SHARED" ? "running" : "completed", verified: true,
    tasks: payload.tasks.map(row => ({ ...row, application: { applicationId: row.applicationId, name: "Frozen app", category: "WEB" } })),
    activity: payload.activity, description: payload.description, company: "Fixture Company",
    elapsedSeconds: kind === "SHARED" ? 0 : payload.minutes * 60,
    startedAt: "2026-12-02T05:00:00.000Z", endedAt: kind === "SHARED" ? null : payload.endedAt,
    saveState: kind === "SHARED" ? "NOT_REQUESTED" : "VERIFIED",
    timesheet: kind === "SHARED" ? null : "TS-MANUAL-1", allocation: null, ...patch,
  };
}
async function fixture({ handle, identity = staff, manualAvailable = true, controllerOptions = {} } = {}) {
  const calls = [], verified = [], data = baseTime();
  data.multi.manualAvailable = manualAvailable;
  let sequence = 0;
  const controller = createSupportOperationsController({
    ...controllerOptions,
    randomId: () => "multi-ui-request-" + (++sequence),
    onVerified: result => verified.push(result),
    request: async (path, args = {}) => {
      calls.push({ path, ...args });
      if (handle) {
        const result = await handle(path, args, data);
        if (result !== undefined) return result;
      }
      if (path === "/api/support/time" && !args.method) return structuredClone(data);
      if (path === "/api/support/time/shared") return multiResult("SHARED", args.payload);
      if (path === "/api/support/time/manual") return multiResult("MANUAL", args.payload);
      if (path === "/api/support/time/independent") return {
        ...scope, id: "INDEPENDENT-1", mode: "INDEPENDENT", taskId: args.payload.taskId,
        status: "running", verified: true, elapsedSeconds: 0, saveState: "NOT_REQUESTED",
      };
      throw new Error("Unexpected fixture request " + path);
    },
  });
  controller.setIdentity(identity, "current-session");
  if (controller.getState().authorized) await controller.loadTime();
  return { controller, data, calls, verified };
}

test("W11 Staff and Admin receive all time forms while Client render and APIs stay denied", async () => {
  for (const identity of [staff, admin]) {
    const f = await fixture({ identity });
    const html = renderSupportTime(f.controller.getState());
    assert.match(html, /data-time-shared-start/);
    assert.match(html, /data-time-independent-start/);
    assert.match(html, /data-time-manual-save/);
  }
  const f = await fixture({ identity: client });
  assert.equal(renderSupportTime(f.controller.getState()), "");
  assert.equal(renderSupportMultiTime(f.controller.getState()), "");
  await assert.rejects(f.controller.startShared(values()), /Sign in/);
  assert.equal(f.calls.length, 0);
});

test("W11 shared payload uses the current catalog's project/application and explicit ordered weights", async () => {
  const f = await fixture();
  const result = await f.controller.startShared(values({ tasks: [
    { taskId: "TASK-2", weight: "2", projectId: "INJECTED-PROJECT" }, { taskId: "TASK-1", weight: 1 },
  ] }));
  assert.equal(result.mode, "SHARED");
  const payload = f.calls.at(-1).payload;
  assert.deepEqual(payload.tasks, [
    { taskId: "TASK-2", projectId: "PROJ-2", applicationId: "APP-2", weight: 2 },
    { taskId: "TASK-1", projectId: "PROJ-1", applicationId: "APP-1", weight: 1 },
  ]);
  assert.equal(f.controller.getState().multiCommand, null);
  assert.equal(f.controller.getState().time.multi.active.length, 1);
});

test("W11 shared input rejects duplicate, undersized, unapproved and cross-company selections before POST", async () => {
  for (const patch of [
    { tasks: [{ taskId: "TASK-1" }] }, { tasks: [{ taskId: "TASK-1" }, { taskId: "TASK-1" }] },
    { tasks: [{ taskId: "TASK-1", weight: 0 }, { taskId: "TASK-2" }] }, { activity: "Unknown" }, { description: "" },
  ]) {
    const f = await fixture(), before = f.calls.length;
    assert.equal(await f.controller.startShared(values(patch)), null);
    assert.equal(f.calls.length, before);
  }
  const f = await fixture();
  f.data.catalog.tasks[1].company = "Another Company";
  await f.controller.loadTime();
  assert.equal(await f.controller.startShared(values()), null);
  assert.match(f.controller.getState().error, /one ERP Company/);
  f.data.catalog.tasks[1].company = "Fixture Company";
  f.data.catalog.tasks[1].canStart = false;
  await f.controller.loadTime();
  assert.equal(await f.controller.startShared(values()), null);
  assert.match(f.controller.getState().error, /verified project, application and assignment/);
});

test("W11 uncertain shared Start retains one UUID and refuses changed frozen selection", async () => {
  let first = true;
  const f = await fixture({ handle: path => {
    if (path === "/api/support/time/shared" && first) { first = false; throw Object.assign(new Error("Unknown Start result"), { status: 503 }); }
  } });
  assert.equal(await f.controller.startShared(values()), null);
  const pending = f.controller.getState().multiCommand;
  const before = f.calls.length;
  await f.controller.startShared(values({ tasks: [{ taskId: "TASK-1" }, { taskId: "TASK-3" }] }));
  assert.equal(f.calls.length, before);
  assert.match(f.controller.getState().error, /Reconcile the existing time request/);
  const result = await f.controller.retryMulti("SHARED");
  assert.equal(result.status, "running");
  const posts = f.calls.filter(row => row.path.endsWith("/shared"));
  assert.equal(posts.length, 2);
  assert.equal(posts[0].payload.requestId, pending.requestId);
  assert.deepEqual(posts[0].payload, posts[1].payload);
});

test("W11 shared proof must match site, actor, request, exact selection and verified clock", async () => {
  for (const patch of [
    { erpSite: "https://other.fixture.test" }, { erpUser: "other@example.test" },
    { requestId: "OTHER-REQUEST" }, { verified: false }, { tasks: [] },
    { elapsedSeconds: 1.25 }, { mode: "MANUAL" },
  ]) {
    const f = await fixture({ handle: (path, args) => path.endsWith("/shared")
      ? multiResult("SHARED", args.payload, patch) : undefined });
    assert.equal(await f.controller.startShared(values()), null);
    assert.ok(f.controller.getState().multiCommand);
    assert.equal(f.controller.getState().time.multi.active.length, 0);
    assert.equal(f.verified.length, 0);
  }
});

test("W11 stale account responses cannot populate another user's group clocks", async () => {
  const response = deferred();
  let payload;
  const f = await fixture({ handle: (path, args) => {
    if (path.endsWith("/shared")) { payload = args.payload; return response.promise; }
  } });
  const operation = f.controller.startShared(values());
  f.controller.setIdentity({ ...staff, erpUser: "other@example.test" }, "other-session");
  response.resolve(multiResult("SHARED", payload));
  assert.equal(await operation, null);
  assert.equal(f.controller.getState().time, null);
  assert.equal(f.controller.getState().multiCommand, null);
});

test("W11 manual unavailable history blocks manual only; independent and shared stay callable", async () => {
  const f = await fixture({ manualAvailable: false });
  const before = f.calls.length;
  assert.equal(await f.controller.saveManual(manualValues()), null);
  assert.equal(f.calls.length, before);
  assert.match(f.controller.getState().error, /historical assignment/);
  assert.equal((await f.controller.startIndependent({ taskId: "TASK-1", activity: "Development", description: "Independent work" })).mode, "INDEPENDENT");
  // This fixture checks availability gating only; real backend enforces mode exclusion.
  assert.equal((await f.controller.startShared(values())).mode, "SHARED");
  const html = renderSupportTime(f.controller.getState());
  assert.match(html, /Manual time is awaiting verified assignment history/);
});

test("W11 manual Dubai local input is converted to explicit UTC and keeps total minutes", async () => {
  const f = await fixture(), result = await f.controller.saveManual(manualValues());
  assert.equal(result.status, "completed");
  const payload = f.calls.at(-1).payload;
  assert.equal(payload.endedAt, "2026-12-02T06:00:00.000Z");
  assert.equal(payload.minutes, 60);
  assert.equal(payload.tasks.length, 2);
  assert.equal(f.verified.length, 1);
  assert.equal(f.controller.getState().manualCommand, null);
  assert.match(f.controller.getState().notice, /Draft non-billable ERP time verified/);
});

test("W11 manual boundaries reject missing description, invalid duration and future or old intervals", async () => {
  for (const patch of [
    { minutes: 0 }, { minutes: 721 }, { minutes: 1.5 }, { description: "x" },
    { endedAt: "not-a-date" }, { endedAt: "2026-12-03T10:00" }, { endedAt: "2026-10-01T10:00" },
  ]) {
    const f = await fixture(), before = f.calls.length;
    assert.equal(await f.controller.saveManual(manualValues(patch)), null);
    const dateOnly = ["2026-12-03T10:00", "2026-10-01T10:00"].includes(patch.endedAt);
    assert.equal(f.calls.length, before + (dateOnly ? 1 : 0));
    assert.equal(f.calls.slice(before).some(call => call.method === "POST"), false);
    assert.equal(f.controller.getState().manualCommand, null);
  }
});

test("manual time refreshes an idle snapshot before accepting newly finished work", async () => {
  const f = await fixture();
  f.data.serverNow = f.data.multi.serverNow = "2026-12-02T08:10:00.000Z";
  const before = f.calls.length;
  const result = await f.controller.saveManual(manualValues({ minutes: 5, endedAt: "2026-12-02T12:05" }));
  assert.equal(result.status, "completed", f.controller.getState().error);
  assert.deepEqual(f.calls.slice(before).map(call => [call.path, call.method || "GET"]), [
    ["/api/support/time", "GET"], ["/api/support/time/manual", "POST"],
  ]);
  assert.equal(f.calls.at(-1).payload.endedAt, "2026-12-02T08:05:00.000Z");
  assert.equal(f.calls.at(-1).payload.requestId, "multi-ui-request-1");
  assert.equal(f.controller.getState().manualDraft, null);
});

test("manual clock-read failure retains entered selections, weights and escaped draft without a new command", async () => {
  let reads = 0;
  const f = await fixture({ handle: path => {
    if (path === "/api/support/time" && ++reads === 2)
      throw Object.assign(new Error("Clock read interrupted"), { status: 503 });
  } });
  const input = manualValues({ tasks: [{ taskId: "TASK-2", weight: 3 }, { taskId: "TASK-1", weight: 1 }],
    description: 'Retained <draft> & actual work' });
  assert.equal(await f.controller.saveManual(input), null);
  assert.equal(f.controller.getState().manualCommand, null);
  assert.deepEqual(f.controller.getState().manualDraft, input);
  assert.equal(f.calls.some(call => call.method === "POST"), false);
  const html = renderSupportMultiTime(f.controller.getState()).match(/<form data-time-manual-save>(.*?)<\/form>/s)[1];
  assert.match(html, /value="TASK-2" selected/);
  assert.match(html, /name="weight:TASK-2"[^>]*value="3"/);
  assert.match(html, /name="minutes" value="60"/);
  assert.match(html, /name="endedAt" value="2026-12-02T10:00"/);
  assert.match(html, /value="Retained &lt;draft&gt; &amp; actual work"/);
  const retried = await f.controller.saveManual(input);
  assert.equal(retried.status, "completed");
  assert.equal(f.calls.at(-1).payload.requestId, "multi-ui-request-1");
  assert.equal(f.controller.getState().manualDraft, null);
});

test("manual future and expired intervals use the fresh clock and preserve their editable draft", async () => {
  for (const endedAt of ["2026-12-02T12:20", "2026-11-01T12:09"]) {
    const f = await fixture();
    f.data.serverNow = f.data.multi.serverNow = "2026-12-02T08:10:00.000Z";
    const input = manualValues({ endedAt, minutes: 1 });
    assert.equal(await f.controller.saveManual(input), null);
    assert.match(f.controller.getState().error, /prior 31 days/);
    assert.deepEqual(f.controller.getState().manualDraft, input);
    assert.equal(f.controller.getState().manualCommand, null);
    assert.equal(f.calls.some(call => call.method === "POST"), false);
  }
});

test("manual preflight rejects missing clocks, changed scope and withdrawn availability before POST", async () => {
  for (const change of [
    data => { data.serverNow = ""; data.multi.serverNow = ""; },
    data => { data.erpUser = "other@example.test"; },
    data => { data.multi.manualAvailable = false; },
    data => { data.catalog.tasks[0].available = false; },
  ]) {
    const f = await fixture(); change(f.data);
    assert.equal(await f.controller.saveManual(manualValues()), null);
    assert.ok(f.controller.getState().error);
    assert.equal(f.controller.getState().manualCommand, null);
    assert.equal(f.calls.some(call => call.method === "POST"), false);
  }
});

test("manual clock timeout cannot dispatch a request or apply a late read", async () => {
  const pending = deferred(); let reads = 0, expire;
  const f = await fixture({ controllerOptions: {
    scheduleReadTimeout: callback => { expire = callback; return 1; }, cancelReadTimeout: () => {},
  }, handle: path => path === "/api/support/time" && ++reads === 2 ? pending.promise : undefined });
  const input = manualValues(), work = f.controller.saveManual(input);
  expire();
  assert.equal(await work, null);
  assert.match(f.controller.getState().error, /Current server time could not be verified/);
  assert.deepEqual(f.controller.getState().manualDraft, input);
  assert.equal(f.controller.getState().manualCommand, null);
  const frozen = f.controller.getState();
  pending.resolve({ ...structuredClone(f.data), serverNow: "2026-12-02T09:00:00.000Z" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.controller.getState(), frozen);
  assert.equal(f.calls.some(call => call.method === "POST"), false);
});

test("account changes during manual preflight discard that account's draft and cannot send its time", async () => {
  const pending = deferred(); let reads = 0;
  const f = await fixture({ handle: path => path === "/api/support/time" && ++reads === 2 ? pending.promise : undefined });
  const work = f.controller.saveManual(manualValues());
  f.controller.setIdentity({ ...staff, erpUser: "other@example.test" }, "different-session");
  pending.resolve(structuredClone(f.data));
  assert.equal(await work, null);
  assert.equal(f.controller.getState().manualDraft, null);
  assert.equal(f.controller.getState().manualCommand, null);
  assert.equal(f.controller.getState().time, null);
  assert.equal(f.calls.some(call => call.method === "POST"), false);
});

test("W11 durable blocked manual request is shown as unverified without blocking independent development", async () => {
  let submitted;
  const f = await fixture({ handle: (path, args) => {
    if (path.endsWith("/manual")) {
      submitted = args.payload;
      const result = multiResult("MANUAL", submitted, { id: "manual-intake:1", status: "needs_review",
        verified: false, saveState: "NOT_RECORDED", timesheet: null, errorCode: "HISTORICAL_ASSIGNMENT_UNVERIFIED" });
      throw Object.assign(new Error("Historical assignment missing"), { status: 409,
        manual: { requestId: submitted.requestId, persisted: true, state: "PENDING_VALIDATION", result } });
    }
  } });
  assert.equal(await f.controller.saveManual(manualValues()), null);
  assert.equal(f.controller.getState().manualCommand.requestId, submitted.requestId);
  assert.equal(f.controller.getState().time.multi.active[0].saveState, "NOT_RECORDED");
  assert.equal(f.controller.getState().multiCommand, null);
  assert.equal(f.verified.length, 0);
  assert.equal((await f.controller.startIndependent({ taskId: "TASK-3", activity: "Development", description: "Independent work" })).mode, "INDEPENDENT");
  assert.match(renderSupportMultiTime(f.controller.getState()), /ERP time has not been recorded/);
});

test("W11 uncertain manual retry retains the original request and exact payload", async () => {
  let first = true;
  const f = await fixture({ handle: path => {
    if (path.endsWith("/manual") && first) { first = false; throw Object.assign(new Error("Response uncertain"), { status: 503 }); }
  } });
  await f.controller.saveManual(manualValues());
  assert.ok(f.controller.getState().manualCommand);
  const originalDraft = f.controller.getState().manualDraft;
  const before = f.calls.length;
  const clockReads = f.calls.filter(call => call.path === "/api/support/time").length;
  await f.controller.saveManual(manualValues({ minutes: 30 }));
  assert.equal(f.calls.length, before);
  assert.deepEqual(f.controller.getState().manualDraft, originalDraft);
  assert.match(f.controller.getState().error, /Reconcile the existing time request/);
  assert.equal((await f.controller.retryMulti("MANUAL")).verified, true);
  assert.equal(f.calls.filter(call => call.path === "/api/support/time").length, clockReads);
  assert.equal(f.controller.getState().manualDraft, null);
  const posts = f.calls.filter(row => row.path.endsWith("/manual"));
  assert.deepEqual(posts[0].payload, posts[1].payload);
  assert.equal(f.verified.length, 1);
});

test("W11 completed multi-time without exact native verification never becomes a success notice", async () => {
  for (const patch of [{ verified: false }, { saveState: "PENDING" }, { timesheet: null }]) {
    const f = await fixture({ handle: (path, args) => path.endsWith("/manual")
      ? multiResult("MANUAL", args.payload, patch) : undefined });
    assert.equal(await f.controller.saveManual(manualValues()), null);
    assert.equal(f.verified.length, 0);
    assert.equal(f.controller.getState().time.multi.history.length, 0);
    assert.ok(f.controller.getState().manualCommand);
  }
});

test("W11 manual reconciliation replaces an unvalidated receipt by exact request identity", async () => {
  let input;
  const f = await fixture({ handle: (path, args) => {
    if (path.endsWith("/manual")) {
      input = args.payload;
      return multiResult("MANUAL", input, { id: "manual-intake:old", status: "needs_review",
        verified: false, saveState: "NOT_RECORDED", timesheet: null });
    }
    if (path.includes("/manual/") && path.endsWith("/reconcile")) return multiResult("MANUAL", input);
  } });
  await f.controller.saveManual(manualValues());
  const result = await f.controller.multiAction("MANUAL", input.requestId, "reconcile");
  assert.equal(result.id, "MANUAL-1");
  assert.equal(f.controller.getState().time.multi.active.length, 0);
  assert.equal(f.controller.getState().time.multi.history.length, 1);
  assert.equal(f.controller.getState().manualCommand, null);
  assert.equal(f.calls.at(-1).path, "/api/support/time/manual/" + input.requestId + "/reconcile");
  assert.equal(f.verified.length, 1);
});

test("W11 shared Stop pending state retains allocation and only exact verified readback completes it", async () => {
  let input;
  const f = await fixture({ handle: (path, args) => {
    if (path.endsWith("/shared")) input = args.payload;
    if (path.endsWith("/SHARED-1/stop")) return multiResult("SHARED", input, {
      status: "needs_review", verified: false, elapsedSeconds: 3601, saveState: "UNCERTAIN",
      allocation: [{ task: "TASK-1", seconds: 1801 }, { task: "TASK-2", seconds: 1800 }],
    });
    if (path.endsWith("/SHARED-1/reconcile")) return multiResult("SHARED", input, {
      status: "completed", verified: true, elapsedSeconds: 3601, saveState: "VERIFIED", timesheet: "TS-SHARED-1",
      allocation: [{ task: "TASK-1", seconds: 1801 }, { task: "TASK-2", seconds: 1800 }],
    });
  } });
  await f.controller.startShared(values());
  const pending = await f.controller.multiAction("SHARED", "SHARED-1", "stop");
  assert.equal(pending.elapsedSeconds, 3601);
  assert.equal(f.verified.length, 0);
  assert.match(f.controller.getState().notice, /ERP confirmation is pending/);
  const done = await f.controller.multiAction("SHARED", "SHARED-1", "reconcile");
  assert.equal(done.timesheet, "TS-SHARED-1");
  assert.equal(f.verified.length, 1);
});

test("W11 unsupported group actions and unknown IDs cannot issue a request", async () => {
  const f = await fixture(), before = f.calls.length;
  await f.controller.multiAction("MANUAL", "unknown", "stop");
  await f.controller.multiAction("SHARED", "unknown", "reconcile");
  await f.controller.multiAction("OTHER", "unknown", "stop");
  assert.equal(f.calls.length, before);
});

test("W11 independent retry retains its own request ID and only accepts exact verified native clocks", async () => {
  let first = true;
  const f = await fixture({ handle: path => {
    if (path.endsWith("/independent") && first) { first = false; throw Object.assign(new Error("Start uncertain"), { status: 503 }); }
  } });
  const input = { taskId: "TASK-1", activity: "Development", description: "Independent clock work" };
  await f.controller.startIndependent(input);
  assert.ok(f.controller.getState().multiCommand);
  const result = await f.controller.retryMulti("INDEPENDENT");
  assert.equal(result.mode, "INDEPENDENT");
  const calls = f.calls.filter(row => row.path.endsWith("/independent"));
  assert.deepEqual(calls[0].payload, calls[1].payload);
  assert.equal(f.controller.getState().time.active.length, 1);
});

test("W11 renderer exposes explicit Dubai manual dates, frozen requests and escaped allocation text", async () => {
  const f = await fixture(), state = f.controller.getState();
  const malicious = '<img src=x onerror="alert(1)">';
  state.time.catalog.tasks[0].title = malicious;
  state.time.catalog.tasks[0].id = malicious;
  state.time.activities[0].name = malicious;
  state.time.multi.active = [{
    ...scope, id: malicious, requestId: malicious, mode: "SHARED", status: "needs_review",
    elapsedSeconds: 3601, saveState: "UNCERTAIN", errorCode: malicious, tasks: [{ taskId: malicious }],
    allocation: [{ task: malicious, seconds: 1201 }, { task: "TASK-2", seconds: 2400 }],
  }];
  const html = renderSupportMultiTime(state);
  assert.match(html, /Work ended \(Dubai time\)/);
  assert.match(html, /20m 1s/);
  assert.match(html, /data-multi-action="reconcile"/);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img|<script>/);
});

test("W11 a foreign multi workspace fails identity validation even when single time identity is correct", async () => {
  const f = await fixture();
  f.data.multi.erpUser = "other@example.test";
  assert.equal(await f.controller.loadTime(), null);
  assert.match(f.controller.getState().error, /shared time workspace identity/);
});


test("fresh partial catalogs support eligible shared/manual/independent work without enabling unavailable rows", async () => {
  for (const kind of ["SHARED", "MANUAL", "INDEPENDENT"]) {
    const f = await fixture();
    Object.assign(f.data.catalog, { status: "partial", complete: false });
    await f.controller.loadTime();
    const result = kind === "SHARED" ? await f.controller.startShared(values()) : kind === "MANUAL"
      ? await f.controller.saveManual(manualValues()) : await f.controller.startIndependent(values({ taskId: "TASK-1" }));
    assert.ok(result, f.controller.getState().error);
    assert.match(renderSupportTime(f.controller.getState()), /data-time-shared-start/);
  }
  const f = await fixture();
  Object.assign(f.data.catalog, { status: "partial", complete: false });
  f.data.catalog.tasks[0].available = false;
  await f.controller.loadTime(); const before = f.calls.length;
  assert.equal(await f.controller.saveManual(manualValues()), null);
  assert.equal(f.calls.length, before);
  assert.doesNotMatch(renderSupportTime(f.controller.getState()), /value="TASK-1"/);
});


const rejectedMultiStart = (kind, payload, patch = {}) => Object.assign(new Error("An existing timer is active."), {
  status: 409, timer: { schemaVersion: 1, outcome: "NOT_STARTED", reason: "ACTIVE_TIMER_CONFLICT", verified: true,
    ...scope, requestId: payload.requestId, mode: kind,
    ...(kind === "SHARED" ? { tasks: payload.tasks } : { taskId: payload.taskId, applicationId: payload.applicationId }), ...patch },
});

test("independent browser payload contains only route-supported fields and cannot override native Project", async () => {
  const f = await fixture();
  await f.controller.startIndependent(values({ taskId: "TASK-1", projectId: "INJECTED-PROJECT" }));
  const payload = f.calls.at(-1).payload;
  assert.deepEqual(Object.keys(payload).sort(), ["activity", "applicationId", "description", "requestId", "taskId"]);
  assert.equal(payload.taskId, "TASK-1"); assert.equal(payload.applicationId, "APP-1");
  assert.equal(f.controller.getState().multiCommand, null);
});

test("proven new independent/shared active-clock rejection releases only that draft and preserves existing clocks", async () => {
  for (const kind of ["INDEPENDENT", "SHARED"]) {
    const f = await fixture({ handle: (path, args) => {
      if (path.endsWith("/" + kind.toLowerCase())) throw rejectedMultiStart(kind, args.payload);
    } });
    f.data.active = [{ ...scope, id: "EXISTING-CLOCK", taskId: "TASK-3", mode: "SINGLE", status: "running" }];
    await f.controller.loadTime();
    const run = value => kind === "SHARED" ? f.controller.startShared(value) : f.controller.startIndependent(value);
    assert.equal(await run(values({ taskId: "TASK-1" })), null);
    assert.equal(f.controller.getState().multiCommand, null);
    assert.equal(f.controller.getState().notice, "");
    assert.equal(f.controller.getState().time.active[0].id, "EXISTING-CLOCK");
    assert.equal(f.controller.getState().time.active[0].status, "running");
    const first = f.calls.at(-1).payload.requestId;
    await run(values({ taskId: "TASK-1", description: "Edited work description" }));
    assert.notEqual(f.calls.at(-1).payload.requestId, first);
    assert.equal(f.controller.getState().multiCommand, null);
  }
});

test("generic 4xx and mismatched rejection identities retain immutable independent requests", async () => {
  for (const problem of [
    payload => Object.assign(new Error("Generic validation rejection"), { status: 422 }),
    payload => Object.assign(new Error("Generic conflict"), { status: 409 }),
    payload => rejectedMultiStart("INDEPENDENT", payload, { erpUser: "someone-else@example.test" }),
    payload => rejectedMultiStart("INDEPENDENT", payload, { requestId: "different-request-id" }),
    payload => rejectedMultiStart("INDEPENDENT", payload, { taskId: "TASK-OTHER" }),
  ]) {
    const f = await fixture({ handle: (path, args) => {
      if (path.endsWith("/independent")) throw problem(args.payload);
    } });
    await f.controller.startIndependent(values({ taskId: "TASK-1" }));
    const pending = f.controller.getState().multiCommand, before = f.calls.length;
    assert.equal(pending.uncertain, true);
    await f.controller.startIndependent(values({ taskId: "TASK-2" }));
    assert.equal(f.calls.length, before);
    assert.equal(f.controller.getState().multiCommand.requestId, pending.requestId);
  }
});

test("lost independent or shared Start response cannot be downgraded by a later exact rejection proof", async () => {
  for (const kind of ["INDEPENDENT", "SHARED"]) {
    let attempts = 0;
    const f = await fixture({ handle: (path, args) => {
      if (!path.endsWith("/" + kind.toLowerCase())) return;
      if (++attempts === 1) throw new Error("Response lost after dispatch");
      throw rejectedMultiStart(kind, args.payload);
    } });
    await (kind === "SHARED" ? f.controller.startShared(values()) : f.controller.startIndependent(values({ taskId: "TASK-1" })));
    const pending = f.controller.getState().multiCommand;
    await f.controller.retryMulti(kind);
    assert.equal(f.controller.getState().multiCommand.requestId, pending.requestId);
    assert.equal(f.controller.getState().multiCommand.uncertain, true);
    assert.deepEqual(f.controller.getState().multiCommand.input, pending.input);
    assert.equal(attempts, 2);
  }
});

test("local description validation stays editable without creating a pending multi-time command", async () => {
  for (const kind of ["INDEPENDENT", "SHARED", "MANUAL"]) {
    const f = await fixture(), before = f.calls.length;
    const invalid = { ...(kind === "MANUAL" ? manualValues() : values()), taskId: "TASK-1", description: "   " };
    await (kind === "MANUAL" ? f.controller.saveManual(invalid) : kind === "SHARED" ? f.controller.startShared(invalid) : f.controller.startIndependent(invalid));
    assert.equal(f.calls.length, before);
    assert.equal(f.controller.getState().multiCommand, null);
    assert.equal(f.controller.getState().manualCommand, null);
  }
});

test("raw manual drafts keep blank weights, blank minutes and Dubai wall-clock text without keystroke renders", async () => {
  const changes = [];
  const f = await fixture({ controllerOptions: { onChange: (state, meta) => changes.push({ state, meta }) } });
  const raw = { tasks: [{ taskId: "TASK-2", weight: "" }, { taskId: "TASK-1", weight: "3" }],
    weights: { "TASK-1": "3", "TASK-2": "", "TASK-3": "07" }, activity: "Development",
    description: "  Unsent <manual> & details  ", minutes: "", endedAt: "2026-12-02T10:45" };
  const before = changes.length, requests = f.calls.length;
  assert.equal(f.controller.setTimeDraft("MANUAL", raw), true);
  assert.equal(changes.length, before); assert.equal(f.calls.length, requests);
  assert.deepEqual(f.controller.getState().manualDraft, raw);
  assert.deepEqual(f.controller.getState().timeDrafts.MANUAL, raw);
  await f.controller.loadTime();
  assert.deepEqual(f.controller.getState().manualDraft, raw);
  const form = renderSupportMultiTime(f.controller.getState()).match(/<form data-time-manual-save>(.*?)<\/form>/s)[1];
  assert.match(form, /name="weight:TASK-2"[^>]*value=""/);
  assert.match(form, /name="weight:TASK-3"[^>]*value="07"/);
  assert.match(form, /name="minutes" value=""/);
  assert.match(form, /name="endedAt" value="2026-12-02T10:45"/);
  assert.match(form, /value="  Unsent &lt;manual&gt; &amp; details  "/);
  assert.equal(await f.controller.saveManual(raw), null);
  assert.match(f.controller.getState().error, /Effort weights/);
  assert.deepEqual(f.controller.getState().manualDraft, raw);
  assert.equal(f.controller.getState().manualCommand, null);
  assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
  const blankMinutes = { ...raw, tasks: [{ taskId: "TASK-1", weight: "3" }], weights: { "TASK-1": "3" } };
  assert.equal(await f.controller.saveManual(blankMinutes), null);
  assert.match(f.controller.getState().error, /1–720 total minutes/);
  assert.deepEqual(f.controller.getState().manualDraft, blankMinutes);
  assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
});

test("manual running, paused and discarded receipts cannot clear a draft or claim verified completion", async t => {
  for (const status of ["running", "paused", "discarded"]) await t.test(status, async () => {
    let malformed = true;
    const events = [];
    const f = await fixture({ controllerOptions: { onChange: (state, meta) => events.push({ state, meta }) },
      handle: (path, args) => path === "/api/support/time/manual" && malformed
        ? multiResult("MANUAL", args.payload, { status, verified: true, saveState: "VERIFIED", timesheet: "TS-INVALID-STATE" })
        : undefined });
    const input = manualValues({ minutes: "60", endedAt: "2026-12-02T10:45" });
    assert.equal(await f.controller.saveManual(input), null);
    const pending = f.controller.getState().manualCommand;
    assert.ok(pending?.requestId);
    assert.match(f.controller.getState().error, /Manual time requires a verified native completion/);
    assert.deepEqual(f.controller.getState().manualDraft, input);
    assert.equal(f.controller.getState().time.multi.history.length, 0);
    assert.equal(f.verified.length, 0);
    assert.equal(events.some(event => event.meta.clearDrafts?.includes("MANUAL")), false);
    malformed = false;
    assert.equal((await f.controller.retryMulti("MANUAL")).verified, true);
    assert.equal(f.controller.getState().manualCommand, null);
    assert.equal(f.controller.getState().manualDraft, null);
    const posts = f.calls.filter(call => call.path === "/api/support/time/manual");
    assert.equal(posts.length, 2); assert.deepEqual(posts[1].payload, posts[0].payload);
    assert.equal(f.verified.length, 1);
  });
});

test("only the matching verified manual reconciliation clears its draft while other forms remain untouched", async () => {
  let input, foreignReceipt = true;
  const events = [];
  const f = await fixture({ controllerOptions: { onChange: (state, meta) => events.push({ state, meta }) },
    handle: (path, args) => {
      if (path === "/api/support/time/manual") {
        input = structuredClone(args.payload);
        return multiResult("MANUAL", input, { id: "manual-intake:retained", status: "needs_review",
          verified: false, saveState: "NOT_RECORDED", timesheet: null });
      }
      if (path.includes("/manual/") && path.endsWith("/reconcile"))
        return multiResult("MANUAL", input, foreignReceipt ? { requestId: "foreign-manual-request" } : {});
    } });
  const otherDrafts = {
    SINGLE: { taskId: "TASK-3", activity: "Development", description: "Single unsent work" },
    SHARED: { tasks: [{ taskId: "TASK-1", weight: "" }], activity: "Development", description: "Shared unsent work" },
    INDEPENDENT: { taskId: "TASK-2", activity: "Development", description: "Independent unsent work" },
  };
  for (const [kind, draft] of Object.entries(otherDrafts)) f.controller.setTimeDraft(kind, draft);
  const raw = manualValues({ minutes: "60", endedAt: "2026-12-02T10:45", tasks: [
    { taskId: "TASK-2", weight: "3" }, { taskId: "TASK-1", weight: "1" }],
    weights: { "TASK-2": "3", "TASK-1": "1" } });
  const receipt = await f.controller.saveManual(raw);
  assert.equal(receipt.status, "needs_review");
  const pending = f.controller.getState().manualCommand;
  assert.equal(pending.input.endedAt, "2026-12-02T06:45:00.000Z");
  assert.equal(f.controller.getState().manualDraft.endedAt, "2026-12-02T10:45");
  const changes = events.length;
  assert.equal(f.controller.setTimeDraft("MANUAL", { ...raw, minutes: "30" }), false);
  assert.equal(events.length, changes);
  assert.deepEqual(f.controller.getState().manualCommand, pending);
  assert.deepEqual(f.controller.getState().manualDraft, raw);
  assert.equal(await f.controller.multiAction("MANUAL", input.requestId, "reconcile"), null);
  assert.deepEqual(f.controller.getState().manualCommand, pending);
  assert.deepEqual(f.controller.getState().manualDraft, raw);
  assert.equal(f.verified.length, 0);
  assert.equal(events.some(event => event.meta.clearDrafts?.includes("MANUAL")), false);
  foreignReceipt = false;
  assert.equal((await f.controller.multiAction("MANUAL", input.requestId, "reconcile")).verified, true);
  const completed = f.controller.getState();
  assert.equal(completed.manualCommand, null); assert.equal(completed.manualDraft, null);
  assert.equal(Object.hasOwn(completed.timeDrafts, "MANUAL"), false);
  assert.deepEqual(completed.timeDrafts, otherDrafts);
  assert.deepEqual(events.filter(event => event.meta.clearDrafts?.length).map(event => event.meta.clearDrafts), [["MANUAL"]]);
  assert.equal(f.verified.length, 1);
});

test("uncertain shared and independent requests freeze capture and clear only their own draft after verified retry", async t => {
  for (const kind of ["SHARED", "INDEPENDENT"]) await t.test(kind, async () => {
    let first = true;
    const path = "/api/support/time/" + kind.toLowerCase(), events = [];
    const f = await fixture({ controllerOptions: { onChange: (state, meta) => events.push({ state, meta }) },
      handle: (route, args) => {
        if (route === path && args.method === "POST" && first) {
          first = false; throw Object.assign(new Error("Synthetic uncertain native Start"), { status: 503 });
        }
      } });
    const drafts = {
      SHARED: { tasks: [{ taskId: "TASK-1", weight: "1" }, { taskId: "TASK-2", weight: "2" }],
        activity: "Development", description: "Shared raw draft" },
      INDEPENDENT: { taskId: "TASK-3", activity: "Development", description: "Independent raw draft" },
      MANUAL: { tasks: [{ taskId: "TASK-1", weight: "" }], weights: { "TASK-1": "" },
        activity: "Development", description: "Unsent manual work", minutes: "", endedAt: "2026-12-02T10:45" },
    };
    for (const [form, draft] of Object.entries(drafts)) f.controller.setTimeDraft(form, draft);
    const start = kind === "SHARED" ? f.controller.startShared : f.controller.startIndependent;
    assert.equal(await start(drafts[kind]), null);
    const pending = f.controller.getState().multiCommand;
    assert.equal(pending.kind, kind); assert.equal(pending.uncertain, true);
    const changes = events.length;
    assert.equal(f.controller.setTimeDraft(kind, { ...drafts[kind], description: "Changed frozen details" }), false);
    assert.equal(events.length, changes);
    assert.deepEqual(f.controller.getState().timeDrafts, drafts);
    assert.equal((await f.controller.retryMulti(kind)).verified, true);
    const expected = structuredClone(drafts); delete expected[kind];
    assert.equal(f.controller.getState().multiCommand, null);
    assert.deepEqual(f.controller.getState().timeDrafts, expected);
    assert.deepEqual(f.controller.getState().manualDraft, drafts.MANUAL);
    assert.deepEqual(events.filter(event => event.meta.clearDrafts?.length).map(event => event.meta.clearDrafts), [[kind]]);
    const posts = f.calls.filter(call => call.path === path && call.method === "POST");
    assert.equal(posts.length, 2); assert.deepEqual(posts[1].payload, posts[0].payload);
  });
});

test("late native manual completion cannot erase or populate the next identity's raw draft", async () => {
  const response = deferred(), started = deferred();
  const f = await fixture({ handle: (path, args) => {
    if (path === "/api/support/time/manual") {
      started.resolve(structuredClone(args.payload)); return response.promise;
    }
  } });
  const work = f.controller.saveManual(manualValues({ minutes: "60", endedAt: "2026-12-02T10:45" }));
  const payload = await started.promise;
  assert.equal(f.controller.getState().busy, true);
  assert.equal(f.controller.setTimeDraft("MANUAL", { description: "disabled controls" }), false);
  assert.equal(f.controller.setIdentity({ ...staff, erpUser: "next-worker@example.test" }, "next-session"), true);
  assert.deepEqual(f.controller.getState().timeDrafts, {});
  const next = { description: "New account unsent manual work", minutes: "", endedAt: "2026-12-02T11:00" };
  assert.equal(f.controller.setTimeDraft("MANUAL", next), true);
  response.resolve(multiResult("MANUAL", payload));
  assert.equal(await work, null);
  assert.deepEqual(f.controller.getState().timeDrafts, { MANUAL: next });
  assert.deepEqual(f.controller.getState().manualDraft, next);
  assert.equal(f.controller.getState().manualCommand, null);
  assert.equal(f.controller.getState().time, null);
  assert.equal(f.verified.length, 0);
});

const retainedManualRow = (patch = {}) => multiResult("MANUAL", {
  requestId: "retained-manual-original-0001",
  tasks: [{ taskId: "TASK-2", projectId: "PROJ-2", applicationId: "APP-2", weight: 2 },
    { taskId: "TASK-1", projectId: "PROJ-1", applicationId: "APP-1", weight: 1 }],
  activity: "Development", description: "Original missed timer work",
  minutes: 89, endedAt: "2026-12-02T06:29:00.000Z",
}, { id: "MANUAL-RETAINED-1", status: "syncing", verified: false, saveState: "PENDING",
  timesheet: null, canRetryOriginal: true, ...patch });
const completedRetainedManual = row => ({ ...structuredClone(row), status: "completed", verified: true,
  saveState: "VERIFIED", timesheet: "TS-RETAINED-ORIGINAL", canRetryOriginal: false });
async function retainedManualUi(row = retainedManualRow(), options = {}) {
  return fixture({ ...options, handle: (path, args, data) => {
    if (path === "/api/support/time" && !args.method) data.multi.active = [structuredClone(row)];
    if (options.handle) {
      const response = options.handle(path, args, data);
      if (response !== undefined) return response;
    }
    if (path === "/api/support/time/manual/" + row.requestId + "/retry") return completedRetainedManual(row);
  } });
}

test("fresh controller loads an original PENDING manual row and retries it only on explicit click", async () => {
  const row = retainedManualRow(), f = await retainedManualUi(row);
  assert.equal(f.controller.getState().manualCommand, null);
  assert.equal(f.calls.some(call => call.method === "POST"), false);
  assert.match(renderSupportMultiTime(f.controller.getState()), /data-multi-action="retry"/);
  const nextDraft = manualValues({ tasks: [{ taskId: "TASK-3" }], minutes: "15", endedAt: "2026-12-02T11:30" });
  f.controller.setTimeDraft("MANUAL", nextDraft);
  const draft = f.controller.getState().manualDraft;
  const result = await f.controller.multiAction("MANUAL", row.requestId, "retry");
  assert.equal(result.verified, true);
  assert.equal(result.id, row.id);
  assert.equal(result.requestId, row.requestId);
  assert.equal(f.controller.getState().manualCommand, null, "Recovery must not generate another request ID.");
  assert.deepEqual(f.controller.getState().manualDraft, draft, "Unrelated unsent work must survive recovery.");
  const posts = f.calls.filter(call => call.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, "/api/support/time/manual/" + row.requestId + "/retry");
  assert.deepEqual(posts[0].payload, {});
  assert.equal(f.controller.getState().time.multi.active.length, 0);
  assert.equal(f.verified.length, 1);
  assert.doesNotMatch(renderSupportMultiTime(f.controller.getState()), /data-multi-action="retry"/);
});

test("retained manual retry suppresses duplicate clicks and requires fresh proof after a lost response", async () => {
  const row = retainedManualRow(), response = deferred();
  const f = await retainedManualUi(row, { handle: path => path.endsWith("/retry") ? response.promise : undefined });
  const first = f.controller.multiAction("MANUAL", row.requestId, "retry");
  assert.equal(await f.controller.multiAction("MANUAL", row.requestId, "retry"), null);
  assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
  response.reject(Object.assign(new Error("Synthetic lost response"), { status: 503 }));
  assert.equal(await first, null);
  assert.equal(f.controller.getState().time.multi.active[0].canRetryOriginal, false);
  assert.equal(await f.controller.multiAction("MANUAL", row.requestId, "retry"), null);
  assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
  assert.doesNotMatch(renderSupportMultiTime(f.controller.getState()), /data-multi-action="retry"/);
  await f.controller.loadTime();
  assert.equal(f.controller.getState().time.multi.active[0].canRetryOriginal, true);
  assert.equal(f.calls.filter(call => call.method === "POST").length, 1, "A status reload is read-only.");
});

test("fresh retained manual rows cannot retry uncertain, dispatched, recorded, unowned or unavailable work", async t => {
  const cases = [
    ["uncertain", { saveState: "UNCERTAIN" }], ["dispatched", { saveState: "DISPATCHED" }],
    ["verified", { saveState: "VERIFIED", status: "completed", verified: true, timesheet: "TS-DONE" }],
    ["unvalidated", { saveState: "NOT_RECORDED" }], ["no retry proof", { canRetryOriginal: false }],
    ["other owner", { erpUser: "other@example.test" }], ["other site", { erpSite: "https://other.fixture.test" }],
    ["completed inconsistent row", { status: "completed" }], ["native receipt exists", { timesheet: "TS-EXISTS" }],
    ["manual unavailable", {}, data => { data.multi.manualAvailable = false; }],
    ["writer unavailable", {}, data => { data.available = false; }],
  ];
  for (const [name, patch, change] of cases) await t.test(name, async () => {
    const row = retainedManualRow(patch);
    const f = await retainedManualUi(row, { handle: (path, args, data) => {
      if (path === "/api/support/time" && !args.method) change?.(data);
    } });
    assert.doesNotMatch(renderSupportMultiTime(f.controller.getState()), /data-multi-action="retry"/);
    assert.equal(await f.controller.multiAction("MANUAL", row.requestId, "retry"), null);
    assert.equal(f.calls.some(call => call.method === "POST"), false);
    assert.equal(f.verified.length, 0);
  });
});

test("retained manual retry accepts only the same frozen identity, selection and interval receipt", async t => {
  for (const [name, mutate] of [
    ["owner", result => { result.erpUser = "other@example.test"; }],
    ["request", result => { result.requestId = "another-original-request"; }],
    ["intent", result => { result.id = "DIFFERENT-SAVE-INTENT"; }],
    ["selection", result => { result.tasks.reverse(); }],
    ["duration", result => { result.elapsedSeconds++; }],
    ["interval", result => { result.endedAt = "2026-12-02T06:30:00.000Z"; }],
    ["description", result => { result.description = "Different work"; }],
    ["unverified completion", result => { result.verified = false; }],
  ]) await t.test(name, async () => {
    const row = retainedManualRow(), receipt = completedRetainedManual(row);
    mutate(receipt);
    const f = await retainedManualUi(row, { handle: path => path.endsWith("/retry") ? receipt : undefined });
    assert.equal(await f.controller.multiAction("MANUAL", row.requestId, "retry"), null);
    assert.equal(f.verified.length, 0);
    assert.equal(f.controller.getState().time.multi.history.length, 0);
    assert.equal(f.controller.getState().time.multi.active[0].id, row.id);
  });
});

test("an uncertain retry receipt leaves the original manual row reconciliation-only", async () => {
  const row = retainedManualRow(), uncertain = { ...row, status: "needs_review", saveState: "UNCERTAIN", canRetryOriginal: false };
  const f = await retainedManualUi(row, { handle: path => path.endsWith("/retry") ? uncertain : undefined });
  assert.equal((await f.controller.multiAction("MANUAL", row.requestId, "retry")).saveState, "UNCERTAIN");
  const html = renderSupportMultiTime(f.controller.getState());
  assert.match(html, /data-multi-action="reconcile"/);
  assert.doesNotMatch(html, /data-multi-action="retry"/);
  assert.equal(f.verified.length, 0);
});

test("retrying an older retained row preserves another pending manual command and draft", async () => {
  const row = retainedManualRow();
  const f = await retainedManualUi(row, { handle: path => {
    if (path === "/api/support/time/manual") throw Object.assign(new Error("Synthetic pending other command"), { status: 503 });
  } });
  await f.controller.saveManual(manualValues({ description: "Separate newer work" }));
  const before = f.controller.getState();
  assert.ok(before.manualCommand);
  assert.notEqual(before.manualCommand.requestId, row.requestId);
  assert.equal((await f.controller.multiAction("MANUAL", row.requestId, "retry")).verified, true);
  assert.deepEqual(f.controller.getState().manualCommand, before.manualCommand);
  assert.deepEqual(f.controller.getState().manualDraft, before.manualDraft);
});

test("an account change during retained retry ignores the former account's late receipt", async () => {
  const row = retainedManualRow(), response = deferred();
  const f = await retainedManualUi(row, { handle: path => path.endsWith("/retry") ? response.promise : undefined });
  const pending = f.controller.multiAction("MANUAL", row.requestId, "retry");
  f.controller.setIdentity({ ...staff, erpUser: "next-worker@example.test" }, "next-session");
  const next = { description: "Next account draft", minutes: "", endedAt: "2026-12-02T11:00" };
  f.controller.setTimeDraft("MANUAL", next);
  response.resolve(completedRetainedManual(row));
  assert.equal(await pending, null);
  assert.equal(f.controller.getState().time, null);
  assert.deepEqual(f.controller.getState().manualDraft, next);
  assert.equal(f.verified.length, 0);
});

test("error receipts cannot alter frozen manual work or restore retry without matching proof", async t => {
  for (const [name, mutate] of [
    ["selection", result => { result.tasks[0].applicationId = "OTHER-APP"; }],
    ["interval", result => { result.startedAt = "2026-12-02T04:00:00.000Z"; }],
    ["owner", result => { result.erpUser = "other@example.test"; }],
  ]) await t.test(name, async () => {
    const row = retainedManualRow(), changed = structuredClone(row); mutate(changed);
    const f = await retainedManualUi(row, { handle: path => {
      if (path.endsWith("/retry")) throw Object.assign(new Error("Pre-dispatch failure"), { status: 409, timer: changed });
    } });
    assert.equal(await f.controller.multiAction("MANUAL", row.requestId, "retry"), null);
    const retained = f.controller.getState().time.multi.active[0];
    assert.deepEqual(retained.tasks, row.tasks);
    assert.equal(retained.startedAt, row.startedAt);
    assert.equal(retained.erpUser, row.erpUser);
    assert.equal(retained.canRetryOriginal, false);
    assert.equal(f.verified.length, 0);
  });
});

test("a matching retained PENDING error receipt restores only the original manual retry", async () => {
  const row = retainedManualRow();
  const f = await retainedManualUi(row, { handle: path => {
    if (path.endsWith("/retry")) throw Object.assign(new Error("Pre-dispatch history check failed"),
      { status: 409, timer: structuredClone(row) });
  } });
  assert.equal(await f.controller.multiAction("MANUAL", row.requestId, "retry"), null);
  assert.equal(f.controller.getState().time.multi.active[0].canRetryOriginal, true);
  assert.equal(f.controller.getState().manualCommand, null);
  assert.match(renderSupportMultiTime(f.controller.getState()), /data-multi-action="retry"/);
  assert.equal(f.verified.length, 0);
});
