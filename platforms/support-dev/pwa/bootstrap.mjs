import profile from "./build-profile.mjs";
// Bundled independently in Azure. Authentication and login remain owned by the existing portal.
export { createSupportPlatformInstallController, renderSupportPlatformControls } from "../../../src/support-platforms-ui.js";
export const supportPackageProfile = profile;
export async function loadSupportPlatformState(authenticatedFetchJson) {
  if (typeof authenticatedFetchJson !== "function") throw new Error("Use the current portal's authenticated request adapter.");
  const state = await authenticatedFetchJson("/api/support/platforms", { method: "GET" });
  if (state?.environment !== profile.environment || state?.applicationId !== profile.applicationId ||
      (profile.origin && state?.configuration?.origin !== profile.origin))
    throw new Error("This PWA package does not match the active Support environment.");
  return state;
}
