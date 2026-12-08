import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInternalTaskWorkflow } from "../server/support-internal-create.js";

const ERP_SITE = "https://erp.fixture.test";
const CTX = Object.freeze({ erpUser: "engineer@example.test", erpSite: ERP_SITE });
const INPUT = Object.freeze({
  requestId: "fixture-request-0001", projectId: "PROJ-FIXTURE-1", applicationId: "APP-FIXTURE-1",
  subject: "Synthetic internal task", details: "Fixture details only.",
});
const denied = () => Object.assign(new Error("Current capability revoked."), { status: 403 });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "support-internal-create-"));
  const path = join(dir, "fixture.sqlite");
  const handles = [];
  const open = () => { const db = new DatabaseSync(path); handles.push(db); return db; };
  let db = open();
  const state = {
    now: 1800000000000, allowed: true, company: "Fixture Company", assignmentPresent: false,
    calls: { validate: [], create: [], bind: [], assignment: [], start: [], resolve: [] },
  };
  const providers = {
    async validate(ctx, payload, meta) {
      state.calls.validate.push({ ctx, payload, meta });
      if (!state.allowed) throw denied();
      if (state.onValidate) await state.onValidate(ctx, payload, meta);
      return { company: state.company };
    },
    async createTask(ctx, args) {
      state.calls.create.push(args);
      return state.onCreate ? await state.onCreate(ctx, args)
        : { taskId: "TASK-FIXTURE-" + state.calls.create.length };
    },
    async bindPrivateTask(ctx, args) {
      state.calls.bind.push(args);
      return state.onBind ? await state.onBind(ctx, args) : { verified: true };
    },
    async ensureAssignment(ctx, args) {
      state.calls.assignment.push(args);
      if (state.onAssignment) return state.onAssignment(ctx, args);
      if (!args.verifyOnly) state.assignmentPresent = true;
      return {
        verified: true, assignee: args.payload.assignee,
        creatorAssigned: state.assignmentPresent && args.payload.assignee === ctx.erpUser,
      };
    },
  };
  const make = (target = db, site = ERP_SITE) => createInternalTaskWorkflow({
    db: target, erpSite: site, providers, clock: () => state.now, leaseMs: 100,
  });
  const enableTimer = (idempotent = false) => {
    providers.startTimerSupportsIdempotency = idempotent;
    providers.startTimer = async (ctx, args) => {
      state.calls.start.push(args);
      return state.onStart ? await state.onStart(ctx, args) : {
        verified: true, id: "TIMER-FIXTURE-1", taskId: args.taskId, erpUser: ctx.erpUser,
      };
    };
  };
  const enableResolver = () => {
    providers.resolveCreatedTask = async (ctx, args) => {
      state.calls.resolve.push(args);
      return state.onResolve ? await state.onResolve(ctx, args) : {
        verified: true, taskId: "TASK-RECOVERED-1", requestId: args.requestId, erpUser: ctx.erpUser, erpSite: ERP_SITE,
      };
    };
  };
  const row = (user = CTX.erpUser, id = INPUT.requestId, site = ERP_SITE) => db.prepare(
    "SELECT * FROM support_internal_create_requests WHERE erp_site=? AND creator=? AND request_id=?"
  ).get(site, user, id);
  t.after(() => {
    for (const handle of handles) { try { handle.close(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    state, providers, make, open, enableTimer, enableResolver, row, get db() { return db; },
    reopen() { db.close(); db = open(); return make(); },
    workflow: make(),
  };
}

test("intent precedes native creation and the verified Task ID is durable before binding or assignment", async t => {
  const f = fixture(t);
  f.state.onCreate = async (_ctx, args) => {
    const row = f.row();
    assert.equal(row.creation_status, "CREATING");
    assert.equal(row.task_id, null);
    assert.equal(row.company, "Fixture Company");
    assert.match(row.payload_hash, /^[a-f0-9]{64}$/);
    assert.equal(args.erpSite, ERP_SITE);
    assert.equal(args.company, row.company);
    assert.equal(args.requestId, INPUT.requestId);
    assert.equal(args.payload.assignee, CTX.erpUser);
    assert.equal(args.payload.start, false);
    return { taskId: "TASK-EXACT-0001" };
  };
  f.state.onBind = async (_ctx, args) => {
    assert.equal(f.row().task_id, "TASK-EXACT-0001");
    assert.equal(f.row().creation_status, "CREATED");
    assert.equal(args.taskId, "TASK-EXACT-0001");
    assert.equal(f.state.calls.assignment.length, 0);
    return { verified: true };
  };
  f.state.onAssignment = async (_ctx, args) => {
    assert.equal(f.row().task_id, "TASK-EXACT-0001");
    assert.equal(f.row().binding_status, "BOUND");
    assert.equal(args.verifyOnly, false);
    return { verified: true, assignee: CTX.erpUser, creatorAssigned: true };
  };
  const result = await f.workflow.execute(CTX, INPUT);
  assert.equal(result.taskId, "TASK-EXACT-0001");
  assert.equal(result.creation.status, "CREATED");
  assert.equal(result.binding.status, "BOUND");
  assert.equal(result.assignment.status, "CONFIRMED");
  assert.equal(result.timer.status, "NOT_REQUESTED");
  assert.deepEqual(result.retryActions, []);
  assert.equal(f.row().lease_token, null);
  assert.ok(f.row().revision > 1);
  assert.doesNotMatch(JSON.stringify(result), /lease_token|payload_hash|payload_json/);
  const events = f.db.prepare("SELECT event FROM support_internal_create_audit ORDER BY id").all().map(x => x.event);
  for (const [before, after] of [
    ["INTENT_RECORDED", "CREATE_DISPATCHED"], ["CREATE_DISPATCHED", "TASK_ID_PERSISTED"],
    ["TASK_ID_PERSISTED", "PRIVATE_BINDING_VERIFIED"], ["PRIVATE_BINDING_VERIFIED", "NATIVE_ASSIGNMENT_VERIFIED"],
  ]) assert.ok(events.indexOf(before) < events.indexOf(after));
});

test("same canonical request is repeatable and changed payload conflicts without a second native Task", async t => {
  const f = fixture(t);
  const first = await f.workflow.execute(CTX, INPUT);
  const validations = f.state.calls.validate.length;
  const repeated = await f.workflow.execute(CTX, {
    ...INPUT, subject: "  " + INPUT.subject + "  ", priority: "Medium", dueDate: null,
    details: INPUT.details, assignee: CTX.erpUser, start: false,
  });
  assert.deepEqual(repeated, first);
  assert.equal(f.state.calls.validate.length, validations + 1);
  await assert.rejects(() => f.workflow.execute(CTX, { ...INPUT, details: "Changed intent" }), error => {
    assert.equal(error.status, 409);
    assert.equal(error.result.taskId, first.taskId);
    return true;
  });
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.bind.length, 1);
  assert.equal(f.state.calls.assignment.length, 1);
});

test("untrusted input cannot select origin, malformed dates, another creator's Start or invalid identifiers", async t => {
  const f = fixture(t);
  for (const patch of [
    { subject: "abc" }, { subject: "x".repeat(181) }, { details: "x".repeat(10001) },
    { dueDate: "2026-02-30" }, { dueDate: "02/12/2026" }, { priority: "Critical" },
    { projectId: " PROJ-FIXTURE-1" }, { requestId: "short" }, { start: "true" },
    { origin: "CLIENT_TICKET" }, { customerVisible: true },
  ]) await assert.rejects(() => f.workflow.execute(CTX, { ...INPUT, ...patch }), { status: 422 });
  await assert.rejects(() => f.workflow.execute(CTX, {
    ...INPUT, assignee: "another@example.test", start: true,
  }), { status: 403 });
  await assert.rejects(() => f.workflow.execute({}, INPUT), { status: 401 });
  assert.equal(f.state.calls.create.length, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM support_internal_create_requests").get().n, 0);
  const validLeapDay = await f.workflow.execute(CTX, { ...INPUT, dueDate: "2028-02-29" });
  assert.equal(validLeapDay.creation.status, "CREATED");
});

test("request identity is isolated by exact creator and ERP site and immutable after recording", async t => {
  const f = fixture(t);
  const first = await f.workflow.execute(CTX, INPUT);
  const otherCtx = { erpUser: "other@example.test", erpSite: ERP_SITE };
  const second = await f.workflow.execute(otherCtx, INPUT);
  const otherSite = "https://other-erp.fixture.test";
  const third = await f.make(f.db, otherSite).execute({ ...CTX, erpSite: otherSite }, INPUT);
  assert.equal(new Set([first.taskId, second.taskId, third.taskId]).size, 3);
  assert.equal((await f.workflow.status(CTX, INPUT.requestId)).taskId, first.taskId);
  await assert.rejects(() => f.workflow.status({ ...CTX, erpSite: otherSite }, INPUT.requestId), { status: 403 });
  await assert.rejects(() => f.workflow.status({ erpUser: "unknown@example.test" }, INPUT.requestId), { status: 404 });
  for (const patch of [
    "task_id='TASK-OTHER'", "company='Other Company'", "creator='changed@example.test'",
    "payload_json='{}'", "payload_hash='changed'", "assignee='changed@example.test'",
  ]) assert.throws(() => f.db.prepare("UPDATE support_internal_create_requests SET " + patch +
    " WHERE erp_site=? AND creator=? AND request_id=?").run(ERP_SITE, CTX.erpUser, INPUT.requestId), /immutable/);
  assert.equal(f.row().task_id, first.taskId);
});

test("binding failure retains Task ID; assignment retry binds the same Task and never creates again", async t => {
  const f = fixture(t);
  f.state.onBind = async () => { throw new Error("Sensitive upstream payload must not escape"); };
  const first = await f.workflow.execute(CTX, INPUT);
  assert.equal(first.creation.status, "CREATED");
  assert.equal(first.binding.status, "FAILED");
  assert.equal(first.assignment.status, "PENDING");
  assert.equal(f.row().task_id, first.taskId);
  assert.deepEqual(first.retryActions, ["assignment"]);
  assert.doesNotMatch(JSON.stringify(first), /Sensitive upstream/);
  await f.workflow.execute(CTX, INPUT);
  assert.equal(f.state.calls.bind.length, 1, "execute replay must not silently retry binding");
  f.state.onBind = null;
  const recovered = await f.workflow.retry(CTX, INPUT.requestId, { action: "assignment" });
  assert.equal(recovered.taskId, first.taskId);
  assert.equal(recovered.binding.status, "BOUND");
  assert.equal(recovered.assignment.status, "CONFIRMED");
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.bind.length, 2);
});

test("assignment failure preserves successful binding and Task ID across explicit retry", async t => {
  const f = fixture(t);
  f.state.onAssignment = async () => { throw new Error("Native assignment response lost"); };
  const first = await f.workflow.execute(CTX, INPUT);
  assert.equal(first.binding.status, "BOUND");
  assert.equal(first.assignment.status, "FAILED");
  assert.equal(first.taskId, f.row().task_id);
  assert.deepEqual(first.retryActions, ["assignment"]);
  f.state.onAssignment = null;
  const recovered = await f.workflow.retry(CTX, INPUT.requestId, { action: "assignment" });
  assert.equal(recovered.assignment.status, "CONFIRMED");
  assert.equal(recovered.taskId, first.taskId);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.bind.length, 1);
  assert.equal(f.state.calls.assignment.length, 2);
});

test("lost Task creation response stays uncertain without automatic POST or fabricated correlation", async t => {
  const f = fixture(t);
  f.state.onCreate = async () => { throw new Error("token=fixture-private-response"); };
  const result = await f.workflow.execute(CTX, INPUT);
  assert.equal(result.creation.status, "UNCERTAIN");
  assert.equal(result.taskId, null);
  assert.deepEqual(result.retryActions, []);
  assert.match(result.creation.error, /native request correlation|manual ERP review/);
  assert.doesNotMatch(JSON.stringify(result), /fixture-private-response/);
  await f.workflow.execute(CTX, INPUT);
  await f.workflow.status(CTX, INPUT.requestId);
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "assignment" }), { status: 409 });
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "create" }), { status: 409 });
  const reviewed = await f.workflow.retry(CTX, INPUT.requestId, { action: "reconcile" });
  assert.equal(reviewed.creation.status, "UNCERTAIN");
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.bind.length, 0);
  assert.equal(f.state.calls.assignment.length, 0);
});

test("malformed native Task creation proof never proceeds to private binding or assignment", async t => {
  const f = fixture(t);
  f.state.onCreate = async () => ({ task: "TASK-NOT-THE-VERIFIED-CONTRACT", assignedTo: CTX.erpUser });
  const result = await f.workflow.execute(CTX, INPUT);
  assert.equal(result.creation.status, "UNCERTAIN");
  assert.equal(result.taskId, null);
  assert.equal(f.state.calls.bind.length, 0);
  assert.equal(f.state.calls.assignment.length, 0);
  assert.equal((await f.workflow.execute(CTX, INPUT)).creation.status, "UNCERTAIN");
  assert.equal(f.state.calls.create.length, 1);
});

test("exact trusted correlation recovers a Task and assignment; Start remains an explicit later retry", async t => {
  const f = fixture(t);
  f.enableResolver();
  f.enableTimer(true);
  f.state.onCreate = async () => { throw new Error("Reply lost"); };
  const first = await f.workflow.execute(CTX, { ...INPUT, start: true });
  assert.deepEqual(first.retryActions, ["reconcile"]);
  const recovered = await f.workflow.retry(CTX, INPUT.requestId, { action: "reconcile" });
  assert.equal(recovered.taskId, "TASK-RECOVERED-1");
  assert.equal(recovered.binding.status, "BOUND");
  assert.equal(recovered.assignment.status, "CONFIRMED");
  assert.equal(recovered.timer.status, "PENDING");
  assert.deepEqual(recovered.retryActions, ["start"]);
  assert.equal(f.state.calls.start.length, 0);
  const started = await f.workflow.retry(CTX, INPUT.requestId, { action: "start" });
  assert.equal(started.timer.status, "STARTED");
  assert.equal(started.taskId, recovered.taskId);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.resolve.length, 1);
  assert.equal(f.state.calls.resolve[0].company, "Fixture Company");
  await f.workflow.retry(CTX, INPUT.requestId, { action: "reconcile" });
  assert.equal(f.state.calls.resolve.length, 1, "known Task reconciliation must be readback only");
});

test("correlation proof must match site, creator and immutable request; unrelated Task metadata is not exposed", async t => {
  const f = fixture(t);
  f.enableResolver();
  f.state.onCreate = async () => { throw new Error("Reply lost"); };
  await f.workflow.execute(CTX, INPUT);
  const valid = {
    verified: true, taskId: "TASK-FOREIGN-PROOF", requestId: INPUT.requestId, erpUser: CTX.erpUser, erpSite: ERP_SITE,
  };
  for (const proof of [
    { ...valid, erpSite: "https://foreign.fixture.test" },
    { ...valid, erpUser: "foreign@example.test" },
    { ...valid, requestId: "foreign-request-123" },
    { ...valid, verified: false }, null,
  ]) {
    f.state.onResolve = async () => proof;
    const result = await f.workflow.retry(CTX, INPUT.requestId, { action: "reconcile" });
    assert.equal(result.creation.status, "UNCERTAIN");
    assert.equal(result.taskId, null);
    assert.doesNotMatch(JSON.stringify(result), /TASK-FOREIGN-PROOF|foreign@example/);
  }
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.bind.length, 0);
});

test("concurrent request claims permit one native create and return current in-progress state", async t => {
  const f = fixture(t);
  const entered = deferred(), response = deferred();
  f.state.onCreate = async () => { entered.resolve(); return response.promise; };
  const initial = f.workflow.execute(CTX, INPUT);
  await entered.promise;
  const otherWorker = f.make(f.open());
  await assert.rejects(() => otherWorker.execute(CTX, INPUT), { status: 409 });
  const pending = await otherWorker.status(CTX, INPUT.requestId);
  assert.equal(pending.creation.status, "CREATING");
  assert.equal(pending.taskId, null);
  assert.deepEqual(pending.retryActions, []);
  response.resolve({ taskId: "TASK-CONCURRENT-1" });
  const result = await initial;
  assert.equal(result.taskId, "TASK-CONCURRENT-1");
  assert.equal(result.assignment.status, "CONFIRMED");
  assert.equal(f.state.calls.create.length, 1);
});

test("late verified Task ID is persisted after lease loss without a second POST or stale-worker assignment", async t => {
  const f = fixture(t);
  const entered = deferred(), response = deferred();
  f.state.onCreate = async () => { entered.resolve(); return response.promise; };
  const initial = f.workflow.execute(CTX, INPUT);
  await entered.promise;
  f.state.now += 101;
  const otherWorker = f.make(f.open());
  assert.equal((await otherWorker.status(CTX, INPUT.requestId)).creation.status, "UNCERTAIN");
  assert.equal((await otherWorker.execute(CTX, INPUT)).creation.status, "UNCERTAIN");
  response.resolve({ taskId: "TASK-LATE-VERIFIED-1" });
  const result = await initial;
  assert.equal(result.taskId, "TASK-LATE-VERIFIED-1");
  assert.equal(result.creation.status, "CREATED");
  assert.equal(result.binding.status, "PENDING");
  assert.equal(f.row().task_id, result.taskId);
  assert.equal(f.state.calls.bind.length, 0);
  assert.equal(f.state.calls.assignment.length, 0);
  const finished = await otherWorker.retry(CTX, INPUT.requestId, { action: "assignment" });
  assert.equal(finished.assignment.status, "CONFIRMED");
  assert.equal(f.state.calls.create.length, 1);
});

test("restart recovers durable interrupted creation as uncertain and never replays it", async t => {
  const f = fixture(t);
  f.state.onCreate = async () => { throw new Error("Process transport lost"); };
  await f.workflow.execute(CTX, INPUT);
  // Synthetic crash checkpoint: intent and dispatch reached disk, process
  // disappeared before its catch/finally could record an uncertain outcome.
  f.db.prepare("UPDATE support_internal_create_requests SET creation_status='CREATING',creation_error=NULL," +
    "lease_token='synthetic-old-worker',lease_until=? WHERE erp_site=? AND creator=? AND request_id=?")
    .run(f.state.now + 50, ERP_SITE, CTX.erpUser, INPUT.requestId);
  f.state.now += 101;
  const restarted = f.reopen();
  assert.equal((await restarted.status(CTX, INPUT.requestId)).creation.status, "UNCERTAIN");
  assert.equal(f.row().lease_token, null);
  f.state.onCreate = null;
  const replay = await restarted.execute(CTX, INPUT);
  assert.equal(replay.creation.status, "UNCERTAIN");
  assert.equal(f.state.calls.create.length, 1);
});

test("an original worker error after lease expiry cannot leave creation falsely in progress", async t => {
  const f = fixture(t);
  f.state.onCreate = async () => { f.state.now += 101; throw new Error("Late failure"); };
  const result = await f.workflow.execute(CTX, INPUT);
  assert.equal(result.creation.status, "UNCERTAIN");
  assert.equal(f.row().lease_token, null);
  assert.equal((await f.workflow.execute(CTX, INPUT)).creation.status, "UNCERTAIN");
  assert.equal(f.state.calls.create.length, 1);
});

test("fresh authorization applies to replay, status and retry; revocation discloses no stored internal receipt", async t => {
  const f = fixture(t);
  const created = await f.workflow.execute(CTX, INPUT);
  f.state.allowed = false;
  for (const call of [
    () => f.workflow.execute(CTX, INPUT),
    () => f.workflow.status(CTX, INPUT.requestId),
    () => f.workflow.retry(CTX, INPUT.requestId, { action: "assignment" }),
  ]) await assert.rejects(call, error => {
    assert.equal(error.status, 403);
    assert.equal(error.result, undefined);
    return true;
  });
  assert.equal(f.row().task_id, created.taskId);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.assignment.length, 1);
});

test("authority is rechecked between stages and a denied later stage preserves the already-created ID", async t => {
  const f = fixture(t);
  f.state.onValidate = async (_ctx, _payload, meta) => {
    if (meta.stage === "create") throw denied();
  };
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), { status: 403 });
  assert.equal(f.state.calls.create.length, 0);
  assert.equal(f.row().creation_status, "PENDING");
  f.state.onValidate = null;
  f.state.onBind = async () => { f.state.allowed = false; return { verified: true }; };
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), { status: 403 });
  assert.equal(f.row().creation_status, "CREATED");
  assert.ok(f.row().task_id);
  assert.equal(f.row().binding_status, "BOUND");
  assert.equal(f.row().assignment_status, "PENDING");
  assert.equal(f.state.calls.assignment.length, 0);
  f.state.allowed = true;
  const result = await f.workflow.retry(CTX, INPUT.requestId, { action: "assignment" });
  assert.equal(result.assignment.status, "CONFIRMED");
  assert.equal(f.state.calls.create.length, 1);
});

test("authoritative Company drift blocks retries without rewriting original scope or creating another Task", async t => {
  const f = fixture(t);
  f.state.onBind = async () => { throw new Error("Binding unavailable"); };
  const created = await f.workflow.execute(CTX, INPUT);
  f.state.company = "Changed Fixture Company";
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "assignment" }), error => {
    assert.equal(error.status, 409);
    assert.equal(error.result.taskId, created.taskId);
    return true;
  });
  assert.equal(f.row().company, "Fixture Company");
  assert.equal(f.state.calls.bind.length, 1);
  assert.equal(f.state.calls.create.length, 1);
});

test("missing native timer adapter leaves a real Task and Start pending, with no invented time ledger", async t => {
  const f = fixture(t);
  const result = await f.workflow.execute(CTX, { ...INPUT, start: true });
  assert.equal(result.creation.status, "CREATED");
  assert.equal(result.assignment.status, "CONFIRMED");
  assert.equal(result.timer.status, "PENDING");
  assert.match(result.timer.error, /native timer adapter is not configured/);
  assert.deepEqual(result.retryActions, []);
  assert.equal(f.state.calls.start.length, 0);
  const tables = f.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x => x.name);
  assert.equal(tables.filter(name => /timesheet|time_log|timer_session/.test(name)).length, 0);
  f.enableTimer();
  const started = await f.workflow.retry(CTX, INPUT.requestId, { action: "start" });
  assert.equal(started.timer.status, "STARTED");
  assert.equal(started.taskId, result.taskId);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.assignment.at(-1).verifyOnly, true);
});

test("Start requires a fresh exact native creator assignment and verifyOnly never heals a removed assignment", async t => {
  const f = fixture(t);
  f.enableTimer();
  f.state.onAssignment = async (_ctx, args) => ({
    verified: true, assignee: args.payload.assignee, creatorAssigned: !args.verifyOnly,
  });
  const result = await f.workflow.execute(CTX, { ...INPUT, start: true });
  assert.equal(result.creation.status, "CREATED");
  assert.equal(result.assignment.status, "FAILED");
  assert.equal(result.timer.status, "PENDING");
  assert.equal(f.state.calls.start.length, 0);
  assert.deepEqual(f.state.calls.assignment.map(x => x.verifyOnly), [false, true]);
  assert.match(result.assignment.error, /current native assignment/);
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "start" }), { status: 409 });
  assert.equal(f.state.calls.assignment.length, 2);
});

test("lost Start response cannot be blindly retried or downgraded when the adapter disappears", async t => {
  const f = fixture(t);
  f.enableTimer(false);
  f.state.onStart = async () => { throw new Error("Timer response lost"); };
  const result = await f.workflow.execute(CTX, { ...INPUT, start: true });
  assert.equal(result.timer.status, "UNCERTAIN");
  assert.equal(result.taskId, f.row().task_id);
  assert.deepEqual(result.retryActions, []);
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "start" }), { status: 409 });
  delete f.providers.startTimer;
  const unavailable = await f.workflow.retry(CTX, INPUT.requestId, { action: "start" });
  assert.equal(unavailable.timer.status, "UNCERTAIN");
  f.enableTimer(false);
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "start" }), { status: 409 });
  assert.equal(f.state.calls.start.length, 1);
  assert.equal(f.state.calls.create.length, 1);
});

test("verified idempotent Start retry uses a stable key and preserves uncertainty through assignment revocation", async t => {
  const f = fixture(t);
  f.enableTimer(true);
  let firstAttempt = true;
  f.state.onStart = async (ctx, args) => {
    if (firstAttempt) { firstAttempt = false; throw new Error("Native timer exists but first reply was lost"); }
    return { verified: true, id: "TIMER-IDEMPOTENT-1", taskId: args.taskId, erpUser: ctx.erpUser };
  };
  const created = await f.workflow.execute(CTX, { ...INPUT, start: true });
  assert.equal(created.timer.status, "UNCERTAIN");
  assert.deepEqual(created.retryActions, ["start"]);
  f.state.assignmentPresent = false;
  const revoked = await f.workflow.retry(CTX, INPUT.requestId, { action: "start" });
  assert.equal(revoked.assignment.status, "FAILED");
  assert.equal(revoked.timer.status, "UNCERTAIN");
  assert.equal(f.state.calls.start.length, 1);
  await f.workflow.retry(CTX, INPUT.requestId, { action: "assignment" });
  f.providers.startTimerSupportsIdempotency = false;
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "start" }), { status: 409 });
  f.providers.startTimerSupportsIdempotency = true;
  const recovered = await f.workflow.retry(CTX, INPUT.requestId, { action: "start" });
  assert.equal(recovered.timer.status, "STARTED");
  assert.equal(recovered.timer.id, "TIMER-IDEMPOTENT-1");
  assert.equal(recovered.taskId, created.taskId);
  assert.equal(f.state.calls.start.length, 2);
  assert.equal(f.state.calls.start[0].idempotencyKey, f.state.calls.start[1].idempotencyKey);
  await f.workflow.retry(CTX, INPUT.requestId, { action: "start" });
  assert.equal(f.state.calls.start.length, 2);
  assert.equal(f.state.calls.create.length, 1);
});

test("timer acknowledgement must verify exact Task and creator before displaying a running timer", async t => {
  const f = fixture(t);
  f.enableTimer();
  f.state.onStart = async () => ({
    verified: true, id: "TIMER-UNRELATED-1", taskId: "TASK-UNRELATED-1", erpUser: CTX.erpUser,
  });
  const result = await f.workflow.execute(CTX, { ...INPUT, start: true });
  assert.equal(result.timer.status, "UNCERTAIN");
  assert.equal(result.timer.id, undefined);
  assert.equal(result.taskId, f.row().task_id);
  assert.doesNotMatch(JSON.stringify(result), /TIMER-UNRELATED|TASK-UNRELATED/);
});

test("late verified native timer response survives lease recovery without duplicate Start", async t => {
  const f = fixture(t);
  f.enableTimer(false);
  const entered = deferred(), response = deferred();
  f.state.onStart = async () => { entered.resolve(); return response.promise; };
  const initial = f.workflow.execute(CTX, { ...INPUT, start: true });
  await entered.promise;
  const taskId = f.row().task_id;
  f.state.now += 101;
  const other = f.make(f.open());
  const uncertain = await other.status(CTX, INPUT.requestId);
  assert.equal(uncertain.timer.status, "UNCERTAIN");
  await assert.rejects(() => other.retry(CTX, INPUT.requestId, { action: "start" }), { status: 409 });
  response.resolve({ verified: true, id: "TIMER-LATE-1", taskId, erpUser: CTX.erpUser });
  const result = await initial;
  assert.equal(result.timer.status, "STARTED");
  assert.equal(result.timer.id, "TIMER-LATE-1");
  assert.equal(result.taskId, taskId);
  assert.equal(f.state.calls.start.length, 1);
  assert.equal(f.state.calls.create.length, 1);
});

test("unknown request status and reconciliation return404 and never initiate Task creation", async t => {
  const f = fixture(t);
  await assert.rejects(() => f.workflow.status(CTX, INPUT.requestId), { status: 404 });
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "reconcile" }), { status: 404 });
  assert.equal(f.state.calls.create.length, 0);
});


const knownTimerConflict = (ctx, args, patch = {}) => Object.assign(new Error("Another timer is active."), {
  status: 409, timer: { schemaVersion: 1, outcome: "NOT_STARTED", reason: "ACTIVE_TIMER_CONFLICT", verified: true,
    erpSite: ERP_SITE, erpUser: ctx.erpUser, requestId: args.idempotencyKey, mode: "SINGLE",
    taskId: args.taskId, applicationId: args.payload.applicationId, ...patch },
});

test("Create and Start known active-clock rejection preserves one Task and assignment and retries the same timer key", async t => {
  const f = fixture(t); f.enableTimer(true);
  f.state.onStart = async (ctx, args) => { throw knownTimerConflict(ctx, args); };
  const rejected = await f.workflow.execute(CTX, { ...INPUT, start: true });
  assert.equal(rejected.creation.status, "CREATED"); assert.equal(rejected.assignment.status, "CONFIRMED");
  assert.equal(rejected.timer.status, "PENDING"); assert.equal(rejected.timer.outcome, "NOT_STARTED");
  assert.equal(rejected.timer.verified, true); assert.equal(rejected.timer.id, undefined);
  assert.match(rejected.timer.error, /another timer is active/); assert.deepEqual(rejected.retryActions, ["start"]);
  assert.equal(f.state.calls.create.length, 1); assert.equal(f.state.calls.assignment.filter(row => !row.verifyOnly).length, 1);
  const firstKey = f.state.calls.start[0].idempotencyKey;
  f.state.onStart = undefined;
  const started = await f.workflow.retry(CTX, INPUT.requestId, { action: "start" });
  assert.equal(started.taskId, rejected.taskId); assert.equal(started.timer.status, "STARTED");
  assert.equal(started.timer.outcome, undefined); assert.equal(f.state.calls.start[1].idempotencyKey, firstKey);
  assert.equal(f.state.calls.create.length, 1); assert.equal(f.state.calls.assignment.filter(row => !row.verifyOnly).length, 1);
});

test("Create and Start unknown response cannot become known-not-started from a later conflict", async t => {
  const f = fixture(t); f.enableTimer(true);
  f.state.onStart = async () => { throw new Error("Response lost after native dispatch"); };
  const first = await f.workflow.execute(CTX, { ...INPUT, start: true });
  assert.equal(first.timer.status, "UNCERTAIN");
  f.state.onStart = async (ctx, args) => { throw knownTimerConflict(ctx, args); };
  const later = await f.workflow.retry(CTX, INPUT.requestId, { action: "start" });
  assert.equal(later.timer.status, "UNCERTAIN"); assert.equal(later.timer.outcome, undefined);
  assert.equal(later.taskId, first.taskId); assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.start[0].idempotencyKey, f.state.calls.start[1].idempotencyKey);
});

test("Create and Start requires exact rejection identity and never treats generic validation as no dispatch", async t => {
  for (const patch of [{ erpSite: "https://different.test" }, { erpUser: "other@example.test" },
    { requestId: "wrong-request-key" }, { taskId: "TASK-OTHER" }, { applicationId: "APP-OTHER" },
    { verified: false }, { mode: "INDEPENDENT" }, { id: "ALREADY-STARTED" }]) {
    const f = fixture(t); f.enableTimer(true);
    f.state.onStart = async (ctx, args) => { throw knownTimerConflict(ctx, args, patch); };
    const result = await f.workflow.execute(CTX, { ...INPUT, start: true });
    assert.equal(result.timer.status, "UNCERTAIN"); assert.equal(result.timer.outcome, undefined);
    assert.equal(f.state.calls.create.length, 1);
  }
  const f = fixture(t); f.enableTimer(true);
  f.state.onStart = async () => { throw Object.assign(new Error("Generic validation rejection"), { status: 422 }); };
  const result = await f.workflow.execute(CTX, { ...INPUT, start: true });
  assert.equal(result.timer.status, "UNCERTAIN"); assert.equal(result.timer.outcome, undefined);
});


test("read-only creation preparation fails before dispatch and one explicit retry preserves the original intent", async t => {
  const f = fixture(t), prepared = Object.freeze({ body: { fixture: true } });
  let preparations = 0;
  f.providers.prepareTask = async (_ctx, args) => {
    preparations++;
    assert.equal(f.row().creation_status, "PENDING");
    assert.equal(f.state.calls.create.length, 0);
    assert.equal(args.payload.subject, INPUT.subject);
    if (preparations === 1) throw Object.assign(new Error("Synthetic preflight read unavailable"), { status: 503 });
    return prepared;
  };
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), error => {
    assert.equal(error.status, 503);
    assert.equal(error.result.creation.status, "PENDING");
    assert.deepEqual(error.result.retryActions, ["create"]);
    return true;
  });
  assert.equal(f.row().lease_token, null);
  assert.equal(f.state.calls.create.length, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM support_internal_create_audit WHERE event='CREATE_DISPATCHED'").get().count, 0);
  await assert.rejects(() => f.workflow.execute(CTX, { ...INPUT, subject: "Changed task intent" }), { status: 409 });
  f.state.onCreate = async (_ctx, args) => {
    assert.equal(args.prepared, prepared);
    assert.equal(args.payload.subject, INPUT.subject);
    return { taskId: "TASK-PREPARED-1" };
  };
  const result = await f.workflow.retry(CTX, INPUT.requestId, { action: "create" });
  assert.equal(result.creation.status, "CREATED");
  assert.equal(result.assignment.status, "CONFIRMED");
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(preparations, 2);
  assert.doesNotMatch(JSON.stringify(result), /"prepared"|"body"/);
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "create" }), { status: 409 });
  assert.equal(f.state.calls.create.length, 1);
});

test("creation preparation authority loss stays undispatched and retry requires current authority", async t => {
  const f = fixture(t);
  f.providers.prepareTask = async () => { f.state.allowed = false; throw denied(); };
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), error => error.status === 403 && !error.result);
  assert.equal(f.row().creation_status, "PENDING");
  assert.equal(f.state.calls.create.length, 0);
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "create" }), error => error.status === 403 && !error.result);
  assert.equal(f.state.calls.create.length, 0);
  f.state.allowed = true;
  f.providers.prepareTask = async () => ({ ready: true });
  const result = await f.workflow.retry(CTX, INPUT.requestId, { action: "create" });
  assert.equal(result.creation.status, "CREATED");
  assert.equal(f.state.calls.create.length, 1);
});

test("an active preparation lease suppresses create retry and concurrent callers cannot dispatch twice", async t => {
  const f = fixture(t), started = deferred(), finish = deferred();
  f.providers.prepareTask = async () => { started.resolve(); return finish.promise; };
  const first = f.workflow.execute(CTX, INPUT);
  await started.promise;
  const pending = await f.workflow.status(CTX, INPUT.requestId);
  assert.equal(pending.creation.status, "PENDING");
  assert.deepEqual(pending.retryActions, []);
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), { status: 409 });
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "create" }), { status: 409 });
  assert.equal(f.state.calls.create.length, 0);
  finish.resolve({ ready: true });
  assert.equal((await first).creation.status, "CREATED");
  assert.equal(f.state.calls.create.length, 1);
});

test("expired preparation cannot dispatch and a fresh worker may retry only the unsent original request", async t => {
  const f = fixture(t), started = deferred(), finish = deferred();
  f.providers.prepareTask = async () => { started.resolve(); return finish.promise; };
  const first = f.workflow.execute(CTX, INPUT);
  const rejection = assert.rejects(() => first, { status: 409 });
  await started.promise;
  f.state.now += 101;
  const worker = f.make(f.open());
  const pending = await worker.status(CTX, INPUT.requestId);
  assert.equal(pending.creation.status, "PENDING");
  assert.deepEqual(pending.retryActions, ["create"]);
  finish.resolve({ ready: true });
  await rejection;
  assert.equal(f.state.calls.create.length, 0);
  f.providers.prepareTask = async () => ({ ready: true });
  assert.equal((await worker.retry(CTX, INPUT.requestId, { action: "create" })).creation.status, "CREATED");
  assert.equal(f.state.calls.create.length, 1);
});

test("a contradictory historical dispatch marker never enables creation retry on a PENDING row", async t => {
  const f = fixture(t);
  f.providers.prepareTask = async () => { throw Object.assign(new Error("Synthetic read failure"), { status: 503 }); };
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), { status: 503 });
  f.db.prepare("INSERT INTO support_internal_create_audit(erp_site,creator,request_id,event,task_id,details_json,created_ms) VALUES(?,?,?,'CREATE_DISPATCHED',NULL,'{}',?)")
    .run(ERP_SITE, CTX.erpUser, INPUT.requestId, f.state.now);
  f.providers.prepareTask = async () => ({ ready: true });
  assert.deepEqual((await f.workflow.status(CTX, INPUT.requestId)).retryActions, []);
  await assert.rejects(() => f.workflow.retry(CTX, INPUT.requestId, { action: "create" }), { status: 409 });
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), { status: 409 });
  assert.equal(f.state.calls.create.length, 0);
});


test("a fresh worker creates once before an expired old preparation finishes and retains the winning receipt", async t => {
  const f = fixture(t), started = deferred(), finish = deferred();
  let preparations = 0;
  f.providers.prepareTask = async () => {
    if (++preparations === 1) { started.resolve(); return finish.promise; }
    return { ready: true };
  };
  const first = f.workflow.execute(CTX, INPUT);
  const rejection = assert.rejects(() => first, error => {
    assert.equal(error.status, 409);
    assert.equal(error.result.creation.status, "CREATED");
    assert.equal(error.result.taskId, "TASK-FIXTURE-1");
    return true;
  });
  await started.promise;
  f.state.now += 101;
  const worker = f.make(f.open());
  const winner = await worker.retry(CTX, INPUT.requestId, { action: "create" });
  assert.equal(winner.creation.status, "CREATED");
  assert.equal(winner.assignment.status, "CONFIRMED");
  assert.equal(f.state.calls.create.length, 1);
  finish.resolve({ ready: true });
  await rejection;
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.row().task_id, winner.taskId);
  assert.equal(f.row().creation_status, "CREATED");
  assert.equal(f.row().assignment_status, "CONFIRMED");
  assert.equal(f.row().lease_token, null);
});
