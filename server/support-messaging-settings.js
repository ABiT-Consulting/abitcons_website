import { normalizeErpSite } from "./support-work-items.js";
import { requireCapability } from "./support-identity.js";

const fail = (message, status = 422, code = "SUPPORT_MESSAGING_SETTINGS_INVALID") =>
  Object.assign(new Error(message), { status, code });
const validId = value => typeof value === "string" && value === value.trim() && value.length > 0 &&
  value.length <= 180 && !/[\u0000-\u001f\u007f]/.test(value);
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every(key => keys.includes(key));
const frozen = value => {
  if (value && typeof value === "object") { Object.values(value).forEach(frozen); Object.freeze(value); }
  return value;
};

/**
 * These switches only narrow reviewed external permissions. The trusted
 * capabilities reader must validate its current external configuration/approval.
 * No transport, address, credential, secret reference or sender is accepted here.
 */
export function createSupportMessagingSettings({ db, erpSite: configuredSite, authorizeAdmin,
  capabilities = null, clock = Date.now } = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (!db || typeof db.prepare !== "function" || typeof authorizeAdmin !== "function" ||
      typeof clock !== "function" || capabilities !== null &&
      (typeof capabilities !== "object" && typeof capabilities !== "function"))
    throw fail("Current Admin authorization and the existing Support settings store are required.", 503);
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw fail("Settings clock is unavailable.", 503);
    return value;
  };
  db.exec([
    "CREATE TABLE IF NOT EXISTS support_messaging_settings(",
    "erp_site TEXT PRIMARY KEY,revision INTEGER NOT NULL CHECK(revision>=1),",
    "whatsapp_enabled INTEGER NOT NULL CHECK(whatsapp_enabled IN(0,1)),",
    "email_enabled INTEGER NOT NULL CHECK(email_enabled IN(0,1)),",
    "worker_enabled INTEGER NOT NULL CHECK(worker_enabled IN(0,1)),",
    "updated_ms INTEGER NOT NULL,updated_by TEXT NOT NULL);",
    "CREATE TABLE IF NOT EXISTS support_messaging_settings_audit(",
    "erp_site TEXT NOT NULL,revision INTEGER NOT NULL,actor TEXT NOT NULL,changed_ms INTEGER NOT NULL,",
    "before_json TEXT NOT NULL,after_json TEXT NOT NULL,PRIMARY KEY(erp_site,revision));",
  ].join(""));
  db.prepare("INSERT OR IGNORE INTO support_messaging_settings " +
    "(erp_site,revision,whatsapp_enabled,email_enabled,worker_enabled,updated_ms,updated_by) VALUES(?,1,0,0,0,?,?)")
    .run(erpSite, now(), "SYSTEM_DEFAULTS");

  const read = () => {
    const row = db.prepare("SELECT * FROM support_messaging_settings WHERE erp_site=?").get(erpSite);
    if (!row || !Number.isSafeInteger(row.revision)) throw fail("Messaging settings are unavailable.", 503);
    return row;
  };
  const controls = row => ({ whatsappEnabled: row.whatsapp_enabled === 1,
    emailEnabled: row.email_enabled === 1, workerEnabled: row.worker_enabled === 1 });
  const approved = () => {
    let supplied;
    try { supplied = typeof capabilities === "function" ? capabilities() : capabilities; } catch { supplied = null; }
    // Async or malformed capability snapshots never authorize synchronous dispatch.
    if (!supplied || typeof supplied !== "object" || typeof supplied.then === "function") supplied = {};
    const result = {};
    for (const name of ["whatsapp", "email", "worker"]) {
      const configured = supplied[name]?.configured === true;
      const dispatchApproved = configured && supplied[name]?.dispatchApproved === true;
      result[name] = { configured, dispatchApproved, canEnable: dispatchApproved };
    }
    return result;
  };
  const effective = (row, capability) => {
    const state = controls(row);
    const whatsapp = state.whatsappEnabled && capability.whatsapp.canEnable;
    const email = state.emailEnabled && capability.email.canEnable;
    const worker = state.workerEnabled && capability.worker.canEnable && (whatsapp || email);
    return { whatsapp, email, worker };
  };
  const actor = async request => {
    const identity = await authorizeAdmin(request);
    requireCapability(identity, "admin:manage");
    if (!identity || identity.erpSite !== erpSite || identity.accountKind !== "Staff" || !validId(identity.erpUser) ||
        !Array.isArray(identity.roles) || !identity.roles.includes("Admin") || !identity.roles.includes("Assignee") ||
        identity.roles.includes("Client"))
      throw fail("Current Support Admin rights are required.", 403, "SUPPORT_MESSAGING_ADMIN_REQUIRED");
    return { erpSite, erpUser: identity.erpUser, accountKind: "Staff",
      roles: [...identity.roles], capabilities: [...identity.capabilities] };
  };
  const view = (identity, row, capability) => {
    const state = controls(row), active = effective(row, capability);
    const channel = name => ({ ...capability[name], requestedEnabled: state[name + "Enabled"],
      enabled: active[name], state: !capability[name].configured ? "UNCONFIGURED" :
        !capability[name].dispatchApproved ? "APPROVAL_REQUIRED" : active[name] ? "ENABLED" : "PAUSED" });
    return frozen({ identity, revision: row.revision, settings: state,
      channels: { whatsapp: channel("whatsapp"), email: channel("email") },
      worker: { ...capability.worker, requestedEnabled: state.workerEnabled, enabled: active.worker,
        state: !capability.worker.configured ? "UNAVAILABLE" : !capability.worker.dispatchApproved ? "APPROVAL_REQUIRED" :
          !state.workerEnabled ? "PAUSED" : active.worker ? "PROCESSING_ALLOWED" : "NO_ENABLED_CHANNEL" },
      updatedAt: new Date(row.updated_ms).toISOString(), updatedBy: row.updated_by,
      acceptance: { installedDeliveryVerified: false, status: "PENDING_ACCEPTANCE" },
      saveSendsMessages: false });
  };
  async function get(request) {
    const identity = await actor(request);
    return view(identity, read(), approved());
  }
  async function update(request, body) {
    const identity = await actor(request);
    if (!exact(body, ["expectedRevision", "whatsappEnabled", "emailEnabled", "workerEnabled"]) ||
        !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1 ||
        !["whatsappEnabled", "emailEnabled", "workerEnabled"].every(key => typeof body[key] === "boolean"))
      throw fail("A current revision and all three messaging switches are required.");
    const fresh = await actor(request);
    if (fresh.erpUser !== identity.erpUser) throw fail("Admin identity changed before saving.", 403);
    const capability = approved();
    for (const name of ["whatsapp", "email", "worker"]) if (body[name + "Enabled"] && !capability[name].canEnable)
      throw fail("This channel or worker is unavailable until its external configuration and dispatch approval are reviewed.",
        409, "SUPPORT_MESSAGING_APPROVAL_REQUIRED");
    if (body.workerEnabled && !body.whatsappEnabled && !body.emailEnabled)
      throw fail("Enable an approved channel before resuming worker processing.", 409, "SUPPORT_MESSAGING_CHANNEL_REQUIRED");
    const timestamp = now();
    let saved;
    db.exec("SAVEPOINT support_messaging_settings_change");
    try {
      const before = read();
      if (before.revision !== body.expectedRevision)
        throw fail("Messaging settings changed. Refresh and review the latest switches before saving.",
          409, "SUPPORT_MESSAGING_REVISION_CONFLICT");
      const flags = controls(before);
      if (["whatsappEnabled", "emailEnabled", "workerEnabled"].every(key => flags[key] === body[key])) saved = before;
      else {
        const result = db.prepare("UPDATE support_messaging_settings SET revision=revision+1,whatsapp_enabled=?," +
          "email_enabled=?,worker_enabled=?,updated_ms=?,updated_by=? WHERE erp_site=? AND revision=?")
          .run(Number(body.whatsappEnabled), Number(body.emailEnabled), Number(body.workerEnabled),
            timestamp, fresh.erpUser, erpSite, body.expectedRevision);
        if (Number(result.changes) !== 1) throw fail("Messaging settings changed. Refresh before saving.",
          409, "SUPPORT_MESSAGING_REVISION_CONFLICT");
        saved = read();
        db.prepare("INSERT INTO support_messaging_settings_audit " +
          "(erp_site,revision,actor,changed_ms,before_json,after_json) VALUES(?,?,?,?,?,?)")
          .run(erpSite, saved.revision, fresh.erpUser, timestamp, JSON.stringify(flags), JSON.stringify(controls(saved)));
      }
      db.exec("RELEASE support_messaging_settings_change");
    } catch (error) {
      db.exec("ROLLBACK TO support_messaging_settings_change"); db.exec("RELEASE support_messaging_settings_change");
      throw error;
    }
    return view(fresh, saved, approved());
  }
  return Object.freeze({
    get, update,
    isChannelEnabled(channel) {
      const name = typeof channel === "string" ? channel.toLowerCase() : "";
      if (!["whatsapp", "email"].includes(name)) return false;
      try { return effective(read(), approved())[name] === true; } catch { return false; }
    },
    isWorkerEnabled() { try { return effective(read(), approved()).worker === true; } catch { return false; } },
  });
}
