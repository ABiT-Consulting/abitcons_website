import { constants, openSync, closeSync, fstatSync, readSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";
import { createSupportEmailTransport, validateSupportEmailTransportSettings } from "./support-email-transport.js";
import { createSupportEmailGatewayVerifier, validateSupportEmailGatewaySettings } from "./support-email-ingress.js";
import { createSupportDkimEmailVerifier, validateSupportDkimEmailSettings } from "./support-email-dkim-ingress.js";
import { createSupportOpenClawWhatsAppTransport, validateSupportOpenClawWhatsAppSettings } from "./support-openclaw-whatsapp.js";
import { createSupportErpNotificationContacts } from "./support-erp-notification-contacts.js";
import { validateSupportNotificationDispatchPolicy } from "./support-notification-dispatch-policy.js";

const SEND_PATH = "Services/ABitMetaAPI/Execute";
const INBOX_PATH = "ReceivedText/MessageById";
const SOURCE_REVISION = "3cd354be4ef3b1c6742ea71bc5ff0151a2835fe3";
const fail = (message, code = "SUPPORT_MESSAGING_UNAVAILABLE", status = 503) =>
  Object.assign(new Error(message), { code, status });
const id = (v, max = 500) => typeof v === "string" && v.length > 0 && v.length <= max &&
  v === v.trim() && !/[\u0000-\u001f\u007f]/u.test(v);
const digest = v => createHash("sha256").update(typeof v === "string" || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest("hex");
const freeze = v => {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    for (const child of Object.values(v)) freeze(child);
    Object.freeze(v);
  }
  return v;
};
const httpsBase = v => {
  try { const u = new URL(v); return u.protocol === "https:" && !u.username && !u.password &&
    !u.search && !u.hash && !/%2f|%5c/i.test(u.pathname); } catch { return false; }
};
const email = v => {
  if (!id(v, 320) || !/^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/.test(v))
    throw fail("A canonical email reference is required.", "SUPPORT_CONTACT_INVALID", 422);
  return v.toLowerCase();
};
const phone = v => {
  if (!/^\+?[1-9][0-9]{5,14}$/.test(v || ""))
    throw fail("A canonical WhatsApp contact is required.", "SUPPORT_CONTACT_INVALID", 422);
  return v.replace(/^\+/, "");
};
const contact = (channel, value) => channel === "whatsapp" ? phone(value) : email(value);
const messageId = value => {
  if (!id(value, 500)) throw fail("A native Message-ID is required.");
  const normalized = value.startsWith("<") ? value : "<" + value + ">";
  if (!/^<[^<>\s]+@[^<>\s]+>$/.test(normalized)) throw fail("An exact RFC Message-ID is required.");
  return normalized;
};
function privateText(path, maximum = 2 * 1024 * 1024) {
  if (!isAbsolute(path || "")) throw fail("An absolute private configuration reference is required.");
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 ||
        stat.size > maximum || typeof process.getuid !== "function" || stat.uid !== process.getuid())
      throw fail("Configuration references must be private, owned regular files.");
    const buffer = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const next = readSync(descriptor, buffer, count, buffer.length - count, null);
      if (next === 0) break;
      count += next;
    }
    const bytes = buffer.subarray(0, count), after = fstatSync(descriptor);
    if (bytes.length > maximum || after.size !== bytes.length || after.size !== stat.size ||
        after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs || after.nlink !== 1 ||
        (after.mode & 0o077) !== 0 || after.uid !== process.getuid())
      throw fail("The private reference changed while it was being read.");
    // Fatal UTF-8 decoding preserves an exact round trip for the content hash;
    // malformed bytes and BOM normalization cannot hide a changed configuration.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally { closeSync(descriptor); }
}
const privateJson = path => JSON.parse(privateText(path));
function currentDocument(value, erpSite, environment, now) {
  return value?.version === 1 && value.application === "support" && value.environment === environment &&
    value.erpSite === erpSite && value.reviewed === true && id(value.reviewId) && id(value.reviewedBy) &&
    Number.isFinite(Date.parse(value.expiresAt)) && Date.parse(value.expiresAt) > now;
}
function validateConfiguration(value, erpSite, environment, now = Date.now()) {
  if (!["DEV", "PRODUCTION"].includes(environment) ||
      !currentDocument(value, erpSite, environment, now) || normalizeErpSite(erpSite) !== erpSite ||
      !isAbsolute(value.templatesRef || "") ||
      !value.secretRefs || typeof value.secretRefs !== "object" || Array.isArray(value.secretRefs))
    throw fail("An exact reviewed Support messaging configuration is required.");
  const erpContacts = value.recipientSource, fileContacts = value.recipientMappingsRef;
  if ((erpContacts !== undefined) === (fileContacts !== undefined) ||
      fileContacts !== undefined && !isAbsolute(fileContacts || "") ||
      erpContacts !== undefined && (!erpContacts || typeof erpContacts !== "object" ||
        Array.isArray(erpContacts) || erpContacts.provider !== "ERP_USER_DIRECTORY" ||
        erpContacts.reviewed !== true || erpContacts.erpSite !== erpSite ||
        Object.keys(erpContacts).some(key => !["provider", "reviewed", "erpSite"].includes(key))))
    throw fail("Exactly one reviewed ERP recipient source or private mapping reference is required.");
  for (const [key, ref] of Object.entries(value.secretRefs)) {
    if (!id(key) || !ref || !isAbsolute(ref.path || "") || (ref.key !== undefined && !id(ref.key)))
      throw fail("A configured secret reference is invalid.");
  }
  const wa = value.whatsapp, mail = value.email;
  if (!wa && !mail) throw fail("No reviewed messaging channel is configured.");
  if (wa) {
    if (wa.provider === "OPENCLAW_GATEWAY_HTTP") {
      validateSupportOpenClawWhatsAppSettings(wa);
      if (!Object.hasOwn(value.secretRefs, wa.gatewayTokenRef) ||
          ["baseUrl", "sendPath", "agentIdRef", "webhook", "relayInbox"].some(key => Object.hasOwn(wa, key)))
        throw fail("The local WhatsApp route requires its own reviewed credential and outbound-only account scope.");
    } else if (wa.reviewed !== true || !id(wa.accountId) || wa.provider !== "ABIT_META_PROXY" ||
        !httpsBase(wa.baseUrl) || wa.sendPath !== SEND_PATH || !id(wa.agentIdRef) ||
        !Object.hasOwn(value.secretRefs, wa.agentIdRef) ||
        !Number.isInteger(wa.timeoutMs) || wa.timeoutMs < 5000 || wa.timeoutMs > 120000)
      throw fail("The reviewed ABiT relay send route and credential reference are required.");
    if (wa.webhook && (wa.webhook.reviewed !== true || wa.webhook.provider !== "META_WEBHOOK" ||
        !["wabaId", "phoneNumberId", "webhookSecretRef"].every(k => id(wa.webhook[k])) ||
        !Object.hasOwn(value.secretRefs, wa.webhook.webhookSecretRef)))
      throw fail("Meta ingress must be independently reviewed with exact WABA/phone scope.");
    if (wa.relayInbox && (wa.relayInbox.reviewed !== true || !httpsBase(wa.relayInbox.baseUrl) ||
        wa.relayInbox.lookupPath !== INBOX_PATH || !id(wa.relayInbox.tokenRef) ||
        !Object.hasOwn(value.secretRefs, wa.relayInbox.tokenRef)))
      throw fail("The ABiT exact-quote inbox requires its separate reviewed Token reference.");
  }
  if (mail && (mail.reviewed !== true || !["accountId", "inboxId", "folder", "consumerId", "ingressRef",
      "transportRef", "replyLocalPart", "replyDomain", "replyTokenKeyRef"].every(k => id(mail[k])) ||
      !/^[a-zA-Z0-9._-]+$/.test(mail.replyLocalPart) ||
      !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(mail.replyDomain) ||
      !Object.hasOwn(value.secretRefs, mail.replyTokenKeyRef) ||
      !["REVIEWED_MAILKIT_ADAPTER", "SMTP_IMAP"].includes(mail.provider))) throw fail("An explicit reviewed mail adapter and reply namespace are required.");
  if (mail) email(mail.fromAddress);
  if (mail?.provider === "SMTP_IMAP") {
    validateSupportEmailTransportSettings(mail);
    for (const protocol of [mail.smtp, mail.imap].filter(Boolean)) {
      for (const ref of [protocol.usernameRef, protocol.passwordRef, protocol.accessTokenRef].filter(Boolean))
        if (!Object.hasOwn(value.secretRefs, ref)) throw fail("An email credential reference is outside Support scope.");
    }
  }
  if (mail?.gateway) {
    if (mail.gateway.provider === "DKIM_ALIGNED") validateSupportDkimEmailSettings(mail);
    else {
      validateSupportEmailGatewaySettings(mail);
      if (!id(mail.gateway.publicKeyRef) || !Object.hasOwn(value.secretRefs, mail.gateway.publicKeyRef))
        throw fail("The signed email gateway key must be an approved Support reference.");
    }
    if (Date.parse(mail.gateway.expiresAt) <= now)
      throw fail("The email sender verification policy requires a current owner review.");
  }
  if (value.worker?.enabled === true) {
    const worker = value.worker;
    if (worker.reviewed !== true || worker.ownershipReviewed !== true || !id(worker.workerId) ||
        !Number.isFinite(Date.parse(worker.expiresAt)) || Date.parse(worker.expiresAt) <= now ||
        !Number.isInteger(worker.intervalMs) || worker.intervalMs < 1000 || worker.intervalMs > 300000 ||
        !Number.isInteger(worker.leaseMs) || worker.leaseMs < 30000 || worker.leaseMs > 900000 ||
        worker.batchSize !== undefined && (!Number.isInteger(worker.batchSize) || worker.batchSize < 1 || worker.batchSize > 1000))
      throw fail("The enabled worker requires reviewed exclusive ownership and bounded scheduling.");
  }
  if (value.dispatchEnabled === true) {
    const a = value.dispatchApproval;
    if (!a || a.reviewed !== true || !id(a.reviewId) || Date.parse(a.expiresAt) <= now ||
        !Number.isFinite(Date.parse(a.expiresAt)) ||
        !(environment === "PRODUCTION" && a.allAuthorizedRecipients === true ||
          Array.isArray(a.approvedRecipientUserIds) && a.approvedRecipientUserIds.length > 0 &&
          a.approvedRecipientUserIds.every(v => id(v, 140)) &&
          new Set(a.approvedRecipientUserIds).size === a.approvedRecipientUserIds.length))
      throw fail("Real-recipient dispatch requires its explicit unexpired reviewed scope.");
  }
  if (value.worker?.dispatchPolicy !== undefined || wa?.provider === "OPENCLAW_GATEWAY_HTTP" ||
      environment === "PRODUCTION" && (value.dispatchEnabled === true || value.worker?.enabled === true))
    validateSupportNotificationDispatchPolicy(value.worker?.dispatchPolicy, {
      erpSite, environment, required: wa?.provider === "OPENCLAW_GATEWAY_HTTP" || environment === "PRODUCTION",
    });
  return value;
}

/** Private configuration only. No provider request, secret read, worker or native write is started. */
export function readSupportMessagingConfiguration(path = process.env.SUPPORT_MESSAGING_CONFIG_FILE || "",
  { expectedEnvironment = "DEV" } = {}) {
  if (!path) return null;
  try { const value = privateJson(path); validateConfiguration(value, value.erpSite, expectedEnvironment); return freeze(value); }
  catch { return null; }
}

/** Hafilat's observed envelope/ID shapes, with conflicting responses rejected.
 * HTTP acceptance is ACCEPTED, never evidence of recipient delivery.
 */
export function parseAbitWhatsAppSendReceipt(raw) {
  let outer;
  try { outer = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { throw fail("Unverified relay response."); }
  if (!outer || typeof outer !== "object" || Array.isArray(outer)) throw fail("Unverified relay response.");
  const flags = ["Item1", "item1", "success", "succeeded"].filter(k => Object.hasOwn(outer, k)).map(k => outer[k]);
  if (flags.some(v => ![true, 1, "true", "True"].includes(v))) throw fail("The relay did not confirm acceptance.");
  const envelopes = ["Item2", "item2", "data", "response"].filter(k => Object.hasOwn(outer, k)).map(k => outer[k]);
  if (new Set(envelopes.map(v => JSON.stringify(v))).size > 1) throw fail("Conflicting relay envelopes.");
  let data = envelopes.length ? envelopes[0] : outer;
  try { if (typeof data === "string") data = JSON.parse(data); } catch { throw fail("Unverified relay body."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || data.error) throw fail("Unverified relay body.");
  const ids = ["messageId", "mid", "id"].filter(k => Object.hasOwn(data, k)).map(k => data[k]);
  if (data.messages !== undefined) {
    if (!Array.isArray(data.messages) || data.messages.length !== 1) throw fail("Ambiguous relay message IDs.");
    ids.push(data.messages[0]?.id);
  }
  if (!ids.length || ids.some(v => !id(v, 500)) || new Set(ids).size !== 1) throw fail("Exact provider message ID is missing.");
  return freeze({ providerId: ids[0], status: "ACCEPTED" });
}

export function configuredSupportMessagingFactory(configOrPath = process.env.SUPPORT_MESSAGING_CONFIG_FILE || "",
  bindings = {}) {
  if (!configOrPath) return null;
  return options => {
    const environment = options?.environment || "DEV";
    let config = configOrPath, configurationReference = null;
    if (typeof configOrPath === "string") {
      let canonicalPath, originalHash;
      try {
        if (!isAbsolute(configOrPath)) throw fail("An absolute private configuration reference is required.");
        const source = privateText(configOrPath);
        canonicalPath = realpathSync(configOrPath);
        originalHash = digest(source);
        config = JSON.parse(source);
        validateConfiguration(config, config.erpSite, environment);
      } catch { throw fail("Configured Support messaging reference is invalid."); }
      configurationReference = () => {
        try {
          // Re-read ownership, permissions, canonical destination and exact
          // bytes synchronously. The live process never silently adopts edits.
          if (realpathSync(configOrPath) !== canonicalPath || digest(privateText(configOrPath)) !== originalHash)
            throw fail("The approved messaging configuration reference changed.");
        } catch {
          throw fail("The approved messaging configuration was changed, revoked or is unavailable; reload its reviewed configuration.",
            "SUPPORT_MESSAGING_CONFIGURATION_CHANGED");
        }
      };
      configurationReference();
    }
    if (!config) throw fail("Configured Support messaging reference is invalid.");
    return createConfiguredSupportMessaging({ ...options, configuration: config, bindings, configurationReference });
  };
}

/** Existing durable W06/W08/W09 ledgers remain the business command owners.
 * Hafilat's mail reference uses SMTP/IMAP, not an invented HTTP endpoint.
 * The built-in Node adapters preserve Message-ID/Reply-To; independent trusted
 * sender proof is still mandatory. No import or factory starts a worker.
 */
export function createConfiguredSupportMessaging({
  db, erpSite, environment = "DEV", configuration, bindings = {}, clock = Date.now, configurationReference = null,
} = {}) {
  if (!db || typeof clock !== "function") throw fail("The existing protected Support store is required.");
  const config = freeze(JSON.parse(JSON.stringify(validateConfiguration(configuration, erpSite, environment, clock()))));
  if (configurationReference !== null && typeof configurationReference !== "function")
    throw fail("The configuration-reference guard is invalid.");
  const check = () => {
    configurationReference?.();
    return validateConfiguration(config, erpSite, environment, clock());
  };
  check();
  const channelSettings = channel => channel === "whatsapp" ? config.whatsapp : channel === "email" ? config.email : null;
  const hooks = { prepareTicketAlert: null, isChannelEnabled: null, isWorkerEnabled: null,
    listEligibleStaff: null, readUser: null };
  const channelEnabled = channel => typeof hooks.isChannelEnabled !== "function" || hooks.isChannelEnabled(channel) === true;
  const workerEnabled = () => typeof hooks.isWorkerEnabled !== "function" || hooks.isWorkerEnabled() === true;
  const requireChannel = channel => {
    check();
    if (!channelEnabled(channel)) throw fail("This approved channel is paused in Support settings.", "SUPPORT_CHANNEL_PAUSED");
  };
  const routingProofs = new WeakMap(), relayProofs = new WeakSet();
  const readReference = reference => {
    check();
    const doc = privateJson(reference);
    if (!currentDocument(doc, erpSite, environment, clock())) throw fail("A current Support reference document is required.");
    return doc;
  };
  const resolveSecret = async reference => {
    check();
    const ref = config.secretRefs[reference];
    if (!ref) throw fail("The secret reference is outside the reviewed Support configuration.");
    const value = typeof bindings.resolveSecret === "function"
      ? await bindings.resolveSecret({ application: "support", erpSite, environment, reference, reviewedPath: ref.path })
      : ref.key === undefined ? (reference === config.email?.gateway?.publicKeyRef
        ? privateText(ref.path, 65536) : privateText(ref.path, 65536).replace(/\r?\n$/, "")) : privateJson(ref.path)[ref.key];
    check();
    if (typeof value !== "string" || !value.length || value.length > 65536) throw fail("The authorized secret reference is unavailable.");
    return value;
  };
  const openClaw = config.whatsapp?.provider === "OPENCLAW_GATEWAY_HTTP"
    ? createSupportOpenClawWhatsAppTransport({ settings: config.whatsapp, erpSite, environment,
      resolveSecret, checkConfiguration: check, fetchImpl: bindings.fetch || globalThis.fetch }) : null;
  const erpContacts = config.recipientSource ? createSupportErpNotificationContacts({
    erpSite, accountIds: Object.fromEntries(["whatsapp", "email"].filter(channel => channelSettings(channel))
      .map(channel => [channel, channelSettings(channel).accountId])),
    listEligibleStaff: scope => {
      check();
      if (typeof hooks.listEligibleStaff !== "function") throw fail("The current ERP Staff directory is unavailable.");
      return hooks.listEligibleStaff(scope);
    },
    readUser: scope => {
      check();
      if (typeof hooks.readUser !== "function") throw fail("The current native ERP contact reader is unavailable.");
      return hooks.readUser(scope);
    },
  }) : null;
  const gatewayFactory = config.email?.gateway?.provider === "DKIM_ALIGNED"
    ? createSupportDkimEmailVerifier : createSupportEmailGatewayVerifier;
  const gatewayVerifier = bindings.emailGatewayVerifier ?? (config.email?.gateway ? gatewayFactory({
    db, settings: config.email, erpSite, environment, resolveSecret, clock, checkConfiguration: check,
  }) : null);
  const nativeEmail = config.email?.provider === "SMTP_IMAP" ? createSupportEmailTransport({
    settings: config.email, erpSite, environment, resolveSecret, clock, checkConfiguration: check,
    ingressVerifier: gatewayVerifier,
  }) : {};
  const emailClient = bindings.emailClient ?? nativeEmail.emailClient;
  const emailIngress = bindings.emailIngress ?? nativeEmail.emailIngress;
  const emailInbox = bindings.emailInbox ?? nativeEmail.emailInbox;
  const emailReceiptResolver = bindings.emailReceiptResolver ?? nativeEmail.emailReceiptResolver;
  const mailClientReady = () => emailClient?.reviewed === true && emailClient.reference === config.email?.transportRef &&
    emailClient.preservesMessageId === true && emailClient.preservesReplyTo === true &&
    emailClient.noRetryAfterDispatch === true && typeof emailClient.send === "function";
  const readContacts = () => {
    const rows = readReference(config.recipientMappingsRef).mappings;
    if (!Array.isArray(rows) || rows.length > 20000) throw fail("Complete reviewed contact mappings are required.");
    return rows;
  };
  const mapping = async scope => {
    check();
    const { channel, accountId, erpUser, senderId } = scope;
    const settings = channelSettings(channel);
    if (!settings || settings.accountId !== accountId ||
        scope.erpSite !== undefined && scope.erpSite !== erpSite ||
        scope.application !== undefined && scope.application !== "support")
      throw fail("The contact account is outside Support scope.");
    if (erpContacts) {
      const proof = await erpContacts.resolve({ ...scope, application: "support", erpSite });
      check();
      return freeze({ ...proof, current: true });
    }
    const rows = readContacts().filter(row => row?.channel === channel && row.accountId === accountId &&
      row.active === true && (erpUser === undefined || row.erpUser === erpUser) &&
      (senderId === undefined || contact(channel, row.recipient) === contact(channel, senderId)));
    if (rows.length !== 1 || !id(rows[0].erpUser, 140)) throw fail("The exact current contact mapping is ambiguous or unavailable.", "SUPPORT_CONTACT_UNVERIFIED", 403);
    const recipient = contact(channel, rows[0].recipient);
    return freeze({ verified: true, current: true, application: "support", erpSite, channel, accountId,
      erpUser: rows[0].erpUser, senderId: recipient, recipient });
  };
  const allowMessageKind = (kind, channel, row = null) => {
    check();
    const policy = validateSupportNotificationDispatchPolicy(config.worker?.dispatchPolicy, {
      erpSite, environment, required: environment === "PRODUCTION" || Boolean(openClaw),
    });
    if (policy && (!policy.allowedKinds.includes(kind) || !policy.channels.includes(channel)))
      throw fail("This message kind or channel is outside the reviewed activation.", "SUPPORT_NOTIFICATION_SCOPE_DISABLED", 403);
    if (policy && row && row.created_ms < policy.notBeforeMs)
      throw fail("This retained delivery predates the reviewed activation.", "SUPPORT_NOTIFICATION_BEFORE_ACTIVATION", 403);
  };
  const allowDispatch = scope => {
    check();
    requireChannel(scope.channel);
    const a = config.dispatchApproval;
    if (config.dispatchEnabled !== true || !(environment === "PRODUCTION" && a.allAuthorizedRecipients === true ||
        a.approvedRecipientUserIds?.includes(scope.erpUser)))
      throw fail("Dispatch is disabled or this real recipient is outside its approved scope.", "SUPPORT_DISPATCH_DISABLED", 503);
  };
  const templateFor = (kind, channel, expectedVersion) => {
    const value = readReference(config.templatesRef).templates?.[kind]?.[channel];
    if (!value || !id(value.version) || expectedVersion && expectedVersion !== value.version)
      throw fail("The exact approved template version is unavailable.");
    return value;
  };
  const render = (text, scope) => {
    if (typeof text !== "string" || text.length > 64000) throw fail("A bounded approved template is required.");
    return text.replace(/\{\{([A-Za-z0-9_.]+)\}\}/g, (_, path) => {
      let value = { payload: scope.payload, erpUser: scope.erpUser, eventId: scope.eventId, kind: scope.kind };
      for (const key of path.split(".")) {
        if (["__proto__", "constructor", "prototype"].includes(key) || !value || !Object.hasOwn(value, key))
          throw fail("A required approved template field is missing.");
        value = value[key];
      }
      if (!["string", "number", "boolean"].includes(typeof value)) throw fail("Template fields must be plain scalar values.");
      return String(value);
    });
  };
  const intentTable = "support_transport_intents";
  db.exec([
    "CREATE TABLE IF NOT EXISTS " + intentTable + "(",
    "erp_site TEXT NOT NULL,channel TEXT NOT NULL,account_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,",
    "delivery_id TEXT NOT NULL,kind TEXT NOT NULL,erp_user TEXT NOT NULL,recipient TEXT NOT NULL,",
    "payload_hash TEXT NOT NULL,template_version TEXT NOT NULL,message_json TEXT NOT NULL,",
    "expected_version TEXT,alert_expires_ms INTEGER,reply_token_cipher TEXT,alert_bound INTEGER NOT NULL DEFAULT 0,",
    "state TEXT NOT NULL CHECK(state IN ('PREPARED','SENDING','UNCERTAIN','ACCEPTED','DELIVERED','BOUNCED')),",
    "provider_id TEXT,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,",
    "PRIMARY KEY(erp_site,channel,account_id,idempotency_key),UNIQUE(erp_site,delivery_id));",
    "CREATE INDEX IF NOT EXISTS idx_support_transport_provider ON " + intentTable + "(erp_site,channel,account_id,provider_id);",
    "CREATE TRIGGER IF NOT EXISTS support_transport_identity BEFORE UPDATE ON " + intentTable,
    " WHEN OLD.erp_site!=NEW.erp_site OR OLD.channel!=NEW.channel OR OLD.account_id!=NEW.account_id",
    " OR OLD.idempotency_key!=NEW.idempotency_key OR OLD.delivery_id!=NEW.delivery_id OR OLD.kind!=NEW.kind",
    " OR OLD.erp_user!=NEW.erp_user OR OLD.recipient!=NEW.recipient OR OLD.payload_hash!=NEW.payload_hash",
    " OR OLD.template_version!=NEW.template_version OR OLD.message_json!=NEW.message_json",
    " OR OLD.expected_version IS NOT NEW.expected_version OR OLD.alert_expires_ms IS NOT NEW.alert_expires_ms",
    " OR OLD.reply_token_cipher IS NOT NEW.reply_token_cipher OR NEW.alert_bound<OLD.alert_bound",
    " OR (OLD.provider_id IS NOT NULL AND OLD.provider_id IS NOT NEW.provider_id)",
    " BEGIN SELECT RAISE(ABORT,'Support transport intent and native receipt identities are immutable'); END;",
    "CREATE TABLE IF NOT EXISTS support_relay_reply_polls(erp_site TEXT NOT NULL,delivery_id TEXT NOT NULL,",
    "last_polled_ms INTEGER NOT NULL DEFAULT 0,last_reply_id TEXT,PRIMARY KEY(erp_site,delivery_id));",
  ].join("\n"));
  const rowFor = scope => db.prepare("SELECT * FROM " + intentTable + " WHERE erp_site=? AND delivery_id=?")
    .get(erpSite, scope.deliveryId);
  const assertRow = (row, scope) => {
    const settings = channelSettings(scope.channel);
    if (!row || scope.erpSite !== erpSite || row.erp_user !== scope.erpUser || row.channel !== scope.channel ||
        row.account_id !== settings?.accountId || row.idempotency_key !== scope.idempotencyKey ||
        row.kind !== (scope.kind || "TICKET_CREATED") || row.payload_hash !== digest(scope.payload)) throw fail("The exact immutable transport intent does not match.", "SUPPORT_TRANSPORT_IDENTITY_CONFLICT", 409);
    return row;
  };
  const tokenKey = async () => {
    const secret = await resolveSecret(config.email.replyTokenKeyRef);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(secret)) throw fail("The private reply-token encryption key is invalid.");
    const key = Buffer.from(secret, "base64");
    if (key.length !== 32 || key.toString("base64") !== secret) throw fail("A canonical 256-bit reply-token key is required.");
    return key;
  };
  const sealToken = async (token, aad) => {
    const key = await tokenKey(), iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(aad));
    const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
    return JSON.stringify({ iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: encrypted.toString("base64") });
  };
  const openToken = async row => {
    const sealed = JSON.parse(row.reply_token_cipher), decipher = createDecipheriv("aes-256-gcm",
      await tokenKey(), Buffer.from(sealed.iv, "base64"));
    decipher.setAAD(Buffer.from(row.idempotency_key));
    decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
    const token = Buffer.concat([decipher.update(Buffer.from(sealed.data, "base64")), decipher.final()]).toString("utf8");
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw fail("The retained reply token is invalid.");
    return token;
  };
  const resultFor = (row, scope) => freeze({ verified: true, application: "support", erpSite,
    deliveryId: row.delivery_id, erpUser: row.erp_user, channel: row.channel, accountId: row.account_id,
    idempotencyKey: row.idempotency_key, providerId: row.provider_id, status: row.state });
  async function prepareDelivery(scope) {
    check();
    requireChannel(scope.channel);
    if (scope.erpSite !== erpSite || !["whatsapp", "email"].includes(scope.channel) ||
        !id(scope.deliveryId) || !id(scope.idempotencyKey, 1000) || !id(scope.erpUser, 140))
      throw fail("An exact durable Support delivery scope is required.");
    const settings = channelSettings(scope.channel);
    if (!settings) throw fail("This channel is unconfigured.");
    const kind = scope.kind || "TICKET_CREATED";
    if (!["TICKET_CREATED", "ACK", "ASSIGNEE"].includes(kind)) throw fail("Unknown Support delivery kind.");
    let row = rowFor(scope);
    allowMessageKind(kind, scope.channel, row);
    const recipient = await mapping({ ...scope, accountId: settings.accountId });
    const template = templateFor(kind, scope.channel, scope.templateVersion);
    if (!row) {
      let alert = null, tokenCipher = null;
      if (kind === "TICKET_CREATED") {
        if (typeof hooks.prepareTicketAlert !== "function") throw fail("Exact W07 alert-version preparation is unavailable.");
        alert = await hooks.prepareTicketAlert({ ...scope, application: "support", accountId: settings.accountId,
          senderId: recipient.recipient });
        if (alert?.verified !== true || alert.erpSite !== erpSite || alert.erpUser !== scope.erpUser ||
            alert.taskId !== scope.payload?.taskId || !/^[a-f0-9]{64}$/.test(alert.expectedVersion || "") ||
            !Number.isSafeInteger(alert.expiresMs) || alert.expiresMs <= clock())
          throw fail("The exact current ticket assignment version was not verified.");
        if (scope.channel === "email") tokenCipher = await sealToken(randomBytes(32).toString("base64url"), scope.idempotencyKey);
      }
      let message;
      if (scope.channel === "whatsapp" && openClaw) {
        const text = render(template.textBody, { ...scope, kind });
        if (!text.trim() || text.length > 3500 || Buffer.byteLength(text, "utf8") > 16384 ||
            Buffer.from(text, "utf8").toString("utf8") !== text ||
            /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text) ||
            !id(scope.idempotencyKey, 200) || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(scope.idempotencyKey))
          throw fail("A bounded reviewed plain WhatsApp alert and exact delivery key are required.");
        message = { type: "text", text };
      } else if (scope.channel === "whatsapp") {
        if (!id(template.name, 512) || !id(template.languageCode, 40) ||
            !Array.isArray(template.bodyParameters) || template.bodyParameters.length > 100)
          throw fail("The approved WhatsApp template is invalid.");
        const parameters = template.bodyParameters.map(value => {
          const text = render(value, { ...scope, kind });
          if (!text || text.length > 4000) throw fail("A WhatsApp template parameter is invalid.");
          return { type: "text", text };
        });
        message = { messaging_product: "whatsapp", recipient_type: "individual", to: recipient.recipient,
          type: "template", template: { name: template.name, language: { code: template.languageCode },
            components: parameters.length ? [{ type: "body", parameters }] : null } };
      } else {
        const subject = render(template.subject, { ...scope, kind }), textBody = render(template.textBody, { ...scope, kind });
        if (!id(subject, 998) || textBody.length > 64000) throw fail("A safe bounded email template is required.");
        const reply = kind === "ACK" ? messageId(scope.payload?.inReplyTo) : null;
        message = { fromAddress: email(settings.fromAddress), recipient: recipient.recipient, subject, textBody,
          messageId: "<" + randomUUID() + ".support@" + settings.replyDomain.toLowerCase() + ">",
          inReplyTo: reply, references: reply ? [reply] : [], headers: kind === "ACK"
            ? { "X-Support-ACK": "1", "Auto-Submitted": "auto-replied" } : {} };
      }
      allowMessageKind(kind, scope.channel);
      db.prepare("INSERT OR IGNORE INTO " + intentTable +
        "(erp_site,channel,account_id,idempotency_key,delivery_id,kind,erp_user,recipient,payload_hash,template_version," +
        "message_json,expected_version,alert_expires_ms,reply_token_cipher,state,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'PREPARED',?,?)")
        .run(erpSite, scope.channel, settings.accountId, scope.idempotencyKey, scope.deliveryId, kind, scope.erpUser,
          recipient.recipient, digest(scope.payload), template.version, JSON.stringify(message),
          alert?.expectedVersion || null, alert?.expiresMs || null, tokenCipher, clock(), clock());
      row = rowFor(scope);
    }
    assertRow(row, scope);
    allowMessageKind(row.kind, row.channel, row);
    if (row.recipient !== recipient.recipient || row.template_version !== template.version)
      throw fail("Contact or template changed; retain and review the original delivery intent.", "SUPPORT_TRANSPORT_REFERENCE_CHANGED", 409);
    const proof = Object.freeze({ deliveryId: row.delivery_id });
    routingProofs.set(proof, { deliveryId: row.delivery_id, idempotencyKey: row.idempotency_key,
      channel: row.channel, recipient: row.recipient, preparedAt: clock() });
    return Object.freeze({ verified: true, ready: true, erpSite, erpUser: row.erp_user, channel: row.channel,
      templateVersion: row.template_version, routingProof: proof });
  }
  async function boundedHttp(url, options, timeoutMs) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await (bindings.fetch || globalThis.fetch)(url, { ...options, redirect: "error", signal: controller.signal });
      if (Number(response.headers?.get("content-length") || 0) > 1048576) throw fail("Provider response exceeds its bound.");
      const reader = response.body?.getReader();
      if (!reader) throw fail("A bounded provider response stream is required.");
      const chunks = []; let size = 0;
      try {
        while (true) {
          const next = await reader.read(); if (next.done) break;
          size += next.value.byteLength;
          if (size > 1048576) { await reader.cancel(); throw fail("Provider response exceeds its bound."); }
          chunks.push(Buffer.from(next.value));
        }
      } finally { reader.releaseLock(); }
      return { ok: response.ok, status: response.status, body: Buffer.concat(chunks).toString("utf8") };
    } finally { clearTimeout(timer); }
  }
  async function sendDelivery(scope) {
    allowDispatch(scope);
    let row = assertRow(rowFor(scope), scope);
    allowMessageKind(row.kind, row.channel, row);
    if (["ACCEPTED", "DELIVERED", "BOUNCED"].includes(row.state)) return resultFor(row, scope);
    if (row.state !== "PREPARED") throw fail("The original send is uncertain; reconcile without resending.", "SUPPORT_SEND_UNCERTAIN", 409);
    const supplied = scope.routingProof?.routingProof || scope.routingProof, proof = routingProofs.get(supplied);
    if (!proof || proof.deliveryId !== row.delivery_id || proof.idempotencyKey !== row.idempotency_key ||
        proof.recipient !== row.recipient || clock() - proof.preparedAt > 120000)
      throw fail("A current server-prepared routing proof is required.", "SUPPORT_ROUTING_PROOF_INVALID", 403);
    const settings = channelSettings(row.channel);
    const fresh = await mapping({ channel: row.channel, accountId: row.account_id, erpUser: row.erp_user });
    if (fresh.recipient !== row.recipient) throw fail("The recipient mapping changed.", "SUPPORT_CONTACT_CHANGED", 409);
    const message = JSON.parse(row.message_json);
    let credential = null, emailRequest = null;
    if (row.channel === "whatsapp") {
      if (openClaw) {
        try { credential = await resolveSecret(settings.gatewayTokenRef); }
        catch { throw fail("The reviewed private Gateway credential is unavailable.", "SUPPORT_OPENCLAW_CREDENTIAL_UNAVAILABLE"); }
        // Resolve and validate before claiming SENDING. The adapter resolves the
        // same reference again immediately before its single native HTTP attempt.
        if (!id(credential, 4096) || credential.length < 16 || /\s/u.test(credential))
          throw fail("The reviewed private Gateway credential is unavailable.", "SUPPORT_OPENCLAW_CREDENTIAL_UNAVAILABLE");
      } else credential = await resolveSecret(settings.agentIdRef);
    } else {
      const client = emailClient;
      if (client?.reviewed !== true || client.reference !== settings.transportRef ||
          client.preservesMessageId !== true || client.preservesReplyTo !== true ||
          client.noRetryAfterDispatch !== true || typeof client.send !== "function")
        throw fail("The installed reviewed mail adapter must preserve thread identity and uncertain-send semantics.");
      const replyTo = row.reply_token_cipher
        ? settings.replyLocalPart + "+" + await openToken(row) + "@" + settings.replyDomain.toLowerCase()
        : settings.replyLocalPart + "@" + settings.replyDomain.toLowerCase();
      emailRequest = { application: "support", erpSite, accountId: row.account_id, reference: settings.transportRef,
        idempotencyKey: row.idempotency_key, message: { ...message, replyTo } };
    }
    allowDispatch(scope);
    const latest = await mapping({ channel: row.channel, accountId: row.account_id, erpUser: row.erp_user });
    if (latest.recipient !== row.recipient) throw fail("The recipient mapping changed before dispatch.", "SUPPORT_CONTACT_CHANGED", 409);
    allowDispatch(scope);
    allowMessageKind(row.kind, row.channel, row);
    const claimed = db.prepare("UPDATE " + intentTable + " SET state='SENDING',updated_ms=? WHERE erp_site=? AND delivery_id=? AND state='PREPARED'")
      .run(clock(), erpSite, row.delivery_id);
    if (claimed.changes !== 1) throw fail("Another worker claimed this send; reconcile its existing outcome.", "SUPPORT_SEND_UNCERTAIN", 409);
    routingProofs.delete(supplied);
    try {
      let receipt;
      if (row.channel === "whatsapp" && openClaw) {
        const recipient = "+" + row.recipient;
        const result = await openClaw.send({ application: "support", erpSite, accountId: row.account_id,
          channel: "whatsapp", recipient, text: message.text, idempotencyKey: row.idempotency_key });
        if (result?.state !== "ACCEPTED" || result.accountId !== row.account_id ||
            result.channel !== row.channel || result.recipient !== recipient ||
            result.idempotencyKey !== row.idempotency_key || !id(result.messageId, 500))
          throw fail("The exact local WhatsApp acceptance proof is unverified.");
        receipt = { providerId: result.messageId, status: "ACCEPTED" };
      } else if (row.channel === "whatsapp") {
        const url = new URL(settings.sendPath, settings.baseUrl.replace(/\/?$/, "/")).toString();
        const response = await boundedHttp(url, { method: "POST", headers: {
          "Content-Type": "application/json", AgentId: credential }, body: JSON.stringify(message) }, settings.timeoutMs);
        if (!response.ok) throw fail("The relay outcome requires exact reconciliation.");
        receipt = parseAbitWhatsAppSendReceipt(response.body);
      } else {
        const result = await emailClient.send(emailRequest);
        const success = result?.Success === true || result?.success === true;
        const rawId = result?.ProviderMessageId || result?.providerMessageId;
        if (!success || result?.Success === false || result?.success === false ||
            messageId(rawId) !== message.messageId) throw fail("The exact native email receipt is unverified.");
        receipt = { providerId: messageId(rawId), status: "ACCEPTED" };
      }
      db.prepare("UPDATE " + intentTable + " SET state=?,provider_id=?,updated_ms=? WHERE erp_site=? AND delivery_id=? AND state='SENDING'")
        .run(receipt.status, receipt.providerId, clock(), erpSite, row.delivery_id);
      return resultFor(assertRow(rowFor(scope), scope), scope);
    } catch {
      db.prepare("UPDATE " + intentTable + " SET state='UNCERTAIN',updated_ms=? WHERE erp_site=? AND delivery_id=? AND state='SENDING'")
        .run(clock(), erpSite, row.delivery_id);
      throw fail("Delivery outcome is uncertain; preserve the original intent and reconcile.", "SUPPORT_SEND_UNCERTAIN", 503);
    }
  }
  async function reconcileDelivery(scope) {
    check();
    requireChannel(scope.channel);
    let row = assertRow(rowFor(scope), scope);
    if (["ACCEPTED", "DELIVERED", "BOUNCED"].includes(row.state)) return resultFor(row, scope);
    const resolver = row.channel === "email" ? (emailReceiptResolver || bindings.receiptResolver) : bindings.receiptResolver;
    if (resolver?.reviewed !== true || !id(resolver.reference) ||
        channelSettings(scope.channel)?.receiptLookupRef !== resolver.reference || typeof resolver.lookup !== "function")
      throw fail("No reviewed exact native receipt lookup exists; the send remains uncertain.", "SUPPORT_RECEIPT_LOOKUP_UNAVAILABLE");
    const receipt = await resolver.lookup({ application: "support", erpSite, accountId: row.account_id,
      channel: row.channel, erpUser: row.erp_user, recipient: row.recipient, deliveryId: row.delivery_id,
      idempotencyKey: row.idempotency_key, providerId: row.provider_id, reference: resolver.reference,
      ...(row.channel === "email" ? { messageId: JSON.parse(row.message_json).messageId, createdMs: row.created_ms } : {}) });
    check();
    if (receipt?.verified !== true || receipt.application !== "support" || receipt.erpSite !== erpSite ||
        receipt.accountId !== row.account_id || receipt.channel !== row.channel || receipt.erpUser !== row.erp_user ||
        receipt.deliveryId !== row.delivery_id || receipt.idempotencyKey !== row.idempotency_key ||
        !["ACCEPTED", "DELIVERED", "BOUNCED"].includes(receipt.status) || !id(receipt.providerId, 500) ||
        row.provider_id && row.provider_id !== receipt.providerId) throw fail("Exact receipt reconciliation is unverified.");
    db.prepare("UPDATE " + intentTable + " SET state=?,provider_id=?,updated_ms=? WHERE erp_site=? AND delivery_id=?")
      .run(receipt.status, receipt.providerId, clock(), erpSite, row.delivery_id);
    return resultFor(assertRow(rowFor(scope), scope), scope);
  }
  const waAccount = config.whatsapp ? Object.freeze({ application: "support", reviewed: true,
    accountId: config.whatsapp.accountId, ...(config.whatsapp.webhook || {}),
    relayInboxReviewed: Boolean(config.whatsapp.relayInbox),
    metaWebhookReviewed: Boolean(config.whatsapp.webhook) }) : null;
  const mailAccount = config.email ? Object.freeze({ application: "support", reviewed: true, ...config.email }) : null;
  const transport = {
    reviewed: true, dispatchEnabled: config.dispatchEnabled === true,
    ...(waAccount ? { whatsapp: waAccount } : {}), ...(mailAccount ? { email: mailAccount } : {}),
    prepareDelivery, sendDelivery, reconcileDelivery,
    isVerifiedRelayReply: proof => {
      check();
      return relayProofs.has(proof) && proof.erpSite === erpSite && Number.isSafeInteger(proof.verifiedAtMs) &&
        proof.verifiedAtMs <= clock() && clock() - proof.verifiedAtMs <= 120000;
    },
    resolveSender: scope => mapping(scope),
    verifySenderBinding: async scope => {
      const channel = String(scope.channel).toLowerCase(), found = await mapping({ ...scope, channel });
      if (digest(JSON.stringify(found.senderId)) !== scope.senderHash)
        throw fail("The sender hash does not match the current contact.", "SUPPORT_SENDER_CHANGED", 403);
      return { ...found, channel: scope.channel, senderHash: scope.senderHash };
    },
    ...(config.whatsapp?.webhook ? { resolveSecret: scope => {
      if (scope.application !== "support" || scope.erpSite !== erpSite || scope.accountId !== waAccount.accountId ||
          scope.reference !== waAccount.webhookSecretRef || scope.purpose !== "whatsapp-webhook-hmac")
        throw fail("Webhook secret request is outside reviewed Support scope.", "SUPPORT_SECRET_SCOPE_DENIED", 403);
      return resolveSecret(scope.reference);
    } } : {}),
    recordWhatsAppReceipt: scope => {
      check();
      if (scope.authenticated !== true || scope.application !== "support" || scope.erpSite !== erpSite ||
          scope.channel !== "whatsapp" || scope.accountId !== config.whatsapp?.accountId || !id(scope.providerId))
        throw fail("Authenticated exact Support provider receipt is required.", "SUPPORT_RECEIPT_SCOPE_DENIED", 403);
      const rows = db.prepare("SELECT * FROM " + intentTable + " WHERE erp_site=? AND channel='whatsapp' AND account_id=? AND provider_id=?")
        .all(erpSite, scope.accountId, scope.providerId);
      if (rows.length !== 1 || !scope.recipientId || phone(scope.recipientId) !== rows[0].recipient)
        throw fail("The receipt does not identify exactly one Support outbound recipient.", "SUPPORT_RECEIPT_CONFLICT", 409);
      const row = rows[0], status = { sent: "ACCEPTED", delivered: "DELIVERED", read: "DELIVERED", failed: "BOUNCED" }[scope.status];
      if (!status || row.state === "BOUNCED" && status !== "BOUNCED" || row.state === "DELIVERED" && status === "BOUNCED")
        throw fail("Conflicting terminal delivery receipt.", "SUPPORT_RECEIPT_CONFLICT", 409);
      if (row.state !== "DELIVERED" || status === "DELIVERED")
        db.prepare("UPDATE " + intentTable + " SET state=?,updated_ms=? WHERE erp_site=? AND delivery_id=?")
          .run(status, clock(), erpSite, row.delivery_id);
      return { verified: true, deliveryId: row.delivery_id, status };
    },
  };
  const mailIngress = emailIngress;
  if (mailAccount && mailIngress?.reviewed === true && mailIngress.reference === mailAccount.ingressRef &&
      mailIngress.authenticatesSender === true && typeof mailIngress.verify === "function") {
    transport.verifyEmailIngress = async scope => {
      check();
      requireChannel("email");
      if (scope.reference !== mailAccount.ingressRef || scope.erpSite !== erpSite ||
          !Buffer.isBuffer(scope.rawMessage)) throw fail("Exact trusted email ingress scope is required.", "SUPPORT_EMAIL_INGRESS_DENIED", 403);
      const proof = await mailIngress.verify(scope);
      check();
      if (proof?.verified !== true || proof.senderAuthenticated !== true ||
          proof.bodySha256 !== digest(scope.rawMessage) ||
          ["application", "accountId", "inboxId", "folder", "consumerId"].some(k => proof[k] !== mailAccount[k]) ||
          proof.erpSite !== erpSite || !proof.message || email(proof.authenticatedSender) !== email(proof.message.from))
        throw fail("Authenticated sender and raw-message proof are unverified.", "SUPPORT_EMAIL_INGRESS_DENIED", 401);
      return proof;
    };
  }
  const mailbox = emailInbox;
  if (mailAccount && mailbox?.reviewed === true && mailbox.reference === mailAccount.inboxAdapterRef &&
      mailbox.completeAscendingPages === true && mailbox.readOnly === true && mailbox.ownershipReviewed === true &&
      typeof mailbox.inspectMailbox === "function" && typeof mailbox.listPage === "function") {
    const checkMailboxScope = scope => {
      check();
      requireChannel("email");
      if (scope.erpSite !== erpSite || ["application", "accountId", "inboxId", "folder", "consumerId"]
        .some(k => scope[k] !== mailAccount[k])) throw fail("Inbox request is outside its reviewed scope.", "SUPPORT_INBOX_SCOPE_DENIED", 403);
    };
    transport.inbox = Object.freeze({ reviewed: true,
      inspectMailbox: scope => { checkMailboxScope(scope); return mailbox.inspectMailbox(scope); },
      listPage: scope => { checkMailboxScope(scope); return mailbox.listPage(scope); } });
  }
  const ticketNotifications = Object.freeze({
    dispatchEnabled: config.dispatchEnabled === true,
    templates: () => {
      const result = { reviewed: true };
      for (const channel of ["whatsapp", "email"]) if (channelSettings(channel))
        result[channel] = templateFor("TICKET_CREATED", channel).version;
      return result;
    },
    prepare: scope => prepareDelivery({ ...scope, kind: "TICKET_CREATED" }),
    send: sendDelivery, reconcile: reconcileDelivery,
    supportsIdempotency: () => false,
  });
  async function bindPendingTicketAlerts(registerReceipt, { limit = 20 } = {}) {
    check();
    if (typeof registerReceipt !== "function" || !Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw fail("A server-owned receipt binder and bounded batch are required.");
    const rows = db.prepare("SELECT t.* FROM " + intentTable + " t JOIN support_ticket_notification_deliveries d " +
      "ON d.erp_site=t.erp_site AND d.delivery_id=t.delivery_id AND d.provider_id=t.provider_id " +
      "WHERE t.erp_site=? AND t.kind='TICKET_CREATED' AND t.alert_bound=0 " +
      "AND t.state IN ('ACCEPTED','DELIVERED') AND d.status IN ('ACCEPTED','DELIVERED') " +
      "AND t.alert_expires_ms>? ORDER BY t.created_ms,t.delivery_id LIMIT ?").all(erpSite, clock(), limit);
    const results = [];
    for (const row of rows) {
      try {
        if (row.alert_expires_ms <= clock()) throw fail("The sent alert has expired.");
        const input = { deliveryId: row.delivery_id, providerMessageId: row.provider_id, senderId: row.recipient,
          expectedVersion: row.expected_version, expiresMs: row.alert_expires_ms,
          ...(row.channel === "email" ? { replyToken: await openToken(row) } : {}) };
        // Secret resolution may await I/O; eligibility must still hold before binding.
        if (row.alert_expires_ms <= clock()) throw fail("The sent alert has expired.");
        await registerReceipt(input);
        db.prepare("UPDATE " + intentTable + " SET alert_bound=1,updated_ms=? WHERE erp_site=? AND delivery_id=?")
          .run(clock(), erpSite, row.delivery_id);
        results.push({ deliveryId: row.delivery_id, bound: true });
      } catch { results.push({ deliveryId: row.delivery_id, bound: false, code: "SUPPORT_ALERT_BINDING_PENDING" }); }
    }
    return Object.freeze({ processed: rows.length, results });
  }
  async function lookupWhatsAppReply({ providerMessageId } = {}) {
    check();
    requireChannel("whatsapp");
    const wa = config.whatsapp, settings = wa?.relayInbox;
    if (!settings || !id(providerMessageId)) throw fail("Reviewed exact-quote relay lookup is unavailable.");
    const rows = db.prepare("SELECT * FROM " + intentTable +
      " WHERE erp_site=? AND channel='whatsapp' AND account_id=? AND provider_id=? AND state IN ('ACCEPTED','DELIVERED')")
      .all(erpSite, wa.accountId, providerMessageId);
    if (rows.length !== 1 || rows[0].alert_bound !== 1) throw fail("The quoted message is not one exact activated Support alert.", "SUPPORT_RELAY_SCOPE_DENIED", 403);
    const row = rows[0], token = await resolveSecret(settings.tokenRef);
    const url = new URL(settings.lookupPath, settings.baseUrl.replace(/\/?$/, "/"));
    url.searchParams.set("QuoteMsgId", providerMessageId);
    const response = await boundedHttp(url.toString(), { method: "GET", headers: { Token: token } }, wa.timeoutMs);
    if (!response.ok) throw fail("The relay lookup is unverified; an HTTP failure is not evidence of no reply.");
    let value;
    try { value = JSON.parse(response.body); } catch { throw fail("The exact relay response is invalid."); }
    if (value === null) return Object.freeze({ verified: true, received: false, application: "support", erpSite, accountId: wa.accountId });
    const messageIds = ["Wa_messageid", "wa_messageid", "MessageId", "messageId"]
      .filter(k => Object.hasOwn(value, k)).map(k => value[k]);
    const senderIds = ["From", "Phone_Number"].filter(k => value[k] !== undefined && value[k] !== null && value[k] !== "")
      .map(k => contact("whatsapp", value[k]));
    if (!messageIds.length || messageIds.some(v => !id(v)) || new Set(messageIds).size !== 1 ||
        !senderIds.length || new Set(senderIds).size !== 1 || senderIds[0] !== row.recipient ||
        value.QuoteMsgId !== providerMessageId ||
        value.Type !== "text" || value.Forwarded === true || value.forwarded === true ||
        typeof value.Body !== "string" || value.Body.length > 4000) throw fail("The relay reply has ambiguous sender, quote or text evidence.");
    const proof = freeze({ verified: true, received: true, source: "ABIT_RELAY_LOOKUP", application: "support",
      erpSite, accountId: wa.accountId, erpUser: row.erp_user, senderId: row.recipient, messageId: messageIds[0],
      quotedMessageId: providerMessageId, text: value.Body, verifiedAtMs: clock() });
    relayProofs.add(proof);
    return proof;
  }
  async function pollWhatsAppReplies(receive, { limit = 20 } = {}) {
    check(); requireChannel("whatsapp");
    if (!config.whatsapp?.relayInbox) return Object.freeze({ configured: false, processed: 0, results: [] });
    if (typeof receive !== "function" || !Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw fail("A server-owned relay receiver and bounded page are required.");
    const rows = db.prepare("SELECT t.* FROM " + intentTable + " t LEFT JOIN support_relay_reply_polls p ON p.erp_site=t.erp_site AND p.delivery_id=t.delivery_id WHERE t.erp_site=? AND t.channel='whatsapp' AND t.account_id=? AND t.alert_bound=1 AND t.alert_expires_ms>? AND t.state IN ('ACCEPTED','DELIVERED') ORDER BY COALESCE(p.last_polled_ms,0),t.created_ms,t.delivery_id LIMIT ?")
      .all(erpSite, config.whatsapp.accountId, clock(), limit);
    const results = [];
    for (const row of rows) {
      if (!workerEnabled()) break;
      db.prepare("INSERT INTO support_relay_reply_polls(erp_site,delivery_id,last_polled_ms) VALUES(?,?,?) ON CONFLICT(erp_site,delivery_id) DO UPDATE SET last_polled_ms=excluded.last_polled_ms")
        .run(erpSite, row.delivery_id, clock());
      try {
        const proof = await lookupWhatsAppReply({ providerMessageId: row.provider_id });
        if (!proof.received) { results.push({ deliveryId: row.delivery_id, received: false }); continue; }
        const result = await receive(proof);
        if (!result || !id(result.replyId)) throw fail("The relay reply was not durably received.");
        db.prepare("UPDATE support_relay_reply_polls SET last_reply_id=? WHERE erp_site=? AND delivery_id=?")
          .run(result.replyId, erpSite, row.delivery_id);
        results.push({ deliveryId: row.delivery_id, received: true, replyId: result.replyId, state: result.state });
      } catch { results.push({ deliveryId: row.delivery_id, pending: true, code: "SUPPORT_RELAY_RECONCILIATION_REQUIRED" }); }
    }
    return Object.freeze({ configured: true, processed: results.length, results: Object.freeze(results) });
  }
  return Object.freeze({
    transport: Object.freeze(transport), ticketNotifications,
    approvalCapabilities: () => {
      check(); // External approval only; never call mutable settings hooks here.
      const workerConfigured = config.worker?.enabled === true && config.worker.reviewed === true &&
        config.worker.ownershipReviewed === true;
      return Object.freeze({
        whatsapp: Object.freeze({ configured: Boolean(config.whatsapp), dispatchApproved: Boolean(config.whatsapp) && config.dispatchEnabled === true }),
        email: Object.freeze({ configured: Boolean(config.email), dispatchApproved: Boolean(config.email) && mailClientReady() && config.dispatchEnabled === true }),
        worker: Object.freeze({ configured: workerConfigured, dispatchApproved: workerConfigured }),
      });
    },
    configuration: () => {
      check();
      return Object.freeze({ application: "support", erpSite, environment, sourceReference: SOURCE_REVISION,
        configured: true, dispatchEnabled: config.dispatchEnabled === true,
        whatsappOutboundConfigured: Boolean(config.whatsapp), metaIngressConfigured: Boolean(config.whatsapp?.webhook),
        relayInboxConfigured: Boolean(config.whatsapp?.relayInbox),
        emailSendAdapterConfigured: mailClientReady(),
        emailIngressConfigured: typeof transport.verifyEmailIngress === "function",
        inboxConfigured: Boolean(transport.inbox), nativeAcceptanceVerified: false,
        channels: Object.freeze({
          whatsapp: Object.freeze({ configured: Boolean(config.whatsapp), enabled: Boolean(config.whatsapp) && channelEnabled("whatsapp") }),
          email: Object.freeze({ configured: Boolean(config.email), enabled: Boolean(config.email) && channelEnabled("email") }),
        }),
        workerEnabled: config.worker?.enabled === true && workerEnabled(),
      });
    },
    workerConfiguration: () => {
      check();
      return Object.freeze({ ...(config.worker || {}), application: "support", erpSite, environment,
        enabled: config.worker?.enabled === true && workerEnabled(),
        configuredEnabled: config.worker?.enabled === true,
        reviewed: config.reviewed === true && config.worker?.reviewed === true,
        configurationExpiresAt: config.expiresAt });
    },
    attachWorkflowHooks(value) {
      if (hooks.prepareTicketAlert || typeof value?.prepareTicketAlert !== "function" ||
          value.isChannelEnabled !== undefined && typeof value.isChannelEnabled !== "function" ||
          value.isWorkerEnabled !== undefined && typeof value.isWorkerEnabled !== "function" ||
          config.recipientSource && (typeof value.listEligibleStaff !== "function" || typeof value.readUser !== "function"))
        throw fail("Ticket alert preparation, recipient readers and settings policy may be bound once to the server workflow.");
      hooks.prepareTicketAlert = value.prepareTicketAlert;
      hooks.isChannelEnabled = value.isChannelEnabled || null;
      hooks.isWorkerEnabled = value.isWorkerEnabled || null;
      hooks.listEligibleStaff = value.listEligibleStaff || null;
      hooks.readUser = value.readUser || null;
    },
    bindPendingTicketAlerts, lookupWhatsAppReply, pollWhatsAppReplies,
    isVerifiedRelayReply: transport.isVerifiedRelayReply,
  });
}
