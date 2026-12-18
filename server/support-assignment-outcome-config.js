import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

const id = (value, maximum = 200) => typeof value === "string" && value.length > 0 &&
  value.length <= maximum && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const digest = value => /^[a-f0-9]{64}$/.test(value || "");
const requestId = value => typeof value === "string" && /^[A-Za-z0-9_-]{12,128}$/.test(value);
const byteHash = value => createHash("sha256").update(value).digest("hex");
const jsonHash = value => byteHash(JSON.stringify(value));
const timeText = value => typeof value === "string" && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isSafeInteger(Date.parse(value)) && Date.parse(value) >= 0;
const site = value => {
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value; }
  catch { return false; }
};
const fail = (message, status = 503) => {
  throw Object.assign(new Error(message), { status, code: "NATIVE_ASSIGNMENT_OUTCOME_UNVERIFIED" });
};
const freeze = value => {
  if (record(value) || Array.isArray(value)) { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
  a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.uid === b.uid && a.mode === b.mode &&
  a.nlink === b.nlink;
const privateBytes = (path, limit) => {
  if (!isAbsolute(path || "") || resolve(path) !== path || realpathSync(path) !== path)
    fail("A canonical private native-journal reference is required.");
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > limit ||
      (before.mode & 0o077) !== 0 || typeof process.getuid !== "function" || before.uid !== process.getuid())
    fail("Native outcome evidence must be an owned private regular file.");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    if (!sameFile(before, opened)) fail("The native-journal reference changed while opening.");
    const bytes = readFileSync(fd);
    if (bytes.length > limit || !sameFile(opened, fstatSync(fd)) ||
        !sameFile(opened, lstatSync(path)) || realpathSync(path) !== path)
      fail("The native-journal reference changed while reading.");
    return bytes;
  } finally { closeSync(fd); }
};
const asJson = bytes => {
  try { return JSON.parse(bytes.toString("utf8")); }
  catch { fail("The native-journal JSON is invalid."); }
};
const canonicalIntent = value => {
  const keys = ["requestId", "taskId", "assignee", "action", "expectedVersion", "reason", "channel"];
  if (!exact(value, keys) || !requestId(value.requestId) || !id(value.taskId, 140) ||
      !id(value.assignee, 140) || !["ASSIGN", "REASSIGN"].includes(value.action) ||
      !digest(value.expectedVersion) || !["PORTAL", "WHATSAPP", "EMAIL"].includes(value.channel) ||
      typeof value.reason !== "string" || value.reason !== value.reason.trim() || value.reason.length > 1000 ||
      /[\u0000-\u001f\u007f]/u.test(value.reason) || value.action === "REASSIGN" && value.reason.length < 3)
    fail("The native outcome must preserve the exact original assignment intent.");
  // This ordering is the durable support_assignment_commands payload hash contract.
  return { requestId: value.requestId, taskId: value.taskId, assignee: value.assignee,
    action: value.action, expectedVersion: value.expectedVersion, reason: value.reason, channel: value.channel };
};

/**
 * Optional read-only adapter for an owner-reviewed authoritative native operation
 * journal export. It does not infer rejection from absent/open ToDos or HTTP
 * errors and never cancels, restores, retries, or sends a native operation.
 *
 * Configuration v1 pins environment/site, reviewedAt/expiresAt, maxSourceAgeMs
 * (1 second to 7 days), sourceFile/sourceSha256, sourceId and evidenceId.
 * The pinned export contains version/environment/erpSite/sourceId/evidenceId,
 * exportId/revision, authoritative:true, capturedAt and records.
 *
 * Each record binds requestId/taskId/actor, the original complete intent and its
 * intentHash, baselineHash, final/complete/noFurtherWrites:true, outcome and an
 * exact operations array. Every operation includes its nativeOperationId,
 * sourceId, finalizedAt, idempotencyKey, final:true, effect:"NONE", terminal
 * outcome and terminalEvidence {sourceId,revision,finalizedAt,inFlightSettled:true,
 * retriesDisabled:true,deferredJobsTerminal:true}. These facts must originate in
 * the native journal; producing that reviewed export remains an owner action.
 *
 * The workflow separately authorizes the original Admin and repeatedly checks
 * the exact original native assignments before committing a local recovery.
 */
export function configuredSupportAssignmentOutcomes(
  path = process.env.SUPPORT_ASSIGNMENT_OUTCOME_CONFIG_FILE || "", checks = {},
) {
  if (!path) return null;
  const expectedEnvironment = checks.expectedEnvironment ?? "DEV", now = checks.now || Date.now;
  if (!["DEV", "PRODUCTION"].includes(expectedEnvironment) || typeof now !== "function") return null;
  return ({ erpSite } = {}) => {
    try {
      const configurationBytes = privateBytes(path, 65536);
      const configurationSha256 = byteHash(configurationBytes), config = freeze(asJson(configurationBytes));
      const configKeys = ["version", "environment", "erpSite", "reviewed", "reviewId", "reviewedBy",
        "reviewedAt", "expiresAt", "maxSourceAgeMs", "sourceFile", "sourceSha256", "sourceId", "evidenceId"];
      const currentMs = now();
      if (!Number.isSafeInteger(currentMs) || !exact(config, configKeys) || config.version !== 1 ||
          config.environment !== expectedEnvironment || !site(erpSite) || config.erpSite !== erpSite ||
          config.reviewed !== true || !id(config.reviewId) || !id(config.reviewedBy) ||
          !timeText(config.reviewedAt) || !timeText(config.expiresAt) ||
          Date.parse(config.reviewedAt) > currentMs || Date.parse(config.expiresAt) <= currentMs ||
          Date.parse(config.expiresAt) <= Date.parse(config.reviewedAt) ||
          !Number.isSafeInteger(config.maxSourceAgeMs) || config.maxSourceAgeMs < 1000 ||
          config.maxSourceAgeMs > 7 * 24 * 60 * 60 * 1000 || !digest(config.sourceSha256) ||
          !id(config.sourceId) || !id(config.evidenceId) || config.sourceFile === path)
        fail("A current exact owner review of the native outcome journal is required.");
      const bytes = privateBytes(config.sourceFile, 16 * 1024 * 1024);
      if (byteHash(bytes) !== config.sourceSha256) fail("Native journal bytes differ from the reviewed digest.");
      const source = freeze(asJson(bytes));
      const sourceKeys = ["version", "environment", "erpSite", "sourceId", "evidenceId",
        "exportId", "revision", "authoritative", "capturedAt", "records"];
      if (!exact(source, sourceKeys) || source.version !== 1 || source.environment !== expectedEnvironment ||
          source.erpSite !== erpSite || source.sourceId !== config.sourceId || source.evidenceId !== config.evidenceId ||
          !id(source.exportId) || !id(source.revision) || source.authoritative !== true ||
          !timeText(source.capturedAt) || Date.parse(source.capturedAt) > Date.parse(config.reviewedAt) ||
          currentMs - Date.parse(source.capturedAt) > config.maxSourceAgeMs ||
          !Array.isArray(source.records) || source.records.length > 20000)
        fail("The export must be a fresh authoritative journal for this exact site and environment.");
      const capturedMs = Date.parse(source.capturedAt), records = new Map(), nativeOperations = new Set();
      for (const row of source.records) {
        const rowKeys = ["requestId", "taskId", "actor", "intent", "intentHash", "baselineHash",
          "complete", "final", "noFurtherWrites", "outcome", "sourceId", "finalizedAt", "operations"];
        if (!exact(row, rowKeys) || !requestId(row.requestId) || records.has(row.requestId) ||
            !id(row.taskId, 140) || !id(row.actor, 140) || !digest(row.intentHash) || !digest(row.baselineHash) ||
            row.complete !== true || row.final !== true || row.noFurtherWrites !== true ||
            !["REJECTED", "CANCELLED"].includes(row.outcome) || !id(row.sourceId) ||
            !timeText(row.finalizedAt) || Date.parse(row.finalizedAt) > capturedMs ||
            !Array.isArray(row.operations) || row.operations.length < 1 || row.operations.length > 2)
          fail("Every recovery requires one unambiguous complete final native request record.");
        const intent = canonicalIntent(row.intent);
        if (intent.requestId !== row.requestId || intent.taskId !== row.taskId || jsonHash(intent) !== row.intentHash)
          fail("Native journal intent differs from its original request and payload digest.");
        const stages = new Set();
        for (const operation of row.operations) {
          const operationKeys = ["stage", "idempotencyKey", "nativeOperationId", "sourceId", "finalizedAt",
            "final", "effect", "outcome", "terminalEvidence"];
          const terminal = operation?.terminalEvidence;
          if (!exact(operation, operationKeys) || !["add", "remove"].includes(operation.stage) ||
              stages.has(operation.stage) || operation.stage === "remove" && intent.action !== "REASSIGN" ||
              operation.idempotencyKey !== "assignment:" + erpSite + ":" + row.requestId + ":" + operation.stage ||
              !id(operation.nativeOperationId) || nativeOperations.has(operation.nativeOperationId) ||
              !id(operation.sourceId) || operation.final !== true || operation.effect !== "NONE" ||
              !["REJECTED", "CANCELLED"].includes(operation.outcome) || !timeText(operation.finalizedAt) ||
              Date.parse(operation.finalizedAt) > Date.parse(row.finalizedAt) ||
              !exact(terminal, ["sourceId", "revision", "finalizedAt", "inFlightSettled", "retriesDisabled", "deferredJobsTerminal"]) ||
              !id(terminal.sourceId) || !id(terminal.revision) || !timeText(terminal.finalizedAt) ||
              Date.parse(terminal.finalizedAt) < Date.parse(operation.finalizedAt) ||
              Date.parse(terminal.finalizedAt) > Date.parse(row.finalizedAt) ||
              terminal.inFlightSettled !== true || terminal.retriesDisabled !== true || terminal.deferredJobsTerminal !== true)
            fail("Each dispatched operation needs exact terminal no-effect and no-future-execution native evidence.");
          stages.add(operation.stage);
          nativeOperations.add(operation.nativeOperationId);
        }
        const aggregate = row.operations.some(operation => operation.outcome === "CANCELLED") ? "CANCELLED" : "REJECTED";
        if (row.outcome !== aggregate) fail("The final request outcome conflicts with its individual native operations.");
        records.set(row.requestId, row);
      }
      const assertCurrent = () => {
        const current = now();
        if (!Number.isSafeInteger(current) || current < capturedMs ||
            current - capturedMs > config.maxSourceAgeMs || current >= Date.parse(config.expiresAt) ||
            byteHash(privateBytes(path, 65536)) !== configurationSha256 ||
            byteHash(privateBytes(config.sourceFile, 16 * 1024 * 1024)) !== config.sourceSha256)
          fail("The reviewed native operation evidence expired or changed; no recovery is admitted.");
      };
      return Object.freeze({
        reviewed: true,
        summary: freeze({ environment: expectedEnvironment, erpSite, reviewId: config.reviewId,
          sourceId: source.sourceId, evidenceId: source.evidenceId, exportId: source.exportId,
          revision: source.revision, sourceSha256: config.sourceSha256, capturedAt: source.capturedAt,
          expiresAt: config.expiresAt, maxSourceAgeMs: config.maxSourceAgeMs, requests: records.size }),
        async read(ctx, scope) {
          assertCurrent();
          if (!ctx || !id(ctx.erpUser, 140) || !scope || scope.erpSite !== erpSite ||
              ctx.erpSite !== undefined && ctx.erpSite !== erpSite || ctx.erpUser !== scope.actor ||
              !requestId(scope.requestId) || !id(scope.taskId, 140) || !digest(scope.intentHash) ||
              !digest(scope.baselineHash) || scope.stage !== "native-outcome" ||
              !Array.isArray(scope.operations) || scope.operations.length < 1 || scope.operations.length > 2)
            fail("Native outcome reading requires the exact authenticated original request scope.", 403);
          const row = records.get(scope.requestId);
          if (!row || row.actor !== scope.actor || row.taskId !== scope.taskId ||
              row.intentHash !== scope.intentHash || row.baselineHash !== scope.baselineHash ||
              ["assignee", "action", "channel", "reason"].some(key => row.intent[key] !== scope[key]) ||
              row.operations.length !== scope.operations.length)
            fail("No authoritative final outcome covers this exact pending assignment intent.");
          const stages = new Set();
          for (const operation of scope.operations) {
            const match = row.operations.find(item => item.stage === operation?.stage);
            if (!exact(operation, ["stage", "idempotencyKey"]) || !match || stages.has(operation.stage) ||
                match.idempotencyKey !== operation.idempotencyKey)
              fail("The journal does not cover every exact dispatched native operation.");
            stages.add(operation.stage);
          }
          return freeze({ verified: true, complete: true, final: true, noFurtherWrites: true,
            erpSite, requestId: row.requestId, taskId: row.taskId, actor: row.actor,
            intentHash: row.intentHash, baselineHash: row.baselineHash, outcome: row.outcome,
            sourceId: row.sourceId, revision: source.revision,
            operations: row.operations.map(operation => ({
              stage: operation.stage, idempotencyKey: operation.idempotencyKey, final: true, effect: "NONE",
              outcome: operation.outcome, sourceId: operation.sourceId,
            })).sort((a, b) => a.stage.localeCompare(b.stage)),
            sourceSha256: config.sourceSha256, exportId: source.exportId, environment: expectedEnvironment,
          });
        },
      });
    } catch { return null; }
  };
}
