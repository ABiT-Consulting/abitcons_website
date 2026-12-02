import { createRequire } from "node:module";
import { readFileSync, existsSync, realpathSync, lstatSync } from "node:fs";
import { resolve, sep } from "node:path";
import { normalizeErpSite } from "./support-work-items.js";
import { requireCapability } from "./support-identity.js";
const require = createRequire(import.meta.url);
const { validateDevConfig } = require("../platforms/support-dev/runtime-policy.cjs");
const error = (message, status) => Object.assign(new Error(message), { status });
const immutable = value => {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
};
const staticFiles = Object.freeze({
  "/support-dev/sw.js": ["sw.js", "text/javascript; charset=utf-8"],
  "/support-dev/bootstrap.js": ["bootstrap.js", "text/javascript; charset=utf-8"],
  "/support-dev/icon-192.png": ["icon-192.png", "image/png"],
  "/support-dev/icon-512.png": ["icon-512.png", "image/png"],
  "/support-dev/unconfigured.html": ["unconfigured.html", "text/html; charset=utf-8"],
});
const manifest = configuration => ({
  id: "/support-dev", name: "ABiT Support Portal DEV", short_name: "Support DEV",
  start_url: configuration ? configuration.startPath : "/support-dev/unconfigured.html",
  scope: "/", display: "standalone", background_color: "#ffffff", theme_color: "#0b3c68",
  icons: [{ src: "/support-dev/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/support-dev/icon-512.png", sizes: "512x512", type: "image/png" }],
});

/** Mount only in the isolated DEV application. Configuration is server-owned, never HTTP input. */
export function createSupportPlatformService({ rootDir, erpSite: configuredSite, configuration = null,
  assetRoot = null, authorizeStaff } = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (typeof authorizeStaff !== "function" || typeof rootDir !== "string")
    throw error("Current Staff authorization and the exact Support source root are required.", 503);
  const configured = configuration == null || configuration.reviewed !== true ? null : validateDevConfig(configuration);
  const directory = resolve(assetRoot || resolve(rootDir, "platforms/support-dev/pwa/dist"));
  const readAsset = relative => {
    // The caller can select only a fixed allowlist entry, never a path supplied by an HTTP client.
    if (!Object.values(staticFiles).some(([name]) => name === relative)) throw error("Asset not found.", 404);
    const path = resolve(directory, relative);
    if (!existsSync(path)) throw error("The reviewed DEV PWA artifact has not been installed.", 503);
    const actualRoot = realpathSync(directory), actual = realpathSync(path);
    if (lstatSync(path).isSymbolicLink() || !actual.startsWith(actualRoot + sep) ||
        !lstatSync(actual).isFile()) throw error("PWA asset source is outside the approved package.", 503);
    const bytes = readFileSync(actual);
    if (bytes.length > 2 * 1024 * 1024) throw error("PWA asset exceeds the reviewed bound.", 503);
    return bytes;
  };
  const artifactsPresent = () => {
    try { for (const [name] of Object.values(staticFiles)) readAsset(name); return true; }
    catch { return false; }
  };
  async function getState(request) {
    const identity = await authorizeStaff(request);
    requireCapability(identity, "staff:tasks:read");
    if (identity?.erpSite !== erpSite || identity.accountKind !== "Staff" ||
        !Array.isArray(identity.roles) || !identity.roles.includes("Assignee") || identity.roles.includes("Client"))
      throw error("Current Support Staff authorization is required.", 403);
    const available = Boolean(configured && artifactsPresent());
    return immutable({
      identity: { erpSite, erpUser: identity.erpUser, accountKind: identity.accountKind,
        roles: [...identity.roles], capabilities: [...identity.capabilities] },
      applicationId: "ai.abit.supportportal.dev", environment: "DEV", available,
      reason: !configured ? "REVIEWED_DEV_CONFIGURATION_REQUIRED" :
        available ? null : "PWA_ARTIFACT_INSTALLATION_REQUIRED",
      configuration: configured ? { schemaVersion: 1, reviewed: true, environment: "DEV",
        applicationId: configured.applicationId, origin: configured.origin, startPath: configured.startPath,
        externalOrigins: [...configured.externalOrigins] } : null,
      manifestUrl: available ? "/support-dev/manifest.webmanifest" : null,
      serviceWorkerUrl: available ? "/support-dev/sw.js" : null,
      bootstrapUrl: available ? "/support-dev/bootstrap.js" : null,
      userActionRequired: true,
      native: { windows: "acceptance-pending", android: "acceptance-pending", macos: "acceptance-pending",
        iphone: "acceptance-pending", ipad: "acceptance-pending" },
      installedWorkflowVerified: false,
    });
  }
  function staticAsset(pathname) {
    if (pathname === "/support-dev/manifest.webmanifest") {
      return { status: 200, headers: { "Content-Type": "application/manifest+json; charset=utf-8",
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
      body: Buffer.from(JSON.stringify(manifest(configured)) + "\n") };
    }
    const entry = staticFiles[pathname];
    if (!entry) return null;
    const headers = { "Content-Type": entry[1], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (pathname === "/support-dev/sw.js") headers["Service-Worker-Allowed"] = "/";
    if (pathname.endsWith(".html")) headers["Content-Security-Policy"] =
      "default-src 'none'; style-src 'none'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    return { status: 200, headers, body: readAsset(entry[0]) };
  }
  return Object.freeze({ getState, staticAsset });
}

/** Optional plain Node route adapter; existing authenticated fetch must call the state endpoint. */
export function createSupportPlatformRoutes({ service, sendJson } = {}) {
  if (!service || typeof service.getState !== "function" || typeof service.staticAsset !== "function" ||
      typeof sendJson !== "function") throw error("Platform service and response adapter are required.", 503);
  return async (request, response, url) => {
    const pathname = url.pathname;
    if (pathname !== "/api/support/platforms" && !pathname.startsWith("/support-dev/")) return false;
    try {
      if (request.method !== "GET") throw error("Method not allowed.", 405);
      if (pathname === "/api/support/platforms") sendJson(response, 200, await service.getState(request));
      else {
        const asset = service.staticAsset(pathname);
        if (!asset) throw error("Asset not found.", 404);
        response.writeHead(asset.status, asset.headers); response.end(asset.body);
      }
    } catch (failure) {
      sendJson(response, failure.status || 500, { success: false,
        error: failure.status ? failure.message : "Support platform configuration is unavailable." });
    }
    return true;
  };
}
