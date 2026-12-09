import { normalizeErpSite } from "./support-work-items.js";

const CHANNELS = Object.freeze(["whatsapp", "email"]);
const KEYS = new Set(["version", "application", "erpSite", "environment", "reviewed",
  "reviewId", "notBeforeMs", "allowedKinds", "channels"]);
const failure = (message, code = "SUPPORT_NOTIFICATION_POLICY_INVALID") =>
  Object.assign(new Error(message), { code, status: 503 });

/**
 * A reviewed, persisted activation boundary; never derive it from the current
 * process clock. This initial release authorizes new-ticket Admin alerts only.
 * Other message kinds need their own prospective source/receipt policy before
 * they can be enabled. DEV callers may explicitly retain legacy fixture scope.
 */
export function validateSupportNotificationDispatchPolicy(policy, {
  erpSite: configuredSite, environment = "PRODUCTION", required = environment === "PRODUCTION",
} = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (!["DEV", "PRODUCTION"].includes(environment) || typeof required !== "boolean")
    throw failure("The notification policy environment is invalid.");
  if (policy === null || policy === undefined) {
    if (required || environment === "PRODUCTION")
      throw failure("A reviewed prospective notification policy is required.", "SUPPORT_NOTIFICATION_POLICY_REQUIRED");
    return null;
  }
  if (!policy || typeof policy !== "object" || Array.isArray(policy) ||
      Object.keys(policy).some(key => !KEYS.has(key)) ||
      policy.version !== 1 || policy.application !== "support" || policy.erpSite !== erpSite ||
      policy.environment !== environment || policy.reviewed !== true ||
      typeof policy.reviewId !== "string" || policy.reviewId !== policy.reviewId.trim() ||
      !policy.reviewId || policy.reviewId.length > 180 || /[\u0000-\u001f\u007f]/.test(policy.reviewId) ||
      !Number.isSafeInteger(policy.notBeforeMs) || policy.notBeforeMs <= 0 ||
      policy.notBeforeMs > 8640000000000000 ||
      !Array.isArray(policy.allowedKinds) || policy.allowedKinds.length !== 1 ||
      policy.allowedKinds[0] !== "TICKET_CREATED" ||
      !Array.isArray(policy.channels) || policy.channels.length < 1 || policy.channels.length > 2 ||
      new Set(policy.channels).size !== policy.channels.length ||
      policy.channels.some(channel => !CHANNELS.includes(channel)))
    throw failure("Only explicitly reviewed prospective ticket-notification scope is supported.");
  return Object.freeze({
    version: 1, application: "support", erpSite, environment, reviewed: true,
    reviewId: policy.reviewId, notBeforeMs: policy.notBeforeMs,
    allowedKinds: Object.freeze(["TICKET_CREATED"]),
    channels: Object.freeze(CHANNELS.filter(channel => policy.channels.includes(channel))),
  });
}
