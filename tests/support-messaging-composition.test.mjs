import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { createConfiguredSupportMessaging } from "../server/support-messaging-config.js";
import { createTicketNotificationOutbox } from "../server/support-ticket-outbox.js";

const SITE = "https://composition-support.test";
const ADMIN = "admin@composition.test", STAFF = "assignee@composition.test";
const WA_ACCOUNT = "reviewed-support-whatsapp", EMAIL_ACCOUNT = "reviewed-support-mail";
const TOKEN = "synthetic-reviewed-private-gateway-token";
const ENDPOINT = "http://127.0.0.1:18789/tools/invoke";
const version = (kind, channel) => "v1-" + kind.toLowerCase() + "-" + channel;
const response = value => new Response(JSON.stringify(value), {
  status: 200, headers: { "content-type": "application/json" },
});
function fixture(t, { provider = "OPENCLAW_GATEWAY_HTTP", recipientSource = "ERP",
  environment = "PRODUCTION", withEmail = false, dispatchPolicy = "reviewed" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "support-composition-"));
  const db = new DatabaseSync(":memory:"), templatesPath = join(root, "templates.json");
  const mappingsPath = join(root, "mappings.json");
  const state = { now: Date.now(), directoryReads: 0, userReads: [], secrets: [], credentialStates: [],
    http: [], mail: [], fetchHook: null, secretHook: null, userHook: null, channelEnabled: true,
    users: {
      [ADMIN]: { name: ADMIN, enabled: 1, mobile_no: "+923000000101", email: ADMIN },
      [STAFF]: { name: STAFF, enabled: 1, mobile_no: "+923000000102", email: STAFF },
    },
    staff: [
      { erpUser: ADMIN, active: true, isAdmin: true, isAssignee: true, accountKind: "Staff" },
      { erpUser: STAFF, active: true, isAdmin: false, isAssignee: true, accountKind: "Staff" },
    ],
  };
  const document = extra => ({ version: 1, application: "support", erpSite: SITE, environment,
    reviewed: true, reviewId: "synthetic-composition-review", reviewedBy: ADMIN,
    expiresAt: new Date(state.now + 3600000).toISOString(), ...extra });
  const templates = Object.fromEntries(["TICKET_CREATED", "ACK", "ASSIGNEE"].map(kind => [kind, {
    whatsapp: { version: version(kind, "whatsapp"), name: "reviewed_support_alert", languageCode: "en",
      bodyParameters: ["{{payload.subject}}"],
      textBody: "New support ticket {{payload.ticketId}}: {{payload.subject}}\nTask: {{payload.taskId}}" },
    email: { version: version(kind, "email"), subject: "Support {{payload.ticketId}}",
      textBody: "{{payload.subject}}\nTask: {{payload.taskId}}" },
  }]));
  const writeTemplates = () => writeFileSync(templatesPath, JSON.stringify(document({ templates })), { mode: 0o600 });
  writeTemplates();
  const mappings = ["whatsapp", "email"].flatMap(channel => Object.values(state.users).map(user => ({
    channel, accountId: channel === "whatsapp" ? WA_ACCOUNT : EMAIL_ACCOUNT,
    erpUser: user.name, active: true, recipient: channel === "whatsapp" ? user.mobile_no : user.email,
  })));
  writeFileSync(mappingsPath, JSON.stringify(document({ mappings })), { mode: 0o600 });
  const policy = { version: 1, application: "support", erpSite: SITE, environment, reviewed: true,
    reviewId: "synthetic-prospective-ticket-alerts", notBeforeMs: state.now,
    allowedKinds: ["TICKET_CREATED"], channels: ["whatsapp"] };
  const configuration = document({
    ...(recipientSource === "ERP" ? { recipientSource: { provider: "ERP_USER_DIRECTORY", reviewed: true, erpSite: SITE } }
      : { recipientMappingsRef: mappingsPath }),
    templatesRef: templatesPath,
    secretRefs: {
      "gateway-token": { path: join(root, "gateway-token") },
      "meta-agent": { path: join(root, "meta-agent") },
      "reply-token": { path: join(root, "reply-token") },
    },
    whatsapp: provider === "OPENCLAW_GATEWAY_HTTP" ? {
      provider, reviewed: true, accountVerified: true, accountId: WA_ACCOUNT,
      supportRoutingReviewed: true, agentId: "abit-support", sessionKey: "agent:abit-support:support-notifications",
      endpoint: ENDPOINT, gatewayTokenRef: "gateway-token", timeoutMs: 5000,
    } : {
      provider, reviewed: true, accountId: WA_ACCOUNT, baseUrl: "https://meta-proxy.composition.test/",
      sendPath: "Services/ABitMetaAPI/Execute", agentIdRef: "meta-agent", timeoutMs: 5000,
    },
    ...(withEmail ? { email: {
      provider: "REVIEWED_MAILKIT_ADAPTER", reviewed: true, accountId: EMAIL_ACCOUNT,
      inboxId: "support-inbox", folder: "Support", consumerId: "support-consumer",
      ingressRef: "reviewed-mail-ingress", transportRef: "reviewed-mail-transport",
      replyLocalPart: "support-reply", replyDomain: "reply.composition.test",
      replyTokenKeyRef: "reply-token", fromAddress: "support@composition.test",
    } } : {}),
    dispatchEnabled: true, dispatchApproval: { reviewed: true, reviewId: "synthetic-send-review",
      expiresAt: new Date(state.now + 3600000).toISOString(), approvedRecipientUserIds: [ADMIN, STAFF] },
    worker: { enabled: false, ...(dispatchPolicy === null ? {} : { dispatchPolicy: policy }) },
  });
  const row = deliveryId => db.prepare("SELECT * FROM support_transport_intents WHERE erp_site=? AND delivery_id=?").get(SITE, deliveryId);
  const bindings = {
    resolveSecret: async scope => {
      state.secrets.push(scope.reference);
      state.credentialStates.push(db.prepare("SELECT state FROM support_transport_intents ORDER BY created_ms,delivery_id").all().map(value => value.state));
      if (state.secretHook) return state.secretHook(scope);
      return scope.reference === "reply-token" ? Buffer.alloc(32, 7).toString("base64") : TOKEN;
    },
    fetch: async (url, init) => {
      state.http.push({ url, init, states: db.prepare("SELECT state FROM support_transport_intents").all().map(value => value.state) });
      if (state.fetchHook) return state.fetchHook(url, init);
      if (url !== ENDPOINT) return response({ messages: [{ id: "legacy-meta-" + state.http.length }] });
      const request = JSON.parse(init.body), target = request.args.target;
      const details = { channel: "whatsapp", accountId: WA_ACCOUNT, to: target, via: "gateway",
        result: { runId: request.idempotencyKey, messageId: "local-receipt-" + state.http.length,
          channel: "whatsapp", toJid: target.slice(1) + "@s.whatsapp.net" } };
      return response({ ok: true, result: { details, content: [{ type: "text", text: JSON.stringify(details) }] } });
    },
    emailClient: { reviewed: true, reference: "reviewed-mail-transport",
      preservesMessageId: true, preservesReplyTo: true, noRetryAfterDispatch: true,
      send: async request => { state.mail.push(request); return { Success: true, ProviderMessageId: request.message.messageId }; } },
  };
  const hooks = {
    isChannelEnabled: () => state.channelEnabled,
    isWorkerEnabled: () => false,
    listEligibleStaff: async scope => {
      assert.deepEqual(scope, { application: "support", erpSite: SITE });
      state.directoryReads++;
      return { ...scope, verified: true, complete: true, staff: structuredClone(state.staff) };
    },
    readUser: async scope => {
      assert.equal(scope.erpSite, SITE); state.userReads.push(scope.erpUser);
      if (state.userHook) await state.userHook(scope);
      return structuredClone(state.users[scope.erpUser]);
    },
    prepareTicketAlert: async scope => ({ verified: true, erpSite: SITE, erpUser: scope.erpUser,
      taskId: scope.payload.taskId, expectedVersion: "a".repeat(64), expiresMs: state.now + 600000 }),
  };
  const make = (patch = {}) => {
    const instance = createConfiguredSupportMessaging({ db, erpSite: SITE, environment,
      configuration: { ...configuration, ...patch }, bindings, clock: () => state.now });
    instance.attachWorkflowHooks(hooks);
    return instance;
  };
  const messaging = make();
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const scope = ({ kind = "TICKET_CREATED", channel = "whatsapp", deliveryId = "synthetic-delivery", ...extra } = {}) => ({
    application: "support", erpSite: SITE, kind, channel, erpUser: ADMIN, eventId: "synthetic-event",
    deliveryId, idempotencyKey: "support-ticket-created:" + deliveryId,
    templateVersion: version(kind, channel),
    payload: { ticketId: "TICKET-SYNTHETIC", taskId: "TASK-SYNTHETIC", subject: "Synthetic support request",
      inReplyTo: "<earlier@composition.test>" }, ...extra,
  });
  return { db, state, configuration, messaging, make, scope, row, policy, mappingsPath,
    templates, writeTemplates };
}

test("production composition uses the real ERP resolver and local adapter with fresh contact checks and immutable native acceptance", async t => {
  const f = fixture(t), scope = f.scope();
  assert.equal(f.state.directoryReads, 0); assert.equal(f.state.http.length, 0);
  assert.equal(f.state.secrets.length, 0);
  const prepared = await f.messaging.transport.prepareDelivery(scope);
  assert.equal(f.row(scope.deliveryId).state, "PREPARED");
  assert.equal(f.row(scope.deliveryId).recipient, "923000000101");
  const result = await f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof });
  assert.equal(result.status, "ACCEPTED");
  assert.equal(f.row(scope.deliveryId).state, "ACCEPTED");
  assert.equal(f.state.http.length, 1);
  assert.equal(f.state.http[0].url, ENDPOINT);
  assert.deepEqual(f.state.http[0].states, ["SENDING"]);
  assert.deepEqual(f.state.credentialStates, [["PREPARED"], ["SENDING"]]);
  assert.equal(f.state.directoryReads, 3);
  assert.equal(f.state.userReads.length, 6);
  const body = JSON.parse(f.state.http[0].init.body);
  assert.equal(body.tool, "message"); assert.equal(body.action, "send");
  assert.equal(body.agentId, "abit-support");
  assert.equal(body.sessionKey, "agent:abit-support:support-notifications");
  assert.equal(body.args.accountId, WA_ACCOUNT);
  assert.equal(body.args.target, "+923000000101");
  assert.equal(body.args.message, "New support ticket TICKET-SYNTHETIC: Synthetic support request\nTask: TASK-SYNTHETIC");
  assert.equal(body.idempotencyKey, scope.idempotencyKey);
  assert.equal((await f.messaging.transport.sendDelivery(scope)).providerId, result.providerId);
  assert.equal(f.state.http.length, 1);
});

test("unavailable and malformed Gateway credentials fail before SENDING without exposing secret errors", async t => {
  const f = fixture(t);
  for (const [index, secretHook] of [
    async () => { throw new Error(TOKEN); }, async () => "short", async () => "token with whitespace 123",
  ].entries()) {
    const scope = f.scope({ deliveryId: "credential-" + index });
    const prepared = await f.messaging.transport.prepareDelivery(scope);
    f.state.secretHook = secretHook;
    await assert.rejects(f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof }),
      error => error.code === "SUPPORT_OPENCLAW_CREDENTIAL_UNAVAILABLE" && !error.message.includes(TOKEN));
    assert.equal(f.row(scope.deliveryId).state, "PREPARED");
    assert.equal(f.row(scope.deliveryId).provider_id, null);
  }
  assert.equal(f.state.http.length, 0);
});

test("changed ERP phone before send preserves the original prepared recipient and sends nothing", async t => {
  const f = fixture(t), scope = f.scope();
  const prepared = await f.messaging.transport.prepareDelivery(scope);
  const original = JSON.stringify(f.row(scope.deliveryId));
  f.state.users[ADMIN].mobile_no = "+923000000199";
  await assert.rejects(f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof }),
    error => error.code === "SUPPORT_CONTACT_CHANGED");
  assert.equal(JSON.stringify(f.row(scope.deliveryId)), original);
  await assert.rejects(f.messaging.transport.prepareDelivery(scope),
    error => error.code === "SUPPORT_TRANSPORT_REFERENCE_CHANGED");
  assert.equal(f.state.http.length, 0);
  assert.equal(f.state.secrets.length, 0);
});

test("phone and channel are checked again after asynchronous credential preflight before claiming a send", async t => {
  const f = fixture(t), scope = f.scope();
  const prepared = await f.messaging.transport.prepareDelivery(scope);
  f.state.secretHook = async () => { f.state.users[ADMIN].mobile_no = "+923000000198"; return TOKEN; };
  await assert.rejects(f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof }),
    error => error.code === "SUPPORT_CONTACT_CHANGED");
  assert.equal(f.row(scope.deliveryId).state, "PREPARED");
  assert.equal(f.state.http.length, 0);
  f.state.users[ADMIN].mobile_no = "+923000000101";
  f.state.secretHook = async () => { f.state.channelEnabled = false; return TOKEN; };
  await assert.rejects(f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof }),
    error => error.code === "SUPPORT_CHANNEL_PAUSED");
  assert.equal(f.row(scope.deliveryId).state, "PREPARED");
  assert.equal(f.state.http.length, 0);
});

test("fresh sender binding rejects a changed or ambiguous ERP contact without exposing contacts in configuration", async t => {
  const f = fixture(t);
  const senderId = "923000000101", senderHash = createHash("sha256").update(JSON.stringify(senderId)).digest("hex");
  const scope = { application: "support", erpSite: SITE, channel: "whatsapp", accountId: WA_ACCOUNT, erpUser: ADMIN, senderHash };
  const proof = await f.messaging.transport.verifySenderBinding(scope);
  assert.equal(proof.current, true); assert.equal(proof.erpUser, ADMIN);
  f.state.users[ADMIN].mobile_no = "+923000000199";
  await assert.rejects(f.messaging.transport.verifySenderBinding(scope), error => error.code === "SUPPORT_SENDER_CHANGED");
  f.state.users[ADMIN].mobile_no = "+923000000101";
  f.state.users[STAFF].mobile_no = "+923000000101";
  await assert.rejects(f.messaging.transport.resolveSender({ ...scope, senderId }), error => error.code === "SUPPORT_CONTACT_AMBIGUOUS");
  const publicConfiguration = JSON.stringify(f.messaging.configuration());
  assert.ok(!publicConfiguration.includes(senderId) && !publicConfiguration.includes(ADMIN));
});

test("unknown or disabled Staff contacts cannot prepare an outbound intent", async t => {
  const f = fixture(t);
  await assert.rejects(f.messaging.transport.prepareDelivery(f.scope({ erpUser: "client@composition.test" })),
    error => error.code === "SUPPORT_CONTACT_INELIGIBLE");
  f.state.users[ADMIN].enabled = 0;
  await assert.rejects(f.messaging.transport.prepareDelivery(f.scope()),
    error => error.code === "SUPPORT_CONTACT_DISABLED");
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_transport_intents").get().n, 0);
  assert.equal(f.state.http.length, 0);
});

test("plain template bounds and prospective kind/channel restrictions apply before durable dispatch", async t => {
  const f = fixture(t, { withEmail: true });
  for (const kind of ["ACK", "ASSIGNEE"])
    await assert.rejects(f.messaging.transport.prepareDelivery(f.scope({ kind })),
      error => error.code === "SUPPORT_NOTIFICATION_SCOPE_DISABLED");
  await assert.rejects(f.messaging.transport.prepareDelivery(f.scope({ channel: "email" })),
    error => error.code === "SUPPORT_NOTIFICATION_SCOPE_DISABLED");
  f.templates.TICKET_CREATED.whatsapp.textBody = "x".repeat(3501); f.writeTemplates();
  await assert.rejects(f.messaging.transport.prepareDelivery(f.scope()), /bounded reviewed plain/);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_transport_intents").get().n, 0);
  assert.equal(f.state.http.length, 0);
  assert.equal(f.state.secrets.length, 0);
});

test("direct transport endpoints cannot release a retained pre-activation ticket intent after configuration reload", async t => {
  const f = fixture(t), scope = f.scope();
  const prepared = await f.messaging.transport.prepareDelivery(scope);
  const original = JSON.stringify(f.row(scope.deliveryId));
  f.state.now += 1000;
  const next = f.make({ worker: { enabled: false, dispatchPolicy: { ...f.policy, notBeforeMs: f.state.now } } });
  await assert.rejects(next.transport.prepareDelivery(scope), error => error.code === "SUPPORT_NOTIFICATION_BEFORE_ACTIVATION");
  await assert.rejects(next.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof }),
    error => error.code === "SUPPORT_NOTIFICATION_BEFORE_ACTIVATION");
  assert.equal(JSON.stringify(f.row(scope.deliveryId)), original);
  assert.equal(f.state.http.length, 0);
});

test("a lost local provider response remains UNCERTAIN across retry and reconstruction without a second HTTP call", async t => {
  const f = fixture(t), scope = f.scope();
  const prepared = await f.messaging.transport.prepareDelivery(scope);
  f.state.fetchHook = async () => { throw new Error("Synthetic connection lost after acceptance"); };
  await assert.rejects(f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof }),
    error => error.code === "SUPPORT_SEND_UNCERTAIN");
  assert.equal(f.row(scope.deliveryId).state, "UNCERTAIN");
  await assert.rejects(f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof }),
    error => error.code === "SUPPORT_SEND_UNCERTAIN");
  const restarted = f.make();
  const rePrepared = await restarted.transport.prepareDelivery(scope);
  await assert.rejects(restarted.transport.sendDelivery({ ...scope, routingProof: rePrepared.routingProof }),
    error => error.code === "SUPPORT_SEND_UNCERTAIN");
  assert.equal(f.state.http.length, 1);
  assert.equal(f.row(scope.deliveryId).provider_id, null);
});

test("recipient sources are mutually exclusive and production dispatch never accepts a missing prospective policy", t => {
  const f = fixture(t);
  assert.throws(() => f.make({ recipientMappingsRef: f.mappingsPath }), /Exactly one reviewed ERP recipient source/);
  assert.throws(() => f.make({ recipientSource: undefined }), /Exactly one reviewed ERP recipient source/);
  assert.throws(() => f.make({ recipientSource: { provider: "ERP_USER_DIRECTORY", reviewed: true, erpSite: "https://foreign.test" } }),
    /Exactly one reviewed ERP recipient source/);
  assert.throws(() => f.make({ worker: { enabled: false } }), error => error.code === "SUPPORT_NOTIFICATION_POLICY_REQUIRED");
  assert.throws(() => f.make({ whatsapp: { ...f.configuration.whatsapp, gatewayTokenRef: "missing-reference" } }),
    /reviewed credential/);
  assert.equal(f.state.http.length, 0);
  assert.equal(f.state.secrets.length, 0);
});

test("legacy Meta templates and private mapping files retain their reviewed envelope and async sender binding", async t => {
  const f = fixture(t, { provider: "ABIT_META_PROXY", recipientSource: "FILE", environment: "DEV", dispatchPolicy: null });
  const scope = f.scope({ kind: "ACK" }), prepared = await f.messaging.transport.prepareDelivery(scope);
  const result = await f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof });
  assert.equal(result.status, "ACCEPTED");
  assert.equal(f.state.directoryReads, 0);
  assert.equal(f.state.http.length, 1);
  const request = f.state.http[0], body = JSON.parse(request.init.body);
  assert.equal(request.url, "https://meta-proxy.composition.test/Services/ABitMetaAPI/Execute");
  assert.equal(request.init.headers.AgentId, TOKEN);
  assert.equal(body.type, "template");
  assert.equal(body.to, "923000000101");
  assert.equal(body.template.name, "reviewed_support_alert");
  assert.equal(body.template.components[0].parameters[0].text, "Synthetic support request");
  const mapping = await f.messaging.transport.resolveSender({ channel: "whatsapp", accountId: WA_ACCOUNT, senderId: "923000000101" });
  assert.equal(mapping.erpUser, ADMIN); assert.equal(mapping.current, true);
  const scoped = f.make({ worker: { enabled: false, dispatchPolicy: f.policy } });
  await assert.rejects(scoped.transport.sendDelivery(scope), error => error.code === "SUPPORT_NOTIFICATION_SCOPE_DISABLED");
  await assert.rejects(scoped.transport.sendDelivery({ ...scope, kind: "TICKET_CREATED" }),
    error => error.code === "SUPPORT_TRANSPORT_IDENTITY_CONFLICT");
  assert.equal(f.state.http.length, 1);
});

test("legacy email still preserves native Message-ID and Reply-To with the now-async mapping boundary", async t => {
  const f = fixture(t, { provider: "ABIT_META_PROXY", recipientSource: "FILE", environment: "DEV", dispatchPolicy: null, withEmail: true });
  const scope = f.scope({ channel: "email" }), prepared = await f.messaging.transport.prepareDelivery(scope);
  const result = await f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof });
  assert.equal(result.status, "ACCEPTED");
  assert.equal(f.state.mail.length, 1);
  const sent = f.state.mail[0];
  assert.equal(sent.accountId, EMAIL_ACCOUNT);
  assert.equal(sent.message.recipient, ADMIN);
  assert.match(sent.message.replyTo, /^support-reply\+[A-Za-z0-9_-]{32,128}@reply\.composition\.test$/);
  assert.equal(result.providerId, sent.message.messageId);
  assert.equal(f.state.http.length, 0);
});

const initializeAlertBindingOutbox = f => createTicketNotificationOutbox({
  db: f.db, erpSite: SITE, clock: () => f.state.now,
});
const acceptedBindingAlert = async (f, deliveryId, { channel = "whatsapp", deliverySite = SITE,
  deliveryStatus = "ACCEPTED", wrongProvider = false } = {}) => {
  const scope = f.scope({ deliveryId, eventId: "event:" + deliveryId, channel });
  const prepared = await f.messaging.transport.prepareDelivery(scope);
  const accepted = await f.messaging.transport.sendDelivery({ ...scope, routingProof: prepared.routingProof });
  f.db.prepare("INSERT INTO support_ticket_notification_deliveries " +
    "(erp_site,delivery_id,event_id,erp_user,channel,template_version,idempotency_key,status,provider_id,created_ms,updated_ms,revision) " +
    "VALUES(?,?,?,?,?,?,?,?,?,?,?,1)").run(deliverySite, deliveryId, scope.eventId, scope.erpUser, channel,
      scope.templateVersion, scope.idempotencyKey, deliveryStatus,
      wrongProvider ? "different-provider-receipt" : accepted.providerId, f.state.now, f.state.now);
  return f.row(deliveryId);
};

test("expired ticket alerts cannot consume the binding batch ahead of fresh accepted receipts", async t => {
  const f = fixture(t);
  initializeAlertBindingOutbox(f);
  const expiredIds = Array.from({ length: 20 }, (_, index) => "expired-alert-" + String(index).padStart(2, "0"));
  for (const id of expiredIds) await acceptedBindingAlert(f, id);
  const expired = expiredIds.map(id => ({ ...f.row(id) }));
  f.state.now += 600000; // Exact expiry is ineligible, not only times strictly after it.
  await acceptedBindingAlert(f, "fresh-alert-a");
  await acceptedBindingAlert(f, "fresh-alert-b");
  const transportCalls = f.state.http.length, bound = [];
  const first = await f.messaging.bindPendingTicketAlerts(async receipt => bound.push(receipt), { limit: 1 });
  const second = await f.messaging.bindPendingTicketAlerts(async receipt => bound.push(receipt), { limit: 1 });
  assert.deepEqual(first, { processed: 1, results: [{ deliveryId: "fresh-alert-a", bound: true }] });
  assert.deepEqual(second, { processed: 1, results: [{ deliveryId: "fresh-alert-b", bound: true }] });
  assert.deepEqual(bound.map(row => row.deliveryId), ["fresh-alert-a", "fresh-alert-b"]);
  assert.equal(f.row("fresh-alert-a").alert_bound, 1);
  assert.equal(f.row("fresh-alert-b").alert_bound, 1);
  assert.deepEqual(expiredIds.map(id => ({ ...f.row(id) })), expired);
  assert.deepEqual(await f.messaging.bindPendingTicketAlerts(() => assert.fail("expired receipt binding")), { processed: 0, results: [] });
  assert.equal(f.state.http.length, transportCalls);
});

test("alert binding retains exact site, provider and accepted-delivery correlation while filtering expiry", async t => {
  const f = fixture(t);
  initializeAlertBindingOutbox(f);
  await acceptedBindingAlert(f, "accepted-exact");
  await acceptedBindingAlert(f, "mismatched-provider", { wrongProvider: true });
  await acceptedBindingAlert(f, "mismatched-site", { deliverySite: "https://foreign.composition.test" });
  await acceptedBindingAlert(f, "uncertain-delivery", { deliveryStatus: "UNCERTAIN" });
  const excluded = ["mismatched-provider", "mismatched-site", "uncertain-delivery"];
  const before = excluded.map(id => ({ ...f.row(id) }));
  const bound = [];
  const result = await f.messaging.bindPendingTicketAlerts(async receipt => bound.push(receipt));
  assert.deepEqual(result, { processed: 1, results: [{ deliveryId: "accepted-exact", bound: true }] });
  assert.deepEqual(bound.map(row => row.deliveryId), ["accepted-exact"]);
  assert.deepEqual(excluded.map(id => ({ ...f.row(id) })), before);
});

test("email alert expiry during private-token resolution cannot bind an already expired receipt", async t => {
  const f = fixture(t, { provider: "ABIT_META_PROXY", recipientSource: "FILE",
    environment: "DEV", dispatchPolicy: null, withEmail: true });
  initializeAlertBindingOutbox(f);
  const row = await acceptedBindingAlert(f, "email-expiry-during-read", { channel: "email" });
  const before = { ...row }, mailCalls = f.state.mail.length;
  f.state.secretHook = async scope => {
    assert.equal(scope.reference, "reply-token");
    f.state.now = row.alert_expires_ms;
    return Buffer.alloc(32, 7).toString("base64");
  };
  const result = await f.messaging.bindPendingTicketAlerts(() => assert.fail("expired token must not bind"));
  assert.deepEqual(result, { processed: 1, results: [
    { deliveryId: row.delivery_id, bound: false, code: "SUPPORT_ALERT_BINDING_PENDING" },
  ] });
  assert.deepEqual({ ...f.row(row.delivery_id) }, before);
  assert.equal(f.state.mail.length, mailCalls);
  assert.deepEqual(await f.messaging.bindPendingTicketAlerts(() => assert.fail("expired alert must not retry")),
    { processed: 0, results: [] });
});
