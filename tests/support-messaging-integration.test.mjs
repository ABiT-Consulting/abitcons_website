import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash, createHmac } from "node:crypto";
import { createClientIntakeWorkflow } from "../server/support-client-intake.js";
import { createTicketNotificationOutbox } from "../server/support-ticket-outbox.js";
import { createAssignmentWorkflow } from "../server/support-assignment-workflow.js";
import { createSupportMessagingService } from "../server/support-messaging-service.js";

const SITE = "https://messaging-integration.test", ADMIN = "admin@integration.test", TARGET = "kamran@integration.test";
const TASK = "TASK-MESSAGE-INTEGRATION", TICKET = "TICKET-INTEGRATION", SENDER = "971500000001";
const SECRET = "synthetic-integration-webhook-secret", TOKEN = "OpaqueCasePreservedToken".repeat(3);
const wa = { reviewed: true, application: "support", accountId: "support-meta", wabaId: "support-waba",
  phoneNumberId: "support-phone", webhookSecretRef: "synthetic/support/hmac" };
const mail = { reviewed: true, application: "support", accountId: "support-email", inboxId: "support-replies",
  folder: "Support Replies", consumerId: "support-v2", ingressRef: "synthetic/support/trusted-ingress",
  replyDomain: "replies.integration.test", replyLocalPart: "support-reply" };
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const denial = () => Object.assign(new Error("Fresh authorized context is required."), { status: 403 });
const nativeRow = (name = "TODO-INTEGRATION", user = TARGET) =>
  ({ name, allocated_to: user, reference_type: "Task", reference_name: TASK, status: "Open" });
async function fixture(t, options = {}) {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  createClientIntakeWorkflow({ db, erpSite: SITE, providers: { validate() {}, createTask() {}, verifyTask() {}, commitTicket() {} } });
  db.prepare("INSERT INTO support_client_tickets(erp_site,ticket_id,request_id,erp_task_id,creator,customer,company,project_id,created_ms) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(SITE, TICKET, "client-original-request", TASK, "client@integration.test", "Client Customer", "ERP Company", "PROJECT-1", 1000);
  const contexts = new WeakSet();
  const state = { now: 1000, admin: true, targetActive: true, rows: [], adds: 0, removes: 0, reads: 0,
    sends: [], verifiedCallbacks: 0, lostAddResponse: false, omitNativeRow: false, onPrepare: null,
    identities: [], contexts: [], contextHook: null, currentVersion: null, inboxRows: [], uidValidity: 20 };
  const identity = {
    verifyAdmin: async scope => ({ verified: true, erpSite: SITE, erpUser: scope.erpUser,
      active: true, isAdmin: state.admin && scope.erpUser === ADMIN }),
    resolveSender: async scope => {
      state.identities.push(scope);
      const match = scope.channel === "whatsapp" ? scope.accountId === wa.accountId && scope.senderId === SENDER :
        scope.accountId === mail.accountId && scope.senderId === ADMIN;
      return { verified: match, ...scope, erpUser: match ? ADMIN : "unknown@integration.test" };
    },
    createContext: async scope => {
      if (scope.erpSite !== SITE || scope.erpUser !== ADMIN || scope.source !== "SUPPORT_MESSAGE") throw denial();
      const ctx = state.contextHook ? state.contextHook(scope) : { erpSite: SITE, erpUser: ADMIN, source: scope.source };
      contexts.add(ctx); state.contexts.push(scope); return ctx;
    },
    resolveAssignee: async (ctx, query) => {
      if (!contexts.has(ctx)) throw denial();
      return { complete: true, candidates: query.query === "Kamran" || query.query === TARGET ?
        [{ erpUser: TARGET, label: "Kamran", enabled: state.targetActive, enrolled: true }] : [] };
    },
    verifyRecipient: async scope => ({ verified: true, erpSite: SITE, erpUser: scope.erpUser,
      active: scope.erpUser === ADMIN || state.targetActive, isAdmin: state.admin && scope.erpUser === ADMIN,
      isAssignee: scope.erpUser === TARGET && state.targetActive }),
  };
  const assignment = createAssignmentWorkflow({ db, erpSite: SITE, clock: () => state.now, leaseMs: 1000, providers: {
    authorize: async (ctx, scope) => {
      if (!contexts.has(ctx) || !state.admin || ctx.erpUser !== ADMIN) throw denial();
      return { verified: true, erpUser: ADMIN, isAdmin: true,
        ...(scope.assignee ? { assignee: scope.assignee, eligible: state.targetActive } : {}) };
    },
    readAssignments: async (ctx, scope) => {
      if (!contexts.has(ctx)) throw denial(); state.reads++;
      return { verified: true, complete: true, erpSite: SITE, taskId: scope.taskId, assignments: structuredClone(state.rows) };
    },
    addAssignment: async (ctx, scope) => {
      if (!contexts.has(ctx)) throw denial(); state.adds++;
      if (!state.omitNativeRow) state.rows.push(nativeRow("TODO-" + state.adds, scope.assignee));
      if (state.lostAddResponse) throw new Error("lost native response");
      return { success: true, _assign: JSON.stringify([scope.assignee]) }; // Not assignment proof.
    },
    removeAssignment: async (ctx, scope) => {
      if (!contexts.has(ctx)) throw denial(); state.removes++;
      state.rows = state.rows.filter(row => !scope.toDoIds.includes(row.name));
    },
  } });
  const outbox = createTicketNotificationOutbox({ db, erpSite: SITE, environment: "DEV", clock: () => state.now, providers: {
    dispatchEnabled: true,
    listAdmins: async () => ({ complete: true, admins: [{ erpUser: ADMIN, active: true, isAdmin: true }] }),
    verifyAdmin: async scope => ({ verified: true, erpUser: scope.erpUser, active: true, isAdmin: state.admin }),
    templates: async () => ({ reviewed: true, whatsapp: "test-v1", email: "test-v1" }),
    prepare: async scope => ({ verified: true, erpUser: scope.erpUser, channel: scope.channel,
      templateVersion: scope.templateVersion, ready: true }),
    send: async scope => ({ verified: true, erpUser: scope.erpUser, channel: scope.channel,
      idempotencyKey: scope.idempotencyKey, status: "ACCEPTED",
      providerId: scope.channel === "whatsapp" ? "sent-wa-integration" : "<sent-email@integration.test>" }),
  } });
  const queued = outbox.enqueueTicketCreated({ ticketId: TICKET, requestId: "client-original-request", taskId: TASK,
    origin: "CLIENT_TICKET", customer: "Client Customer", company: "ERP Company", projectId: "PROJECT-1",
    subject: "Synthetic support ticket", priority: "High", actor: "client@integration.test" });
  await outbox.process(queued.eventId);
  const transport = {
    reviewed: true, dispatchEnabled: options.dispatchEnabled !== false, whatsapp: wa, email: mail,
    resolveSecret: async () => SECRET,
    verifyEmailIngress: async request => ({ verified: true, ...mail, erpSite: SITE,
      bodySha256: sha(request.rawMessage), senderAuthenticated: true, authenticatedSender: ADMIN,
      message: JSON.parse(request.rawMessage.toString()) }),
    prepareDelivery: async scope => {
      if (state.onPrepare) return state.onPrepare(scope);
      return { verified: true, erpSite: SITE, erpUser: scope.erpUser, channel: scope.channel, ready: true };
    },
    sendDelivery: async scope => {
      state.sends.push(scope);
      return { verified: true, erpSite: SITE, deliveryId: scope.deliveryId, erpUser: scope.erpUser, channel: scope.channel,
        idempotencyKey: scope.idempotencyKey, providerId: "confirmation-" + scope.deliveryId, status: "DELIVERED" };
    },
    reconcileDelivery: async () => undefined,
    inbox: {
      reviewed: true,
      inspectMailbox: async request => ({ verified: true, ...request, uidValidity: state.uidValidity }),
      listPage: async request => {
        const remaining = state.inboxRows.filter(row => row.uid > request.afterUid);
        return { verified: true, ...request, uidValidity: state.uidValidity, complete: true,
          messages: remaining.slice(0, request.pageSize), hasMore: remaining.length > request.pageSize };
      },
    },
    ...(options.transport || {}),
  };
  const createService = () => createSupportMessagingService({ db, erpSite: SITE, assignment, identity,
    transport, clock: () => state.now, leaseMs: 1000,
    onAssignmentVerified: async () => { state.verifiedCallbacks++; } });
  const service = createService();
  const serverContext = await identity.createContext({ erpSite: SITE, erpUser: ADMIN, channel: "WHATSAPP",
    messageId: "server-context", source: "SUPPORT_MESSAGE" });
  state.currentVersion = (await assignment.status(serverContext, TASK)).version;
  const delivered = db.prepare("SELECT delivery_id,channel,provider_id FROM support_ticket_notification_deliveries WHERE erp_site=?").all(SITE);
  const metadata = channel => {
    const row = delivered.find(row => row.channel === channel);
    return { deliveryId: row.delivery_id, providerMessageId: row.provider_id,
      senderId: channel === "whatsapp" ? SENDER : ADMIN, expectedVersion: state.currentVersion,
      expiresMs: state.now + 10000, ...(channel === "email" ? { replyToken: TOKEN } : {}) };
  };
  if (options.bind !== false) for (const channel of ["whatsapp", "email"])
    await service.registerTicketCreatedReceipt(metadata(channel));
  const waInput = (id = "incoming-wa", extra = {}) => {
    const body = { object: "whatsapp_business_account", entry: [{ id: wa.wabaId, changes: [{ field: "messages",
      value: { metadata: { phone_number_id: wa.phoneNumberId }, messages: [{
        id, from: SENDER, type: "text", text: { body: "assign to Kamran" },
        context: { id: "sent-wa-integration" }, ...extra,
      }] } }] }] };
    const rawBody = Buffer.from(JSON.stringify(body));
    return { rawBody, signature: "sha256=" + createHmac("sha256", SECRET).update(rawBody).digest("hex") };
  };
  const emailInput = (id = "<incoming-email@integration.test>", extra = {}) => ({ rawMessage: Buffer.from(JSON.stringify({
    messageId: id, from: ADMIN, envelopeTo: "support-reply+" + TOKEN + "@replies.integration.test",
    inReplyTo: "<sent-email@integration.test>", references: ["<sent-email@integration.test>"],
    textBody: "assign to Kamran", subject: "Re: support", headers: { "Auto-Submitted": "no" }, ...extra,
  })), transportContext: { syntheticTrustedRoute: true } });
  return { db, state, identity, assignment, outbox, service, createService, transport, metadata, waInput, emailInput, serverContext,
    ticket: () => db.prepare("SELECT * FROM support_client_tickets WHERE erp_site=? AND ticket_id=?").get(SITE, TICKET) };
}

test("W06 accepted alert -> signed WhatsApp -> real W07 exact ToDo readback -> verified ACK and assignee lanes", async t => {
  const f = await fixture(t);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  const response = await f.service.receiveWhatsApp(f.waInput());
  assert.equal(response.results[0].state, "VERIFIED");
  assert.equal(f.state.adds, 1); assert.equal(f.state.rows.length, 1);
  assert.equal(f.ticket().erp_task_id, TASK); assert.equal(f.ticket().approval_state, "APPROVED");
  assert.equal(f.assignment.events().length, 1); assert.equal(f.state.verifiedCallbacks, 1);
  assert.equal(f.assignment.events()[0].channel, "WHATSAPP");
  assert.equal(f.assignment.events()[0].actor, ADMIN);
  const before = f.state.reads;
  const deliveries = await f.service.processDeliveries();
  assert.equal(deliveries.results.every(row => row.status === "DELIVERED"), true);
  assert.equal(f.state.sends.length, 3); assert.ok(f.state.reads > before);
  assert.equal(f.state.sends.filter(scope => scope.kind === "ACK")[0].payload.inReplyTo, "incoming-wa");
  assert.equal(f.state.contexts.every(scope => scope.source === "SUPPORT_MESSAGE"), true);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_client_tickets").get().n, 1);
});

test("trusted email then WhatsApp repeat executes one native assignment/event and independent threaded ACKs", async t => {
  const f = await fixture(t);
  const email = await f.service.receiveEmail(f.emailInput());
  const whatsapp = await f.service.receiveWhatsApp(f.waInput());
  assert.equal(email.state, "VERIFIED"); assert.equal(whatsapp.results[0].state, "VERIFIED");
  assert.equal(f.state.adds, 1); assert.equal(f.state.removes, 0); assert.equal(f.assignment.events().length, 1);
  assert.equal(f.assignment.events()[0].channel, "EMAIL");
  assert.equal(email.result.eventId, whatsapp.results[0].result.eventId);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_message_deliveries WHERE kind='ASSIGNEE'").get().n, 2);
  await f.service.processDeliveries();
  assert.equal(f.state.sends.length, 4);
  assert.equal(f.state.sends.find(scope => scope.kind === "ACK" && scope.channel === "email").payload.inReplyTo,
    "<incoming-email@integration.test>");
});

test("native method success and display _assign without ToDo stays pending, keeps timer gate, queues no verified notice", async t => {
  const f = await fixture(t); f.state.omitNativeRow = true;
  const reply = (await f.service.receiveWhatsApp(f.waInput())).results[0];
  assert.equal(reply.state, "PENDING"); assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
  assert.equal(f.assignment.isTaskPending(TASK), true); assert.equal(f.assignment.events().length, 0);
  assert.equal(reply.deliveries.some(row => row.kind === "ASSIGNEE"), false);
  await f.service.processReplies();
  assert.equal(f.state.adds, 1);
  f.state.rows.push(nativeRow("TODO-LATE"));
  const recovered = await f.service.processReplies();
  assert.equal(recovered.results[0].state, "VERIFIED"); assert.equal(f.state.adds, 1);
  assert.equal(f.ticket().approval_state, "APPROVED"); assert.equal(f.assignment.events().length, 1);
});

test("lost native response reconciles the exact existing Task/ToDo through W07 without a second write", async t => {
  const f = await fixture(t); f.state.lostAddResponse = true;
  const result = (await f.service.receiveWhatsApp(f.waInput())).results[0];
  assert.equal(result.state, "VERIFIED"); assert.equal(f.state.adds, 1);
  const replay = (await f.service.receiveWhatsApp(f.waInput())).results[0];
  assert.equal(replay.result.nativeToDoId, result.result.nativeToDoId);
  assert.equal(f.state.adds, 1); assert.equal(f.assignment.events().length, 1);
});

test("sent-alert activation refuses unpersisted/wrong W06 receipt and wrong current version", async t => {
  const f = await fixture(t, { bind: false });
  for (const extra of [{ providerMessageId: "forged-sent-id" }, { deliveryId: "unknown-delivery" },
    { expectedVersion: "0".repeat(64) }])
    await assert.rejects(f.service.registerTicketCreatedReceipt({ ...f.metadata("whatsapp"), ...extra }),
      error => error.status === 409);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_message_alerts").get().n, 0);
  assert.equal(f.state.adds, 0);
});

test("sent-alert activation cannot change original recipient identity", async t => {
  const f = await fixture(t, { bind: false });
  await assert.rejects(f.service.registerTicketCreatedReceipt({ ...f.metadata("whatsapp"), senderId: "971500000009" }),
    error => error.status === 403);
  assert.equal(f.state.adds, 0);
});

test("raw actor flags do not become ERP authority and factory does not expose a bypass receive method", async t => {
  const f = await fixture(t);
  assert.equal(f.service.receive, undefined); assert.equal(f.service.executeAssignment, undefined);
  const result = await f.service.receiveWhatsApp(f.waInput("with-flags", { erpUser: "Administrator", isAdmin: true }));
  assert.equal(result.results[0].state, "VERIFIED");
  assert.equal(f.assignment.events()[0].actor, ADMIN);
  await assert.rejects(f.assignment.execute({ erpSite: SITE, erpUser: ADMIN }, {
    requestId: "forged-direct-actor", taskId: TASK, assignee: TARGET, action: "ASSIGN",
    expectedVersion: f.state.currentVersion, channel: "WHATSAPP",
  }), error => error.status === 403);
});

test("current Admin revocation and context identity mutation cannot enter native writer", async t => {
  const f = await fixture(t);
  f.state.admin = false;
  await assert.rejects(f.service.receiveWhatsApp(f.waInput()), error => error.status === 403);
  f.state.admin = true; f.state.contextHook = () => ({ erpSite: SITE, erpUser: "someone-else@integration.test" });
  const rejected = (await f.service.receiveWhatsApp(f.waInput("changed-context"))).results[0];
  assert.equal(rejected.state, "REJECTED"); assert.equal(f.state.adds, 0);
});

test("native reassignment before delayed delivery blocks stale success ACK and assignee notice", async t => {
  const f = await fixture(t);
  await f.service.receiveWhatsApp(f.waInput());
  f.state.rows = [nativeRow("TODO-EXTERNAL", "other@integration.test")];
  const result = await f.service.processDeliveries();
  assert.equal(result.results.every(row => row.status === "BLOCKED"), true);
  assert.equal(f.state.sends.length, 0); assert.equal(f.assignment.isTaskPending(TASK), true);
  assert.equal(f.ticket().approval_state, "PENDING_REVIEW");
});

test("real common command dedupe survives UIDVALIDITY reset without a repeated native assignment", async t => {
  const f = await fixture(t);
  f.state.inboxRows = [{ uid: 9, ...f.emailInput() }];
  assert.equal((await f.service.runInbox()).processed, 1);
  f.state.uidValidity = 21; f.state.inboxRows = [{ uid: 1, ...f.emailInput() }];
  assert.equal((await f.service.runInbox()).processed, 1);
  assert.equal(f.state.adds, 1); assert.equal(f.assignment.events().length, 1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_message_replies").get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_email_ingest_receipts").get().n, 2);
});

test("absence of reviewed route references leaves composition unavailable and cannot simulate success", async t => {
  const f = await fixture(t, { bind: false, transport: { reviewed: false } });
  assert.equal(f.service.configuration().whatsappReady, false);
  assert.equal(f.service.configuration().emailReady, false);
  assert.equal(f.service.configuration().dispatchEnabled, false);
  assert.throws(() => f.service.receiveWhatsApp(f.waInput()), error => error.status === 503);
  assert.throws(() => f.service.receiveEmail(f.emailInput()), error => error.status === 503);
  assert.equal(f.state.adds, 0); assert.equal(f.state.sends.length, 0);
});

test("configured handlers with dispatch disabled can prove native flow without sending messages", async t => {
  const f = await fixture(t, { dispatchEnabled: false });
  assert.equal((await f.service.receiveWhatsApp(f.waInput())).results[0].state, "VERIFIED");
  const result = await f.service.processDeliveries();
  assert.equal(result.results.every(row => row.status === "BLOCKED"), true);
  assert.equal(f.state.adds, 1); assert.equal(f.state.sends.length, 0);
});

test("slow WhatsApp confirmation does not prevent independent email delivery attempt", async t => {
  const f = await fixture(t); await f.service.receiveWhatsApp(f.waInput());
  let release, emailStarted;
  const wait = new Promise(resolve => { release = resolve; });
  const began = new Promise(resolve => { emailStarted = resolve; });
  const original = f.transport.sendDelivery;
  f.transport.sendDelivery = async scope => {
    if (scope.channel === "whatsapp") await wait;
    else emailStarted();
    return original(scope);
  };
  const job = f.service.processDeliveries();
  await began; assert.ok(f.state.sends.some(scope => scope.channel === "email"));
  release(); assert.equal((await job).results.length, 3);
});

test("nested confirmation payload is immutable across provider preparation", async t => {
  const f = await fixture(t); await f.service.receiveWhatsApp(f.waInput());
  f.state.onPrepare = async scope => {
    if (scope.kind === "ACK") assert.throws(() => { scope.payload.result.taskId = "OTHER"; }, TypeError);
    return { verified: true, erpSite: SITE, erpUser: scope.erpUser, channel: scope.channel, ready: true };
  };
  await f.service.processDeliveries();
  assert.equal(f.state.sends.find(scope => scope.kind === "ACK").payload.result.taskId, TASK);
});
