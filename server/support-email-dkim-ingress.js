import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";

// API/source reviewed against the exact official mailauth@8.2.0 package:
// https://registry.npmjs.org/mailauth/8.2.0
// https://github.com/postalsys/mailauth#dkim-verification
// Deep export mailauth/lib/dkim/verify provides dkimVerify(rawBuffer, options).
// This module never trusts an inbound Authentication-Results/SPF/DKIM result string.
const LIBRARY_VERSION = "8.2.0";
const fail = (message, status = 401) => {
  throw Object.assign(new Error(message), { status, code: "SUPPORT_EMAIL_DKIM_UNVERIFIED" });
};
const id = (value, maximum = 500) => typeof value === "string" && value.length > 0 &&
  value.length <= maximum && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const hash = value => createHash("sha256").update(value).digest("hex");
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const timeText = value => typeof value === "string" && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isSafeInteger(Date.parse(value)) && Date.parse(value) >= 0;
const domain = value => typeof value === "string" && value === value.toLowerCase() && value.length <= 253 &&
  value.includes(".") && value.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
const httpsSite = value => {
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value; }
  catch { return false; }
};
const address = (value, preserveCase = false) => {
  if (!id(value, 320) || !/^[^<>,;:\s@]+@[^<>,;:\s@]+\.[^<>,;:\s@]+$/.test(value))
    fail("A single unambiguous authored mailbox and signed recipient are required.");
  return preserveCase ? value : value.toLowerCase();
};
const messageId = value => typeof value === "string" && value.length <= 500 && /^<[^<>\s]+@[^<>\s]+>$/.test(value);
const freeze = value => {
  if (record(value) || Array.isArray(value)) { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
const scopeKeys = ["application", "erpSite", "accountId", "inboxId", "folder", "consumerId"];
const requiredHeaders = ["from", "to", "message-id", "date", "subject"];
// These fields affect identity, recipient, threading, MIME interpretation or
// automatic/forwarded-message rejection. Every present field must be signed.
const decisionHeaders = new Set([...requiredHeaders, "sender", "reply-to", "in-reply-to", "references",
  "mime-version", "content-type", "content-transfer-encoding", "content-disposition", "content-language",
  "auto-submitted", "x-auto-response-suppress", "x-support-ack", "list-id", "precedence"]);

export function validateSupportDkimEmailSettings(settings) {
  const policy = settings?.gateway;
  if (!policy) return null;
  const keys = ["provider", "reviewed", "reviewId", "reviewedBy", "expiresAt", "approvedSenderDomains",
    "maximumAgeMs", "dnsTimeoutMs", "maxSignatures", "minimumRsaBits"];
  if (!exact(policy, keys) || policy.provider !== "DKIM_ALIGNED" || policy.reviewed !== true ||
      !id(policy.reviewId) || !id(policy.reviewedBy) || !timeText(policy.expiresAt) ||
      !Array.isArray(policy.approvedSenderDomains) || policy.approvedSenderDomains.length < 1 ||
      policy.approvedSenderDomains.length > 100 || !policy.approvedSenderDomains.every(domain) ||
      new Set(policy.approvedSenderDomains).size !== policy.approvedSenderDomains.length ||
      !Number.isSafeInteger(policy.maximumAgeMs) || policy.maximumAgeMs < 1000 ||
      policy.maximumAgeMs > 7 * 24 * 60 * 60 * 1000 ||
      policy.dnsTimeoutMs !== undefined && (!Number.isInteger(policy.dnsTimeoutMs) || policy.dnsTimeoutMs < 1000 || policy.dnsTimeoutMs > 10000) ||
      policy.maxSignatures !== undefined && (!Number.isInteger(policy.maxSignatures) || policy.maxSignatures < 1 || policy.maxSignatures > 10) ||
      policy.minimumRsaBits !== undefined && (!Number.isInteger(policy.minimumRsaBits) || policy.minimumRsaBits < 2048 || policy.minimumRsaBits > 8192))
    fail("A current reviewed DKIM policy with exact approved author domains is required.", 503);
  if (!["accountId", "inboxId", "folder", "consumerId", "ingressRef"].every(key => id(settings[key])) ||
      !/^[a-zA-Z0-9._-]+$/.test(settings.replyLocalPart || "") ||
      !domain(String(settings.replyDomain || "").toLowerCase()))
    fail("DKIM ingress requires the exact Support mailbox and reply namespace.", 503);
  return policy;
}

function inspectHeaders(rawMessage, maxSignatures) {
  const separator = rawMessage.indexOf(Buffer.from("\r\n\r\n"));
  if (separator < 0 || separator > 65536) fail("DKIM command mail requires a bounded unambiguous CRLF header block.", 422);
  const fields = [], headerBytes = rawMessage.subarray(0, separator);
  if (!Buffer.from(headerBytes.toString("utf8"), "utf8").equals(headerBytes))
    fail("The message headers are not valid UTF-8.", 422);
  let current = null;
  for (const line of headerBytes.toString("utf8").split("\r\n")) {
    if (!line || /[\r\n\u0000]/u.test(line)) fail("MIME header framing is ambiguous.", 422);
    if (/^[ \t]/.test(line)) {
      if (!current) fail("A MIME continuation lacks its field.", 422);
      current.raw += "\r\n" + line;
    } else {
      const match = /^([A-Za-z0-9-]{1,100}):(.*)$/.exec(line);
      if (!match) fail("A MIME header field is malformed.", 422);
      current = { name: match[1].toLowerCase(), raw: line };
      fields.push(current);
    }
  }
  const critical = new Map();
  for (const field of fields) {
    if (field.name.startsWith("resent-")) fail("Resent message identities are not supported for assignment commands.", 403);
    if (!decisionHeaders.has(field.name) && field.name !== "return-path") continue;
    if (critical.has(field.name) || field.raw.length > 8000) fail("A command-decision header is duplicated or excessive.", 422);
    field.value = field.raw.slice(field.raw.indexOf(":") + 1).replace(/\r\n[ \t]+/g, " ").trim();
    critical.set(field.name, field);
  }
  if (requiredHeaders.some(name => !critical.has(name)) ||
      !critical.has("in-reply-to") && !critical.has("references"))
    fail("A signed author, recipient, date, Message-ID, subject and reply-thread reference are required.");
  // Return-Path is normally inserted by the receiving server after signing. It
  // never grants identity or command authority. A null reverse-path only denies
  // processing; non-null text is ignored for authentication.
  if (critical.get("return-path")?.value === "<>") fail("Bounce mail cannot assign Support tasks.", 403);
  const signatures = fields.filter(field => field.name === "dkim-signature");
  if (!signatures.length || signatures.length > maxSignatures)
    fail("The message has no bounded supported DKIM signature set.");
  return { fields, critical };
}
function oneMailbox(value, label, preserveCase = false) {
  if (!value || !Array.isArray(value.value) || value.value.length !== 1 || value.value[0].group)
    fail("Exactly one " + label + " mailbox is required.");
  return address(value.value[0].address, preserveCase);
}
function signedCoverage(signature, critical) {
  const selected = signature?.signingHeaders?.headers;
  if (!Array.isArray(selected) || selected.some(header => typeof header !== "string")) return false;
  for (const [name, field] of critical) {
    if (!decisionHeaders.has(name)) continue;
    // mailauth reports the actual selected raw header lines, not only h= names.
    // Exact singleton matching prevents added/unsigned fields from controlling
    // the MIME parser, author, recipient, command body or thread selection.
    if (selected.filter(header => header === field.raw).length !== 1) return false;
  }
  return true;
}

/**
 * Optional direct existing-mailbox path; no new signing gateway is required.
 *
 * DKIM authenticates a domain signature over an author field and message. It
 * does NOT prove which individual human or mailbox owner sent the message.
 * This verifier therefore admits only an allowlisted strictly aligned d= domain,
 * one signed From and one signed To carrying the secret Support reply token.
 * The existing core MUST still validate that token, exact prior thread, mapped
 * current Admin and native assignment scope before any command is executable.
 *
 * There is no trusted SMTP RCPT TO observation in an IMAP message. The returned
 * envelopeTo is the legacy adapter slot for the cryptographically signed To
 * recipient; recipientBinding explicitly identifies that fact.
 *
 * Inputs originate from the existing authenticated, read-only IMAP adapter and
 * are bound to its exact configured mailbox/UID/body digest. No From-only,
 * inbound Authentication-Results, ARC assertion or relaxed parent-domain
 * alignment is accepted. DNS lookups occur only during actual verification.
 */
export function createSupportDkimEmailVerifier({
  db, settings, erpSite, environment = "DEV", resolveSecret: _resolveSecret,
  checkConfiguration = () => {}, clock = Date.now,
} = {}) {
  const supplied = validateSupportDkimEmailSettings(settings);
  if (!supplied) return null;
  if (!db?.prepare || !db?.exec || db.isOpen !== true || !httpsSite(erpSite) ||
      !["DEV", "PRODUCTION"].includes(environment) || typeof checkConfiguration !== "function" || typeof clock !== "function")
    fail("Direct DKIM ingress requires its exact runtime and private replay store.", 503);
  const policy = freeze(JSON.parse(JSON.stringify(supplied)));
  const scope = Object.freeze({ application: "support", erpSite, accountId: settings.accountId,
    inboxId: settings.inboxId, folder: settings.folder, consumerId: settings.consumerId });
  const reference = settings.ingressRef, scopeSha256 = hash(JSON.stringify({ environment, ...scope, reference }));
  const replyDomain = settings.replyDomain.toLowerCase(), replyPrefix = settings.replyLocalPart.toLowerCase() + "+";
  const maximumBytes = settings.maximumBytes || 1024 * 1024, maxSignatures = policy.maxSignatures || 5;
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) fail("The DKIM verification clock is invalid.", 503);
    return value;
  };
  const check = () => {
    checkConfiguration();
    if (Date.parse(policy.expiresAt) <= now() || db.isOpen !== true)
      fail("The reviewed DKIM policy or durable replay store is unavailable.", 503);
  };
  check();
  let replayReady = false;
  const remember = (signature, message, decisionSha256, rawHash, verifiedMs) => {
    if (!replayReady) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS support_email_dkim_receipts(
          environment TEXT NOT NULL,erp_site TEXT NOT NULL,scope_sha256 TEXT NOT NULL,
          signature_id TEXT NOT NULL,decision_sha256 TEXT NOT NULL,first_body_sha256 TEXT NOT NULL,
          message_id TEXT NOT NULL,signing_domain TEXT NOT NULL,selector TEXT NOT NULL,
          verified_ms INTEGER NOT NULL,PRIMARY KEY(environment,erp_site,scope_sha256,signature_id));
        CREATE TRIGGER IF NOT EXISTS support_email_dkim_receipts_immutable
          BEFORE UPDATE ON support_email_dkim_receipts BEGIN SELECT RAISE(ABORT,'DKIM replay receipts are immutable'); END;
      `);
      replayReady = true;
    }
    const identity = [environment, erpSite, scopeSha256, signature.id];
    db.prepare("INSERT OR IGNORE INTO support_email_dkim_receipts VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(...identity, decisionSha256, rawHash, message.messageId, signature.signingDomain, signature.selector, verifiedMs);
    const row = db.prepare("SELECT decision_sha256,message_id,signing_domain,selector FROM support_email_dkim_receipts " +
      "WHERE environment=? AND erp_site=? AND scope_sha256=? AND signature_id=?").get(...identity);
    if (!row || row.decision_sha256 !== decisionSha256 || row.message_id !== message.messageId ||
        row.signing_domain !== signature.signingDomain || row.selector !== signature.selector)
      fail("This DKIM signature was already bound to a different signed command identity.", 409);
  };
  return Object.freeze({
    reviewed: true, reference, authenticatesSender: true,
    identityAssurance: "DKIM_SIGNED_AUTHOR_DOMAIN", requiresReplyToken: true,
    async verify(input) {
      check();
      if (!input || input.reference !== reference || scopeKeys.some(key => input[key] !== scope[key]) ||
          !Buffer.isBuffer(input.rawMessage) || !input.rawMessage.length || input.rawMessage.length > maximumBytes ||
          !digest(input.bodySha256))
        fail("The exact Support raw-MIME and mailbox scope are required.", 403);
      const rawMessage = Buffer.from(input.rawMessage), bodySha256 = hash(rawMessage);
      const context = input.transportContext, observedMs = now();
      if (bodySha256 !== input.bodySha256 || context?.source !== "SUPPORT_IMAP_READ" ||
          scopeKeys.some(key => context[key] !== scope[key]) || context.bodySha256 !== bodySha256 ||
          !Number.isSafeInteger(context.uidValidity) || context.uidValidity < 1 ||
          !Number.isSafeInteger(context.uid) || context.uid < 1 || context.uid > 4294967295 ||
          !Number.isSafeInteger(context.observedMs) || context.observedMs < 0 ||
          context.observedMs > observedMs || observedMs - context.observedMs > policy.maximumAgeMs)
        fail("The raw message differs from its exact authenticated IMAP read.", 403);
      const headers = inspectHeaders(rawMessage, maxSignatures);
      const [{ simpleParser }, { dkimVerify }] = await Promise.all([
        import("mailparser"), import("mailauth/lib/dkim/verify"),
      ]);
      check();
      let parsed;
      try { parsed = await simpleParser(rawMessage, { skipHtmlToText: true, skipTextToHtml: true,
        skipImageLinks: true, keepDeliveryStatus: true, checksumAlgo: "sha256", maxHtmlLengthToParse: maximumBytes }); }
      catch { fail("The exact MIME message cannot be parsed.", 422); }
      const sender = oneMailbox(parsed.from, "author"), recipient = oneMailbox(parsed.to, "signed recipient", true);
      if (sender !== address(input.parsedFrom)) fail("The authored identity differs between parsers.", 403);
      const senderDomain = sender.slice(sender.lastIndexOf("@") + 1);
      if (!domain(senderDomain) || !policy.approvedSenderDomains.includes(senderDomain))
        fail("The exact author domain is outside the reviewed Support sender allowlist.", 403);
      if (parsed.sender && oneMailbox(parsed.sender, "Sender") !== sender)
        fail("A different delegated Sender is not admitted by this direct-author policy.", 403);
      const at = recipient.lastIndexOf("@"), local = recipient.slice(0, at), recipientDomain = recipient.slice(at + 1).toLowerCase();
      if (recipientDomain !== replyDomain || !local.toLowerCase().startsWith(replyPrefix) ||
          !/^[A-Za-z0-9_-]{32,128}$/.test(local.slice(replyPrefix.length)))
        fail("The signed To mailbox is outside the exact Support secret-reply namespace.", 403);
      const references = parsed.references == null ? [] : Array.isArray(parsed.references) ? parsed.references : [parsed.references];
      const inReplyTo = parsed.inReplyTo ?? null;
      if (!messageId(parsed.messageId) || headers.critical.get("message-id").value !== parsed.messageId ||
          references.length > 50 || !references.every(messageId) || inReplyTo !== null && !messageId(inReplyTo) ||
          !inReplyTo && !references.length || inReplyTo && references.length && references.at(-1) !== inReplyTo)
        fail("A unique signed Message-ID and consistent original reply thread are required.", 403);
      const dateMs = parsed.date instanceof Date ? parsed.date.getTime() : NaN;
      if (!Number.isSafeInteger(dateMs) || dateMs < 0 || dateMs > now() ||
          now() - dateMs > policy.maximumAgeMs)
        fail("The signed message Date is absent, future-dated or older than the reviewed command window.", 403);
      const timeoutMs = policy.dnsTimeoutMs || 5000, resolver = new Resolver({ timeout: timeoutMs, tries: 1 });
      let queries = 0, timeout;
      const lookup = async (name, rr) => {
        const normalized = typeof name === "string" ? name.toLowerCase() : "";
        const suffix = "._domainkey." + senderDomain;
        const selector = normalized.endsWith(suffix) ? normalized.slice(0, -suffix.length) : "";
        if (rr !== "TXT" || !selector || selector.length > 200 ||
            !selector.split(".").every(label => /^[a-z0-9_-]{1,63}$/.test(label))) {
          throw Object.assign(new Error("DKIM lookup is outside the exact approved author domain."), { code: "ENODATA" });
        }
        if (++queries > maxSignatures + 1) throw Object.assign(new Error("DKIM DNS query limit reached."), { code: "ETIMEOUT" });
        return resolver.resolveTxt(normalized);
      };
      let verification;
      try {
        verification = await Promise.race([
          dkimVerify(rawMessage, { strict: true, rejectRsaSha1: true, minBitLength: policy.minimumRsaBits || 2048,
            maxSignatures, curTime: new Date(now()), resolver: lookup }),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(
            Object.assign(new Error("DKIM verification timed out."), { code: "ETIMEOUT" })), timeoutMs + 1000); }),
        ]);
      } catch { fail("DKIM cryptographic verification or its DNS key lookup is temporarily unavailable.", 503); }
      finally { clearTimeout(timeout); resolver.cancel(); }
      check();
      if (verification?.fromFields !== 1 || verification.fromSyntax !== "valid" ||
          !Array.isArray(verification.headerFrom) || verification.headerFrom.length !== 1 ||
          address(verification.headerFrom[0]) !== sender || !Array.isArray(verification.results))
        fail("The strict DKIM parser did not verify the exact single author identity.", 403);
      const candidates = verification.results.filter(signature => signature?.status?.result === "pass" &&
        signature.status.testing !== true && !signature.status.warnings?.length && signature.signatureTimeValid === true &&
        typeof signature.signingDomain === "string" && signature.signingDomain.toLowerCase() === senderDomain &&
        ["rsa-sha256", "ed25519-sha256"].includes(signature.algo) && digest(signature.id) && id(signature.selector, 200) &&
        signature.canonBodyLengthLimited !== true && signature.canonBodyLengthLimit === undefined &&
        (!signature.status.underSized || signature.status.underSized === 0) &&
        typeof signature.bodyHash === "string" && signature.bodyHash === signature.bodyHashExpecting &&
        signedCoverage(signature, headers.critical) &&
        (signature.signTime == null || Number.isSafeInteger(Date.parse(signature.signTime)) &&
          Date.parse(signature.signTime) <= now() && now() - Date.parse(signature.signTime) <= policy.maximumAgeMs));
      if (!candidates.length) {
        if (verification.results.some(result => result?.status?.result === "temperror"))
          fail("A required DKIM key lookup is temporarily unverified; retain this message for retry.", 503);
        fail("No strict aligned full-body DKIM signature covers every exact command-decision header.", 403);
      }
      const signature = candidates.sort((a, b) => a.id.localeCompare(b.id))[0];
      const signedDecisions = [...headers.critical].filter(([name]) => decisionHeaders.has(name))
        .sort(([a], [b]) => a.localeCompare(b)).map(([name, field]) => [name, field.raw]);
      const decisionSha256 = hash(JSON.stringify({ sender, recipient, bodyHash: signature.bodyHash,
        signedDecisions, signatureId: signature.id, signingDomain: signature.signingDomain, selector: signature.selector }));
      remember(signature, parsed, decisionSha256, bodySha256, now());
      return Object.freeze({ verified: true, ...scope, bodySha256,
        // Compatibility flag for the existing ingress interface. Assurance is
        // explicitly domain-signed author identity; the secret token is mandatory.
        senderAuthenticated: true, authenticatedSender: sender, envelopeTo: recipient,
        authenticationMethod: "DKIM_ALIGNED_DOMAIN_SIGNATURE", proofId: "dkim:" + signature.id,
        identityAssurance: "DKIM_SIGNED_AUTHOR_DOMAIN", requiresReplyToken: true,
        recipientBinding: "DKIM_SIGNED_TO_HEADER", libraryVersion: LIBRARY_VERSION });
    },
  });
}
