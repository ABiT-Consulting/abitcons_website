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
