import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { normalizeErpSite } from "./support-work-items.js";

// Protocol contracts: nodemailer.com/smtp, nodemailer.com/message,
// imapflow.com/docs/api/imapflow-client, nodemailer.com/extras/mailparser.
// Dependencies are loaded only when a configured operation is explicitly invoked.
const fail = (message, code = "SUPPORT_EMAIL_UNAVAILABLE", status = 503) =>
  Object.assign(new Error(message), { code, status });
const canonical = (value, max = 500) => typeof value === "string" && value.length > 0 &&
  value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const hash = value => createHash("sha256").update(value).digest("hex");
const frozenCopy = value => {
  const result = JSON.parse(JSON.stringify(value));
  const freeze = item => { if (item && typeof item === "object") {
    for (const child of Object.values(item)) freeze(child); Object.freeze(item);
  } };
  freeze(result); return result;
};
function address(value, preserveCase = false) {
  if (!canonical(value, 320) || !/^[^<>,;:\s@]+@[^<>,;:\s@]+\.[^<>,;:\s@]+$/.test(value))
    throw fail("An exact single email address is required.", "SUPPORT_EMAIL_ADDRESS_INVALID", 422);
  return preserveCase ? value : value.toLowerCase();
}
function exactMessageId(value) {
  if (!canonical(value, 500) || !/^<[^<>\s]+@[^<>\s]+>$/.test(value))
    throw fail("An exact retained Message-ID is required.", "SUPPORT_EMAIL_MESSAGE_ID_INVALID", 422);
  return value;
}
function positiveInteger(value, maximum = Number.MAX_SAFE_INTEGER) {
  const converted = typeof value === "bigint" ? Number(value) : value;
  if (!Number.isSafeInteger(converted) || converted < 1 || converted > maximum)
    throw fail("The native mailbox identity is not a safe positive integer.", "SUPPORT_EMAIL_UID_INVALID");
  return converted;
}
function host(value) {
  return canonical(value, 253) && (isIP(value) > 0 ||
    /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(value));
}
function protocolSettings(value) {
  if (!value || value.reviewed !== true || !host(value.host) ||
      !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
      !["TLS", "STARTTLS"].includes(value.security) || !canonical(value.usernameRef) ||
      Number(Boolean(value.passwordRef)) + Number(Boolean(value.accessTokenRef)) !== 1 ||
      [value.passwordRef, value.accessTokenRef].some(v => v !== undefined && !canonical(v)) ||
      value.servername !== undefined && !host(value.servername) ||
      isIP(value.host) > 0 && !value.servername ||
      value.timeoutMs !== undefined && (!Number.isInteger(value.timeoutMs) || value.timeoutMs < 5000 || value.timeoutMs > 120000))
    throw fail("An explicit reviewed TLS protocol endpoint and credential references are required.");
  return value;
}

/** Validates protocol structure only: no credential file, mailbox or SMTP access. */
export function validateSupportEmailTransportSettings(settings) {
  if (!settings || settings.provider !== "SMTP_IMAP" || settings.reviewed !== true ||
      !["accountId", "inboxId", "folder", "consumerId", "transportRef", "ingressRef", "replyLocalPart", "replyDomain"]
        .every(k => canonical(settings[k])) || !settings.smtp && !settings.imap)
    throw fail("A reviewed Support SMTP/IMAP configuration is required.");
  address(settings.fromAddress);
  if (!/^[a-zA-Z0-9._-]+$/.test(settings.replyLocalPart) ||
      !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(settings.replyDomain))
    throw fail("An exact Support reply namespace is required.");
  if (settings.smtp) protocolSettings(settings.smtp);
  if (settings.imap) {
    protocolSettings(settings.imap);
    if (!canonical(settings.inboxAdapterRef) || settings.imap.ownershipReviewed !== true)
      throw fail("The exact folder/consumer ownership must be reviewed before configuring an inbox reader.");
  }
  const archive = settings.receiptArchive;
  if (archive && (!settings.imap || archive.reviewed !== true || archive.readOnly !== true ||
      archive.semantics !== "SMTP_ACCEPTANCE_ARCHIVE" || archive.authoritativeAcceptanceReviewed !== true ||
      !canonical(archive.folder) || !canonical(settings.receiptLookupRef)))
    throw fail("Receipt lookup requires an authoritative SMTP-acceptance archive; a Sent copy alone is insufficient.");
  if (settings.maximumBytes !== undefined && (!Number.isInteger(settings.maximumBytes) ||
      settings.maximumBytes < 1024 || settings.maximumBytes > 1024 * 1024))
    throw fail("The inbound MIME bound must fit the existing reply handler.");
  return settings;
}

const checkedHeaders = new Set(["from", "sender", "message-id", "in-reply-to", "references", "subject",
  "auto-submitted", "x-auto-response-suppress", "x-support-ack", "list-id", "precedence", "return-path", "content-type"]);
function uniqueDecisionHeaders(raw) {
  const prefix = raw.subarray(0, Math.min(raw.length, 65540)).toString("latin1");
  const end = prefix.search(/\r?\n\r?\n/);
  if (end < 0 || end > 65536) throw fail("The MIME header block is missing or too large.", "SUPPORT_EMAIL_MIME_INVALID", 422);
  const lines = prefix.slice(0, end).replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
  const headers = {};
  for (const line of lines) {
    const separator = line.indexOf(":");
    if (separator < 1 || /[\r\n\u0000]/u.test(line))
      throw fail("Malformed MIME headers.", "SUPPORT_EMAIL_MIME_INVALID", 422);
    const key = line.slice(0, separator).toLowerCase();
    if (!/^[a-z0-9-]{1,100}$/.test(key)) throw fail("Malformed MIME header name.", "SUPPORT_EMAIL_MIME_INVALID", 422);
    if (!checkedHeaders.has(key)) continue; // Received and other diagnostic headers may legitimately repeat.
    const value = line.slice(separator + 1).trim();
    if (Object.hasOwn(headers, key) || value.length > 8000)
      throw fail("An identity or command-decision header is ambiguous.", "SUPPORT_EMAIL_MIME_INVALID", 422);
    headers[key] = value;
  }
  if (!headers.from || !headers["message-id"])
    throw fail("The authored sender and Message-ID are required.", "SUPPORT_EMAIL_MIME_INVALID", 422);
  return headers;
}
function oneMailbox(parsed, name) {
  if (!parsed || !Array.isArray(parsed.value) || parsed.value.length !== 1 || parsed.value[0].group)
    throw fail("The " + name + " mailbox is ambiguous.", "SUPPORT_EMAIL_MIME_INVALID", 422);
  return address(parsed.value[0].address);
}
async function parseMessage(rawMessage, maximumBytes) {
  if (!Buffer.isBuffer(rawMessage) || !rawMessage.length || rawMessage.length > maximumBytes)
    throw fail("The raw MIME body exceeds its approved bound.", "SUPPORT_EMAIL_MIME_INVALID", 413);
  const headers = uniqueDecisionHeaders(rawMessage);
  const { simpleParser } = await import("mailparser");
  let parsed;
  try { parsed = await simpleParser(rawMessage, { skipHtmlToText: true, skipTextToHtml: true,
    skipImageLinks: true, keepDeliveryStatus: true, checksumAlgo: "sha256", maxHtmlLengthToParse: maximumBytes }); }
  catch { throw fail("The raw MIME message cannot be parsed.", "SUPPORT_EMAIL_MIME_INVALID", 422); }
  const from = oneMailbox(parsed.from, "authored sender"), messageId = exactMessageId(parsed.messageId);
  const references = parsed.references == null ? [] : Array.isArray(parsed.references) ? parsed.references : [parsed.references];
  if (references.length > 50) throw fail("The message has too many thread references.", "SUPPORT_EMAIL_MIME_INVALID", 422);
  references.forEach(exactMessageId);
  const inReplyTo = parsed.inReplyTo == null ? null : exactMessageId(parsed.inReplyTo);
  if (headers["message-id"].trim() !== messageId ||
      headers["in-reply-to"] && headers["in-reply-to"].trim() !== inReplyTo)
    throw fail("Parsed thread identity is ambiguous.", "SUPPORT_EMAIL_MIME_INVALID", 422);
  return { parsed, message: { from, messageId, inReplyTo, references,
    textBody: typeof parsed.text === "string" ? parsed.text : "",
    subject: typeof parsed.subject === "string" ? parsed.subject : "", headers,
    hasForwardedAttachment: (parsed.attachments || []).some(a =>
      /^message\/(?:rfc822|global)$/i.test(a.contentType || "") || /\.eml$/i.test(a.filename || "")) } };
}

/**
 * Configuring these adapters never connects. The outer durable outbox owns
 * dispatch claims and unknown outcomes. SMTP is attempted once, with no retries.
 * IMAP is EXAMINE-only and never appends a Sent copy, marks Seen or changes flags.
 * An authenticated mailbox is not proof of the author's identity.
 */
export function createSupportEmailTransport({
  settings: supplied, erpSite, environment = "DEV", resolveSecret,
  ingressVerifier = null, checkConfiguration = () => {}, clock = Date.now,
} = {}) {
  if (normalizeErpSite(erpSite) !== erpSite || !["DEV", "PRODUCTION"].includes(environment) ||
      typeof resolveSecret !== "function" || typeof checkConfiguration !== "function" || typeof clock !== "function")
    throw fail("Exact server-owned email scope and credential resolver are required.");
  const settings = frozenCopy(validateSupportEmailTransportSettings(supplied));
  const scope = Object.freeze({ application: "support", erpSite, accountId: settings.accountId,
    inboxId: settings.inboxId, folder: settings.folder, consumerId: settings.consumerId });
  const maximumBytes = settings.maximumBytes || 1024 * 1024;
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw fail("The email server clock is invalid.");
    return value;
  };
  const check = value => {
    checkConfiguration();
    if (!value || Object.keys(scope).some(k => value[k] !== scope[k]))
      throw fail("The request is outside the exact reviewed Support mailbox.", "SUPPORT_EMAIL_SCOPE_DENIED", 403);
  };
  const checkAccount = value => {
    checkConfiguration();
    if (value?.application !== "support" || value.erpSite !== erpSite || value.accountId !== settings.accountId)
      throw fail("The request is outside the reviewed Support email account.", "SUPPORT_EMAIL_SCOPE_DENIED", 403);
  };
  const authFor = async protocol => {
    checkConfiguration();
    const user = await resolveSecret(protocol.usernameRef);
    const credential = await resolveSecret(protocol.passwordRef || protocol.accessTokenRef);
    if (!canonical(user, 320) || typeof credential !== "string" || !credential.length || credential.length > 65536)
      throw fail("Reviewed email credentials are unavailable.");
    checkConfiguration();
    return protocol.passwordRef ? { user, pass: credential } : { user, accessToken: credential };
  };
  async function withMailbox(folder, run) {
    checkConfiguration();
    const protocol = settings.imap, auth = await authFor(protocol);
    const { ImapFlow } = await import("imapflow"), timeout = protocol.timeoutMs || 30000;
    const client = new ImapFlow({ host: protocol.host, port: protocol.port, secure: protocol.security === "TLS",
      ...(protocol.security === "STARTTLS" ? { doSTARTTLS: true } : {}),
      servername: protocol.servername || protocol.host, auth, tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
      logger: false, logRaw: false, emitLogs: false, disableAutoIdle: true,
      connectionTimeout: timeout, greetingTimeout: timeout, socketTimeout: timeout,
      maxLiteralSize: maximumBytes + 65536, maxLineLength: 2 * 1024 * 1024,
      maxResponseSize: Math.max(2 * 1024 * 1024, maximumBytes + 131072), idHashAlgorithm: "sha256" });
    let lock, expired = false;
    const timer = setTimeout(() => { expired = true; client.close(); }, timeout);
    // EventEmitter errors must not become unhandled or expose credentials.
    client.on("error", () => {});
    try {
      await client.connect();
      checkConfiguration();
      lock = await client.getMailboxLock(folder, { readOnly: true, acquireTimeout: timeout });
      if (expired || !client.mailbox || client.mailbox.path !== folder || client.mailbox.readOnly !== true)
        throw fail("The exact read-only mailbox was not established.", "SUPPORT_EMAIL_MAILBOX_UNVERIFIED");
      const uidValidity = positiveInteger(client.mailbox.uidValidity);
      const result = await run(client, uidValidity);
      checkConfiguration();
      if (expired || !client.mailbox || positiveInteger(client.mailbox.uidValidity) !== uidValidity)
        throw fail("The mailbox changed or its read deadline expired.", "SUPPORT_EMAIL_MAILBOX_CHANGED");
      return result;
    } catch (error) {
      if (String(error?.code || "").startsWith("SUPPORT_EMAIL_")) throw error;
      throw fail("The approved read-only mailbox operation did not complete.", "SUPPORT_EMAIL_MAILBOX_UNAVAILABLE");
    } finally {
      clearTimeout(timer);
      try { lock?.release(); } catch { /* No mailbox mutation or retry. */ }
      client.close(); // LOGOUT is not needed to establish a read result.
    }
  }
  const emailClient = settings.smtp ? Object.freeze({
    reviewed: true, reference: settings.transportRef, preservesMessageId: true, preservesReplyTo: true,
    noRetryAfterDispatch: true,
    async send(request) {
      checkAccount(request);
      if (request.reference !== settings.transportRef || !canonical(request.idempotencyKey, 1000))
        throw fail("The exact retained outbound intent is required.", "SUPPORT_EMAIL_SCOPE_DENIED", 403);
      const message = request.message;
      if (!message || address(message.fromAddress) !== address(settings.fromAddress) ||
          !canonical(message.subject, 998) || typeof message.textBody !== "string" || message.textBody.length > 64000)
        throw fail("The approved plaintext message is invalid.", "SUPPORT_EMAIL_MESSAGE_INVALID", 422);
      const recipient = address(message.recipient), retainedId = exactMessageId(message.messageId);
      const replyTo = address(message.replyTo, true), [local, domain] = replyTo.split("@");
      const prefix = settings.replyLocalPart + "+";
      if (domain.toLowerCase() !== settings.replyDomain.toLowerCase() ||
          local !== settings.replyLocalPart && !(local.startsWith(prefix) && /^[A-Za-z0-9_-]{32,128}$/.test(local.slice(prefix.length))))
        throw fail("Reply-To is outside the reviewed Support namespace.", "SUPPORT_EMAIL_SCOPE_DENIED", 403);
      const references = message.references || [];
      if (!Array.isArray(references) || references.length > 50) throw fail("Invalid outgoing thread references.");
      references.forEach(exactMessageId);
      const inReplyTo = message.inReplyTo == null ? undefined : exactMessageId(message.inReplyTo);
      if (inReplyTo && references.at(-1) !== inReplyTo) throw fail("Outgoing thread headers disagree.");
      const headers = {};
      for (const [key, value] of Object.entries(message.headers || {})) {
        if (!["X-Support-ACK", "Auto-Submitted"].includes(key) || !canonical(value, 200))
          throw fail("Unreviewed outgoing message headers.", "SUPPORT_EMAIL_MESSAGE_INVALID", 422);
        headers[key] = value;
      }
      const protocol = settings.smtp, auth = await authFor(protocol);
      const { default: nodemailer } = await import("nodemailer");
      const timeout = protocol.timeoutMs || 30000;
      const transporter = nodemailer.createTransport({ host: protocol.host, port: protocol.port,
        secure: protocol.security === "TLS", requireTLS: protocol.security === "STARTTLS",
        ignoreTLS: false, pool: false, logger: false, debug: false,
        auth: auth.accessToken ? { type: "OAuth2", ...auth } : auth,
        tls: { servername: protocol.servername || protocol.host, rejectUnauthorized: true, minVersion: "TLSv1.2" },
        connectionTimeout: timeout, greetingTimeout: timeout, socketTimeout: timeout,
        disableFileAccess: true, disableUrlAccess: true, maxRecipients: 1 });
      try {
        checkAccount(request);
        const info = await transporter.sendMail({ from: address(settings.fromAddress), to: recipient,
          envelope: { from: address(settings.fromAddress), to: [recipient] },
          subject: message.subject, text: message.textBody, messageId: retainedId, replyTo, inReplyTo, references,
          headers, disableFileAccess: true, disableUrlAccess: true, maxRecipients: 1,
          signal: AbortSignal.timeout(timeout) });
        if (exactMessageId(info?.messageId) !== retainedId || !Array.isArray(info.accepted) ||
            info.accepted.length !== 1 || address(typeof info.accepted[0] === "string" ? info.accepted[0] : info.accepted[0]?.address) !== recipient ||
            !Array.isArray(info.rejected) || info.rejected.length !== 0)
          throw fail("The SMTP receipt does not match the exact single recipient.");
        // This confirms SMTP acceptance only, not delivery or inbox placement.
        return Object.freeze({ Success: true, ProviderMessageId: retainedId, status: "ACCEPTED" });
      } catch {
        throw fail("SMTP outcome requires reconciliation of the retained Message-ID; do not resend.",
          "SUPPORT_EMAIL_SEND_UNCERTAIN");
      } finally {
        try { transporter.close(); } catch { /* A close error cannot erase verified acceptance. */ }
      }
    },
  }) : null;

  const emailInbox = settings.imap ? Object.freeze({
    reviewed: true, reference: settings.inboxAdapterRef, readOnly: true,
    completeAscendingPages: true, ownershipReviewed: true,
    async inspectMailbox(input) {
      check(input);
      return withMailbox(settings.folder, async (_client, uidValidity) => Object.freeze({ verified: true, ...scope, uidValidity }));
    },
    async listPage(input) {
      check(input);
      if (!Number.isSafeInteger(input.afterUid) || input.afterUid < 0 || input.afterUid > 4294967295 ||
          !Number.isInteger(input.pageSize) || input.pageSize < 1 || input.pageSize > 1000)
        throw fail("Invalid ascending UID page bounds.", "SUPPORT_EMAIL_UID_INVALID", 422);
      const expectedValidity = positiveInteger(input.uidValidity);
      return withMailbox(settings.folder, async (client, uidValidity) => {
        if (uidValidity !== expectedValidity) throw fail("UIDVALIDITY changed before reading.", "SUPPORT_EMAIL_MAILBOX_CHANGED");
        if (input.afterUid === 4294967295)
          return Object.freeze({ verified: true, ...scope, uidValidity, complete: true, messages: [], hasMore: false });
        const found = await client.search({ uid: String(input.afterUid + 1) + ":*" }, { uid: true });
        if (!Array.isArray(found)) throw fail("The complete UID search is unverified.", "SUPPORT_EMAIL_PAGE_INCOMPLETE");
        const checked = found.map(value => positiveInteger(value, 4294967295));
        if (new Set(checked).size !== checked.length) throw fail("Duplicate native UIDs.", "SUPPORT_EMAIL_PAGE_INCOMPLETE");
        // IMAP's reversed N:* range can contain the previous last UID. Filter it.
        const uids = checked.filter(value => value > input.afterUid).sort((a, b) => a - b);
        const selected = uids.slice(0, input.pageSize), messages = [];
        for (const uid of selected) {
          const metadata = await client.fetchOne(uid, { uid: true, size: true }, { uid: true });
          if (!metadata || metadata.uid !== uid || !Number.isSafeInteger(metadata.size) || metadata.size < 0)
            throw fail("The complete native UID size metadata is unavailable.", "SUPPORT_EMAIL_PAGE_INCOMPLETE");
          if (metadata.size === 0 || metadata.size > maximumBytes) {
            messages.push(Object.freeze({ uid, rawMessage: null, rejection: Object.freeze({
              verified: true, ...scope, uidValidity, uid, nativeSize: metadata.size, maximumBytes,
              reason: metadata.size === 0 ? "EMPTY" : "OVERSIZE", bodyRead: false,
            }) }));
            continue;
          }
          const item = await client.fetchOne(uid, { uid: true, size: true, source: true }, { uid: true });
          if (!item || item.uid !== uid || !Buffer.isBuffer(item.source) || !item.source.length ||
              item.source.length > maximumBytes || item.size !== metadata.size || item.size !== item.source.length)
            throw fail("An ascending UID disappeared or its full raw message is unavailable.", "SUPPORT_EMAIL_PAGE_INCOMPLETE");
          const rawMessage = Buffer.from(item.source);
          messages.push(Object.freeze({ uid, rawMessage, transportContext: Object.freeze({
            source: "SUPPORT_IMAP_READ", ...scope, uidValidity, uid, bodySha256: hash(rawMessage), observedMs: now(),
            // This records transport provenance only; it deliberately does not assert sender authentication.
          }) }));
        }
        return Object.freeze({ verified: true, ...scope, uidValidity, complete: true,
          messages: Object.freeze(messages), hasMore: uids.length > selected.length });
      });
    },
  }) : null;

  const trustedVerifier = ingressVerifier?.reviewed === true && ingressVerifier.reference === settings.ingressRef &&
    ingressVerifier.authenticatesSender === true && typeof ingressVerifier.verify === "function";
  const emailIngress = trustedVerifier ? Object.freeze({
    reviewed: true, reference: settings.ingressRef, authenticatesSender: true,
    async verify(input) {
      check(input);
      if (input.reference !== settings.ingressRef || !Buffer.isBuffer(input.rawMessage))
        throw fail("The exact raw authenticated email ingress is required.", "SUPPORT_EMAIL_INGRESS_DENIED", 403);
      const { message } = await parseMessage(input.rawMessage, maximumBytes);
      const bodySha256 = hash(input.rawMessage);
      // The selected verifier must cryptographically validate either strict
      // aligned DKIM or the pinned signed-gateway attestation for these bytes,
      // author and recipient scope. From, DKIM/SPF text or Authentication-Results
      // alone is never promoted into authenticated command evidence here.
      const proof = await ingressVerifier.verify({ ...input, bodySha256, parsedFrom: message.from });
      check(input);
      if (!proof || proof.verified !== true || proof.senderAuthenticated !== true ||
          Object.keys(scope).some(key => proof[key] !== scope[key]) || proof.bodySha256 !== bodySha256 ||
          address(proof.authenticatedSender) !== message.from || !canonical(proof.authenticationMethod) ||
          !canonical(proof.proofId) || !proof.envelopeTo)
        throw fail("Independent authenticated sender and envelope proof is unavailable.", "SUPPORT_EMAIL_INGRESS_DENIED", 401);
      return Object.freeze({ verified: true, ...scope, bodySha256, senderAuthenticated: true,
        authenticatedSender: message.from, authenticationMethod: proof.authenticationMethod,
        proofId: proof.proofId, message: Object.freeze({ ...message, envelopeTo: address(proof.envelopeTo, true) }) });
    },
  }) : null;

  const emailReceiptResolver = settings.receiptArchive ? Object.freeze({
    reviewed: true, reference: settings.receiptLookupRef,
    async lookup(input) {
      checkAccount(input);
      if (input.reference !== settings.receiptLookupRef || input.channel !== "email" ||
          !canonical(input.deliveryId) || !canonical(input.erpUser, 140) || !canonical(input.idempotencyKey, 1000))
        throw fail("The exact email reconciliation identity is required.", "SUPPORT_EMAIL_SCOPE_DENIED", 403);
      const retainedId = exactMessageId(input.messageId), recipient = address(input.recipient);
      if (input.providerId && input.providerId !== retainedId)
        throw fail("Retained provider identity conflicts.", "SUPPORT_EMAIL_RECEIPT_CONFLICT", 409);
      return withMailbox(settings.receiptArchive.folder, async (client) => {
        // SEARCH HEADER is substring based. Every candidate is parsed and compared
        // exactly before an accepted-message archive can establish a receipt.
        const found = await client.search({ header: { "Message-ID": retainedId } }, { uid: true });
        if (!Array.isArray(found) || found.length > 100)
          throw fail("The exact archive lookup is ambiguous.", "SUPPORT_EMAIL_RECEIPT_UNVERIFIED");
        const matches = [];
        for (const uid of found) {
          positiveInteger(uid, 4294967295);
          const item = await client.fetchOne(uid, { uid: true, source: true, size: true }, { uid: true });
          if (!item || item.uid !== uid || !Buffer.isBuffer(item.source) || item.size !== item.source.length)
            throw fail("The archive read is incomplete.", "SUPPORT_EMAIL_RECEIPT_UNVERIFIED");
          const { parsed, message } = await parseMessage(item.source, maximumBytes);
          if (message.messageId !== retainedId) continue;
          if (message.from !== address(settings.fromAddress) || oneMailbox(parsed.to, "archive recipient") !== recipient ||
              parsed.cc?.value?.length || parsed.bcc?.value?.length)
            throw fail("The archived identity conflicts with its retained intent.", "SUPPORT_EMAIL_RECEIPT_CONFLICT", 409);
          matches.push(uid);
        }
        if (matches.length !== 1)
          throw fail("SMTP acceptance is not yet established by one exact reviewed archive record.", "SUPPORT_EMAIL_RECEIPT_PENDING");
        return Object.freeze({ verified: true, application: "support", erpSite, channel: "email",
          accountId: settings.accountId, erpUser: input.erpUser, deliveryId: input.deliveryId,
          idempotencyKey: input.idempotencyKey, providerId: retainedId, status: "ACCEPTED" });
      });
    },
  }) : null;

  return Object.freeze({ emailClient, emailInbox, emailIngress, emailReceiptResolver,
    configuration: () => Object.freeze({ application: "support", erpSite, environment,
      smtpConfigured: Boolean(emailClient), imapConfigured: Boolean(emailInbox),
      authenticatedIngressConfigured: Boolean(emailIngress), exactReceiptLookupConfigured: Boolean(emailReceiptResolver),
      nativeAcceptanceVerified: false, automaticRetryAllowed: false }) });
}
