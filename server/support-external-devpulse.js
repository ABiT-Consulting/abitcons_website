// Explicit coexistence keeps the existing DevPulse service as the time writer.
// This module has no filesystem, network, SQLite, session or credential access.
export const EXTERNAL_DEVPULSE_MODE = "EXTERNAL_DEVPULSE_EXISTING";
export const EXTERNAL_DEVPULSE_ORIGIN = "https://devpulse.abit.ai";
const ERP_SITE = "https://erp.abit.ai";
const reviewed = new WeakSet();
const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const fail = message => { throw Object.assign(new Error(message),
  { status: 503, code: "SUPPORT_EXTERNAL_TIME_REVIEW_REQUIRED" }); };

/** Shared by runtime and installer; a missing mode retains the full handoff path. */
export function reviewSupportTimerIntegration(config, { now = Date.now } = {}) {
  const value = config?.timerIntegration;
  if (value === undefined) return Object.freeze({ mode: "PRODUCTION_HANDOFF", ownsTimerWriter: true });
  if (!value || value.version !== 1 || value.mode !== EXTERNAL_DEVPULSE_MODE ||
      config.environment !== "PRODUCTION" || config.applicationId !== "ai.abit.supportportal" ||
      value.environment !== config.environment || value.applicationId !== config.applicationId ||
      !id(config.runtimeId) || value.runtimeId !== config.runtimeId ||
      !/^[a-f0-9]{40}$/.test(config.sourceRevision || "") || value.sourceRevision !== config.sourceRevision ||
      value.erpSite !== ERP_SITE || config.nativeScope?.erpSite !== ERP_SITE ||
      value.origin !== EXTERNAL_DEVPULSE_ORIGIN || value.access !== "LINK_ONLY" ||
      value.reviewed !== true || !id(value.reviewId) || !id(value.reviewedBy) ||
      !/^[a-f0-9]{64}$/.test(value.evidenceSha256 || "") ||
      value.expiresAt !== config.expiresAt || !Number.isFinite(Date.parse(value.expiresAt)) ||
      Date.parse(value.expiresAt) <= now())
    fail("External time tracking requires the exact reviewed DevPulse origin, ERP site, release runtime and current evidence.");
  const references = config.configurationReferences || {};
  if (["timerConfigurationFile", "legacyTimeReadConfigurationFile"].some(key => Object.hasOwn(references, key)) ||
      Object.hasOwn(config.deployment || {}, "ledgerRoot") ||
      !Array.isArray(config.nativeScope?.allowedOperations) ||
      config.nativeScope.allowedOperations.includes("DRAFT_TIME_CREATE"))
    fail("External time tracking cannot own or read a local time ledger or admit native time writes.");
  const result = Object.freeze({ mode: EXTERNAL_DEVPULSE_MODE, ownsTimerWriter: false,
    erpSite: value.erpSite, origin: value.origin, url: value.origin + "/timelog",
    runtimeId: value.runtimeId, sourceRevision: value.sourceRevision, expiresAt: value.expiresAt,
    reviewId: value.reviewId, evidenceSha256: value.evidenceSha256 });
  reviewed.add(result);
  return result;
}

/**
 * Link capability only: no delegated identity, timer API or local writer is created.
 * HTTP request draining remains the owning runtime's responsibility.
 */
export function createExternalDevPulseFactory(integration, { runtimeIdentity, assertCurrent } = {}) {
  if (!reviewed.has(integration) || integration.mode !== EXTERNAL_DEVPULSE_MODE ||
      runtimeIdentity?.environment !== "PRODUCTION" || runtimeIdentity.applicationId !== "ai.abit.supportportal" ||
      runtimeIdentity.runtimeId !== integration.runtimeId || runtimeIdentity.sourceRevision !== integration.sourceRevision ||
      typeof assertCurrent !== "function") fail("The external time capability is not bound to this reviewed runtime.");
  return ({ erpSite } = {}) => {
    assertCurrent();
    if (erpSite !== integration.erpSite) fail("The existing DevPulse time service belongs to another ERP site.");
    let closed = false, receipt = null;
    const publicCapability = Object.freeze({ mode: EXTERNAL_DEVPULSE_MODE, origin: integration.origin,
      url: integration.url, available: false, ownedTimeWriters: 0, migrationAccepted: false });
    return Object.freeze({
      available: false, supportsIdempotency: false,
      configurationIdentity: Object.freeze({ ...runtimeIdentity, mode: EXTERNAL_DEVPULSE_MODE,
        ownsTimerWriter: false, nativeAcceptance: false }),
      externalTimeTracking() {
        if (closed || receipt) fail("The Support workspace is closing.");
        assertCurrent();
        return publicCapability;
      },
      quiesce({ reason, deadlineMs = null } = {}) {
        if (!["SHUTDOWN", "EXPIRY"].includes(reason) ||
            deadlineMs !== null && (!Number.isSafeInteger(deadlineMs) || deadlineMs < 0))
          fail("A valid Support shutdown boundary is required.");
        if (!receipt) receipt = Object.freeze({ verified: true, admissionClosed: true,
          available: false, nativeWrites: 0, ownedTimeWriters: 0, timeLedgerAccess: false,
          externalServiceTouched: false, mode: EXTERNAL_DEVPULSE_MODE, reason,
          runtimeId: runtimeIdentity.runtimeId, sourceRevision: runtimeIdentity.sourceRevision });
        return receipt;
      },
      close() { closed = true; },
    });
  };
}
