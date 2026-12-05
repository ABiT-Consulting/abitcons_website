import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";

const fail = (message, status = 422) => Object.assign(new Error(message), { status });
const canonical = (value, max = 500) => typeof value === "string" && value.length > 0 &&
  value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
const phone = value => {
  if (typeof value !== "string" || !/^\+?[1-9][0-9]{5,14}$/.test(value)) throw fail("Invalid WhatsApp sender identity.");
  return value.replace(/^\+/, "");
};

/** Ported narrow security primitive from the pinned Hafilat WhatsAppWebhookSecurity. */
export function verifySupportWhatsAppSignature(rawBody, supplied, secret) {
  if (!Buffer.isBuffer(rawBody) || typeof secret !== "string" || secret.length < 1 ||
      typeof supplied !== "string" || !/^sha256=[a-fA-F0-9]{64}$/.test(supplied)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const actual = Buffer.from(supplied.slice(7), "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * An explicit Support account route, not a replacement Hafilat webhook.
 * resolveSecret accepts an authorized reference; secret values are never persisted or returned.
 * No business command can enter through a supplied authentication flag.
 */
export function createSupportWhatsAppReplies({
  erpSite: configuredSite, commands, account, providers = {}, maximumBytes = 256 * 1024,
} = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (!commands || typeof commands.receive !== "function" || account?.reviewed !== true ||
      account.application !== "support" || !["accountId", "wabaId", "phoneNumberId", "webhookSecretRef"]
        .every(key => canonical(account[key], 300)) ||
      !Number.isInteger(maximumBytes) || maximumBytes < 1024 || maximumBytes > 1024 * 1024) {
    throw fail("A reviewed Support WhatsApp account and authorized secret reference are required.", 503);
  }
  const route = Object.freeze({ ...account });
  async function receive({ rawBody, signature } = {}) {
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0 || rawBody.length > maximumBytes)
      throw fail("Webhook body is empty or exceeds the configured bound.", rawBody?.length > maximumBytes ? 413 : 400);
    if (typeof providers.resolveSecret !== "function") throw fail("Authorized webhook secret resolver is unavailable.", 503);
    const secret = await providers.resolveSecret({ application: "support", erpSite,
      accountId: route.accountId, reference: route.webhookSecretRef, purpose: "whatsapp-webhook-hmac" });
    if (!verifySupportWhatsAppSignature(rawBody, signature, secret)) throw fail("Webhook signature is invalid.", 401);
    let envelope;
    try { envelope = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody)); }
    catch { throw fail("Webhook payload is invalid.", 400); }
    if (envelope?.object !== "whatsapp_business_account" || !Array.isArray(envelope.entry) ||
        envelope.entry.length > 64) throw fail("Unknown WhatsApp envelope.", 400);
    const messages = [], receipts = [], seen = new Map();
    let ignoredScopes = 0;
    for (const entry of envelope.entry) {
      if (!entry || !Array.isArray(entry.changes)) throw fail("Malformed WhatsApp entry.", 400);
      for (const change of entry.changes) {
        const value = change?.value;
        if (!value || typeof value !== "object") throw fail("Malformed WhatsApp change.", 400);
        if (entry.id !== route.wabaId || value.metadata?.phone_number_id !== route.phoneNumberId) {
          ignoredScopes++; continue;
        }
        if (change.field !== "messages" || (!Array.isArray(value.messages) && !Array.isArray(value.statuses)))
          throw fail("Unknown content in Support WhatsApp scope.", 400);
        if (value.messages && !Array.isArray(value.messages)) throw fail("Malformed message collection.", 400);
        if (value.statuses && !Array.isArray(value.statuses)) throw fail("Malformed receipt collection.", 400);
        for (const item of value.messages || []) {
          if (!item || !canonical(item.id) || !canonical(item.from, 16)) throw fail("Malformed WhatsApp message.", 400);
          const senderId = phone(item.from), quotedMessageId = item.context?.id ?? null;
          if (quotedMessageId !== null && !canonical(quotedMessageId)) throw fail("Malformed quoted message ID.", 400);
          // Media, reactions and forwarded content never become assignment text.
          const forwarded = item.context?.forwarded === true || item.context?.frequently_forwarded === true;
          const body = item.type === "text" && !forwarded && typeof item.text?.body === "string" ? item.text.body : "";
          if (body.length > 4000) throw fail("WhatsApp command body is too long.", 413);
          const normalized = { messageId: item.id, senderId, quotedMessageId, text: body };
          const hash = createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
          if (seen.has(item.id) && seen.get(item.id) !== hash) throw fail("Conflicting message IDs in one envelope.", 409);
          if (!seen.has(item.id)) { messages.push(normalized); seen.set(item.id, hash); }
        }
        for (const receipt of value.statuses || []) {
          if (!canonical(receipt?.id) || !["sent", "delivered", "read", "failed"].includes(receipt.status))
            throw fail("Malformed Support delivery receipt.", 400);
          receipts.push({ providerId: receipt.id, status: receipt.status,
            recipientId: receipt.recipient_id ? phone(receipt.recipient_id) : null });
        }
      }
    }
    if (messages.length > 1000 || receipts.length > 1000) throw fail("Webhook event count exceeds the configured bound.", 413);
    const results = [];
    for (const message of messages) {
      if (typeof providers.resolveSender !== "function") throw fail("WhatsApp sender mapping is unavailable.", 503);
      const sender = await providers.resolveSender({ application: "support", erpSite, channel: "whatsapp",
        accountId: route.accountId, senderId: message.senderId });
      if (sender?.verified !== true || sender.erpSite !== erpSite || sender.channel !== "whatsapp" ||
          sender.accountId !== route.accountId || sender.senderId !== message.senderId ||
          !canonical(sender.erpUser, 140)) throw fail("WhatsApp sender identity is unverified.", 403);
      results.push(await commands.receive({ authenticated: true, application: "support", erpSite,
        channel: "whatsapp", accountId: route.accountId, erpUser: sender.erpUser, ...message }));
    }
    let routedReceipts = 0;
    if (typeof providers.recordReceipt === "function") for (const receipt of receipts) {
      // Adapter must perform an exact outbound lookup in the Support namespace before updating an outbox.
      const result = await providers.recordReceipt({ authenticated: true, application: "support", erpSite,
        accountId: route.accountId, channel: "whatsapp", ...receipt });
      if (result?.verified === true) routedReceipts++;
    }
    return Object.freeze({ authenticated: true, application: "support", processed: results.length,
      ignoredScopes, routedReceipts, results });
  }
  return Object.freeze({ receive });
}
