import { supportWorkspaceAccess, renderSupportStaffPage, renderSupportStaffError } from "./support-staff-ui.js";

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
  const label = value => ({ UNCONFIGURED: "Not connected", APPROVAL_REQUIRED: "Awaiting activation",
    PAUSED: "Paused", ENABLED: "Enabled", UNAVAILABLE: "Unavailable", PROCESSING_ALLOWED: "Ready",
    NO_ENABLED_CHANNEL: "No active channel" })[value] || "Unavailable";
  const refresh = '<button type="button" class="sp-plain-btn" data-messaging-refresh' + disable(busy) + '>Refresh status</button>';
  const error = renderSupportStaffError(state.error, "Messaging status couldn't be refreshed.");
  const canChange = data && (data.channels.whatsapp.canEnable || data.channels.email.canEnable ||
    data.worker.canEnable || names.some(name => data.settings[name]));
  const channelCard = (name, title, description) => {
    const capability = data.channels[name], key = name + "Enabled";
    return '<section class="support-staff-channel"><div class="support-staff-channel__heading"><strong>' +
      title + '</strong><span class="support-staff-badge">' + escape(label(capability.state)) + '</span></div><p>' +
      description + '</p>' + (canChange ? '<label><input type="checkbox" name="' + key + '"' +
        (draft?.[key] ? ' checked' : '') + disable(busy || state.needsReload || !capability.canEnable && !draft?.[key]) +
        '> Enable ' + title + ' notifications</label>' : '<p>Setup is required before this channel can send Support notifications.</p>') + '</section>';
  };
  let body = error + (state.notice ? '<div class="support-staff-notice" role="status">' + escape(state.notice) + '</div>' : '');
  if (data) {
    const channels = '<div class="support-staff-channels">' +
      channelCard("whatsapp", "WhatsApp", "Notify your team about new tickets and assignments.") +
      channelCard("email", "Email", "Send ticket updates and support threaded replies.") + '</div>';
    body += '<section class="sp-panel"><div class="sp-panel-head"><div><h2>Notification channels</h2>' +
      '<p>Review which channels are connected before changing delivery settings.</p></div></div>' +
      (canChange ? '<form class="support-ticket-form support-ticket-form--app" data-messaging-settings-form><fieldset' +
        disable(busy || state.needsReload) + '><legend>Delivery controls</legend>' + channels +
        '<label><input type="checkbox" name="workerEnabled"' + (draft?.workerEnabled ? ' checked' : '') +
        disable(busy || state.needsReload || !data.worker.canEnable && !draft?.workerEnabled) +
        '> Process queued notifications and replies</label><p class="support-field-hint">' +
        escape(label(data.worker.state)) + '. Saving changes these settings only; it does not send a message.</p>' +
        '<div class="support-staff-actions"><button type="submit" class="sp-plain-btn support-staff-primary">Save settings</button></div></fieldset></form>'
        : channels + '<div class="support-staff-notice" role="status"><strong>Support messaging is not active in this release</strong>' +
          '<p>Open Tasks to review tickets and use Assign or Reassign on an eligible task row. Existing ERP notification behavior is unchanged.</p>' +
          '<div class="support-staff-actions"><button type="button" class="sp-plain-btn" data-staff-go="tasks">View tasks</button></div></div>') +
      '<details class="support-staff-details"><summary>Settings details</summary><p>Revision ' + escape(data.revision) +
      ' · Updated ' + escape(data.updatedAt) + ' · ' + escape(data.updatedBy) + '</p>' +
      (state.readiness ? '<p>WhatsApp replies: ' + (state.readiness.whatsappInbound ? 'Connected' : 'Not connected') +
        ' · Email replies: ' + (state.readiness.emailInbound ? 'Connected' : 'Not connected') + '</p>' : '<p>Reply connection status has not been verified.</p>') +
      '<p>Delivery and reply-assignment acceptance remain pending until separately verified.</p></details></section>';
  } else {
    body += '<section class="sp-panel"><p class="sp-empty" role="status" aria-live="polite">' +
      (busy ? 'Loading messaging status…' : 'Refresh status to check the channels available in this workspace.') + '</p></section>';
  }
  return renderSupportStaffPage({ id: "messaging", title: "Messaging", eyebrow: "Administration", iconName: "bell",
    description: "Manage WhatsApp and email updates for your support team.", actions: refresh, body });
}
