import { randomUUID } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";
import { validateSupportNotificationDispatchPolicy } from "./support-notification-dispatch-policy.js";

const fail = (message, code = "SUPPORT_MESSAGING_WORKER_UNAVAILABLE") =>
  Object.assign(new Error(message), { code, status: 503 });
const id = value => typeof value === "string" && value.length > 0 && value.length <= 300 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);

/**
 * One explicitly started Support worker. Construction does not schedule, send,
 * consume an inbox, change a lease, or acquire another application's ownership.
 * stop() prevents the next lane/cycle; the admitted lane drains without an
 * ambiguous retry or an aborted native mutation.
 */
export function createSupportMessagingWorker({
  db, erpSite, environment = "DEV", messaging, service,
  configuration = () => messaging?.workerConfiguration?.(),
  beginWork, endWork, clock = Date.now,
} = {}) {
  if (!db || normalizeErpSite(erpSite) !== erpSite || !["DEV", "PRODUCTION"].includes(environment) ||
      !messaging || !service || typeof configuration !== "function" || typeof beginWork !== "function" ||
      typeof endWork !== "function" || typeof clock !== "function")
    throw fail("The existing store, runtime drain hooks and exact Support scope are required.");
  let desired = false, stopping = false, running = false, timer = null, heartbeat = null;
  let activeToken = null, leaseLost = false, installedSchema = false;
  let lastCycle = null, lastError = null, configuredWorkerId = null, policyFingerprint;
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw fail("Invalid worker clock.");
    return value;
  };
  function readConfiguration() {
    const config = configuration();
    if (!config || config.enabled !== true && config.configuredEnabled !== true) return { enabled: false, configuredEnabled: false };
    if (config.application !== "support" || config.erpSite !== erpSite || config.environment !== environment ||
        config.reviewed !== true || config.ownershipReviewed !== true || !id(config.workerId) ||
        !Number.isFinite(Date.parse(config.expiresAt)) || Date.parse(config.expiresAt) <= now() ||
        !Number.isFinite(Date.parse(config.configurationExpiresAt)) || Date.parse(config.configurationExpiresAt) <= now() ||
        !Number.isInteger(config.intervalMs) || config.intervalMs < 1000 || config.intervalMs > 300000 ||
        !Number.isInteger(config.leaseMs) || config.leaseMs < 30000 || config.leaseMs > 900000 ||
        config.batchSize !== undefined && (!Number.isInteger(config.batchSize) || config.batchSize < 1 || config.batchSize > 1000))
      throw fail("The enabled worker configuration or exclusive consumer review is invalid.");
    if (configuredWorkerId && configuredWorkerId !== config.workerId)
      throw fail("Live worker ownership cannot be changed in place.", "SUPPORT_MESSAGING_WORKER_OWNER_CHANGED");
    const dispatchPolicy = validateSupportNotificationDispatchPolicy(config.dispatchPolicy, { erpSite, environment });
    const fingerprint = JSON.stringify(dispatchPolicy);
    if (policyFingerprint !== undefined && policyFingerprint !== fingerprint)
      throw fail("Notification activation scope cannot change in a running worker.", "SUPPORT_NOTIFICATION_POLICY_CHANGED");
    policyFingerprint = fingerprint;
    configuredWorkerId = config.workerId;
    return { ...config, dispatchPolicy, configuredEnabled: true };
  }
  function schema() {
    if (installedSchema) return;
    db.exec("CREATE TABLE IF NOT EXISTS support_messaging_worker_ownership(" +
      "erp_site TEXT PRIMARY KEY,worker_id TEXT NOT NULL,lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,updated_ms INTEGER NOT NULL);" +
      "CREATE TRIGGER IF NOT EXISTS support_messaging_worker_owner_immutable BEFORE UPDATE ON support_messaging_worker_ownership " +
      "WHEN OLD.erp_site!=NEW.erp_site OR OLD.worker_id!=NEW.worker_id " +
      "BEGIN SELECT RAISE(ABORT,'Reviewed messaging worker owner cannot change implicitly'); END;");
    installedSchema = true;
  }
  function claim(config) {
    schema();
    db.prepare("INSERT OR IGNORE INTO support_messaging_worker_ownership(erp_site,worker_id,updated_ms) VALUES(?,?,?)")
      .run(erpSite, config.workerId, now());
    const owner = db.prepare("SELECT * FROM support_messaging_worker_ownership WHERE erp_site=?").get(erpSite);
    if (owner.worker_id !== config.workerId)
      throw fail("Another reviewed worker owns this Support ledger.", "SUPPORT_MESSAGING_WORKER_OWNER_CONFLICT");
    const token = randomUUID(), stamp = now();
    const result = db.prepare("UPDATE support_messaging_worker_ownership SET lease_token=?,lease_until=?,updated_ms=? WHERE erp_site=? AND worker_id=? AND lease_until<=?")
      .run(token, stamp + config.leaseMs, stamp, erpSite, config.workerId, stamp);
    return result.changes === 1 ? token : null;
  }
  function ownsLease() {
    if (!activeToken || leaseLost) return false;
    const row = db.prepare("SELECT lease_token,lease_until FROM support_messaging_worker_ownership WHERE erp_site=?").get(erpSite);
    return row?.lease_token === activeToken && row.lease_until > now();
  }
  function schedule(delay) {
    if (!desired || stopping || running || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void runOnce().catch(() => { lastError = "SUPPORT_MESSAGING_WORKER_UNAVAILABLE"; });
    }, delay);
    timer.unref?.();
  }
  async function runOnce() {
    if (running) return Object.freeze({ state: "BUSY" });
    if (stopping) return Object.freeze({ state: "STOPPED" });
    let config;
    try { config = readConfiguration(); }
    catch (error) {
      desired = false; lastError = error.code || "SUPPORT_MESSAGING_WORKER_UNAVAILABLE"; throw error;
    }
    if (!config.enabled) {
      if (config.configuredEnabled) schedule(config.intervalMs);
      return Object.freeze({ state: config.configuredEnabled ? "PAUSED" : "DISABLED" });
    }
    if (beginWork() !== true) return Object.freeze({ state: "DRAINING" });
    running = true;
    const results = [], startedMs = now();
    let state = "COMPLETE";
    try {
      activeToken = claim(config);
      if (!activeToken) { state = "BUSY"; return Object.freeze({ state }); }
      leaseLost = false;
      heartbeat = setInterval(() => {
        try {
          const current = readConfiguration();
          // Even a paused/stopping worker retains its lease while its already
          // admitted lane drains. It never starts the next lane in that state.
          const leaseMs = current.leaseMs || config.leaseMs;
          const stamp = now();
          const renewed = db.prepare("UPDATE support_messaging_worker_ownership SET lease_until=?,updated_ms=? WHERE erp_site=? AND worker_id=? AND lease_token=? AND lease_until>?")
            .run(stamp + leaseMs, stamp, erpSite, config.workerId, activeToken, stamp);
          if (renewed.changes !== 1) leaseLost = true;
        } catch { leaseLost = true; }
      }, Math.max(1000, Math.floor(config.leaseMs / 3)));
      heartbeat.unref?.();
      const limit = config.batchSize || 20;
      const lane = async (name, operation, channel = null) => {
        // The initial reviewed activation authorizes prospective Admin ticket
        // alerts only. Do not flush old replies, ACKs or assignment notices.
        if (config.dispatchPolicy && name !== "ticket-notifications") {
          results.push({ lane: name, state: "POLICY_DISABLED" }); return;
        }
        if (typeof operation !== "function") { results.push({ lane: name, state: "UNCONFIGURED" }); return; }
        if (stopping || !ownsLease()) { state = "QUIESCED"; return; }
        let current, capabilities;
        try {
          current = readConfiguration();
          if (!current.enabled) { state = "PAUSED"; return; }
          capabilities = messaging.configuration();
          if (channel && capabilities.channels?.[channel]?.enabled !== true) {
            results.push({ lane: name, state: "PAUSED_OR_UNCONFIGURED" }); return;
          }
          if (current.dispatchPolicy && name === "ticket-notifications" &&
              !current.dispatchPolicy.channels.some(value =>
                capabilities.channels?.[value]?.configured === true && capabilities.channels?.[value]?.enabled === true)) {
            results.push({ lane: name, state: "PAUSED_OR_UNCONFIGURED" }); return;
          }
        } catch { state = "CONFIGURATION_EXPIRED"; return; }
        try {
          const result = await operation(capabilities);
          results.push({ lane: name, state: "PROCESSED", processed: result?.processed ?? null });
        } catch (error) {
          results.push({ lane: name, state: "PENDING", code: /^SUPPORT_[A-Z0-9_]+$/.test(error?.code || "")
            ? error.code : "SUPPORT_MESSAGING_LANE_PENDING" });
        }
      };
      await lane("ticket-notifications", typeof service.processTicketNotifications === "function"
        ? capabilities => service.processTicketNotifications(config.dispatchPolicy ? {
          limit, channels: config.dispatchPolicy.channels.filter(channel =>
            capabilities.channels?.[channel]?.configured === true && capabilities.channels?.[channel]?.enabled === true),
        } : { limit }) : null);
      await lane("ticket-alert-correlation", typeof service.bindTicketCreatedMessageReceipt === "function"
        ? () => messaging.bindPendingTicketAlerts(service.bindTicketCreatedMessageReceipt, { limit }) : null);
      await lane("whatsapp-replies", typeof service.receiveSupportRelayWhatsApp === "function"
        ? capabilities => capabilities.relayInboxConfigured
          ? messaging.pollWhatsAppReplies(service.receiveSupportRelayWhatsApp, { limit }) : { processed: 0 } : null, "whatsapp");
      await lane("email-replies", typeof service.runSupportEmailInbox === "function"
        ? capabilities => capabilities.inboxConfigured && capabilities.emailIngressConfigured
          ? service.runSupportEmailInbox({ pageSize: Math.min(limit, 100), maxPages: 1 }) : { processed: 0 } : null, "email");
      await lane("pending-replies", typeof service.processSupportReplies === "function"
        ? () => service.processSupportReplies({ limit }) : null);
      await lane("assignment-notifications", typeof service.processSupportAssignmentNotifications === "function"
        ? () => service.processSupportAssignmentNotifications({ limit }) : null);
      await lane("reply-and-assignee-deliveries", typeof service.processSupportMessageDeliveries === "function"
        ? () => service.processSupportMessageDeliveries({ limit }) : null);
      if (results.some(result => result.state === "PENDING") && state === "COMPLETE") state = "PARTIAL";
      lastError = state === "PARTIAL" ? "SUPPORT_MESSAGING_LANE_PENDING" : null;
      lastCycle = Object.freeze({ state, startedMs, finishedMs: now(), results: Object.freeze(results) });
      return lastCycle;
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = null;
      if (activeToken) {
        try { db.prepare("UPDATE support_messaging_worker_ownership SET lease_token=NULL,lease_until=0,updated_ms=? WHERE erp_site=? AND worker_id=? AND lease_token=?")
          .run(now(), erpSite, config.workerId, activeToken); }
        catch { lastError = "SUPPORT_MESSAGING_WORKER_RELEASE_PENDING"; }
      }
      activeToken = null; running = false;
      endWork();
      if (desired && !stopping) schedule(config.intervalMs);
    }
  }
  function start() {
    const config = readConfiguration();
    if (!config.configuredEnabled) return Object.freeze({ state: "DISABLED" });
    stopping = false; desired = true;
    schedule(config.enabled ? 0 : config.intervalMs);
    return Object.freeze({ state: config.enabled ? "SCHEDULED" : "PAUSED" });
  }
  function stop() {
    stopping = true; desired = false;
    if (timer) clearTimeout(timer);
    timer = null;
    return Object.freeze({ state: running ? "DRAINING" : "STOPPED" });
  }
  return Object.freeze({ start, stop, runOnce,
    status: () => Object.freeze({ application: "support", erpSite, environment, running,
      scheduled: Boolean(timer), stopped: stopping, leaseLost, lastError, lastCycle }) });
}
