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

function canonicalProductionOrigin(value) {
  if (typeof value !== "string" || value !== value.trim() || value.length > 2048 ||
      /[\\\\\u0000-\u0020\u007f]/.test(value)) fail("A canonical reviewed HTTPS origin is required.");
  let url; try { url = new URL(value); } catch { fail("Production origin is invalid."); }
  if (url.protocol !== "https:" || !url.hostname || url.origin !== value || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || url.hostname.endsWith("."))
    fail("A canonical reviewed HTTPS origin is required.");
  return url.origin;
}
function validateProductionConfig(input, { expectedOrigin, applicationId, now = Date.now() } = {}) {
  const allowed = new Set(["schemaVersion", "environment", "reviewed", "applicationId", "origin",
    "startPath", "externalOrigins", "reviewId", "reviewedBy", "expiresAt"]);
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !allowed.has(key)) ||
      input.schemaVersion !== 1 || input.environment !== "PRODUCTION" || input.reviewed !== true ||
      typeof applicationId !== "string" || !/^[a-z][a-z0-9]*(?:[.][a-z][a-z0-9]*)+$/.test(applicationId) ||
      applicationId === "ai.abit.supportportal.dev" || input.applicationId !== applicationId ||
      ![input.reviewId, input.reviewedBy].every(value => typeof value === "string" && value === value.trim() &&
        value.length > 0 && value.length <= 180 && !/[\u0000-\u001f\u007f]/.test(value)) ||
      typeof input.expiresAt !== "string" || !Number.isFinite(Date.parse(input.expiresAt)) ||
      Date.parse(input.expiresAt) <= now) fail("A separate current reviewed production package identity is required.");
  const approvedOrigin = canonicalProductionOrigin(expectedOrigin);
  if (canonicalProductionOrigin(input.origin) !== approvedOrigin)
    fail("Production configuration does not match the reviewed runtime origin.");
  if (typeof input.startPath !== "string" || !input.startPath.startsWith("/") || input.startPath.startsWith("//") ||
      /[\\\\\u0000-\u001f\u007f]/.test(input.startPath) || input.startPath.length > 2048)
    fail("A same-origin start path is required.");
  const start = new URL(input.startPath, approvedOrigin);
  if (start.origin !== approvedOrigin || start.username || start.password) fail("Start path is outside the reviewed origin.");
  if (!Array.isArray(input.externalOrigins) || input.externalOrigins.length > 20)
    fail("An explicit external origin allowlist is required.");
  const externalOrigins = input.externalOrigins.map(canonicalProductionOrigin);
  if (new Set(externalOrigins).size !== externalOrigins.length || externalOrigins.includes(approvedOrigin))
    fail("External origins must be unique and separate from the primary origin.");
  return Object.freeze({ schemaVersion: 1, environment: "PRODUCTION", reviewed: true, applicationId,
    origin: approvedOrigin, startPath: start.pathname + start.search + start.hash, startUrl: start.href,
    externalOrigins: Object.freeze(externalOrigins), reviewId: input.reviewId,
    reviewedBy: input.reviewedBy, expiresAt: new Date(Date.parse(input.expiresAt)).toISOString() });
}
/** Profile is embedded at packaging time; it must never be taken from configuration.json or HTTP input. */
function validatePackagedConfig(input, profile) {
  if (!profile || profile.schemaVersion !== 1 || !["DEV", "PRODUCTION"].includes(profile.environment) ||
      profile.environment !== input?.environment || profile.applicationId !== input?.applicationId ||
      typeof profile.origin !== "string" || !profile.origin ||
      !/^[a-f0-9]{64}$/.test(profile.configurationSha256 || ""))
    fail("Configuration does not match this compiled Support package.");
  const configuration = profile.environment === "DEV" ? validateDevConfig(input) :
    validateProductionConfig(input, { expectedOrigin: profile.origin, applicationId: profile.applicationId });
  if (configuration.origin !== profile.origin) fail("Configuration origin does not match this compiled package.");
  return configuration;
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

/** Blob URLs are downloadable bytes only; navigationDecision intentionally still denies them. */
function supportDownloadAllowed(config, { currentUrl, initiatorOrigin, targetUrl, urlChain } = {}) {
  try {
    if (typeof config?.origin !== "string" || typeof currentUrl !== "string" ||
        currentUrl.length > 8192 || navigationDecision(config, currentUrl) !== "IN_APP" ||
        initiatorOrigin !== config.origin || !Array.isArray(urlChain) ||
        urlChain.length < 1 || urlChain.length > 32 || urlChain[urlChain.length - 1] !== targetUrl) return false;
    const sameOriginBytes = value => {
      if (typeof value !== "string" || value.length < 1 || value.length > 8192 ||
          /[\\\u0000-\u0020\u007f]/.test(value)) return false;
      const url = new URL(value);
      if (url.protocol === "https:")
        return url.origin === config.origin && !url.username && !url.password;
      if (url.protocol !== "blob:" || !value.startsWith("blob:https://") || url.origin !== config.origin) return false;
      // The outer blob URL hides its embedded credentials; inspect the inner URL too.
      const inner = new URL(value.slice(5));
      return inner.protocol === "https:" && inner.origin === config.origin &&
        !inner.username && !inner.password && inner.pathname.length > 1 && !inner.search && !inner.hash;
    };
    return sameOriginBytes(targetUrl) && urlChain.every(sameOriginBytes);
  } catch { return false; }
}

/** The caller registers this exact handler on the owning WebContents session. */
function createSupportDownloadHandler({ config, webContents, onInterrupted = () => {} } = {}) {
  if (!config || !webContents || typeof onInterrupted !== "function")
    fail("A configured Support window and download handler are required.");
  return (event, item, initiatingWebContents) => {
    const deny = () => { try { event.preventDefault(); } catch {} return false; };
    try {
      if (initiatingWebContents !== webContents || typeof webContents.isDestroyed !== "function" ||
          webContents.isDestroyed() || typeof webContents.getURL !== "function" ||
          typeof item?.getInitiatorOrigin !== "function" || typeof item.getURL !== "function" ||
          typeof item.getURLChain !== "function" || typeof item.setSaveDialogOptions !== "function" ||
          typeof item.once !== "function" || !supportDownloadAllowed(config, {
            currentUrl: webContents.getURL(), initiatorOrigin: item.getInitiatorOrigin(),
            targetUrl: item.getURL(), urlChain: item.getURLChain(),
          })) return deny();
      // The user chooses the OS destination. Production never sets a path or opens the result.
      item.setSaveDialogOptions({ title: "Save Support file" });
      item.once("done", (_event, state) => {
        if (state !== "interrupted") return;
        try { onInterrupted(); } catch {}
      });
      return true; // Admission is not proof that a file has been saved.
    } catch { return deny(); }
  };
}

module.exports = { validateDevConfig, validateProductionConfig, validatePackagedConfig, navigationDecision, microphoneRequestAllowed, supportDownloadAllowed, createSupportDownloadHandler };
