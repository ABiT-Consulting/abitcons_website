"use strict";
const BLOCKED_PRODUCTION_HOSTS = new Set(["support.abit.ai", "abitask.abit.ai", "devpulse.abit.ai", "erp.abit.ai"]);
function fail(message) { throw new Error(message); }
function origin(value) {
  if (typeof value !== "string" || value !== value.trim() || value.length > 2048 ||
      /[\\\u0000-\u0020\u007f]/.test(value)) fail("An explicit HTTPS DEV origin is required.");
  let url; try { url = new URL(value); } catch { fail("DEV origin is invalid."); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || url.hostname.endsWith(".") ||
      BLOCKED_PRODUCTION_HOSTS.has(url.hostname.toLowerCase())) fail("Use the reviewed HTTPS DEV origin; production targets are not allowed.");
  if (url.origin !== value && url.origin + "/" !== value) fail("DEV origin must use its canonical form.");
  return url.origin;
}
function validateDevConfig(input) {
  const allowed = new Set(["schemaVersion", "environment", "reviewed", "applicationId", "origin", "startPath", "externalOrigins"]);
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !allowed.has(key)) ||
      input.schemaVersion !== 1 || input.environment !== "DEV" || input.reviewed !== true)
    fail("A reviewed DEV configuration is required.");
  if (input.applicationId !== "ai.abit.supportportal.dev") fail("This candidate uses its separate Support DEV application identity.");
  const approvedOrigin = origin(input.origin);
  if (typeof input.startPath !== "string" || !input.startPath.startsWith("/") || input.startPath.startsWith("//") ||
      /[\\\u0000-\u001f\u007f]/.test(input.startPath) || input.startPath.length > 2048) fail("A same-origin start path is required.");
  const start = new URL(input.startPath, approvedOrigin);
  if (start.origin !== approvedOrigin || start.username || start.password) fail("Start path is outside the approved DEV origin.");
  if (!Array.isArray(input.externalOrigins) || input.externalOrigins.length > 20) fail("Explicit external origin allowlist is required.");
  const externalOrigins = [...new Set(input.externalOrigins.map(origin))];
  if (externalOrigins.includes(approvedOrigin)) fail("The primary origin cannot be an external destination.");
  return Object.freeze({ schemaVersion: 1, environment: "DEV", reviewed: true,
    applicationId: input.applicationId, origin: approvedOrigin, startPath: start.pathname + start.search + start.hash,
    startUrl: start.href, externalOrigins: Object.freeze(externalOrigins) });
}
function navigationDecision(config, target, userInitiated = false) {
  let url; try { url = new URL(target); } catch { return "DENY"; }
  if (url.protocol !== "https:" || url.username || url.password || /[\\\u0000-\u0020\u007f]/.test(target)) return "DENY";
  if (url.origin === config.origin) return "IN_APP";
  return userInitiated && config.externalOrigins.includes(url.origin) ? "CONFIRM_EXTERNAL" : "DENY";
}
function microphoneRequestAllowed(config, { requestingOrigin, currentUrl, mediaTypes, userInitiated } = {}) {
  if (userInitiated !== true || requestingOrigin !== config.origin ||
      navigationDecision(config, currentUrl) !== "IN_APP" || !Array.isArray(mediaTypes) ||
      mediaTypes.length !== 1 || mediaTypes[0] !== "audio") return false;
  return true;
}
module.exports = { validateDevConfig, navigationDecision, microphoneRequestAllowed };
