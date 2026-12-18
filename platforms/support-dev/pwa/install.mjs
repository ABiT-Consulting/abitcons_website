import { supportWorkspaceAccess } from "../../../src/support-staff-ui.js";

// The authenticated server state selects an explicit profile; Client screens never call this entry.
export async function installSupportPwa({ configuration, identity, userInitiated = false,
  browser = globalThis, expectedEnvironment = "DEV", expectedOrigin = null, applicationId = null } = {}) {
  const production = expectedEnvironment === "PRODUCTION";
  const packageId = applicationId || (production ? null : "ai.abit.supportportal.dev");
  if (!["DEV", "PRODUCTION"].includes(expectedEnvironment) || userInitiated !== true ||
      configuration?.reviewed !== true || configuration.environment !== expectedEnvironment ||
      configuration.applicationId !== packageId || !supportWorkspaceAccess(identity).isStaff ||
      (!production && packageId !== "ai.abit.supportportal.dev") ||
      (production && (typeof packageId !== "string" || !/^[a-z][a-z0-9]*(?:[.][a-z][a-z0-9]*)+$/.test(packageId) ||
        packageId === "ai.abit.supportportal.dev" || expectedOrigin !== browser.location.origin ||
        !configuration.reviewId || !configuration.reviewedBy ||
        !Number.isFinite(Date.parse(configuration.expiresAt)) || Date.parse(configuration.expiresAt) <= Date.now())))
    throw new Error("A signed-in Staff installation action and matching reviewed package profile are required.");
  const approved = new URL(configuration.origin);
  if (approved.protocol !== "https:" || approved.origin !== browser.location.origin ||
      (expectedOrigin != null && approved.origin !== expectedOrigin) ||
      approved.username || approved.password || approved.search || approved.hash ||
      !["", "/"].includes(approved.pathname) ||
      (!production && ["support.abit.ai","abitask.abit.ai","devpulse.abit.ai","erp.abit.ai"].includes(approved.hostname)))
    throw new Error("The reviewed Support origin must match this page.");
  const serviceWorker = browser.navigator.serviceWorker;
  if (!serviceWorker || typeof serviceWorker.getRegistration !== "function")
    throw new Error("Installable web apps are unavailable in this browser.");
  const basePath = production ? "/support-app/" : "/support-dev/";
  const scriptUrl = approved.origin + basePath + "sw.js";
  const existing = await serviceWorker.getRegistration("/");
  if (existing && [existing.active, existing.waiting, existing.installing]
    .filter(Boolean).some(worker => worker.scriptURL !== scriptUrl))
    throw new Error("This origin already has another application worker. Preserve it and use the reviewed Support origin.");
  // Hosting must explicitly serve Service-Worker-Allowed: / for this reviewed scope.
  const registration = await serviceWorker.register(basePath + "sw.js", { scope: "/" });
  return Object.freeze({ registered: true, scope: registration.scope, nativeIos: false });
}

/** Compatibility entry is permanently DEV-only even if callers supply production options. */
export async function installSupportDevPwa(options = {}) {
  return installSupportPwa({ ...options, expectedEnvironment: "DEV", applicationId: "ai.abit.supportportal.dev" });
}
