import { supportWorkspaceAccess } from "./support-staff-ui.js";

const escape = value => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/'/g, "&#39;").replace(/"/g, "&quot;");
const clone = value => JSON.parse(JSON.stringify(value));
const endpoint = "/api/support/admin/messaging/settings";
const names = ["whatsappEnabled", "emailEnabled", "workerEnabled"];
const blank = () => ({ authorized: false, loading: false, saving: false, settings: null, draft: null,
  readiness: null, error: "", notice: "", needsReload: false });
const denied = message => Object.assign(new Error(message), { status: 403 });
const verify = (value, identity) => {
  if (!supportWorkspaceAccess(value?.identity).isAdmin || value.identity.erpUser !== identity.erpUser ||
      value.identity.erpSite !== identity.erpSite) throw denied("Messaging Admin permissions changed. Refresh your workspace.");
  if (!Number.isSafeInteger(value.revision) || value.revision < 1 ||
      !names.every(name => typeof value.settings?.[name] === "boolean") ||
      !["whatsapp", "email"].every(name => value.channels?.[name] &&
        ["configured", "dispatchApproved", "canEnable", "enabled", "requestedEnabled"]
          .every(key => typeof value.channels[name][key] === "boolean")) ||
      !value.worker || !["configured", "dispatchApproved", "canEnable", "enabled", "requestedEnabled"]
        .every(key => typeof value.worker[key] === "boolean"))
    throw new Error("The messaging settings response could not be verified.");
  const channel = item => ({ configured: item.configured, dispatchApproved: item.dispatchApproved,
    canEnable: item.canEnable, enabled: item.enabled, requestedEnabled: item.requestedEnabled,
    state: typeof item.state === "string" ? item.state : "UNAVAILABLE" });
  return { revision: value.revision, settings: Object.fromEntries(names.map(name => [name, value.settings[name]])),
    channels: { whatsapp: channel(value.channels.whatsapp), email: channel(value.channels.email) },
    worker: channel(value.worker), updatedAt: String(value.updatedAt || ""), updatedBy: String(value.updatedBy || "") };
};

export function createSupportMessagingController({ request, onChange = () => {}, onAccessLost = () => {} } = {}) {
  if (typeof request !== "function") throw new Error("The authenticated Support request adapter is required.");
  let state = blank(), identity = null, session = "", generation = 0;
  const snapshot = () => clone(state);
  const publish = () => onChange(snapshot());
  const current = version => generation === version && state.authorized;
  const revoke = error => { controller.setIdentity(null, ""); onAccessLost(error); };
  const controller = {
    getState: snapshot,
    setIdentity(value, sessionKey) {
      const valid = supportWorkspaceAccess(value).isAdmin && value?.erpUser && value?.erpSite && sessionKey;
      const next = valid ? value.erpSite + "|" + value.erpUser + "|" + sessionKey : "";
      if (next !== session) {
        generation++; session = next;
        identity = valid ? { erpSite: value.erpSite, erpUser: value.erpUser } : null;
        state = { ...blank(), authorized: Boolean(valid) }; publish();
      }
      return state.authorized;
    },
    change(values) {
      if (!state.authorized || state.loading || state.saving || !state.settings || state.needsReload ||
          !names.every(name => typeof values?.[name] === "boolean")) return false;
      state.draft = Object.fromEntries(names.map(name => [name, values[name]])); state.notice = ""; publish();
      return true;
    },
    async load() {
      if (!state.authorized || state.loading || state.saving) return false;
      const version = generation;
      state.loading = true; state.error = ""; state.notice = ""; publish();
      try {
        const [settings, readiness] = await Promise.allSettled([
          request(endpoint, { allowPhpFallback: false }),
          request("/api/support/admin/messaging", { allowPhpFallback: false }),
        ]);
        if (!current(version)) return false;
        if (settings.status !== "fulfilled") throw settings.reason;
        const data = verify(settings.value, identity);
        if (readiness.status === "rejected" && [401, 403].includes(readiness.reason?.status)) throw readiness.reason;
        let status = null;
        if (readiness.status === "fulfilled") {
          const value = readiness.value;
          if (!supportWorkspaceAccess(value).isAdmin || value.erpUser !== identity.erpUser || value.erpSite !== identity.erpSite)
            throw denied("Messaging readiness belongs to another session.");
          status = { whatsappInbound: value.whatsappReady === true, emailInbound: value.emailReady === true,
            whatsappOutbound: value.transport?.whatsappOutboundConfigured === true,
            emailOutbound: value.transport?.emailSendAdapterConfigured === true,
            dispatchApproved: value.dispatchEnabled === true };
        }
        state.settings = data; state.draft = { ...data.settings }; state.readiness = status; state.needsReload = false;
        return true;
      } catch (error) {
        if (!current(version)) return false;
        if ([401, 403].includes(error?.status)) { revoke(error); return false; }
        state.error = error?.message || "Messaging settings could not be loaded.";
        state.needsReload = true; return false;
      } finally { if (current(version)) { state.loading = false; publish(); } }
    },
    async save(values = state.draft) {
      if (!state.authorized || state.loading || state.saving || !state.settings || state.needsReload) return false;
      if (!names.every(name => typeof values?.[name] === "boolean")) return false;
      const version = generation, expectedRevision = state.settings.revision;
      const payload = { expectedRevision, ...Object.fromEntries(names.map(name => [name, values[name]])) };
      state.saving = true; state.error = ""; state.notice = ""; publish();
      try {
        const value = await request(endpoint, { method: "PUT", payload, allowPhpFallback: false });
        if (!current(version)) return false;
        const data = verify(value, identity);
        if (data.revision < expectedRevision || !names.every(name => data.settings[name] === payload[name]))
          throw new Error("Saved messaging settings need a fresh readback.");
        state.settings = data; state.draft = { ...data.settings };
        state.notice = "Messaging settings saved. Saving did not send a message.";
        return true;
      } catch (error) {
        if (!current(version)) return false;
        if ([401, 403].includes(error?.status)) { revoke(error); return false; }
        state.needsReload = true;
        state.error = error?.code === "SUPPORT_MESSAGING_REVISION_CONFLICT"
          ? "Another Admin changed these settings. Refresh and review the latest values before saving."
          : (error?.message || "The save response could not be verified.") + " Refresh before another save.";
        return false;
      } finally { if (current(version)) { state.saving = false; publish(); } }
    },
  };
  return Object.freeze(controller);
}

export function renderSupportMessaging(state) {
  if (!state?.authorized) return "";
  const busy = state.loading || state.saving, data = state.settings, draft = state.draft;
  const disable = value => value ? " disabled" : "";
  const label = value => ({ UNCONFIGURED: "Configuration required", APPROVAL_REQUIRED: "Dispatch approval required",
    PAUSED: "Paused", ENABLED: "Enabled", UNAVAILABLE: "Unavailable", PROCESSING_ALLOWED: "Processing allowed",
    NO_ENABLED_CHANNEL: "No enabled channel" })[value] || "Unavailable";
  const checkbox = (name, title, capability) =>
    '<label><input type="checkbox" name="' + name + '"' + (draft?.[name] ? " checked" : "") +
    disable(busy || state.needsReload || !capability.canEnable && !draft?.[name]) + "> " + title + "</label>" +
    '<p class="support-field-hint">' + escape(label(capability.state)) + "</p>";
  const ready = value => value === true ? "Configured" : "Configuration required";
  return '<div class="support-view-heading"><div><p class="eyebrow">Administration</p><h3>Messaging</h3></div></div>' +
    '<section class="sp-panel"><div class="sp-panel-head"><div><h3>WhatsApp and email</h3>' +
    '<p>Choose which approved channels may send notifications and whether queued work may be processed.</p></div>' +
    '<button type="button" class="sp-plain-btn" data-messaging-refresh' + disable(busy) + ">Refresh</button></div>" +
    (busy ? '<p class="sp-empty" role="status" aria-live="polite">' + (state.saving ? "Saving settings…" : "Loading messaging…") + "</p>" : "") +
    (state.error ? '<div class="support-alert is-error" role="alert">' + escape(state.error) + "</div>" : "") +
    (state.notice ? '<p class="support-alert" role="status" aria-live="polite">' + escape(state.notice) + "</p>" : "") +
    (data ? '<form class="support-ticket-form support-ticket-form--app" data-messaging-settings-form><fieldset' +
      disable(busy || state.needsReload) + '><legend>Delivery controls</legend><div class="support-form-grid">' +
      '<div>' + checkbox("whatsappEnabled", "Enable WhatsApp notifications", data.channels.whatsapp) + "</div>" +
      '<div>' + checkbox("emailEnabled", "Enable email notifications", data.channels.email) + "</div></div>" +
      checkbox("workerEnabled", "Resume queued notification and reply processing", data.worker) +
      '<p class="support-field-hint">Unavailable channels require approved configuration before they can be enabled. ' +
      'Saving updates these controls only; queued processing uses the existing worker.</p>' +
      '<button type="submit" class="btn primary">Save settings</button></fieldset></form>' +
      '<p class="support-field-hint">Revision ' + escape(data.revision) + " · Updated " + escape(data.updatedAt) +
      " · " + escape(data.updatedBy) + "</p>" : "") +
    (state.readiness ? '<div class="sp-scroll"><table class="sp-table"><caption>Connection readiness</caption>' +
      '<thead><tr><th scope="col">Channel</th><th scope="col">Outbound notifications</th><th scope="col">Reply intake</th></tr></thead><tbody>' +
      "<tr><td>WhatsApp</td><td>" + ready(state.readiness.whatsappOutbound) + "</td><td>" +
      ready(state.readiness.whatsappInbound) + "</td></tr><tr><td>Email</td><td>" + ready(state.readiness.emailOutbound) +
      "</td><td>" + ready(state.readiness.emailInbound) + "</td></tr></tbody></table></div>" : "") +
    '<p class="support-field-hint">Installed delivery and reply-assignment acceptance: pending. Configuration readiness does not confirm delivery.</p>' +
    "</section>";
}
