import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSupportMessageCommands, createSupportReplyToken, parseSupportAssignmentCommand } from "../server/support-message-commands.js";

const SITE = "https://message-erp.test", ADMIN = "admin@message.test", ASSIGNEE = "kamran@message.test";
const ACCOUNT = "support-meta-account", SENDER = "971500000001", TASK = "TASK-MSG-1";
const defer = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function fixture(t, options = {}) {
  const dir = options.persistent ? mkdtempSync(join(tmpdir(), "support-message-test-")) : null;
  let db = new DatabaseSync(dir ? join(dir, "messages.sqlite") : ":memory:"), commands;
  const state = { now: 100000, admin: true, active: true, candidates: [{ erpUser: ASSIGNEE, label: "Kamran", enabled: true, enrolled: true }],
    complete: true, calls: [], statusReads: [], sends: [], reconciles: [], verified: new Map(), prepareHook: null,
    resolveHook: null, executeHook: null, statusHook: null, sendHook: null, recipient: true, reconciler: null };
  const providers = {
    dispatchEnabled: options.dispatchEnabled !== false,
    verifyAdmin: async scope => ({ verified: true, erpSite: SITE, erpUser: scope.erpUser, active: state.active, isAdmin: state.admin }),
    resolveAssignee: async (ctx, scope) => state.resolveHook ? state.resolveHook(ctx, scope) : ({ complete: state.complete, candidates: state.candidates }),
    executeAssignment: async (ctx, input) => {
      state.calls.push({ ctx, input });
      if (state.executeHook) return state.executeHook(ctx, input);
      const proof = { verified: true, state: "VERIFIED", requestId: input.requestId, taskId: input.taskId,
        assignee: input.assignee, nativeToDoId: "TODO-MSG-1", version: "version:2", eventId: "assignment-event-1" };
      state.verified.set(input.requestId, proof); return proof;
    },
    commandStatus: async (ctx, id) => {
      state.statusReads.push(id); return state.statusHook ? state.statusHook(ctx, id) : state.verified.get(id);
    },
    verifyRecipient: async scope => ({ verified: true, erpSite: SITE, erpUser: scope.erpUser,
      active: state.recipient, isAdmin: state.admin, isAssignee: true }),
    prepareDelivery: async scope => {
      if (state.prepareHook) return state.prepareHook(scope);
      return { verified: true, erpSite: SITE, erpUser: scope.erpUser, channel: scope.channel, ready: true, routingProof: "transient" };
    },
    sendDelivery: async scope => {
      state.sends.push(scope);
      if (state.sendHook) return state.sendHook(scope);
      return receipt(scope);
    },
    reconcileDelivery: async scope => { state.reconciles.push(scope); return state.reconciler ? state.reconciler(scope) : undefined; },
    ...options.providers,
  };
  const make = () => createSupportMessageCommands({ db, erpSite: SITE, providers, clock: () => state.now, leaseMs: 1000, clarificationMs: 3000 });
  commands = make();
  t.after(() => { db.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });
  const token = createSupportReplyToken();
  const alertInput = extra => ({ verified: true, erpSite: SITE, application: "support", channel: "whatsapp",
    accountId: ACCOUNT, senderId: SENDER, erpUser: ADMIN, providerMessageId: "sent-alert-1",
    ticketId: "TICKET-MSG-1", taskId: TASK, expectedVersion: "version:1", expiresMs: state.now + 10000, ...extra });
  const input = extra => ({ authenticated: true, erpSite: SITE, application: "support", channel: "whatsapp",
    accountId: ACCOUNT, senderId: SENDER, erpUser: ADMIN, messageId: "inbound-1", quotedMessageId: "sent-alert-1",
    text: "assign to Kamran", ...extra });
  return { state, providers, token, get db() { return db; }, get commands() { return commands; },
    alertInput, input, alert: extra => commands.registerAlert(alertInput(extra)),
    receive: extra => commands.receive(input(extra)),
    restart: () => { assert.ok(dir); db.close(); db = new DatabaseSync(join(dir, "messages.sqlite")); commands = make(); },
  };
}
function receipt(scope, extra = {}) {
  return { verified: true, erpSite: SITE, deliveryId: scope.deliveryId, erpUser: scope.erpUser,
    channel: scope.channel, idempotencyKey: scope.idempotencyKey,
    providerId: "provider-" + scope.deliveryId, status: "ACCEPTED", ...extra };
}

test("strict grammar supports assign, explicit versioned reassign and sender-bound selection only", () => {
  assert.deepEqual(parseSupportAssignmentCommand("assign to Kamran"), { action: "ASSIGN", query: "Kamran", reason: null, version: null });
  assert.equal(parseSupportAssignmentCommand("reassign to Kamran; reason: On leave; version: version:2").action, "REASSIGN");
  for (const text of ["assign Kamran", "> assign to Kamran", "please assign to Kamran", "assign to Kamran\nassign to Admin",
    "reassign to Kamran", "reassign to Kamran; reason: away", "<p>assign to Kamran</p>", "approve", ""]) {
    assert.equal(parseSupportAssignmentCommand(text), null, text);
  }
});

test("only verified Support sent receipts can bind immutable exact alert identity and email token hashes", t => {
  const f = fixture(t), one = f.alert();
  assert.equal(f.alert().created, false);
  assert.throws(() => f.alert({ taskId: "OTHER" }), error => error.status === 409);
  for (const extra of [{ verified: false }, { application: "hafilat" }, { erpSite: "https://other.test" }])
    assert.throws(() => f.alert(extra), error => error.status === 403);
  assert.throws(() => f.alert({ channel: "email" }), error => error.status === 422);
  assert.throws(() => f.alert({ expiresMs: f.state.now }), error => error.status === 422);
  f.alert({ channel: "email", providerMessageId: "<sent@email.test>", senderId: ADMIN, replyToken: f.token });
  const rows = f.db.prepare("SELECT * FROM support_message_alerts").all();
  assert.equal(rows.length, 2);
  assert.equal(JSON.stringify(rows).includes(f.token), false);
  assert.ok(one.alertId);
});

test("verified native assignment queues one exact same-channel ACK and both assignee channels", async t => {
  const f = fixture(t); f.alert();
  const result = await f.receive();
  assert.equal(result.state, "VERIFIED");
  assert.equal(f.state.calls.length, 1);
  assert.deepEqual(f.state.calls[0].input, {
    requestId: result.commandId, taskId: TASK, assignee: ASSIGNEE, action: "ASSIGN",
    expectedVersion: "version:1", channel: "WHATSAPP",
  });
  assert.equal(result.result.nativeToDoId, "TODO-MSG-1");
  assert.equal(result.deliveries.length, 3);
  assert.deepEqual(result.deliveries.filter(d => d.kind === "ASSIGNEE").map(d => d.channel).sort(), ["email", "whatsapp"]);
  const dispatched = await f.commands.processDeliveries();
  assert.equal(dispatched.results.every(r => r.status === "ACCEPTED"), true);
  assert.equal(f.state.sends.length, 3);
  assert.equal(f.state.sends.find(s => s.kind === "ACK").payload.inReplyTo, "inbound-1");
  assert.equal(f.state.sends.every(s => s.payload.application === "support"), true);
  assert.equal(f.db.prepare("SELECT attempts FROM support_message_deliveries").all().every(r => r.attempts === 1), true);
});

test("missing, foreign or expired exact quote never runs assignment or leaks the intended Task", async t => {
  const f = fixture(t); f.alert();
  for (const [index, quotedMessageId] of [null, "hafilat-alert", "some-latest-alert"].entries()) {
    const result = await f.receive({ messageId: "missing-" + index, quotedMessageId });
    assert.equal(result.state, "REJECTED"); assert.equal(result.commandId, null); assert.equal(result.result, undefined);
  }
  f.state.now += 10001;
  assert.equal((await f.receive({ messageId: "expired" })).reason, "ALERT_EXPIRED");
  assert.equal(f.state.calls.length, 0);
});

test("unknown, disabled and non-Admin identities fail before intent and channel scope is mandatory", async t => {
  const f = fixture(t); f.alert();
  f.state.admin = false;
  await assert.rejects(f.receive(), error => error.status === 403);
  f.state.admin = true; f.state.active = false;
  await assert.rejects(f.receive(), error => error.status === 403);
  f.state.active = true;
  for (const extra of [{ authenticated: false }, { application: "hafilat" }, { erpSite: "https://other.test" }])
    await assert.rejects(f.receive(extra), error => error.status === 403);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_message_replies").get().n, 0);
});

test("provider replay is idempotent and changed sender/body under one ID is rejected", async t => {
  const f = fixture(t); f.alert();
  const first = await f.receive(), second = await f.receive();
  assert.equal(first.replyId, second.replyId); assert.equal(f.state.calls.length, 1);
  await assert.rejects(f.receive({ text: "assign to Different" }), error => error.status === 409);
  await assert.rejects(f.receive({ senderId: "971500000002" }), error => error.status === 409);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_message_deliveries").get().n, 3);
});

test("ambiguous eligible users need a bound expiring selection and fresh exact eligibility", async t => {
  const f = fixture(t); f.alert();
  f.state.candidates.push({ erpUser: "other@message.test", label: "Kamran Other", enabled: true, enrolled: true });
  const ambiguous = await f.receive();
  assert.equal(ambiguous.state, "CLARIFICATION"); assert.equal(f.state.calls.length, 0);
  const id = ambiguous.result.clarificationId;
  f.state.resolveHook = async (_ctx, scope) => ({ complete: true,
    candidates: f.state.candidates.filter(c => !scope.exact || c.erpUser === scope.query) });
  const selected = await f.receive({ messageId: "choice-1", text: "select " + id + " 2" });
  assert.equal(selected.state, "VERIFIED");
  assert.equal(selected.result.assignee, "other@message.test");
  const reused = await f.receive({ messageId: "choice-2", text: "select " + id + " 1" });
  assert.equal(reused.state, "REJECTED"); assert.equal(f.state.calls.length, 1);
});

test("expired clarification and different sender/alert selection cannot assign", async t => {
  const f = fixture(t); f.alert();
  f.state.candidates.push({ erpUser: "other@message.test", label: "Other", enabled: true, enrolled: true });
  const ambiguous = await f.receive();
  f.state.now += 3001;
  const expired = await f.receive({ messageId: "choice-expired", text: "select " + ambiguous.result.clarificationId + " 1" });
  assert.equal(expired.state, "REJECTED");
  f.alert({ senderId: "971500000002", providerMessageId: "sent-alert-2" });
  const different = await f.receive({ senderId: "971500000002", quotedMessageId: "sent-alert-2", messageId: "choice-foreign",
    text: "select " + ambiguous.result.clarificationId + " 1" });
  assert.equal(different.state, "REJECTED"); assert.equal(f.state.calls.length, 0);
});

test("disabled or unenrolled target and incomplete resolver never create an assignment", async t => {
  const f = fixture(t); f.alert();
  f.state.candidates[0].enabled = false;
  assert.equal((await f.receive()).state, "REJECTED");
  f.state.complete = false;
  assert.equal((await f.receive({ messageId: "incomplete" })).state, "RECEIVED");
  assert.equal(f.state.calls.length, 0);
});

test("authorization is checked again after asynchronous assignee resolution", async t => {
  const f = fixture(t); f.alert();
  f.state.resolveHook = async () => { f.state.admin = false; return { complete: true, candidates: f.state.candidates }; };
  assert.equal((await f.receive()).state, "REJECTED");
  assert.equal(f.state.calls.length, 0);
});

test("uncertain assignment remains Pending and read-only reconciliation never repeats command", async t => {
  const f = fixture(t); f.alert();
  f.state.executeHook = async (_ctx, input) => {
    f.state.verified.set(input.requestId, { state: "VERIFIED", verified: true, requestId: input.requestId, taskId: TASK,
      assignee: ASSIGNEE, nativeToDoId: "TODO-LATE", eventId: "event-late", version: "version:2" });
    throw new Error("response lost");
  };
  const first = await f.receive();
  assert.equal(first.state, "PENDING");
  assert.equal(first.deliveries.some(d => d.kind === "ASSIGNEE"), false);
  assert.equal(JSON.parse(f.db.prepare("SELECT payload_json FROM support_message_deliveries").get().payload_json).state, "PENDING");
  const reconciled = await f.commands.process(first.replyId);
  assert.equal(reconciled.state, "VERIFIED");
  assert.equal(f.state.calls.length, 1); assert.equal(f.state.statusReads.length, 1);
});

test("wrong native proof fields never emit successful ACK or assignee notification", async t => {
  const f = fixture(t); f.alert();
  for (const [index, wrong] of [
    { taskId: "OTHER" }, { assignee: "other@message.test" }, { requestId: "wrong" },
    { nativeToDoId: "" }, { eventId: "" }, { verified: false }, { state: "PENDING" },
  ].entries()) {
    f.state.executeHook = async (_ctx, input) => ({ state: "VERIFIED", verified: true, requestId: input.requestId, taskId: TASK,
      assignee: ASSIGNEE, nativeToDoId: "TODO", eventId: "event", version: "version:2", ...wrong });
    const result = await f.receive({ messageId: "wrong-" + index });
    assert.equal(result.state, "PENDING");
    assert.equal(result.deliveries.some(d => d.kind === "ASSIGNEE"), false);
  }
});

test("cross-channel same verified assignment event deduplicates assignee notices while ACKs stay per reply", async t => {
  const f = fixture(t); f.alert();
  f.alert({ channel: "email", senderId: ADMIN, providerMessageId: "<alert@message.test>", replyToken: f.token });
  await f.receive();
  const email = await f.receive({ channel: "email", senderId: ADMIN, messageId: "<incoming@message.test>",
    quotedMessageId: "<alert@message.test>", replyToken: f.token });
  assert.equal(email.state, "VERIFIED");
  const deliveries = f.db.prepare("SELECT kind FROM support_message_deliveries").all();
  assert.equal(deliveries.filter(d => d.kind === "ASSIGNEE").length, 2);
  assert.equal(deliveries.filter(d => d.kind === "ACK").length, 2);
  // Native Task/ToDo dedupe is the W07 provider's responsibility; this fixture validates event fanout.
});

test("email opaque token is sender/thread-bound and not retained in reply metadata", async t => {
  const f = fixture(t);
  f.alert({ channel: "email", senderId: ADMIN, providerMessageId: "<alert@message.test>", replyToken: f.token });
  const result = await f.receive({ channel: "email", senderId: ADMIN, messageId: "<incoming@message.test>",
    quotedMessageId: "<alert@message.test>", replyToken: createSupportReplyToken() });
  assert.equal(result.state, "REJECTED");
  assert.equal(result.reason, "INVALID_REPLY_TOKEN"); assert.equal(f.state.calls.length, 0);
  assert.equal(JSON.stringify(f.db.prepare("SELECT * FROM support_message_replies").all()).includes(f.token), false);
});

test("explicit reassign requires reason and the quoted version, then invokes the shared command", async t => {
  const f = fixture(t); f.alert();
  assert.equal((await f.receive({ text: "reassign to Kamran" })).state, "REJECTED");
  assert.equal((await f.receive({ messageId: "wrong-version",
    text: "reassign to Kamran; reason: coverage; version: version:0" })).state, "REJECTED");
  const result = await f.receive({ messageId: "reassign-valid",
    text: "reassign to Kamran; reason: coverage; version: version:1" });
  assert.equal(result.state, "VERIFIED");
  assert.equal(f.state.calls.length, 1); assert.equal(f.state.calls[0].input.action, "REASSIGN");
  assert.equal(f.state.calls[0].input.reason, "coverage");
});

test("concurrent same-message handling uses one command lease", async t => {
  const f = fixture(t); f.alert(); const started = defer(), release = defer();
  f.state.executeHook = async (_ctx, input) => {
    started.resolve(); await release.promise;
    return { state: "VERIFIED", verified: true, requestId: input.requestId, taskId: TASK, assignee: ASSIGNEE,
      nativeToDoId: "TODO", version: "version:2", eventId: "event" };
  };
  const first = f.receive(); await started.promise;
  const second = await f.receive();
  assert.equal(second.state, "EXECUTING"); assert.equal(f.state.calls.length, 1);
  release.resolve(); assert.equal((await first).state, "VERIFIED");
});

test("expired command lease and late response require exact reconciliation without another execute", async t => {
  const f = fixture(t); f.alert(); const started = defer(), release = defer();
  f.state.executeHook = async (_ctx, input) => {
    started.resolve(); await release.promise;
    const proof = { state: "VERIFIED", verified: true, requestId: input.requestId, taskId: TASK, assignee: ASSIGNEE,
      nativeToDoId: "TODO-LATE", version: "version:2", eventId: "event-late" };
    f.state.verified.set(input.requestId, proof); return proof;
  };
  const first = f.receive(); await started.promise; f.state.now += 1001; release.resolve();
  const late = await first;
  assert.equal(late.state, "EXECUTING");
  const reconciled = await f.commands.process(late.replyId);
  assert.equal(reconciled.state, "VERIFIED"); assert.equal(f.state.calls.length, 1);
});

test("ACK transport retries never re-execute business command and never resend an uncertain provider attempt", async t => {
  const f = fixture(t); f.alert(); const result = await f.receive();
  const ack = result.deliveries.find(d => d.kind === "ACK");
  f.state.sendHook = async () => { throw new Error("transport response lost"); };
  assert.equal((await f.commands.dispatch(ack.deliveryId)).status, "UNCERTAIN");
  assert.equal((await f.commands.dispatch(ack.deliveryId)).status, "UNCERTAIN");
  assert.equal(f.state.sends.length, 1); assert.equal(f.state.calls.length, 1);
  f.state.reconciler = scope => receipt(scope, { status: "DELIVERED" });
  assert.equal((await f.commands.dispatch(ack.deliveryId)).status, "DELIVERED");
  assert.equal(f.state.sends.length, 1); assert.equal(f.state.calls.length, 1);
});

test("recipient is revalidated after transport preparation, before any send", async t => {
  const f = fixture(t); f.alert(); const result = await f.receive();
  f.state.prepareHook = async scope => {
    f.state.recipient = false;
    return { verified: true, erpSite: SITE, erpUser: scope.erpUser, channel: scope.channel, ready: true };
  };
  assert.equal((await f.commands.dispatch(result.deliveries[0].deliveryId)).status, "REVOKED");
  assert.equal(f.state.sends.length, 0);
});

test("wrong delivery receipt cannot be presented as accepted", async t => {
  const f = fixture(t); f.alert(); const result = await f.receive();
  f.state.sendHook = async scope => receipt(scope, { erpUser: "other@message.test" });
  assert.equal((await f.commands.dispatch(result.deliveries[0].deliveryId)).status, "UNCERTAIN");
});

test("dispatch is disabled without explicit reviewed provider activation", async t => {
  const f = fixture(t, { dispatchEnabled: false }); f.alert(); const result = await f.receive();
  assert.equal((await f.commands.dispatch(result.deliveries[0].deliveryId)).reason, "DISPATCH_DISABLED");
  assert.equal(f.state.sends.length, 0);
});

test("restart preserves provider/global command dedupe and queued confirmations", async t => {
  const f = fixture(t, { persistent: true }); f.alert(); const first = await f.receive(); f.restart();
  const replay = await f.receive();
  assert.equal(replay.replyId, first.replyId); assert.equal(replay.state, "VERIFIED");
  assert.equal(f.state.calls.length, 1); assert.equal(replay.deliveries.length, 3);
});

test("stale Admin loses permission to replay or dispatch an old valid assignment message", async t => {
  const f = fixture(t); f.alert(); const first = await f.receive(); f.state.admin = false;
  await assert.rejects(f.receive(), error => error.status === 403);
  const ack = first.deliveries.find(d => d.kind === "ACK");
  assert.equal((await f.commands.dispatch(ack.deliveryId)).status, "REVOKED");
  assert.equal(f.state.calls.length, 1);
});

test("delayed success ACK and assignee notice require current native assignment proof before send", async t => {
  const f = fixture(t); f.alert(); const first = await f.receive();
  f.state.statusHook = async (_ctx, id) => ({ ...f.state.verified.get(id), assignee: "someone-else@message.test" });
  for (const delivery of first.deliveries) assert.equal((await f.commands.dispatch(delivery.deliveryId)).status, "BLOCKED");
  assert.equal(f.state.sends.length, 0); assert.equal(f.state.calls.length, 1);
});

test("native reassignment during awaited preparation prevents stale success dispatch", async t => {
  const f = fixture(t); f.alert(); const first = await f.receive();
  f.state.prepareHook = async scope => {
    f.state.statusHook = async (_ctx, id) => ({ ...f.state.verified.get(id), eventId: "different-event" });
    return { verified: true, erpSite: SITE, erpUser: scope.erpUser, channel: scope.channel, ready: true };
  };
  assert.equal((await f.commands.dispatch(first.deliveries[0].deliveryId)).status, "BLOCKED");
  assert.equal(f.state.sends.length, 0);
});

test("pending ACK becomes superseded after exact native reconciliation", async t => {
  const f = fixture(t); f.alert();
  f.state.executeHook = async (_ctx, input) => {
    f.state.verified.set(input.requestId, { state: "VERIFIED", verified: true, requestId: input.requestId, taskId: TASK,
      assignee: ASSIGNEE, nativeToDoId: "TODO", version: "version:2", eventId: "event" });
    throw new Error("lost response");
  };
  const pending = await f.receive(), ack = pending.deliveries.find(d => d.kind === "ACK");
  await f.commands.processReplies();
  assert.equal((await f.commands.dispatch(ack.deliveryId)).status, "SUPERSEDED");
  assert.equal(f.state.sends.length, 0);
});

test("authorization loss after dispatched assignment retains Pending evidence for reconciliation", async t => {
  const f = fixture(t); f.alert();
  f.state.executeHook = async () => { throw Object.assign(new Error("role revoked during native readback"), { status: 403 }); };
  const result = await f.receive();
  assert.equal(result.state, "PENDING");
  assert.equal(result.reason, "NATIVE_ASSIGNMENT_REQUIRES_CURRENT_ADMIN_RECONCILIATION");
  assert.equal(result.deliveries.some(d => d.kind === "ASSIGNEE"), false);
});

test("disabling then re-enabling dispatch preserves uncertain send and never converts it into a new send", async t => {
  const f = fixture(t); f.alert(); const first = await f.receive();
  const ack = first.deliveries.find(d => d.kind === "ACK");
  f.state.sendHook = async () => { throw new Error("receipt lost"); };
  assert.equal((await f.commands.dispatch(ack.deliveryId)).status, "UNCERTAIN");
  f.providers.dispatchEnabled = false;
  assert.equal((await f.commands.dispatch(ack.deliveryId)).status, "UNCERTAIN");
  f.providers.dispatchEnabled = true;
  assert.equal((await f.commands.dispatch(ack.deliveryId)).status, "UNCERTAIN");
  assert.equal(f.state.sends.length, 1); assert.equal(f.state.reconciles.length, 1);
});
