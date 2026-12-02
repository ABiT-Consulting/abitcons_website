import { createSupportTimeLedgerReports } from "./support-time-ledger-reports.js";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";
import { TimeSessionStore } from "./vendor/devpulse/time-session-store.mjs";
import { createSupportMultiTime } from "./support-multi-time.js";
import { createSupportDevPulseTimer } from "./support-devpulse-timer.js";

const unavailable = reason => Object.assign(new Error(reason), { status: 503 });
const privateJson = path => {
  if (typeof path !== "string" || !isAbsolute(path)) throw unavailable("An absolute private configuration reference is required.");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.size > 65536) {
    throw unavailable("The timer configuration reference must be an owner-only regular file.");
  }
  return JSON.parse(readFileSync(path, "utf8"));
};
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);

// Configuration does not create a ledger, stop a writer, or grant permission.
// It references an existing ledger and an independently completed DEV handoff.
// The handoff receipt and supervisor/process state are rechecked on every write.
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
    return load === "loaded" && ["inactive", "failed"].includes(active);
  });
  return ({ erpSite, providers }) => {
    let store = null;
    try {
      const config = readJson(configFile);
      if (config.version !== 1 || config.environment !== "DEV" || config.erpSite !== erpSite ||
          !validId(config.ledgerId) || !validId(config.writerId) ||
          !Array.isArray(config.approvedDevProjectIds) || !config.approvedDevProjectIds.length ||
          !config.approvedDevProjectIds.every(validId) || !isAbsolute(config.ledgerPath || "") ||
          !config.nativeTimeSchema || !validId(config.nativeTimeSchema.timeZone) ||
          !Number.isInteger(config.nativeTimeSchema.hoursPrecision) || !validId(config.nativeTimeSchema.revision)) {
        throw unavailable("A reviewed site-bound DEV timer configuration is required.");
      }
      const ledgerPath = realpathSync(config.ledgerPath);
      if (!lstatSync(ledgerPath).isFile()) throw unavailable("The existing authoritative ledger is unavailable.");
      const assertWriter = async scope => {
        const fresh = readJson(configFile);
        if (JSON.stringify(fresh) !== JSON.stringify(config)) throw unavailable("Timer configuration changed; reload the reviewed writer.");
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
        if (scope.erpSite !== erpSite) throw unavailable("The timer writer is bound to another ERP site.");
        return { verified: true, exclusive: true, previousWriterFenced: true, erpSite,
          ledgerId: config.ledgerId, writerId: config.writerId };
      };
      // A synchronous preflight prevents attaching an unchecked live ledger.
      const receipt = readJson(config.fenceReceiptFile);
      if (receipt.erpSite !== erpSite || receipt.ledgerId !== config.ledgerId || receipt.writerId !== config.writerId ||
          receipt.ledgerPath !== ledgerPath || receipt.environment !== "DEV" || receipt.version !== 1 ||
          receipt.exclusive !== true || receipt.previousWriterFenced !== true ||
          !validId(receipt.reviewId) || !validId(receipt.reviewedBy) ||
          !Number.isFinite(Date.parse(receipt.expiresAt)) || Date.parse(receipt.expiresAt) <= now() ||
          !Array.isArray(receipt.previousWriterPids) || !receipt.previousWriterPids.length ||
          !receipt.previousWriterPids.every(pid => Number.isInteger(pid) && pid > 1 && pidStopped(pid)) ||
          !Array.isArray(receipt.previousWriterServiceUnits) || !receipt.previousWriterServiceUnits.length ||
          !receipt.previousWriterServiceUnits.every(unit => typeof unit === "string" &&
            /^[A-Za-z0-9_@.:-]+\.service$/.test(unit) && serviceStopped(unit))) {
        throw unavailable("The reviewed DEV writer handoff is incomplete.");
      }
      store = new TimeSessionStore(ledgerPath);
      const scopedProviders = { ...providers, assertWriter,
          authorizeAssignmentFreeze: async (scope, boundary) => {
            if (typeof providers.authorizeAssignmentFreeze !== "function") throw unavailable("The authorized assignment cutoff adapter is unavailable.");
            const proof = await providers.authorizeAssignmentFreeze(scope, boundary);
            if (!proof?.projectId || !config.approvedDevProjectIds.includes(proof.projectId)) {
              throw unavailable("This cutoff is outside the designated DEV timer scope.");
            }
            return proof;
          },
          readNativeTimeSchema: async scope => {
            const schema = await providers.readNativeTimeSchema(scope);
            if (schema?.verified !== true || schema.reviewed !== true || schema.erpSite !== erpSite ||
                schema.timeZone !== config.nativeTimeSchema.timeZone ||
                schema.hoursPrecision !== config.nativeTimeSchema.hoursPrecision ||
                schema.revision !== config.nativeTimeSchema.revision) {
              throw unavailable("Native time schema changed or is not pinned to the reviewed DEV writer.");
            }
            return schema;
          },
          validate: async (scope, options) => {
            const result = await providers.validate(scope, options);
            const projectId = result.projectId || options.binding?.project_id;
            if (projectId && !config.approvedDevProjectIds.includes(projectId)) {
              throw unavailable("This project is outside the designated DEV timer scope.");
            }
            return result;
          } };
      const timer = createSupportDevPulseTimer({ erpSite, store, ledgerId: config.ledgerId, writerId: config.writerId,
        writerConfigured: true, providers: scopedProviders });
      const multiTime = createSupportMultiTime({ erpSite, store, timer, providers: scopedProviders });
      const reportLedger = typeof scopedProviders.authorizeReport === "function" ? createSupportTimeLedgerReports({
        erpSite, store, nativeWriter: timer.nativeWriter, authorize: scopedProviders.authorizeReport }) : null;
      return { ...timer, multiTime, reportLedger, close: () => store.db.close() };
    } catch {
      store?.db?.close();
      return createSupportDevPulseTimer({ erpSite });
    }
  };
}
