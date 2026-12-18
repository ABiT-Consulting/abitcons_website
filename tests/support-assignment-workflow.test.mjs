import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClientIntakeWorkflow } from "../server/support-client-intake.js";
import { createAssignmentWorkflow, migrateSupportTicketApproval } from "../server/support-assignment-workflow.js";

const SITE = "https://erp.fixture.test";
const TASK = "TASK-ASSIGNMENT-1";
const ADMIN = Object.freeze({ erpUser: "admin@example.test", erpSite: SITE });
const TARGET = "assignee@example.test";
const OLD = "previous@example.test";
const denied = () => Object.assign(new Error("Current authorization revoked."), { status: 403 });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function native(name, allocated_to = TARGET, taskId = TASK) {
  return { name, allocated_to, reference_type: "Task", reference_name: taskId, status: "Open" };
}
function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "support-assignment-"));
  const path = join(dir, "candidate.sqlite");
  const handles = [];
  const open = () => { const handle = new DatabaseSync(path); handles.push(handle); return handle; };
  let db = open();
  createClientIntakeWorkflow({ db, erpSite: SITE, providers: {
    validate() {}, createTask() {}, verifyTask() {}, commitTicket() {},
  } });
  db.prepare("INSERT INTO support_client_tickets(erp_site,ticket_id,request_id,erp_task_id,creator,customer,company,project_id,created_ms)" +
    " VALUES(?,?,?,?,?,?,?,?,?)").run(SITE, "TICKET-1", "INTAKE-ORIGINAL-1", TASK, "client@example.test",
      "Fixture Customer", "Fixture Company", "PROJ-FIXTURE-1", 1800000000000);
  const state = {
    now: 1800000000000, allowed: true, eligible: true, rows: [], counter: 0,
    calls: { authorize: [], reads: [], add: [], remove: [], freeze: [] },
  };
  const providers = {
    async authorize(ctx, scope) {
      state.calls.authorize.push(scope);
      if (!state.allowed || !ctx.erpUser.startsWith("admin")) throw denied();
      if (state.onAuthorize) await state.onAuthorize(ctx, scope);
      return { verified: true, erpUser: ctx.erpUser, isAdmin: true,
        ...(scope.assignee ? { assignee: scope.assignee, eligible: state.eligible } : {}) };
    },
    async readAssignments(ctx, scope) {
      state.calls.reads.push(scope);
      if (state.onRead) return state.onRead(ctx, scope);
      return { verified: true, complete: true, erpSite: SITE, taskId: scope.taskId,
        assignments: state.rows.map(row => ({ ...row })) };
    },
    async addAssignment(ctx, scope) {
      state.calls.add.push(scope);
      if (state.onAdd) return state.onAdd(ctx, scope);
      state.rows.push(native("TODO-" + (++state.counter), scope.assignee, scope.taskId));
      return { ignoredNativeMethodResult: true };
    },
    async freezeAssignmentTime(ctx, scope) {
      state.calls.freeze.push(scope);
      if (state.onFreeze) return state.onFreeze(ctx, scope);
      return { verified: true, complete: true, erpSite: SITE, requestId: scope.requestId,
        taskId: scope.taskId, previousAssignee: scope.previousAssignee, boundaryMs: scope.boundaryMs,
        ledgerId: "synthetic-assignment-fixture-ledger", receiptId: "fixture-boundary:" + scope.requestId,
        frozenSessionIds: [] };
    },
    async removeAssignment(ctx, scope) {
      state.calls.remove.push(scope);
      if (state.onRemove) return state.onRemove(ctx, scope);
      state.rows = state.rows.filter(row => !scope.toDoIds.includes(row.name));
      return { ignoredNativeMethodResult: true };
    },
  };
  const make = (target = db) => createAssignmentWorkflow({
    db: target, erpSite: SITE, providers, clock: () => state.now, leaseMs: 100,
  });
  const ticket = () => db.prepare("SELECT * FROM support_client_tickets WHERE erp_site=? AND erp_task_id=?").get(SITE, TASK);
  const row = requestId => db.prepare("SELECT * FROM support_assignment_commands WHERE erp_site=? AND request_id=?").get(SITE, requestId);
  const input = async (patch = {}, workflow = f.workflow) => ({
    requestId: "assignment-request-0001", taskId: TASK, assignee: TARGET, action: "ASSIGN",
    expectedVersion: (await workflow.status(ADMIN, TASK)).version, ...patch,
  });
  t.after(() => {
    for (const handle of handles) { try { handle.close(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  });
  const f = {
    get db() { return db; }, state, providers, make, open, row, ticket, input,
    workflow: options.noWorkflow ? null : make(),
    reopen() { db.close(); db = open(); this.workflow = make(); return this.workflow; },
  };
  return f;
}
const pending = error => error.status === 503 && error.assignment?.verified === false;

test("approval migration preserves accepted ticket IDs, metadata, indexes and immutability", t => {
  const f = fixture(t, { noWorkflow: true });
  const before = { ...f.ticket() };
  f.db.exec("CREATE INDEX fixture_ticket_customer ON support_client_tickets(customer)");
  assert.throws(() => f.db.prepare("UPDATE support_client_tickets SET approval_state='APPROVED'").run());
  assert.deepEqual(migrateSupportTicketApproval(f.db), { changed: true, preservedRows: 1 });
  assert.deepEqual({ ...f.ticket() }, before);
  assert.ok(f.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='fixture_ticket_customer'").get());
  assert.throws(() => f.db.prepare("UPDATE support_client_tickets SET erp_task_id='TASK-OTHER'").run(), /immutable/);
  f.db.prepare("UPDATE support_client_tickets SET approval_state='APPROVED'").run();
  assert.deepEqual(migrateSupportTicketApproval(f.db), { changed: false });
  f.make();
  assert.equal(f.ticket().approval_state, "APPROVED");
});

test("unknown candidate columns fail closed without altering ticket rows", t => {
  const f = fixture(t, { noWorkflow: true });
  f.db.exec("ALTER TABLE support_client_tickets ADD COLUMN unknown_extension TEXT");
  assert.throws(() => f.make(), /Unknown Client ticket schema/);
  assert.equal(f.ticket().erp_task_id, TASK);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
});

test("foreign-key dependent approval migration remains explicit instead of dropping dependencies", t => {
  const f = fixture(t, { noWorkflow: true });
  f.db.exec("CREATE TABLE fixture_ticket_child(erp_site TEXT,ticket_id TEXT,FOREIGN KEY(erp_site,ticket_id) REFERENCES support_client_tickets(erp_site,ticket_id))");
  assert.throws(() => f.make(), /foreign-key dependencies/);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
});

test("existing native Task is approved only after exact open ToDo readback and one durable event", async t => {
  const f = fixture(t), input = await f.input();
  f.state.onAdd = async (_ctx, scope) => {
    assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
    assert.equal(f.workflow.isTaskPending(TASK), true);
    assert.equal(f.row(input.requestId).add_dispatched, 1);
    assert.equal(f.workflow.events().length, 0);
    assert.equal(scope.taskId, TASK);
    f.state.rows.push(native("TODO-VERIFIED-1"));
    return { message: "A display update is not proof." };
  };
  const result = await f.workflow.execute(ADMIN, input);
  assert.equal(result.verified, true);
  assert.equal(result.state, "VERIFIED");
  assert.equal(result.taskId, TASK);
  assert.equal(result.nativeToDoId, "TODO-VERIFIED-1");
  assert.equal(f.ticket().erp_task_id, TASK);
  assert.equal(f.ticket().approval_state, "APPROVED");
  assert.equal(f.workflow.isTaskPending(TASK), false);
  assert.equal(f.workflow.events().length, 1);
  assert.equal(f.workflow.events()[0].actor, ADMIN.erpUser);
  assert.equal(f.state.calls.add.length, 1);
  assert.equal(f.state.calls.remove.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /lease_token|payload_json|baseline_json/);
});

test("successful native method result without ToDo readback stays pending and never emits success", async t => {
  const f = fixture(t), input = await f.input();
  f.state.onAdd = async () => ({ message: "success", _assign: JSON.stringify([TARGET]) });
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  assert.equal(f.workflow.events().length, 0);
  assert.equal(f.workflow.isTaskPending(TASK), true);
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.state.calls.add.length, 1);
});

test("same-request replay performs fresh proof and no duplicate native mutation or event", async t => {
  const f = fixture(t), input = await f.input();
  const first = await f.workflow.execute(ADMIN, input);
  const reads = f.state.calls.reads.length;
  const repeat = await f.workflow.execute(ADMIN, input);
  assert.equal(repeat.eventId, first.eventId);
  assert.equal(repeat.nativeToDoId, first.nativeToDoId);
  assert.ok(f.state.calls.reads.length > reads);
  assert.equal(f.workflow.events().length, 1);
  assert.equal(f.state.calls.add.length, 1);
});

test("same-target cross-channel and second-Admin repeats reuse verified current assignment despite stale version", async t => {
  const f = fixture(t), original = await f.input();
  const first = await f.workflow.execute(ADMIN, original);
  const repeat = await f.workflow.execute({ ...ADMIN, erpUser: "admin2@example.test" }, {
    ...original, requestId: "whatsapp-request-0002", channel: "WHATSAPP",
  });
  assert.equal(repeat.eventId, first.eventId);
  assert.equal(f.workflow.events().length, 1);
  assert.equal(f.workflow.events()[0].actor, ADMIN.erpUser);
  assert.equal(f.state.calls.add.length, 1);
});

test("changed payload or actor cannot reuse a durable assignment request ID", async t => {
  const f = fixture(t), input = await f.input();
  await f.workflow.execute(ADMIN, input);
  await assert.rejects(f.workflow.execute(ADMIN, { ...input, assignee: OLD }), { status: 409 });
  await assert.rejects(f.workflow.execute({ ...ADMIN, erpUser: "admin2@example.test" }, input), { status: 409 });
  assert.equal(f.state.calls.add.length, 1);
});

test("different target requires explicit reassignment and a fresh native fingerprint version", async t => {
  const f = fixture(t), initial = await f.input();
  await f.workflow.execute(ADMIN, initial);
  await assert.rejects(f.workflow.execute(ADMIN, await f.input({
    requestId: "assignment-request-0002", assignee: OLD,
  })), { status: 409 });
  await assert.rejects(f.workflow.execute(ADMIN, {
    ...initial, requestId: "assignment-request-0003", action: "REASSIGN", assignee: OLD, reason: "Reviewed reassignment",
  }), { status: 409 });
  assert.equal(f.state.calls.add.length, 1);
});

test("explicit reassignment gates timers, removes the exact old recipient and preserves elapsed evidence", async t => {
  const f = fixture(t), first = await f.input();
  await f.workflow.execute(ADMIN, first);
  f.db.exec("CREATE TABLE fixture_elapsed(user TEXT,task_id TEXT,seconds INTEGER)");
  f.db.prepare("INSERT INTO fixture_elapsed VALUES(?,?,?)").run(TARGET, TASK, 1234);
  const input = await f.input({ requestId: "reassignment-request-0002", action: "REASSIGN", assignee: OLD, reason: "Reviewed transfer" });
  f.state.onRemove = async (_ctx, scope) => {
    assert.equal(scope.assignee, OLD);
    assert.equal(scope.previousAssignee, TARGET);
    assert.deepEqual(scope.toDoIds, ["TODO-1"]);
    assert.equal(f.workflow.isTaskPending(TASK), true);
    assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
    assert.equal(f.workflow.events().length, 1);
    f.state.rows = f.state.rows.filter(row => !scope.toDoIds.includes(row.name));
  };
  const result = await f.workflow.execute(ADMIN, input);
  assert.equal(result.assignee, OLD);
  assert.equal(f.state.calls.remove.length, 1);
  assert.deepEqual({ ...f.db.prepare("SELECT * FROM fixture_elapsed").get() }, { user: TARGET, task_id: TASK, seconds: 1234 });
  assert.equal(f.workflow.events().length, 2);
  assert.equal(f.workflow.events().find(event => event.eventId === result.eventId).previousAssignee, TARGET);
  assert.equal(f.ticket().approval_state, "APPROVED");
});

test("unverified or incomplete native pagination cannot approve or assign", async t => {
  const f = fixture(t), input = await f.input();
  f.state.onRead = async () => ({ verified: true, complete: false, erpSite: SITE, taskId: TASK, assignments: [] });
  await assert.rejects(f.workflow.execute(ADMIN, input), { status: 503 });
  assert.equal(f.state.calls.add.length, 0);
  assert.equal(f.workflow.events().length, 0);
});

test("foreign task, closed ToDo, duplicate IDs and wrong-site proof are rejected", async t => {
  const f = fixture(t), input = await f.input();
  for (const patch of [
    { erpSite: "https://other.fixture.test", assignments: [] },
    { assignments: [native("TODO-FOREIGN", TARGET, "TASK-OTHER")] },
    { assignments: [{ ...native("TODO-CLOSED"), status: "Closed" }] },
    { assignments: [native("TODO-DUP"), native("TODO-DUP")] },
  ]) {
    f.state.onRead = async () => ({ verified: true, complete: true, erpSite: SITE, taskId: TASK, ...patch });
    await assert.rejects(f.workflow.execute(ADMIN, input), { status: 503 });
  }
  assert.equal(f.state.calls.add.length, 0);
});

test("a native assignment arriving after version capture invalidates the action", async t => {
  const f = fixture(t), input = await f.input();
  f.state.rows.push(native("TODO-EXTERNAL", OLD));
  await assert.rejects(f.workflow.execute(ADMIN, input), { status: 409 });
  assert.equal(f.state.calls.add.length, 0);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
});

test("multiple native collaborators and duplicate user ToDos are preserved for explicit scoped review", async t => {
  const f = fixture(t);
  for (const rows of [
    [native("TODO-A", OLD), native("TODO-B", "collaborator@example.test")],
    [native("TODO-A", OLD), native("TODO-B", OLD)],
  ]) {
    f.state.rows = rows;
    const input = await f.input({ action: "REASSIGN", reason: "Review multiple assignments" });
    await assert.rejects(f.workflow.execute(ADMIN, input), { status: 409 });
    assert.deepEqual(f.state.rows, rows);
  }
  assert.equal(f.state.calls.add.length, 0);
  assert.equal(f.state.calls.remove.length, 0);
});

test("pending ticket with a pre-existing exact native assignee is approved without creating a second ToDo", async t => {
  const f = fixture(t);
  f.state.rows = [native("TODO-EXISTING")];
  const result = await f.workflow.execute(ADMIN, await f.input());
  assert.equal(result.nativeToDoId, "TODO-EXISTING");
  assert.equal(f.state.calls.add.length, 0);
  assert.equal(f.workflow.events().length, 1);
  assert.equal(f.ticket().approval_state, "APPROVED");
});

test("ordinary Assignee, Client, missing identity and cross-site context cannot issue the command", async t => {
  const f = fixture(t), input = await f.input();
  for (const ctx of [
    { ...ADMIN, erpUser: TARGET }, { ...ADMIN, erpUser: "client@example.test" },
    { ...ADMIN, erpSite: "https://other.fixture.test" }, {},
  ]) {
    await assert.rejects(f.workflow.execute(ctx, input), error => [401, 403].includes(error.status) && !error.assignment);
  }
  assert.equal(f.state.calls.add.length, 0);
});

test("disabled or ineligible target is denied before durable intent or native writes", async t => {
  const f = fixture(t), input = await f.input();
  f.state.eligible = false;
  await assert.rejects(f.workflow.execute(ADMIN, input), { status: 403 });
  assert.equal(f.row(input.requestId), undefined);
  assert.equal(f.state.calls.add.length, 0);
});

test("fresh authority revocation after native add prevents approval and notification", async t => {
  const f = fixture(t), input = await f.input();
  f.state.onAuthorize = async (_ctx, scope) => { if (scope.stage === "commit") throw denied(); };
  await assert.rejects(f.workflow.execute(ADMIN, input), error => error.status === 403 && !error.assignment);
  assert.equal(f.state.rows.length, 1);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  assert.equal(f.workflow.events().length, 0);
  f.state.onAuthorize = null;
  const recovered = await f.workflow.commandStatus(ADMIN, input.requestId);
  assert.equal(recovered.verified, true);
  assert.equal(f.state.calls.add.length, 1);
});

test("uncertain add survives restart and read-only reconciliation never repeats the business write", async t => {
  const f = fixture(t), input = await f.input();
  f.state.onAdd = async () => { throw new Error("Simulated lost native response"); };
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  f.reopen();
  await assert.rejects(f.workflow.commandStatus(ADMIN, input.requestId), pending);
  assert.equal(f.state.calls.add.length, 1);
  f.state.rows = [native("TODO-LATE")];
  const result = await f.workflow.commandStatus(ADMIN, input.requestId);
  assert.equal(result.nativeToDoId, "TODO-LATE");
  assert.equal(f.state.calls.add.length, 1);
  assert.equal(f.workflow.events().length, 1);
});

test("uncertain remove never repeats native removal and retains pending state until exact readback", async t => {
  const f = fixture(t);
  f.state.rows = [native("TODO-OLD", OLD)];
  const input = await f.input({ action: "REASSIGN", reason: "Reviewed target transfer" });
  f.state.onRemove = async () => { throw new Error("Simulated lost removal response"); };
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.state.calls.add.length, 1);
  assert.equal(f.state.calls.remove.length, 1);
  assert.equal(f.workflow.events().length, 0);
  f.state.rows = f.state.rows.filter(row => row.allocated_to === TARGET);
  const result = await f.workflow.commandStatus(ADMIN, input.requestId);
  assert.equal(result.verified, true);
  assert.equal(f.state.calls.remove.length, 1);
});

test("two connections and concurrent Admins cannot dispatch competing assignment commands", async t => {
  const f = fixture(t), input = await f.input(), entered = deferred(), finish = deferred();
  const second = f.make(f.open());
  f.state.onAdd = async (_ctx, scope) => {
    entered.resolve();
    await finish.promise;
    f.state.rows.push(native("TODO-CONCURRENT", scope.assignee));
  };
  const first = f.workflow.execute(ADMIN, input);
  await entered.promise;
  await assert.rejects(second.execute({ ...ADMIN, erpUser: "admin2@example.test" }, {
    ...input, requestId: "assignment-other-0002", assignee: OLD,
  }), { status: 409 });
  await assert.rejects(second.execute(ADMIN, input), pending);
  finish.resolve();
  assert.equal((await first).verified, true);
  assert.equal(f.state.calls.add.length, 1);
  assert.equal(f.workflow.events().length, 1);
});

test("expired native call can be reconciled without a second POST or a late receipt overwriting another result", async t => {
  const f = fixture(t), input = await f.input(), entered = deferred(), finish = deferred();
  f.state.onAdd = async () => { entered.resolve(); await finish.promise; f.state.rows = [native("TODO-LATE-LEASE")]; };
  const first = f.workflow.execute(ADMIN, input);
  await entered.promise;
  f.state.now += 101;
  await assert.rejects(f.workflow.commandStatus(ADMIN, input.requestId), pending);
  finish.resolve();
  await assert.rejects(first, pending);
  const result = await f.workflow.commandStatus(ADMIN, input.requestId);
  assert.equal(result.nativeToDoId, "TODO-LATE-LEASE");
  assert.equal(f.state.calls.add.length, 1);
  assert.equal(f.workflow.events().length, 1);
});

test("unexpected concurrent native collaborator blocks success and is never removed", async t => {
  const f = fixture(t), input = await f.input();
  f.state.onAdd = async () => {
    f.state.rows = [native("TODO-TARGET"), native("TODO-UNEXPECTED", OLD)];
  };
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.state.calls.remove.length, 0);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  assert.equal(f.workflow.events().length, 0);
});

test("approval and AssignmentVerified outbox commit atomically and recover after store failure", async t => {
  const f = fixture(t), input = await f.input();
  f.db.exec("CREATE TRIGGER fixture_block_event BEFORE INSERT ON support_assignment_events BEGIN SELECT RAISE(ABORT,'fixture unavailable'); END");
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  assert.equal(f.workflow.events().length, 0);
  assert.equal(f.row(input.requestId).state, "PENDING");
  f.db.exec("DROP TRIGGER fixture_block_event");
  const result = await f.workflow.commandStatus(ADMIN, input.requestId);
  assert.equal(result.verified, true);
  assert.equal(f.ticket().approval_state, "APPROVED");
  assert.equal(f.workflow.events().length, 1);
  assert.equal(f.state.calls.add.length, 1);
});

test("a removed verified assignment makes the old receipt pending and timers ineligible without reassigning silently", async t => {
  const f = fixture(t), input = await f.input();
  await f.workflow.execute(ADMIN, input);
  f.state.rows = [];
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.workflow.isTaskPending(TASK), true);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  assert.equal((await f.workflow.status(ADMIN, TASK)).state, "LOST");
  await assert.rejects(f.workflow.execute(ADMIN, await f.input({ requestId: "restore-request-0002" })), { status: 409 });
  await assert.rejects(f.workflow.execute(ADMIN, await f.input({
    requestId: "restore-request-0003", action: "REASSIGN", reason: "Explicitly restore verified assignment",
  })), pending);
  assert.equal(f.row("restore-request-0003").error_code, "HISTORICAL_ASSIGNMENT_BOUNDARY_REQUIRED");
  assert.equal(f.state.calls.add.length, 1);
  assert.equal(f.workflow.events().length, 1);
});

test("old command after a later reassignment cannot return a stale verified ACK", async t => {
  const f = fixture(t), input = await f.input();
  await f.workflow.execute(ADMIN, input);
  await f.workflow.execute(ADMIN, await f.input({
    requestId: "reassigned-request-0002", action: "REASSIGN", assignee: OLD, reason: "Current operator changed",
  }));
  await assert.rejects(f.workflow.commandStatus(ADMIN, input.requestId), pending);
  assert.equal(f.workflow.events().length, 2);
  assert.equal(f.ticket().approval_state, "APPROVED");
});

test("another Admin cannot recover a command under its original actor identity", async t => {
  const f = fixture(t), input = await f.input();
  f.state.onAdd = async () => {};
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  await assert.rejects(f.workflow.commandStatus({ ...ADMIN, erpUser: "admin2@example.test" }, input.requestId), { status: 404 });
  assert.equal(f.state.calls.add.length, 1);
});

test("malformed version, unsupported action, silent reassignment and arbitrary fields fail before writes", async t => {
  const f = fixture(t), input = await f.input();
  for (const patch of [
    { expectedVersion: "" }, { action: "APPROVE_AND_INVENT" }, { action: "REASSIGN", reason: "" },
    { requestId: "short" }, { channel: "UNTRUSTED" }, { duplicateTask: true },
  ]) await assert.rejects(f.workflow.execute(ADMIN, { ...input, ...patch }), error => [409, 422].includes(error.status));
  assert.equal(f.state.calls.add.length, 0);
  assert.equal(f.workflow.events().length, 0);
});

test("native method errors cannot leak provider text and no unverified event appears", async t => {
  const f = fixture(t), input = await f.input();
  f.state.onAdd = async () => { throw new Error("Authorization: fixture-secret-not-for-output"); };
  await assert.rejects(f.workflow.execute(ADMIN, input), error => {
    assert.equal(pending(error), true);
    assert.doesNotMatch(JSON.stringify({ message: error.message, receipt: error.assignment }), /fixture-secret/);
    return true;
  });
});

test("durable intent identity, immutable event reference and dispatched guards cannot be rewritten", async t => {
  const f = fixture(t), input = await f.input();
  await f.workflow.execute(ADMIN, input);
  for (const update of [
    "UPDATE support_assignment_commands SET actor='other@example.test'",
    "UPDATE support_assignment_commands SET add_dispatched=0",
    "UPDATE support_assignment_commands SET native_todo_id='TODO-OTHER'",
    "UPDATE support_assignment_commands SET event_id='other-event'",
  ]) assert.throws(() => f.db.exec(update), /immutable/);
});

test("assignment events use explicit bounded pagination without exposing native credentials", async t => {
  const f = fixture(t), input = await f.input();
  await f.workflow.execute(ADMIN, input);
  assert.equal(f.workflow.events({ limit: 1, offset: 0 }).length, 1);
  assert.equal(f.workflow.events({ limit: 1, offset: 1 }).length, 0);
  assert.throws(() => f.workflow.events({ limit: 101 }), { status: 422 });
  assert.throws(() => f.workflow.events({ offset: -1 }), { status: 422 });
  assert.doesNotMatch(JSON.stringify(f.workflow.events()), /lease_token|payload_hash|Authorization|token/);
});


test("native assignment changed during final authorization cannot emit a stale verification event", async t => {
  const f = fixture(t), input = await f.input();
  f.state.onAuthorize = async (_ctx, scope) => {
    if (scope.stage === "commit") f.state.rows = [];
  };
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  assert.equal(f.workflow.events().length, 0);
  assert.equal(f.workflow.isTaskPending(TASK), true);
});


test("reassign never mutates native ownership or emits success without exact same-ledger timer boundary proof", async t => {
  const f = fixture(t);
  f.state.rows = [native("TODO-OLD", OLD)];
  f.state.onFreeze = async (_ctx, value) => ({ verified: false, complete: true, erpSite: SITE,
    requestId: value.requestId, taskId: TASK, previousAssignee: OLD, boundaryMs: value.boundaryMs });
  const input = await f.input({ action: "REASSIGN", reason: "Review elapsed ownership" });
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.state.calls.add.length, 0); assert.equal(f.state.calls.remove.length, 0);
  assert.equal(f.workflow.events().length, 0); assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  const row = f.db.prepare("SELECT * FROM support_assignment_time_boundaries").get();
  assert.equal(row.boundary_ms, Math.floor(f.state.now / 1000) * 1000);
  assert.equal(row.receipt_json, null);
  assert.throws(() => f.db.exec("UPDATE support_assignment_time_boundaries SET boundary_ms=boundary_ms+1000"), /immutable/);
});

test("lost boundary acknowledgement resumes the immutable command after restart without duplicate native dispatch", async t => {
  const f = fixture(t); f.state.rows = [native("TODO-OLD", OLD)];
  const input = await f.input({ action: "REASSIGN", reason: "Review replayable boundary" });
  let receipt, first = true;
  f.state.onFreeze = async (_ctx, value) => {
    receipt ||= { verified: true, complete: true, erpSite: SITE, requestId: value.requestId,
      taskId: TASK, previousAssignee: OLD, boundaryMs: value.boundaryMs,
      ledgerId: "synthetic-existing-ledger", receiptId: "synthetic-one-boundary", frozenSessionIds: ["fixture-timer"] };
    if (first) { first = false; throw new Error("Lost receipt after durable ledger commit"); }
    return receipt;
  };
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.state.calls.add.length, 0);
  const cutoff = receipt.boundaryMs;
  f.state.now += 10000; f.reopen();
  const result = await f.workflow.execute(ADMIN, input);
  assert.equal(result.verified, true);
  assert.equal(f.state.calls.add.length, 1); assert.equal(f.state.calls.remove.length, 1);
  assert.equal(f.workflow.events().length, 1);
  assert.ok(f.state.calls.freeze.every(value => value.boundaryMs === cutoff));
  assert.equal(JSON.parse(f.db.prepare("SELECT receipt_json FROM support_assignment_time_boundaries").get().receipt_json).receiptId,
    "synthetic-one-boundary");
});

test("external removal before the controlled boundary cannot be replaced by observation-time proof", async t => {
  const f = fixture(t); f.state.rows = [native("TODO-OLD", OLD)];
  const input = await f.input({ action: "REASSIGN", reason: "Native ownership changed elsewhere" });
  f.state.onRead = async (_ctx, meta) => {
    if (meta.stage === "before-write") f.state.rows = [native("TODO-EXTERNAL-NEW", TARGET)];
    return { verified: true, complete: true, erpSite: SITE, taskId: TASK, assignments: f.state.rows };
  };
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  assert.equal(f.row(input.requestId).error_code, "HISTORICAL_ASSIGNMENT_BOUNDARY_REQUIRED");
  assert.equal(f.state.calls.freeze.length, 0); assert.equal(f.state.calls.add.length, 0);
  assert.equal(f.workflow.events().length, 0);
});

// Recovery fixtures model a reviewed native operation journal. They do not claim
// that standard ERPNext ToDo records provide this final-operation interface.
async function rejectedReassignment(t) {
  const f = fixture(t);
  await f.workflow.execute(ADMIN, await f.input({ assignee: OLD }));
  const input = await f.input({ requestId: "rejected-reassignment-0002", assignee: TARGET,
    action: "REASSIGN", reason: "Reviewed owner handoff" });
  f.state.onAdd = async () => { throw new Error("Native operation outcome is unknown to the caller."); };
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  return { f, input };
}
function installFinalOutcome(f, patch = {}) {
  f.providers.assignmentOutcomesReviewed = true;
  f.providers.readAssignmentOutcome = async (_ctx, args) => ({
    verified: true, complete: true, final: true, noFurtherWrites: true,
    erpSite: SITE, requestId: args.requestId, taskId: args.taskId, actor: args.actor,
    intentHash: args.intentHash, baselineHash: args.baselineHash,
    outcome: "REJECTED", sourceId: "NATIVE-OUTCOME-1", revision: "revision-1",
    operations: args.operations.map(item => ({ ...item, final: true, outcome: "REJECTED",
      effect: "NONE", sourceId: "NATIVE-OP-" + item.stage })), ...patch,
  });
}

test("pending original Admin recovers immutable intent after restart, with dispatched stage and exact native readback", async t => {
  const { f, input } = await rejectedReassignment(t);
  f.reopen();
  const result = await f.workflow.status(ADMIN, TASK);
  assert.equal(result.pendingCommand.requestId, input.requestId);
  assert.equal(result.pendingCommand.intent.expectedVersion, input.expectedVersion);
  assert.equal(result.pendingCommand.intent.reason, input.reason);
  assert.equal(result.pendingCommand.recovery.actor, ADMIN.erpUser);
  assert.deepEqual(result.pendingCommand.recovery.dispatchedStages, ["add"]);
  assert.equal(result.pendingCommand.recovery.canResume, false);
  assert.equal(result.pendingCommand.recovery.outcomeSourceAvailable, false);
  assert.equal(result.pendingCommand.recovery.nativeReadbackVerified, true);
  assert.deepEqual(result.pendingCommand.recovery.nativeAssignments, [{ id: "TODO-1", assignee: OLD }]);
  assert.equal(result.pendingCommand.recovery.timeBoundary.oldAssignmentRemainsFenced, true);
  const other = await f.workflow.status({ ...ADMIN, erpUser: "admin2@example.test" }, TASK);
  assert.equal(other.pendingCommand, undefined);
  assert.equal(other.recoveryOwner, ADMIN.erpUser);
  await assert.rejects(f.workflow.commandStatus({ ...ADMIN, erpUser: "admin2@example.test" }, input.requestId), { status: 404 });
});

test("missing or unreviewed native outcome source keeps the original lock and never infers rejection from unchanged ToDo", async t => {
  const { f, input } = await rejectedReassignment(t);
  let journalReads = 0;
  f.providers.readAssignmentOutcome = async () => { journalReads++; throw new Error("not reviewed"); };
  await assert.rejects(f.workflow.commandStatus(ADMIN, input.requestId), error => {
    assert.equal(error.assignment.recovery.outcomeSourceAvailable, false);
    assert.equal(error.assignment.recovery.nativeReadbackVerified, true);
    assert.match(error.assignment.recovery.requiredEvidence.join(" "), /unable to run later/);
    return pending(error);
  });
  assert.equal(journalReads, 0);
  assert.equal(f.row(input.requestId).state, "PENDING");
  assert.equal((await f.workflow.status(ADMIN, TASK)).pendingRequestId, input.requestId);
  assert.equal(f.state.calls.add.length, 2); // Original assignment and one rejected dispatch only.
  assert.equal(f.state.calls.remove.length, 0);
});

test("exact final rejected native journal releases only the command lock, retaining immutable cutoff and approval gate", async t => {
  const { f, input } = await rejectedReassignment(t);
  const before = f.db.prepare("SELECT * FROM support_assignment_time_boundaries WHERE request_id=?").get(input.requestId);
  const dispatched = { add: f.row(input.requestId).add_dispatched, remove: f.row(input.requestId).remove_dispatched };
  installFinalOutcome(f);
  const result = await f.workflow.commandStatus(ADMIN, input.requestId);
  assert.equal(result.state, "CANCELLED");
  assert.equal(result.verified, false);
  assert.equal(result.outcomeVerified, true);
  assert.equal(result.nativeOutcome, "REJECTED");
  assert.equal(result.oldAssignmentRemainsFenced, true);
  assert.equal(result.frozenIntervalsRetained, true);
  assert.deepEqual(result.nativeAssignments, [{ id: "TODO-1", assignee: OLD }]);
  assert.equal(f.row(input.requestId).state, "CONFLICT");
  assert.equal(f.row(input.requestId).add_dispatched, dispatched.add);
  assert.equal(f.row(input.requestId).remove_dispatched, dispatched.remove);
  assert.equal((await f.workflow.status(ADMIN, TASK)).pendingRequestId, null);
  assert.equal(f.workflow.isTaskPending(TASK), true);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  assert.equal(f.workflow.events().length, 1);
  assert.deepEqual(f.db.prepare("SELECT * FROM support_assignment_time_boundaries WHERE request_id=?").get(input.requestId), before);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM support_assignment_recoveries").get().n, 1);
  assert.throws(() => f.db.prepare("DELETE FROM support_assignment_recoveries").run(), /retained/);
  assert.throws(() => f.db.prepare("UPDATE support_assignment_recoveries SET source_revision='changed'").run(), /immutable/);
  f.reopen();
  const replay = await f.workflow.execute(ADMIN, input);
  assert.deepEqual(replay, result);
  assert.equal(f.state.calls.add.length, 2);
  assert.equal(f.state.calls.remove.length, 0);
});

test("verified cancelled request permits a fresh explicit handoff without changing prior intent, flags or outcome", async t => {
  const { f, input } = await rejectedReassignment(t);
  installFinalOutcome(f, { outcome: "CANCELLED" });
  await f.workflow.commandStatus(ADMIN, input.requestId);
  const original = { ...f.row(input.requestId) };
  f.state.onAdd = null;
  const fresh = await f.input({ requestId: "fresh-reassignment-0003", action: "REASSIGN", reason: "New reviewed native handoff" });
  const result = await f.workflow.execute(ADMIN, fresh);
  assert.equal(result.verified, true);
  assert.notEqual(result.nativeToDoId, "TODO-1");
  assert.equal(f.workflow.events().length, 2);
  const oldReplay = await f.workflow.commandStatus(ADMIN, input.requestId);
  assert.equal(oldReplay.state, "CANCELLED");
  assert.equal(oldReplay.verified, false);
  assert.deepEqual({ ...f.row(input.requestId) }, original);
  assert.equal((await f.workflow.status(ADMIN, TASK)).state, "VERIFIED");
});

test("incomplete, foreign, nonfinal, effectful or mismatched native outcome cannot unlock a rejected command", async t => {
  for (const patch of [
    { complete: false }, { final: false }, { noFurtherWrites: false }, { erpSite: "https://other.fixture.test" },
    { requestId: "unrelated-request-0000" }, { taskId: "TASK-OTHER" }, { actor: "admin2@example.test" },
    { intentHash: "f".repeat(64) }, { baselineHash: "f".repeat(64) }, { outcome: "UNKNOWN" },
    { sourceId: "" }, { revision: "" }, { operations: [] },
    { operations: [{ stage: "add", idempotencyKey: "wrong", final: true, outcome: "REJECTED", effect: "NONE", sourceId: "OP-1" }] },
  ]) {
    const { f, input } = await rejectedReassignment(t);
    installFinalOutcome(f, patch);
    await assert.rejects(f.workflow.commandStatus(ADMIN, input.requestId), error =>
      pending(error) && error.assignment.errorCode === "NATIVE_OUTCOME_UNVERIFIED");
    assert.equal((await f.workflow.status(ADMIN, TASK)).pendingRequestId, input.requestId);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM support_assignment_recoveries").get().n, 0);
    assert.equal(f.workflow.events().length, 1);
  }
});

test("changed native journal revision between reads keeps recovery pending", async t => {
  const { f, input } = await rejectedReassignment(t);
  installFinalOutcome(f);
  const read = f.providers.readAssignmentOutcome;
  let n = 0;
  f.providers.readAssignmentOutcome = async (...args) => ({ ...await read(...args), revision: "revision-" + (++n) });
  await assert.rejects(f.workflow.commandStatus(ADMIN, input.requestId), pending);
  assert.equal(f.row(input.requestId).error_code, "NATIVE_OUTCOME_UNVERIFIED");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM support_assignment_recoveries").get().n, 0);
});

test("native assignment changing during outcome read cannot be cancelled or blindly restored", async t => {
  const { f, input } = await rejectedReassignment(t);
  installFinalOutcome(f);
  const read = f.providers.readAssignmentOutcome;
  f.providers.readAssignmentOutcome = async (...args) => {
    const proof = await read(...args);
    f.state.rows = [native("TODO-EXTERNAL-OLD", OLD)];
    return proof;
  };
  await assert.rejects(f.workflow.commandStatus(ADMIN, input.requestId), pending);
  assert.equal(f.row(input.requestId).state, "PENDING");
  assert.deepEqual(f.state.rows.map(row => row.name), ["TODO-EXTERNAL-OLD"]);
  assert.equal(f.state.calls.remove.length, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM support_assignment_recoveries").get().n, 0);
});

test("Admin authority is rechecked after native outcome read and before releasing the command lock", async t => {
  const { f, input } = await rejectedReassignment(t);
  installFinalOutcome(f);
  f.state.onAuthorize = async (_ctx, args) => {
    if (args.stage === "native-outcome-commit") throw denied();
  };
  await assert.rejects(f.workflow.commandStatus(ADMIN, input.requestId), { status: 403 });
  assert.equal(f.row(input.requestId).state, "PENDING");
  assert.equal(f.row(input.requestId).lease_token, null);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM support_assignment_recoveries").get().n, 0);
});

test("concurrent outcome reconciliation shares the original task lock and creates one immutable recovery", async t => {
  const { f, input } = await rejectedReassignment(t);
  installFinalOutcome(f);
  const entered = deferred(), release = deferred(), read = f.providers.readAssignmentOutcome;
  let count = 0;
  f.providers.readAssignmentOutcome = async (...args) => {
    if (++count === 1) { entered.resolve(); await release.promise; }
    return read(...args);
  };
  const other = f.make(f.open());
  const first = f.workflow.commandStatus(ADMIN, input.requestId);
  await entered.promise;
  await assert.rejects(other.commandStatus(ADMIN, input.requestId), pending);
  release.resolve();
  assert.equal((await first).state, "CANCELLED");
  assert.equal((await other.commandStatus(ADMIN, input.requestId)).outcomeVerified, true);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM support_assignment_recoveries").get().n, 1);
  assert.equal(f.state.calls.add.length, 2);
});

test("partially successful reassignment stays pending until exact forward native outcome, not cancellation", async t => {
  const f = fixture(t);
  await f.workflow.execute(ADMIN, await f.input({ assignee: OLD }));
  const input = await f.input({ requestId: "partial-reassignment-0002", action: "REASSIGN", reason: "Owner handoff" });
  f.state.onRemove = async () => { throw new Error("Native removal response lost."); };
  await assert.rejects(f.workflow.execute(ADMIN, input), pending);
  installFinalOutcome(f);
  let reads = 0;
  const read = f.providers.readAssignmentOutcome;
  f.providers.readAssignmentOutcome = async (...args) => { reads++; return read(...args); };
  await assert.rejects(f.workflow.commandStatus(ADMIN, input.requestId), pending);
  assert.equal(reads, 0); // Two owners differ from the exact original native baseline.
  assert.equal(f.state.rows.length, 2);
  assert.equal(f.state.calls.remove.length, 1);
  f.state.rows = f.state.rows.filter(row => row.allocated_to === TARGET); // Synthetic authorized native forward completion.
  const result = await f.workflow.commandStatus(ADMIN, input.requestId);
  assert.equal(result.verified, true);
  assert.equal(f.workflow.events().length, 2);
  assert.equal(f.state.calls.add.length, 2);
  assert.equal(f.state.calls.remove.length, 1);
});

test("a now-ineligible target cannot block verified no-effect recovery by the current original Admin", async t => {
  const { f, input } = await rejectedReassignment(t);
  installFinalOutcome(f);
  f.state.eligible = false;
  const result = await f.workflow.commandStatus(ADMIN, input.requestId);
  assert.equal(result.state, "CANCELLED");
  assert.equal(result.verified, false);
  assert.equal(f.state.calls.add.length, 2);
  assert.equal(f.workflow.events().length, 1);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
});

test("native outcome lookup cannot swap the original Admin identity before committing recovery", async t => {
  const { f, input } = await rejectedReassignment(t);
  installFinalOutcome(f);
  const ctx = { ...ADMIN }, read = f.providers.readAssignmentOutcome;
  f.providers.readAssignmentOutcome = async (...args) => {
    const proof = await read(...args);
    ctx.erpUser = "admin2@example.test";
    return proof;
  };
  await assert.rejects(f.workflow.commandStatus(ctx, input.requestId), { status: 403 });
  assert.equal(f.row(input.requestId).state, "PENDING");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM support_assignment_recoveries").get().n, 0);
});


test("status exposes only the subject from the authorized exact Task readback without changing its version", async t => {
  const f = fixture(t);
  const before = await f.workflow.status(ADMIN, TASK);
  f.state.onRead = async (_ctx, scope) => ({ verified: true, complete: true, erpSite: SITE,
    taskId: scope.taskId, taskTitle: "Internal application review — اردو", assignments: [] });
  const current = await f.workflow.status(ADMIN, TASK);
  assert.equal(current.taskId, TASK); assert.equal(current.taskTitle, "Internal application review — اردو");
  assert.equal(current.version, before.version);
  f.state.onRead = async () => ({ verified: true, complete: true, erpSite: SITE,
    taskId: "FOREIGN-TASK", taskTitle: "Wrong Task", assignments: [] });
  await assert.rejects(f.workflow.status(ADMIN, TASK), { status: 503 });
  f.state.allowed = false;
  await assert.rejects(f.workflow.status(ADMIN, TASK), { status: 403 });
  assert.equal(f.state.calls.add.length, 0); assert.equal(f.state.calls.remove.length, 0);
});
