import { createSupportNativeAssignmentHistory } from "./support-native-assignment-history.js";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";

const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const digest = value => /^[a-f0-9]{64}$/.test(value || "");
const jsonHash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const byteHash = value => createHash("sha256").update(value).digest("hex");
const integerTime = value => Number.isSafeInteger(value) && value >= 0;
const site = value => {
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value; }
  catch { return false; }
};
const failure = message => Object.assign(new Error(message),
  { status: 409, code: "HISTORICAL_ASSIGNMENT_UNVERIFIED" });
const fail = message => { throw failure(message); };
const freeze = value => {
  if (record(value) || Array.isArray(value)) { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
const timeText = value => typeof value === "string" &&
  /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
const privateBytes = (path, limit) => {
  if (!isAbsolute(path || "")) fail("An absolute private history reference is required.");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > limit ||
      realpathSync(path) !== path || (stat.mode & 0o077) !== 0 ||
      typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    fail("Historical evidence must use an owned private immutable file reference.");
  }
  return readFileSync(path);
};
const privateJson = (path, limit) => JSON.parse(privateBytes(path, limit).toString("utf8"));
const bounds = (value, completeRequired = false) => exact(value, ["fromMs", "toMs", "complete"]) &&
  integerTime(value.fromMs) && integerTime(value.toMs) && value.toMs > value.fromMs &&
  (!completeRequired || typeof value.complete === "boolean");
const keyOf = value => JSON.stringify([value.erpUser, value.taskId, value.projectId, value.company]);

/**
 * Optional immutable native-history export.
 *
 * The configuration pins environment/site, owner review, source/evidence IDs,
 * exact private export SHA-256, and the reviewed finite coverage window.
 * The export supplies original native intervals, not current ToDo membership.
 * No transport, ERP mutation, history reconstruction or schema change occurs.
 */
export function configuredSupportAssignmentHistory(
  path = process.env.SUPPORT_ASSIGNMENT_HISTORY_CONFIG_FILE || "", checks = {},
) {
  if (!path) return null;
  const expectedEnvironment = checks.expectedEnvironment ?? "DEV";
  const now = checks.now || Date.now;
  if (!["DEV", "PRODUCTION"].includes(expectedEnvironment) || typeof now !== "function") return null;
  return ({ erpSite, nativeReaders } = {}) => {
    try {
      const config = freeze(privateJson(path, 65536));
      if (config.mode === "NATIVE_REVISION") {
        if (config.environment !== expectedEnvironment) fail("Native assignment revision environment does not match.");
        const revision = jsonHash(config);
        return createSupportNativeAssignmentHistory({ configuration: config, erpSite, providers: nativeReaders, now,
          assertConfiguration: () => {
            if (jsonHash(privateJson(path, 65536)) !== revision) fail("Native revision policy changed after review.");
          } });
      }
      const allowed = ["version", "environment", "erpSite", "reviewed", "reviewId", "reviewedBy",
        "expiresAt", "sourceFile", "sourceSha256", "sourceId", "evidenceId", "coverage"];
      if (!exact(config, allowed) || config.version !== 1 || config.environment !== expectedEnvironment ||
          !site(erpSite) || config.erpSite !== erpSite || config.reviewed !== true ||
          !id(config.reviewId) || !id(config.reviewedBy) || !timeText(config.expiresAt) ||
          Date.parse(config.expiresAt) <= now() || !id(config.sourceId) || !id(config.evidenceId) ||
          !isAbsolute(config.sourceFile || "") || config.sourceFile === path || !digest(config.sourceSha256) ||
          !bounds(config.coverage) || config.coverage.complete !== true) {
        fail("A current reviewed history export with explicit finite coverage is required.");
      }
      const bytes = privateBytes(config.sourceFile, 16 * 1024 * 1024);
      if (byteHash(bytes) !== config.sourceSha256) fail("Historical source bytes differ from the reviewed export.");
      const source = freeze(JSON.parse(bytes.toString("utf8")));
      const sourceKeys = ["version", "erpSite", "exportId", "sourceId", "evidenceId", "authoritative",
        "capturedAt", "sourceTimeZone", "epochUnit", "records"];
      if (!exact(source, sourceKeys) || source.version !== 1 || source.erpSite !== erpSite ||
          source.sourceId !== config.sourceId || source.evidenceId !== config.evidenceId ||
          !id(source.exportId) || source.authoritative !== true || !timeText(source.capturedAt) ||
          Date.parse(source.capturedAt) > now() || source.epochUnit !== "milliseconds" ||
          !id(source.sourceTimeZone) || !Array.isArray(source.records) ||
          source.records.length > 20000 || config.coverage.toMs > Date.parse(source.capturedAt)) {
        fail("The export is not an exact authoritative native history snapshot.");
      }
      try { new Intl.DateTimeFormat("en", { timeZone: source.sourceTimeZone }).format(new Date()); }
      catch { fail("Historical source timezone is not explicit and valid."); }
      const capturedAtMs = Date.parse(source.capturedAt);
      const records = new Map();
      for (const row of source.records) {
        if (!exact(row, ["erpUser", "taskId", "projectId", "company", "coverage", "intervals"]) ||
            ![row.erpUser, row.taskId, row.projectId, row.company].every(id) ||
            !bounds(row.coverage, true) || row.coverage.toMs > capturedAtMs ||
            !Array.isArray(row.intervals) || row.intervals.length > 10000 ||
            records.has(keyOf(row))) {
          fail("Historical subject identity or explicit coverage is missing or ambiguous.");
        }
        const ordered = [], seen = new Set();
        for (const interval of row.intervals) {
          if (!exact(interval, ["sourceId", "fromMs", "toMs", "endSourceId"]) || !id(interval.sourceId) ||
              seen.has(interval.sourceId) || !integerTime(interval.fromMs) ||
              interval.fromMs >= capturedAtMs || interval.toMs !== null &&
              (!integerTime(interval.toMs) || interval.toMs <= interval.fromMs || interval.toMs > capturedAtMs) ||
              interval.endSourceId !== undefined && interval.endSourceId !== null && !id(interval.endSourceId)) {
            fail("Native historical intervals require exact source identities and valid endpoints.");
          }
          seen.add(interval.sourceId);
          ordered.push({ ...interval, observedEndMs: interval.toMs === null ? capturedAtMs : interval.toMs });
        }
        ordered.sort((a, b) => a.fromMs - b.fromMs || a.observedEndMs - b.observedEndMs);
        for (let index = 1; index < ordered.length; index++) {
          if (ordered[index].fromMs < ordered[index - 1].observedEndMs) {
            fail("Overlapping or multiply open assignment episodes require authoritative reconciliation.");
          }
        }
        records.set(keyOf(row), { ...row, ordered });
      }
      const revision = jsonHash(config);
      const assertSource = () => {
        if (Date.parse(config.expiresAt) <= now() || jsonHash(privateJson(path, 65536)) !== revision ||
            byteHash(privateBytes(config.sourceFile, 16 * 1024 * 1024)) !== config.sourceSha256) {
          fail("The historical review expired or its immutable source changed.");
        }
      };
      const summary = freeze({
        environment: expectedEnvironment, erpSite, reviewId: config.reviewId,
        sourceId: config.sourceId, evidenceId: config.evidenceId, exportId: source.exportId,
        sourceSha256: config.sourceSha256, sourceTimeZone: source.sourceTimeZone,
        capturedAt: source.capturedAt, expiresAt: config.expiresAt,
        coverage: { ...config.coverage }, subjects: records.size,
        completeSubjects: [...records.values()].filter(row => row.coverage.complete === true).length,
      });
      return Object.freeze({
        reviewed: true,
        summary,
        async read(scope) {
          assertSource();
          if (!scope || scope.erpSite !== erpSite ||
              ![scope.erpUser, scope.taskId, scope.projectId, scope.company].every(id) ||
              !integerTime(scope.fromMs) || !integerTime(scope.toMs) || scope.toMs <= scope.fromMs ||
              scope.toMs > now()) fail("Historical assignment needs exact actor/Task/Project/Company and a past interval.");
          const row = records.get(keyOf(scope));
          if (!row || row.coverage.complete !== true ||
              scope.fromMs < Math.max(config.coverage.fromMs, row.coverage.fromMs) ||
              scope.toMs > Math.min(config.coverage.toMs, row.coverage.toMs, capturedAtMs)) {
            fail("No complete authoritative history covers this exact subject and requested interval.");
          }
          const lower = Math.max(config.coverage.fromMs, row.coverage.fromMs);
          const upper = Math.min(config.coverage.toMs, row.coverage.toMs, capturedAtMs);
          const intervals = [];
          for (const native of row.ordered) {
            const fromMs = Math.max(native.fromMs, lower), toMs = Math.min(native.observedEndMs, upper);
            if (toMs <= fromMs) continue;
            const previous = intervals[intervals.length - 1];
            // Exactly touching proven episodes are a continuous union. No gap
            // is filled, and every original native source remains attributable.
            if (previous && previous.toMs === fromMs) {
              previous.toMs = toMs;
              previous.sourceIds.push(native.sourceId);
              if (native.endSourceId) previous.endSourceIds.push(native.endSourceId);
              previous.sourceId = config.sourceId + "#" + jsonHash(previous.sourceIds);
              previous.derivedContinuousUnion = true;
            } else {
              intervals.push({ sourceId: native.sourceId, sourceIds: [native.sourceId],
                endSourceIds: native.endSourceId ? [native.endSourceId] : [],
                fromMs, toMs, derivedContinuousUnion: false });
            }
          }
          if (!intervals.some(interval => interval.fromMs <= scope.fromMs && interval.toMs >= scope.toMs)) {
            fail("The requested manual interval crosses a verified unassigned gap.");
          }
          return freeze({
            verified: true, complete: true, erpSite, erpUser: scope.erpUser,
            taskId: scope.taskId, projectId: scope.projectId, company: scope.company,
            sourceId: config.sourceId, evidenceId: config.evidenceId, exportId: source.exportId,
            sourceSha256: config.sourceSha256, sourceTimeZone: source.sourceTimeZone,
            capturedAt: source.capturedAt, coverage: { fromMs: lower, toMs: upper, complete: true },
            intervals: intervals.filter(interval => interval.fromMs < scope.toMs && interval.toMs > scope.fromMs),
          });
        },
      });
    } catch { return null; }
  };
}
