import { createSupportDevLifecycle } from "./support-dev-lifecycle.js";
import { normalizeSupportTimeIdentityPolicy } from "./support-time-identity.js";
import { DatabaseSync } from "node:sqlite";
import { createSupportTimeLedgerReports } from "./support-time-ledger-reports.js";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";
import { TimeSessionStore } from "./vendor/devpulse/time-session-store.mjs";
import { createSupportMultiTime } from "./support-multi-time.js";
import { createSupportDevPulseTimer } from "./support-devpulse-timer.js";
import { acquireIsolatedDevLedger } from "./support-dev-ledger-ownership.js";
import { acquireProductionLedger, createSupportProductionLifecycle, isSupportStoppedUnitState } from "./support-production-ledger.js";

const unavailable = reason => Object.assign(new Error(reason), { status: 503 });
const privateJson = path => {
  if (typeof path !== "string" || !isAbsolute(path)) throw unavailable("An absolute private configuration reference is required.");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.size > 65536 ||
      stat.nlink !== 1 || realpathSync(path) !== path ||
      typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw unavailable("The timer configuration reference must be an owned private regular file.");
  }
  return JSON.parse(readFileSync(path, "utf8"));
};
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);

// DEV remains the default and retains its isolated initialization contract.
// Production must opt into a separate reviewed runtime and PRODUCTION_HANDOFF;
// its real lifetime lease and old-writer fence never reuse a DEV authority.
export function configuredDevPulseFactory(configFile = process.env.SUPPORT_DEVPULSE_CONFIG_FILE || "",
  checks = {}) {
  if (!configFile) return null;
  const readJson = checks.readJson || privateJson;
  const now = checks.now || Date.now;
  const pidStopped = checks.pidStopped || (pid => {
    try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; }
  });
  const serviceStopped = checks.serviceStopped || (unit => {
    const load = execFileSync("systemctl", ["show", "--property=LoadState", "--value", unit],
      { encoding: "utf8", timeout: 3000 }).trim();
    const active = execFileSync("systemctl", ["show", "--property=ActiveState", "--value", unit],
      { encoding: "utf8", timeout: 3000 }).trim();
    return isSupportStoppedUnitState({ loadState: load, activeState: active });
  });
  return ({ erpSite, providers }) => {
    let store = null, ownership = null, lifecycle = null, closed = false;
    const release = () => {
      if (closed) return;
      // Retain the OS owner if the ledger cannot close cleanly.
      if (store?.db?.isOpen) store.db.close();
      ownership?.close();
      closed = true;
    };
    const close = () => {
      if (closed) return;
      if (lifecycle) {
        const result = lifecycle.quiesce({ reason: "SHUTDOWN" });
        if (!result.verified) throw Object.assign(unavailable("Isolated DEV cleanup failed; running evidence and ownership are preserved."),
          { code: result.errorCode, cleanup: result });
      }
      release();
    };
    try {
      const config = readJson(configFile);
      const environment = checks.environment || "DEV";
      const production = environment === "PRODUCTION";
      const projectIds = production ? config.approvedProjectIds : config.approvedDevProjectIds;
      const userIds = production ? config.approvedUserIds : config.approvedDevUserIds;
      const companyIds = production ? config.approvedCompanyIds : config.approvedDevCompanyIds;
      if (!["DEV", "PRODUCTION"].includes(environment) ||
          production && (checks.runtimeIdentity?.environment !== "PRODUCTION" ||
            checks.requiredOwnershipMode !== "PRODUCTION_HANDOFF" || config.ownershipMode !== "PRODUCTION_HANDOFF")) {
        throw Object.assign(unavailable("Production time requires its explicit production runtime and writer handoff."),
          { code: "PRODUCTION_TIMER_RUNTIME_REQUIRED" });
      }
      if (!production && checks.requiredOwnershipMode !== undefined &&
          (checks.requiredOwnershipMode !== "ISOLATED_DEV" || config.ownershipMode !== "ISOLATED_DEV")) {
        throw Object.assign(unavailable("This DEV entrypoint requires its own isolated ledger ownership mode."),
          { code: "ISOLATED_DEV_MODE_REQUIRED" });
      }
      if (checks.runtimeExpiresAtMs !== undefined &&
          (!Number.isSafeInteger(checks.runtimeExpiresAtMs) ||
            (production ? config.ownershipMode !== "PRODUCTION_HANDOFF" ||
              Date.parse(config.production?.expiresAt) !== checks.runtimeExpiresAtMs :
              config.ownershipMode !== "ISOLATED_DEV" ||
              Date.parse(config.isolatedDev?.expiresAt) !== checks.runtimeExpiresAtMs))) {
        throw Object.assign(unavailable("The timer and its explicit runtime must share the reviewed expiry."),
          { code: production ? "PRODUCTION_TIMER_EXPIRY_MISMATCH" : "ISOLATED_DEV_EXPIRY_MISMATCH" });
      }
      const uniqueIds = values => Array.isArray(values) && values.length > 0 &&
        values.every(validId) && new Set(values).size === values.length;
      if (config.version !== 1 || config.environment !== environment || config.erpSite !== erpSite ||
          !validId(config.ledgerId) || !validId(config.writerId) || !uniqueIds(projectIds) ||
          production && (!uniqueIds(companyIds) || userIds !== undefined && !uniqueIds(userIds)) ||
          !isAbsolute(config.ledgerPath || "") ||
          !config.nativeTimeSchema || !validId(config.nativeTimeSchema.timeZone) ||
          !Number.isInteger(config.nativeTimeSchema.hoursPrecision) || !validId(config.nativeTimeSchema.revision) ||
          !(production ? ["PRODUCTION_HANDOFF"] : [undefined, "EXISTING_LEDGER_HANDOFF", "ISOLATED_DEV"]).includes(config.ownershipMode)) {
        throw unavailable("A reviewed site-bound timer configuration for this exact environment is required.");
      }
      const assertConfig = () => {
        if (JSON.stringify(readJson(configFile)) !== JSON.stringify(config)) {
          throw unavailable("Timer configuration changed; reload the reviewed writer.");
        }
      };
      let ledgerPath, assertWriter;
      if (production || config.ownershipMode === "ISOLATED_DEV") {
        ownership = production
          ? acquireProductionLedger({ config, runtimeIdentity: checks.runtimeIdentity, now, assertConfig, readJson, pidStopped, serviceStopped })
          : acquireIsolatedDevLedger({ config, runtimeIdentity: checks.runtimeIdentity, now, assertConfig });
        ledgerPath = ownership.ledgerPath;
        assertWriter = async scope => { lifecycle?.assertOpen(); return ownership.assertWriter(scope); };
      } else {
        ledgerPath = realpathSync(config.ledgerPath);
        if (!lstatSync(ledgerPath).isFile()) throw unavailable("The existing authoritative ledger is unavailable.");
        const verifyHandoff = () => {
          assertConfig();
          const receipt = readJson(config.fenceReceiptFile);
          if (receipt.version !== 1 || receipt.environment !== "DEV" || receipt.erpSite !== erpSite ||
              receipt.ledgerId !== config.ledgerId || receipt.writerId !== config.writerId ||
              receipt.ledgerPath !== ledgerPath || receipt.exclusive !== true || receipt.previousWriterFenced !== true ||
              !validId(receipt.reviewId) || !validId(receipt.reviewedBy) ||
              !Number.isFinite(Date.parse(receipt.expiresAt)) || Date.parse(receipt.expiresAt) <= now() ||
              !Array.isArray(receipt.previousWriterPids) || !receipt.previousWriterPids.length ||
              !receipt.previousWriterPids.every(pid => Number.isInteger(pid) && pid > 1 && pidStopped(pid)) ||
              !Array.isArray(receipt.previousWriterServiceUnits) || !receipt.previousWriterServiceUnits.length ||
              !receipt.previousWriterServiceUnits.every(unit => typeof unit === "string" &&
                /^[A-Za-z0-9_@.:-]+\.service$/.test(unit) && serviceStopped(unit))) {
            throw unavailable("The previous writer and supervisor have not been verifiably fenced.");
          }
        };
        // Synchronous preflight prevents attaching an unchecked existing ledger.
        verifyHandoff();
        const preflight = new DatabaseSync(ledgerPath, { readOnly: true });
        try {
          if (preflight.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='support_isolated_dev_ledger'").get()) {
            throw Object.assign(unavailable("An isolated DEV ledger requires its own exclusive ownership mode."),
              { code: "ISOLATED_DEV_MODE_REQUIRED" });
          }
        } finally { preflight.close(); }
        assertWriter = async scope => {
          verifyHandoff();
          if (scope.erpSite !== erpSite) throw unavailable("The timer writer is bound to another ERP site.");
          return { verified: true, exclusive: true, previousWriterFenced: true,
            ownershipMode: "EXISTING_LEDGER_HANDOFF", erpSite, ledgerId: config.ledgerId, writerId: config.writerId };
        };
      }
      store = new TimeSessionStore(ledgerPath, { now });
      ownership?.attach(store);
      const assertDevActor = scope => {
        if (ownership && (scope.erpSite !== erpSite || userIds && !userIds.includes(scope.erpUser))) {
          throw unavailable("This actor is outside the designated DEV timer scope.");
        }
      };
      const assertDevCompany = company => {
        if (ownership && company && !companyIds.includes(company)) {
          throw unavailable("This company is outside the designated DEV timer scope.");
        }
      };
      const scopedProviders = { ...providers, assertWriter,
        authorizeAssignmentFreeze: async (scope, boundary) => {
          assertDevActor(scope);
          if (ownership && userIds && !userIds.includes(boundary.previousAssignee)) {
            throw unavailable("The previous assignee is outside the designated DEV timer scope.");
          }
          if (typeof providers.authorizeAssignmentFreeze !== "function") throw unavailable("The authorized assignment cutoff adapter is unavailable.");
          const proof = await providers.authorizeAssignmentFreeze(scope, boundary);
          if (!proof?.projectId || !projectIds.includes(proof.projectId)) {
            throw unavailable("This cutoff is outside the designated DEV timer scope.");
          }
          assertDevCompany(proof.company);
          return proof;
        },
        readNativeTimeSchema: async scope => {
          assertDevActor(scope);
          const schema = await providers.readNativeTimeSchema(scope);
          if (schema?.verified !== true || schema.reviewed !== true || schema.erpSite !== erpSite ||
              schema.timeZone !== config.nativeTimeSchema.timeZone ||
              schema.hoursPrecision !== config.nativeTimeSchema.hoursPrecision ||
              schema.revision !== config.nativeTimeSchema.revision ||
              JSON.stringify(normalizeSupportTimeIdentityPolicy(schema.identity)) !==
                JSON.stringify(normalizeSupportTimeIdentityPolicy(config.nativeTimeSchema.identity))) {
            throw unavailable("Native time schema changed or is not pinned to the reviewed DEV writer.");
          }
          return schema;
        },
        validate: async (scope, options) => {
          assertDevActor(scope);
          const result = await providers.validate(scope, options);
          const projectId = result.projectId || options.binding?.project_id;
          if (projectId && !projectIds.includes(projectId)) {
            throw unavailable("This project is outside the designated DEV timer scope.");
          }
          assertDevCompany(result.company || options.binding?.company);
          return result;
        },
      };
      if (ownership) scopedProviders.assertLocalWriter = scope => {
        lifecycle?.assertOpen();
        return ownership.assertWriter(scope);
      };
      if (ownership && typeof providers.createTimesheet === "function") {
        scopedProviders.createTimesheet = async (scope, body, evidence) => {
          await assertWriter(scope);
          if (!companyIds.includes(body?.company) ||
              !Array.isArray(body.time_logs) || !body.time_logs.length ||
              body.time_logs.some(row => !projectIds.includes(row.project))) {
            throw unavailable("This native time write is outside the reviewed DEV record scope.");
          }
          const assertDispatch = () => scopedProviders.assertLocalWriter(scope);
          assertDispatch();
          // Server-only callback is rechecked after the native adapter's awaited
          // validations and immediately before its actual HTTP POST.
          return providers.createTimesheet(scope, body, Object.freeze({ ...evidence, assertDispatch }));
        };
      }
      const timer = createSupportDevPulseTimer({ erpSite, store, ledgerId: config.ledgerId, writerId: config.writerId,
        writerConfigured: true, providers: scopedProviders });
      const multiTime = createSupportMultiTime({ erpSite, store, timer, providers: scopedProviders });
      const reportLedger = typeof scopedProviders.authorizeReport === "function" ? createSupportTimeLedgerReports({
        erpSite, store, nativeWriter: timer.nativeWriter, authorize: scopedProviders.authorizeReport }) : null;
      if (ownership) lifecycle = production
        ? createSupportProductionLifecycle({ store, ownership, config })
        : createSupportDevLifecycle({ store, ownership, config });
      return { ...timer, multiTime, reportLedger, close, configurationIdentity: ownership?.identity || null,
        ...(lifecycle ? { quiesce: lifecycle.quiesce } : {}) };
    } catch (error) {
      release();
      if (checks.environment === "PRODUCTION") {
        throw Object.assign(unavailable("The production timer writer failed its exact configuration/ownership checks."),
          { code: /^PRODUCTION_[A-Z_]+$/.test(error.code || "") ? error.code : "PRODUCTION_TIMER_CONFIGURATION_INVALID" });
      }
      const configurationFailureCode = typeof error.code === "string" && /^ISOLATED_DEV_[A-Z_]+$/.test(error.code) ?
        error.code : "DEV_TIMER_CONFIGURATION_INVALID";
      return { ...createSupportDevPulseTimer({ erpSite }), configurationFailureCode };
    }
  };
}
