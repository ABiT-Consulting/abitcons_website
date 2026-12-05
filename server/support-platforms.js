import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { createSupportDownloadCatalog } from "./support-platform-downloads.js";
import { readFileSync, existsSync, realpathSync, lstatSync } from "node:fs";
import { resolve, sep } from "node:path";
import { normalizeErpSite } from "./support-work-items.js";
import { requireCapability } from "./support-identity.js";
import { validateSupportPlatformConfiguration } from "./support-platform-config.js";
const error = (message, status) => Object.assign(new Error(message), { status });
const immutable = value => {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
};
const names = Object.freeze({
  "sw.js": "text/javascript; charset=utf-8", "bootstrap.js": "text/javascript; charset=utf-8",
  "icon-192.png": "image/png", "icon-512.png": "image/png", "unconfigured.html": "text/html; charset=utf-8",
});
const publicConfiguration = configuration => {
  if (!configuration) return null;
  const value = { schemaVersion: 1, environment: configuration.environment, reviewed: true,
    applicationId: configuration.applicationId, origin: configuration.origin, startPath: configuration.startPath,
    externalOrigins: [...configuration.externalOrigins] };
  if (configuration.environment === "PRODUCTION") Object.assign(value, {
    reviewId: configuration.reviewId, reviewedBy: configuration.reviewedBy, expiresAt: configuration.expiresAt,
  });
  return value;
};

/** Runtime-owned environment/origin/identity; HTTP input cannot select a production profile. */
export function createSupportPlatformService({ rootDir, erpSite: configuredSite, configuration = null,
  assetRoot = null, downloadManifestFile = null, downloadRoot = null, authorizeStaff,
  expectedEnvironment = "DEV", expectedOrigin = null, applicationId = null } = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (typeof authorizeStaff !== "function" || typeof rootDir !== "string" ||
      !["DEV", "PRODUCTION"].includes(expectedEnvironment))
    throw error("Current Staff authorization and the exact Support runtime are required.", 503);
  const production = expectedEnvironment === "PRODUCTION";
  const packageId = applicationId || (production ? null : "ai.abit.supportportal.dev");
  if (production && (!expectedOrigin || !packageId || packageId === "ai.abit.supportportal.dev"))
    throw error("Production platform origin and package identity must be explicitly bound to the runtime.", 503);
  const profileOptions = { expectedEnvironment, expectedOrigin, applicationId: packageId };
  const downloads = createSupportDownloadCatalog({ manifestFile: downloadManifestFile, downloadRoot, ...profileOptions });
  const configured = configuration == null || configuration.reviewed !== true ? null :
    validateSupportPlatformConfiguration(configuration, profileOptions);
  // Recheck production review expiry whenever capabilities or static entry metadata are served.
  const currentConfiguration = () => configured ? validateSupportPlatformConfiguration(
    publicConfiguration(configured), profileOptions) : null;
  const basePath = production ? "/support-app/" : "/support-dev/";
  const title = production ? "ABiT Support Portal" : "ABiT Support Portal DEV";
  const shortName = production ? "Support" : "Support DEV";
  const directory = resolve(assetRoot || resolve(rootDir, "platforms/support-dev/pwa/dist"));
  const readAsset = relative => {
    if (!Object.hasOwn(names, relative) && relative !== "build-profile.json") throw error("Asset not found.", 404);
    const path = resolve(directory, relative);
    if (!existsSync(path)) throw error("The reviewed Support PWA artifact has not been installed.", 503);
    const actualRoot = realpathSync(directory), actual = realpathSync(path);
    if (lstatSync(path).isSymbolicLink() || !actual.startsWith(actualRoot + sep) ||
        !lstatSync(actual).isFile()) throw error("PWA asset source is outside the approved package.", 503);
    const bytes = readFileSync(actual);
    if (bytes.length > 2 * 1024 * 1024) throw error("PWA asset exceeds the reviewed bound.", 503);
    return bytes;
  };
  const assertPackagedProfile = active => {
    // Existing disabled DEV artifacts remain compatible. Production requires separate prepared assets.
    if (!production) return;
    const profile = JSON.parse(readAsset("build-profile.json").toString("utf8"));
    const digest = createHash("sha256").update(JSON.stringify(publicConfiguration(active), null, 2) + "\n").digest("hex");
    if (!active || profile.schemaVersion !== 1 || profile.environment !== expectedEnvironment ||
        profile.applicationId !== packageId || profile.origin !== expectedOrigin ||
        profile.configurationSha256 !== digest || profile.basePath !== basePath)
      throw error("Installed PWA artifacts do not match this reviewed production profile.", 503);
    for (const name of Object.keys(names)) {
      const expected = name === "bootstrap.js" ? profile.bootstrapSha256 : profile.assetsSha256?.[name];
      if (!/^[a-f0-9]{64}$/.test(expected || "") ||
          createHash("sha256").update(readAsset(name)).digest("hex") !== expected)
        throw error("Installed PWA asset bytes do not match the prepared production package.", 503);
    }
  };
  const artifactsPresent = active => {
    try { assertPackagedProfile(active); for (const name of Object.keys(names)) readAsset(name); return true; }
    catch { return false; }
  };
  async function requireStaff(request) {
    const identity = await authorizeStaff(request);
    requireCapability(identity, "staff:tasks:read");
    if (identity?.erpSite !== erpSite || identity.accountKind !== "Staff" ||
        !Array.isArray(identity.roles) || !identity.roles.includes("Assignee") || identity.roles.includes("Client"))
      throw error("Current Support Staff authorization is required.", 403);
    return identity;
  }
  async function getState(request) {
    const identity = await requireStaff(request);
    const active = currentConfiguration(), available = Boolean(active && artifactsPresent(active));
    return immutable({
      identity: { erpSite, erpUser: identity.erpUser, accountKind: identity.accountKind,
        roles: [...identity.roles], capabilities: [...identity.capabilities] },
      applicationId: packageId, environment: expectedEnvironment, available,
      reason: !active ? (production ? "REVIEWED_PRODUCTION_CONFIGURATION_REQUIRED" : "REVIEWED_DEV_CONFIGURATION_REQUIRED") :
        available ? null : "PWA_ARTIFACT_INSTALLATION_REQUIRED",
      configuration: publicConfiguration(active),
      manifestUrl: available ? basePath + "manifest.webmanifest" : null,
      serviceWorkerUrl: available ? basePath + "sw.js" : null,
      bootstrapUrl: available ? basePath + "bootstrap.js" : null,
      userActionRequired: true,
      downloads: await downloads.getState(),
      native: { windows: "acceptance-pending", android: "acceptance-pending", macos: "acceptance-pending",
        iphone: "acceptance-pending", ipad: "acceptance-pending" },
      installedWorkflowVerified: false,
    });
  }
  function staticAsset(pathname) {
    if (!pathname.startsWith(basePath)) return null;
    const active = currentConfiguration();
    if (production) assertPackagedProfile(active);
    if (pathname === basePath + "manifest.webmanifest") {
      const manifest = { id: basePath.slice(0, -1), name: title, short_name: shortName,
        start_url: active ? active.startPath : basePath + "unconfigured.html", scope: "/", display: "standalone",
        background_color: "#ffffff", theme_color: "#0b3c68",
        icons: [{ src: basePath + "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: basePath + "icon-512.png", sizes: "512x512", type: "image/png" }] };
      return { status: 200, headers: { "Content-Type": "application/manifest+json; charset=utf-8",
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
        body: Buffer.from(JSON.stringify(manifest) + "\n") };
    }
    const name = pathname.slice(basePath.length);
    if (!Object.hasOwn(names, name)) return null;
    const headers = { "Content-Type": names[name], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (name === "sw.js") headers["Service-Worker-Allowed"] = "/";
    if (name.endsWith(".html")) headers["Content-Security-Policy"] =
      "default-src 'none'; style-src 'none'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    return { status: 200, headers, body: readAsset(name) };
  }
  async function openDownload(request, id) {
    await requireStaff(request);
    return downloads.openDownload(id);
  }
  return Object.freeze({ getState, openDownload, staticAsset, basePath });
}

/** Existing authenticated requests supply Staff identity; install assets use only the selected profile route. */
export function createSupportPlatformRoutes({ service, sendJson } = {}) {
  if (!service || typeof service.getState !== "function" || typeof service.staticAsset !== "function" ||
      typeof sendJson !== "function") throw error("Platform service and response adapter are required.", 503);
  return async (request, response, url) => {
    const pathname = url.pathname;
    const isDownload = pathname.startsWith("/api/support/platforms/downloads/");
    if (pathname !== "/api/support/platforms" && !isDownload && !pathname.startsWith(service.basePath || "/support-dev/")) return false;
    try {
      if (request.method !== "GET" && !(isDownload && request.method === "HEAD")) throw error("Method not allowed.", 405);
      if (isDownload) {
        const id = pathname.slice("/api/support/platforms/downloads/".length);
        const download = await service.openDownload(request, id);
        try {
          response.writeHead(download.status, download.headers);
          if (request.method === "HEAD") response.end();
          else await pipeline(download.handle.createReadStream({ start: 0, autoClose: false, highWaterMark: 64 * 1024 }), response);
        } finally { await download.handle.close(); }
        return true;
      }
      if (pathname === "/api/support/platforms") sendJson(response, 200, await service.getState(request));
      else {
        const asset = service.staticAsset(pathname);
        if (!asset) throw error("Asset not found.", 404);
        response.writeHead(asset.status, asset.headers); response.end(asset.body);
      }
    } catch (failure) {
      if (response.headersSent) { response.destroy(failure); return true; }
      sendJson(response, failure.status || 500, { success: false,
        error: failure.status ? failure.message : "Support platform configuration is unavailable." });
    }
    return true;
  };
}
