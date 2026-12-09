import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { TimeSessionStore } from "../server/vendor/devpulse/time-session-store.mjs";
import { createSupportDevPulseTimer } from "../server/support-devpulse-timer.js";
import { createSupportMultiTime } from "../server/support-multi-time.js";

const SITE = "https://erp.fixture.test", USER = "worker@example.test";
const SCOPE = Object.freeze({ erpSite: SITE, erpUser: USER });
const task = index => ({ taskId: "TASK-MULTI-" + index, projectId: "PROJ-MULTI-" + index,
  applicationId: "APP-MULTI-" + index });
const selected = (count = 3) => Array.from({ length: count }, (_, index) => task(index + 1));
const sharedInput = (patch = {}) => ({
  requestId: "shared-request-0001", tasks: selected(), activity: "Development",
  description: "Authorized shared work", ...patch,
});
const copy = value => JSON.parse(JSON.stringify(value));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "support-multi-time-")), path = join(dir, "authoritative-ledger.sqlite");
  const handles = [];
  const state = { now: Date.UTC(2026, 11, 2, 8, 0, 0) + 123, allowed: true, approved: true,
    assigned: true, employee: true, historical: true, writer: true, historicalStart: Date.UTC(2026, 9, 1),
    timeZone: "America/Adak", hoursPrecision: 3, schemaRevision: "fixture-schema-v1", schemaReviewed: true,
    company: "Fixture Company", appName: "Original application", nativeIntervals: [], posted: [], docs: new Map(),
    validations: [], overlapReads: 0 };
  const open = () => { const store = new TimeSessionStore(path, { now: () => state.now }); handles.push(store); return store; };
  let store = open();
  const providers = {
    historicalAssignmentsAvailable: true,
    async validate(scope, meta) {
      state.validations.push(meta);
      if (!state.allowed) throw Object.assign(new Error("Staff capability revoked"), { status: 403 });
      if (state.onValidate) {
        const override = await state.onValidate(scope, meta);
        if (override !== undefined) return override;
      }
      const company = state.company;
      return { verified: true, erpSite: SITE, erpUser: scope.erpUser, company,
        taskId: meta.taskId, projectId: meta.projectId, approved: state.approved, taskStatus: "Working",
        assignment: state.assigned ? { name: (state.toDoPrefix || "TODO-") + meta.taskId, reference_type: "Task",
          reference_name: meta.taskId, allocated_to: scope.erpUser, status: "Open" } : null,
        application: { applicationId: meta.applicationId, code: "APP", name: state.appName, category: "WEB", revision: 1 },
        employee: state.employee ? { name: "EMP-1", user_id: scope.erpUser, company } : null,
        historicalAssignment: state.historical ? {
          verified: true, complete: true, taskId: meta.taskId, erpUser: scope.erpUser,
          intervals: [{ fromMs: state.historicalStart, toMs: null, sourceId: "TODO-HISTORY-" + meta.taskId }],
        } : null };
    },
    async authorizeAssignmentFreeze(scope, boundary) {
      if (state.onFreezeAuthorization) return state.onFreezeAuthorization(scope, boundary);
      return { verified: state.allowed, complete: true, erpSite: SITE, erpUser: scope.erpUser,
        isAdmin: scope.erpUser === "admin@example.test", taskId: boundary.taskId,
        previousAssignee: boundary.previousAssignee, toDoIds: boundary.toDoIds };
    },
    async assertWriter() {
      return { verified: state.writer, exclusive: state.writer, previousWriterFenced: state.writer,
        erpSite: SITE, ledgerId: "multi-fixture-ledger", writerId: "support-v2" };
    },
    async readNativeTimeSchema() {
      return { verified: true, reviewed: state.schemaReviewed, erpSite: SITE,
        timeZone: state.timeZone, hoursPrecision: state.hoursPrecision, revision: state.schemaRevision };
    },
    async listActivities() { return { complete: true, activities: [{ name: "Development" }, { name: "Support" }] }; },
    async createTimesheet(scope, body) {
      state.posted.push(copy(body));
      if (state.onPost) return state.onPost(scope, body);
      const name = "TS-MULTI-" + state.posted.length;
      const doc = { ...copy(body), name, total_billable_hours: 0 };
      for (const line of doc.time_logs) line.hours = Number(line.hours.toFixed(state.hoursPrecision));
      state.docs.set(name, doc);
      return { name };
    },
    async readTimesheet(scope, id) { return state.onRead ? state.onRead(scope, id) : copy(state.docs.get(id) || null); },
    async resolveSaveIntent(scope, query) {
      return state.onResolve ? state.onResolve(scope, query) : {
        complete: true, matches: [...state.docs.values()].filter(doc =>
          doc.time_logs.some(line => line.description.includes(query.correlation))).map(doc => ({ name: doc.name })),
      };
    },
    async readOverlaps(scope, range) {
      state.overlapReads++;
      return state.onOverlaps ? state.onOverlaps(scope, range) : {
        complete: true, erpSite: SITE, erpUser: scope.erpUser, intervals: copy(state.nativeIntervals),
      };
    },
  };
  const build = (target = store) => {
    const timer = createSupportDevPulseTimer({ erpSite: SITE, store: target, providers,
      writerConfigured: true, ledgerId: "multi-fixture-ledger" });
    return { timer, multi: createSupportMultiTime({ erpSite: SITE, store: target, timer, providers }) };
  };
  let built = build();
  const manualInput = (patch = {}) => ({
    requestId: "manual-request-0001", tasks: selected(2), activity: "Development",
    description: "Historical assigned work", minutes: 60, endedAt: new Date(Math.floor(state.now / 1000) * 1000 - 3600000).toISOString(),
    ...patch,
  });
  t.after(() => { for (const handle of handles) { try { handle.db.close(); } catch {} } rmSync(dir, { recursive: true, force: true }); });
  return {
    get store() { return store; }, get timer() { return built.timer; }, get multi() { return built.multi; },
    state, providers, build, open, manualInput, advance: ms => { state.now += ms; },
    intent: id => store.db.prepare("SELECT * FROM support_timer_saves WHERE session_id=?").get(id),
    binding: id => store.db.prepare("SELECT * FROM support_multi_time_bindings WHERE session_id=?").get(id),
    reopen() { store.db.close(); store = open(); built = build(); return built; },
  };
}

test("W11 reuses the exact pinned DevPulse shared allocator and state methods", () => {
  const base = new URL("../server/vendor/devpulse/", import.meta.url);
  const provenance = JSON.parse(readFileSync(new URL("W11-PROVENANCE.json", base)));
  assert.deepEqual(provenance.modules.map(row => row.file), ["shared-time.mjs"]);
  for (const row of provenance.modules) {
    assert.equal(createHash("sha256").update(readFileSync(new URL(row.file, base))).digest("hex"), row.sha256);
    assert.equal(row.changes, "none");
  }
});

test("a different database or unavailable writer never creates simulated shared success", async t => {
  const f = fixture(t), unrelated = new TimeSessionStore(":memory:");
  t.after(() => unrelated.db.close());
  const module = createSupportMultiTime({ erpSite: SITE, store: unrelated, timer: f.timer, providers: f.providers });
  assert.equal(module.available, false);
  assert.throws(() => module.startShared(SCOPE, sharedInput()), { status: 503 });
  assert.equal(unrelated.db.prepare("SELECT 1 FROM sqlite_master WHERE name='shared_sessions'").get(), undefined);
});

test("shared Start requires 2–8 unique tasks, valid weights, activity and description", async t => {
  const f = fixture(t);
  for (const patch of [
    { tasks: selected(1) }, { tasks: selected(9) }, { tasks: [task(1), task(1)] },
    { tasks: [{ ...task(1), weight: 0 }, task(2)] }, { tasks: [{ ...task(1), weight: 1.5 }, task(2)] },
    { description: "" }, { activity: "Unknown Activity" },
  ]) await assert.rejects(f.multi.startShared(SCOPE, sharedInput(patch)), { status: 422 });
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM shared_sessions").get().n, 0);
});

test("pending approval, missing assignment, Employee or exclusive writer blocks shared Start", async t => {
  const f = fixture(t);
  for (const [key, status] of [["approved", 403], ["assigned", 403], ["employee", 422], ["writer", 503]]) {
    f.state[key] = false;
    await assert.rejects(f.multi.startShared(SCOPE, sharedInput()), { status });
    f.state[key] = true;
  }
  f.state.schemaReviewed = false;
  await assert.rejects(f.multi.startShared(SCOPE, sharedInput()), { status: 503 });
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM shared_sessions").get().n, 0);
});

test("all selected tasks require one ERP Company and exact Employee", async t => {
  const f = fixture(t);
  const original = f.providers.validate;
  f.providers.validate = async (scope, meta) => {
    const proof = await original(scope, meta);
    if (meta.taskId === task(2).taskId) {
      proof.company = "Other Company";
      proof.employee = { ...proof.employee, company: "Other Company" };
    }
    return proof;
  };
  const independent = f.build();
  await assert.rejects(independent.multi.startShared(SCOPE, sharedInput()), { status: 422 });
  assert.equal(f.state.posted.length, 0);
});

test("shared Start idempotency freezes ordered tasks, weights and application snapshots", async t => {
  const f = fixture(t), input = sharedInput();
  const [one, two] = await Promise.all([f.multi.startShared(SCOPE, input), f.multi.startShared(SCOPE, input)]);
  assert.equal(one.id, two.id);
  assert.equal(one.mode, "SHARED");
  assert.equal(one.tasks.length, 3);
  await assert.rejects(f.multi.startShared(SCOPE, { ...input, tasks: [...input.tasks].reverse() }), { status: 409 });
  assert.throws(() => f.store.db.exec("UPDATE shared_sessions SET tasks_json='[]'"), /frozen/);
  assert.throws(() => f.store.db.exec("UPDATE support_multi_time_bindings SET company='Other'"), /immutable/);
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM shared_sessions").get().n, 1);
});

test("3601 shared seconds conserve exactly 1201+1200+1200 with native timezone and rounded-hours readback", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput());
  f.advance(3601000);
  const result = await f.multi.stopShared(SCOPE, started.id);
  assert.equal(result.status, "completed");
  assert.equal(result.verified, true);
  assert.equal(result.elapsedSeconds, 3601);
  assert.deepEqual(result.allocation.map(row => row.seconds), [1201, 1200, 1200]);
  assert.equal(f.state.posted.length, 1);
  const body = f.state.posted[0];
  assert.equal(body.docstatus, 0);
  assert.equal(body.employee, "EMP-1");
  assert.equal(body.time_logs[0].from_time, "2026-12-01 22:00:00");
  assert.equal(body.time_logs.reduce((sum, line) => sum + line.hours * 3600, 0), 3601);
  assert.ok(body.time_logs.every(line => line.is_billable === 0 && line.billable_hours === 0));
  assert.match(body.time_logs[0].description, /Original application/);
  assert.match(body.time_logs[0].description, /\[Support UTC 2026-12-02T08:00:00.000Z/);
  assert.equal(f.intent(started.id).seconds, 3601);
  assert.equal(JSON.parse(f.intent(started.id).native_schema_json).timeZone, "America/Adak");
});

test("weighted shared allocation preserves order ties and exact measured seconds", async t => {
  const f = fixture(t);
  const started = await f.multi.startShared(SCOPE, sharedInput({
    tasks: [{ ...task(1), weight: 1 }, { ...task(2), weight: 2 }, { ...task(3), weight: 1 }],
  }));
  f.advance(4000000);
  const result = await f.multi.stopShared(SCOPE, started.id);
  assert.deepEqual(result.allocation.map(row => row.seconds), [1000, 2000, 1000]);
});

test("four shared hours across two tasks record two hours each without multiplying time", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput({ tasks: selected(2) }));
  f.advance(4 * 3600000);
  const result = await f.multi.stopShared(SCOPE, started.id);
  assert.deepEqual(result.allocation.map(row => row.seconds), [7200, 7200]);
  assert.equal(result.elapsedSeconds, 14400);
  assert.equal(f.state.posted[0].time_logs.reduce((sum, row) => sum + row.hours, 0), 4);
});

test("shared pause excludes idle and a renamed app does not rewrite frozen attribution", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput({ tasks: selected(2) }));
  f.advance(60000);
  assert.equal((await f.multi.pauseShared(SCOPE, started.id)).elapsedSeconds, 60);
  f.advance(120000);
  assert.equal((await f.multi.status(SCOPE)).active[0].elapsedSeconds, 60);
  f.state.appName = "Renamed current application";
  await f.multi.resumeShared(SCOPE, started.id);
  f.advance(40000);
  const result = await f.multi.stopShared(SCOPE, started.id);
  assert.equal(result.elapsedSeconds, 100);
  assert.deepEqual(result.allocation.map(row => row.seconds), [50, 50]);
  assert.doesNotMatch(JSON.stringify(f.state.posted), /Renamed current application/);
  const body = f.state.posted[0];
  assert.ok(body.time_logs.every(row => row.description.includes("Original application")));
});

test("shared Resume requires fresh approval and native assignment while Stop retains previously elapsed work", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput());
  f.advance(60000);
  await f.multi.pauseShared(SCOPE, started.id);
  f.state.approved = false; f.state.assigned = false;
  await assert.rejects(f.multi.resumeShared(SCOPE, started.id), { status: 403 });
  const result = await f.multi.stopShared(SCOPE, started.id);
  assert.equal(result.elapsedSeconds, 60);
  assert.equal(result.status, "completed");
});

test("shared clock and common SaveIntent freeze together before any native POST", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput());
  f.advance(60000);
  f.state.onPost = async (_scope, body) => {
    const row = f.store.db.prepare("SELECT * FROM shared_sessions WHERE id=?").get(started.id);
    assert.equal(row.status, "syncing");
    assert.equal(row.active_since_ms, null);
    assert.equal(row.elapsed_ms, 60000);
    assert.equal(f.intent(started.id).state, "DISPATCHED");
    assert.equal(f.intent(started.id).seconds, 60);
    f.state.docs.set("TS-ATOMIC", { ...copy(body), name: "TS-ATOMIC" });
    return { name: "TS-ATOMIC" };
  };
  const result = await f.multi.stopShared(SCOPE, started.id);
  assert.equal(result.timesheet, "TS-ATOMIC");
});

test("double Stop across devices dispatches exactly one shared native Timesheet", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput());
  f.advance(60000);
  const entered = deferred(), finish = deferred();
  f.state.onPost = async (_scope, body) => {
    entered.resolve();
    await finish.promise;
    f.state.docs.set("TS-CONCURRENT", { ...copy(body), name: "TS-CONCURRENT" });
    return { name: "TS-CONCURRENT" };
  };
  const first = f.multi.stopShared(SCOPE, started.id);
  await entered.promise;
  const other = f.build(f.open());
  const pending = await other.multi.stopShared(SCOPE, started.id);
  assert.equal(pending.verified, false);
  finish.resolve();
  const result = await first;
  assert.equal(result.verified, true);
  assert.equal(f.state.posted.length, 1);
});

test("uncertain shared POST and restart use the same writer's read-only reconciliation", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput());
  f.advance(60000);
  f.state.onPost = async (_scope, body) => {
    f.state.docs.set("TS-LOST-ACK", { ...copy(body), name: "TS-LOST-ACK" });
    throw new Error("Response lost");
  };
  const pending = await f.multi.stopShared(SCOPE, started.id);
  assert.equal(pending.status, "needs_review");
  assert.equal(pending.elapsedSeconds, 60);
  f.reopen();
  const done = await f.multi.reconcileShared(SCOPE, started.id);
  assert.equal(done.status, "completed");
  assert.equal(done.timesheet, "TS-LOST-ACK");
  assert.equal(f.state.posted.length, 1);
});

test("a native validation rejection preserves shared elapsed evidence without bypassing ERP or repeating POST", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput());
  f.advance(123000);
  f.state.onPost = async () => { throw Object.assign(new Error("Native overlap validation rejected"), { status: 409 }); };
  const pending = await f.multi.stopShared(SCOPE, started.id);
  assert.equal(pending.status, "needs_review");
  assert.equal(pending.elapsedSeconds, 123);
  await f.multi.stopShared(SCOPE, started.id);
  assert.equal(f.state.posted.length, 1);
  assert.equal(f.store.db.prepare("SELECT SUM(to_ms-from_ms) AS ms FROM shared_segments WHERE session_id=?").get(started.id).ms, 123000);
});

test("zero shared duration creates no ERP row and too-short allocation freezes exact evidence for review", async t => {
  const f = fixture(t), empty = await f.multi.startShared(SCOPE, sharedInput());
  const discarded = await f.multi.stopShared(SCOPE, empty.id);
  assert.equal(discarded.status, "discarded");
  assert.equal(discarded.saveState, "ZERO_DURATION");
  const short = await f.multi.startShared(SCOPE, sharedInput({ requestId: "shared-too-short-0002" }));
  f.advance(1000);
  const pending = await f.multi.stopShared(SCOPE, short.id);
  assert.equal(pending.status, "needs_review");
  assert.equal(pending.elapsedSeconds, 1);
  assert.equal(pending.errorCode, "ALLOCATION_TOO_SHORT");
  f.advance(100000);
  assert.equal((await f.multi.reconcileShared(SCOPE, short.id)).elapsedSeconds, 1);
  assert.equal(f.state.posted.length, 0);
});

test("manual single and shared time use the same native SaveIntent writer with exact allocation", async t => {
  for (const count of [1, 3]) {
    const f = fixture(t), result = await f.multi.manual(SCOPE, f.manualInput({ tasks: selected(count) }));
    assert.equal(result.mode, "MANUAL");
    assert.equal(result.status, "completed");
    assert.equal(result.verified, true);
    assert.equal(result.elapsedSeconds, 3600);
    assert.deepEqual(result.allocation.map(row => row.seconds), Array(count).fill(3600 / count));
    assert.equal(f.state.posted.length, 1);
    assert.equal(f.intent(result.id).seconds, 3600);
    assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 0);
    assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_timer_saves").get().n, 1);
  }
});

test("manual duration, age, explicit timezone, activity and actual description boundaries are enforced", async t => {
  const f = fixture(t);
  for (const patch of [
    { minutes: 0 }, { minutes: 721 }, { minutes: 1.5 }, { description: "x" }, { description: "x".repeat(501) },
    { activity: "" }, { activity: "Unconfigured" }, { endedAt: "2026-12-02T06:00:00" },
    { endedAt: new Date(f.state.now + 100000).toISOString() },
    { endedAt: new Date(f.state.now - 31 * 86400000 + 1000).toISOString() },
  ]) await assert.rejects(f.multi.manual(SCOPE, f.manualInput(patch)), { status: 422 });
  assert.equal(f.state.posted.length, 0);
});

test("manual time requires verified historical assignment covering the entire interval", async t => {
  const f = fixture(t);
  f.state.historical = false;
  await assert.rejects(f.multi.manual(SCOPE, f.manualInput()), error => error.status === 409 && error.manual?.persisted === true);
  f.state.historical = true;
  f.state.historicalStart = Date.parse(f.manualInput().endedAt) - 30 * 60000;
  await assert.rejects(f.multi.manual(SCOPE, f.manualInput()), { status: 409 });
  assert.equal(f.state.posted.length, 0);
});

test("completed and currently unassigned work is permitted only with exact historical assignment evidence", async t => {
  const f = fixture(t);
  f.state.assigned = false;
  f.state.approved = false;
  const result = await f.multi.manual(SCOPE, f.manualInput());
  assert.equal(result.status, "completed");
  assert.ok(f.state.validations.some(row => row.stage === "manual"));
  assert.equal(f.state.posted.length, 1);
});

test("ERP-only Draft and Submitted overlap both block manual writes; incomplete evidence fails closed", async t => {
  const f = fixture(t), input = f.manualInput(), toMs = Date.parse(input.endedAt);
  for (const docstatus of [0, 1]) {
    f.state.nativeIntervals = [{ id: "ERP-ONLY-" + docstatus, fromMs: toMs - 120000, toMs, docstatus }];
    await assert.rejects(f.multi.manual(SCOPE, input), { status: 409 });
  }
  f.state.onOverlaps = async () => ({ complete: false, erpSite: SITE, erpUser: USER, intervals: [] });
  await assert.rejects(f.multi.manual(SCOPE, input), { status: 503 });
  assert.equal(f.state.posted.length, 0);
});

test("missing native overlap adapter blocks manual only and leaves shared development usable", async t => {
  const f = fixture(t);
  const providers = { ...f.providers }; delete providers.readOverlaps;
  const multi = createSupportMultiTime({ erpSite: SITE, store: f.store, timer: f.timer, providers });
  await assert.rejects(multi.manual(SCOPE, f.manualInput()), { status: 503 });
  assert.equal((await multi.startShared(SCOPE, sharedInput())).status, "running");
  assert.equal((await multi.status(SCOPE)).manualAvailable, false);
});

test("local native timer segments and manual intents prevent duplicate retrospective work", async t => {
  const f = fixture(t), input = f.manualInput();
  const toMs = Date.parse(input.endedAt), fromMs = toMs - 60000;
  f.store.recordManual({ user: USER, project: task(1).projectId, task: task(1).taskId, activity: "Development",
    description: "Previously verified native work", fromMs, toMs, timesheet: "LEGACY-VERIFIED-TS" });
  await assert.rejects(f.multi.manual(SCOPE, input), { status: 409 });
  assert.equal(f.state.posted.length, 0);
});

test("adjacent non-overlapping manual intervals are allowed but overlapping new request IDs are blocked", async t => {
  const f = fixture(t), original = f.manualInput();
  await f.multi.manual(SCOPE, original);
  await assert.rejects(f.multi.manual(SCOPE, { ...original, requestId: "manual-duplicate-0002" }), { status: 409 });
  const adjacent = { ...original, requestId: "manual-adjacent-0003",
    endedAt: new Date(Date.parse(original.endedAt) - 3600000).toISOString() };
  assert.equal((await f.multi.manual(SCOPE, adjacent)).status, "completed");
  assert.equal(f.state.posted.length, 2);
});

test("manual exact retry and lost response recovery never create a second Timesheet", async t => {
  const f = fixture(t), input = f.manualInput();
  f.state.onPost = async (_scope, body) => {
    f.state.docs.set("TS-MANUAL-LOST", { ...copy(body), name: "TS-MANUAL-LOST" });
    throw new Error("Uncertain native response");
  };
  const pending = await f.multi.manual(SCOPE, input);
  assert.equal(pending.status, "needs_review");
  f.reopen();
  const completed = await f.multi.manual(SCOPE, input);
  assert.equal(completed.verified, true);
  assert.equal(completed.timesheet, "TS-MANUAL-LOST");
  assert.equal(f.state.posted.length, 1);
  await assert.rejects(f.multi.manual(SCOPE, { ...input, minutes: 30 }), { status: 409 });
});

test("manual native overlap is checked again immediately before first dispatch", async t => {
  const f = fixture(t), input = f.manualInput(), toMs = Date.parse(input.endedAt);
  f.state.onOverlaps = async () => ({
    complete: true, erpSite: SITE, erpUser: USER,
    intervals: f.state.overlapReads > 1 ? [{ id: "NEW-ERP-ROW", fromMs: toMs - 30000, toMs, docstatus: 0 }] : [],
  });
  await assert.rejects(f.multi.manual(SCOPE, input), { status: 409 });
  const bound = f.store.db.prepare("SELECT * FROM support_multi_time_bindings").get();
  assert.equal(f.intent(bound.session_id).state, "PENDING");
  assert.equal(f.state.posted.length, 0);
});

test("concurrent overlapping manual commands are serialized by durable local intents", async t => {
  const f = fixture(t), input = f.manualInput(), both = deferred();
  let reached = 0;
  f.state.onOverlaps = async () => {
    reached++;
    if (reached === 2) both.resolve();
    if (reached <= 2) await both.promise;
    return { complete: true, erpSite: SITE, erpUser: USER, intervals: [] };
  };
  const results = await Promise.allSettled([
    f.multi.manual(SCOPE, input),
    f.multi.manual(SCOPE, { ...input, requestId: "manual-concurrent-0002" }),
  ]);
  assert.equal(results.filter(row => row.status === "fulfilled").length, 1);
  assert.equal(results.filter(row => row.status === "rejected" && row.reason.status === 409).length, 1);
  assert.equal(f.state.posted.length, 1);
});

test("shared and independent clocks are mutually exclusive and independent clocks are capped at eight", async t => {
  const f = fixture(t);
  const shared = await f.multi.startShared(SCOPE, sharedInput());
  const independent = index => ({ ...task(index), requestId: "independent-request-" + index,
    activity: "Development", description: "Independent assigned work" });
  await assert.rejects(f.multi.startIndependent(SCOPE, independent(4)), { status: 409 });
  await f.multi.stopShared(SCOPE, shared.id);
  const sessions = [];
  for (let index = 1; index <= 8; index++) sessions.push(await f.multi.startIndependent(SCOPE, independent(index)));
  assert.equal(f.store.actives(USER).length, 8);
  assert.ok(sessions.every(row => row.mode === "INDEPENDENT"));
  await assert.rejects(f.multi.startIndependent(SCOPE, independent(9)), { status: 409 });
  await assert.rejects(f.multi.startShared(SCOPE, sharedInput({ requestId: "shared-after-indep-0002" })), { status: 409 });
  assert.equal(f.state.posted.length, 0);
});

test("independent mode preserves each clock on native overlap rejection without bypassing validation", async t => {
  const f = fixture(t);
  const sessions = [];
  for (let index = 1; index <= 2; index++) sessions.push(await f.multi.startIndependent(SCOPE, {
    ...task(index), requestId: "independent-overlap-" + index, activity: "Development", description: "Independent work",
  }));
  f.advance(120000);
  f.state.onPost = async () => { throw Object.assign(new Error("ERP rejected independent overlap"), { status: 409 }); };
  for (const session of sessions) {
    const stopped = await f.timer.stop(SCOPE, session.id);
    assert.equal(stopped.status, "needs_review");
    assert.equal(stopped.elapsedSeconds, 120);
    await f.timer.stop(SCOPE, session.id);
  }
  assert.equal(f.state.posted.length, 2);
  assert.equal(f.store.actives(USER).length, 2);
});

test("different users and sites cannot read, stop or reconcile another shared ledger entry", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput());
  await assert.rejects(f.multi.stopShared({ ...SCOPE, erpUser: "other@example.test" }, started.id), { status: 404 });
  await assert.rejects(f.multi.stopShared({ ...SCOPE, erpSite: "https://other.fixture.test" }, started.id), { status: 401 });
  assert.deepEqual((await f.multi.status({ ...SCOPE, erpUser: "other@example.test" })).active, []);
  assert.equal(f.state.posted.length, 0);
});

test("new native timezone metadata cannot silently rewrite an already frozen allocation", async t => {
  const f = fixture(t), started = await f.multi.startShared(SCOPE, sharedInput());
  f.advance(60000);
  f.state.timeZone = "Asia/Dubai"; f.state.schemaRevision = "changed-native-zone";
  await assert.rejects(f.multi.stopShared(SCOPE, started.id), { status: 503 });
  assert.equal(f.intent(started.id).state, "PENDING");
  assert.equal(JSON.parse(f.intent(started.id).native_schema_json).timeZone, "America/Adak");
  assert.equal(f.state.posted.length, 0);
  assert.equal((await f.multi.status(SCOPE)).active[0].elapsedSeconds, 60);
});

test("legacy shared session is preserved and blocks a second shared clock", async t => {
  const f = fixture(t);
  f.store.db.prepare("INSERT INTO shared_sessions(id,user,tasks_json,activity,description,status,started_ms,active_since_ms,updated_ms)" +
    " VALUES(?,?,?,?,?,'running',?,?,?)").run("LEGACY-SHARED", USER, "[]", "Development", "Existing clock", f.state.now, f.state.now, f.state.now);
  await assert.rejects(f.multi.startShared(SCOPE, sharedInput()), { status: 409 });
  assert.equal((await f.multi.status(SCOPE)).existingLedgerConflict, true);
  assert.equal(f.store.db.prepare("SELECT status FROM shared_sessions WHERE id='LEGACY-SHARED'").get().status, "running");
});


test("independent body fields cannot override the authenticated ERP principal", async t => {
  const f = fixture(t);
  await assert.rejects(f.multi.startIndependent(SCOPE, {
    ...task(1), requestId: "independent-identity-0001", activity: "Development", description: "Scoped work",
    erpUser: "other@example.test",
  }), { status: 422 });
  assert.equal(f.store.actives(USER).length, 0);
  assert.equal(f.store.actives("other@example.test").length, 0);
});


test("unverified historical assignment retains a durable manual intake without a native SaveIntent or success", async t => {
  const f = fixture(t), input = f.manualInput();
  f.state.historical = false;
  await assert.rejects(f.multi.manual(SCOPE, input), error => error.status === 409 && error.manual?.persisted === true);
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_timer_saves").get().n, 0);
  assert.equal(f.state.posted.length, 0);
  f.reopen();
  const pending = await f.multi.reconcileManual(SCOPE, input.requestId);
  assert.equal(pending.saveState, "NOT_RECORDED");
  assert.equal(pending.verified, false);
  assert.equal(pending.errorCode, "HISTORICAL_ASSIGNMENT_UNVERIFIED");
  assert.equal(pending.elapsedSeconds, 3600);
  assert.equal((await f.multi.status(SCOPE)).active[0].requestId, input.requestId);
  f.state.historical = true;
  const result = await f.multi.manual(SCOPE, input);
  assert.equal(result.status, "completed");
  assert.equal(f.state.posted.length, 1);
});

test("W07 reassignment freezes the entire shared selection at one audited boundary without reallocation or automatic save", async t => {
  const f = fixture(t), input = sharedInput(), started = await f.multi.startShared(SCOPE, input);
  f.advance(120000);
  const boundary = { erpSite: SITE, actor: "admin@example.test", requestId: "shared-assignment-boundary-001",
    taskId: task(2).taskId, previousAssignee: USER, toDoIds: ["TODO-" + task(2).taskId],
    boundaryMs: Math.floor(f.state.now / 1000) * 1000, boundaryBasis: "AUTHORIZED_PRE_REMOVE" };
  const admin = { erpSite: SITE, erpUser: boundary.actor };
  const originalSelection = f.store.db.prepare("SELECT tasks_json FROM shared_sessions WHERE id=?").get(started.id).tasks_json;
  const receipt = await f.multi.freezeAssignment(admin, boundary);
  assert.equal(receipt.verified, true); assert.deepEqual(receipt.frozenSessionIds, [started.id]);
  assert.equal(f.state.posted.length, 0); assert.equal(f.intent(started.id), undefined);
  f.advance(300000);
  const laterBoundary = { ...boundary, requestId: "shared-assignment-boundary-002",
    taskId: task(1).taskId, toDoIds: ["TODO-" + task(1).taskId],
    boundaryMs: Math.floor(f.state.now / 1000) * 1000 };
  const laterReceipt = await f.multi.freezeAssignment(admin, laterBoundary);
  assert.equal(laterReceipt.verified, true);
  assert.equal(laterReceipt.boundaryMs, boundary.boundaryMs + 300000);
  assert.equal(f.store.db.prepare("SELECT ended_ms FROM shared_sessions WHERE id=?").get(started.id).ended_ms,
    boundary.boundaryMs, "A later member handoff must preserve the original interval end");
  f.reopen();
  assert.deepEqual(await f.multi.freezeAssignment(admin, boundary), receipt);
  const state = await f.multi.status(SCOPE);
  assert.equal(state.active[0].status, "paused"); assert.equal(state.active[0].elapsedSeconds, 120);
  await assert.rejects(f.multi.resumeShared(SCOPE, started.id), { status: 409 });
  assert.equal(f.store.db.prepare("SELECT tasks_json FROM shared_sessions WHERE id=?").get(started.id).tasks_json, originalSelection);
  const stopped = await f.multi.stopShared(SCOPE, started.id);
  assert.equal(stopped.verified, true); assert.equal(stopped.elapsedSeconds, 120);
  assert.deepEqual(stopped.allocation.map(row => row.seconds), [40,40,40]);
  assert.equal(stopped.endedAt, new Date(boundary.boundaryMs).toISOString());
  assert.equal(f.state.posted.length, 1);
  assert.equal(f.timer.assignmentCutoffFor(SCOPE, started.id, task(2).taskId,
    { name: "TODO-" + task(2).taskId }).verified, true);
});


test("shared active-clock proof is issued before binding while matching replay retains its real timer", async t => {
  const f = fixture(t);
  const original = await f.multi.startIndependent(SCOPE, { ...task(1), requestId: "independent-existing-clock",
    activity: "Development", description: "Existing assigned work" });
  const before = copy(f.store.get(original.id, USER)), input = sharedInput();
  await assert.rejects(f.multi.startShared(SCOPE, input), error => {
    assert.equal(error.status, 409);
    assert.deepEqual(error.timer, { schemaVersion: 1, outcome: "NOT_STARTED", reason: "ACTIVE_TIMER_CONFLICT", verified: true,
      ...SCOPE, requestId: input.requestId, mode: "SHARED", tasks: input.tasks.map(row => ({ ...row, weight: 1 })) });
    return true;
  });
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_multi_time_bindings").get().n, 0);
  assert.deepEqual(copy(f.store.get(original.id, USER)), before); assert.equal(f.state.posted.length, 0);
  const shared = fixture(t), first = await shared.multi.startShared(SCOPE, input);
  assert.equal((await shared.multi.startShared(SCOPE, input)).id, first.id);
  await assert.rejects(shared.multi.startShared(SCOPE, sharedInput({ requestId: "new-shared-conflict-request" })), error => {
    assert.equal(error.timer?.outcome, "NOT_STARTED"); return true;
  });
  assert.equal(shared.store.db.prepare("SELECT COUNT(*) AS n FROM support_multi_time_bindings").get().n, 1);
});

function statusInterlock(f) {
  const generations=new Map(), fences=new Set(), control={afterValidation:null};
  const fail=()=>{throw Object.assign(Error("Synthetic Task status generation changed"),{status:409,code:"TASK_STATUS_REVIEW_REQUIRED"});};
  const capture=taskId=>{if(fences.has(taskId))fail();return Object.freeze({taskId,generation:generations.get(taskId)||0});};
  f.providers.captureTaskStatusGuard=capture;
  f.providers.assertTaskStatusGuard=(taskId,guard)=>{const current=capture(taskId);if(!guard||guard.taskId!==taskId||guard.generation!==current.generation)fail();};
  f.providers.assertLocalWriter=()=>({verified:f.state.writer,exclusive:f.state.writer,previousWriterFenced:f.state.writer,
    erpSite:SITE,ledgerId:"multi-fixture-ledger",writerId:"support-v2"});
  const original=f.providers.validate;
  f.providers.validate=async(scope,meta)=>{
    const guard=["start","resume","manual"].includes(meta.stage)?capture(meta.taskId):null;
    const proof=await original(scope,meta);
    if(control.afterValidation)await control.afterValidation(meta);
    return guard?{...proof,taskStatusGuard:guard}:proof;
  };
  control.acquire=taskId=>{generations.set(taskId,(generations.get(taskId)||0)+1);fences.add(taskId);};
  control.release=taskId=>{generations.set(taskId,(generations.get(taskId)||0)+1);fences.delete(taskId);};
  return control;
}

test("status idle proof detects Shared members and pending manual work across owners without changing them",async t=>{
  const f=fixture(t);statusInterlock(f);const {timer,multi}=f.build(),other={...SCOPE,erpUser:"other-owner@fixture.test"};
  const target={taskId:task(1).taskId,projectId:task(1).projectId,company:f.state.company};
  const row=await multi.startShared(other,sharedInput());
  const before=copy(f.store.db.prepare("SELECT * FROM shared_sessions WHERE id=?").get(row.id));
  assert.throws(()=>timer.assertTaskStatusIdle(SCOPE,target),{code:"TASK_STATUS_TIME_PENDING"});
  assert.deepEqual(copy(f.store.db.prepare("SELECT * FROM shared_sessions WHERE id=?").get(row.id)),before);
  assert.equal(timer.assertTaskStatusIdle(SCOPE,{...target,taskId:"UNRELATED-TASK"}).noUnresolvedTime,true);
  f.advance(60000);await multi.stopShared(other,row.id);
  assert.equal(timer.assertTaskStatusIdle(SCOPE,target).noUnresolvedTime,true);
  f.state.historical=false;
  await assert.rejects(()=>multi.manual(other,f.manualInput()),{status:409});
  assert.throws(()=>timer.assertTaskStatusIdle(SCOPE,target),{code:"TASK_STATUS_TIME_PENDING"});
  assert.equal(f.state.posted.length,1);
});
test("Shared Start and Resume enforce every member's generation at the final synchronous commit",async t=>{
  for(const action of ["start","resume"])await t.test(action,async child=>{
    const f=fixture(child),guard=statusInterlock(f),{timer,multi}=f.build();let row;
    if(action==="resume"){row=await multi.startShared(SCOPE,sharedInput());f.advance(60000);await multi.pauseShared(SCOPE,row.id);}
    const entered=deferred(),release=deferred();
    guard.afterValidation=async meta=>{if(meta.stage===action&&meta.taskId===task(2).taskId){entered.resolve();await release.promise;}};
    const work=action==="start"?multi.startShared(SCOPE,sharedInput()):multi.resumeShared(SCOPE,row.id);await entered.promise;
    guard.acquire(task(1).taskId);guard.release(task(1).taskId);
    const rejected=assert.rejects(()=>work,{code:"TASK_STATUS_REVIEW_REQUIRED"});release.resolve();await rejected;
    if(action==="start")assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM shared_sessions").get().n,0);
    else assert.equal(f.store.db.prepare("SELECT status FROM shared_sessions WHERE id=?").get(row.id).status,"paused");
    assert.equal(f.state.posted.length,0);assert.equal(timer.supportsTaskStatusInterlock,true);
  });
});
test("manual intake cannot appear behind a status fence and an old validation cannot create a SaveIntent after release",async t=>{
  const f=fixture(t),guard=statusInterlock(f),{timer,multi}=f.build(),input=f.manualInput();
  guard.acquire(task(1).taskId);
  await assert.rejects(()=>multi.manual(SCOPE,input),{code:"TASK_STATUS_REVIEW_REQUIRED"});
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM support_manual_intakes").get().n,0);
  guard.release(task(1).taskId);
  const entered=deferred(),release=deferred();
  guard.afterValidation=async meta=>{if(meta.stage==="manual"&&meta.taskId===task(2).taskId){entered.resolve();await release.promise;}};
  const work=multi.manual(SCOPE,input);await entered.promise;
  assert.throws(()=>timer.assertTaskStatusIdle(SCOPE,{...task(1),company:f.state.company}),{code:"TASK_STATUS_TIME_PENDING"});
  guard.acquire(task(1).taskId);guard.release(task(1).taskId);
  const rejected=assert.rejects(()=>work,{code:"TASK_STATUS_REVIEW_REQUIRED"});release.resolve();await rejected;
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM support_timer_saves").get().n,0);
  assert.equal(f.store.db.prepare("SELECT state FROM support_manual_intakes").get().state,"BLOCKED");
  assert.equal(f.state.posted.length,0);
  guard.afterValidation=null;
  const result=await multi.manual(SCOPE,input);assert.equal(result.status,"completed");assert.equal(f.state.posted.length,1);
});
test("unknown or oversized Shared/manual selection cannot produce a false empty-time proof",async t=>{
  for(const kind of ["shared","manual","oversized"])await t.test(kind,async child=>{
    const f=fixture(child);statusInterlock(f);const {timer,multi}=f.build();
    if(kind==="shared"){
      const row=await multi.startShared(SCOPE,sharedInput());
      f.store.db.exec("DROP TRIGGER support_multi_shared_selection_immutable");
      f.store.db.prepare("UPDATE shared_sessions SET tasks_json='invalid' WHERE id=?").run(row.id);
    }else{
      f.state.historical=false;await assert.rejects(()=>multi.manual(SCOPE,f.manualInput()));
      f.store.db.exec("DROP TRIGGER support_manual_intake_immutable");
      f.store.db.prepare("UPDATE support_manual_intakes SET payload_json=?").run(kind==="manual"?"{}":"x".repeat(65537));
    }
    assert.throws(()=>timer.assertTaskStatusIdle(SCOPE,{...task(8),company:f.state.company}),{code:"TASK_STATUS_TIME_UNVERIFIED"});
    assert.equal(f.state.posted.length,0);
  });
});

test("Shared Start/Resume and manual commit retain the exact fresh native guards without persisting them as assignment history",async t=>{
  for(const kind of ["shared","manual"])await t.test(kind,async child=>{
    const f=fixture(child);statusInterlock(f);
    const validated=[],committed=[],validate=f.providers.validate,check=f.providers.assertTaskStatusGuard;
    f.providers.validate=async(scope,meta)=>{
      const proof=await validate(scope,meta);
      if(proof.taskStatusGuard)validated.push({stage:meta.stage,taskId:meta.taskId,guard:proof.taskStatusGuard});
      return proof;
    };
    f.providers.assertTaskStatusGuard=(taskId,guard)=>{
      const original=validated.find(proof=>proof.taskId===taskId&&proof.guard===guard);
      if(original)committed.push(original);
      return check(taskId,guard);
    };
    const {multi}=f.build();let result;
    if(kind==="shared"){
      result=await multi.startShared(SCOPE,sharedInput());
      assert.equal(result.status,"running");
      assert.deepEqual(committed.filter(proof=>proof.stage==="start").map(proof=>proof.taskId),selected().map(task=>task.taskId));
      f.advance(60000);await multi.pauseShared(SCOPE,result.id);await multi.resumeShared(SCOPE,result.id);
      const resumed=committed.filter(proof=>proof.stage==="resume");
      assert.deepEqual(resumed.map(proof=>proof.taskId),selected().map(task=>task.taskId));
      for(const proof of resumed)assert.notStrictEqual(proof.guard,committed.find(value=>value.stage==="start"&&value.taskId===proof.taskId).guard);
      assert.equal(f.state.posted.length,0);
    }else{
      result=await multi.manual(SCOPE,f.manualInput());
      assert.equal(result.status,"completed");assert.equal(f.state.posted.length,1);
      assert.deepEqual(committed.filter(proof=>proof.stage==="manual").map(proof=>proof.taskId),selected(2).map(task=>task.taskId));
    }
    const history=JSON.parse(f.binding(result.id).proof_json);
    assert.ok(history.every(proof=>JSON.stringify(Object.keys(proof).sort())===JSON.stringify(["assignment","taskId"])));
    assert.ok(history.every(proof=>!Object.hasOwn(proof,"taskStatusGuard")));
  });
});

async function pendingOriginalManual(t, patch = {}) {
  const f = fixture(t), input = f.manualInput({ minutes: 89, ...patch });
  const toMs = Date.parse(input.endedAt);
  f.state.onOverlaps = async () => ({
    complete: true, erpSite: SITE, erpUser: USER,
    intervals: f.state.overlapReads > 1
      ? [{ id: "PRE-DISPATCH-OVERLAP", fromMs: toMs - 1000, toMs, docstatus: 0 }] : [],
  });
  await assert.rejects(f.multi.manual(SCOPE, input), { status: 409 });
  f.state.onOverlaps = null;
  const b = f.store.db.prepare("SELECT * FROM support_multi_time_bindings WHERE request_id=?").get(input.requestId);
  assert.equal(f.intent(b.session_id).state, "PENDING");
  assert.equal(f.state.posted.length, 0);
  return { ...f, fixture: f, input, originalBinding: copy(b), originalIntent: copy(f.intent(b.session_id)) };
}

test("retained manual retry survives store reopen and uses the identical original native intent", async t => {
  const retained = await pendingOriginalManual(t, {
    tasks: [{ ...task(2), weight: 2 }, { ...task(1), weight: 1 }],
  });
  const { fixture: f, input, originalBinding, originalIntent } = retained;
  f.reopen();
  const visible = (await f.multi.status(SCOPE)).active.find(row => row.requestId === input.requestId);
  assert.equal(visible.canRetryOriginal, true);
  assert.equal(visible.saveState, "PENDING");
  assert.equal(visible.elapsedSeconds, 89 * 60);
  assert.equal(f.state.posted.length, 0, "Reload must never dispatch a retained manual intent.");
  assert.equal(Object.hasOwn(visible, "body"), false);
  assert.equal(Object.hasOwn(visible, "payload_json"), false);
  const completed = await f.multi.retryManual(SCOPE, input.requestId);
  assert.equal(completed.id, originalBinding.session_id);
  assert.equal(completed.requestId, input.requestId);
  assert.equal(completed.verified, true);
  assert.equal(completed.canRetryOriginal, false);
  assert.equal(completed.elapsedSeconds, visible.elapsedSeconds);
  assert.deepEqual(f.state.posted, [JSON.parse(originalIntent.body_json)]);
  assert.deepEqual(copy(f.binding(completed.id)), originalBinding);
  assert.equal(f.intent(completed.id).body_json, originalIntent.body_json);
  assert.equal(f.intent(completed.id).body_hash, originalIntent.body_hash);
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_timer_saves").get().n, 1);
});

test("retained manual retry rejects other owners, sites, unknown IDs and revoked access without dispatch", async t => {
  const { fixture: f, input } = await pendingOriginalManual(t);
  await assert.rejects(f.multi.retryManual({ ...SCOPE, erpUser: "other@example.test" }, input.requestId), { status: 404 });
  await assert.rejects(f.multi.retryManual({ ...SCOPE, erpSite: "https://other.fixture.test" }, input.requestId), { status: 401 });
  await assert.rejects(f.multi.retryManual(SCOPE, "manual-missing-original"), { status: 404 });
  await assert.rejects(f.multi.retryManual(SCOPE, "bad"), { status: 422 });
  f.state.allowed = false;
  await assert.rejects(f.multi.retryManual(SCOPE, input.requestId), { status: 403 });
  assert.equal(f.state.posted.length, 0);
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_multi_time_bindings").get().n, 1);
});

test("retained manual retry cannot promote an unvalidated intake or a shared request", async t => {
  const f = fixture(t), input = f.manualInput();
  f.state.historical = false;
  await assert.rejects(f.multi.manual(SCOPE, input), { status: 409 });
  await assert.rejects(f.multi.retryManual(SCOPE, input.requestId), { status: 404 });
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_timer_saves").get().n, 0);
  f.state.historical = true;
  const shared = await f.multi.startShared(SCOPE, sharedInput());
  await assert.rejects(f.multi.retryManual(SCOPE, shared.requestId), { status: 404 });
  assert.equal(f.state.posted.length, 0);
});

test("two concurrent original manual retries share one atomic dispatch and unchanged frozen body", async t => {
  const { fixture: f, input, originalIntent } = await pendingOriginalManual(t);
  const both = deferred(); let reached = 0;
  f.state.onValidate = async (_scope, meta) => {
    if (meta.stage === "manual" && meta.taskId === task(1).taskId) {
      if (++reached === 2) both.resolve();
      await both.promise;
    }
  };
  const results = await Promise.all([
    f.multi.retryManual(SCOPE, input.requestId), f.multi.retryManual(SCOPE, input.requestId),
  ]);
  assert.equal(reached, 2);
  assert.ok(results.some(result => result.verified));
  const verified = await f.multi.reconcileManual(SCOPE, input.requestId);
  assert.equal(verified.verified, true);
  assert.equal(f.state.posted.length, 1);
  assert.deepEqual(f.state.posted[0], JSON.parse(originalIntent.body_json));
  assert.equal(f.intent(verified.id).body_hash, originalIntent.body_hash);
});

test("manual retry refuses an already dispatched or verified intent and never repeats its native POST", async t => {
  const { fixture: f, input } = await pendingOriginalManual(t);
  const dispatched = deferred(), release = deferred();
  f.state.onPost = async (_scope, body) => {
    dispatched.resolve();
    await release.promise;
    const name = "TS-ORIGINAL-RETRY";
    f.state.docs.set(name, { ...copy(body), name });
    return { name };
  };
  const first = f.multi.retryManual(SCOPE, input.requestId);
  await dispatched.promise;
  await assert.rejects(f.multi.retryManual(SCOPE, input.requestId),
    error => error.status === 409 && error.timer.saveState === "DISPATCHED" && !error.timer.canRetryOriginal);
  release.resolve();
  const completed = await first;
  assert.equal(completed.verified, true);
  await assert.rejects(f.multi.retryManual(SCOPE, input.requestId),
    error => error.status === 409 && error.timer.saveState === "VERIFIED" && !error.timer.canRetryOriginal);
  assert.equal(f.state.posted.length, 1);
});

test("uncertain original manual retry exposes reconciliation only and preserves one native create", async t => {
  const { fixture: f, input } = await pendingOriginalManual(t);
  f.state.onPost = async (_scope, body) => {
    f.state.docs.set("TS-ORIGINAL-UNCERTAIN", { ...copy(body), name: "TS-ORIGINAL-UNCERTAIN" });
    throw new Error("Synthetic lost native response");
  };
  const pending = await f.multi.retryManual(SCOPE, input.requestId);
  assert.equal(pending.saveState, "UNCERTAIN");
  assert.equal(pending.canRetryOriginal, false);
  f.reopen();
  await assert.rejects(f.multi.retryManual(SCOPE, input.requestId), { status: 409 });
  assert.equal((await f.multi.reconcileManual(SCOPE, input.requestId)).verified, true);
  assert.equal(f.state.posted.length, 1);
});

test("original manual retry preserves every pre-dispatch time validation gate", async t => {
  const gates = [
    ["active timer", 409, async f => f.multi.startIndependent(SCOPE, {
      ...task(3), requestId: "retained-retry-active-clock", activity: "Development", description: "Current assigned work",
    })],
    ["assignment history", 409, f => { f.state.historical = false; }],
    ["local overlap", 409, (f, input) => {
      const toMs = Date.parse(input.endedAt);
      f.store.recordManual({ user: USER, project: task(1).projectId, task: task(1).taskId,
        activity: "Development", description: "Verified earlier native work", fromMs: toMs - 1000,
        toMs, timesheet: "TS-LOCAL-OVERLAP" });
    }],
    ["native overlap", 409, (f, input) => {
      const toMs = Date.parse(input.endedAt);
      f.state.nativeIntervals = [{ id: "TS-NEW-NATIVE-OVERLAP", fromMs: toMs - 1000, toMs, docstatus: 0 }];
    }],
    ["native mapping", 503, f => { f.state.schemaRevision = "changed-native-schema"; }],
    ["frozen company", 409, f => { f.state.company = "Changed Fixture Company"; }],
    ["exclusive writer", 503, f => { f.state.writer = false; }],
    ["activity", 422, f => { f.providers.listActivities = async () => ({ complete: true, activities: [] }); }],
    ["31-day interval", 422, f => { f.advance(32 * 86400000); }],
  ];
  for (const [label, status, change] of gates) await t.test(label, async t => {
    const { fixture: f, input, originalBinding, originalIntent } = await pendingOriginalManual(t);
    await change(f, input);
    await assert.rejects(f.multi.retryManual(SCOPE, input.requestId), { status });
    assert.equal(f.intent(originalBinding.session_id).state, "PENDING");
    assert.equal(f.intent(originalBinding.session_id).body_hash, originalIntent.body_hash);
    assert.deepEqual(copy(f.binding(originalBinding.session_id)), originalBinding);
    assert.equal(f.state.posted.length, 0);
  });
});
