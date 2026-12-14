import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClientIntakeWorkflow, CLIENT_INTAKE_FILE_GUARDS } from "../server/support-client-intake.js";

const SITE = "https://erp.fixture.test";
const CTX = Object.freeze({ erpUser: "client@example.test", erpSite: SITE });
const ID = "11c1f906-e743-4d38-a0c5-7fdf35898201";
const INPUT = Object.freeze({ requestId: ID, subject: "Client fixture ticket", message: "Private fixture details",
  priority: "1", projectId: "PROJ-CLIENT-1", attachments: [] });
const file = (name = "fixture.txt", text = "private attachment fixture") => ({
  fileName: name, contentType: "text/plain", contentBase64: Buffer.from(text).toString("base64"),
});
const denied = () => Object.assign(new Error("Current Client authorization denied."), { status: 403 });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "support-client-intake-"));
  const path = join(dir, "fixture.sqlite");
  const handles = [], providerSets = [];
  const open = () => { const handle = new DatabaseSync(path); handles.push(handle); return handle; };
  let db = open();
  const state = {
    now: 1800000000000, allowed: true, customer: "Fixture Customer", company: "Fixture Company",
    defaultProject: "PROJ-CLIENT-1", projectTitle: "Fixture Project", taskCounter: 0, fileCounter: 0,
    nativeTasks: new Map(), nativeFiles: new Map(),
    calls: { validate: [], create: [], verify: [], commit: [], upload: [], resolve: [], resolveFile: [] },
  };
  const configureResolvers = providers => {
    if (state.taskResolver) providers.resolveCreatedTask = async (ctx, args) => {
      state.calls.resolve.push(args);
      if (state.onResolve) return state.onResolve(ctx, args);
      const task = [...state.nativeTasks.values()].find(item =>
        item.erpSite === args.erpSite && item.requestId === args.requestId);
      return task ? { verified: true, taskId: task.taskId, requestId: args.requestId,
        creator: args.creator, customer: args.customer, erpSite: args.erpSite } : null;
    };
    if (state.fileResolver) providers.resolveAttachment = async (ctx, args) => {
      state.calls.resolveFile.push(args);
      if (state.onResolveFile) return state.onResolveFile(ctx, args);
      const native = [...state.nativeFiles.values()].find(item => item.requestId === args.requestId &&
        item.index === args.index && item.hash === args.hash && item.taskId === args.taskId);
      return native ? { ...native, verified: true, creator: args.creator, customer: args.customer, erpSite: args.erpSite } : null;
    };
  };
  const make = (target = db, erpSite = SITE) => {
    target.exec([
      "CREATE TABLE IF NOT EXISTS fixture_bindings(erp_site TEXT NOT NULL,ticket_id TEXT NOT NULL,task_id TEXT NOT NULL,PRIMARY KEY(erp_site,ticket_id));",
      "CREATE TABLE IF NOT EXISTS fixture_outbox(event_id TEXT PRIMARY KEY,erp_site TEXT NOT NULL,ticket_id TEXT NOT NULL,UNIQUE(erp_site,ticket_id));",
    ].join("\n"));
    const providers = {
      async validate(ctx, args) {
        state.calls.validate.push(args);
        if (!state.allowed) throw denied();
        if (state.onValidate) await state.onValidate(ctx, args);
        return { customer: state.customer, company: state.company,
          projectId: args.projectId || args.payload.projectId || state.defaultProject, projectTitle: state.projectTitle };
      },
      async createTask(ctx, args) {
        state.calls.create.push(args);
        const taskId = "TASK-CLIENT-" + (++state.taskCounter);
        const native = { verified: true, taskId, projectId: args.projectId, subject: args.payload.subject,
          status: "Open", modified: "2026-12-02T08:00:00.000Z", requestId: args.requestId,
          erpSite: args.erpSite, creator: args.creator, customer: args.customer };
        state.nativeTasks.set(taskId, native);
        return state.onCreate ? state.onCreate(ctx, args, taskId) : { taskId };
      },
      async verifyTask(ctx, args) {
        state.calls.verify.push(args);
        return state.onVerify ? state.onVerify(ctx, args) : { ...state.nativeTasks.get(args.taskId) };
      },
      commitTicket(ctx, args) {
        state.calls.commit.push(args);
        target.prepare("INSERT INTO fixture_bindings(erp_site,ticket_id,task_id) VALUES(?,?,?)")
          .run(args.erpSite, args.ticketId, args.taskId);
        const eventId = "event:" + args.ticketId;
        target.prepare("INSERT INTO fixture_outbox(event_id,erp_site,ticket_id) VALUES(?,?,?)")
          .run(eventId, args.erpSite, args.ticketId);
        return state.onCommit ? state.onCommit(ctx, args, target) : { verified: true, eventId };
      },
      async uploadAttachment(ctx, args) {
        state.calls.upload.push(args);
        const actualHash = createHash("sha256").update(Buffer.from(args.file.contentBase64, "base64")).digest("hex");
        assert.equal(actualHash, args.hash);
        const native = { verified: true, fileId: "FILE-CLIENT-" + (++state.fileCounter),
          taskId: args.taskId, hash: args.hash, requestId: args.requestId, index: args.index };
        state.nativeFiles.set(native.fileId, native);
        return state.onUpload ? state.onUpload(ctx, args, native) : native;
      },
    };
    configureResolvers(providers);
    providerSets.push(providers);
    return { workflow: createClientIntakeWorkflow({
      db: target, erpSite, providers, clock: () => state.now, leaseMs: 100,
    }), providers };
  };
  const first = make();
  t.after(() => {
    for (const handle of handles) { try { handle.close(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    state, directory: dir, workflow: first.workflow, providers: first.providers, open,
    make: (target, site) => make(target, site).workflow,
    get db() { return db; },
    row: (id = ID, site = SITE) => db.prepare("SELECT * FROM support_client_intakes WHERE erp_site=? AND request_id=?").get(site, id),
    count: table => db.prepare("SELECT COUNT(*) AS n FROM " + table).get().n,
    reopen() { db.close(); db = open(); return make().workflow; },
    taskResolver() { state.taskResolver = true; providerSets.forEach(configureResolvers); },
    fileResolver() { state.fileResolver = true; providerSets.forEach(configureResolvers); },
  };
}
const pending = async call => {
  let caught;
  await assert.rejects(call, error => { caught = error; assert.equal(error.status, 503); return true; });
  return caught;
};

test("durable intent precedes POST; known Task ID precedes verification and atomic ticket/mapping/outbox commit", async t => {
  const f = fixture(t);
  f.state.onCreate = async (_ctx, args, taskId) => {
    assert.equal(f.row().state, "CREATING");
    assert.equal(f.row().task_id, null);
    assert.equal(args.payload.message, INPUT.message);
    assert.equal(args.payload.priority, "Medium");
    assert.equal(args.projectId, INPUT.projectId);
    assert.match(f.row().payload_hash, /^[0-9a-f]{64}$/);
    return { taskId };
  };
  f.state.onVerify = async (_ctx, args) => {
    assert.equal(f.row().task_id, args.taskId);
    assert.equal(f.row().state, "KNOWN");
    assert.equal(f.count("support_client_tickets"), 0);
    return { ...f.state.nativeTasks.get(args.taskId) };
  };
  const result = await f.workflow.execute(CTX, INPUT);
  assert.equal(result.success, true);
  assert.equal(result.task.id, result.task.erpTaskId);
  assert.equal(result.task.stage, "Open");
  assert.equal(result.task.project, "Fixture Project");
  assert.equal(result.intake.requestId, ID);
  assert.equal(result.intake.state, "COMPLETE");
  assert.equal(f.row().state, "COMPLETE");
  assert.equal(f.row().lease_token, null);
  assert.equal(f.count("support_client_tickets"), 1);
  assert.equal(f.count("fixture_bindings"), 1);
  assert.equal(f.count("fixture_outbox"), 1);
  const ticket = f.db.prepare("SELECT * FROM support_client_tickets").get();
  assert.equal(ticket.approval_state, "PENDING_REVIEW");
  assert.equal(ticket.erp_task_id, result.task.id);
  assert.equal(ticket.event_id, "event:" + ticket.ticket_id);
  assert.equal(f.state.calls.commit[0].verifiedTask.taskId, result.task.id);
  const events = f.db.prepare("SELECT event FROM support_client_intake_audit ORDER BY id").all().map(row => row.event);
  for (const [a, b] of [["INTAKE_INTENT_RECORDED", "NATIVE_CREATE_DISPATCHED"],
    ["NATIVE_TASK_ID_PERSISTED", "NATIVE_TASK_VERIFIED"],
    ["NATIVE_TASK_VERIFIED", "TICKET_MAPPING_AND_EVENT_COMMITTED"]]) assert.ok(events.indexOf(a) < events.indexOf(b));
});

test("a lost native POST acknowledgement reconciles immediately without a second Task create", async t => {
  const f = fixture(t);
  f.taskResolver();
  f.state.onCreate = async () => { throw new Error("Native Task committed but response was lost"); };
  const completed = await f.workflow.execute(CTX, INPUT);
  assert.equal(completed.success, true);
  assert.equal(completed.intake.state, "COMPLETE");
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.resolve.length, 1);
  assert.equal(f.state.calls.verify.length, 1);
  assert.equal(f.state.calls.commit.length, 1);
  assert.equal(f.row().state, "COMPLETE");
  assert.equal(f.count("support_client_tickets"), 1);
  assert.equal(f.count("fixture_outbox"), 1);
});

test("accepted ticket receipt proves the stored native mapping even when attachments remain pending", async t => {
  const f = fixture(t);
  f.state.onUpload = async () => { throw Error("Attachment delivery unavailable"); };
  const input={...INPUT, attachments:[file()]};
  const result=await f.workflow.execute(CTX,input);
  assert.equal(result.intake.state,"COMPLETE");
  const row=f.row();
  const receipt=await f.workflow.status(CTX,ID);
  assert.equal(receipt.taskAccepted,true);
  assert.equal(receipt.taskId,row.task_id);
  assert.equal(f.count("support_client_tickets"),1);
});

test("same UUID/payload returns the existing Client shape and complete status recovers lost success without another POST", async t => {
  const f = fixture(t);
  const first = await f.workflow.execute(CTX, INPUT);
  const repeated = await f.workflow.execute(CTX, {
    requestId: ID, subject: " " + INPUT.subject + " ", details: INPUT.message,
    priority: "Medium", project: INPUT.projectId,
  });
  assert.deepEqual(repeated, first);
  const status = await f.workflow.status(CTX, ID);
  assert.equal(status.state, "COMPLETE");
  assert.equal(status.taskId, first.task.id);
  assert.equal(status.retryable, false);
  assert.deepEqual(status.result, first);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.verify.length, 1);
  assert.equal(f.state.calls.commit.length, 1);
  assert.equal(f.state.calls.validate.at(-1).stage, "status");
});

test("same global site UUID rejects a changed payload, another creator and changed customer without disclosing the receipt", async t => {
  const f = fixture(t);
  const first = await f.workflow.execute(CTX, INPUT);
  await assert.rejects(() => f.workflow.execute(CTX, { ...INPUT, message: "Changed request" }), error => {
    assert.equal(error.status, 409);
    assert.equal(error.intake.taskId, first.task.id);
    return true;
  });
  for (const call of [
    () => f.workflow.execute({ ...CTX, erpUser: "other-client@example.test" }, INPUT),
    () => f.workflow.status({ ...CTX, erpUser: "other-client@example.test" }, ID),
  ]) await assert.rejects(call, error => {
    assert.equal(error.status, 403);
    assert.equal(error.intake, undefined);
    assert.equal(error.intakeRecorded, undefined);
    return true;
  });
  f.state.customer = "Different Customer";
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), error => {
    assert.equal(error.status, 403);
    assert.equal(error.intake, undefined);
    assert.equal(error.intakeRecorded, undefined);
    return true;
  });
  await assert.rejects(() => f.workflow.status(CTX, ID), { status: 403 });
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.count("support_client_intakes"), 1);
});

test("separate ERP sites may use the same UUID while request scope and known Task identity remain immutable", async t => {
  const f = fixture(t);
  const first = await f.workflow.execute(CTX, INPUT);
  const otherSite = "https://other-erp.fixture.test";
  const second = await f.make(f.db, otherSite).execute({ ...CTX, erpSite: otherSite }, INPUT);
  assert.notEqual(first.task.id, second.task.id);
  assert.equal(f.count("support_client_intakes"), 2);
  for (const patch of ["creator='other'", "customer='Other Customer'", "company='Other Company'",
    "project_id='OTHER-PROJECT'", "payload_hash='changed'", "payload_json='{}'", "task_id='OTHER-TASK'"]) {
    assert.throws(() => f.db.prepare("UPDATE support_client_intakes SET " + patch +
      " WHERE erp_site=? AND request_id=?").run(SITE, ID), /immutable/);
  }
  await assert.rejects(() => f.workflow.status({ ...CTX, erpSite: otherSite }, ID), { status: 403 });
  assert.equal(f.row().task_id, first.task.id);
});

test("strict input validation rejects oversize/malformed files before native create and never trusts caller visibility claims", async t => {
  const f = fixture(t);
  for (const patch of [
    { subject: "x".repeat(181) }, { message: "x".repeat(10001) },
    { priority: "Critical" }, { attachments: [file("../bad.txt")] },
    { attachments: [file("bad.txt", "")] },
    { attachments: [{ ...file(), contentBase64: "YQ=\n" }] },
    { attachments: [{ ...file(), contentBase64: "YR==" }] },
    { attachments: [{ ...file(), contentBase64: "YQ== " }] },
    { attachments: [{ ...file(), contentBase64: "A".repeat(4 * Math.ceil(10485760 / 3) + 4) }] },
    { attachments: Array.from({ length: 6 }, (_, index) => file("file" + index + ".txt")) },
  ]) await assert.rejects(() => f.workflow.execute(CTX, { ...INPUT, ...patch }), error => {
    assert.equal(error.status, 422);
    assert.equal(error.intakeRecorded, false);
    assert.equal(error.intake, undefined);
    return true;
  });
  await assert.rejects(() => f.workflow.execute(CTX, { ...INPUT, requestId: "not-a-uuid" }), { status: 422 });
  assert.equal(f.state.calls.create.length, 0);
  assert.equal(f.count("support_client_intakes"), 0);
  const result = await f.workflow.execute(CTX, { ...INPUT, origin: "INTERNAL", customerVisible: false, customer: "Forged Customer" });
  assert.equal(result.success, true);
  assert.equal(f.row().customer, "Fixture Customer");
  assert.equal(f.state.calls.create[0].payload.origin, undefined);
  assert.equal(f.state.calls.create[0].payload.customerVisible, undefined);
});

test("all existing numeric priorities retain their meaning", async t => {
  const f = fixture(t);
  for (const [priority, expected] of [["0", "Low"], ["1", "Medium"], ["2", "High"], ["3", "Urgent"]]) {
    const requestId = ID.slice(0, -1) + priority;
    await f.workflow.execute(CTX, { ...INPUT, requestId, priority });
    assert.equal(f.state.calls.create.at(-1).payload.priority, expected);
  }
});

test("default project resolution is frozen for retry; current Company drift rejects continuation", async t => {
  const f = fixture(t);
  f.state.onVerify = async () => { throw new Error("Temporary verification failure"); };
  const body = { ...INPUT, projectId: "" };
  const first = await pending(() => f.workflow.execute(CTX, body));
  assert.ok(first.intake.taskId);
  assert.equal(first.intake.retryable, true);
  f.state.defaultProject = "PROJ-REORDERED";
  f.state.onVerify = null;
  const recovered = await f.workflow.execute(CTX, body);
  assert.equal(f.row().project_id, "PROJ-CLIENT-1");
  assert.equal(f.state.calls.verify.at(-1).projectId, "PROJ-CLIENT-1");
  assert.equal(recovered.task.id, first.intake.taskId);
  f.state.company = "Changed Company";
  await assert.rejects(() => f.workflow.execute(CTX, body), error => {
    assert.equal(error.status, 409);
    assert.equal(error.intake.taskId, recovered.task.id);
    return true;
  });
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.row().company, "Fixture Company");
});

test("lost native creation response stays pending, cannot replay POST and has no accepted ticket or event", async t => {
  const f = fixture(t);
  f.state.onCreate = async () => { throw new Error("credential=must-not-escape"); };
  const first = await pending(() => f.workflow.execute(CTX, INPUT));
  assert.equal(first.intake.state, "PENDING_SYNC");
  assert.equal(first.intake.taskId, null);
  assert.equal(first.intake.retryable, false);
  assert.doesNotMatch(first.message, /credential=/);
  await pending(() => f.workflow.execute(CTX, INPUT));
  const receipt = await f.workflow.status(CTX, ID);
  assert.equal(receipt.state, "PENDING_SYNC");
  assert.equal(receipt.result, undefined);
  assert.equal(f.count("support_client_tickets"), 0);
  assert.equal(f.count("fixture_outbox"), 0);
  assert.equal(f.state.calls.create.length, 1);
});

test("exact native correlation recovers the one Task after restart; wrong correlation never binds or creates again", async t => {
  const f = fixture(t);
  f.state.onCreate = async () => { throw new Error("Native reply lost"); };
  await pending(() => f.workflow.execute(CTX, INPUT));
  const existingTaskId = [...f.state.nativeTasks.keys()][0];
  f.taskResolver();
  const restarted = f.reopen();
  f.state.onResolve = async (_ctx, args) => ({
    verified: true, taskId: existingTaskId, requestId: ID, erpSite: SITE,
    creator: "other-client@example.test", customer: args.customer,
  });
  const rejected = await pending(() => restarted.execute(CTX, INPUT));
  assert.equal(rejected.intake.taskId, null);
  assert.equal(f.state.calls.commit.length, 0);
  f.state.onResolve = null;
  const result = await restarted.execute(CTX, INPUT);
  assert.equal(result.task.id, existingTaskId);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.count("support_client_tickets"), 1);
  assert.equal(f.count("fixture_outbox"), 1);
});

test("wrong native readback ID/project/principal cannot be accepted; known Task ID remains recoverable", async t => {
  const f = fixture(t);
  for (const patch of [
    { taskId: "TASK-FOREIGN" }, { projectId: "PROJ-FOREIGN" },
    { creator: "foreign@example.test" }, { customer: "Foreign Customer" },
    { erpSite: "https://foreign.fixture.test" }, { subject: "Different subject" },
    { verified: false },
  ]) {
    f.state.onVerify = async (_ctx, args) => ({ ...f.state.nativeTasks.get(args.taskId), ...patch });
    const error = await pending(() => f.workflow.execute(CTX, INPUT));
    assert.ok(error.intake.taskId);
    assert.equal(error.intake.retryable, true);
    assert.equal(error.intake.result, undefined);
    assert.equal(f.count("support_client_tickets"), 0);
    assert.equal(f.count("fixture_outbox"), 0);
  }
  f.state.onVerify = null;
  const result = await f.workflow.execute(CTX, INPUT);
  assert.equal(result.success, true);
  assert.equal(f.state.calls.create.length, 1);
});

test("ticket/mapping/outbox failure rolls back together while preserving the verified native Task ID", async t => {
  const f = fixture(t);
  f.state.onCommit = () => { throw new Error("Synthetic failure after mapping and outbox writes"); };
  const first = await pending(() => f.workflow.execute(CTX, INPUT));
  assert.ok(first.intake.taskId);
  assert.equal(f.row().state, "VERIFIED");
  assert.equal(f.count("support_client_tickets"), 0);
  assert.equal(f.count("fixture_bindings"), 0);
  assert.equal(f.count("fixture_outbox"), 0);
  f.state.onCommit = null;
  const result = await f.workflow.execute(CTX, INPUT);
  assert.equal(result.task.id, first.intake.taskId);
  assert.equal(f.count("support_client_tickets"), 1);
  assert.equal(f.count("fixture_bindings"), 1);
  assert.equal(f.count("fixture_outbox"), 1);
  assert.equal(f.state.calls.create.length, 1);
});

test("a thenable commit result is rejected and cannot leave a partially accepted local ticket", async t => {
  const f = fixture(t);
  f.state.onCommit = () => Promise.resolve({ verified: true, eventId: "not-a-sync-proof" });
  await pending(() => f.workflow.execute(CTX, INPUT));
  assert.equal(f.count("support_client_tickets"), 0);
  assert.equal(f.count("fixture_bindings"), 0);
  assert.equal(f.count("fixture_outbox"), 0);
  assert.ok(f.row().task_id);
});

test("fresh authorization is required between creation/verification/commit and for historical receipt readback", async t => {
  const f = fixture(t);
  f.state.onCreate = async (_ctx, _args, taskId) => { f.state.allowed = false; return { taskId }; };
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), error => {
    assert.equal(error.status, 403);
    assert.equal(error.intake, undefined);
    assert.equal(error.intakeRecorded, undefined);
    return true;
  });
  assert.ok(f.row().task_id);
  assert.equal(f.state.calls.verify.length, 0);
  assert.equal(f.count("fixture_outbox"), 0);
  f.state.allowed = true;
  f.state.onCreate = null;
  f.state.onValidate = async (_ctx, args) => { if (args.stage === "commit") throw denied(); };
  await assert.rejects(() => f.workflow.execute(CTX, INPUT), { status: 403 });
  assert.equal(f.count("fixture_outbox"), 0);
  f.state.onValidate = null;
  const result = await f.workflow.execute(CTX, INPUT);
  f.state.allowed = false;
  await assert.rejects(() => f.workflow.status(CTX, ID), error => {
    assert.equal(error.status, 403); assert.equal(error.intake, undefined); return true;
  });
  assert.equal(f.row().task_id, result.task.id);
  assert.equal(f.state.calls.create.length, 1);
});

test("a completed own receipt uses the status authorization stage, preserving recovery after project archival", async t => {
  const f = fixture(t);
  const result = await f.workflow.execute(CTX, INPUT);
  f.state.onValidate = async (_ctx, args) => {
    if (args.stage !== "status") throw Object.assign(new Error("Project archived"), { status: 409 });
  };
  assert.deepEqual(await f.workflow.execute(CTX, INPUT), result);
  assert.deepEqual((await f.workflow.status(CTX, ID)).result, result);
  assert.equal(f.state.calls.create.length, 1);
});

test("concurrent same-UUID callers observe pending state while one native creation is in progress", async t => {
  const f = fixture(t);
  const entered = deferred(), response = deferred();
  f.state.onCreate = async (_ctx, _args, taskId) => { entered.resolve(taskId); return response.promise; };
  const initial = f.workflow.execute(CTX, INPUT);
  const taskId = await entered.promise;
  const other = f.make(f.open());
  const competing = await pending(() => other.execute(CTX, INPUT));
  assert.equal(competing.intake.retryable, false);
  assert.equal(competing.intake.taskId, null);
  assert.equal(f.state.calls.create.length, 1);
  response.resolve({ taskId });
  const result = await initial;
  assert.equal(result.task.id, taskId);
  assert.equal(f.count("fixture_outbox"), 1);
});

test("late Task acknowledgement after lease expiry preserves its ID without allowing stale-worker binding", async t => {
  const f = fixture(t);
  const entered = deferred(), response = deferred();
  f.state.onCreate = async (_ctx, _args, taskId) => { entered.resolve(taskId); return response.promise; };
  const initial = f.workflow.execute(CTX, INPUT);
  const taskId = await entered.promise;
  f.state.now += 101;
  const other = f.make(f.open());
  const interrupted = await other.status(CTX, ID);
  assert.equal(interrupted.state, "PENDING_SYNC");
  assert.equal(interrupted.retryable, false);
  response.resolve({ taskId });
  const late = await pending(() => initial);
  assert.equal(late.intake.taskId, taskId);
  assert.equal(late.intake.retryable, true);
  assert.equal(f.state.calls.verify.length, 0);
  assert.equal(f.state.calls.commit.length, 0);
  const recovered = await other.execute(CTX, INPUT);
  assert.equal(recovered.task.id, taskId);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.count("fixture_outbox"), 1);
});

test("restart retains a known Task for verification and never creates a replacement", async t => {
  const f = fixture(t);
  f.state.onVerify = async () => { throw new Error("Native read timeout"); };
  const first = await pending(() => f.workflow.execute(CTX, INPUT));
  const restarted = f.reopen();
  f.state.onVerify = null;
  const result = await restarted.execute(CTX, INPUT);
  assert.equal(result.task.id, first.intake.taskId);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.count("support_client_tickets"), 1);
});

test("interrupted dispatch is uncertain after restart; status does not authorize a replacement UUID", async t => {
  const f = fixture(t);
  f.state.onCreate = async () => { throw new Error("Reply lost"); };
  await pending(() => f.workflow.execute(CTX, INPUT));
  f.db.prepare("UPDATE support_client_intakes SET state='CREATING',lease_token='synthetic-crashed-worker',lease_until=? WHERE erp_site=? AND request_id=?")
    .run(f.state.now + 50, SITE, ID);
  f.state.now += 101;
  const restarted = f.reopen();
  const status = await restarted.status(CTX, ID);
  assert.equal(status.state, "PENDING_SYNC");
  assert.equal(status.retryable, false);
  assert.equal(f.row().state, "UNCERTAIN");
  await pending(() => restarted.execute(CTX, INPUT));
  assert.equal(f.state.calls.create.length, 1);
  await assert.rejects(() => restarted.status(CTX, "11c1f906-e743-4d38-a0c5-7fdf35898299"), error => {
    assert.equal(error.status, 404);
    assert.equal(error.intakeRecorded, undefined);
    return true;
  });
});

test("private attachment hashes are immutable; per-file outcomes are truthful and repeated success never re-uploads", async t => {
  const f = fixture(t);
  const body = { ...INPUT, attachments: [file("good.txt", "first bytes"), file("lost.txt", "second bytes")] };
  f.state.onUpload = async (_ctx, args, proof) => {
    if (args.index === 1) throw new Error("secret-provider-body");
    return proof;
  };
  const first = await f.workflow.execute(CTX, body);
  assert.equal(first.success, true);
  assert.equal(first.attachmentCount, 1);
  assert.equal(first.attachmentErrors.length, 1);
  assert.match(first.attachmentErrors[0], /^lost\.txt:/);
  assert.doesNotMatch(JSON.stringify(first), /secret-provider-body|c2Vjb25kIGJ5dGVz|contentBase64/);
  assert.equal(f.state.calls.create[0].payload.attachments[0].contentBase64, undefined);
  assert.equal(f.state.calls.commit[0].payload.attachments[0].contentBase64, undefined);
  assert.match(f.state.calls.create[0].payload.attachments[0].hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(await f.workflow.execute(CTX, body), first);
  assert.equal(f.state.calls.upload.length, 2);
  await assert.rejects(() => f.workflow.execute(CTX, {
    ...body, attachments: [body.attachments[0], file("lost.txt", "changed bytes")],
  }), { status: 409 });
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.upload.length, 2);
  assert.equal(f.count("fixture_outbox"), 1);
});

test("uncertain attachment recovery requires exact scope/hash proof and does not upload again", async t => {
  const f = fixture(t);
  const body = { ...INPUT, attachments: [file()] };
  f.state.onUpload = async () => { throw new Error("File was uploaded but response was lost"); };
  const first = await f.workflow.execute(CTX, body);
  assert.equal(first.attachmentCount, 0);
  f.fileResolver();
  f.state.onResolveFile = async (_ctx, args) => ({
    verified: true, fileId: "FOREIGN-FILE", taskId: args.taskId, hash: args.hash,
    requestId: args.requestId, index: args.index, creator: "foreign@example.test",
    customer: args.customer, erpSite: args.erpSite,
  });
  assert.equal((await f.workflow.execute(CTX, body)).attachmentCount, 0);
  f.state.onResolveFile = null;
  const recovered = await f.workflow.execute(CTX, body);
  assert.equal(recovered.attachmentCount, 1);
  assert.deepEqual(recovered.attachmentErrors, []);
  assert.equal(recovered.task.id, first.task.id);
  assert.equal(f.state.calls.upload.length, 1);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.commit.length, 1);
  assert.equal(f.count("fixture_outbox"), 1);
});

test("a wrong Task or content digest in upload proof remains an attachment exception, not verified success", async t => {
  const f = fixture(t);
  f.state.onUpload = async (_ctx, _args, proof) => ({ ...proof, hash: "0".repeat(64), taskId: "TASK-UNRELATED" });
  const result = await f.workflow.execute(CTX, { ...INPUT, attachments: [file()] });
  assert.equal(result.success, true);
  assert.equal(result.attachmentCount, 0);
  assert.equal(result.attachmentErrors.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /TASK-UNRELATED/);
  assert.equal(f.db.prepare("SELECT state,file_id FROM support_client_intake_files").get().state, "UNCERTAIN");
  assert.equal(f.db.prepare("SELECT state,file_id FROM support_client_intake_files").get().file_id, null);
});

test("late upload proof refreshes an already-complete partial response without another Task, file or event", async t => {
  const f = fixture(t);
  const body = { ...INPUT, attachments: [file()] };
  const entered = deferred(), response = deferred();
  f.state.onUpload = async (_ctx, _args, proof) => { entered.resolve(proof); return response.promise; };
  const initial = f.workflow.execute(CTX, body);
  const proof = await entered.promise;
  f.state.now += 101;
  const other = f.make(f.open());
  const partial = await other.status(CTX, ID);
  assert.equal(partial.state, "COMPLETE");
  assert.equal(partial.result.attachmentCount, 0);
  assert.equal(partial.result.attachmentErrors.length, 1);
  response.resolve(proof);
  const finished = await initial;
  assert.equal(finished.attachmentCount, 1);
  assert.deepEqual(finished.attachmentErrors, []);
  assert.equal((await other.status(CTX, ID)).result.attachmentCount, 1);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.state.calls.upload.length, 1);
  assert.equal(f.count("fixture_outbox"), 1);
});

test("late conflicting Task identity cannot be overwritten by an in-flight verification or commit", async t => {
  const f = fixture(t);
  const entered = deferred(), response = deferred(), verifyEntered = deferred(), verifyResponse = deferred();
  f.state.onCreate = async (_ctx, _args, taskId) => { entered.resolve(taskId); return response.promise; };
  const initial = f.workflow.execute(CTX, INPUT);
  const originalTaskId = await entered.promise;
  f.state.now += 101;
  f.taskResolver();
  const other = f.make(f.open());
  await other.status(CTX, ID);
  const conflictingTaskId = "TASK-CONFLICTING-NATIVE-CORRELATION";
  f.state.onResolve = async (_ctx, args) => ({
    verified: true, taskId: conflictingTaskId, requestId: ID,
    erpSite: SITE, creator: args.creator, customer: args.customer,
  });
  f.state.onVerify = async (_ctx, args) => { verifyEntered.resolve(); return verifyResponse.promise; };
  const recovering = other.execute(CTX, INPUT);
  await verifyEntered.promise;
  response.resolve({ taskId: originalTaskId });
  const oldWorker = await pending(() => initial);
  assert.equal(oldWorker.intake.taskId, conflictingTaskId);
  assert.equal(f.row().state, "CONFLICT");
  verifyResponse.resolve({
    verified: true, taskId: conflictingTaskId, projectId: INPUT.projectId,
    subject: INPUT.subject, status: "Open", modified: "2026-12-02T08:00:00.000Z",
  });
  const conflict = await pending(() => recovering);
  assert.equal(conflict.intake.retryable, false);
  assert.equal(f.row().state, "CONFLICT");
  assert.equal(f.count("support_client_tickets"), 0);
  assert.equal(f.count("fixture_outbox"), 0);
  assert.equal(f.state.calls.create.length, 1);
});

test("staff exception listing is bounded and excludes payload, private bytes, file names and lease tokens", async t => {
  const f = fixture(t);
  f.state.onVerify = async () => { throw new Error("Pending verification"); };
  await pending(() => f.workflow.execute(CTX, INPUT));
  f.state.onVerify = null;
  f.state.onUpload = async () => { throw new Error("Pending file proof"); };
  await f.workflow.execute(CTX, { ...INPUT, requestId: "11c1f906-e743-4d38-a0c5-7fdf35898202",
    attachments: [file("private-name.txt", "never-return-these-bytes")] });
  const page = f.workflow.listExceptions({ limit: 1, offset: 0 });
  const second = f.workflow.listExceptions({ limit: 1, offset: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.records.length, 1);
  assert.equal(second.records.length, 1);
  assert.notEqual(page.records[0].requestId, second.records[0].requestId);
  assert.equal(page.records[0].creator, CTX.erpUser);
  assert.equal(page.records[0].customer, "Fixture Customer");
  assert.doesNotMatch(JSON.stringify([page, second]), /Private fixture details|private-name|never-return|payload|content_base64|lease_token/);
  for (const options of [{ limit: 0 }, { limit: 101 }, { offset: -1 }, { limit: 1.5 }]) {
    assert.throws(() => f.workflow.listExceptions(options), { status: 422 });
  }
});


test("status GET reconciles UNCERTAIN receipts without dispatching a sibling PENDING upload", async t => {
  const f = fixture(t);
  const body = { ...INPUT, attachments: [file("lost.txt", "lost acknowledgement"), file("pending.txt", "not dispatched")] };
  f.state.onUpload = async (_ctx, args, proof) => {
    if (args.index === 0) throw new Error("Lost native acknowledgement");
    return proof;
  };
  f.state.onValidate = async (_ctx, args) => {
    if (args.stage === "upload" && f.state.calls.upload.length === 1) throw denied();
  };
  await assert.rejects(f.workflow.execute(CTX, body), { status: 403 });
  assert.equal(f.row().state, "ACCEPTED");
  assert.deepEqual(f.db.prepare("SELECT state FROM support_client_intake_files ORDER BY file_index").all().map(row => row.state),
    ["UNCERTAIN", "PENDING"]);
  f.state.onValidate = null;
  f.fileResolver();
  const readback = await f.workflow.status(CTX, ID);
  assert.equal(readback.state, "PENDING_SYNC");
  assert.equal(readback.attachmentRecoveryAvailable, false);
  assert.deepEqual(f.db.prepare("SELECT state FROM support_client_intake_files ORDER BY file_index").all().map(row => row.state),
    ["VERIFIED", "PENDING"]);
  assert.equal(f.state.calls.upload.length, 1, "GET must not invoke the upload provider for PENDING data.");
  assert.equal(f.state.calls.create.length, 1);
  const completed = await f.workflow.execute(CTX, body);
  assert.equal(completed.attachmentCount, 2);
  assert.equal(f.state.calls.upload.length, 2);
  assert.equal(f.count("fixture_outbox"), 1);
});

test("a late upload failure cannot downgrade a receipt verified by a different status recovery lease", async t => {
  const f = fixture(t);
  f.fileResolver();
  const body = { ...INPUT, attachments: [file()] };
  const entered = deferred(), response = deferred();
  f.state.onUpload = async () => { entered.resolve(); return response.promise; };
  const original = f.workflow.execute(CTX, body);
  await entered.promise;
  f.state.now += 101;
  const other = f.make(f.open());
  const recovered = await other.status(CTX, ID);
  assert.equal(recovered.result.attachmentCount, 1);
  assert.equal(recovered.attachmentRecoveryAvailable, false);
  response.reject(new Error("Late synthetic upload response failed"));
  const finished = await original;
  assert.equal(finished.attachmentCount, 1);
  assert.deepEqual(finished.attachmentErrors, []);
  assert.equal(f.db.prepare("SELECT state FROM support_client_intake_files").get().state, "VERIFIED");
  assert.equal(f.state.calls.upload.length, 1);
  assert.equal(f.state.calls.create.length, 1);
  assert.equal(f.count("fixture_outbox"), 1);
});

test("one native File cannot satisfy two separate identical attachment intents", async t => {
  const f = fixture(t);
  const body = { ...INPUT, attachments: [file(), file()] };
  f.state.onUpload = async (_ctx, args, proof) => args.index === 0 ? proof : { ...proof, fileId: "FILE-CLIENT-1" };
  const result = await f.workflow.execute(CTX, body);
  assert.equal(result.attachmentCount, 1);
  assert.equal(result.attachmentErrors.length, 1);
  const rows = f.db.prepare("SELECT state,file_id,error_code FROM support_client_intake_files ORDER BY file_index").all();
  assert.equal(rows[0].state, "VERIFIED");
  assert.equal(rows[0].file_id, "FILE-CLIENT-1");
  assert.equal(rows[1].state, "UNCERTAIN");
  assert.equal(rows[1].file_id, null);
  assert.equal(rows[1].error_code, "FILE_ID_CONFLICT");
  assert.equal(result.intake.attachmentRecoveryAvailable, false);
});

test("a native upload acknowledgement is durable before its content verification returns", async t => {
  const f = fixture(t);
  const body = { ...INPUT, attachments: [file()] };
  f.state.onUpload = async (_ctx, args, proof) => {
    args.recordFileId(proof.fileId);
    const row = f.db.prepare("SELECT state,file_id FROM support_client_intake_files").get();
    assert.equal(row.state, "UPLOADING");
    assert.equal(row.file_id, proof.fileId);
    throw new Error("Readback did not complete");
  };
  assert.equal((await f.workflow.execute(CTX, body)).attachmentCount, 0);
  assert.equal(f.db.prepare("SELECT file_id FROM support_client_intake_files").get().file_id, "FILE-CLIENT-1");
  f.fileResolver();
  const restarted = f.reopen();
  const result = await restarted.status(CTX, ID);
  assert.equal(result.result.attachmentCount, 1);
  assert.equal(f.state.calls.resolveFile.at(-1).fileId, "FILE-CLIENT-1");
  assert.equal(f.state.calls.upload.length, 1);
});


// Execute the exact prior factory in isolated Azure fixtures. Full-history CI
// supplies this pinned source; no old application/server is started.
const legacyIntakePins = Object.freeze({
  "681136059d0ef104e304c849e4cee522fae35132": "f61efbba224ced94095067143565644a622ec8a51459c2c526298b85fced4ffe",
  "5ccb5ece927480a80cb292e9864f605b5bd7554e": "dcee714489a87ede56a8e6adc35009e0f58b5400c82092f35b54a9591a767919",
});
async function legacyIntakeFactory(f, revision = "681136059d0ef104e304c849e4cee522fae35132") {
  assert.ok(Object.hasOwn(legacyIntakePins, revision));
  const source = execFileSync("git", ["show", revision + ":server/support-client-intake.js"],
    { cwd: new URL("..", import.meta.url), encoding: "utf8", maxBuffer: 131072 });
  assert.equal(createHash("sha256").update(source).digest("hex"), legacyIntakePins[revision]);
  const path = join(f.directory, "pinned-schema1-intake-" + revision.slice(0, 8) + ".mjs");
  writeFileSync(path, source.replace('"./support-work-items.js"', JSON.stringify(new URL("../server/support-work-items.js", import.meta.url).href)));
  return (await import(pathToFileURL(path).href)).createClientIntakeWorkflow;
}
async function legacyFixture(t) {
  const f = fixture(t), factory = await legacyIntakeFactory(f);
  for (const table of ["support_client_intake_files", "support_client_intake_audit", "support_client_tickets",
    "support_client_intakes", "support_client_intake_schema"]) f.db.exec("DROP TABLE " + table);
  const make = (site = SITE) => factory({ db: f.db, erpSite: site, providers: f.providers, clock: () => f.state.now, leaseMs: 100 });
  return { f, factory, make, legacy: make() };
}
const intakeFiles = f => f.db.prepare("SELECT * FROM support_client_intake_files ORDER BY erp_site,request_id,file_index").all();
function completeStoreState(db) {
  const schema = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all();
  return { schema, tables: Object.fromEntries(schema.filter(row => row.type === "table").map(row =>
    [row.name, db.prepare('SELECT * FROM "' + row.name.replaceAll('"', '""') + '" ORDER BY rowid').all()])) };
}

test("verified attachment bytes are removed atomically while hash/size/native receipts survive restart and lost success", async t => {
  const f = fixture(t), body = { ...INPUT, attachments: [file()] };
  const first = await f.workflow.execute(CTX, body);
  const row = intakeFiles(f)[0];
  assert.equal(row.state, "VERIFIED"); assert.equal(row.content_base64, "");
  assert.equal(row.byte_size, Buffer.from(body.attachments[0].contentBase64, "base64").length);
  assert.equal(row.content_hash, createHash("sha256").update(Buffer.from(body.attachments[0].contentBase64, "base64")).digest("hex"));
  assert.equal(row.file_id, "FILE-CLIENT-1");
  const restarted = f.reopen();
  assert.equal(restarted.schemaVersion, 2);
  assert.deepEqual((await restarted.status(CTX, ID)).result, first);
  assert.deepEqual(await restarted.execute(CTX, body), first);
  assert.equal(f.state.calls.upload.length, 1); assert.equal(f.state.calls.create.length, 1);
  await assert.rejects(restarted.execute(CTX, { ...body, attachments: [file("fixture.txt", "changed payload")] }), { status: 409 });
  assert.equal(intakeFiles(f)[0].content_base64, "");
});

test("byte removal never affects unresolved uploads and exact GET recovery clears only its newly verified receipt", async t => {
  const f = fixture(t), body = { ...INPUT, attachments: [file("known.txt"), file("uncertain.txt", "retained uncertainty")] };
  f.state.onUpload = async (_ctx, args, proof) => { if (args.index === 1) throw Error("Lost fixture acknowledgement"); return proof; };
  await f.workflow.execute(CTX, body);
  assert.deepEqual(intakeFiles(f).map(row => [row.state, row.content_base64]),
    [["VERIFIED", ""], ["UNCERTAIN", body.attachments[1].contentBase64]]);
  f.fileResolver();
  const restarted = f.reopen();
  assert.equal(intakeFiles(f)[1].content_base64, body.attachments[1].contentBase64);
  assert.equal((await restarted.status(CTX, ID)).result.attachmentCount, 2);
  assert.ok(intakeFiles(f).every(row => row.content_base64 === ""));
  assert.equal(f.state.calls.upload.length, 2); assert.equal(f.state.calls.create.length, 1);
});

test("schema2 guard rejects byte restoration, replacement, unfinished removal and combined identity changes", async t => {
  const f = fixture(t), body = { ...INPUT, attachments: [file("verified.txt"), file("pending.txt", "retained")] };
  f.state.onUpload = async (_ctx, args, proof) => { if (args.index === 1) throw Error("Uncertain"); return proof; };
  await f.workflow.execute(CTX, body);
  const before = intakeFiles(f);
  for (const patch of ["content_base64='c3RvbGVu'", "content_hash='changed'", "file_id='OTHER-FILE'",
    "file_name='changed.txt'", "content_type='text/html'", "byte_size=1", "request_id='other'"]) {
    assert.throws(() => f.db.exec("UPDATE support_client_intake_files SET " + patch + " WHERE file_index=0"), /immutable/);
  }
  for (const patch of ["content_base64=''", "content_base64='',state='VERIFIED',file_id='FORGED'",
    "content_base64='YQ=='"]) {
    assert.throws(() => f.db.exec("UPDATE support_client_intake_files SET " + patch + " WHERE file_index=1"), /immutable/);
  }
  assert.deepEqual(intakeFiles(f), before);
});

test("the pinned schema1 source migrates all proven legacy bytes and safely refuses reopening schema2 without changing any state", async t => {
  const { f, legacy, factory } = await legacyFixture(t);
  const body = { ...INPUT, attachments: [file("one.txt"), file("two.txt", "second verified file")] };
  const first = await legacy.execute(CTX, body);
  const beforeFiles = intakeFiles(f), beforeAudit = f.db.prepare("SELECT * FROM support_client_intake_audit ORDER BY id").all();
  assert.ok(beforeFiles.every(row => row.content_base64.length > 0));
  const upgraded = f.reopen();
  assert.equal(upgraded.schemaVersion, 2);
  assert.deepEqual(intakeFiles(f), beforeFiles.map(row =>
    Object.assign(Object.create(Object.getPrototypeOf(row)), row, { content_base64: "" })));
  assert.deepEqual(f.db.prepare("SELECT * FROM support_client_intake_audit ORDER BY id").all(), beforeAudit);
  const migrated = completeStoreState(f.db);
  assert.throws(() => factory({ db: f.db, erpSite: SITE, providers: f.providers, clock: () => f.state.now }), { status: 503 });
  assert.deepEqual(completeStoreState(f.db), migrated, "The exact prior initializer must roll back its refused open.");
  f.make(f.db);
  assert.deepEqual(completeStoreState(f.db), migrated, "A repeated schema2 initializer must be idempotent.");
  assert.deepEqual((await upgraded.status(CTX, ID)).result, first);
  assert.deepEqual(await upgraded.execute(CTX, body), first);
  assert.equal(f.state.calls.upload.length, 2); assert.equal(f.state.calls.create.length, 1);
});

test("legacy retention refuses incomplete states or unbound/corrupt verification evidence", async t => {
  for (const mode of ["PENDING", "UPLOADING", "UNCERTAIN", "FAILED", "bad-bytes", "bad-size", "missing-audit", "wrong-ticket", "duplicate-file"]) {
    const { f, legacy } = await legacyFixture(t);
    const body = { ...INPUT, attachments: [file()] };
    await legacy.execute(CTX, body);
    if (["PENDING", "UPLOADING", "UNCERTAIN", "FAILED"].includes(mode)) {
      f.db.prepare("UPDATE support_client_intake_files SET state=?").run(mode);
    } else if (mode === "missing-audit") {
      f.db.exec("DELETE FROM support_client_intake_audit WHERE event='ATTACHMENT_VERIFIED'");
    } else if (mode === "wrong-ticket") {
      f.db.exec("DROP TRIGGER support_client_ticket_identity_immutable; UPDATE support_client_tickets SET customer='Other Customer'");
    } else if (mode === "duplicate-file") {
      f.db.prepare("INSERT INTO support_client_intake_files SELECT erp_site,?,file_index,file_name,content_type,byte_size," +
        "content_hash,content_base64,state,file_id,error_code,attempts,updated_ms FROM support_client_intake_files").run("11c1f906-e743-4d38-a0c5-7fdf35898299");
    } else {
      f.db.exec("DROP TRIGGER support_client_file_identity_immutable");
      if (mode === "bad-bytes") f.db.exec("UPDATE support_client_intake_files SET content_base64='YWJj'");
      else f.db.exec("UPDATE support_client_intake_files SET byte_size=1");
      f.db.exec(CLIENT_INTAKE_FILE_GUARDS[1]);
    }
    const before = intakeFiles(f);
    f.reopen();
    assert.deepEqual(intakeFiles(f), before, "Retain bytes when proof is unavailable: " + mode);
  }
});

test("legacy byte cleanup is site-scoped even though the schema version is shared", async t => {
  const { f, legacy, make } = await legacyFixture(t), otherSite = "https://other-retention.fixture.test";
  const body = { ...INPUT, attachments: [file()] };
  await legacy.execute(CTX, body);
  await make(otherSite).execute({ ...CTX, erpSite: otherSite }, body);
  f.make(f.db);
  let rows = intakeFiles(f);
  assert.equal(rows.find(row => row.erp_site === SITE).content_base64, "");
  assert.equal(rows.find(row => row.erp_site === otherSite).content_base64, body.attachments[0].contentBase64);
  f.make(f.db, otherSite);
  rows = intakeFiles(f);
  assert.ok(rows.every(row => row.content_base64 === ""));
});

test("failed migration rolls back the version, all byte changes and trigger replacement together", async t => {
  const { f, legacy } = await legacyFixture(t);
  await legacy.execute(CTX, { ...INPUT, attachments: [file("first.txt"), file("second.txt")] });
  f.db.exec("CREATE TRIGGER fixture_purge_failure BEFORE UPDATE OF content_base64 ON support_client_intake_files " +
    "WHEN NEW.content_base64='' AND OLD.file_index=1 BEGIN SELECT RAISE(ABORT,'Synthetic migration interruption'); END");
  const before = completeStoreState(f.db);
  assert.throws(() => f.make(f.db), /Synthetic migration interruption/);
  assert.deepEqual(completeStoreState(f.db), before);
  f.db.exec("DROP TRIGGER fixture_purge_failure");
  assert.equal(f.make(f.db).schemaVersion, 2);
  assert.ok(intakeFiles(f).every(row => row.content_base64 === ""));
});

test("unknown schema versions and altered immutable guards are rejected without repair or partial migration", async t => {
  for (const mode of ["version", "missing", "altered"]) {
    const { f, legacy } = await legacyFixture(t);
    await legacy.execute(CTX, { ...INPUT, attachments: [file()] });
    if (mode === "version") f.db.exec("UPDATE support_client_intake_schema SET version=99");
    else {
      f.db.exec("DROP TRIGGER support_client_file_identity_immutable");
      if (mode === "altered") f.db.exec("CREATE TRIGGER support_client_file_identity_immutable BEFORE UPDATE ON support_client_intake_files " +
        "WHEN 0 BEGIN SELECT RAISE(ABORT,'Client attachment identity is immutable'); END");
    }
    const before = completeStoreState(f.db);
    assert.throws(() => f.make(f.db), { status: 503 });
    assert.deepEqual(completeStoreState(f.db), before);
  }
});


for (const revision of Object.keys(legacyIntakePins)) {
  test("pinned prior intake " + revision.slice(0, 8) + " refuses schema2 without any state change or provider dispatch", async t => {
    const f = fixture(t), priorFactory = await legacyIntakeFactory(f, revision);
    await f.workflow.execute(CTX, { ...INPUT, attachments: [file()] });
    const before = completeStoreState(f.db), calls = JSON.stringify(f.state.calls);
    assert.throws(() => priorFactory({ db: f.db, erpSite: SITE, providers: f.providers, clock: () => f.state.now }), { status: 503 });
    assert.deepEqual(completeStoreState(f.db), before);
    assert.equal(JSON.stringify(f.state.calls), calls);
    assert.equal(f.make(f.db).schemaVersion, 2);
    assert.deepEqual(completeStoreState(f.db), before);
  });
}

test("keyset migration clears every eligible request while preserving a pending payload between them", async t => {
  const { f, legacy } = await legacyFixture(t);
  for (let index = 1; index <= 12; index++) {
    const requestId = "11c1f906-e743-4d38-a0c5-" + String(index).padStart(12, "0");
    await legacy.execute(CTX, { ...INPUT, requestId, attachments: [file()] });
    if (index === 6) f.db.prepare("UPDATE support_client_intake_files SET state='PENDING' WHERE request_id=?").run(requestId);
  }
  const before = intakeFiles(f);
  f.reopen();
  assert.deepEqual(intakeFiles(f), before.map(row => row.state === "VERIFIED"
    ? Object.assign(Object.create(Object.getPrototypeOf(row)), row, { content_base64: "" }) : row));
  assert.equal(intakeFiles(f).filter(row => row.content_base64 !== "").length, 1);
});
