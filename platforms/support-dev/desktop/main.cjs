"use strict";
// Adapted from the existing DevPulse shell; package-bound environment and isolated profile.
const { app, BrowserWindow, Tray, Menu, nativeImage, globalShortcut, shell, dialog } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { validatePackagedConfig, navigationDecision, microphoneRequestAllowed, createSupportDownloadHandler } = require("./runtime-policy.cjs");
const { createHash } = require("node:crypto");
const profile = require("./build-profile.cjs");
const metadata = require("./package.json");
const production = profile.environment === "PRODUCTION";
const productName = production ? "ABiT Support Portal" : "ABiT Support Portal DEV";
let config, window, tray, quitting = false, lastUserInput = 0;
app.setName(productName);
app.setPath("userData", path.join(app.getPath("appData"), production ? "ABiT-Support-Portal-" + createHash("sha256").update(String(profile.applicationId)).digest("hex").slice(0, 12) : "ABiT-Support-Portal-DEV"));
if (!app.requestSingleInstanceLock()) app.quit();
else app.on("second-instance", () => { if (window) { window.show(); window.focus(); } });
async function external(url) {
  if (navigationDecision(config, url, true) !== "CONFIRM_EXTERNAL") return;
  const choice = await dialog.showMessageBox(window, { type: "question", buttons: ["Cancel", "Open browser"], defaultId: 0,
    cancelId: 0, title: "Open external site", message: "Open this approved site in your browser?", detail: new URL(url).origin });
  if (choice.response === 1) await shell.openExternal(url);
}
function show() { if (window) { window.show(); window.focus(); } }
function createWindow() {
  window = new BrowserWindow({ width: 980, height: 760, minWidth: 360, minHeight: 480, show: false,
    title: productName, autoHideMenuBar: true, icon: path.join(__dirname, "assets/icon.png"),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      partition: production ? "persist:abit-support-portal-production-" + profile.applicationId : "persist:abit-support-portal-dev", backgroundThrottling: false } });
  const contents = window.webContents, session = contents.session;
  contents.on("before-input-event", (_event, input) => { if (input.type === "keyDown") lastUserInput = Date.now(); });
  contents.on("before-mouse-event", (_event, input) => { if (input.type === "mouseDown") lastUserInput = Date.now(); });
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler(async (_contents, permission, callback, details) => {
    const requestingOrigin = (() => { try { return new URL(details?.requestingUrl || "").origin; } catch { return ""; } })();
    if (permission !== "media" || !microphoneRequestAllowed(config, { requestingOrigin, currentUrl: contents.getURL(),
      mediaTypes: details?.mediaTypes, userInitiated: Date.now() - lastUserInput < 10000 })) { callback(false); return; }
    const result = await dialog.showMessageBox(window, { type: "question", buttons: ["Cancel", "Allow microphone"],
      defaultId: 0, cancelId: 0, title: "Support voice input", message: "Allow microphone access for your voice input?" });
    callback(result.response === 1 && navigationDecision(config, contents.getURL()) === "IN_APP");
  });
  contents.on("will-navigate", (event, url) => {
    if (navigationDecision(config, url) !== "IN_APP") { event.preventDefault(); }
  });
  contents.on("will-redirect", (event, url) => {
    if (navigationDecision(config, url) !== "IN_APP") event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    const decision = navigationDecision(config, url, Date.now() - lastUserInput < 10000);
    if (decision === "IN_APP") contents.loadURL(url).catch(() => {});
    else if (decision === "CONFIRM_EXTERNAL") void external(url);
    return { action: "deny" };
  });
  session.on("will-download", createSupportDownloadHandler({ config, webContents: contents,
    onInterrupted: () => {
      if (quitting || !window || window.isDestroyed()) return;
      void dialog.showMessageBox(window, { type: "error", title: "Support download",
        message: "The file could not be saved. Choose Download again to retry." }).catch(() => {});
    },
  }));
  window.on("close", event => { if (!quitting) { event.preventDefault(); window.hide(); } });
  window.once("ready-to-show", show);
  window.loadURL(config.startUrl).catch(() => {
    void dialog.showMessageBox(window, { type: "error", message: "The configured Support service is unavailable." });
  });
  const icon = nativeImage.createFromPath(path.join(__dirname, "assets/icon.png"));
  tray = new Tray(icon.resize({ width: 20, height: 20 }));
  tray.setToolTip(productName);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Support", click: show },
    { label: "Compact view", click: () => { window.setSize(465, 600); show(); } },
    { label: "Full view", click: () => { window.setSize(1100, 800); show(); } },
    { label: "Reload", click: () => contents.reload() },
    { type: "separator" }, { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on("click", () => { window.isVisible() ? window.hide() : show(); });
  globalShortcut.register("CommandOrControl+Shift+S", () => { window.isVisible() ? window.hide() : show(); });
}
app.whenReady().then(() => {
  try {
    const bytes = fs.readFileSync(path.join(__dirname, "configuration.json"));
    if (bytes.length > 32768 || metadata.supportPackageIdentity?.schemaVersion !== 1 ||
        metadata.supportPackageIdentity?.applicationId !== profile.applicationId ||
        metadata.supportPackageIdentity?.environment !== profile.environment ||
        createHash("sha256").update(bytes).digest("hex") !== profile.configurationSha256)
      throw new Error("Configuration differs from this package.");
    config = validatePackagedConfig(JSON.parse(bytes.toString("utf8")), profile);
  } catch { dialog.showErrorBox("Support configuration", "Install a package configured for its reviewed Support environment."); app.quit(); return; }
  createWindow();
});
app.on("before-quit", () => { quitting = true; });
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("activate", show);
