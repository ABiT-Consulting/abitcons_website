import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";

const fail = (message, status = 422) => Object.assign(new Error(message), { status });
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const text = (value, label, max = 300) => {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) throw fail("Invalid " + label + ".");
  return value;
};
const channels = new Set(["whatsapp", "email"]);
const immutable = value => {
  const copy = structuredClone(value);
  const freeze = child => {
    if (child && typeof child === "object" && !Object.isFrozen(child)) {
      Object.values(child).forEach(freeze); Object.freeze(child);
    }
    return child;
  };
  return freeze(copy);
};
let savepointId = 0;
function atomic(db, action) {
  const name = "support_message_" + (++savepointId);
  db.exec("SAVEPOINT " + name);
  try { const result = action(); db.exec("RELEASE SAVEPOINT " + name); return result; }
  catch (error) { db.exec("ROLLBACK TO SAVEPOINT " + name); db.exec("RELEASE SAVEPOINT " + name); throw error; }
}
const validTime = value => Number.isSafeInteger(value) && value >= 0;
const exactSecretHash = (value, hash) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(value) || typeof hash !== "string") return false;
  return timingSafeEqual(Buffer.from(digest(value)), Buffer.from(hash));
};
export const createSupportReplyToken = () => randomBytes(32).toString("base64url");

/** Deliberately narrow grammar: authored text only; no quoted-history, NLP or recipient guessing. */
export function parseSupportAssignmentCommand(value) {
  if (typeof value !== "string" || value.length > 2000) return null;
  const input = value.trim();
  if (!input || /[\r\n\u0000-\u001f\u007f]/.test(input)) return null;
  let match = /^assign\s+to\s+([^;]{1,140})$/i.exec(input);
  if (match) return { action: "ASSIGN", query: match[1].trim(), reason: null, version: null };
  match = /^reassign\s+to\s+([^;]{1,140});\s*reason:\s*([^;]{1,500});\s*version:\s*([A-Za-z0-9_.:-]{1,200})$/i.exec(input);
  if (match) return { action: "REASSIGN", query: match[1].trim(), reason: match[2].trim(), version: match[3] };
  match = /^select\s+([A-Za-z0-9_-]{24,80})\s+([1-9][0-9]?)$/i.exec(input);
  return match ? { action: "SELECT", clarificationId: match[1], choice: Number(match[2]) } : null;
}

/**
 * Trusted server orchestration. Never map an HTTP body directly to receive/registerAlert.
 * Channel adapters authenticate and bind provider scope before entering this boundary.
 * Providers retain transport credentials in their authorized reference stores.
 */
export function createSupportMessageCommands({
  db, erpSite: configuredSite, providers = {}, clock = Date.now, leaseMs = 120000,
  clarificationMs = 300000,
} = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (!db || typeof clock !== "function" || !Number.isInteger(leaseMs) || leaseMs < 1 ||
      leaseMs > 900000 || !Number.isInteger(clarificationMs) || clarificationMs < 1000 ||
      clarificationMs > 900000) throw fail("Invalid Support messaging configuration.");
  const now = () => { const value = clock(); if (!validTime(value)) throw fail("Invalid server clock.", 503); return value; };
  atomic(db, () => {
    db.exec("CREATE TABLE IF NOT EXISTS support_message_schema(singleton INTEGER PRIMARY KEY CHECK(singleton=1),version INTEGER NOT NULL); INSERT OR IGNORE INTO support_message_schema VALUES(1,1);");
    if (db.prepare("SELECT version FROM support_message_schema WHERE singleton=1").get().version !== 1)
      throw fail("Unsupported Support message schema.", 503);
    db.exec(`
      CREATE TABLE IF NOT EXISTS support_message_alerts(
        erp_site TEXT NOT NULL,alert_id TEXT NOT NULL,channel TEXT NOT NULL,account_id TEXT NOT NULL,
        provider_message_id TEXT NOT NULL,sender_hash TEXT NOT NULL,erp_user TEXT NOT NULL,
        ticket_id TEXT NOT NULL,task_id TEXT NOT NULL,expected_version TEXT NOT NULL,
        token_hash TEXT,expires_ms INTEGER NOT NULL,identity_hash TEXT NOT NULL,created_ms INTEGER NOT NULL,
        PRIMARY KEY(erp_site,alert_id),UNIQUE(erp_site,channel,account_id,provider_message_id,sender_hash));
      CREATE TABLE IF NOT EXISTS support_message_replies(
        erp_site TEXT NOT NULL,reply_id TEXT NOT NULL,channel TEXT NOT NULL,account_id TEXT NOT NULL,
        provider_message_id TEXT NOT NULL,sender_hash TEXT NOT NULL,erp_user TEXT NOT NULL,alert_id TEXT,
        body_hash TEXT NOT NULL,payload_hash TEXT NOT NULL,text_body TEXT NOT NULL,state TEXT NOT NULL,
        reason TEXT,command_id TEXT,command_json TEXT,result_json TEXT,lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,
        created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,revision INTEGER NOT NULL,
        PRIMARY KEY(erp_site,reply_id),UNIQUE(erp_site,channel,account_id,provider_message_id));
      CREATE TABLE IF NOT EXISTS support_message_clarifications(
        erp_site TEXT NOT NULL,clarification_id TEXT NOT NULL,reply_id TEXT NOT NULL,alert_id TEXT NOT NULL,
        sender_hash TEXT NOT NULL,erp_user TEXT NOT NULL,channel TEXT NOT NULL,account_id TEXT NOT NULL,
        command_json TEXT NOT NULL,choices_json TEXT NOT NULL,expires_ms INTEGER NOT NULL,consumed_by TEXT,
        PRIMARY KEY(erp_site,clarification_id),UNIQUE(erp_site,reply_id));
      CREATE TABLE IF NOT EXISTS support_message_deliveries(
        erp_site TEXT NOT NULL,delivery_id TEXT NOT NULL,kind TEXT NOT NULL,reply_id TEXT NOT NULL,event_id TEXT,
        erp_user TEXT NOT NULL,channel TEXT NOT NULL,payload_json TEXT NOT NULL,idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL,reason TEXT,provider_id TEXT,lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,
        PRIMARY KEY(erp_site,delivery_id),UNIQUE(erp_site,idempotency_key));
      CREATE TABLE IF NOT EXISTS support_message_audit(
        id INTEGER PRIMARY KEY AUTOINCREMENT,erp_site TEXT NOT NULL,reply_id TEXT,delivery_id TEXT,
        event TEXT NOT NULL,reason TEXT,created_ms INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS support_message_alert_immutable BEFORE UPDATE ON support_message_alerts
        BEGIN SELECT RAISE(ABORT,'Sent alert correlation is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS support_message_reply_identity_immutable BEFORE UPDATE ON support_message_replies
        WHEN OLD.erp_site!=NEW.erp_site OR OLD.reply_id!=NEW.reply_id OR OLD.channel!=NEW.channel
          OR OLD.account_id!=NEW.account_id OR OLD.provider_message_id!=NEW.provider_message_id
          OR OLD.sender_hash!=NEW.sender_hash OR OLD.erp_user!=NEW.erp_user OR OLD.alert_id IS NOT NEW.alert_id
          OR OLD.payload_hash!=NEW.payload_hash OR OLD.body_hash!=NEW.body_hash OR OLD.text_body!=NEW.text_body
          OR (OLD.command_id IS NOT NULL AND OLD.command_id IS NOT NEW.command_id)
          OR (OLD.command_json IS NOT NULL AND OLD.command_json IS NOT NEW.command_json)
        BEGIN SELECT RAISE(ABORT,'Reply command identity is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS support_message_delivery_identity_immutable BEFORE UPDATE ON support_message_deliveries
        WHEN OLD.erp_site!=NEW.erp_site OR OLD.delivery_id!=NEW.delivery_id OR OLD.kind!=NEW.kind
          OR OLD.reply_id!=NEW.reply_id OR OLD.erp_user!=NEW.erp_user OR OLD.channel!=NEW.channel
          OR OLD.payload_json!=NEW.payload_json OR OLD.idempotency_key!=NEW.idempotency_key
          OR (OLD.provider_id IS NOT NULL AND OLD.provider_id IS NOT NEW.provider_id)
        BEGIN SELECT RAISE(ABORT,'Reply delivery identity is immutable'); END;
    `);
  });
  // Delivery provenance is explicit. Native assignment notifications do not
  // fabricate an inbound reply; the legacy reply_id is empty for these rows.
  atomic(db, () => {
    const fields = new Set(db.prepare("PRAGMA table_info(support_message_deliveries)").all().map(row => row.name));
    if (!fields.has("source_kind")) db.exec("ALTER TABLE support_message_deliveries ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'REPLY'");
    if (!fields.has("source_id")) db.exec("ALTER TABLE support_message_deliveries ADD COLUMN source_id TEXT");
    db.exec(`
      CREATE TABLE IF NOT EXISTS support_message_assignment_sources(
        erp_site TEXT NOT NULL,event_id TEXT NOT NULL,source_kind TEXT NOT NULL,identity_hash TEXT NOT NULL,
        source_json TEXT NOT NULL,proof_json TEXT,state TEXT NOT NULL,
        retry_after_ms INTEGER NOT NULL DEFAULT 0,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,
        PRIMARY KEY(erp_site,event_id));
      CREATE TABLE IF NOT EXISTS support_message_internal_assignment_sources(
        erp_site TEXT NOT NULL,creator TEXT NOT NULL,request_id TEXT NOT NULL,
        task_id TEXT NOT NULL,assignee TEXT NOT NULL,event_id TEXT NOT NULL,
        PRIMARY KEY(erp_site,creator,request_id,task_id,assignee));
      CREATE TRIGGER IF NOT EXISTS support_message_assignment_source_immutable BEFORE UPDATE ON support_message_assignment_sources
        WHEN OLD.erp_site!=NEW.erp_site OR OLD.event_id!=NEW.event_id OR OLD.source_kind!=NEW.source_kind
          OR OLD.identity_hash!=NEW.identity_hash OR OLD.source_json!=NEW.source_json
          OR (OLD.proof_json IS NOT NULL AND OLD.proof_json IS NOT NEW.proof_json)
        BEGIN SELECT RAISE(ABORT,'Assignment notification identity is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS support_message_delivery_source_immutable BEFORE UPDATE ON support_message_deliveries
        WHEN OLD.source_kind!=NEW.source_kind OR OLD.source_id IS NOT NEW.source_id
          OR OLD.event_id IS NOT NEW.event_id
        BEGIN SELECT RAISE(ABORT,'Delivery provenance is immutable'); END;
    `);
  });
  const assignmentSource = eventId => db.prepare("SELECT * FROM support_message_assignment_sources WHERE erp_site=? AND event_id=?").get(erpSite, eventId);
  function retainAssignmentEvent(input) {
    if (input?.erpSite !== erpSite || !["W07_ASSIGNMENT", "INTERNAL_CREATE"].includes(input.source))
      throw fail("Exact native assignment event provenance is required.", 403);
    const source = { erpSite, source: input.source, eventId: text(input.eventId, "assignment event", 500),
      taskId: text(input.taskId, "Task"), assignee: text(input.assignee, "assignee", 140),
      requestId: text(input.requestId, "assignment request", 500) };
    if (source.source === "W07_ASSIGNMENT") Object.assign(source, {
      actor: text(input.actor, "assignment actor", 140), channel: text(input.channel, "assignment channel", 30),
      nativeToDoId: text(input.nativeToDoId, "native ToDo", 140), stateRevision: input.stateRevision });
    else source.creator = text(input.creator, "internal creator", 140);
    if (source.source === "W07_ASSIGNMENT" && (!Number.isSafeInteger(source.stateRevision) || source.stateRevision < 1))
      throw fail("The durable assignment revision is invalid.", 409);
    if (source.source === "INTERNAL_CREATE" && source.eventId !== "internal-assignment:" +
        digest([erpSite, source.creator, source.requestId, source.taskId, source.assignee]))
      throw fail("Internal assignment event identity is invalid.", 409);
    const identityHash = digest(source), previous = assignmentSource(source.eventId);
    if (previous && previous.identity_hash !== identityHash) throw fail("Assignment notification identity conflicts.", 409);
    db.prepare("INSERT OR IGNORE INTO support_message_assignment_sources(erp_site,event_id,source_kind,identity_hash,source_json,state,created_ms,updated_ms) VALUES(?,?,?,?,?,'PENDING',?,?)")
      .run(erpSite, source.eventId, source.source, identityHash, JSON.stringify(source), now(), now());
    return assignmentSource(source.eventId);
  }
  async function assignmentEventProof(source) {
    if (typeof providers.verifyAssignmentEvent !== "function")
      throw fail("Current native assignment event verification is unavailable.", 503);
    const proof = await providers.verifyAssignmentEvent(immutable(source));
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.eventId !== source.eventId ||
        proof.taskId !== source.taskId || proof.assignee !== source.assignee ||
        typeof proof.current !== "boolean") throw fail("The native assignment event scope is unverified.", 503);
    if (proof.current && (!canonicalNativeId(proof.nativeToDoId) || !canonicalNativeId(proof.version) ||
        source.nativeToDoId && source.nativeToDoId !== proof.nativeToDoId))
      throw fail("The current native assignment receipt is incomplete.", 503);
    return proof;
  }
  const canonicalNativeId = value => typeof value === "string" && value.length > 0 && value.length <= 500 &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
  async function enqueueAssignmentEvent(input) {
    let retained = retainAssignmentEvent(input);
    if (retained.state !== "PENDING") return immutable({ eventId: retained.event_id, state: retained.state });
    try {
      const source = JSON.parse(retained.source_json), proof = await assignmentEventProof(source);
      return atomic(db, () => {
        retained = assignmentSource(source.eventId);
        if (retained.state !== "PENDING") return immutable({ eventId: retained.event_id, state: retained.state });
        if (proof.current === false) {
          db.prepare("UPDATE support_message_assignment_sources SET state='SUPERSEDED',updated_ms=? WHERE erp_site=? AND event_id=?")
            .run(now(), erpSite, source.eventId);
          return immutable({ eventId: source.eventId, state: "SUPERSEDED" });
        }
        const stableProof = { erpSite, eventId: source.eventId, taskId: source.taskId,
          assignee: source.assignee, nativeToDoId: proof.nativeToDoId, version: proof.version };
        for (const channel of ["whatsapp", "email"]) {
          const stable = [erpSite, "ASSIGNEE", source.eventId, source.assignee, channel],
            deliveryId = "smd_" + digest(stable), key = "support-message:" + digest(stable),
            payload = { application: "support", state: "VERIFIED", taskId: source.taskId,
              assignee: source.assignee, eventId: source.eventId, version: proof.version };
          db.prepare("INSERT OR IGNORE INTO support_message_deliveries(erp_site,delivery_id,kind,reply_id,event_id,erp_user,channel,payload_json,idempotency_key,status,created_ms,updated_ms,source_kind,source_id) VALUES(?,?,'ASSIGNEE','',?,?,?,?,?,'QUEUED',?,?,'ASSIGNMENT_EVENT',?)")
            .run(erpSite, deliveryId, source.eventId, source.assignee, channel, JSON.stringify(payload), key, now(), now(), source.eventId);
        }
        db.prepare("UPDATE support_message_assignment_sources SET state='QUEUED',proof_json=?,updated_ms=? WHERE erp_site=? AND event_id=?")
          .run(JSON.stringify(stableProof), now(), erpSite, source.eventId);
        audit(null, null, "NATIVE_ASSIGNMENT_NOTIFICATIONS_QUEUED", source.source);
        return immutable({ eventId: source.eventId, state: "QUEUED" });
      });
    } catch (error) {
      db.prepare("UPDATE support_message_assignment_sources SET retry_after_ms=?,updated_ms=? WHERE erp_site=? AND event_id=? AND state='PENDING'")
        .run(now() + 30000, now(), erpSite, retained.event_id);
      if ([400, 401, 403, 409, 422].includes(error.status))
        return immutable({ eventId: retained.event_id, state: "PENDING", reason: "NATIVE_ASSIGNMENT_REVIEW_REQUIRED" });
      return immutable({ eventId: retained.event_id, state: "PENDING", reason: "NATIVE_ASSIGNMENT_UNVERIFIED" });
    }
  }
  async function processAssignmentEvents({ limit = 100 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw fail("Invalid assignment notification batch.");
    const exists = table => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
    if (exists("support_assignment_events")) {
      const rows = db.prepare("SELECT e.* FROM support_assignment_events e LEFT JOIN support_message_assignment_sources s ON s.erp_site=e.erp_site AND s.event_id=e.event_id WHERE e.erp_site=? AND s.event_id IS NULL ORDER BY e.created_ms,e.event_id LIMIT ?").all(erpSite, limit);
      for (const row of rows) retainAssignmentEvent({ erpSite, source: "W07_ASSIGNMENT", eventId: row.event_id,
        taskId: row.task_id, assignee: row.assignee, actor: row.actor, requestId: row.request_id,
        channel: row.channel, nativeToDoId: row.native_todo_id, stateRevision: row.state_revision });
    }
    if (exists("support_internal_create_requests")) {
      // Exact source mapping avoids time/key cursors skipping a concurrently
      // confirmed creation. The native request remains the durable source.
      const rows = db.prepare("SELECT r.* FROM support_internal_create_requests r LEFT JOIN support_message_internal_assignment_sources s ON s.erp_site=r.erp_site AND s.creator=r.creator AND s.request_id=r.request_id AND s.task_id=r.task_id AND s.assignee=r.assignee WHERE r.erp_site=? AND r.creation_status='CREATED' AND r.binding_status='BOUND' AND r.assignment_status='CONFIRMED' AND s.event_id IS NULL ORDER BY r.created_ms,r.creator,r.request_id LIMIT ?")
        .all(erpSite, limit);
      for (const row of rows) atomic(db, () => {
        const eventId = "internal-assignment:" + digest([erpSite, row.creator, row.request_id, row.task_id, row.assignee]);
        retainAssignmentEvent({ erpSite, source: "INTERNAL_CREATE", eventId, creator: row.creator,
          requestId: row.request_id, taskId: row.task_id, assignee: row.assignee });
        db.prepare("INSERT OR IGNORE INTO support_message_internal_assignment_sources VALUES(?,?,?,?,?,?)")
          .run(erpSite, row.creator, row.request_id, row.task_id, row.assignee, eventId);
      });
    }
    const rows = db.prepare("SELECT source_json FROM support_message_assignment_sources WHERE erp_site=? AND state='PENDING' AND retry_after_ms<=? ORDER BY updated_ms,event_id LIMIT ?").all(erpSite, now(), limit);
    const results = [];
    for (const row of rows) results.push(await enqueueAssignmentEvent(JSON.parse(row.source_json)));
    return immutable({ processed: results.length, results });
  }

  const alertRow = id => db.prepare("SELECT * FROM support_message_alerts WHERE erp_site=? AND alert_id=?").get(erpSite, id);
  const replyRow = id => db.prepare("SELECT * FROM support_message_replies WHERE erp_site=? AND reply_id=?").get(erpSite, id);
  const deliveryRow = id => db.prepare("SELECT * FROM support_message_deliveries WHERE erp_site=? AND delivery_id=?").get(erpSite, id);
  const audit = (replyId, deliveryId, event, reason = null) =>
    db.prepare("INSERT INTO support_message_audit(erp_site,reply_id,delivery_id,event,reason,created_ms) VALUES(?,?,?,?,?,?)")
      .run(erpSite, replyId, deliveryId, event, reason, now());
  function patchReply(row, patch) {
    const fields = { ...patch, updated_ms: now(), revision: row.revision + 1 }, keys = Object.keys(fields);
    const changed = db.prepare("UPDATE support_message_replies SET " + keys.map(key => key + "=?").join(",") +
      " WHERE erp_site=? AND reply_id=? AND revision=?")
      .run(...keys.map(key => fields[key]), erpSite, row.reply_id, row.revision);
    if (changed.changes !== 1) throw fail("Reply changed concurrently.", 409);
    return replyRow(row.reply_id);
  }
  function patchDelivery(row, patch) {
    const fields = { ...patch, updated_ms: now() }, keys = Object.keys(fields);
    db.prepare("UPDATE support_message_deliveries SET " + keys.map(key => key + "=?").join(",") +
      " WHERE erp_site=? AND delivery_id=?").run(...keys.map(key => fields[key]), erpSite, row.delivery_id);
    return deliveryRow(row.delivery_id);
  }
  const publicStatus = row => immutable({
    replyId: row.reply_id, state: row.state, reason: row.reason,
    commandId: row.command_id, ...(row.result_json ? { result: JSON.parse(row.result_json) } : {}),
    deliveries: db.prepare("SELECT delivery_id AS deliveryId,kind,channel,status,reason,attempts FROM support_message_deliveries WHERE erp_site=? AND reply_id=? ORDER BY delivery_id")
      .all(erpSite, row.reply_id),
  });
  function status(replyId) {
    const row = replyRow(text(replyId, "reply ID"));
    if (!row) throw fail("Reply not found.", 404);
    return publicStatus(row);
  }
  const activeLease = row => Boolean(row.lease_token && row.lease_until > now());
  const context = row => immutable({ erpSite, erpUser: row.erp_user,
    channel: row.channel.toUpperCase(), messageId: row.provider_message_id,
    accountId: row.account_id, senderHash: row.sender_hash });
  async function authorize(row) {
    if (typeof providers.verifyAdmin !== "function") throw fail("Current Admin verification is unavailable.", 503);
    const result = await providers.verifyAdmin({ erpSite, erpUser: row.erp_user, channel: row.channel,
      accountId: row.account_id, senderHash: row.sender_hash });
    if (result?.verified !== true || result.erpSite !== erpSite || result.erpUser !== row.erp_user)
      throw fail("Current Admin identity is unverified.", 503);
    if (result.active !== true || result.isAdmin !== true) throw fail("Current sender is not an authorized Admin.", 403);
    return context(row);
  }
  /** Only called after an actual sent alert receipt, never before provider acceptance. */
  function registerAlert(input) {
    if (input?.verified !== true || input.erpSite !== erpSite || input.application !== "support" ||
        !channels.has(input.channel)) throw fail("Verified Support alert proof is required.", 403);
    const channel = input.channel, accountId = text(input.accountId, "provider account"),
      providerId = text(input.providerMessageId, "sent provider message ID", 500),
      senderHash = digest(text(input.senderId, "recipient identity", 320)),
      user = text(input.erpUser, "ERP user"), taskId = text(input.taskId, "ERP Task ID"),
      ticketId = text(input.ticketId, "Support ticket ID"), expectedVersion = text(input.expectedVersion, "assignment version", 200);
    if (!validTime(input.expiresMs) || input.expiresMs <= now()) throw fail("Alert expiry must be in the future.");
    if (channel === "email" && (typeof input.replyToken !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(input.replyToken)))
      throw fail("Email alert needs a per-recipient opaque reply token.");
    const tokenHash = channel === "email" ? digest(input.replyToken) : null;
    const alertId = "alert_" + digest([erpSite, channel, accountId, providerId, senderHash]);
    const identityHash = digest([channel, accountId, providerId, senderHash, user, ticketId, taskId, expectedVersion, tokenHash, input.expiresMs]);
    return atomic(db, () => {
      const previous = alertRow(alertId);
      if (previous) {
        if (previous.identity_hash !== identityHash) throw fail("Sent alert is already bound to different immutable scope.", 409);
        return immutable({ alertId, created: false });
      }
      db.prepare("INSERT INTO support_message_alerts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(erpSite, alertId, channel, accountId, providerId, senderHash, user, ticketId, taskId,
          expectedVersion, tokenHash, input.expiresMs, identityHash, now());
      return immutable({ alertId, created: true });
    });
  }
  function correlate(input, senderHash) {
    if (!input.quotedMessageId) return { alert: null, reason: "EXACT_QUOTE_REQUIRED" };
    const rows = db.prepare("SELECT * FROM support_message_alerts WHERE erp_site=? AND channel=? AND account_id=? AND provider_message_id=? AND sender_hash=?")
      .all(erpSite, input.channel, input.accountId, input.quotedMessageId, senderHash);
    if (rows.length !== 1) return { alert: null, reason: "EXACT_SUPPORT_ALERT_NOT_FOUND" };
    const alert = rows[0];
    if (alert.erp_user !== input.erpUser) return { alert: null, reason: "RECIPIENT_IDENTITY_CHANGED" };
    if (alert.expires_ms <= now()) return { alert, reason: "ALERT_EXPIRED" };
    if (input.channel === "email" && !exactSecretHash(input.replyToken, alert.token_hash))
      return { alert: null, reason: "INVALID_REPLY_TOKEN" };
    return { alert, reason: null };
  }
  function enqueue(row, kind, channel, user, payload, eventId = null) {
    const stable = kind === "ASSIGNEE" ? [erpSite, kind, eventId, user, channel] :
      [erpSite, kind, row.reply_id, payload.state, user, channel];
    const deliveryId = "smd_" + digest(stable), key = "support-message:" + digest(stable);
    const previous = deliveryRow(deliveryId);
    if (previous) return deliveryId;
    db.prepare("INSERT INTO support_message_deliveries(erp_site,delivery_id,kind,reply_id,event_id,erp_user,channel,payload_json,idempotency_key,status,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,'QUEUED',?,?)")
      .run(erpSite, deliveryId, kind, row.reply_id, eventId, user, channel, JSON.stringify(payload), key, now(), now());
    return deliveryId;
  }
  function responsePayload(row, state, reason, extra = {}) {
    return { application: "support", state, reason, inReplyTo: row.provider_message_id, ...extra };
  }
  function finish(row, state, reason, result = null) {
    const next = patchReply(row, { state, reason, result_json: result ? JSON.stringify(result) : null,
      lease_token: null, lease_until: 0 });
    enqueue(next, "ACK", next.channel, next.erp_user, responsePayload(next, state, reason, result ? { result } : {}));
    audit(next.reply_id, null, "REPLY_" + state, reason);
    return next;
  }
  const proofMatches = (proof, row, command) => proof?.verified === true && proof.state === "VERIFIED" &&
    proof.requestId === row.command_id && proof.taskId === command.taskId && proof.assignee === command.assignee &&
    typeof proof.nativeToDoId === "string" && proof.nativeToDoId.length > 0 &&
    typeof proof.version === "string" && proof.version.length > 0 &&
    typeof proof.eventId === "string" && proof.eventId.length > 0;
  function recordVerified(row, proof) {
    const result = { verified: true, state: "VERIFIED", taskId: proof.taskId, assignee: proof.assignee,
      nativeToDoId: proof.nativeToDoId, version: proof.version, eventId: proof.eventId, requestId: proof.requestId };
    const next = finish(row, "VERIFIED", null, result);
    for (const channel of ["whatsapp", "email"]) enqueue(next, "ASSIGNEE", channel, proof.assignee,
      { application: "support", state: "VERIFIED", taskId: proof.taskId, assignee: proof.assignee,
        eventId: proof.eventId, version: proof.version }, proof.eventId);
    return next;
  }
  async function execute(row, token, reconcileOnly = false) {
    const command = JSON.parse(row.command_json);
    let proof, dispatched = reconcileOnly;
    try {
      const ctx = await authorize(row);
      if (reconcileOnly) {
        if (typeof providers.commandStatus !== "function") throw fail("Assignment reconciliation is unavailable.", 503);
        proof = await providers.commandStatus(ctx, row.command_id);
      } else {
        if (typeof providers.executeAssignment !== "function") throw fail("Unified assignment adapter is unavailable.", 503);
        // Recheck the lease after the awaited authorization; stale workers cannot dispatch.
        if (replyRow(row.reply_id)?.lease_token !== token || !activeLease(replyRow(row.reply_id))) return status(row.reply_id);
        atomic(db, () => patchReply(replyRow(row.reply_id), { state: "EXECUTING" }));
        dispatched = true;
        proof = await providers.executeAssignment(ctx, command);
      }
      const current = replyRow(row.reply_id);
      if (current?.lease_token !== token || !activeLease(current)) return status(row.reply_id);
      if (!proofMatches(proof, current, command)) throw fail("Native assignment has not been verified.", 503);
      atomic(db, () => recordVerified(replyRow(row.reply_id), proof));
    } catch (error) {
      atomic(db, () => {
        const current = replyRow(row.reply_id);
        if (current?.lease_token !== token || !activeLease(current)) return;
        if ([401, 403].includes(error.status)) finish(current, dispatched ? "PENDING" : "REJECTED",
          dispatched ? "NATIVE_ASSIGNMENT_REQUIRES_CURRENT_ADMIN_RECONCILIATION" : "ADMIN_AUTHORIZATION_REVOKED");
        else if ([409, 422].includes(error.status)) finish(current, "REJECTED", error.status === 409 ? "STALE_OR_CONFLICTING_ASSIGNMENT" : "ASSIGNMENT_REJECTED");
        else finish(current, "PENDING", "NATIVE_ASSIGNMENT_UNVERIFIED");
      });
    }
    return status(row.reply_id);
  }
  async function process(replyId) {
    const claim = atomic(db, () => {
      let row = replyRow(text(replyId, "reply ID"));
      if (!row) throw fail("Reply not found.", 404);
      if (["VERIFIED", "REJECTED", "CLARIFICATION"].includes(row.state) || activeLease(row)) return null;
      const reconcileOnly = ["EXECUTING", "PENDING"].includes(row.state);
      const token = randomBytes(18).toString("hex");
      row = patchReply(row, { lease_token: token, lease_until: now() + leaseMs });
      return { row, token, reconcileOnly };
    });
    if (!claim) return status(replyId);
    let { row } = claim;
    const { token, reconcileOnly } = claim;
    if (reconcileOnly) return execute(row, token, true);
    try {
      const ctx = await authorize(row);
      const alert = row.alert_id && alertRow(row.alert_id);
      if (!alert || alert.expires_ms <= now()) {
        atomic(db, () => {
          const current = replyRow(replyId);
          if (current.lease_token === token && activeLease(current))
            finish(current, "REJECTED", alert ? "ALERT_EXPIRED" : "EXACT_QUOTE_REQUIRED");
        });
        return status(replyId);
      }
      let parsed = parseSupportAssignmentCommand(row.text_body), originReply = row;
      if (!parsed) {
        atomic(db, () => {
          const current = replyRow(replyId);
          if (current.lease_token === token && activeLease(current)) finish(current, "REJECTED", "ASSIGNMENT_COMMAND_REQUIRED");
        });
        return status(replyId);
      }
      let assignee;
      if (parsed.action === "SELECT") {
        const selection = atomic(db, () => {
          const previous = db.prepare("SELECT * FROM support_message_clarifications WHERE erp_site=? AND clarification_id=?")
            .get(erpSite, parsed.clarificationId);
          if (!previous || previous.alert_id !== row.alert_id || previous.sender_hash !== row.sender_hash ||
              previous.erp_user !== row.erp_user || previous.channel !== row.channel || previous.account_id !== row.account_id ||
              previous.expires_ms <= now() || (previous.consumed_by && previous.consumed_by !== replyId))
            throw fail("Clarification is expired, consumed or does not belong to this sender.", 409);
          const choices = JSON.parse(previous.choices_json), selected = choices[parsed.choice - 1];
          if (!selected) throw fail("Clarification choice is invalid.");
          db.prepare("UPDATE support_message_clarifications SET consumed_by=? WHERE erp_site=? AND clarification_id=? AND (consumed_by IS NULL OR consumed_by=?)")
            .run(replyId, erpSite, parsed.clarificationId, replyId);
          return { parsed: JSON.parse(previous.command_json), selected, origin: replyRow(previous.reply_id) };
        });
        parsed = selection.parsed; assignee = selection.selected.erpUser; originReply = selection.origin;
      }
      if (typeof providers.resolveAssignee !== "function") throw fail("Eligible assignee resolver is unavailable.", 503);
      const resolution = await providers.resolveAssignee(ctx, {
        taskId: alert.task_id, query: assignee || parsed.query, exact: Boolean(assignee),
      });
      if (resolution?.complete !== true || !Array.isArray(resolution.candidates))
        throw fail("Eligible assignee list is incomplete.", 503);
      const candidates = new Map();
      for (const candidate of resolution.candidates) {
        if (candidate?.enabled !== true || candidate.enrolled !== true) continue;
        const user = text(candidate.erpUser, "eligible ERP user");
        if (assignee && user !== assignee) continue;
        candidates.set(user, { erpUser: user, label: text(candidate.label || user, "eligible user label") });
      }
      if (candidates.size !== 1) {
        atomic(db, () => {
          const current = replyRow(replyId);
          if (current.lease_token !== token || !activeLease(current)) return;
          if (candidates.size === 0 || candidates.size > 20) { finish(current, "REJECTED", "ELIGIBLE_ASSIGNEE_NOT_RESOLVED"); return; }
          const clarificationId = randomBytes(24).toString("base64url"),
            expiresMs = Math.min(alert.expires_ms, now() + clarificationMs), choices = [...candidates.values()];
          db.prepare("INSERT INTO support_message_clarifications VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)")
            .run(erpSite, clarificationId, replyId, row.alert_id, row.sender_hash, row.erp_user,
              row.channel, row.account_id, JSON.stringify(parsed), JSON.stringify(choices), expiresMs);
          finish(current, "CLARIFICATION", "AMBIGUOUS_ASSIGNEE", { clarificationId, expiresMs,
            choices: choices.map((value, index) => ({ option: index + 1, label: value.label })) });
        });
        return status(replyId);
      }
      assignee = [...candidates.keys()][0];
      if (parsed.action === "REASSIGN" && parsed.version !== alert.expected_version)
        throw fail("Reassign must quote the current versioned Support alert.", 409);
      const command = { requestId: "msg_" + digest([erpSite, originReply.channel, originReply.account_id, originReply.provider_message_id]),
        taskId: alert.task_id, assignee, action: parsed.action, expectedVersion: alert.expected_version,
        ...(parsed.reason ? { reason: parsed.reason } : {}), channel: row.channel.toUpperCase() };
      await authorize(row);
      atomic(db, () => {
        const current = replyRow(replyId);
        if (current.lease_token !== token || !activeLease(current)) return;
        row = patchReply(current, { command_id: command.requestId, command_json: JSON.stringify(command), state: "READY" });
      });
      if (replyRow(replyId)?.lease_token !== token || !activeLease(replyRow(replyId))) return status(replyId);
      return execute(row, token);
    } catch (error) {
      atomic(db, () => {
        const current = replyRow(replyId);
        if (current?.lease_token !== token || !activeLease(current)) return;
        if ([401, 403, 409, 422].includes(error.status)) finish(current, "REJECTED",
          error.status === 409 ? "STALE_OR_INVALID_CLARIFICATION" : error.status === 403 ? "ADMIN_AUTHORIZATION_REVOKED" : "INVALID_ASSIGNMENT_REPLY");
        else patchReply(current, { state: "RECEIVED", reason: "IDENTITY_OR_RESOLUTION_UNAVAILABLE", lease_token: null, lease_until: 0 });
      });
      return status(replyId);
    }
  }
  async function receive(input) {
    if (input?.authenticated !== true || input.application !== "support" || input.erpSite !== erpSite ||
        !channels.has(input.channel)) throw fail("Authenticated Support channel proof is required.", 403);
    const accountId = text(input.accountId, "provider account"), messageId = text(input.messageId, "provider message ID", 500),
      senderId = text(input.senderId, "sender identity", 320), erpUser = text(input.erpUser, "ERP user"),
      senderHash = digest(senderId);
    if (typeof input.text !== "string" || input.text.length > 4000 || /\u0000/.test(input.text))
      throw fail("Invalid reply body.");
    if (input.quotedMessageId != null) text(input.quotedMessageId, "quoted provider message ID", 500);
    const correlation = correlate(input, senderHash), alertId = correlation.alert?.alert_id || null,
      replyId = "reply_" + digest([erpSite, input.channel, accountId, messageId]),
      bodyHash = digest(input.text),
      payloadHash = digest([input.channel, accountId, messageId, senderHash, erpUser,
        input.quotedMessageId || null, input.channel === "email" ? digest(input.replyToken || "") : null, bodyHash]);
    const pseudo = { erp_user: erpUser, channel: input.channel, account_id: accountId,
      sender_hash: senderHash, provider_message_id: messageId };
    await authorize(pseudo);
    atomic(db, () => {
      const previous = replyRow(replyId);
      if (previous) {
        if (previous.payload_hash !== payloadHash) throw fail("Provider message ID was replayed with a different payload.", 409);
        return;
      }
      db.prepare("INSERT INTO support_message_replies(erp_site,reply_id,channel,account_id,provider_message_id,sender_hash,erp_user,alert_id,body_hash,payload_hash,text_body,state,created_ms,updated_ms,revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,'RECEIVED',?,?,1)")
        .run(erpSite, replyId, input.channel, accountId, messageId, senderHash, erpUser, alertId, bodyHash, payloadHash, input.text, now(), now());
      audit(replyId, null, "REPLY_DURABLY_RECEIVED");
      if (correlation.reason) finish(replyRow(replyId), "REJECTED", correlation.reason);
    });
    return process(replyId);
  }
  const receiptMatches = (proof, row) => proof?.verified === true && proof.erpSite === erpSite &&
    proof.deliveryId === row.delivery_id && proof.idempotencyKey === row.idempotency_key &&
    proof.erpUser === row.erp_user && proof.channel === row.channel &&
    ["ACCEPTED", "DELIVERED", "BOUNCED"].includes(proof.status) &&
    typeof proof.providerId === "string" && proof.providerId.length > 0 && proof.providerId.length <= 500;
  async function dispatch(deliveryId) {
    const claim = atomic(db, () => {
      let row = deliveryRow(text(deliveryId, "delivery ID"));
      if (!row) throw fail("Delivery not found.", 404);
      if (["ACCEPTED", "DELIVERED", "BOUNCED", "REVOKED", "SUPERSEDED"].includes(row.status) || activeLease(row)) return null;
      const relatedReply = replyRow(row.reply_id), payload = JSON.parse(row.payload_json);
      if (row.kind === "ACK" && ((payload.state === "PENDING" && relatedReply.state !== "PENDING") ||
          (payload.state === "CLARIFICATION" && (payload.result?.expiresMs <= now() ||
            db.prepare("SELECT consumed_by FROM support_message_clarifications WHERE erp_site=? AND reply_id=?")
              .get(erpSite, row.reply_id)?.consumed_by)))) {
        patchDelivery(row, { status: "SUPERSEDED", reason: "REPLY_STATE_ADVANCED" }); return null;
      }
      if (providers.dispatchEnabled !== true) {
        patchDelivery(row, { status: ["SENDING", "UNCERTAIN"].includes(row.status) ? "UNCERTAIN" : "BLOCKED", reason: "DISPATCH_DISABLED" });
        return null;
      }
      const uncertain = ["SENDING", "UNCERTAIN"].includes(row.status), token = randomBytes(18).toString("hex");
      row = patchDelivery(row, { status: uncertain ? "UNCERTAIN" : "PREPARING",
        reason: uncertain ? "DELIVERY_CONFIRMATION_LOST" : null, lease_token: token, lease_until: now() + leaseMs });
      return { row, token, uncertain };
    });
    if (!claim) return immutable(deliveryRow(deliveryId) ? {
      deliveryId, status: deliveryRow(deliveryId).status, reason: deliveryRow(deliveryId).reason } : {});
    const { row, token, uncertain } = claim;
    const scope = { erpSite, deliveryId, kind: row.kind, channel: row.channel, erpUser: row.erp_user,
      eventId: row.event_id, idempotencyKey: row.idempotency_key, payload: immutable(JSON.parse(row.payload_json)) };
    try {
      if (typeof providers.verifyRecipient !== "function") throw fail("Recipient verification is unavailable.", 503);
      const verify = async () => {
        const proof = await providers.verifyRecipient(scope);
        if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== row.erp_user) throw fail("Recipient identity is unverified.", 503);
        if (proof.active !== true || (row.kind === "ACK" ? proof.isAdmin !== true : proof.isAssignee !== true))
          throw fail("Recipient is no longer eligible.", 403);
      };
      const verifyAssignment = async () => {
        if (scope.payload.state !== "VERIFIED") return;
        const event = row.kind === "ASSIGNEE" && assignmentSource(row.event_id);
        if (event) {
          const current = await assignmentEventProof(JSON.parse(event.source_json));
          if (!current.current) throw Object.assign(fail("This assignment was superseded.", 409), { superseded: true });
          const recorded = event.proof_json && JSON.parse(event.proof_json);
          if (!recorded || current.nativeToDoId !== recorded.nativeToDoId ||
              current.version !== scope.payload.version || current.eventId !== scope.payload.eventId)
            throw fail("Current native assignment no longer matches the queued notification.", 503);
          return;
        }
        const source = replyRow(row.reply_id);
        if (!source?.command_id || !source.command_json || typeof providers.commandStatus !== "function")
          throw fail("Current native assignment readback is unavailable.", 503);
        const current = await providers.commandStatus(context(source), source.command_id);
        const command = JSON.parse(source.command_json);
        const expectedEvent = row.kind === "ASSIGNEE" ? scope.payload.eventId : scope.payload.result?.eventId;
        if (!proofMatches(current, source, command) || current.eventId !== expectedEvent)
          throw fail("Current native assignment no longer matches the queued confirmation.", 503);
      };
      await verify();
      await verifyAssignment();
      let proof;
      if (uncertain) {
        if (typeof providers.reconcileDelivery !== "function") throw fail("Delivery receipt reconciliation is unavailable.", 503);
        proof = await providers.reconcileDelivery(scope);
      } else {
        if (typeof providers.prepareDelivery !== "function" || typeof providers.sendDelivery !== "function")
          throw fail("Reviewed transport adapter is unavailable.", 503);
        const prepared = await providers.prepareDelivery(scope);
        if (prepared?.verified !== true || prepared.erpSite !== erpSite || prepared.erpUser !== row.erp_user ||
            prepared.channel !== row.channel || prepared.ready !== true) throw fail("Reviewed recipient transport is unavailable.", 503);
        await verify();
        await verifyAssignment();
        const current = deliveryRow(deliveryId);
        if (current.lease_token !== token || !activeLease(current)) return immutable({ deliveryId, status: current.status });
        patchDelivery(current, { status: "SENDING", attempts: current.attempts + 1 });
        audit(row.reply_id, deliveryId, "DELIVERY_DISPATCHED");
        proof = await providers.sendDelivery({ ...scope, routingProof: prepared.routingProof });
      }
      const current = deliveryRow(deliveryId);
      if (current.lease_token !== token || !activeLease(current)) return immutable({ deliveryId, status: current.status });
      if (!receiptMatches(proof, current) || (current.provider_id && current.provider_id !== proof.providerId))
        throw fail("Exact delivery receipt is unverified.", 503);
      patchDelivery(current, { status: proof.status, provider_id: proof.providerId, reason: null, lease_token: null, lease_until: 0 });
      audit(row.reply_id, deliveryId, "DELIVERY_" + proof.status);
    } catch (error) {
      const current = deliveryRow(deliveryId);
      if (current.lease_token === token && activeLease(current)) {
        const inFlight = ["SENDING", "UNCERTAIN"].includes(current.status);
        patchDelivery(current, { status: error.superseded && !inFlight ? "SUPERSEDED" : error.status === 403 ? "REVOKED" : inFlight ? "UNCERTAIN" : "BLOCKED",
          reason: error.superseded && !inFlight ? "ASSIGNMENT_SUPERSEDED" : error.status === 403 ? "RECIPIENT_AUTHORIZATION_REVOKED" : inFlight ? "DELIVERY_UNVERIFIED" : "TRANSPORT_UNAVAILABLE",
          lease_token: null, lease_until: 0 });
      }
    }
    const result = deliveryRow(deliveryId);
    return immutable({ deliveryId, status: result.status, reason: result.reason });
  }
  async function processDeliveries({ limit = 100 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw fail("Invalid delivery batch.");
    const results = [];
    const lane = async channel => {
      // Independent per-channel selection prevents blocked WhatsApp backlog
      // consuming the complete shared batch and starving email confirmations.
      const rows = db.prepare("SELECT delivery_id FROM support_message_deliveries WHERE erp_site=? AND channel=? AND status NOT IN ('ACCEPTED','DELIVERED','BOUNCED','REVOKED','SUPERSEDED') ORDER BY updated_ms,delivery_id LIMIT ?").all(erpSite, channel, limit);
      for (const row of rows) results.push(await dispatch(row.delivery_id));
    };
    const lanes = await Promise.allSettled([lane("whatsapp"), lane("email")]);
    if (lanes.some(result => result.status === "rejected")) throw fail("Message delivery worker requires reconciliation.", 503);
    return immutable({ processed: results.length, results });
  }
  async function processReplies({ limit = 100 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw fail("Invalid reply batch.");
    const rows = db.prepare("SELECT reply_id FROM support_message_replies WHERE erp_site=? AND state IN ('RECEIVED','READY','EXECUTING','PENDING') ORDER BY updated_ms,reply_id LIMIT ?").all(erpSite, limit);
    const results = [];
    for (const row of rows) results.push(await process(row.reply_id));
    return immutable({ processed: results.length, results });
  }
  return Object.freeze({ registerAlert, receive, process, processReplies, status, dispatch, processDeliveries,
    enqueueAssignmentEvent, processAssignmentEvents });
}
