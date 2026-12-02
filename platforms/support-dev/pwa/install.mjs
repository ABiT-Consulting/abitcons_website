import { supportWorkspaceAccess } from "../../../src/support-staff-ui.js";

// Called only by an explicit Staff installation action; never auto-run on Client screens.
export async function installSupportDevPwa({ configuration, identity, userInitiated = false,
  browser = globalThis } = {}) {
  if (userInitiated !== true || configuration?.reviewed !== true || configuration.environment !== "DEV" ||
      configuration.applicationId !== "ai.abit.supportportal.dev" ||
      !supportWorkspaceAccess(identity).isStaff)
    throw new Error("A signed-in Staff installation action is required.");
  const approved = new URL(configuration.origin);
  if (approved.protocol !== "https:" || approved.origin !== browser.location.origin ||
      approved.username || approved.password || approved.search || approved.hash ||
      !["", "/"].includes(approved.pathname) ||
      ["support.abit.ai","abitask.abit.ai","devpulse.abit.ai","erp.abit.ai"].includes(approved.hostname))
    throw new Error("The reviewed Support DEV origin must match this page.");
  const serviceWorker = browser.navigator.serviceWorker;
  if (!serviceWorker || typeof serviceWorker.getRegistration !== "function")
    throw new Error("Installable web apps are unavailable in this browser.");
  const scriptUrl = approved.origin + "/support-dev/sw.js";
  const existing = await serviceWorker.getRegistration("/");
  if (existing && [existing.active, existing.waiting, existing.installing]
    .filter(Boolean).some(worker => worker.scriptURL !== scriptUrl))
    throw new Error("This origin already has another application worker. Preserve it and use the reviewed separate DEV origin.");
  // Hosting must explicitly serve Service-Worker-Allowed: / for this reviewed scope.
  const registration = await serviceWorker.register("/support-dev/sw.js", { scope: "/" });
  return Object.freeze({ registered: true, scope: registration.scope, nativeIos: false });
}
