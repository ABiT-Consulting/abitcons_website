import { normalizeErpSite } from "./support-work-items.js";

// Installed OpenClaw 2026.11.5 contracts:
// docs/gateway/tools-invoke-http-api.md; dist/tools-invoke-shared-Ci7-ETtv.mjs;
// dist/message-action-runner-BCPpIElV.mjs; dist/message-Nlll69f2.mjs.
// A Gateway receipt proves provider acceptance, never handset delivery/read.
const ENDPOINT = "http://127.0.0.1:18789/tools/invoke";
const MAXIMUM_RESPONSE_BYTES = 64 * 1024;
const MAXIMUM_TEXT_CHARACTERS = 3500;
const MAXIMUM_TEXT_BYTES = 16 * 1024;
const canonical = (value, maximum = 500) => typeof value === "string" &&
  value.length > 0 && value.length <= maximum && value === value.trim() &&
  !/[\u0000-\u001f\u007f]/u.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (message, code, status = 503) => Object.assign(new Error(message), { code, status });
const uncertain = reason => Object.assign(fail(
  "WhatsApp acceptance was not verified. Reconcile the retained attempt before sending again.",
  "SUPPORT_OPENCLAW_UNCERTAIN"), { outcome: "UNCERTAIN", reason });
const invalidSettings = () => fail(
  "An exact reviewed local OpenClaw account and private credential reference are required.",
  "SUPPORT_OPENCLAW_CONFIGURATION_INVALID");
const invalidRequest = () => fail(
  "An exact server-prepared Support WhatsApp recipient, text and delivery key are required.",
  "SUPPORT_OPENCLAW_REQUEST_INVALID", 422);
const requestKeys = new Set(["application", "erpSite", "accountId", "channel",
  "recipient", "text", "idempotencyKey"]);

function reviewedRouting(settings) {
  if (settings.supportRoutingReviewed !== true || !canonical(settings.agentId, 64) ||
      !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(settings.agentId) ||
      !canonical(settings.sessionKey, 400)) return false;
  const prefix = "agent:" + settings.agentId + ":";
  if (!settings.sessionKey.startsWith(prefix)) return false;
  const suffix = settings.sessionKey.slice(prefix.length);
  return /^[a-z0-9][a-z0-9._:-]{0,299}$/.test(suffix) && !/^(main|global)(:|$)/.test(suffix);
}

/**
 * Structure only. The caller validates the reference against private-file
 * secretRefs and verifies the EXISTING agent/destination-history routing belongs
 * to Support. A name or a custom source session alone does not prove isolation.
 * This adapter does not create agents, pair accounts or change Gateway settings.
 */
export function validateSupportOpenClawWhatsAppSettings(settings) {
  if (!record(settings) || settings.provider !== "OPENCLAW_GATEWAY_HTTP" ||
      settings.reviewed !== true || settings.accountVerified !== true || !reviewedRouting(settings) ||
      !canonical(settings.accountId, 128) || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(settings.accountId) ||
      settings.endpoint !== ENDPOINT || !canonical(settings.gatewayTokenRef, 200) ||
      !Number.isInteger(settings.timeoutMs) || settings.timeoutMs < 5000 || settings.timeoutMs > 60000)
    throw invalidSettings();
  return settings;
}

function checkedRequest(value, scope) {
  if (!record(value) || Object.keys(value).some(key => !requestKeys.has(key)) ||
      value.application !== "support" || value.erpSite !== scope.erpSite ||
      value.accountId !== scope.accountId || value.channel !== "whatsapp" ||
      typeof value.recipient !== "string" || !/^\+[1-9][0-9]{5,14}$/.test(value.recipient) ||
      typeof value.text !== "string" || !value.text.trim() ||
      value.text.length > MAXIMUM_TEXT_CHARACTERS || Buffer.byteLength(value.text, "utf8") > MAXIMUM_TEXT_BYTES ||
      Buffer.from(value.text, "utf8").toString("utf8") !== value.text ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value.text) ||
      !canonical(value.idempotencyKey, 200) || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value.idempotencyKey))
    throw invalidRequest();
  return Object.freeze({ application: "support", erpSite: scope.erpSite, accountId: scope.accountId,
    channel: "whatsapp", recipient: value.recipient, text: value.text, idempotencyKey: value.idempotencyKey });
}

function discard(response) {
  try { void response?.body?.cancel?.().catch(() => {}); } catch { /* Never expose a response body. */ }
}

async function boundedJson(response, assertCurrent) {
  if (response?.status !== 200 || response.redirected === true ||
      response.url && response.url !== ENDPOINT) {
    discard(response); throw uncertain("HTTP_RESPONSE_UNVERIFIED");
  }
  const type = response.headers?.get?.("content-type") || "";
  if (!/^application\/json(?:\s*;|$)/i.test(type)) {
    discard(response); throw uncertain("RECEIPT_UNVERIFIED");
  }
  const declared = response.headers?.get?.("content-length");
  if (declared !== null && declared !== undefined &&
      (!/^[0-9]+$/.test(declared) || !Number.isSafeInteger(Number(declared)) ||
        Number(declared) > MAXIMUM_RESPONSE_BYTES)) {
    discard(response); throw uncertain("RESPONSE_BOUND_EXCEEDED");
  }
  if (typeof response.body?.getReader !== "function") throw uncertain("RECEIPT_UNVERIFIED");
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      assertCurrent();
      const next = await reader.read();
      assertCurrent();
      if (next.done) break;
      if (!(next.value instanceof Uint8Array)) throw uncertain("RECEIPT_UNVERIFIED");
      bytes += next.value.byteLength;
      if (bytes > MAXIMUM_RESPONSE_BYTES) throw uncertain("RESPONSE_BOUND_EXCEEDED");
      chunks.push(next.value);
    }
    if (bytes === 0) throw uncertain("RECEIPT_UNVERIFIED");
    const joined = Buffer.concat(chunks, bytes);
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(joined));
  } catch (error) {
    try { void reader.cancel().catch(() => {}); } catch { /* Preserve the uncertain result. */ }
    if (error?.code === "SUPPORT_OPENCLAW_UNCERTAIN") throw error;
    throw uncertain("RECEIPT_UNVERIFIED");
  } finally {
    try { reader.releaseLock(); } catch { /* A timed-out reader may still be settling. */ }
  }
}

function checkedReceipt(body, request, token) {
  if (!record(body) || body.ok !== true || !record(body.result) ||
      !record(body.result.details)) throw uncertain("RECEIPT_UNVERIFIED");
  const details = body.result.details, native = details.result;
  // These are the installed core-message tool's structured fields. Text-only,
  // arbitrary plugin shapes and mere HTTP success are not accepted as receipts.
  if (details.accountId !== request.accountId || details.channel !== "whatsapp" ||
      details.to !== request.recipient || !["direct", "gateway"].includes(details.via) ||
      !record(native) || !canonical(native.messageId) ||
      !/^[a-zA-Z0-9._~:/+=@-]+$/.test(native.messageId) ||
      native.messageId.includes(token) ||
      native.channel !== undefined && native.channel !== "whatsapp" ||
      native.accountId !== undefined && native.accountId !== request.accountId ||
      native.runId !== undefined && native.runId !== request.idempotencyKey)
    throw uncertain("RECEIPT_SCOPE_UNVERIFIED");
  const expectedJid = request.recipient.slice(1) + "@s.whatsapp.net";
  for (const value of [native.to, native.toJid, native.chatId]) {
    if (value !== undefined && value !== request.recipient && value !== expectedJid)
      throw uncertain("RECEIPT_SCOPE_UNVERIFIED");
  }

  if (body.result.content !== undefined && !Array.isArray(body.result.content))
    throw uncertain("RECEIPT_UNVERIFIED");
  const nodes = [body], ids = new Set();
  // jsonResult duplicates the payload in text. Inspect parseable structured text
  // too, so a conflicting native receipt cannot be hidden behind details.
  for (const item of body.result.content || []) {
    if (item?.type === "text" && typeof item.text === "string") {
      try { const parsed = JSON.parse(item.text); if (record(parsed)) nodes.push(parsed); }
      catch { /* Optional human-readable normalization notices are not receipts. */ }
    }
  }
  let visited = 0;
  while (nodes.length) {
    const value = nodes.pop();
    if (++visited > 4096) throw uncertain("RECEIPT_UNVERIFIED");
    if (Array.isArray(value)) { nodes.push(...value); continue; }
    if (!record(value)) continue;
    if (value.accountId !== undefined && value.accountId !== request.accountId ||
        value.channel !== undefined && value.channel !== "whatsapp" ||
        value.runId !== undefined && value.runId !== request.idempotencyKey ||
        [value.to, value.toJid, value.chatId].some(target => target !== undefined &&
          target !== request.recipient && target !== expectedJid))
      throw uncertain("RECEIPT_SCOPE_UNVERIFIED");
    if (value.ok === false || value.isError === true || value.dryRun === true ||
        value.partialDelivery === true || value.sentBeforeError === true || value.delivered === false ||
        value.error !== undefined && value.error !== null && value.error !== false && value.error !== "" ||
        value.suppressionReason !== undefined && value.suppressionReason !== null ||
        value.deliveryStatus !== undefined && value.deliveryStatus !== "sent" ||
        value.status !== undefined && !["sent", "settled"].includes(value.status))
      throw uncertain("DELIVERY_NOT_ACCEPTED");
    for (const key of ["messageId", "providerMessageId"]) {
      if (value[key] !== undefined) {
        if (!canonical(value[key])) throw uncertain("RECEIPT_UNVERIFIED");
        ids.add(value[key]);
      }
    }
    if (value.messageIds !== undefined) {
      if (!Array.isArray(value.messageIds) || value.messageIds.length !== 1 ||
          !canonical(value.messageIds[0])) throw uncertain("RECEIPT_AMBIGUOUS");
      ids.add(value.messageIds[0]);
    }
    for (const child of Object.values(value)) {
      if (child !== null && typeof child === "object") nodes.push(child);
    }
  }
  if (ids.size !== 1 || !ids.has(native.messageId)) throw uncertain("RECEIPT_AMBIGUOUS");
  return Object.freeze({ state: "ACCEPTED", accountId: request.accountId, channel: "whatsapp",
    recipient: request.recipient, messageId: native.messageId, idempotencyKey: request.idempotencyKey });
}

/**
 * Construction performs no network, credential read, timer creation or service
 * discovery. Only the server outbox calls send after persisting SENDING.
 * Exactly one HTTP attempt; the outbox retains and reconciles uncertain results.
 * No login, pairing, auth repair, alternate account, fallback transport or LLM.
 */
export function createSupportOpenClawWhatsAppTransport({
  settings: supplied, erpSite, environment = "DEV", resolveSecret,
  checkConfiguration = () => {}, fetchImpl = globalThis.fetch,
} = {}) {
  if (normalizeErpSite(erpSite) !== erpSite || !["DEV", "PRODUCTION"].includes(environment) ||
      typeof resolveSecret !== "function" || typeof checkConfiguration !== "function" ||
      typeof fetchImpl !== "function") throw invalidSettings();
  const value = validateSupportOpenClawWhatsAppSettings(supplied);
  const settings = Object.freeze({ accountId: value.accountId, endpoint: ENDPOINT,
    agentId: value.agentId, sessionKey: value.sessionKey,
    gatewayTokenRef: value.gatewayTokenRef, timeoutMs: value.timeoutMs });
  const scope = Object.freeze({ erpSite, accountId: settings.accountId });

  async function send(value) {
    const request = checkedRequest(value, scope);
    const controller = new AbortController();
    let expired = false, dispatched = false, timer;
    const assertCurrent = () => {
      if (expired) throw uncertain("TIMEOUT");
      checkConfiguration();
    };
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        controller.abort();
        reject(uncertain("TIMEOUT"));
      }, settings.timeoutMs);
    });
    const operation = (async () => {
      assertCurrent();
      let token;
      try { token = await resolveSecret(settings.gatewayTokenRef); }
      catch { throw fail("The reviewed private Gateway credential is unavailable.",
        "SUPPORT_OPENCLAW_CREDENTIAL_UNAVAILABLE"); }
      if (!canonical(token, 4096) || token.length < 16 || /\s/u.test(token))
        throw fail("The reviewed private Gateway credential is unavailable.",
          "SUPPORT_OPENCLAW_CREDENTIAL_UNAVAILABLE");
      assertCurrent();
      const body = {
        tool: "message", action: "send", idempotencyKey: request.idempotencyKey,
        agentId: settings.agentId, sessionKey: settings.sessionKey,
        args: { channel: "whatsapp", accountId: settings.accountId, target: request.recipient,
          message: request.text, idempotencyKey: request.idempotencyKey },
      };
      dispatched = true;
      const response = await fetchImpl(settings.endpoint, {
        method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
        referrerPolicy: "no-referrer", signal: controller.signal,
        headers: { "content-type": "application/json", accept: "application/json",
          authorization: "Bearer " + token },
        body: JSON.stringify(body),
      });
      const payload = await boundedJson(response, assertCurrent);
      assertCurrent();
      return checkedReceipt(payload, request, token);
    })();
    try { return await Promise.race([operation, deadline]); }
    catch (error) {
      if (error?.code === "SUPPORT_OPENCLAW_UNCERTAIN") throw error;
      if (!dispatched && error?.code === "SUPPORT_OPENCLAW_CREDENTIAL_UNAVAILABLE") throw error;
      // Never propagate raw HTTP bodies, request headers, auth errors or causes.
      throw uncertain(expired ? "TIMEOUT" : dispatched ? "TRANSPORT_UNVERIFIED" : "CONFIGURATION_UNAVAILABLE");
    } finally { clearTimeout(timer); }
  }
  return Object.freeze({ send });
}
