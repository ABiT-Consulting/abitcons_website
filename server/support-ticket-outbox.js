import { createHash, randomUUID } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";
import { validateSupportNotificationDispatchPolicy } from "./support-notification-dispatch-policy.js";

const CHANNELS = Object.freeze(["whatsapp", "email"]);
const FINISHED = new Set(["ACCEPTED", "DELIVERED", "BOUNCED", "REVOKED"]);
const PRIORITIES = new Set(["Low", "Medium", "High", "Urgent"]);
const PREPARATION_REASONS = new Set(["MISSING_CONTACT", "OPTED_OUT", "TEMPLATE_UNAVAILABLE",
  "BOUNCED", "CONTACT_UNVERIFIED", "CHANNEL_DISABLED", "PROVIDER_UNAVAILABLE", "CONFIG_UNVERIFIED"]);
const EVENT_KEYS = new Set(["ticketId", "requestId", "taskId", "origin", "customer", "company",
  "projectId", "subject", "priority", "actor"]);
let transactionId = 0;
const failure = (message, status = 422) => Object.assign(new Error(message), { status });
const canonical = (value, label, max = 140) => {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) throw failure("Invalid " + label + ".");
  return value;
};
const principal = value => {
  canonical(value, "ERP principal");
  if (value.toLowerCase() === "guest") throw failure("Guest cannot receive Support administration alerts.");
  return value;
};
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const version = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,100}$/.test(value) ? value : null;
const immutable = value => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(immutable);
    Object.freeze(value);
  }
  return value;
};
function atomic(db, action) {
  const name = "support_ticket_outbox_" + (++transactionId);
  db.exec("SAVEPOINT " + name);
  try {
    const result = action();
    db.exec("RELEASE SAVEPOINT " + name);
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT " + name);
    db.exec("RELEASE SAVEPOINT " + name);
    throw error;
  }
}
function ticketPayload(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !EVENT_KEYS.has(key))) throw failure("Unsupported TicketCreated payload.");
  if (input.origin !== "CLIENT_TICKET") throw failure("Only verified Client intake can emit TicketCreated.");
  if (!PRIORITIES.has(input.priority)) throw failure("Invalid ticket priority.");
  return immutable({
    ticketId: canonical(input.ticketId, "ticket ID"), requestId: canonical(input.requestId, "request ID"),
    taskId: canonical(input.taskId, "ERP Task ID"), origin: "CLIENT_TICKET",
    customer: canonical(input.customer, "Customer"), company: canonical(input.company, "Company"),
    projectId: canonical(input.projectId, "ERP Project ID"), subject: canonical(input.subject, "ticket subject", 180),
    priority: input.priority, actor: principal(input.actor),
  });
}

/**
 * Candidate persistence/orchestration only. Trusted providers resolve current
 * ERP identities and approved transport references; no transport is installed
 * here. Dispatch is OFF unless the server-injected provider explicitly enables it.
 */
export function createTicketNotificationOutbox({
  db, erpSite: configuredSite, providers = {}, clock = Date.now, leaseMs = 120000,
  environment = "PRODUCTION", dispatchPolicy = null,
} = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (!db || !providers || typeof providers !== "object" || typeof clock !== "function" ||
      !Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > 900000 ||
      !["DEV", "PRODUCTION"].includes(environment) ||
      dispatchPolicy !== null && typeof dispatchPolicy !== "function" &&
        (typeof dispatchPolicy !== "object" || Array.isArray(dispatchPolicy))) {
    throw failure("Invalid notification outbox configuration.");
  }
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw failure("Invalid outbox server clock.", 503);
    return value;
  };
  let policyFingerprint;
  const dispatchSelection = selectedChannels => {
    const policy = validateSupportNotificationDispatchPolicy(
      typeof dispatchPolicy === "function" ? dispatchPolicy() : dispatchPolicy, { erpSite, environment });
    const fingerprint = digest(policy);
    if (policyFingerprint !== undefined && policyFingerprint !== fingerprint)
      throw Object.assign(failure("Notification activation policy changed; reload its reviewed configuration.", 503),
        { code: "SUPPORT_NOTIFICATION_POLICY_CHANGED" });
    policyFingerprint = fingerprint;
    const approved = policy?.channels || CHANNELS;
    const channels = selectedChannels === undefined ? approved : selectedChannels;
    if (!Array.isArray(channels) || channels.length > CHANNELS.length ||
        new Set(channels).size !== channels.length ||
        channels.some(channel => !approved.includes(channel)))
      throw failure("Active notification channels must be a subset of the reviewed policy.");
    return { policy, channels: CHANNELS.filter(channel => channels.includes(channel)) };
  };
  const isInDispatchScope = (event, selection) =>
    Boolean(event && selection.channels.length && event.created_ms >= (selection.policy?.notBeforeMs || 0));
  atomic(db, () => {
    db.exec([
      "CREATE TABLE IF NOT EXISTS support_ticket_outbox_schema (singleton INTEGER PRIMARY KEY CHECK(singleton=1),version INTEGER NOT NULL);",
      "INSERT OR IGNORE INTO support_ticket_outbox_schema(singleton,version) VALUES(1,1);",
    ].join("\n"));
    if (db.prepare("SELECT version FROM support_ticket_outbox_schema WHERE singleton=1").get()?.version !== 1) {
      throw failure("Unsupported notification outbox schema; reviewed migration required.", 503);
    }
    db.exec([
      "CREATE TABLE IF NOT EXISTS support_ticket_notification_events (",
      " erp_site TEXT NOT NULL,event_id TEXT NOT NULL,ticket_id TEXT NOT NULL,request_id TEXT NOT NULL,task_id TEXT NOT NULL,",
      " payload_hash TEXT NOT NULL,payload_json TEXT NOT NULL,",
      " roster_status TEXT NOT NULL CHECK(roster_status IN ('PENDING','EXPANDING','EXPANDED')),",
      " roster_count INTEGER,roster_verified_ms INTEGER,reason_code TEXT,lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,",
      " created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),",
      " PRIMARY KEY(erp_site,event_id),UNIQUE(erp_site,ticket_id),UNIQUE(erp_site,task_id));",
      "CREATE TABLE IF NOT EXISTS support_ticket_notification_deliveries (",
      " erp_site TEXT NOT NULL,delivery_id TEXT NOT NULL,event_id TEXT NOT NULL,erp_user TEXT NOT NULL,",
      " channel TEXT NOT NULL CHECK(channel IN ('whatsapp','email')),template_version TEXT,idempotency_key TEXT,",
      " status TEXT NOT NULL CHECK(status IN ('QUEUED','BLOCKED','VERIFYING','PENDING_VERIFICATION','DISPATCHING','UNCERTAIN','REVOKED','ACCEPTED','DELIVERED','BOUNCED')),",
      " reason_code TEXT,attempt_count INTEGER NOT NULL DEFAULT 0,provider_id TEXT,receipt_conflict INTEGER NOT NULL DEFAULT 0 CHECK(receipt_conflict IN (0,1)),",
      " first_attempt_ms INTEGER,accepted_ms INTEGER,delivered_ms INTEGER,",
      " lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,",
      " revision INTEGER NOT NULL CHECK(revision>0),PRIMARY KEY(erp_site,delivery_id),",
      " UNIQUE(erp_site,event_id,erp_user,channel),UNIQUE(erp_site,event_id,erp_user,channel,template_version));",
      "CREATE INDEX IF NOT EXISTS idx_support_ticket_deliveries ON support_ticket_notification_deliveries(erp_site,event_id,channel,status);",
      "CREATE TABLE IF NOT EXISTS support_ticket_notification_attempts (",
      " erp_site TEXT NOT NULL,attempt_id TEXT NOT NULL,event_id TEXT NOT NULL,delivery_id TEXT NOT NULL,",
      " kind TEXT NOT NULL CHECK(kind IN ('SEND','RECONCILE')),attempt_no INTEGER NOT NULL,idempotency_key TEXT NOT NULL,",
      " status TEXT NOT NULL,reason_code TEXT,created_ms INTEGER NOT NULL,finished_ms INTEGER,",
      " PRIMARY KEY(erp_site,attempt_id));",
      "CREATE TABLE IF NOT EXISTS support_ticket_notification_audit (",
      " id INTEGER PRIMARY KEY AUTOINCREMENT,erp_site TEXT NOT NULL,event_id TEXT NOT NULL,delivery_id TEXT,",
      " event TEXT NOT NULL,reason_code TEXT,created_ms INTEGER NOT NULL);",
      "CREATE TRIGGER IF NOT EXISTS support_ticket_event_identity_immutable BEFORE UPDATE ON support_ticket_notification_events",
      " WHEN OLD.erp_site!=NEW.erp_site OR OLD.event_id!=NEW.event_id OR OLD.ticket_id!=NEW.ticket_id",
      " OR OLD.request_id!=NEW.request_id OR OLD.task_id!=NEW.task_id OR OLD.payload_hash!=NEW.payload_hash OR OLD.payload_json!=NEW.payload_json",
      " BEGIN SELECT RAISE(ABORT,'TicketCreated identity is immutable'); END;",
      "CREATE TRIGGER IF NOT EXISTS support_ticket_delivery_identity_immutable BEFORE UPDATE ON support_ticket_notification_deliveries",
      " WHEN OLD.erp_site!=NEW.erp_site OR OLD.delivery_id!=NEW.delivery_id OR OLD.event_id!=NEW.event_id",
      " OR OLD.erp_user!=NEW.erp_user OR OLD.channel!=NEW.channel",
      " OR (OLD.template_version IS NOT NULL AND OLD.template_version IS NOT NEW.template_version)",
      " OR (OLD.idempotency_key IS NOT NULL AND OLD.idempotency_key IS NOT NEW.idempotency_key)",
      " OR (OLD.provider_id IS NOT NULL AND OLD.provider_id IS NOT NEW.provider_id)",
      " BEGIN SELECT RAISE(ABORT,'Notification delivery identity is immutable'); END;",
    ].join("\n"));
  });
  const eventRow = id => db.prepare("SELECT * FROM support_ticket_notification_events WHERE erp_site=? AND event_id=?")
    .get(erpSite, id) || null;
  const deliveryRow = id => db.prepare("SELECT * FROM support_ticket_notification_deliveries WHERE erp_site=? AND delivery_id=?")
    .get(erpSite, id) || null;
  const audit = (eventId, deliveryId, event, reasonCode = null) => db.prepare(
    "INSERT INTO support_ticket_notification_audit(erp_site,event_id,delivery_id,event,reason_code,created_ms) VALUES(?,?,?,?,?,?)")
    .run(erpSite, eventId, deliveryId, event, reasonCode, now());
  const update = (table, row, key, patch) => {
    const fields = { ...patch, updated_ms: now(), revision: row.revision + 1 }, names = Object.keys(fields);
    const result = db.prepare("UPDATE " + table + " SET " + names.map(name => name + "=?").join(",") +
      " WHERE erp_site=? AND " + key + "=? AND revision=?")
      .run(...names.map(name => fields[name]), erpSite, row[key], row.revision);
    if (result.changes !== 1) throw failure("Outbox state changed; refresh before continuing.", 409);
  };
  const writeEvent = (row, patch, event) => {
    update("support_ticket_notification_events", row, "event_id", patch);
    audit(row.event_id, null, event, patch.reason_code ?? null);
    return eventRow(row.event_id);
  };
  const writeDelivery = (row, patch, event) => {
    update("support_ticket_notification_deliveries", row, "delivery_id", patch);
    audit(row.event_id, row.delivery_id, event, patch.reason_code ?? null);
    return deliveryRow(row.delivery_id);
  };
  const active = row => Boolean(row?.lease_token && row.lease_until > now());
  const knownEvent = id => {
    canonical(id, "notification event ID");
    const row = eventRow(id);
    if (!row) throw failure("Notification event not found.", 404);
    return row;
  };

  const status = (eventId, { includeRecipientIds = false } = {}) => {
    const event = knownEvent(eventId);
    const rows = db.prepare("SELECT * FROM support_ticket_notification_deliveries WHERE erp_site=? AND event_id=? ORDER BY channel,delivery_id")
      .all(erpSite, eventId);
    const counts = {}, channels = { whatsapp: {}, email: {} };
    for (const row of rows) {
      counts[row.status] = (counts[row.status] || 0) + 1;
      channels[row.channel][row.status] = (channels[row.channel][row.status] || 0) + 1;
    }
    let state = event.roster_status === "EXPANDED" ? "QUEUED" : "ROSTER_PENDING";
    if (event.roster_status === "EXPANDED" && rows.length === 0) state = "NO_RECIPIENTS";
    else if (rows.length && rows.every(row => row.status === "DELIVERED")) state = "DELIVERED";
    else if (rows.length && rows.every(row => ["ACCEPTED", "DELIVERED"].includes(row.status))) state = "ACCEPTED";
    else if (rows.some(row => ["BLOCKED", "UNCERTAIN", "PENDING_VERIFICATION", "BOUNCED", "REVOKED"].includes(row.status))) state = "ACTION_REQUIRED";
    else if (rows.some(row => ["VERIFYING", "DISPATCHING"].includes(row.status))) state = "PROCESSING";
    return immutable({ eventId, ticketId: event.ticket_id, taskId: event.task_id, status: state,
      createdMs: event.created_ms, rosterStatus: event.roster_status, rosterVerifiedMs: event.roster_verified_ms,
      recipientCount: event.roster_count, reasonCode: event.reason_code, counts, channels,
      deliveries: rows.map(row => ({
        deliveryId: row.delivery_id, channel: row.channel, templateVersion: row.template_version,
        status: row.status, reasonCode: row.reason_code, attempts: row.attempt_count,
        firstAttemptMs: row.first_attempt_ms, acceptedMs: row.accepted_ms, deliveredMs: row.delivered_ms,
        updatedMs: row.updated_ms, ...(includeRecipientIds === true ? { erpUser: row.erp_user } : {}),
      })) });
  };

  // Synchronous and SAVEPOINT-safe so the caller can commit this event together
  // with its verified ticket/WorkItem mapping. No provider is invoked here.
  const enqueueTicketCreated = input => {
    const payload = ticketPayload(input), payloadHash = digest(payload);
    const eventId = "tce_" + digest([erpSite, payload.ticketId]);
    return atomic(db, () => {
      const previous = db.prepare("SELECT * FROM support_ticket_notification_events WHERE erp_site=? AND (ticket_id=? OR task_id=?)")
        .all(erpSite, payload.ticketId, payload.taskId);
      if (previous.length) {
        if (previous.length !== 1 || previous[0].event_id !== eventId || previous[0].payload_hash !== payloadHash) {
          throw failure("TicketCreated is already bound to a different immutable ticket or Task payload.", 409);
        }
        return immutable({ eventId, created: false, status: status(eventId).status });
      }
      const timestamp = now();
      db.prepare("INSERT INTO support_ticket_notification_events " +
        "(erp_site,event_id,ticket_id,request_id,task_id,payload_hash,payload_json,roster_status,created_ms,updated_ms,revision) " +
        "VALUES(?,?,?,?,?,?,?,'PENDING',?,?,1)")
        .run(erpSite, eventId, payload.ticketId, payload.requestId, payload.taskId, payloadHash,
          JSON.stringify(payload), timestamp, timestamp);
      audit(eventId, null, "TICKET_CREATED_QUEUED");
      return immutable({ eventId, created: true, status: "ROSTER_PENDING" });
    });
  };

  const templates = async eventId => {
    if (typeof providers.templates !== "function") return {};
    try {
      const result = await providers.templates({ erpSite, eventId });
      if (result?.reviewed !== true) return {};
      return Object.fromEntries(CHANNELS.map(channel => [channel, version(result[channel])]));
    } catch { return {}; }
  };
  const deliveryKey = (eventId, user, channel, templateVersion) =>
    "support-ticket-created:" + digest([erpSite, eventId, user, channel, templateVersion]);

  const expand = async eventId => {
    knownEvent(eventId);
    const token = atomic(db, () => {
      const row = eventRow(eventId);
      if (row.roster_status === "EXPANDED" || active(row)) return null;
      const lease = randomUUID();
      writeEvent(row, { roster_status: "EXPANDING", lease_token: lease, lease_until: now() + leaseMs,
        reason_code: null }, "ROSTER_EXPANSION_STARTED");
      return lease;
    });
    if (!token) return status(eventId);
    let reasonCode = "ROSTER_UNAVAILABLE";
    try {
      if (typeof providers.listAdmins !== "function") throw failure("Admin roster is unavailable.", 503);
      const roster = await providers.listAdmins({ erpSite, eventId });
      reasonCode = "ROSTER_INCOMPLETE";
      if (roster?.complete !== true || !Array.isArray(roster.admins)) throw failure("Admin roster is incomplete.", 503);
      reasonCode = "ROSTER_INVALID";
      const users = new Set();
      for (const item of roster.admins) {
        if (!item || item.active !== true || item.isAdmin !== true) throw failure("Admin roster is not verified.", 503);
        users.add(principal(item.erpUser));
      }
      const reviewed = await templates(eventId);
      reasonCode = "ROSTER_PERSISTENCE_FAILED";
      atomic(db, () => {
        const row = eventRow(eventId);
        if (row.lease_token !== token || !active(row)) return;
        const timestamp = now();
        for (const user of [...users].sort()) for (const channel of CHANNELS) {
          const templateVersion = reviewed[channel] || null;
          const id = "tcd_" + digest([erpSite, eventId, user, channel]);
          db.prepare("INSERT INTO support_ticket_notification_deliveries " +
            "(erp_site,delivery_id,event_id,erp_user,channel,template_version,idempotency_key,status,reason_code,created_ms,updated_ms,revision) " +
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,1)").run(erpSite, id, eventId, user, channel, templateVersion,
              templateVersion ? deliveryKey(eventId, user, channel, templateVersion) : null,
              templateVersion ? "QUEUED" : "BLOCKED", templateVersion ? null : "TEMPLATE_UNCONFIGURED", timestamp, timestamp);
        }
        writeEvent(row, { roster_status: "EXPANDED", roster_count: users.size, roster_verified_ms: timestamp,
          lease_token: null, lease_until: 0, reason_code: users.size ? null : "NO_ACTIVE_ADMINS" }, "ROSTER_EXPANDED");
      });
    } catch {
      atomic(db, () => {
        const row = eventRow(eventId);
        if (row.lease_token === token) writeEvent(row, { roster_status: "PENDING",
          lease_token: null, lease_until: 0, reason_code: reasonCode }, "ROSTER_EXPANSION_BLOCKED");
      });
    } finally {
      atomic(db, () => {
        const row = eventRow(eventId);
        if (row.lease_token === token) writeEvent(row, { roster_status: "PENDING",
          lease_token: null, lease_until: 0, reason_code: "ROSTER_LEASE_EXPIRED" }, "ROSTER_EXPANSION_RELEASED");
      });
    }
    return status(eventId);
  };

  const claimDelivery = (deliveryId, reviewed) => atomic(db, () => {
    let row = deliveryRow(deliveryId);
    if (!row || FINISHED.has(row.status) || active(row)) return null;
    if (row.status === "DISPATCHING") row = writeDelivery(row, { status: "UNCERTAIN",
      reason_code: "SEND_CONFIRMATION_LOST", lease_token: null, lease_until: 0 }, "EXPIRED_SEND_UNCERTAIN");
    if (!row.template_version) {
      const templateVersion = reviewed[row.channel];
      if (!templateVersion) {
        writeDelivery(row, { status: "BLOCKED", reason_code: "TEMPLATE_UNCONFIGURED",
          lease_token: null, lease_until: 0 }, "TEMPLATE_BLOCKED");
        return null;
      }
      row = writeDelivery(row, { template_version: templateVersion,
        idempotency_key: deliveryKey(row.event_id, row.erp_user, row.channel, templateVersion),
        status: "QUEUED", reason_code: null }, "REVIEWED_TEMPLATE_BOUND");
    }
    if (providers.dispatchEnabled !== true) {
      writeDelivery(row, { status: row.status === "UNCERTAIN" ? "UNCERTAIN" : "BLOCKED",
        reason_code: "DISPATCH_DISABLED", lease_token: null, lease_until: 0 }, "DISPATCH_DISABLED");
      return null;
    }
    const token = randomUUID(), uncertain = row.status === "UNCERTAIN";
    row = writeDelivery(row, { status: uncertain ? "UNCERTAIN" : "VERIFYING",
      reason_code: uncertain ? row.reason_code : null, lease_token: token, lease_until: now() + leaseMs }, "DELIVERY_CLAIMED");
    return { row, token, uncertain };
  });
  const owned = (deliveryId, token) => {
    const row = deliveryRow(deliveryId);
    return Boolean(row && row.lease_token === token && active(row) && !FINISHED.has(row.status));
  };
  const changeOwned = (deliveryId, token, patch, event) => atomic(db, () => {
    const row = deliveryRow(deliveryId);
    if (!row || row.lease_token !== token || !active(row) || FINISHED.has(row.status)) return false;
    writeDelivery(row, patch, event);
    return true;
  });
  const scopeFor = row => ({
    erpSite, eventId: row.event_id, deliveryId: row.delivery_id, erpUser: row.erp_user,
    channel: row.channel, templateVersion: row.template_version, idempotencyKey: row.idempotency_key,
    payload: immutable(JSON.parse(eventRow(row.event_id).payload_json)),
  });
  const eligibility = async row => {
    if (typeof providers.verifyAdmin !== "function") return "unavailable";
    try {
      const proof = await providers.verifyAdmin({ erpSite, eventId: row.event_id, erpUser: row.erp_user });
      if (proof?.verified !== true || proof.erpUser !== row.erp_user ||
          typeof proof.active !== "boolean" || typeof proof.isAdmin !== "boolean") return "unavailable";
      return proof.active && proof.isAdmin ? "eligible" : "revoked";
    } catch { return "unavailable"; }
  };
  const proofFor = (proof, row) => {
    if (proof?.verified !== true || proof.erpUser !== row.erp_user || proof.channel !== row.channel ||
        proof.idempotencyKey !== row.idempotency_key ||
        !["ACCEPTED", "DELIVERED", "BOUNCED"].includes(proof.status)) return null;
    try { canonical(proof.providerId, "provider receipt ID", 300); } catch { return null; }
    return { status: proof.status, providerId: proof.providerId };
  };
  const startAttempt = (row, token, kind) => atomic(db, () => {
    const current = deliveryRow(row.delivery_id);
    if (current.lease_token !== token || !active(current) || FINISHED.has(current.status)) return null;
    const attemptId = randomUUID();
    const attemptNo = current.attempt_count + (kind === "SEND" ? 1 : 0);
    const timestamp = now();
    if (kind === "SEND") writeDelivery(current, { status: "DISPATCHING", reason_code: null,
      attempt_count: attemptNo, first_attempt_ms: current.first_attempt_ms ?? timestamp,
      lease_until: timestamp + leaseMs }, "SEND_DISPATCHED");
    db.prepare("INSERT INTO support_ticket_notification_attempts " +
      "(erp_site,attempt_id,event_id,delivery_id,kind,attempt_no,idempotency_key,status,created_ms) VALUES(?,?,?,?,?,?,?,'STARTED',?)")
      .run(erpSite, attemptId, row.event_id, row.delivery_id, kind, attemptNo, row.idempotency_key, timestamp);
    return attemptId;
  });
  const finishAttempt = (attemptId, state, reasonCode = null) => {
    if (attemptId) db.prepare("UPDATE support_ticket_notification_attempts SET status=?,reason_code=?,finished_ms=? WHERE erp_site=? AND attempt_id=?")
      .run(state, reasonCode, now(), erpSite, attemptId);
  };
  const observeReceipt = (deliveryId, proof) => atomic(db, () => {
    const row = deliveryRow(deliveryId);
    if (row.receipt_conflict === 1) return;
    if (row.provider_id && row.provider_id !== proof.providerId) {
      writeDelivery(row, { status: "UNCERTAIN", reason_code: "PROVIDER_RECEIPT_CONFLICT",
        receipt_conflict: 1 }, "RECEIPT_CONFLICT");
      return;
    }
    const state = ["DELIVERED", "BOUNCED"].includes(row.status) && proof.status === "ACCEPTED"
      ? row.status : proof.status;
    if (row.provider_id === proof.providerId && row.status === state) return;
    writeDelivery(row, { status: state, provider_id: proof.providerId,
      reason_code: state === "BOUNCED" ? "BOUNCED" : null,
      accepted_ms: state === "BOUNCED" ? row.accepted_ms : row.accepted_ms ?? now(),
      delivered_ms: state === "DELIVERED" ? row.delivered_ms ?? now() : row.delivered_ms }, "PROVIDER_RECEIPT_VERIFIED");
  });
  // Trusted provider callback boundary only; W08 must verify provider HMAC,
  // tenant and exact correlation before calling this synchronous method.
  const recordReceipt = (deliveryId, input) => atomic(db, () => {
    canonical(deliveryId, "delivery ID");
    const row = deliveryRow(deliveryId);
    if (!row) throw failure("Notification delivery not found.", 404);
    if (input?.erpSite !== erpSite) throw failure("Provider receipt belongs to a different ERP site.", 422);
    const proof = proofFor(input, row);
    if (!proof) throw failure("Provider receipt correlation could not be verified.", 422);
    const started = db.prepare("SELECT 1 FROM support_ticket_notification_attempts WHERE erp_site=? AND delivery_id=? AND kind='SEND' AND idempotency_key=? LIMIT 1")
      .get(erpSite, deliveryId, row.idempotency_key);
    if (row.attempt_count < 1 || !started) throw failure("No notification send attempt exists for this receipt.", 409);
    if (row.receipt_conflict === 1 || (row.provider_id && row.provider_id !== proof.providerId)) {
      throw failure("Provider receipt identity requires review.", 409);
    }
    if (["DELIVERED", "BOUNCED"].includes(row.status) &&
        ![row.status, "ACCEPTED"].includes(proof.status)) {
      throw failure("Conflicting terminal provider receipt requires review.", 409);
    }
    observeReceipt(deliveryId, proof);
    return status(row.event_id);
  });

  const processDelivery = async (deliveryId, reviewed, selectedChannels) => {
    const currentSelection = dispatchSelection(selectedChannels), before = deliveryRow(deliveryId);
    if (!before || !currentSelection.channels.includes(before.channel) ||
        !isInDispatchScope(eventRow(before.event_id), currentSelection)) return;
    const claim = claimDelivery(deliveryId, reviewed);
    if (!claim) return;
    const { row, token, uncertain } = claim;
    try {
      let eligible = await eligibility(row);
      if (!owned(deliveryId, token)) return;
      if (uncertain && typeof providers.reconcile === "function") {
        const attempt = startAttempt(row, token, "RECONCILE");
        if (!attempt) return;
        let proof = null;
        try { proof = proofFor(await providers.reconcile(scopeFor(row)), row); } catch { /* Never log provider errors. */ }
        finishAttempt(attempt, proof?.status || "UNVERIFIED");
        if (proof) { observeReceipt(deliveryId, proof); return; }
        if (!owned(deliveryId, token)) return;
      }
      if (eligible !== "eligible") {
        changeOwned(deliveryId, token, {
          status: uncertain ? "UNCERTAIN" : eligible === "revoked" ? "REVOKED" : "PENDING_VERIFICATION",
          reason_code: eligible === "revoked" ? "ADMIN_REVOKED" : "ADMIN_VERIFICATION_UNAVAILABLE",
        }, "ADMIN_ELIGIBILITY_BLOCKED");
        return;
      }
      if (uncertain) {
        let safeRetry = false;
        try { safeRetry = providers.supportsIdempotency?.(row.channel) === true; } catch { /* Unknown is unsafe. */ }
        if (!safeRetry || row.provider_id || row.receipt_conflict === 1) {
          changeOwned(deliveryId, token, { status: "UNCERTAIN", reason_code: row.reason_code || "SEND_UNCONFIRMED" }, "UNCERTAIN_SEND_HELD");
          return;
        }
      }
      if (typeof providers.prepare !== "function" || typeof providers.send !== "function") {
        changeOwned(deliveryId, token, { status: uncertain ? "UNCERTAIN" : "BLOCKED",
          reason_code: "TRANSPORT_UNCONFIGURED" }, "TRANSPORT_BLOCKED");
        return;
      }
      let prepared;
      try { prepared = await providers.prepare(scopeFor(row)); }
      catch {
        changeOwned(deliveryId, token, { status: uncertain ? "UNCERTAIN" : "BLOCKED",
          reason_code: "PREPARATION_UNAVAILABLE" }, "PREPARATION_BLOCKED");
        return;
      }
      if (!owned(deliveryId, token)) return;
      const verified = prepared?.verified === true && prepared.erpUser === row.erp_user &&
        prepared.channel === row.channel && prepared.templateVersion === row.template_version;
      if (!verified || prepared.ready !== true) {
        const reasonCode = verified && PREPARATION_REASONS.has(prepared.reasonCode)
          ? prepared.reasonCode : "CONFIG_UNVERIFIED";
        changeOwned(deliveryId, token, { status: uncertain ? "UNCERTAIN" : "BLOCKED",
          reason_code: reasonCode }, "CHANNEL_EXCEPTION");
        return;
      }
      // Contact/template lookup may await. Refresh Admin authority after it,
      // then perform only synchronous persistence before the transport call.
      eligible = await eligibility(row);
      if (!owned(deliveryId, token)) return;
      if (eligible !== "eligible") {
        changeOwned(deliveryId, token, { status: uncertain ? "UNCERTAIN" :
          eligible === "revoked" ? "REVOKED" : "PENDING_VERIFICATION",
          reason_code: eligible === "revoked" ? "ADMIN_REVOKED" : "ADMIN_VERIFICATION_UNAVAILABLE" }, "ADMIN_ELIGIBILITY_CHANGED");
        return;
      }
      // The policy source is server-owned and checked again after awaited
      // authority/contact reads. A changed policy never releases an old intent.
      const finalSelection = dispatchSelection(selectedChannels);
      if (!finalSelection.channels.includes(row.channel) ||
          !isInDispatchScope(eventRow(row.event_id), finalSelection)) return;
      const attempt = startAttempt(row, token, "SEND");
      if (!attempt) return;
      let proof = null;
      try {
        proof = proofFor(await providers.send({ ...scopeFor(row), routingProof: prepared }), row);
      } catch { /* A lost response is uncertain, even if the provider may have accepted it. */ }
      finishAttempt(attempt, proof?.status || "UNCERTAIN", proof ? null : "SEND_UNCONFIRMED");
      if (proof) observeReceipt(deliveryId, proof);
      else changeOwned(deliveryId, token, { status: "UNCERTAIN", reason_code: "SEND_UNCONFIRMED" }, "SEND_UNCERTAIN");
    } finally {
      atomic(db, () => {
        const current = deliveryRow(deliveryId);
        if (current?.lease_token === token) writeDelivery(current, { lease_token: null, lease_until: 0 }, "DELIVERY_RELEASED");
      });
    }
  };

  const process = async (eventId, { channels } = {}) => {
    const selection = dispatchSelection(channels), event = knownEvent(eventId);
    if (!isInDispatchScope(event, selection)) return immutable({ ...status(eventId),
      dispatchSkipped: true, reasonCode: selection.channels.length ? "BEFORE_ACTIVATION" : "NO_ACTIVE_NOTIFICATION_CHANNELS" });
    try {
      await expand(eventId);
      if (eventRow(eventId).roster_status !== "EXPANDED") return status(eventId);
      const rows = db.prepare("SELECT delivery_id,channel,template_version FROM support_ticket_notification_deliveries WHERE erp_site=? AND event_id=? ORDER BY delivery_id")
        .all(erpSite, eventId).filter(row => selection.channels.includes(row.channel));
      const reviewed = rows.some(row => !row.template_version) ? await templates(eventId) : {};
      // WhatsApp remains first; only active approved lanes participate. An
      // inactive channel retains its existing evidence without blocking others.
      const lane = async channel => {
        for (const row of rows) if (row.channel === channel)
          await processDelivery(row.delivery_id, reviewed, selection.channels);
      };
      const results = await Promise.allSettled(selection.channels.map(lane));
      if (results.some(result => result.status === "rejected")) throw failure("Notification processing requires review.", 503);
      return status(eventId);
    } finally {
      // Existing timestamps/revision provide a durable fair scheduling cursor.
      // A permanently blocked recipient must not monopolize each batch. This
      // records a visit, never delivery success, and never touches old exclusions.
      atomic(db, () => {
        const current = eventRow(eventId);
        if (current && !active(current)) writeEvent(current, {}, "NOTIFICATION_SCHEDULER_VISITED");
      });
    }
  };
  const processPending = async ({ limit = 20, channels } = {}) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw failure("Invalid pending event limit.");
    const selection = dispatchSelection(channels);
    if (!selection.channels.length) return immutable({ processed: 0, events: [], reasonCode: "NO_ACTIVE_NOTIFICATION_CHANNELS" });
    const placeholders = selection.channels.map(() => "?").join(",");
    const rows = db.prepare("SELECT e.event_id FROM support_ticket_notification_events e WHERE e.erp_site=? AND e.created_ms>=? AND " +
      "(e.roster_status!='EXPANDED' OR EXISTS(SELECT 1 FROM support_ticket_notification_deliveries d " +
      "WHERE d.erp_site=e.erp_site AND d.event_id=e.event_id AND d.channel IN (" + placeholders + ") " +
      "AND d.status NOT IN ('ACCEPTED','DELIVERED','BOUNCED','REVOKED'))) " +
      "ORDER BY e.updated_ms,e.revision,e.created_ms,e.event_id LIMIT ?")
      .all(erpSite, selection.policy?.notBeforeMs || 0, ...selection.channels, limit);
    const events = [];
    for (const row of rows) events.push(await process(row.event_id, { channels: selection.channels }));
    return immutable({ processed: rows.length, events });
  };
  return Object.freeze({ erpSite, schemaVersion: 1, enqueueTicketCreated, expand, process, processPending, status, recordReceipt });
}
