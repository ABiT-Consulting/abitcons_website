// Bundled independently in Azure. The existing portal owns authentication and its login screens.
export { createSupportPlatformInstallController, renderSupportPlatformControls } from "../../../src/support-platforms-ui.js";
export async function loadSupportPlatformState(authenticatedFetchJson) {
  if (typeof authenticatedFetchJson !== "function") throw new Error("Use the current portal's authenticated request adapter.");
  return authenticatedFetchJson("/api/support/platforms", { method: "GET" });
}
