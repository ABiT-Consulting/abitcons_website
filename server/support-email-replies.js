import { createHash, randomUUID } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";

const fail = (message, status = 422) => Object.assign(new Error(message), { status });
const digest = value => createHash("sha256").update(value).digest("hex");
const canonical = (value, max = 300) => typeof value === "string" && value.length > 0 &&
  value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
const email = value => {
  if (!canonical(value, 320) || !/^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/.test(value)) throw fail("Invalid canonical email address.");
  return value.toLowerCase();
};
const messageId = value => {
  if (!canonical(value, 500) || !/^<[^<>\s]+@[^<>\s]+>$/.test(value)) throw fail("Invalid email Message-ID.");
  return value;
};
function normalizedHeaders(headers = {}) {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) throw fail("Invalid trusted email header map.");
  const result = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (!/^[a-z0-9-]{1,100}$/.test(name) || typeof value !== "string" || value.length > 8000 ||
        /[\r\n\u0000]/.test(value) || Object.hasOwn(result, name)) throw fail("Ambiguous or invalid email headers.");
    result[name] = value;
  }
  return result;
}

/** Only the newest authored plain text can reach the assignment parser. */
export function extractSupportEmailCommand({ textBody, subject = "", headers = {}, from, hasForwardedAttachment = false } = {}) {
  const h = normalizedHeaders(headers);
  if (typeof textBody !== "string" || textBody.length > 64000) return { text: "", reason: "PLAIN_TEXT_REQUIRED" };
  if (hasForwardedAttachment || /^\s*fwd?\s*:/i.test(subject) ||
      /(?:^|\n)\s*(?:-+\s*forwarded message\s*-+|begin forwarded message:)\s*/i.test(textBody))
    return { text: "", reason: "FORWARDED_MESSAGE_REJECTED" };
  if ((h["auto-submitted"] && h["auto-submitted"].trim().toLowerCase() !== "no") ||
      h["x-auto-response-suppress"] || h["x-support-ack"] || h["list-id"] ||
      /^(?:bulk|junk|list)$/i.test(h.precedence || "") || h["return-path"] === "<>" ||
      /(?:multipart\/report|report-type\s*=)/i.test(h["content-type"] || "") ||
      /(?:mailer-daemon|postmaster|no-reply|noreply)@/i.test(from || ""))
    return { text: "", reason: "AUTOMATED_OR_BOUNCE_REJECTED" };
  const authored = [];
  for (const line of textBody.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*>/.test(line) || /^\s*On .{1,400}wrote:\s*$/i.test(line) ||
        /^\s*-{2,}\s*Original Message\s*-{2,}\s*$/i.test(line) ||
        /^\s*(?:From|Sent|To|Subject):\s+/i.test(line) ||
        /^--\s*$/.test(line) || /^\s*(?:sent from my|best regards[,!]?\s*$|regards[,!]?\s*$|thanks[,!]?\s*$)/i.test(line)) break;
    authored.push(line);
  }
  const text = authored.join("\n").trim();
  return { text: text.length <= 4000 ? text : "", reason: text.length > 4000 ? "COMMAND_TOO_LONG" : text ? null : "NO_NEW_AUTHORED_TEXT" };
}
function validatedScope(input) {
  if (input?.reviewed !== true || input.application !== "support" ||
      !["accountId", "inboxId", "folder", "consumerId"].every(key => canonical(input[key])))
    throw fail("An exact reviewed Support inbox/folder/consumer scope is required.", 503);
  return Object.freeze({ application: "support", accountId: input.accountId, inboxId: input.inboxId,
    folder: input.folder, consumerId: input.consumerId });
}
const scopeMatches = (proof, scope, erpSite) => proof?.verified === true && proof.erpSite === erpSite &&
  Object.keys(scope).every(key => proof[key] === scope[key]);

/**
 * verifyIngress must authenticate the transport independently of SMTP From and
 * Authentication-Results supplied by the sender, then parse the exact raw bytes.
 */
export function createSupportEmailReplies({
  erpSite: configuredSite, commands, scope: configuredScope, providers = {}, maximumBytes = 1024 * 1024,
} = {}) {
  const erpSite = normalizeErpSite(configuredSite), scope = validatedScope(configuredScope);
  if (!commands || typeof commands.receive !== "function" || !canonical(configuredScope.ingressRef) ||
      !canonical(configuredScope.replyDomain) || !canonical(configuredScope.replyLocalPart) ||
      !/^[a-zA-Z0-9._-]+$/.test(configuredScope.replyLocalPart) ||
      !Number.isInteger(maximumBytes) || maximumBytes < 1024 || maximumBytes > 10 * 1024 * 1024)
    throw fail("Approved email ingress and reply-address references are required.", 503);
  const replyDomain = configuredScope.replyDomain.toLowerCase(), replyPrefix = configuredScope.replyLocalPart.toLowerCase() + "+";
  async function receive({ rawMessage, transportContext } = {}) {
    if (!Buffer.isBuffer(rawMessage) || !rawMessage.length || rawMessage.length > maximumBytes)
      throw fail("Email body is empty or exceeds the configured bound.", rawMessage?.length > maximumBytes ? 413 : 400);
    if (typeof providers.verifyIngress !== "function") throw fail("Trusted email ingress is unavailable.", 503);
    const rawHash = digest(rawMessage);
    const proof = await providers.verifyIngress({ erpSite, ...scope, reference: configuredScope.ingressRef,
      rawMessage, transportContext });
    if (!scopeMatches(proof, scope, erpSite) || proof.bodySha256 !== rawHash ||
        proof.senderAuthenticated !== true || !proof.message) throw fail("Trusted email sender/ingress proof is invalid.", 401);
    const message = proof.message, senderId = email(proof.authenticatedSender);
    if (email(message.from) !== senderId) throw fail("Authenticated sender does not match the authored sender.", 403);
    const id = messageId(message.messageId), recipient = email(message.envelopeTo);
    const [local, domain] = recipient.split("@");
    if (domain !== replyDomain || !local.startsWith(replyPrefix)) throw fail("Email is outside the Support reply namespace.", 403);
    const replyToken = message.envelopeTo.split("@")[0].slice(replyPrefix.length);
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(replyToken)) throw fail("Email reply token is missing or malformed.", 403);
    const references = message.references ?? [];
    if (!Array.isArray(references) || references.length > 50) throw fail("Invalid References header.");
    references.forEach(messageId);
    const replies = message.inReplyTo == null ? [] : Array.isArray(message.inReplyTo) ? message.inReplyTo : [message.inReplyTo];
    if (replies.length > 1) throw fail("Ambiguous In-Reply-To header.");
    replies.forEach(messageId);
    const quotedMessageId = replies[0] || references.at(-1) || null;
    if (replies[0] && references.length && references.at(-1) !== replies[0])
      throw fail("Email thread headers disagree.", 409);
    if (typeof providers.resolveSender !== "function") throw fail("Current email sender mapping is unavailable.", 503);
    const sender = await providers.resolveSender({ erpSite, ...scope, channel: "email", senderId });
    if (sender?.verified !== true || sender.erpSite !== erpSite || sender.channel !== "email" ||
        sender.accountId !== scope.accountId || sender.senderId !== senderId || !canonical(sender.erpUser, 140))
      throw fail("Email sender identity is unverified.", 403);
    const authored = extractSupportEmailCommand({ textBody: message.textBody, subject: message.subject,
      headers: message.headers, from: senderId, hasForwardedAttachment: message.hasForwardedAttachment === true });
    const result = await commands.receive({ authenticated: true, application: "support", erpSite,
      channel: "email", accountId: scope.accountId, messageId: id, senderId, erpUser: sender.erpUser,
      quotedMessageId, replyToken, text: authored.reason ? "" : authored.text });
    return Object.freeze({ ...result, parserReason: authored.reason });
  }
  return Object.freeze({ receive });
}

/**
 * Durable ascending full-backlog reader. The adapter must return a complete page
 * from the exact named folder. There is no default-INBOX fallback, Seen mutation,
 * newest-N cap, Hafilat cursor, or mailbox ownership change.
 */
export function createSupportEmailInboxConsumer({
  db, erpSite: configuredSite, scope: configuredScope, handler, providers = {}, clock = Date.now, leaseMs = 120000,
} = {}) {
  const erpSite = normalizeErpSite(configuredSite), scope = validatedScope(configuredScope);
  if (!db || typeof handler?.receive !== "function" || typeof clock !== "function" ||
      !Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > 900000) throw fail("Invalid Support inbox consumer.");
  const scopeKey = digest(JSON.stringify([erpSite, scope.accountId, scope.inboxId, scope.folder, scope.consumerId]));
  const now = () => { const value = clock(); if (!Number.isSafeInteger(value) || value < 0) throw fail("Invalid inbox server clock.", 503); return value; };
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_email_consumer_ownership(
      erp_site TEXT NOT NULL,account_id TEXT NOT NULL,inbox_id TEXT NOT NULL,folder TEXT NOT NULL,
      consumer_id TEXT NOT NULL,PRIMARY KEY(erp_site,account_id,inbox_id,folder));
    CREATE TABLE IF NOT EXISTS support_email_cursors(
      erp_site TEXT NOT NULL,scope_key TEXT NOT NULL,uid_validity INTEGER,last_uid INTEGER NOT NULL DEFAULT 0,
      lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,updated_ms INTEGER NOT NULL,
      PRIMARY KEY(erp_site,scope_key));
    CREATE TABLE IF NOT EXISTS support_email_ingest_receipts(
      erp_site TEXT NOT NULL,scope_key TEXT NOT NULL,uid_validity INTEGER NOT NULL,uid INTEGER NOT NULL,
      body_hash TEXT NOT NULL,reply_id TEXT,outcome TEXT NOT NULL,created_ms INTEGER NOT NULL,
      PRIMARY KEY(erp_site,scope_key,uid_validity,uid));
  `);
  const receiptFields = new Set(db.prepare("PRAGMA table_info(support_email_ingest_receipts)").all().map(row => row.name));
  for (const [name, declaration] of [
    ["receipt_kind", "TEXT NOT NULL DEFAULT 'FULL_MIME'"], ["native_size", "INTEGER"],
    ["metadata_json", "TEXT"], ["metadata_hash", "TEXT"],
  ]) if (!receiptFields.has(name)) db.exec("ALTER TABLE support_email_ingest_receipts ADD COLUMN " + name + " " + declaration);
  db.prepare("INSERT OR IGNORE INTO support_email_consumer_ownership VALUES(?,?,?,?,?)")
    .run(erpSite, scope.accountId, scope.inboxId, scope.folder, scope.consumerId);
  const owner = db.prepare("SELECT consumer_id FROM support_email_consumer_ownership WHERE erp_site=? AND account_id=? AND inbox_id=? AND folder=?")
    .get(erpSite, scope.accountId, scope.inboxId, scope.folder);
  if (owner.consumer_id !== scope.consumerId) throw fail("This Support inbox folder already belongs to another reviewed consumer.", 409);
  db.prepare("INSERT OR IGNORE INTO support_email_cursors(erp_site,scope_key,updated_ms) VALUES(?,?,?)").run(erpSite, scopeKey, now());
  const cursor = () => db.prepare("SELECT * FROM support_email_cursors WHERE erp_site=? AND scope_key=?").get(erpSite, scopeKey);
  const owned = token => { const row = cursor(); return row.lease_token === token && row.lease_until > now(); };
  const status = () => { const row = cursor(); return Object.freeze({ uidValidity: row.uid_validity, lastUid: row.last_uid }); };
  async function run({ pageSize = 100, maxPages = 20 } = {}) {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000 ||
        !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100) throw fail("Invalid inbox paging bounds.");
    const token = randomUUID(), stamp = now();
    const claimed = db.prepare("UPDATE support_email_cursors SET lease_token=?,lease_until=?,updated_ms=? WHERE erp_site=? AND scope_key=? AND lease_until<=?")
      .run(token, stamp + leaseMs, stamp, erpSite, scopeKey, stamp);
    if (claimed.changes !== 1) return Object.freeze({ state: "BUSY", ...status(), processed: 0, hasMore: true });
    let processed = 0, pages = 0, hasMore = true;
    try {
      if (typeof providers.inspectMailbox !== "function" || typeof providers.listPage !== "function")
        throw fail("Approved inbox reader is unavailable.", 503);
      const inspected = await providers.inspectMailbox({ erpSite, ...scope });
      if (!scopeMatches(inspected, scope, erpSite) || !Number.isSafeInteger(inspected.uidValidity) || inspected.uidValidity < 1)
        throw fail("Exact mailbox identity/UIDVALIDITY is unverified.", 503);
      if (!owned(token)) throw fail("Inbox lease expired before inspection.", 409);
      if (cursor().uid_validity !== inspected.uidValidity)
        db.prepare("UPDATE support_email_cursors SET uid_validity=?,last_uid=0,updated_ms=? WHERE erp_site=? AND scope_key=? AND lease_token=?")
          .run(inspected.uidValidity, now(), erpSite, scopeKey, token);
      while (pages < maxPages && hasMore) {
        const afterUid = cursor().last_uid;
        const page = await providers.listPage({ erpSite, ...scope, uidValidity: inspected.uidValidity, afterUid, pageSize });
        if (!scopeMatches(page, scope, erpSite) || page.uidValidity !== inspected.uidValidity ||
            page.complete !== true || !Array.isArray(page.messages) || page.messages.length > pageSize ||
            typeof page.hasMore !== "boolean" || (page.hasMore && page.messages.length === 0))
          throw fail("Mailbox page is incomplete or changed UIDVALIDITY.", 503);
        if (!owned(token)) throw fail("Inbox lease expired during page read.", 409);
        let previousUid = afterUid;
        const rejectionMetadata = item => {
          const proof = item.rejection;
          if (item.rawMessage != null || !scopeMatches(proof, scope, erpSite) ||
              proof.uidValidity !== inspected.uidValidity || proof.uid !== item.uid || proof.bodyRead !== false ||
              !Number.isSafeInteger(proof.nativeSize) || proof.nativeSize < 0 ||
              !Number.isInteger(proof.maximumBytes) || proof.maximumBytes < 1024 || proof.maximumBytes > 10 * 1024 * 1024 ||
              !(proof.reason === "EMPTY" && proof.nativeSize === 0 ||
                proof.reason === "OVERSIZE" && proof.nativeSize > proof.maximumBytes))
            throw fail("The body-not-read quarantine metadata is unverified.", 503);
          return { erpSite, ...scope, uidValidity: inspected.uidValidity, uid: item.uid,
            nativeSize: proof.nativeSize, maximumBytes: proof.maximumBytes, reason: proof.reason, bodyRead: false };
        };
        for (const item of page.messages) {
          if (!Number.isSafeInteger(item.uid) || item.uid <= previousUid)
            throw fail("Mailbox page is not a complete ascending UID range.", 503);
          if (item.rejection) rejectionMetadata(item);
          else if (!Buffer.isBuffer(item.rawMessage) || item.rawMessage.length === 0 || item.rawMessage.length > 10 * 1024 * 1024)
            throw fail("Mailbox page has neither complete MIME nor reviewed quarantine metadata.", 503);
          previousUid = item.uid;
        }
        for (const item of page.messages) {
          if (!owned(token)) throw fail("Inbox lease expired before ingest.", 409);
          const metadata = item.rejection ? rejectionMetadata(item) : null;
          const receiptKind = metadata ? "NATIVE_SIZE_ONLY" : "FULL_MIME";
          const bodyHash = metadata ? "" : digest(item.rawMessage);
          const metadataJson = metadata ? JSON.stringify(metadata) : null;
          const metadataHash = metadataJson ? digest(metadataJson) : null;
          const nativeSize = metadata ? metadata.nativeSize : item.rawMessage.length;
          const existing = db.prepare("SELECT * FROM support_email_ingest_receipts WHERE erp_site=? AND scope_key=? AND uid_validity=? AND uid=?")
            .get(erpSite, scopeKey, inspected.uidValidity, item.uid);
          if (existing && (existing.body_hash !== bodyHash || existing.receipt_kind !== receiptKind ||
              metadata && (existing.metadata_hash !== metadataHash || existing.native_size !== nativeSize)))
            throw fail("Mailbox UID content or retained quarantine provenance changed.", 409);
          let replyId = existing?.reply_id || null, outcome = existing?.outcome || null;
          if (!existing && metadata) {
            // No body was downloaded or parsed. This receipt is native size/UID
            // evidence only and must never masquerade as a full MIME hash.
            outcome = "QUARANTINED_BODY_NOT_READ_" + metadata.reason;
          } else if (!existing) {
            try {
              const result = await handler.receive({ rawMessage: item.rawMessage, transportContext: item.transportContext });
              if (!result || typeof result.replyId !== "string" ||
                  !["RECEIVED", "READY", "EXECUTING", "PENDING", "VERIFIED", "REJECTED", "CLARIFICATION"].includes(result.state))
                throw fail("Inbound reply persistence is unverified.", 503);
              replyId = result.replyId; outcome = result.state;
            } catch (error) {
              if (![400, 401, 403, 409, 413, 422].includes(error.status)) throw error;
              outcome = "QUARANTINED_" + error.status;
            }
          }
          if (!owned(token)) throw fail("Inbox lease expired after durable reply ingest.", 409);
          db.exec("SAVEPOINT support_email_cursor");
          try {
            db.prepare("INSERT OR IGNORE INTO support_email_ingest_receipts(erp_site,scope_key,uid_validity,uid,body_hash,reply_id,outcome,created_ms,receipt_kind,native_size,metadata_json,metadata_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
              .run(erpSite, scopeKey, inspected.uidValidity, item.uid, bodyHash, replyId, outcome, now(),
                receiptKind, nativeSize, metadataJson, metadataHash);
            const updated = db.prepare("UPDATE support_email_cursors SET last_uid=?,lease_until=?,updated_ms=? WHERE erp_site=? AND scope_key=? AND uid_validity=? AND lease_token=? AND last_uid<?")
              .run(item.uid, now() + leaseMs, now(), erpSite, scopeKey, inspected.uidValidity, token, item.uid);
            if (updated.changes !== 1) throw fail("Inbox cursor changed concurrently.", 409);
            db.exec("RELEASE SAVEPOINT support_email_cursor");
          } catch (error) { db.exec("ROLLBACK TO SAVEPOINT support_email_cursor"); db.exec("RELEASE SAVEPOINT support_email_cursor"); throw error; }
          processed++;
        }
        pages++; hasMore = page.hasMore;
      }
      return Object.freeze({ state: hasMore ? "BACKLOG_PENDING" : "CAUGHT_UP", processed, pages, hasMore, ...status() });
    } finally {
      db.prepare("UPDATE support_email_cursors SET lease_token=NULL,lease_until=0,updated_ms=? WHERE erp_site=? AND scope_key=? AND lease_token=?")
        .run(now(), erpSite, scopeKey, token);
    }
  }
  return Object.freeze({ run, status });
}
