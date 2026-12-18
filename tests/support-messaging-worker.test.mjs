import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSupportMessagingWorker } from "../server/support-messaging-worker.js";
import { validateSupportNotificationDispatchPolicy } from "../server/support-notification-dispatch-policy.js";

const SITE = "https://messaging-worker-erp.test";
const NOW = Date.UTC(2026, 11, 4, 8);
const policy = (extra = {}) => ({
  version: 1, application: "support", erpSite: SITE, environment: "PRODUCTION",
  reviewed: true, reviewId: "support-ticket-only-activation", notBeforeMs: NOW,
  allowedKinds: ["TICKET_CREATED"], channels: ["whatsapp"], ...extra,
});
function fixture(t, { environment = "PRODUCTION", dispatchPolicy = policy() } = {}) {
  const db = new DatabaseSync(":memory:");
  const state = {
    now: NOW, begin: 0, end: 0, calls: [],
    capabilities: { channels: {
      whatsapp: { configured: true, enabled: true },
      email: { configured: true, enabled: true },
    }, relayInboxConfigured: true, inboxConfigured: true, emailIngressConfigured: true },
    config: {
      application: "support", erpSite: SITE, environment, enabled: true, configuredEnabled: true,
      reviewed: true, ownershipReviewed: true, workerId: "reviewed-support-ticket-worker",
      expiresAt: new Date(NOW + 3600000).toISOString(),
      configurationExpiresAt: new Date(NOW + 3600000).toISOString(),
      intervalMs: 1000, leaseMs: 30000, batchSize: 20, dispatchPolicy,
    },
  };
  const record = (lane, options) => { state.calls.push({ lane, options }); return { processed: 1 }; };
  const messaging = {
    configuration: () => structuredClone(state.capabilities),
    bindPendingTicketAlerts: async (_handler, options) => record("ticket-alert-correlation", options),
    pollWhatsAppReplies: async (_handler, options) => record("whatsapp-replies", options),
  };
  const service = {
    processTicketNotifications: async options => record("ticket-notifications", options),
    bindTicketCreatedMessageReceipt: () => {},
    receiveSupportRelayWhatsApp: () => {},
    runSupportEmailInbox: async options => record("email-replies", options),
    processSupportReplies: async options => record("pending-replies", options),
    processSupportAssignmentNotifications: async options => record("assignment-notifications", options),
    processSupportMessageDeliveries: async options => record("reply-and-assignee-deliveries", options),
  };
  const workers = [];
  const make = () => {
    const worker = createSupportMessagingWorker({
      db, erpSite: SITE, environment, messaging, service,
      configuration: () => state.config, clock: () => state.now,
      beginWork: () => { state.begin++; return true; }, endWork: () => { state.end++; },
    });
    workers.push(worker); return worker;
  };
  const worker = make();
  t.after(() => { workers.forEach(value => value.stop()); db.close(); });
  return { db, state, messaging, service, worker, make };
}

test("dispatch policy is a frozen exact runtime scope with a persisted activation boundary", () => {
  const input = policy({ channels: ["email", "whatsapp"] });
  const validated = validateSupportNotificationDispatchPolicy(input, { erpSite: SITE, environment: "PRODUCTION" });
  assert.deepEqual(validated.channels, ["whatsapp", "email"]);
  assert.equal(validated.notBeforeMs, NOW);
  assert.ok(Object.isFrozen(validated));
  assert.ok(Object.isFrozen(validated.channels));
  assert.ok(Object.isFrozen(validated.allowedKinds));
  input.channels.length = 0; input.notBeforeMs = 1;
  assert.deepEqual(validated.channels, ["whatsapp", "email"]);
  assert.equal(validated.notBeforeMs, NOW);
  assert.equal(validateSupportNotificationDispatchPolicy(null, { erpSite: SITE, environment: "DEV" }), null);
  assert.throws(() => validateSupportNotificationDispatchPolicy(null,
    { erpSite: SITE, environment: "PRODUCTION", required: false }),
  error => error.code === "SUPPORT_NOTIFICATION_POLICY_REQUIRED");
});

test("policy rejects non-ticket lanes, mismatched scope and unreviewed or malformed activation values", () => {
  const invalid = [
    { allowedKinds: ["ASSIGNMENT"] }, { allowedKinds: ["TICKET_CREATED", "ACK"] },
    { environment: "DEV" }, { erpSite: "https://another-erp.test" },
    { application: "hafilat" }, { reviewed: false }, { reviewId: "" },
    { reviewId: "review\ninvalid" }, { notBeforeMs: 0 }, { notBeforeMs: 1.5 },
    { notBeforeMs: 8640000000000001 }, { channels: [] },
    { channels: ["whatsapp", "whatsapp"] }, { channels: ["sms"] },
    { allowBacklog: true },
  ];
  for (const extra of invalid) {
    assert.throws(() => validateSupportNotificationDispatchPolicy(policy(extra),
      { erpSite: SITE, environment: "PRODUCTION" }),
    error => error.code === "SUPPORT_NOTIFICATION_POLICY_INVALID", JSON.stringify(extra));
  }
});

test("enabled production worker fails closed without policy before creating ownership or admitting work", async t => {
  const f = fixture(t, { dispatchPolicy: null });
  await assert.rejects(f.worker.runOnce(), error => error.code === "SUPPORT_NOTIFICATION_POLICY_REQUIRED");
  assert.throws(() => f.worker.start(), error => error.code === "SUPPORT_NOTIFICATION_POLICY_REQUIRED");
  assert.equal(f.state.begin, 0);
  assert.deepEqual(f.state.calls, []);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='support_messaging_worker_ownership'").get().n, 0);
  assert.equal(f.worker.status().scheduled, false);
});

test("ticket-only activation holds every historical reply, ACK and assignment lane even when their channels are configured", async t => {
  const f = fixture(t);
  const result = await f.worker.runOnce();
  assert.equal(result.state, "COMPLETE");
  assert.deepEqual(f.state.calls, [{ lane: "ticket-notifications", options: { limit: 20, channels: ["whatsapp"] } }]);
  assert.equal(result.results.length, 7);
  assert.deepEqual(result.results.slice(1).map(value => value.state), Array(6).fill("POLICY_DISABLED"));
  assert.equal(f.state.begin, 1); assert.equal(f.state.end, 1);
  const owner = f.db.prepare("SELECT * FROM support_messaging_worker_ownership WHERE erp_site=?").get(SITE);
  assert.equal(owner.worker_id, "reviewed-support-ticket-worker");
  assert.equal(owner.lease_token, null); assert.equal(owner.lease_until, 0);
});

test("paused or unconfigured approved WhatsApp cannot fall through to enabled unapproved email or consume a ticket batch", async t => {
  const f = fixture(t);
  for (const whatsapp of [{ configured: true, enabled: false }, { configured: false, enabled: true }]) {
    f.state.capabilities.channels.whatsapp = whatsapp;
    const result = await f.worker.runOnce();
    assert.equal(result.results[0].state, "PAUSED_OR_UNCONFIGURED");
    assert.deepEqual(f.state.calls, []);
    assert.ok(result.results.slice(1).every(value => value.state === "POLICY_DISABLED"));
  }
  assert.equal(f.state.begin, 2); assert.equal(f.state.end, 2);
});

test("configured channel switches can narrow both approved lanes without changing the fixed dispatch policy", async t => {
  const f = fixture(t, { dispatchPolicy: policy({ channels: ["whatsapp", "email"] }) });
  f.state.capabilities.channels.email.enabled = false;
  await f.worker.runOnce();
  assert.deepEqual(f.state.calls[0].options.channels, ["whatsapp"]);
  f.state.capabilities.channels.whatsapp.enabled = false;
  f.state.capabilities.channels.email.enabled = true;
  f.state.now += 1000;
  await f.worker.runOnce();
  assert.deepEqual(f.state.calls[1].options.channels, ["email"]);
  assert.equal(f.state.config.dispatchPolicy.notBeforeMs, NOW);
  f.state.config.enabled = false;
  assert.equal((await f.worker.runOnce()).state, "PAUSED");
  assert.equal(f.state.calls.length, 2);
});

test("live policy mutation is rejected while a restarted worker reuses the same persisted cutoff and ownership", async t => {
  const f = fixture(t);
  await f.worker.runOnce();
  f.state.config.dispatchPolicy = policy({ notBeforeMs: NOW - 1 });
  await assert.rejects(f.worker.runOnce(), error => error.code === "SUPPORT_NOTIFICATION_POLICY_CHANGED");
  assert.equal(f.state.calls.length, 1);
  assert.equal(f.state.begin, 1);
  f.worker.stop();
  f.state.config.dispatchPolicy = policy();
  f.state.now += 60000;
  const restarted = f.make();
  await restarted.runOnce();
  assert.equal(f.state.calls.length, 2);
  assert.equal(f.state.config.dispatchPolicy.notBeforeMs, NOW);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_messaging_worker_ownership").get().n, 1);
});

test("explicit legacy DEV fixtures retain their original seven lanes without requiring production activation", async t => {
  const f = fixture(t, { environment: "DEV", dispatchPolicy: null });
  const result = await f.worker.runOnce();
  assert.equal(result.state, "COMPLETE");
  assert.deepEqual(f.state.calls.map(value => value.lane), [
    "ticket-notifications", "ticket-alert-correlation", "whatsapp-replies", "email-replies",
    "pending-replies", "assignment-notifications", "reply-and-assignee-deliveries",
  ]);
  assert.deepEqual(f.state.calls[0].options, { limit: 20 });
  assert.ok(result.results.every(value => value.state === "PROCESSED"));
});

test("an uncertain ticket lane failure does not unlock the held reply lanes and releases worker ownership", async t => {
  const f = fixture(t);
  f.service.processTicketNotifications = async () => {
    f.state.calls.push({ lane: "ticket-notifications" });
    throw Object.assign(new Error("Synthetic uncertain transport outcome"), { code: "SUPPORT_NOTIFICATION_UNCERTAIN" });
  };
  const result = await f.worker.runOnce();
  assert.equal(result.state, "PARTIAL");
  assert.equal(result.results[0].code, "SUPPORT_NOTIFICATION_UNCERTAIN");
  assert.equal(f.state.calls.length, 1);
  assert.ok(result.results.slice(1).every(value => value.state === "POLICY_DISABLED"));
  assert.equal(f.state.end, 1);
  assert.equal(f.db.prepare("SELECT lease_token FROM support_messaging_worker_ownership WHERE erp_site=?").get(SITE).lease_token, null);
});
