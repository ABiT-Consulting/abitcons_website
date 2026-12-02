import { supportWorkspaceAccess } from "./support-staff-ui.js";
import { installSupportDevPwa } from "../platforms/support-dev/pwa/install.mjs";

const escapeHtml = value => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const availableState = (identity, state, origin) => {
  if (!supportWorkspaceAccess(identity).isStaff || !supportWorkspaceAccess(state?.identity).isStaff ||
      identity.erpSite !== state.identity.erpSite || identity.erpUser !== state.identity.erpUser ||
      state.available !== true || state.environment !== "DEV" || state.applicationId !== "ai.abit.supportportal.dev" ||
      state.configuration?.reviewed !== true || state.configuration.origin !== origin ||
      state.manifestUrl !== "/support-dev/manifest.webmanifest" || state.serviceWorkerUrl !== "/support-dev/sw.js")
    throw new Error("Support installation is unavailable for this signed-in DEV session.");
  return state.configuration;
};

export function renderSupportPlatformControls({ identity, state } = {}) {
  if (!supportWorkspaceAccess(identity).isStaff) return "";
  const available = state?.available === true && state?.identity?.erpUser === identity.erpUser &&
    state?.identity?.erpSite === identity.erpSite;
  return '<section class="support-platform-install" aria-label="Support app installation">' +
    '<h3>Install Support</h3><p>Open your Support workspace as a web app on this device.</p>' +
    '<button type="button" data-support-platform-action="install-pwa"' + (available ? "" : " disabled") +
    '>Install web app</button><p role="status" data-support-platform-status>' +
    escapeHtml(available ? "Choose Install to continue in this browser." : "Installation is not available for this DEV environment yet.") +
    '</p></section>';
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
      throw new Error("Another application manifest is active. Preserve it and use the reviewed Support DEV page.");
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
    const worker = await installSupportDevPwa({ configuration: currentConfiguration, identity: fresh.identity, browser, userInitiated: true });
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
