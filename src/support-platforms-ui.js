import { supportWorkspaceAccess, supportExternalTimeUrl, renderSupportStaffPage, renderSupportStaffUnavailable } from "./support-staff-ui.js";
import { installSupportPwa } from "../platforms/support-dev/pwa/install.mjs";

const escapeHtml = value => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const availableState = (identity, state, origin) => {
  const production = state?.environment === "PRODUCTION";
  const basePath = production ? "/support-app/" : "/support-dev/";
  const packageValid = production ? typeof state?.applicationId === "string" &&
    /^[a-z][a-z0-9]*(?:[.][a-z][a-z0-9]*)+$/.test(state.applicationId) && state.applicationId !== "ai.abit.supportportal.dev" :
    state?.environment === "DEV" && state?.applicationId === "ai.abit.supportportal.dev";
  if (!supportWorkspaceAccess(identity).isStaff || !supportWorkspaceAccess(state?.identity).isStaff ||
      identity.erpSite !== state.identity.erpSite || identity.erpUser !== state.identity.erpUser ||
      state.available !== true || !packageValid || state.configuration?.environment !== state.environment ||
      state.configuration?.applicationId !== state.applicationId || state.configuration?.reviewed !== true ||
      state.configuration.origin !== origin || state.manifestUrl !== basePath + "manifest.webmanifest" ||
      state.serviceWorkerUrl !== basePath + "sw.js" ||
      (production && (!state.configuration.reviewId || !state.configuration.reviewedBy ||
        !Number.isFinite(Date.parse(state.configuration.expiresAt)) || Date.parse(state.configuration.expiresAt) <= Date.now())))
    throw new Error("Support installation is unavailable for this signed-in session.");
  return state.configuration;
};

export function renderSupportPlatformControls({ identity, state } = {}) {
  if (!supportWorkspaceAccess(identity).isStaff) return "";
  const available = state?.available === true && state?.identity?.erpUser === identity.erpUser &&
    state?.identity?.erpSite === identity.erpSite;
  const body = available ? '<section class="sp-panel support-platform-install" aria-label="Support app installation">' +
    '<div><h2>Keep Support a click away</h2><p>Install this web workspace on a supported browser. Your existing account and permissions stay the same.</p></div>' +
    '<div class="support-staff-actions"><button class="sp-plain-btn support-staff-primary" type="button" data-support-platform-action="install-pwa">Install web app</button></div>' +
    '<p role="status" data-support-platform-status>Choose Install to continue in this browser.</p></section>'
    : renderSupportStaffUnavailable({ title: "Continue using Support in your browser",
      description: supportExternalTimeUrl(identity.externalTimeTracking)
        ? "New Support app installers are not available for this release. Your existing DevPulse apps remain available for time tracking."
        : "Support app installation is not available in this environment yet. Continue using your tasks, time tracking and reports in this browser.",
      externalTimeTracking: identity.externalTimeTracking, actionLabel: "Open DevPulse",
      notes: ["Use this website for your assigned tasks and internal work.", supportExternalTimeUrl(identity.externalTimeTracking) ? "Existing desktop and mobile DevPulse apps remain unchanged." : "Your Support account and permissions stay the same across supported devices.", "New Support downloads will appear here when they are ready."] }) +
      '<p class="support-staff-details" role="status" data-support-platform-status>Installation is not available for this environment yet.</p>';
  return renderSupportStaffPage({ id: "install", title: "Install App", eyebrow: "Your workspace", iconName: "folder",
    description: "Use Support on the devices you work with.", body });
}

/**
 * Root owns the existing authenticated fetch and current identity.
 * Construct only after a successful current GET /api/support/platforms.
 * prepare() adds the manifest for Staff only; it does not register a worker.
 * install() is called by the existing click handler for install-pwa; refreshState performs a fresh authenticated GET.
 */
export function createSupportPlatformInstallController({ identity, state, browser = globalThis,
  document: page = browser.document, refreshState } = {}) {
  const configuration = availableState(identity, state, browser.location?.origin);
  let deferredPrompt = null, manifestLink = null, disposed = false, installed = false;
  const onInstalled = () => { if (!disposed) installed = true; };
  const onPrompt = event => {
    if (disposed) return;
    event.preventDefault(); deferredPrompt = event;
  };
  function prepare() {
    if (disposed) throw new Error("Support installation controller was closed.");
    availableState(identity, state, browser.location.origin);
    const existing = page?.querySelector?.('link[rel="manifest"]');
    const target = new URL(state.manifestUrl, browser.location.origin).href;
    if (existing && existing.href !== target)
      throw new Error("Another application manifest is active. Preserve it and use the reviewed Support page.");
    if (!existing) {
      if (!page?.createElement || !page.head?.appendChild) throw new Error("Support installation is unavailable.");
      manifestLink = page.createElement("link"); manifestLink.rel = "manifest"; manifestLink.href = target;
      page.head.appendChild(manifestLink);
    }
    browser.addEventListener?.("beforeinstallprompt", onPrompt);
    browser.addEventListener?.("appinstalled", onInstalled);
    return { prepared: true, workerRegistered: false };
  }
  async function install({ userInitiated = false } = {}) {
    if (disposed || userInitiated !== true) throw new Error("Choose Install to continue.");
    if (typeof refreshState !== "function") throw new Error("Current Staff verification is required before installation.");
    const fresh = await refreshState();
    if (disposed) throw new Error("Support installation controller was closed.");
    const currentConfiguration = availableState(identity, fresh, browser.location.origin);
    if (fresh.environment !== state.environment || fresh.applicationId !== state.applicationId ||
        currentConfiguration.origin !== configuration.origin)
      throw new Error("The application profile changed. Refresh Support before installation.");
    const worker = await installSupportPwa({ configuration: currentConfiguration, identity: fresh.identity, browser,
      userInitiated: true, expectedEnvironment: fresh.environment, expectedOrigin: browser.location.origin,
      applicationId: fresh.applicationId });
    if (disposed) throw new Error("Support installation controller was closed.");
    if (!deferredPrompt) return { ...worker, installed: false, state: "BROWSER_INSTALL_ACTION_REQUIRED",
      message: "Use this browser's Install app or Add to Home Screen action when it is available." };
    const prompt = deferredPrompt; deferredPrompt = null;
    await prompt.prompt();
    if (disposed) throw new Error("Support installation controller was closed.");
    const choice = await prompt.userChoice;
    if (disposed) throw new Error("Support installation controller was closed.");
    return { ...worker, installed, promptAccepted: choice?.outcome === "accepted",
      state: choice?.outcome === "accepted" ? "INSTALL_PROMPT_ACCEPTED" : "INSTALL_PROMPT_DISMISSED" };
  }
  function dispose() {
    disposed = true; deferredPrompt = null;
    browser.removeEventListener?.("beforeinstallprompt", onPrompt);
    browser.removeEventListener?.("appinstalled", onInstalled);
    manifestLink?.remove?.(); manifestLink = null;
  }
  return Object.freeze({ prepare, install, dispose, status: () => Object.freeze({ installed, installedWorkflowVerified: false }) });
}
