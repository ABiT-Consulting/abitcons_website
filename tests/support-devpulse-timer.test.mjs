import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { TimeSessionStore } from "../server/vendor/devpulse/time-session-store.mjs";
import { createSupportDevPulseTimer, verifySupportTimesheet } from "../server/support-devpulse-timer.js";
import { MAX_SUPPORT_NATIVE_TIME_ROWS } from "../server/support-time-writer.js";

const SITE = "https://erp.fixture.test";
const USER = "engineer@example.test";
const CTX = Object.freeze({ erpSite: SITE, erpUser: USER });
const INPUT = Object.freeze({ ...CTX, requestId: "timer-request-00001", taskId: "TASK-TEST-1",
  projectId: "PROJ-TEST-1", applicationId: "APP-TEST-1", activity: "Development", description: "Synthetic assigned work" });
const clone = value => JSON.parse(JSON.stringify(value));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "support-devpulse-"));
  const path = join(dir, "existing-authoritative-ledger.sqlite");
  const handles = [];
  const state = { now: Date.UTC(2026, 11, 2, 5, 0, 0) + 123, allowed: true, approved: true, assigned: true,
    employee: true, writer: true, posted: [], docs: new Map(), validations: [] };
  const open = () => { const store = new TimeSessionStore(path, { now: () => state.now }); handles.push(store); return store; };
  let store = open();
  const providers = {
    async validate(scope, meta) {
      state.validations.push(meta.stage);
      if (!state.allowed) throw Object.assign(new Error("Staff capability revoked"), { status: 403 });
      if (state.onValidate) return state.onValidate(scope, meta);
      return { verified: true, erpSite: SITE, erpUser: scope.erpUser, approved: state.approved,
        taskId: meta.taskId, projectId: meta.projectId, company: "Fixture Company", taskStatus: "Working",
        assignment: state.assigned ? { name: state.toDoId || "TODO-TEST-1", reference_type: "Task", reference_name: meta.taskId,
          allocated_to: scope.erpUser, status: "Open" } : null,
        application: { applicationId: meta.applicationId, name: "Fixture app", code: "APP", category: "WEB", revision: 1 },
        employee: state.employee ? { name: "EMP-TEST-1", user_id: scope.erpUser, company: "Fixture Company" } : null };
    },
    async authorizeAssignmentFreeze(scope, boundary) {
      if (state.onFreezeAuthorization) return state.onFreezeAuthorization(scope, boundary);
      return { verified: state.allowed, complete: true, erpSite: SITE, erpUser: scope.erpUser,
        isAdmin: scope.erpUser === "admin@example.test", taskId: boundary.taskId,
        previousAssignee: boundary.previousAssignee, toDoIds: boundary.toDoIds };
    },
    async assertWriter() {
      return { verified: state.writer, exclusive: state.writer, previousWriterFenced: state.writer,
        erpSite: SITE, ledgerId: "fixture-ledger-1", writerId: "support-v2" };
    },
    async readNativeTimeSchema() { return state.nativeSchema || { verified: true, reviewed: true, erpSite: SITE,
      timeZone: "Asia/Dubai", hoursPrecision: 9, revision: "fixture-dubai-precision9" }; },
    async listActivities() { return { complete: true, activities: [{ name: "Development" }, { name: "Support" }] }; },
    async createTimesheet(scope, body) {
      state.posted.push(clone(body));
      if (state.onPost) return state.onPost(scope, body);
      const name = "TS-TEST-" + state.posted.length;
      state.docs.set(name, { ...clone(body), name, total_billable_hours: 0 });
      return { name };
    },
    async readTimesheet(scope, id) {
      if (state.onRead) return state.onRead(scope, id);
      return clone(state.docs.get(id) || null);
    },
    async resolveSaveIntent(scope, query) {
      if (state.onResolve) return state.onResolve(scope, query);
      return { complete: true, matches: [...state.docs.values()].filter(doc =>
        doc.time_logs.some(line => line.description.includes(query.correlation))).map(doc => ({ name: doc.name })) };
    },
  };
  const make = (target = store, options = {}) => createSupportDevPulseTimer({
    erpSite: SITE, store: target, providers, writerConfigured: true, ledgerId: "fixture-ledger-1", ...options,
  });
  t.after(() => { for (const x of handles) { try { x.db.close(); } catch {} } rmSync(dir, { recursive: true, force: true }); });
  return { state, providers, make, timer: make(), advance: ms => { state.now += ms; },
    get store() { return store; }, save: id => store.db.prepare("SELECT * FROM support_timer_saves WHERE session_id=?").get(id),
    reopen() { store.db.close(); store = open(); return make(); } };
}

test("W10 reuse: vendored timer sources match the recorded unchanged DevPulse hashes", () => {
  const base = new URL("../server/vendor/devpulse/", import.meta.url);
  const provenance = JSON.parse(readFileSync(new URL("PROVENANCE.json", base)));
  for (const item of provenance.modules) {
    const actual = createHash("sha256").update(readFileSync(new URL(item.file, base))).digest("hex");
    assert.equal(actual, item.sha256);
    assert.equal(item.changes, "none");
  }
});

test("W10 unavailable writer is explicit and creates no simulated Start success", async () => {
  const timer = createSupportDevPulseTimer({ erpSite: SITE });
  assert.equal(timer.available, false);
  assert.equal(timer.supportsIdempotency, false);
  assert.throws(() => timer.start(INPUT), { status: 503 });
  assert.equal((await timer.status(CTX)).complete, false);
});

test("W10 exact native assignment and approval are both required", async t => {
  const f = fixture(t);
  f.state.approved = false;
  await assert.rejects(() => f.timer.start(INPUT), { status: 403 });
  f.state.approved = true; f.state.assigned = false;
  await assert.rejects(() => f.timer.start(INPUT), { status: 403 });
  assert.equal(f.store.actives(USER).length, 0);
  assert.equal(f.state.posted.length, 0);
});

test("W10 missing Employee and writer handoff fail closed", async t => {
  const f = fixture(t);
  f.state.employee = false;
  await assert.rejects(() => f.timer.start(INPUT), { status: 422 });
  f.state.employee = true; f.state.writer = false;
  await assert.rejects(() => f.timer.start(INPUT), { status: 503 });
  assert.equal(f.store.actives(USER).length, 0);
});

test("W10 single Start uses existing ledger, atomic immutable binding, and replay-safe request", async t => {
  const f = fixture(t);
  const [one, two] = await Promise.all([f.timer.start(INPUT), f.timer.start(INPUT)]);
  assert.equal(one.id, two.id);
  assert.equal(one.status, "running");
  assert.equal(f.store.actives(USER).length, 1);
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_timer_requests").get().n, 1);
  assert.equal(f.store.db.prepare("SELECT * FROM support_timer_bindings").get().task_id, INPUT.taskId);
  await assert.rejects(() => f.timer.start({ ...INPUT, activity: "Support" }), { status: 409 });
  assert.throws(() => f.store.db.exec("UPDATE support_timer_bindings SET company='Changed'"), /immutable/);
  assert.throws(() => f.store.db.exec("UPDATE support_timer_requests SET payload_hash='Changed'"), /immutable/);
});

test("W10 separate requests and devices cannot create a second single timer", async t => {
  const f = fixture(t);
  await f.timer.start(INPUT);
  await assert.rejects(() => f.timer.start({ ...INPUT, requestId: "timer-request-00002" }), { status: 409 });
  await assert.rejects(() => f.timer.start({ ...INPUT, requestId: "timer-request-00003", taskId: "TASK-TEST-2" }), { status: 409 });
  assert.equal(f.store.actives(USER).length, 1);
});

test("W10 preexisting legacy timer is preserved and blocks a parallel Support writer session", async t => {
  const f = fixture(t);
  const original = f.store.start({ user: USER, task: "LEGACY-TASK", project: "LEGACY-PROJECT", activity: "Development" }).session;
  await assert.rejects(() => f.timer.start(INPUT), { status: 409 });
  assert.equal(f.store.get(original.id, USER).status, "running");
  const status = await f.timer.status(CTX);
  assert.equal(status.existingLedgerConflict, true);
  assert.deepEqual(status.active, []);
});

test("W10 pending shared session excludes single mode without changing the shared ledger", async t => {
  const f = fixture(t);
  f.store.db.exec("CREATE TABLE shared_sessions(id TEXT,user TEXT,status TEXT)");
  f.store.db.prepare("INSERT INTO shared_sessions VALUES(?,?,?)").run("SHARED-1", USER, "needs_review");
  await assert.rejects(() => f.timer.start(INPUT), { status: 409 });
  assert.equal(f.store.db.prepare("SELECT status FROM shared_sessions").get().status, "needs_review");
});

test("W10 pause/resume reuses DevPulse UTC segments and excludes idle seconds", async t => {
  const f = fixture(t);
  const session = await f.timer.start(INPUT);
  f.advance(60000); const paused = await f.timer.pause(CTX, session.id);
  assert.equal(paused.elapsedSeconds, 60);
  f.advance(120000); assert.equal((await f.timer.status(CTX)).active[0].elapsedSeconds, 60);
  assert.equal((await f.timer.pause(CTX, session.id)).elapsedSeconds, 60);
  await f.timer.resume(CTX, session.id); f.advance(31000);
  const done = await f.timer.stop(CTX, session.id);
  assert.equal(done.status, "completed");
  assert.equal(done.verified, true);
  assert.equal(done.saveState, "VERIFIED");
  assert.equal(done.elapsedSeconds, 91);
  assert.equal(f.state.posted.length, 1);
  assert.equal(f.state.posted[0].time_logs.length, 2);
  assert.equal(f.state.posted[0].time_logs.reduce((sum, line) => sum + line.hours * 3600, 0), 91);
  assert.equal(f.state.posted[0].time_logs[0].from_time, "2026-12-02 09:00:00");
  assert.equal(f.state.posted[0].time_logs[1].from_time, "2026-12-02 09:03:00");
});

test("W10 SaveIntent precedes native POST and forces every row Draft non-billable", async t => {
  const f = fixture(t);
  const session = await f.timer.start(INPUT);
  f.advance(61000);
  f.state.onPost = async (scope, body) => {
    const saved = f.save(session.id);
    assert.equal(saved.state, "DISPATCHED");
    assert.equal(saved.seconds, 61);
    assert.deepEqual(JSON.parse(saved.body_json), body);
    assert.equal(f.store.get(session.id, USER).status, "syncing");
    assert.equal(body.docstatus, 0); assert.equal(body.employee, "EMP-TEST-1");
    assert.equal(body.company, "Fixture Company");
    for (const line of body.time_logs) {
      assert.equal(line.is_billable, 0); assert.equal(line.billable_hours, 0);
      assert.ok(line.description.includes(USER));
      assert.ok(line.description.includes('"applicationId":"APP-TEST-1"'));
      assert.ok(line.description.includes('"seconds":61'));
    }
    f.state.docs.set("TS-EXACT-1", { ...clone(body), name: "TS-EXACT-1", total_billable_hours: 0 });
    return { name: "TS-EXACT-1" };
  };
  const result = await f.timer.stop(CTX, session.id);
  assert.equal(result.timesheet, "TS-EXACT-1");
  assert.throws(() => f.store.db.exec("UPDATE support_timer_saves SET seconds=999"), /immutable/);
  const events = f.store.db.prepare("SELECT event FROM support_timer_audit ORDER BY id").all().map(x => x.event);
  assert.ok(events.indexOf("SAVE_INTENT_FROZEN") < events.indexOf("NATIVE_SAVE_DISPATCHED"));
  assert.ok(events.indexOf("NATIVE_SAVE_DISPATCHED") < events.indexOf("NATIVE_DRAFT_VERIFIED"));
});

test("W10 double Stop and concurrent calls create one native Timesheet", async t => {
  const f = fixture(t);
  const session = await f.timer.start(INPUT); f.advance(60000);
  const wait = deferred();
  f.state.onPost = async (_scope, body) => {
    await wait.promise;
    f.state.docs.set("TS-ONE", { ...clone(body), name: "TS-ONE" });
    return { name: "TS-ONE" };
  };
  const first = f.timer.stop(CTX, session.id);
  // Yield only to the asynchronous provider, never a real timer delay.
  for (let count = 0; count < 20 && !f.state.posted.length; count++) await Promise.resolve();
  assert.equal(f.state.posted.length, 1);
  const second = await f.timer.stop(CTX, session.id);
  assert.notEqual(second.status, "completed");
  wait.resolve();
  assert.equal((await first).timesheet, "TS-ONE");
  assert.equal((await f.timer.stop(CTX, session.id)).timesheet, "TS-ONE");
  assert.equal(f.state.posted.length, 1);
});

test("W10 lost POST acknowledgement reconciles by exact deterministic correlation without repost", async t => {
  const f = fixture(t);
  const session = await f.timer.start(INPUT); f.advance(72000);
  f.state.onPost = async (_scope, body) => {
    f.state.docs.set("TS-LOST", { ...clone(body), name: "TS-LOST" });
    throw new Error("Synthetic connection lost after native commit");
  };
  const pending = await f.timer.stop(CTX, session.id);
  assert.equal(pending.status, "needs_review"); assert.equal(pending.timesheet, null); assert.equal(pending.verified, false);
  assert.equal(pending.saveState, "UNCERTAIN");
  const recovered = await f.timer.stop(CTX, session.id);
  assert.equal(recovered.timesheet, "TS-LOST"); assert.equal(recovered.elapsedSeconds, 72);
  assert.equal(f.state.posted.length, 1);
});

test("W10 known Timesheet ID persists before readback failure and survives process reopen", async t => {
  const f = fixture(t);
  const session = await f.timer.start(INPUT); f.advance(65000);
  f.state.onRead = async () => { throw new Error("Synthetic readback outage"); };
  assert.equal((await f.timer.stop(CTX, session.id)).saveState, "UNCERTAIN");
  assert.equal(f.save(session.id).timesheet, "TS-TEST-1");
  const timer = f.reopen(); f.advance(100000);
  delete f.state.onRead;
  const done = await timer.reconcile(CTX, session.id);
  assert.equal(done.timesheet, "TS-TEST-1"); assert.equal(done.elapsedSeconds, 65);
  assert.equal(f.state.posted.length, 1);
});

test("W10 restart and browser/device sleep retain server-owned active time", async t => {
  const f = fixture(t);
  const session = await f.timer.start(INPUT); f.advance(101000);
  const timer = f.reopen();
  assert.equal((await timer.status(CTX)).active[0].elapsedSeconds, 101);
  assert.equal((await timer.start(INPUT)).id, session.id);
  assert.equal((await timer.stop(CTX, session.id)).elapsedSeconds, 101);
});

test("W10 ambiguous or incomplete native reconciliation stays Pending and never rePOSTs", async t => {
  const f = fixture(t);
  const session = await f.timer.start(INPUT); f.advance(60000);
  f.state.onPost = async () => { throw new Error("Unknown native outcome"); };
  await f.timer.stop(CTX, session.id);
  f.state.onResolve = async () => ({ complete: false, matches: [] });
  assert.equal((await f.timer.reconcile(CTX, session.id)).saveState, "UNCERTAIN");
  f.state.onResolve = async () => ({ complete: true, matches: [{ name: "TS-A" }, { name: "TS-B" }] });
  assert.equal((await f.timer.stop(CTX, session.id)).errorCode, "AMBIGUOUS_NATIVE_TIME");
  assert.equal(f.state.posted.length, 1);
});

test("W10 revoked assignment prevents resume while Stop preserves elapsed evidence", async t => {
  const f = fixture(t);
  const session = await f.timer.start(INPUT); f.advance(45000);
  await f.timer.pause(CTX, session.id);
  f.state.assigned = false;
  await assert.rejects(() => f.timer.resume(CTX, session.id), { status: 403 });
  assert.equal((await f.timer.stop(CTX, session.id)).elapsedSeconds, 45);
  assert.equal(f.state.posted.length, 1);
});

test("W10 current identity is required for replay, status, pause, stop, and reconcile", async t => {
  const f = fixture(t);
  const session = await f.timer.start(INPUT);
  f.state.allowed = false;
  for (const action of [() => f.timer.start(INPUT), () => f.timer.status(CTX), () => f.timer.pause(CTX, session.id),
    () => f.timer.stop(CTX, session.id), () => f.timer.reconcile(CTX, session.id)]) {
    await assert.rejects(action, { status: 403 });
  }
  assert.equal(f.state.posted.length, 0);
  assert.equal(f.store.get(session.id, USER).status, "running");
});

test("W10 cross-user and cross-site timer operations are denied without exposing IDs", async t => {
  const f = fixture(t); const session = await f.timer.start(INPUT);
  for (const action of [() => f.timer.stop({ ...CTX, erpUser: "other@example.test" }, session.id),
    () => f.timer.pause({ ...CTX, erpUser: "other@example.test" }, session.id),
    () => f.timer.reconcile({ ...CTX, erpUser: "other@example.test" }, session.id)]) {
    await assert.rejects(action, { status: 404 });
  }
  await assert.rejects(() => f.timer.start({ ...INPUT, erpSite: "https://other.fixture.test" }), { status: 401 });
  assert.deepEqual((await f.timer.status({ ...CTX, erpUser: "other@example.test" })).active, []);
});

test("W10 ledger identity cannot be rebound to another ERP site or writer", t => {
  const f = fixture(t);
  assert.throws(() => f.make(f.store, { erpSite: "https://other.fixture.test" }), { status: 503 });
  assert.throws(() => f.make(f.store, { writerId: "second-writer" }), { status: 503 });
  assert.throws(() => f.make(f.store, { ledgerId: "second-ledger" }), { status: 503 });
});

test("W10 subsecond zero duration is discarded with no fake native row", async t => {
  const f = fixture(t); const session = await f.timer.start(INPUT); f.advance(400);
  const done = await f.timer.stop(CTX, session.id);
  assert.equal(done.status, "discarded"); assert.equal(done.elapsedSeconds, 0);
  assert.equal(done.timesheet, null); assert.equal(f.state.posted.length, 0);
  assert.equal((await f.timer.stop(CTX, session.id)).status, "discarded");
});

test("W10 changed application name does not rewrite the frozen historical attribution", async t => {
  const f = fixture(t); const session = await f.timer.start(INPUT); f.advance(60000);
  const validate = f.providers.validate;
  f.providers.validate = async (...args) => {
    const result = await validate(...args); if (result.application) result.application.name = "Renamed app";
    return result;
  };
  await f.timer.stop(CTX, session.id);
  assert.ok(f.state.posted[0].time_logs[0].description.includes('"applicationName":"Fixture app"'));
  assert.ok(!f.state.posted[0].time_logs[0].description.includes("Renamed app"));
});

test("W10 unsafe activity catalog and unknown activity fail before timer creation", async t => {
  const f = fixture(t);
  await assert.rejects(() => f.timer.start({ ...INPUT, activity: "Missing" }), { status: 422 });
  f.providers.listActivities = async () => ({ complete: false, activities: [] });
  await assert.rejects(() => f.timer.start(INPUT), { status: 503 });
  assert.equal(f.store.actives(USER).length, 0);
});

test("W10 exact native verification rejects partial, changed, submitted, billable or duplicated lines", () => {
  const body = { doctype: "Timesheet", docstatus: 0, company: "C", employee: "EMP", time_logs: [
    { task: "TASK", project: "PROJECT", activity_type: "Development", from_time: "2026-12-02 10:00:00",
      to_time: "2026-12-02 10:01:01", hours: 61 / 3600, description: "exact site/user/app/seconds marker", is_billable: 0, billable_hours: 0 },
  ] };
  const valid = { ...clone(body), name: "TS", total_billable_hours: 0 };
  assert.equal(verifySupportTimesheet(valid, { body }, "TS"), true);
  const changes = [
    doc => { doc.name = "OTHER"; }, doc => { doc.docstatus = 1; }, doc => { delete doc.docstatus; },
    doc => { doc.company = "OTHER"; }, doc => { doc.employee = "OTHER"; },
    doc => { doc.total_billable_hours = 1; }, doc => { doc.time_logs = []; },
    doc => { doc.time_logs.push(clone(doc.time_logs[0])); },
    doc => { doc.time_logs[0].task = "OTHER"; }, doc => { doc.time_logs[0].project = "OTHER"; },
    doc => { doc.time_logs[0].activity_type = "OTHER"; }, doc => { doc.time_logs[0].hours += 1 / 3600; },
    doc => { doc.time_logs[0].from_time = "2026-12-02 09:00:00"; },
    doc => { doc.time_logs[0].to_time = "2026-12-02 10:01:00"; },
    doc => { doc.time_logs[0].description += " changed"; }, doc => { doc.time_logs[0].is_billable = 1; },
    doc => { delete doc.time_logs[0].is_billable; }, doc => { doc.time_logs[0].billable_hours = 1; },
    doc => { doc.time_logs[0].hours = ""; },
  ];
  for (const change of changes) { const doc = clone(valid); change(doc); assert.equal(verifySupportTimesheet(doc, { body }, "TS"), false); }
});

test("W10 wrong native field readback keeps stopped seconds Needs Review", async t => {
  const f = fixture(t); const session = await f.timer.start(INPUT); f.advance(60000);
  f.state.onRead = async (_scope, id) => ({ ...clone(f.state.docs.get(id)), docstatus: 1 });
  const done = await f.timer.stop(CTX, session.id);
  assert.equal(done.status, "needs_review"); assert.equal(done.timesheet, null);
  assert.equal(done.saveState, "UNCERTAIN"); assert.equal(done.elapsedSeconds, 60);
  assert.equal(f.state.posted.length, 1);
});

test("W10 incomplete signatures and client-provided timer IDs cannot manufacture success", async t => {
  const f = fixture(t);
  await assert.rejects(() => f.timer.start({ ...INPUT, requestId: "tiny" }), { status: 422 });
  await assert.rejects(() => f.timer.start({ ...INPUT, taskId: " TASK" }), { status: 422 });
  await assert.rejects(() => f.timer.start({ ...INPUT, erpUser: "" }), { status: 422 });
  f.providers.assertWriter = async () => ({ verified: true, exclusive: true, erpSite: SITE, ledgerId: "fixture-ledger-1", writerId: "support-v2" });
  await assert.rejects(() => f.timer.start(INPUT), { status: 503 });
  assert.equal(f.state.posted.length, 0);
});


test("W10 changed Employee mapping blocks resume without losing original elapsed evidence", async t => {
  const f = fixture(t); const session = await f.timer.start(INPUT); f.advance(60000);
  await f.timer.pause(CTX, session.id);
  const validate = f.providers.validate;
  f.providers.validate = async (...args) => {
    const proof = await validate(...args);
    if (proof.employee) proof.employee.name = "EMP-OTHER";
    return proof;
  };
  await assert.rejects(() => f.timer.resume(CTX, session.id), { status: 409 });
  assert.equal(f.store.present(f.store.get(session.id, USER)).elapsedSeconds, 60);
  assert.equal(f.store.db.prepare("SELECT employee FROM support_timer_bindings").get().employee, "EMP-TEST-1");
});

test("W10 a failed writer check before dispatch keeps the same frozen intent safely retryable", async t => {
  const f = fixture(t); const session = await f.timer.start(INPUT); f.advance(45000);
  f.state.writer = false;
  await assert.rejects(() => f.timer.stop(CTX, session.id), error => {
    assert.equal(error.status, 503); assert.equal(error.timer.saveState, "PENDING");
    assert.equal(error.timer.elapsedSeconds, 45); return true;
  });
  assert.equal(f.state.posted.length, 0);
  f.advance(15000); f.state.writer = true;
  assert.equal((await f.timer.stop(CTX, session.id)).elapsedSeconds, 45);
  assert.equal(f.state.posted.length, 1);
});

test("W10 native float precision must meet the configured exact-seconds proof", () => {
  const body = { company: "C", employee: "E", time_logs: [{ task: "T", project: "P", activity_type: "Development",
    from_time: "2026-12-02 10:00:00", to_time: "2026-12-02 10:01:01", hours: 61/3600,
    description: "immutable61seconds", is_billable: 0 }] };
  const doc = { ...clone(body), name: "TS", docstatus: 0 };
  doc.time_logs[0].hours = String(61/3600);
  assert.equal(verifySupportTimesheet(doc, { body }, "TS"), true);
  doc.time_logs[0].hours = 0.01694;
  assert.equal(verifySupportTimesheet(doc, { body }, "TS"), false,
    "installed five-decimal-hour rounding must remain an explicit schema/precision gap, not fabricated exact proof");
});


test("W10 server clock rollback cannot overlap an already frozen pause segment", async t => {
  const f = fixture(t); const session = await f.timer.start(INPUT); f.advance(60000);
  await f.timer.pause(CTX, session.id); f.advance(-30000);
  await assert.rejects(() => f.timer.resume(CTX, session.id), { status: 409 });
  assert.equal(f.store.get(session.id, USER).status, "paused");
  assert.equal(f.state.posted.length, 0);
  assert.equal(f.store.present(f.store.get(session.id, USER)).elapsedSeconds, 60);
});


test("W11 independent mode reuses one ledger for up to eight unique clocks", async t => {
  const f = fixture(t);
  const rows = [];
  for (let index = 0; index < 8; index++) rows.push(await f.timer.start({ ...INPUT,
    mode: "INDEPENDENT", requestId: "independent-request-" + index, taskId: "TASK-INDEPENDENT-" + index }));
  assert.equal(f.store.actives(USER).length, 8);
  assert.ok((await f.timer.status(CTX)).active.every(row => row.mode === "INDEPENDENT"));
  await assert.rejects(() => f.timer.start({ ...INPUT, mode: "INDEPENDENT", requestId: "independent-request-nine", taskId: "TASK-NINE" }), { status: 409 });
  await assert.rejects(() => f.timer.start(INPUT), { status: 409 });
  f.advance(60000);
  assert.equal((await f.timer.stop(CTX, rows[0].id)).elapsedSeconds, 60);
  assert.equal(f.store.actives(USER).length, 7);
  assert.equal(f.state.posted.length, 1); assert.equal(f.state.posted[0].time_logs[0].is_billable, 0);
});

test("W11 independent mode cannot mix with a running Single timer or duplicate its Task", async t => {
  const f = fixture(t); await f.timer.start(INPUT);
  await assert.rejects(() => f.timer.start({ ...INPUT, mode: "INDEPENDENT", requestId: "independent-new-request", taskId: "TASK-TWO" }), { status: 409 });
  assert.equal(f.store.actives(USER).length, 1);
});

test("W11 independent native overlap rejection retains exact time as Needs Review", async t => {
  const f = fixture(t);
  const a = await f.timer.start({ ...INPUT, mode: "INDEPENDENT" });
  const b = await f.timer.start({ ...INPUT, mode: "INDEPENDENT", requestId: "independent-second-request", taskId: "TASK-TWO" });
  f.advance(65000); f.state.onPost = async () => { throw new Error("Native ERP overlap validation"); };
  const pending = await f.timer.stop(CTX, a.id);
  assert.equal(pending.status, "needs_review"); assert.equal(pending.elapsedSeconds, 65);
  assert.equal(pending.verified, false); assert.equal(f.store.get(b.id, USER).status, "running");
  await f.timer.stop(CTX, a.id); assert.equal(f.state.posted.length, 1);
});

test("W10 pre-mode Start request remains idempotent after the W11 binding migration", async t => {
  const f = fixture(t); const original = await f.timer.start(INPUT);
  const payload = { requestId: INPUT.requestId, taskId: INPUT.taskId, projectId: INPUT.projectId,
    applicationId: INPUT.applicationId, activity: INPUT.activity, description: INPUT.description };
  // Fixture emulates the previous persisted hash; no business data is edited.
  f.store.db.exec("DROP TRIGGER support_timer_request_immutable");
  f.store.db.prepare("UPDATE support_timer_requests SET payload_hash=?").run(createHash("sha256").update(JSON.stringify(payload)).digest("hex"));
  const timer = f.reopen();
  assert.equal((await timer.start(INPUT)).id, original.id);
  assert.equal(f.store.actives(USER).length, 1);
});


test("W10 installed America/Adak native zone and precision3 preserve exact UTC seconds", async t => {
  const f = fixture(t);
  f.state.nativeSchema = { verified: true, reviewed: true, erpSite: SITE,
    timeZone: "America/Adak", hoursPrecision: 3, revision: "reviewed-adak-precision3" };
  const session = await f.timer.start(INPUT); f.advance(61000);
  f.state.onRead = async (_scope, id) => {
    const doc = clone(f.state.docs.get(id));
    doc.time_logs = doc.time_logs.map(line => ({ ...line, hours: Number(line.hours.toFixed(3)) }));
    return doc;
  };
  const saved = await f.timer.stop(CTX, session.id);
  assert.equal(saved.status, "completed"); assert.equal(saved.elapsedSeconds, 61);
  const line = f.state.posted[0].time_logs[0];
  assert.equal(line.from_time, "2026-12-01 19:00:00");
  assert.equal(line.to_time, "2026-12-01 19:01:01");
  assert.match(line.description, /Support UTC 2026-12-02T05:00:00.000Z/);
  assert.equal(JSON.parse(f.save(session.id).native_schema_json).hoursPrecision, 3);
  assert.equal(JSON.parse(f.save(session.id).segments_json)[0].fromMs, Date.UTC(2026,11,2,5));
});

test("W10 unknown or unreviewed native timezone cannot start a timer", async t => {
  const f = fixture(t);
  f.state.nativeSchema = { verified: true, reviewed: false, erpSite: SITE,
    timeZone: "America/Adak", hoursPrecision: 3, revision: "unreviewed" };
  await assert.rejects(() => f.timer.start(INPUT), { status: 503 });
  f.state.nativeSchema = { verified: true, reviewed: true, erpSite: SITE,
    timeZone: "Not/AZone", hoursPrecision: 3, revision: "invalid" };
  await assert.rejects(() => f.timer.start(INPUT), { status: 503 });
  assert.equal(f.store.actives(USER).length, 0);
});

test("W10 native timezone or precision change freezes same intent before any native dispatch", async t => {
  const f = fixture(t); const session = await f.timer.start(INPUT); f.advance(61000);
  f.state.nativeSchema = { verified: true, reviewed: true, erpSite: SITE,
    timeZone: "America/Adak", hoursPrecision: 3, revision: "changed-native-schema" };
  await assert.rejects(() => f.timer.stop(CTX, session.id), { status: 503 });
  assert.equal(f.save(session.id).state, "PENDING"); assert.equal(f.save(session.id).seconds, 61);
  assert.equal(f.state.posted.length, 0);
});

test("W10 native daylight-saving crossing is retained for reviewed mapping without posting misleading hours", async t => {
  const f = fixture(t);
  f.state.now = Date.UTC(2026, 10, 1, 10, 59, 30);
  f.state.nativeSchema = { verified: true, reviewed: true, erpSite: SITE,
    timeZone: "America/Adak", hoursPrecision: 3, revision: "reviewed-adak-precision3" };
  const session = await f.timer.start(INPUT); f.advance(60000);
  await assert.rejects(() => f.timer.stop(CTX, session.id), { status: 409 });
  assert.equal(f.state.posted.length, 0);
  assert.equal(f.store.get(session.id, USER).status, "syncing");
  assert.equal(f.save(session.id).state, "PENDING");
  assert.equal(f.save(session.id).seconds, 60);
  f.advance(120000);
  assert.equal(f.store.present(f.store.get(session.id, USER)).elapsedSeconds, 60);
});

test("timer status preserves the exact Start request ID for read-only command recovery", async t => {
  const f = fixture(t), first = await f.timer.start(INPUT);
  assert.equal(first.requestId, INPUT.requestId);
  const status = await f.timer.status(CTX);
  assert.equal(status.active[0].requestId, INPUT.requestId);
  assert.equal(status.active[0].id, first.id);
  assert.equal(f.state.posted.length, 0);
});


test("durable Start receipt recovery is owner-scoped beyond recent history without native writes", async t => {
  const f = fixture(t), first = await f.timer.start(INPUT);
  await f.timer.stop(CTX, first.id);
  for (let index = 0; index < 51; index++) {
    f.advance(1000);
    const row = await f.timer.start({ ...INPUT, requestId: "later-request-" + index });
    await f.timer.stop(CTX, row.id);
  }
  assert.equal((await f.timer.status(CTX)).history.some(row => row.id === first.id), false);
  const posts = f.state.posted.length, timer = f.reopen();
  assert.equal((await timer.requestStatus(CTX, INPUT.requestId)).id, first.id);
  assert.equal(await timer.requestStatus({ ...CTX, erpUser: "other@example.test" }, INPUT.requestId), null);
  assert.equal(f.state.posted.length, posts);
  f.state.allowed = false;
  await assert.rejects(() => timer.requestStatus(CTX, INPUT.requestId), { status: 403 });
});

const ADMIN_SCOPE = Object.freeze({ erpSite: SITE, erpUser: "admin@example.test" });
const cutoffInput = (f, patch = {}) => ({
  erpSite: SITE, actor: ADMIN_SCOPE.erpUser, requestId: "assignment-boundary-0001",
  taskId: INPUT.taskId, previousAssignee: USER, toDoIds: ["TODO-TEST-1"],
  boundaryMs: Math.floor(f.state.now / 1000) * 1000, boundaryBasis: "AUTHORIZED_PRE_REMOVE", ...patch,
});

test("W07 cutoff freezes original elapsed once across restart, denies the old ToDo and never auto-saves time", async t => {
  const f = fixture(t), started = await f.timer.start(INPUT);
  f.advance(61000);
  const input = cutoffInput(f), receipt = await f.timer.freezeAssignment(ADMIN_SCOPE, input);
  assert.equal(receipt.verified, true); assert.deepEqual(receipt.frozenSessionIds, [started.id]);
  assert.equal(receipt.nativeWrites, 0); assert.equal(f.state.posted.length, 0);
  assert.equal(f.store.get(started.id, USER).status, "paused");
  assert.equal(f.store.get(started.id, USER).elapsed_ms, 61000);
  assert.equal(f.store.segments(started.id).at(-1).to_ms, input.boundaryMs);
  assert.equal(f.save(started.id), undefined);
  f.advance(300000);
  const recovered = f.reopen();
  assert.deepEqual(await recovered.freezeAssignment(ADMIN_SCOPE, input), receipt);
  assert.equal(f.store.segments(started.id).length, 1);
  await assert.rejects(recovered.resume(CTX, started.id), { status: 409 });
  f.state.toDoId = "TODO-NEW-NATIVE-ASSIGNMENT";
  await assert.rejects(recovered.resume(CTX, started.id), { status: 409 });
  f.state.toDoId = null;
  const done = await recovered.stop(CTX, started.id);
  assert.equal(done.elapsedSeconds, 61); assert.equal(done.saveState, "VERIFIED");
  assert.equal(done.endedAt, new Date(input.boundaryMs).toISOString());
  assert.equal(f.state.posted.length, 1);
  const proof = recovered.assignmentCutoffFor(CTX, started.id, INPUT.taskId, { name: "TODO-TEST-1" });
  assert.equal(proof.verified, true); assert.equal(proof.intervalEndMs, input.boundaryMs);
  await assert.rejects(recovered.start({ ...INPUT, requestId: "new-request-after-cutoff-old" }), { status: 409 });
  f.state.toDoId = "TODO-NEW-NATIVE-ASSIGNMENT";
  assert.equal((await recovered.start({ ...INPUT, requestId: "new-request-after-cutoff-new" })).status, "running");
});

test("W07 cutoff leaves an unrelated Independent clock running while freezing only the reassigned task", async t => {
  const f = fixture(t);
  const one = await f.timer.start({ ...INPUT, mode: "INDEPENDENT" });
  const two = await f.timer.start({ ...INPUT, mode: "INDEPENDENT", taskId: "TASK-OTHER",
    requestId: "independent-unrelated-request" });
  f.advance(60000);
  const receipt = await f.timer.freezeAssignment(ADMIN_SCOPE, cutoffInput(f));
  assert.deepEqual(receipt.frozenSessionIds, [one.id]);
  f.advance(60000);
  const state = await f.timer.status(CTX);
  assert.equal(state.active.find(row => row.id === one.id).elapsedSeconds, 60);
  assert.equal(state.active.find(row => row.id === two.id).elapsedSeconds, 120);
  assert.equal(state.active.find(row => row.id === two.id).status, "running");
  assert.equal(f.state.posted.length, 0);
});

test("W07 persisted old-ToDo fence closes Start validation racing a native reassignment", async t => {
  const f = fixture(t), entered = deferred(), release = deferred();
  f.state.onValidate = async (scope, meta) => {
    if (meta.stage !== "start") return { verified: true, erpSite: SITE, erpUser: scope.erpUser };
    entered.resolve(); await release.promise;
    return { verified: true, erpSite: SITE, erpUser: USER, approved: true,
      taskId: INPUT.taskId, projectId: INPUT.projectId, company: "Fixture Company", taskStatus: "Working",
      assignment: { name: "TODO-TEST-1", reference_type: "Task", reference_name: INPUT.taskId,
        allocated_to: USER, status: "Open" },
      application: { applicationId: INPUT.applicationId, name: "Fixture app", category: "WEB" },
      employee: { name: "EMP-TEST-1", user_id: USER, company: "Fixture Company" } };
  };
  const pending = f.timer.start(INPUT);
  await entered.promise;
  const receipt = await f.timer.freezeAssignment(ADMIN_SCOPE, cutoffInput(f));
  assert.equal(receipt.verified, true); assert.deepEqual(receipt.frozenSessionIds, []);
  release.resolve();
  await assert.rejects(pending, { status: 409 });
  assert.equal(f.store.actives(USER).length, 0); assert.equal(f.state.posted.length, 0);
});

test("W07 cutoff preserves a conflicting immutable SaveIntent and requires review instead of truncating native evidence", async t => {
  const f = fixture(t), started = await f.timer.start(INPUT);
  f.advance(60000); const boundary = cutoffInput(f);
  f.advance(60000);
  f.state.nativeSchema = { verified: true, reviewed: true, erpSite: SITE,
    timeZone: "Asia/Dubai", hoursPrecision: 9, revision: "changed-schema-blocks-post" };
  await assert.rejects(f.timer.stop(CTX, started.id), { status: 503 });
  const original = { ...f.save(started.id) };
  assert.equal(original.seconds, 120); assert.equal(original.state, "PENDING");
  const receipt = await f.timer.freezeAssignment(ADMIN_SCOPE, boundary);
  assert.equal(receipt.verified, false);
  assert.ok(receipt.issues.some(issue => issue.sessionId === started.id && issue.code === "IMMUTABLE_SAVE_AFTER_BOUNDARY"));
  assert.deepEqual({ ...f.save(started.id) }, original);
  await assert.rejects(f.timer.stop(CTX, started.id), { status: 409 });
  assert.equal(f.state.posted.length, 0);
});

test("W07 cutoff cannot silently adopt or alter an active legacy DevPulse session", async t => {
  const f = fixture(t);
  const legacy = f.store.start({ user: USER, task: "LEGACY-UNMAPPED-TASK", project: "LEGACY-PROJECT",
    activity: "Development", description: "Existing ledger work" }).session;
  const before = { ...f.store.get(legacy.id, USER) };
  const receipt = await f.timer.freezeAssignment(ADMIN_SCOPE, cutoffInput(f));
  assert.equal(receipt.verified, false);
  assert.ok(receipt.issues.some(issue => issue.sessionId === legacy.id && issue.code === "UNREVIEWED_LEGACY_TIMER"));
  assert.deepEqual({ ...f.store.get(legacy.id, USER) }, before);
  assert.equal(f.state.posted.length, 0);
});

test("W07 freeze requires fresh Admin and exact immutable scope; revocation and stale receipt mutation fail closed", async t => {
  const f = fixture(t), started = await f.timer.start(INPUT), boundary = cutoffInput(f);
  await assert.rejects(f.timer.freezeAssignment(CTX, { ...boundary, actor: USER }), { status: 403 });
  assert.equal(f.store.get(started.id, USER).status, "running");
  const receipt = await f.timer.freezeAssignment(ADMIN_SCOPE, boundary);
  await assert.rejects(f.timer.freezeAssignment(ADMIN_SCOPE, { ...boundary, taskId: "TASK-DIFFERENT" }), { status: 409 });
  assert.throws(() => f.store.db.exec("UPDATE support_timer_assignment_fences SET receipt_json='{}'"), /immutable/);
  f.state.allowed = false;
  await assert.rejects(f.timer.freezeAssignment(ADMIN_SCOPE, boundary), { status: 403 });
  assert.equal(receipt.verified, true); assert.equal(f.state.posted.length, 0);
});

test("W07 cutoff proves an earlier pending SaveIntent without changing its body, seconds or native dispatch state", async t => {
  const f = fixture(t), started = await f.timer.start(INPUT);
  f.advance(60000);
  f.state.nativeSchema = { verified: true, reviewed: true, erpSite: SITE, timeZone: "Asia/Dubai",
    hoursPrecision: 9, revision: "blocked-native-schema" };
  await assert.rejects(f.timer.stop(CTX, started.id), { status: 503 });
  const original = { ...f.save(started.id) };
  f.advance(60000);
  const boundary = cutoffInput(f), receipt = await f.timer.freezeAssignment(ADMIN_SCOPE, boundary);
  assert.equal(receipt.verified, true); assert.deepEqual(receipt.settledSessionIds, [started.id]);
  assert.deepEqual({ ...f.save(started.id) }, original);
  const proof = f.timer.assignmentCutoffFor(CTX, started.id, INPUT.taskId, { name: "TODO-TEST-1" });
  assert.equal(proof.intervalEndMs, boundary.boundaryMs - 60000);
  assert.equal(f.state.posted.length, 0);
});


test("authoritative active-clock rejection proves exact unstarted request without altering the original session", async t => {
  const f = fixture(t), original = await f.timer.start(INPUT);
  const before = clone(f.store.get(original.id, USER));
  for (const mode of ["SINGLE", "INDEPENDENT"]) {
    const input = { ...INPUT, mode, requestId: "rejected-request-" + mode.toLowerCase() };
    await assert.rejects(f.timer.start(input), error => {
      assert.equal(error.status, 409);
      assert.deepEqual(error.timer, { schemaVersion: 1, outcome: "NOT_STARTED", reason: "ACTIVE_TIMER_CONFLICT", verified: true,
        ...CTX, requestId: input.requestId, mode, taskId: INPUT.taskId, applicationId: INPUT.applicationId });
      return true;
    });
    assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_timer_requests WHERE request_id=?").get(input.requestId).n, 0);
  }
  assert.deepEqual(clone(f.store.get(original.id, USER)), before);
  assert.equal(f.store.actives(USER).length, 1); assert.equal(f.state.posted.length, 0);
  const replay = await f.timer.start(INPUT); assert.equal(replay.id, original.id);
  await assert.rejects(f.timer.start({ ...INPUT, description: "Different payload same ID" }), error => {
    assert.equal(error.status, 409); assert.equal(error.timer, undefined); return true;
  });
});

const seedRecordedIntervals = (f, sessionId, count, { running = false, zeroIntervals = 0 } = {}) => {
  const base = Math.floor(f.state.now / 1000) * 1000;
  const resumedAt = base + count * 2000;
  f.store.transaction(() => {
    const insert = f.store.db.prepare("INSERT INTO segments(session_id,from_ms,to_ms) VALUES(?,?,?)");
    for (let index = 0; index < count; index++) insert.run(sessionId, base + index * 2000, base + index * 2000 + 1000);
    for (let index = 0; index < zeroIntervals; index++) insert.run(sessionId, resumedAt, resumedAt);
    f.store.db.prepare("UPDATE sessions SET status=?,active_since_ms=?,elapsed_ms=?,ended_ms=NULL,updated_ms=? WHERE id=? AND user=?")
      .run(running ? "running" : "paused", running ? resumedAt : null, count * 1000, resumedAt, sessionId, USER);
  });
  f.state.now = resumedAt + (running ? 1000 : 0) + 123;
};

test("recorded interval boundary blocks another Resume but preserves all zero intervals and saves the exact allowed native rows", async t => {
  const f = fixture(t), session = await f.timer.start(INPUT);
  assert.equal(MAX_SUPPORT_NATIVE_TIME_ROWS, 2048);
  seedRecordedIntervals(f, session.id, MAX_SUPPORT_NATIVE_TIME_ROWS - 1, { zeroIntervals: 4 });
  assert.equal((await f.timer.resume(CTX, session.id)).status, "running");
  f.advance(1000);
  assert.equal((await f.timer.pause(CTX, session.id)).elapsedSeconds, MAX_SUPPORT_NATIVE_TIME_ROWS);
  const paused = clone(f.store.get(session.id, USER)), intervals = clone(f.store.segments(session.id));
  await assert.rejects(f.timer.resume(CTX, session.id), { status: 409, code: "NATIVE_INTERVAL_LIMIT_REACHED" });
  assert.deepEqual(clone(f.store.get(session.id, USER)), paused);
  assert.deepEqual(clone(f.store.segments(session.id)), intervals);
  assert.equal(f.state.posted.length, 0);
  const saved = await f.timer.stop(CTX, session.id);
  assert.equal(saved.status, "completed"); assert.equal(saved.verified, true);
  assert.equal(saved.elapsedSeconds, MAX_SUPPORT_NATIVE_TIME_ROWS);
  assert.equal(f.state.posted.length, 1);
  assert.equal(f.state.posted[0].time_logs.length, MAX_SUPPORT_NATIVE_TIME_ROWS);
  assert.equal(JSON.parse(f.save(session.id).segments_json).length, MAX_SUPPORT_NATIVE_TIME_ROWS);
  assert.deepEqual(clone(f.store.segments(session.id)), intervals);
  assert.equal((await f.timer.stop(CTX, session.id)).timesheet, saved.timesheet);
  assert.equal(f.state.posted.length, 1);
});

test("oversized existing single and independent clocks stop once with every interval retained and no native intent", async t => {
  for (const mode of ["SINGLE", "INDEPENDENT"]) await t.test(mode, async child => {
    const f = fixture(child), session = await f.timer.start({ ...INPUT, mode });
    seedRecordedIntervals(f, session.id, MAX_SUPPORT_NATIVE_TIME_ROWS, { running: true });
    const prior = clone(f.store.segments(session.id));
    await assert.rejects(f.timer.stop({ ...CTX, erpUser: "foreign@example.test" }, session.id), { status: 404 });
    assert.equal(f.store.get(session.id, USER).status, "running");
    const result = await f.timer.stop(CTX, session.id);
    assert.equal(result.status, "needs_review");
    assert.equal(result.errorCode, "NATIVE_INTERVAL_LIMIT_EXCEEDED");
    assert.equal(result.saveState, "NOT_REQUESTED");
    assert.equal(result.verified, false); assert.equal(result.timesheet, null);
    assert.equal(result.elapsedSeconds, MAX_SUPPORT_NATIVE_TIME_ROWS + 1);
    assert.match(result.endedAt, /^2026-12-02T.*Z$/);
    const stopped = clone(f.store.get(session.id, USER)), intervals = clone(f.store.segments(session.id));
    assert.equal(stopped.active_since_ms, null);
    assert.equal(intervals.length, MAX_SUPPORT_NATIVE_TIME_ROWS + 1);
    assert.deepEqual(intervals.slice(0, -1), prior);
    assert.ok(!f.save(session.id));
    assert.equal(f.state.posted.length, 0);
    f.advance(3600000);
    const reopened = f.reopen();
    for (const receipt of [await reopened.stop(CTX, session.id), await reopened.reconcile(CTX, session.id),
      (await reopened.status(CTX)).active.find(row => row.id === session.id)]) {
      assert.equal(receipt.elapsedSeconds, result.elapsedSeconds);
      assert.equal(receipt.endedAt, result.endedAt);
      assert.equal(receipt.errorCode, result.errorCode);
      assert.equal(receipt.saveState, "NOT_REQUESTED");
      assert.equal(receipt.verified, false);
    }
    assert.deepEqual(clone(f.store.get(session.id, USER)), stopped);
    assert.deepEqual(clone(f.store.segments(session.id)), intervals);
    assert.ok(!f.save(session.id)); assert.equal(f.state.posted.length, 0);
    assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_timer_audit WHERE session_id=? AND event='NATIVE_INTENT_NOT_PREPARED'")
      .get(session.id).n, 1);
  });
});

test("unquantized retained intervals stop for explicit review without rewriting their original evidence", async t => {
  const f = fixture(t), session = await f.timer.start(INPUT);
  seedRecordedIntervals(f, session.id, 1);
  f.store.db.prepare("UPDATE segments SET from_ms=from_ms+1,to_ms=to_ms+1 WHERE session_id=?").run(session.id);
  const intervals = clone(f.store.segments(session.id));
  const result = await f.timer.stop(CTX, session.id);
  assert.equal(result.status, "needs_review");
  assert.equal(result.errorCode, "NATIVE_INTERVAL_REVIEW_REQUIRED");
  assert.equal(result.saveState, "NOT_REQUESTED");
  assert.equal(result.elapsedSeconds, 1);
  assert.equal(result.verified, false); assert.equal(result.timesheet, null);
  assert.deepEqual(clone(f.store.segments(session.id)), intervals);
  f.advance(60000);
  assert.equal((await f.timer.stop(CTX, session.id)).endedAt, result.endedAt);
  assert.equal((await f.timer.reconcile(CTX, session.id)).elapsedSeconds, 1);
  assert.ok(!f.save(session.id)); assert.equal(f.state.posted.length, 0);
});

test("database intent failures still roll back the stop instead of falsely claiming pure preparation recovery", async t => {
  const f = fixture(t), session = await f.timer.start(INPUT);
  f.advance(1000);
  const before = clone(f.store.get(session.id, USER));
  f.store.db.exec("CREATE TRIGGER fixture_block_native_intent BEFORE INSERT ON support_timer_saves BEGIN SELECT RAISE(ABORT,'fixture intent write failed'); END");
  await assert.rejects(f.timer.stop(CTX, session.id), /fixture intent write failed/);
  assert.deepEqual(clone(f.store.get(session.id, USER)), before);
  assert.deepEqual(f.store.segments(session.id), []);
  assert.ok(!f.save(session.id)); assert.equal(f.state.posted.length, 0);
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM support_timer_audit WHERE session_id=? AND event='NATIVE_INTENT_NOT_PREPARED'")
    .get(session.id).n, 0);
});

function statusInterlock(f) {
  const generations=new Map(), fences=new Set(), control={afterValidation:null};
  const fail=()=>{throw Object.assign(Error("Synthetic Task status generation changed"),{status:409,code:"TASK_STATUS_REVIEW_REQUIRED"});};
  const capture=taskId=>{if(fences.has(taskId))fail();return Object.freeze({taskId,generation:generations.get(taskId)||0});};
  f.providers.captureTaskStatusGuard=capture;
  f.providers.assertTaskStatusGuard=(taskId,guard)=>{const current=capture(taskId);if(!guard||guard.taskId!==taskId||guard.generation!==current.generation)fail();};
  f.providers.assertLocalWriter=()=>({verified:f.state.writer,exclusive:f.state.writer,previousWriterFenced:f.state.writer,
    erpSite:SITE,ledgerId:"fixture-ledger-1",writerId:"support-v2"});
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

test("status closure idle proof covers another owner's Single/Independent time and never exposes their rows",async t=>{
  for(const mode of ["SINGLE","INDEPENDENT"])await t.test(mode,async child=>{
    const f=fixture(child);statusInterlock(f);const timer=f.make(),other={...INPUT,erpUser:"other-owner@fixture.test",mode};
    assert.equal(timer.supportsTaskStatusInterlock,true);
    const target={taskId:INPUT.taskId,projectId:INPUT.projectId,company:"Fixture Company"};
    assert.equal(timer.assertTaskStatusIdle(CTX,target).noUnresolvedTime,true);
    const row=await timer.start(other);
    const before=clone(f.store.get(row.id,other.erpUser));
    assert.throws(()=>timer.assertTaskStatusIdle(CTX,target),{code:"TASK_STATUS_TIME_PENDING"});
    assert.deepEqual(clone(f.store.get(row.id,other.erpUser)),before);
    f.advance(60000);await timer.pause(other,row.id);
    assert.throws(()=>timer.assertTaskStatusIdle(CTX,target),{code:"TASK_STATUS_TIME_PENDING"});
    const saved=await timer.stop(other,row.id);assert.equal(saved.status,"completed");
    const proof=timer.assertTaskStatusIdle(CTX,target);
    assert.equal(proof.noUnresolvedTime,true);
    assert.deepEqual(Object.keys(proof).sort(),["company","complete","erpSite","ledgerId","noUnresolvedTime","projectId","taskId","verified","writerId"].sort());
    assert.equal(JSON.stringify(proof).includes(other.erpUser),false);assert.equal(f.state.posted.length,1);
  });
});
test("status idle scan skips only an exact unrelated binding and fails closed on unbound or mismatched Single state",async t=>{
  for(const mutation of ["none","unbound","task","project","owner","site","unknown-state"])await t.test(mutation,async child=>{
    const f=fixture(child);statusInterlock(f);const timer=f.make();
    const input={...INPUT,erpUser:"other-owner@fixture.test",taskId:"TASK-OTHER",projectId:"PROJECT-OTHER"};
    const row=await timer.start(input),db=f.store.db;
    if(mutation==="unbound")db.prepare("DELETE FROM support_timer_bindings WHERE session_id=?").run(row.id);
    if(mutation==="task")db.prepare("UPDATE sessions SET task='' WHERE id=?").run(row.id);
    if(mutation==="project")db.prepare("UPDATE sessions SET project='FOREIGN-PROJECT' WHERE id=?").run(row.id);
    if(mutation==="owner")db.prepare("UPDATE sessions SET user='changed-owner' WHERE id=?").run(row.id);
    if(mutation==="site"){db.exec("DROP TRIGGER support_timer_binding_immutable");db.prepare("UPDATE support_timer_bindings SET erp_site='https://foreign.fixture.test' WHERE session_id=?").run(row.id);}
    if(mutation==="unknown-state")db.prepare("UPDATE sessions SET status='legacy-unknown' WHERE id=?").run(row.id);
    const target={taskId:INPUT.taskId,projectId:INPUT.projectId,company:"Fixture Company"};
    if(mutation==="none")assert.equal(timer.assertTaskStatusIdle(CTX,target).noUnresolvedTime,true);
    else assert.throws(()=>timer.assertTaskStatusIdle(CTX,target),{code:"TASK_STATUS_TIME_UNVERIFIED"});
    assert.equal(f.state.posted.length,0);
  });
});
test("unresolved native SaveIntent cannot disappear behind a terminal clock row or an orphaned binding",async t=>{
  const f=fixture(t);statusInterlock(f);const timer=f.make(),row=await timer.start(INPUT);
  f.advance(60000);f.state.onPost=async()=>{throw Error("Synthetic unknown native result");};
  const result=await timer.stop(CTX,row.id);assert.equal(result.status,"needs_review");
  f.store.db.prepare("UPDATE sessions SET status='completed' WHERE id=?").run(row.id);
  const target={taskId:INPUT.taskId,projectId:INPUT.projectId,company:"Fixture Company"};
  assert.throws(()=>timer.assertTaskStatusIdle(CTX,target),{code:"TASK_STATUS_TIME_PENDING"});
  f.store.db.prepare("DELETE FROM support_timer_bindings WHERE session_id=?").run(row.id);
  assert.throws(()=>timer.assertTaskStatusIdle(CTX,target),{code:"TASK_STATUS_TIME_UNVERIFIED"});
  assert.equal(f.state.posted.length,1);
});
test("Start and Resume cannot commit a native proof captured before an acquired and released status generation",async t=>{
  for(const action of ["start","resume"])for(const mode of ["SINGLE","INDEPENDENT"])await t.test(action+" "+mode,async child=>{
    const f=fixture(child),guard=statusInterlock(f),timer=f.make(),input={...INPUT,mode};let row;
    if(action==="resume"){row=await timer.start(input);f.advance(60000);await timer.pause(CTX,row.id);}
    const entered=deferred(),release=deferred();
    guard.afterValidation=async meta=>{if(meta.stage===action){entered.resolve();await release.promise;}};
    const work=action==="start"?timer.start(input):timer.resume(CTX,row.id);await entered.promise;
    guard.acquire(INPUT.taskId);guard.release(INPUT.taskId);
    const rejected=assert.rejects(()=>work,{code:"TASK_STATUS_REVIEW_REQUIRED"});release.resolve();await rejected;
    if(action==="start")assert.equal(f.store.actives(USER).length,0);
    else assert.equal(f.store.get(row.id,USER).status,"paused");
    assert.equal(f.state.posted.length,0);
  });
});
test("status interlock cannot claim authoritative readiness when callbacks, writer ownership or guard proof are missing",async t=>{
  const f=fixture(t),target={taskId:INPUT.taskId,projectId:INPUT.projectId,company:"Fixture Company"};
  assert.equal(f.timer.supportsTaskStatusInterlock,false);
  assert.throws(()=>f.timer.assertTaskStatusIdle(CTX,target),{code:"TASK_STATUS_TIME_INTERLOCK_UNAVAILABLE"});
  statusInterlock(f);const timer=f.make();f.state.writer=false;
  assert.throws(()=>timer.assertTaskStatusIdle(CTX,target),{code:"ISOLATED_DEV_LOCAL_WRITER_UNVERIFIED"});
  f.state.writer=true;f.providers.validate=async(scope,meta)=>({verified:true,erpSite:SITE,erpUser:scope.erpUser,
    taskId:meta.taskId,projectId:meta.projectId,company:"Fixture Company",approved:true,taskStatus:"Working",
    assignment:{name:"TODO-1",reference_type:"Task",reference_name:meta.taskId,allocated_to:scope.erpUser,status:"Open"},
    application:{applicationId:meta.applicationId,name:"Fixture",category:"WEB"},employee:{name:"EMP-1",user_id:scope.erpUser,company:"Fixture Company"}});
  await assert.rejects(()=>timer.start(INPUT),{code:"TASK_STATUS_TIME_GUARD_REQUIRED"});
  assert.equal(f.store.actives(USER).length,0);
});

test("rejecting asynchronous guard seams fail closed without leaving an unhandled rejection or a timer",async t=>{
  for(const seam of ["capture","assert"])await t.test(seam,async child=>{
    const f=fixture(child);statusInterlock(f);
    if(seam==="capture")f.providers.captureTaskStatusGuard=()=>Promise.reject(Error("Synthetic rejected async capture"));
    else f.providers.assertTaskStatusGuard=()=>Promise.reject(Error("Synthetic rejected async assertion"));
    const timer=f.make();
    if(seam==="capture")assert.throws(()=>timer.captureTaskStatusGuard(CTX,INPUT.taskId),{code:"TASK_STATUS_TIME_GUARD_REQUIRED"});
    else await assert.rejects(()=>timer.start(INPUT),{code:"TASK_STATUS_TIME_INTERLOCK_UNAVAILABLE",status:503});
    // node:test treats any leaked rejection as a test failure; allow that turn
    // to run before proving the rejected seam created no authoritative work.
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.store.actives(USER).length,0);assert.equal(f.state.posted.length,0);
  });
});
