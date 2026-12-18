import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTicketNotificationOutbox } from "../server/support-ticket-outbox.js";

const SITE = "https://outbox-erp.test";
const ADMIN = "admin@outbox.test";
const OTHER = "other@outbox.test";
const admin = erpUser => ({ erpUser, active: true, isAdmin: true });
const payload = (extra = {}) => ({
  ticketId: "TICKET-OUTBOX-1", requestId: "request-outbox-0001", taskId: "TASK-OUTBOX-1",
  origin: "CLIENT_TICKET", customer: "Synthetic Customer", company: "Synthetic Company",
  projectId: "PROJECT-OUTBOX", subject: "Private synthetic ticket subject", priority: "High",
  actor: "client@outbox.test", ...extra,
});
const defer = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const accepted = (scope, providerId = "provider-" + scope.deliveryId, status = "ACCEPTED") => ({
  verified: true, erpUser: scope.erpUser, channel: scope.channel,
  idempotencyKey: scope.idempotencyKey, providerId, status,
});
function fixture(t, options = {}) {
  const directory = options.persistent ? mkdtempSync(join(tmpdir(), "support-outbox-fixture-")) : null;
  const path = directory ? join(directory, "outbox.sqlite") : ":memory:";
  let db = new DatabaseSync(path), outbox;
  const state = { now: 1000, admins: [admin(ADMIN)], complete: true,
    templates: { reviewed: true, whatsapp: "ticket_created_wa_v1", email: "ticket_created_email_v1" },
    rosterReads: 0, verifications: [], prepared: [], sends: [], reconciliations: [],
    rosterHook: null, verifyHook: null, prepareHook: null, sendHook: null, reconcileHook: null };
  const providers = {
    dispatchEnabled: options.dispatchEnabled !== false,
    listAdmins: async scope => {
      state.rosterReads++;
      if (state.rosterHook) return state.rosterHook(scope);
      return { complete: state.complete, admins: structuredClone(state.admins) };
    },
    verifyAdmin: async scope => {
      state.verifications.push(structuredClone(scope));
      if (state.verifyHook) return state.verifyHook(scope);
      const current = state.admins.find(row => row.erpUser === scope.erpUser);
      return { verified: true, erpUser: scope.erpUser,
        active: current?.active === true, isAdmin: current?.isAdmin === true };
    },
    templates: async () => structuredClone(state.templates),
    prepare: async scope => {
      state.prepared.push(scope);
      if (state.prepareHook) return state.prepareHook(scope);
      return { verified: true, erpUser: scope.erpUser, channel: scope.channel,
        templateVersion: scope.templateVersion, ready: true };
    },
    send: async scope => {
      state.sends.push(scope);
      if (state.sendHook) return state.sendHook(scope);
      return accepted(scope);
    },
    ...options.providers,
  };
  const make = () => createTicketNotificationOutbox({ db, erpSite: SITE, providers,
    environment: options.environment || "DEV", dispatchPolicy: options.dispatchPolicy ?? null,
    clock: () => state.now, leaseMs: options.leaseMs || 1000 });
  outbox = make();
  t.after(() => {
    db.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  return { get db() { return db; }, get outbox() { return outbox; }, state, providers, make,
    enqueue: extra => outbox.enqueueTicketCreated(payload(extra)),
    restart: () => {
      assert.ok(directory, "Restart fixture needs durable storage.");
      db.close(); db = new DatabaseSync(path); outbox = make();
    } };
}
const receiptFor = scope => ({ erpSite: SITE, ...accepted(scope) });

test("TicketCreated enqueue is synchronous, atomic with caller state and immutable across duplicate ticket/Task identities", t => {
  const f = fixture(t);
  f.db.exec("CREATE TABLE fixture_mapping(task_id TEXT PRIMARY KEY); BEGIN");
  f.db.prepare("INSERT INTO fixture_mapping(task_id) VALUES(?)").run("TASK-OUTBOX-1");
  const queued = f.enqueue();
  assert.equal(queued instanceof Promise, false);
  f.db.exec("ROLLBACK");
  assert.throws(() => f.outbox.status(queued.eventId), error => error.status === 404);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM fixture_mapping").get().n, 0);
  const first = f.enqueue();
  assert.equal(first.eventId, queued.eventId);
  assert.equal(first.created, true);
  assert.equal(f.enqueue().created, false);
  assert.equal(f.state.rosterReads, 0);
  for (const changed of [
    { subject: "Changed immutable subject" }, { requestId: "another-request" },
    { taskId: "TASK-DIFFERENT" }, { ticketId: "TICKET-DIFFERENT" },
  ]) assert.throws(() => f.enqueue(changed), error => error.status === 409);
  for (const origin of ["INTERNAL", "ERP_IMPORT", "LEGACY_REVIEWED", "SYNC"]) {
    assert.throws(() => f.enqueue({ origin }), error => error.status === 422);
  }
  assert.throws(() => f.outbox.enqueueTicketCreated({ ...payload(), recipients: [ADMIN] }),
    error => error.status === 422);
  assert.throws(() => f.db.prepare("UPDATE support_ticket_notification_events SET payload_json='{}' WHERE event_id=?")
    .run(first.eventId), /immutable/);
  const otherSite = createTicketNotificationOutbox({ db: f.db, erpSite: "https://other-outbox.test" });
  assert.notEqual(otherSite.enqueueTicketCreated(payload()).eventId, first.eventId);
  assert.throws(() => otherSite.status(first.eventId), error => error.status === 404);
});

test("first complete roster includes every Admin beyond one page, deduplicates exact IDs and freezes this event's cohort", async t => {
  const f = fixture(t, { dispatchEnabled: false });
  f.state.admins = Array.from({ length: 503 }, (_, index) => admin("admin-" + index + "@outbox.test"));
  f.state.admins.push(admin("admin-0@outbox.test"));
  const event = f.enqueue();
  let result = await f.outbox.expand(event.eventId);
  assert.equal(result.recipientCount, 503);
  assert.equal(result.deliveries.length, 1006);
  assert.equal(new Set(result.deliveries.map(row => row.deliveryId)).size, 1006);
  assert.equal(result.rosterStatus, "EXPANDED");
  assert.equal(result.rosterVerifiedMs, 1000);
  f.state.admins.push(admin("new-admin@outbox.test"));
  result = await f.outbox.expand(event.eventId);
  assert.equal(result.recipientCount, 503);
  assert.equal(f.state.rosterReads, 1);
  const next = f.enqueue({ ticketId: "TICKET-OUTBOX-2", requestId: "request-outbox-0002", taskId: "TASK-OUTBOX-2" });
  assert.equal((await f.outbox.expand(next.eventId)).recipientCount, 504);
  assert.equal(f.state.sends.length, 0);
});

test("partial, failed or malformed Admin roster never commits a partial notification fanout", async t => {
  const f = fixture(t);
  f.state.admins = [admin(ADMIN), admin(OTHER)];
  f.state.complete = false;
  const event = f.enqueue();
  let result = await f.outbox.expand(event.eventId);
  assert.equal(result.rosterStatus, "PENDING");
  assert.equal(result.reasonCode, "ROSTER_INCOMPLETE");
  assert.deepEqual(result.deliveries, []);
  f.state.rosterHook = () => { throw new Error("PRIVATE provider credential detail"); };
  result = await f.outbox.expand(event.eventId);
  assert.equal(result.reasonCode, "ROSTER_UNAVAILABLE");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  f.state.rosterHook = () => ({ complete: true, admins: [admin(ADMIN), admin(" " + OTHER)] });
  result = await f.outbox.expand(event.eventId);
  assert.equal(result.reasonCode, "ROSTER_INVALID");
  assert.deepEqual(result.deliveries, []);
  f.state.rosterHook = null; f.state.complete = true;
  result = await f.outbox.expand(event.eventId);
  assert.equal(result.recipientCount, 2);
  assert.equal(result.deliveries.length, 4);
});

test("dispatch defaults off and unreviewed templates block until one fixed reviewed version is available", async t => {
  const off = fixture(t, { dispatchEnabled: false });
  const offEvent = off.enqueue();
  const disabled = await off.outbox.process(offEvent.eventId);
  assert.ok(disabled.deliveries.every(row => row.reasonCode === "DISPATCH_DISABLED"));
  assert.equal(off.state.sends.length, 0);
  const f = fixture(t);
  f.state.templates = { reviewed: false, whatsapp: "unreviewed-v0", email: "unreviewed-v0" };
  const event = f.enqueue();
  let result = await f.outbox.process(event.eventId);
  assert.ok(result.deliveries.every(row => row.reasonCode === "TEMPLATE_UNCONFIGURED"));
  assert.equal(f.state.sends.length, 0);
  f.state.templates = { reviewed: true, whatsapp: "wa-reviewed-v1", email: "email-reviewed-v1" };
  result = await f.outbox.process(event.eventId);
  assert.equal(result.status, "ACCEPTED");
  const versions = result.deliveries.map(row => row.templateVersion);
  const keys = f.state.sends.map(row => row.idempotencyKey);
  f.state.templates = { reviewed: true, whatsapp: "wa-reviewed-v2", email: "email-reviewed-v2" };
  const repeated = await f.outbox.process(event.eventId);
  assert.deepEqual(repeated.deliveries.map(row => row.templateVersion), versions);
  assert.deepEqual(f.state.sends.map(row => row.idempotencyKey), keys);
  assert.equal(f.state.sends.length, 2);
});

test("missing contact, opt-out, unavailable template and bounce remain per-channel exceptions while email proceeds independently", async t => {
  const f = fixture(t);
  f.state.admins = [admin(ADMIN), admin(OTHER), admin("third@outbox.test")];
  f.state.prepareHook = scope => {
    const reason = scope.channel === "whatsapp"
      ? scope.erpUser === ADMIN ? "MISSING_CONTACT" : scope.erpUser === OTHER ? "OPTED_OUT" : "TEMPLATE_UNAVAILABLE"
      : scope.erpUser === OTHER ? "BOUNCED" : null;
    return { verified: true, erpUser: scope.erpUser, channel: scope.channel,
      templateVersion: scope.templateVersion, ready: !reason, ...(reason ? { reasonCode: reason } : {}) };
  };
  const event = f.enqueue();
  const result = await f.outbox.process(event.eventId);
  assert.equal(result.deliveries.length, 6);
  assert.equal(result.counts.BLOCKED, 4);
  assert.equal(result.counts.ACCEPTED, 2);
  assert.deepEqual(new Set(result.deliveries.filter(row => row.status === "BLOCKED").map(row => row.reasonCode)),
    new Set(["MISSING_CONTACT", "OPTED_OUT", "TEMPLATE_UNAVAILABLE", "BOUNCED"]));
  assert.ok(f.state.sends.every(scope => scope.channel === "email"));
  await f.outbox.process(event.eventId);
  assert.equal(f.state.sends.length, 2);
});

test("Admin eligibility is refreshed after contact preparation and unverifiable recipients remain pending", async t => {
  const revoked = fixture(t);
  revoked.state.prepareHook = scope => {
    revoked.state.admins[0].isAdmin = false;
    return { verified: true, erpUser: scope.erpUser, channel: scope.channel,
      templateVersion: scope.templateVersion, ready: true };
  };
  const event = revoked.enqueue();
  const result = await revoked.outbox.process(event.eventId);
  assert.ok(result.deliveries.every(row => row.status === "REVOKED"));
  assert.equal(revoked.state.sends.length, 0);
  const pending = fixture(t);
  pending.state.verifyHook = scope => ({ verified: true, erpUser: OTHER, active: true, isAdmin: true });
  const pendingEvent = pending.enqueue();
  const held = await pending.outbox.process(pendingEvent.eventId);
  assert.ok(held.deliveries.every(row => row.status === "PENDING_VERIFICATION"));
  assert.equal(pending.state.sends.length, 0);
  pending.state.verifyHook = null;
  assert.equal((await pending.outbox.process(pendingEvent.eventId)).status, "ACCEPTED");
});

test("safe status and durable attempt/audit records omit provider addresses, content and credential material", async t => {
  const f = fixture(t);
  f.state.prepareHook = scope => ({ verified: true, erpUser: scope.erpUser, channel: scope.channel,
    templateVersion: scope.templateVersion, ready: true, address: "PRIVATE-CONTACT-ADDRESS",
    secret: "PRIVATE-TRANSPORT-CREDENTIAL", authorizedReference: "PRIVATE-REFERENCE-ONLY" });
  const event = f.enqueue();
  const result = await f.outbox.process(event.eventId);
  const publicJson = JSON.stringify(result);
  assert.doesNotMatch(publicJson, /PRIVATE-|admin@outbox|Private synthetic ticket subject|provider-tcd_/);
  assert.equal(f.outbox.status(event.eventId, { includeRecipientIds: true }).deliveries[0].erpUser, ADMIN);
  assert.equal(f.state.sends[0].routingProof.secret, "PRIVATE-TRANSPORT-CREDENTIAL");
  const durable = ["support_ticket_notification_events", "support_ticket_notification_deliveries",
    "support_ticket_notification_attempts", "support_ticket_notification_audit"]
    .map(table => f.db.prepare("SELECT * FROM " + table).all());
  assert.doesNotMatch(JSON.stringify(durable), /PRIVATE-CONTACT|PRIVATE-TRANSPORT|PRIVATE-REFERENCE/);
  assert.equal(result.counts.ACCEPTED, 2);
  assert.equal(result.deliveries.every(row => row.attempts === 1 && row.firstAttemptMs === 1000), true);
  await f.outbox.process(event.eventId);
  assert.equal(f.state.sends.length, 2);
});

test("lost send response survives restart and waits for exact reconciliation without a blind duplicate", async t => {
  const f = fixture(t, { persistent: true });
  const acceptedRemotely = new Map();
  f.state.sendHook = scope => {
    const proof = accepted(scope);
    acceptedRemotely.set(scope.idempotencyKey, proof);
    if (scope.channel === "whatsapp") throw new Error("PRIVATE lost provider response");
    return proof;
  };
  const event = f.enqueue();
  let result = await f.outbox.process(event.eventId);
  assert.equal(result.counts.UNCERTAIN, 1);
  assert.equal(result.counts.ACCEPTED, 1);
  assert.equal(f.state.sends.length, 2);
  f.restart();
  result = await f.outbox.process(event.eventId);
  assert.equal(result.counts.UNCERTAIN, 1);
  assert.equal(f.state.sends.length, 2);
  f.providers.reconcile = async scope => {
    f.state.reconciliations.push(scope);
    return acceptedRemotely.get(scope.idempotencyKey);
  };
  result = await f.outbox.process(event.eventId);
  assert.equal(result.status, "ACCEPTED");
  assert.equal(f.state.reconciliations.length, 1);
  assert.equal(f.state.sends.length, 2);
  assert.ok(result.deliveries.every(row => row.attempts === 1));
});

test("provider-guaranteed retry preserves the same delivery key and produces one remote message", async t => {
  const f = fixture(t, { providers: { supportsIdempotency: channel => channel === "whatsapp" } });
  const remote = new Map();
  let first = true;
  f.state.sendHook = scope => {
    if (!remote.has(scope.idempotencyKey)) remote.set(scope.idempotencyKey, accepted(scope));
    if (scope.channel === "whatsapp" && first) { first = false; throw new Error("Lost accepted send"); }
    return remote.get(scope.idempotencyKey);
  };
  const event = f.enqueue();
  assert.equal((await f.outbox.process(event.eventId)).counts.UNCERTAIN, 1);
  const result = await f.outbox.process(event.eventId);
  assert.equal(result.status, "ACCEPTED");
  const whatsapp = f.state.sends.filter(scope => scope.channel === "whatsapp");
  assert.equal(whatsapp.length, 2);
  assert.equal(whatsapp[0].idempotencyKey, whatsapp[1].idempotencyKey);
  assert.equal(remote.size, 2);
  assert.equal(result.deliveries.find(row => row.channel === "whatsapp").attempts, 2);
  assert.equal(result.deliveries.find(row => row.channel === "email").attempts, 1);
});

test("concurrent processors respect durable leases and email runs while WhatsApp is still awaiting its provider", { timeout: 10000 }, async t => {
  const f = fixture(t);
  const entered = defer(), release = defer(), email = defer();
  f.state.sendHook = async scope => {
    if (scope.channel === "whatsapp") { entered.resolve(); await release.promise; }
    else email.resolve();
    return accepted(scope);
  };
  const event = f.enqueue();
  const first = f.outbox.process(event.eventId);
  await entered.promise;
  await email.promise;
  const concurrent = await f.make().process(event.eventId);
  assert.equal(f.state.sends.filter(scope => scope.channel === "whatsapp").length, 1);
  assert.equal(f.state.sends.filter(scope => scope.channel === "email").length, 1);
  assert.ok(["PROCESSING", "ACCEPTED"].includes(concurrent.status));
  release.resolve();
  assert.equal((await first).status, "ACCEPTED");
  assert.equal(f.state.sends.length, 2);
});

test("an expired dispatched lease becomes uncertain and a late exact proof records acceptance without resending", { timeout: 10000 }, async t => {
  const f = fixture(t, { leaseMs: 100 });
  const entered = defer(), release = defer(), email = defer();
  f.state.sendHook = async scope => {
    if (scope.channel === "whatsapp") { entered.resolve(); await release.promise; }
    else email.resolve();
    return accepted(scope);
  };
  const event = f.enqueue();
  const first = f.outbox.process(event.eventId);
  await entered.promise; await email.promise;
  f.state.now += 101;
  const recovered = await f.make().process(event.eventId);
  assert.equal(recovered.counts.UNCERTAIN, 1);
  assert.equal(f.state.sends.length, 2);
  release.resolve();
  assert.equal((await first).status, "ACCEPTED");
  assert.equal(f.state.sends.length, 2);
});

test("pending-event limit bounds events without truncating their recipient/channel deliveries", async t => {
  const f = fixture(t);
  f.state.admins = [admin(ADMIN), admin(OTHER), admin("third@outbox.test")];
  const first = f.enqueue();
  f.state.now++;
  const second = f.enqueue({ ticketId: "TICKET-OUTBOX-2", requestId: "request-outbox-0002", taskId: "TASK-OUTBOX-2" });
  const processed = await f.outbox.processPending({ limit: 1 });
  assert.equal(processed.processed, 1);
  assert.equal(processed.events[0].eventId, first.eventId);
  assert.equal(processed.events[0].counts.ACCEPTED, 6);
  assert.equal(f.outbox.status(second.eventId).rosterStatus, "PENDING");
  assert.equal(f.state.sends.length, 6);
  assert.equal((await f.outbox.processPending({ limit: 1 })).events[0].eventId, second.eventId);
  assert.equal(f.state.sends.length, 12);
});

test("trusted delayed receipts promote accepted delivery or bounce and matching repeated acknowledgments are idempotent", async t => {
  const f = fixture(t, { persistent: true });
  const event = f.enqueue();
  assert.equal((await f.outbox.process(event.eventId)).status, "ACCEPTED");
  const whatsapp = f.state.sends.find(scope => scope.channel === "whatsapp");
  const email = f.state.sends.find(scope => scope.channel === "email");
  f.state.now += 100;
  const proof = { ...receiptFor(whatsapp), status: "DELIVERED" };
  let result = f.outbox.recordReceipt(whatsapp.deliveryId, proof);
  assert.equal(result.deliveries.find(row => row.channel === "whatsapp").status, "DELIVERED");
  const audits = f.db.prepare("SELECT count(*) AS n FROM support_ticket_notification_audit").get().n;
  f.outbox.recordReceipt(whatsapp.deliveryId, proof);
  f.outbox.recordReceipt(whatsapp.deliveryId, receiptFor(whatsapp));
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_ticket_notification_audit").get().n, audits);
  result = f.outbox.recordReceipt(email.deliveryId, { ...receiptFor(email), status: "BOUNCED" });
  assert.equal(result.deliveries.find(row => row.channel === "email").status, "BOUNCED");
  assert.equal(result.deliveries.find(row => row.channel === "email").reasonCode, "BOUNCED");
  f.restart();
  result = f.outbox.status(event.eventId);
  assert.equal(result.counts.DELIVERED, 1);
  assert.equal(result.counts.BOUNCED, 1);
  assert.equal(f.state.sends.length, 2);
});

test("receipt callback rejects unsent, cross-site, wrong-user/channel/key/provider and contradictory final proofs without changing state", async t => {
  const f = fixture(t, { dispatchEnabled: false });
  const event = f.enqueue();
  await f.outbox.expand(event.eventId);
  const queued = f.db.prepare("SELECT * FROM support_ticket_notification_deliveries WHERE channel='whatsapp'").get();
  const unsent = { erpSite: SITE, verified: true, erpUser: queued.erp_user, channel: queued.channel,
    idempotencyKey: queued.idempotency_key, providerId: "never-sent", status: "ACCEPTED" };
  assert.throws(() => f.outbox.recordReceipt(queued.delivery_id, unsent), error => error.status === 409);
  f.providers.dispatchEnabled = true;
  await f.outbox.process(event.eventId);
  const scope = f.state.sends.find(row => row.channel === "whatsapp");
  const valid = receiptFor(scope);
  const before = f.outbox.status(event.eventId);
  for (const changed of [
    { erpSite: "https://other-outbox.test" }, { erpUser: OTHER }, { channel: "email" },
    { idempotencyKey: "wrong-key" }, { providerId: "wrong-provider-id" }, { verified: false },
  ]) {
    assert.throws(() => f.outbox.recordReceipt(scope.deliveryId, { ...valid, ...changed }),
      error => [409, 422].includes(error.status));
    assert.deepEqual(f.outbox.status(event.eventId), before);
  }
  const other = createTicketNotificationOutbox({ db: f.db, erpSite: "https://other-outbox.test" });
  assert.throws(() => other.recordReceipt(scope.deliveryId, valid), error => error.status === 404);
  f.outbox.recordReceipt(scope.deliveryId, { ...valid, status: "DELIVERED" });
  assert.throws(() => f.outbox.recordReceipt(scope.deliveryId, { ...valid, status: "BOUNCED" }),
    error => error.status === 409);
  assert.equal(f.outbox.status(event.eventId).deliveries.find(row => row.channel === "whatsapp").status, "DELIVERED");
  assert.equal(f.state.sends.length, 2);
});

const prospectivePolicy = (extra = {}) => ({
  version: 1, application: "support", erpSite: SITE, environment: "PRODUCTION", reviewed: true,
  reviewId: "support-new-ticket-alerts", notBeforeMs: 1000, allowedKinds: ["TICKET_CREATED"],
  channels: ["whatsapp"], ...extra,
});
const ticketIdentity = index => ({
  ticketId: "POLICY-TICKET-" + index, requestId: "policy-request-" + index, taskId: "POLICY-TASK-" + index,
});
const eventSnapshot = (db, eventId) => JSON.stringify({
  event: db.prepare("SELECT * FROM support_ticket_notification_events WHERE event_id=?").get(eventId),
  deliveries: db.prepare("SELECT * FROM support_ticket_notification_deliveries WHERE event_id=? ORDER BY delivery_id").all(eventId),
  attempts: db.prepare("SELECT * FROM support_ticket_notification_attempts WHERE event_id=? ORDER BY attempt_id").all(eventId),
  audit: db.prepare("SELECT * FROM support_ticket_notification_audit WHERE event_id=? ORDER BY id").all(eventId),
});

test("production dispatch fails closed without a reviewed policy while ticket acceptance remains durable", async t => {
  const f = fixture(t, { environment: "PRODUCTION" }), event = f.enqueue();
  const before = eventSnapshot(f.db, event.eventId);
  await assert.rejects(f.outbox.processPending(), error => error.code === "SUPPORT_NOTIFICATION_POLICY_REQUIRED");
  await assert.rejects(f.outbox.process(event.eventId), error => error.code === "SUPPORT_NOTIFICATION_POLICY_REQUIRED");
  // An omitted environment must also be safe; legacy tests opt in to DEV.
  const omitted = createTicketNotificationOutbox({ db: f.db, erpSite: SITE, providers: f.providers, clock: () => f.state.now });
  await assert.rejects(omitted.processPending(), error => error.code === "SUPPORT_NOTIFICATION_POLICY_REQUIRED");
  assert.equal(f.state.sends.length, 0);
  assert.equal(f.state.rosterReads, 0);
  assert.equal(eventSnapshot(f.db, event.eventId), before);
});

test("persisted activation cutoff survives restart and excludes old queued or expanded tickets without changing their evidence", async t => {
  const f = fixture(t, { persistent: true, environment: "PRODUCTION",
    dispatchPolicy: prospectivePolicy({ notBeforeMs: 2000 }) });
  const oldPending = f.enqueue(ticketIdentity("old-pending"));
  const oldExpanded = f.enqueue(ticketIdentity("old-expanded"));
  await f.outbox.expand(oldExpanded.eventId);
  const pendingBefore = eventSnapshot(f.db, oldPending.eventId);
  const expandedBefore = eventSnapshot(f.db, oldExpanded.eventId);
  f.state.now = 2000;
  const eligible = f.enqueue(ticketIdentity("at-cutoff"));
  await f.outbox.processPending({ channels: ["whatsapp"] });
  assert.equal(f.state.sends.length, 1);
  assert.equal(f.state.sends[0].eventId, eligible.eventId);
  f.state.now = 2500;
  const persisted = f.enqueue(ticketIdentity("before-restart"));
  f.restart(); f.state.now = 9000;
  await f.outbox.processPending({ channels: ["whatsapp"] });
  assert.equal(f.state.sends.length, 2);
  assert.equal(f.state.sends[1].eventId, persisted.eventId);
  assert.equal((await f.outbox.process(oldPending.eventId)).reasonCode, "BEFORE_ACTIVATION");
  assert.equal(eventSnapshot(f.db, oldPending.eventId), pendingBefore);
  assert.equal(eventSnapshot(f.db, oldExpanded.eventId), expandedBefore);
});

test("more than two batches deliver WhatsApp while an unconfigured email lane stays untouched and cannot starve new tickets", async t => {
  const f = fixture(t, { environment: "PRODUCTION", dispatchPolicy: prospectivePolicy() });
  f.state.templates = { reviewed: true, whatsapp: "ticket_created_wa_v1" };
  for (let i = 0; i < 45; i++) f.enqueue(ticketIdentity(i));
  const processed = [];
  for (let i = 0; i < 3; i++) processed.push((await f.outbox.processPending({ limit: 20, channels: ["whatsapp"] })).processed);
  assert.deepEqual(processed, [20, 20, 5]);
  assert.equal(f.state.sends.length, 45);
  assert.equal(new Set(f.state.sends.map(row => row.eventId)).size, 45);
  assert.ok(f.state.sends.every(row => row.channel === "whatsapp"));
  assert.equal((await f.outbox.processPending({ limit: 20, channels: ["whatsapp"] })).processed, 0);
  const mail = f.db.prepare("SELECT status,reason_code,attempt_count FROM support_ticket_notification_deliveries WHERE channel='email'").all();
  assert.equal(mail.length, 45);
  assert.ok(mail.every(row => row.status === "BLOCKED" && row.reason_code === "TEMPLATE_UNCONFIGURED" && row.attempt_count === 0));
});

test("durable fair ordering rotates permanently blocked contacts so later tickets receive an attempt within a bounded batch", async t => {
  const f = fixture(t, { environment: "PRODUCTION", dispatchPolicy: prospectivePolicy() });
  f.state.admins = [admin(ADMIN), admin(OTHER)];
  f.state.prepareHook = scope => ({ verified: true, erpUser: scope.erpUser, channel: scope.channel,
    templateVersion: scope.templateVersion, ready: scope.erpUser === OTHER, reasonCode: "MISSING_CONTACT" });
  for (let i = 0; i < 30; i++) f.enqueue(ticketIdentity("blocked-" + i));
  await f.outbox.processPending({ limit: 20 });
  await f.outbox.processPending({ limit: 20 });
  assert.equal(f.state.sends.length, 30);
  f.state.now = 4000;
  const recent = f.enqueue(ticketIdentity("recent"));
  await f.outbox.processPending({ limit: 20 });
  await f.outbox.processPending({ limit: 20 });
  assert.equal(f.state.sends.filter(row => row.eventId === recent.eventId && row.erpUser === OTHER).length, 1);
  assert.ok(f.state.sends.every(row => row.erpUser === OTHER));
  const blocked = f.db.prepare("SELECT status,reason_code,attempt_count FROM support_ticket_notification_deliveries WHERE erp_user=? AND channel='whatsapp'").all(ADMIN);
  assert.equal(blocked.length, 31);
  assert.ok(blocked.every(row => row.status === "BLOCKED" && row.reason_code === "MISSING_CONTACT" && row.attempt_count === 0));
});

test("prospective WhatsApp retries preserve uncertain sends across restarts without a second provider call", async t => {
  const f = fixture(t, { persistent: true, environment: "PRODUCTION", dispatchPolicy: prospectivePolicy() });
  f.state.sendHook = () => { throw new Error("Synthetic provider response lost after dispatch"); };
  f.providers.reconcile = async scope => { f.state.reconciliations.push(scope); return null; };
  const event = f.enqueue();
  await f.outbox.processPending();
  assert.equal(f.state.sends.length, 1);
  f.restart(); f.state.now += 3000;
  await f.outbox.processPending(); await f.outbox.processPending();
  assert.equal(f.state.sends.length, 1);
  assert.equal(f.state.reconciliations.length, 2);
  const row = f.outbox.status(event.eventId).deliveries.find(row => row.channel === "whatsapp");
  assert.equal(row.status, "UNCERTAIN"); assert.equal(row.attempts, 1);
});

test("active channels only narrow the reviewed scope and policy changes cannot reopen a running outbox", async t => {
  let policy = prospectivePolicy();
  const f = fixture(t, { environment: "PRODUCTION", dispatchPolicy: () => policy });
  const event = f.enqueue(), before = eventSnapshot(f.db, event.eventId);
  await assert.rejects(f.outbox.processPending({ channels: ["email"] }), /subset/);
  assert.equal((await f.outbox.processPending({ channels: [] })).processed, 0);
  assert.equal(eventSnapshot(f.db, event.eventId), before);
  await f.outbox.processPending({ channels: ["whatsapp"] });
  assert.equal(f.state.sends.length, 1);
  policy = { ...policy, notBeforeMs: 1 };
  await assert.rejects(f.outbox.processPending(), error => error.code === "SUPPORT_NOTIFICATION_POLICY_CHANGED");
  assert.equal(f.state.sends.length, 1);
});

test("activation does not replay or relabel historical uncertain delivery evidence", async t => {
  const f = fixture(t);
  f.state.templates = { reviewed: true, whatsapp: "ticket_created_wa_v1" };
  f.state.sendHook = () => { throw new Error("Synthetic earlier response lost"); };
  const old = f.enqueue(ticketIdentity("historical-uncertain"));
  await f.outbox.process(old.eventId);
  const before = eventSnapshot(f.db, old.eventId);
  assert.equal(f.state.sends.length, 1);
  const activated = createTicketNotificationOutbox({ db: f.db, erpSite: SITE, environment: "PRODUCTION",
    dispatchPolicy: prospectivePolicy({ notBeforeMs: 2000 }), providers: f.providers, clock: () => f.state.now });
  f.state.now = 3000; f.state.sendHook = scope => accepted(scope);
  const current = activated.enqueueTicketCreated(payload(ticketIdentity("current")));
  await activated.processPending();
  assert.equal(f.state.sends.length, 2);
  assert.equal(f.state.sends[1].eventId, current.eventId);
  assert.equal(eventSnapshot(f.db, old.eventId), before);
});
