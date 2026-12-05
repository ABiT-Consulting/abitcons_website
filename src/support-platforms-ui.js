import { supportWorkspaceAccess, renderSupportStaffPage } from "./support-staff-ui.js";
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
const packageTypes = Object.freeze({
  "windows-x64": { title: "Windows", detail: "64-bit desktop app", suffix: ".exe", label: "Download Windows app",
    type: "application/vnd.microsoft.portable-executable" },
  android: { title: "Android", detail: "Android 8 or later", suffix: ".apk", label: "Download Android APK",
    type: "application/vnd.android.package-archive" },
  "mac-arm64": { title: "Mac · Apple silicon", detail: "M-series Mac", suffix: ".zip", label: "Download for Apple silicon", type: "application/zip" },
  "mac-x64": { title: "Mac · Intel", detail: "Intel-based Mac", suffix: ".zip", label: "Download for Intel Mac", type: "application/zip" },
});
const sameStaff = (identity, state) => supportWorkspaceAccess(identity).isStaff &&
  supportWorkspaceAccess(state?.identity).isStaff && identity.erpSite === state.identity.erpSite &&
  identity.erpUser === state.identity.erpUser;
const verifiedDownload = (identity, state, id) => {
  if (!sameStaff(identity, state) || state?.environment !== "PRODUCTION" ||
      state.applicationId !== "ai.abit.supportportal" || state.downloads?.origin !== "https://support.abit.ai" ||
      state.downloads?.applicationId !== state.applicationId || !Array.isArray(state.downloads.entries))
    throw new Error("App downloads are unavailable for this signed-in session.");
  const entries = state.downloads.entries.filter(entry => entry?.id === id), entry = entries[0],
    type = Object.hasOwn(packageTypes, id) ? packageTypes[id] : null;
  if (!type || entries.length !== 1 || entry.available !== true || entry.packageKind !== "release" ||
      entry.url !== "/api/support/platforms/downloads/" + id ||
      typeof entry.fileName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,160}$/.test(entry.fileName) ||
      !entry.fileName.endsWith(type.suffix) || /(?:^|[-_.])(dev|debug|simulator)(?:[-_.]|$)/i.test(entry.fileName) ||
      !Number.isSafeInteger(entry.bytes) || entry.bytes < 4 || entry.bytes > 512 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(entry.sha256 || "") || !["signed", "unsigned-internal"].includes(entry.signing) ||
      id === "android" && entry.signing !== "signed" ||
      entry.signing === "signed" && !/^[a-f0-9]{64}$/.test(entry.signerSha256 || ""))
    throw new Error("This app package is not ready for download.");
  return entry;
};
const humanBytes = bytes => bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + " KB" : (bytes / (1024 * 1024)).toFixed(1) + " MB";
const downloadCard = (identity, state, id) => {
  const type = packageTypes[id];
  let entry = null;
  try { entry = verifiedDownload(identity, state, id); } catch { /* No link to an unverified package. */ }
  const label = entry ? (entry.signing === "signed" ? (id === "android" ? "Signed APK" : "Signed package") : "No verified publisher · Internal distribution") : "Package not published";
  const metadata = entry ? '<p class="support-platform-meta">Version ' + escapeHtml(entry.version) + " · " + humanBytes(entry.bytes) + '</p>' +
    '<p class="support-platform-meta">' + label + (id.startsWith("mac-") ? (entry.notarized ? " · Notarized" : " · Not notarized") : "") + '</p>' : "";
  const button = entry ? '<button type="button" class="sp-plain-btn support-staff-primary" data-platform-download="' + id + '">' + type.label + '</button>' :
    '<p class="support-platform-meta">Use the web app below while this installer is prepared.</p>';
  const details = entry ? '<details class="support-staff-details"><summary>Package details</summary><p>' + escapeHtml(entry.fileName) +
    '</p><p class="support-platform-checksum">SHA-256: <code>' + entry.sha256 + '</code></p></details>' : "";
  return '<article class="sp-panel support-platform-card"><h2>' + type.title + '</h2><p>' + type.detail + '</p>' +
    metadata + '<div class="support-staff-actions">' + button + '</div>' + details + '</article>';
};

export function renderSupportPlatformControls({ identity, state } = {}) {
  if (!supportWorkspaceAccess(identity).isStaff) return "";
  let available = false;
  try { availableState(identity, state, state?.configuration?.origin); available = true; } catch { /* Current profile is required. */ }
  const cards = '<div class="support-platform-grid">' + Object.keys(packageTypes).map(id => downloadCard(identity, state, id)).join("") +
    '<article class="sp-panel support-platform-card"><h2>iPhone &amp; iPad</h2><p>Install Support from Safari.</p>' +
    '<ol class="support-platform-steps"><li>Open this Support Portal in Safari and sign in.</li><li>Tap Share, then Add to Home Screen.</li><li>Choose Add to keep Support beside your apps.</li></ol>' +
    '<p class="support-platform-meta">Web app installation. A native iOS IPA is not published here.</p></article></div>';
  const pwa = '<section class="sp-panel support-platform-install" aria-label="Support web app installation">' +
    '<div><h2>Install the web app</h2><p>Use the same Support account, assigned tasks, timers and reports on your devices.</p></div>' +
    (available ? '<div class="support-staff-actions"><button class="sp-plain-btn support-staff-primary" type="button" data-support-platform-action="install-pwa">Install web app</button></div>' +
      '<p class="support-platform-meta">If the browser has no install prompt, use its Install app or Add to Home Screen menu.</p>' :
      '<p class="support-platform-meta">Continue using Support in your browser. Browser installation becomes available when this release is configured for it.</p>') +
    '<p role="status" aria-live="polite" data-support-platform-status>' + (state ? "Choose an available app for your device." : "Loading available apps…") + '</p></section>';
  return renderSupportStaffPage({ id: "install", title: "App Downloads", eyebrow: "DevPulse", iconName: "folder",
    description: "Install your Support workspace on desktop, mobile or tablet.", body: cards + pwa });
}

const nativeDownloadSessions = new WeakSet();
const nativeDownloadProtocol = 1;
const nativeDownloadChunkBytes = 48 * 1024;

function supportDownloadRequestId(browser) {
  if (typeof browser.crypto?.randomUUID === "function") return browser.crypto.randomUUID();
  if (typeof browser.crypto?.getRandomValues !== "function") throw new Error("Secure file saving is unavailable.");
  const bytes = browser.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(value => value.toString(16).padStart(2,"0")).join("");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

/** Native messages carry verified bytes only; no URL, token or filesystem path crosses this boundary. */
async function saveSupportNativeDownload({ content, mimeType, fileName, sha256, signal }, browser, bridge) {
  if (!bridge || typeof bridge.postMessage !== "function" ||
      typeof bridge.addEventListener !== "function" || typeof bridge.removeEventListener !== "function")
    throw new Error("Update Android System WebView to save Support files.");
  if (nativeDownloadSessions.has(bridge)) throw new Error("Finish the current save dialog before another download.");
  const id = supportDownloadRequestId(browser);
  nativeDownloadSessions.add(bridge);
  let waiting = null, completed = false, listening = false;
  const abortError = () => new DOMException("Download cancelled.", "AbortError");
  const settle = (error, value) => {
    if (!waiting) return;
    const pending = waiting; waiting = null; browser.clearTimeout(pending.timer);
    if (error) pending.reject(error); else pending.resolve(value);
  };
  const receive = event => {
    if (typeof event?.data !== "string" || event.data.length > 2048) return;
    let value; try { value = JSON.parse(event.data); } catch { return; }
    if (value?.id !== id) return;
    if (value.version !== nativeDownloadProtocol || typeof value.type !== "string") {
      settle(new Error("The native save response could not be verified.")); return;
    }
    if (value.type === "error") {
      settle(new Error(typeof value.message === "string" && value.message.length <= 240
        ? value.message : "The file could not be saved.")); return;
    }
    if (!waiting) return;
    if (value.type === "canceled" || waiting.type === value.type) settle(null,value);
    else settle(new Error("The native save sequence could not be verified."));
  };
  const abort = () => settle(abortError());
  const exchange = (message, type, timeoutMs = 30_000) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    if (waiting) { reject(new Error("A native save response is already pending.")); return; }
    waiting = { type, resolve, reject, timer: browser.setTimeout(() =>
      settle(new Error("The save request did not finish. Choose Download again.")),timeoutMs) };
    try { bridge.postMessage(JSON.stringify({ version:nativeDownloadProtocol,id,...message })); }
    catch { settle(new Error("The native save connection is unavailable.")); }
  });
  const cancelled = () => Object.freeze({ state:"canceled",saved:false,fileName,bytes:0 });
  try {
    bridge.addEventListener("message",receive); listening=true;
    signal?.addEventListener("abort",abort,{once:true});
    const ready = await exchange({ type:"begin",fileName,mimeType,totalBytes:content.byteLength,sha256 },"ready",180_000);
    if (ready.type === "canceled") { completed=true; return cancelled(); }
    if (ready.maxChunkBytes !== nativeDownloadChunkBytes) throw new Error("The native save size limit could not be verified.");
    let sequence = 0;
    for (let offset = 0; offset < content.byteLength; offset += nativeDownloadChunkBytes) {
      if (signal?.aborted) throw abortError();
      const part = content.subarray(offset,Math.min(offset+nativeDownloadChunkBytes,content.byteLength));
      let binary=""; for (const byte of part) binary += String.fromCharCode(byte);
      const encoded = browser.btoa(binary);
      const ack = await exchange({ type:"chunk",sequence,base64:encoded },"ack");
      if (ack.type === "canceled") { completed=true; return cancelled(); }
      if (ack.sequence !== sequence) throw new Error("The native save acknowledgement could not be verified.");
      sequence++;
    }
    const saved = await exchange({ type:"finish",sequence },"saved");
    if (signal?.aborted) throw abortError();
    if (saved.type === "canceled") { completed=true; return cancelled(); }
    if (saved.fileName !== fileName || saved.bytes !== content.byteLength || saved.sha256 !== sha256)
      throw new Error("The saved file receipt did not match the download.");
    completed=true;
    return Object.freeze({ state:"saved",saved:true,fileName,bytes:content.byteLength,sha256 });
  } finally {
    if (!completed) {
      try { bridge.postMessage(JSON.stringify({ version:nativeDownloadProtocol,id,type:"cancel" })); } catch { }
    }
    try {
      signal?.removeEventListener("abort",abort);
      if (listening) bridge.removeEventListener("message",receive);
    } finally {
      if (waiting) { browser.clearTimeout(waiting.timer); waiting=null; }
      nativeDownloadSessions.delete(bridge);
    }
  }
}


/** Native completion is verified; ordinary browser/Desktop saving remains a request. */
export async function saveSupportDownload({ bytes, mimeType, fileName, sha256, signal } = {}, browser = globalThis) {
  const cancelled = () => { if (signal?.aborted) throw new DOMException("Download cancelled.", "AbortError"); };
  cancelled();
  const content = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : ArrayBuffer.isView(bytes)
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
  if (!content || content.byteLength > 512 * 1024 * 1024 || typeof fileName !== "string" || !fileName.trim() ||
      typeof mimeType !== "string" || mimeType.length > 180 || /[\r\n\u0000-\u001f]/.test(mimeType) ||
      !/^[a-z0-9.+_-]+\/[a-z0-9.+_-]+(?:;|$)/i.test(mimeType))
    throw new Error("The download content or filename could not be verified.");
  let safeName = [...fileName.replace(/[\\/<>:"|?*\u0000-\u001f\u007f]/g, "_").trim()]
    .map(character => { const cp=character.codePointAt(0); return cp>=0xd800&&cp<=0xdfff ? "_" : character; })
    .slice(0,180).join("").replace(/[. ]+$/g,"");
  if (!safeName || /^[. ]+$/.test(safeName)) throw new Error("The download filename is invalid.");
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i.test(safeName)) safeName=["_",...safeName].slice(0,180).join("").replace(/[. ]+$/g,"");
  const native = /\bABiTSupportAndroid\/1(?:\s|$)/.test(String(browser.navigator?.userAgent || ""));
  const bridge = native ? browser.abitSupportDownloads : null;
  if (native && (!bridge || typeof bridge.postMessage !== "function" ||
      typeof bridge.addEventListener !== "function" || typeof bridge.removeEventListener !== "function"))
    throw new Error("Update Android System WebView to save Support files.");
  let verifiedSha256=sha256;
  if (sha256 !== undefined || native) {
    if ((sha256 !== undefined && !/^[a-f0-9]{64}$/.test(sha256)) || !browser.crypto?.subtle?.digest)
      throw new Error("The download checksum could not be verified.");
    const actual = [...new Uint8Array(await browser.crypto.subtle.digest("SHA-256", content))]
      .map(value => value.toString(16).padStart(2, "0")).join("");
    if (sha256 !== undefined && actual !== sha256) throw new Error("The download checksum did not match.");
    verifiedSha256=actual;
  }
  cancelled();
  if (native) return saveSupportNativeDownload({ content, mimeType:mimeType.split(";")[0].toLowerCase(),
    fileName:safeName, sha256:verifiedSha256, signal },browser,bridge);
  const page = browser.document, urls = browser.URL;
  if (!page?.createElement || !page.body?.append || !urls?.createObjectURL || !urls?.revokeObjectURL)
    throw new Error("Saving files is not available in this browser.");
  const blob = new (browser.Blob || Blob)([content], { type: mimeType });
  const url = urls.createObjectURL(blob), anchor = page.createElement("a");
  let timer;
  const cleanup = () => { urls.revokeObjectURL(url); signal?.removeEventListener("abort", cleanup); if (timer) browser.clearTimeout?.(timer); };
  anchor.href = url; anchor.download = safeName; anchor.hidden = true;
  try { cancelled(); page.body.append(anchor); anchor.click(); }
  catch (error) { cleanup(); throw error; }
  finally { anchor.remove(); }
  if (signal?.aborted) { cleanup(); cancelled(); }
  signal?.addEventListener("abort", cleanup, { once: true });
  timer = browser.setTimeout(cleanup, 60_000);
  return Object.freeze({ state: "requested", saved: false, fileName: safeName, bytes: content.byteLength });
}

/** The parent supplies the existing authenticated fetch. Tokens never enter a URL or this module. */
export async function downloadSupportPlatformPackage({ identity, state, id, fetchPackage, onDownload,
  crypto = globalThis.crypto } = {}) {
  const entry = verifiedDownload(identity, state, id), type = packageTypes[id];
  if (typeof fetchPackage !== "function" || typeof onDownload !== "function" || !crypto?.subtle?.digest)
    throw new Error("Authenticated app downloading is unavailable in this browser.");
  const response = await fetchPackage(entry.url);
  if (!response?.ok) {
    const value = await response?.json?.().catch(() => ({}));
    throw Object.assign(new Error(value?.error || "The app package could not be downloaded."), { status: response?.status });
  }
  if (response.redirected || response.headers.get("content-type")?.split(";")[0].trim() !== type.type ||
      response.headers.get("content-length") !== String(entry.bytes) ||
      response.headers.get("etag") !== '"sha256-' + entry.sha256 + '"' ||
      response.headers.get("content-disposition") !== 'attachment; filename="' + entry.fileName + '"')
    throw new Error("The downloaded app headers do not match the selected release.");
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== entry.bytes) throw new Error("The app download was incomplete. Try again.");
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map(value => value.toString(16).padStart(2, "0")).join("");
  if (hash !== entry.sha256) throw new Error("The app download checksum did not match. Try again.");
  const save = await onDownload(new Blob([bytes], { type: type.type }), entry.fileName, entry.sha256);
  return Object.freeze({ downloaded: save?.state !== "canceled", saveState: save?.state || "requested", id, fileName: entry.fileName, bytes: entry.bytes, sha256: entry.sha256,
    installedWorkflowVerified: false });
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
