/**
 * Release-only offline schema recovery rehearsal. Never opens live databases,
 * starts a server, changes a service/configuration or calls a native provider.
 * CLI custody is root-sealed; the exported clone runner is also used by Azure
 * synthetic tests and only initializes newly created isolated clone files.
 */
import { DatabaseSync, backup } from "node:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SITE = "https://erp.abit.ai";
const EVIDENCE = "/opt/abit-support/evidence";
const KEY = "11003-93cac57f";
const ROLES = Object.freeze(["sessions", "portal", "timelog"]);
const LIVE = Object.freeze({ sessions: "/var/lib/abit-support/sessions.sqlite",
  portal: "/var/lib/abit-support/portal.sqlite", timelog: "/var/lib/abit-support-time/timelog.sqlite" });
export const SUPPORT_SCHEMA_RECOVERY_PATHS = Object.freeze({
  plan: EVIDENCE + "/support-schema-recovery-plan-" + KEY + ".json",
  backupReceipt: EVIDENCE + "/support-preactivation-backup-" + KEY + ".json",
  outputRoot: EVIDENCE + "/schema-recovery-" + KEY,
  report: EVIDENCE + "/support-schema-recovery-rehearsal-" + KEY + ".json",
  workflow: EVIDENCE + "/support-workflow-migration-" + KEY + ".json",
  helper: "/opt/abit-support/control/support-schema-recovery-rehearsal.mjs",
  publicResult: "/run/abit-support-release/schema-recovery-result.json",
});
export const SUPPORT_SCHEMA_RECOVERY_RELEASES = Object.freeze({
  candidate: Object.freeze({ sourceRevision: "93cac57f515b4b337e340f167b21b0a6b23d24e3", buildId: 11003 }),
  prior: Object.freeze({ sourceRevision: "5ccb5ece927480a80cb292e9864f605b5bd7554e", buildId: 10976 }),
  recovery: Object.freeze({ sourceRevision: "3ba78bb4bec6b3e319ab7fe1dd517d4ea1db8a95", buildId: 10999 }),
});
const MAX_DB = 128 * 1024 * 1024, MAX_JSON = 16 * 1024 * 1024, MAX_ROWS = 100000;
const sha = value => createHash("sha256").update(value).digest("hex");
const fail = code => { throw Object.assign(new Error(code), { code }); };
const requireThat = (condition, code) => { if (!condition) fail(code); };
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const exactKeys = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const clone = value => JSON.parse(JSON.stringify(value));
const canonical = value => typeof value === "bigint" ? ["integer", value.toString()] :
  value instanceof Uint8Array ? ["blob", Buffer.from(value).toString("base64")] :
  Array.isArray(value) ? value.map(canonical) : record(value) ?
    Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hashValue = value => sha(JSON.stringify(canonical(value)));
const quoted = value => '"' + value.replaceAll('"', '""') + '"';
const same = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const releaseIdentity = value => ({ sourceRevision: value.sourceRevision, buildId: value.buildId, artifactDigest: value.artifactDigest });
const releaseRoot = value => "/opt/abit-support/releases/build-" + value.buildId + "-" + value.sourceRevision.slice(0, 8);
const backupPath = role => EVIDENCE + "/support-preactivation-" + KEY + "-" + role + ".sqlite";
const backupIdentity = stat => ({ device: String(stat.dev), inode: String(stat.ino), uid: stat.uid });
const originalIdentity = value => exactKeys(value, ["device", "inode", "uid"]) &&
  /^[0-9]+$/.test(value.device) && /^[1-9][0-9]*$/.test(value.inode) && value.uid === 999;
const safeCode = error => /^[A-Z][A-Z0-9_]{0,95}$/.test(error?.code || "") ? error.code : "SCHEMA_RECOVERY_REHEARSAL_FAILED";

export function validateSupportSchemaRecoveryPlan(plan, now = Date.now()) {
  requireThat(exactKeys(plan, ["version", "purpose", "reviewed", "reviewId", "reviewedBy", "erpSite",
    "preparedAt", "expiresAt", "helperSha256", "backupReceiptSha256", "candidate", "prior", "recovery"]) &&
    plan.version === 1 && plan.purpose === "SUPPORT_OFFLINE_SCHEMA_RECOVERY_REHEARSAL" && plan.reviewed === true &&
    plan.erpSite === SITE && id(plan.reviewId) && id(plan.reviewedBy) && digest(plan.helperSha256) &&
    digest(plan.backupReceiptSha256), "SCHEMA_RECOVERY_PLAN_INVALID");
  const prepared = Date.parse(plan.preparedAt), expires = Date.parse(plan.expiresAt);
  requireThat(typeof plan.preparedAt === "string" && typeof plan.expiresAt === "string" &&
    Number.isSafeInteger(now) && Number.isFinite(prepared) && Number.isFinite(expires) &&
    prepared <= now && expires > now && expires > prepared && expires - prepared <= 86400000,
    "SCHEMA_RECOVERY_PLAN_EXPIRED");
  for (const name of ["candidate", "prior", "recovery"]) {
    const value = plan[name], expected = SUPPORT_SCHEMA_RECOVERY_RELEASES[name];
    requireThat(exactKeys(value, ["sourceRevision", "buildId", "artifactDigest", "manifestSha256"]) &&
      value.sourceRevision === expected.sourceRevision && value.buildId === expected.buildId &&
      digest(value.artifactDigest) && digest(value.manifestSha256), "SCHEMA_RECOVERY_RELEASE_INVALID");
  }
  return Object.freeze({ erpSite: SITE, candidate: Object.freeze(releaseIdentity(plan.candidate)),
    prior: Object.freeze(releaseIdentity(plan.prior)), recovery: Object.freeze(releaseIdentity(plan.recovery)) });
}

export function validateSupportSchemaRecoveryBackupReceipt(receipt, plan, now = Date.now()) {
  validateSupportSchemaRecoveryPlan(plan, now);
  requireThat(record(receipt) && receipt.version === 1 && receipt.purpose === "SUPPORT_PRODUCTION_PREACTIVATION_BACKUP" &&
    receipt.allSnapshotIntegrityVerified === true && receipt.allSourcesUnchangedAtReadback === true &&
    receipt.servicesChanged === 0 && receipt.nativeWrites === 0 && receipt.ownerDatabaseOpened === false &&
    receipt.credentialsOutput === false && receipt.databaseRestorePerformed === false &&
    Array.isArray(receipt.databases) && receipt.databases.length === 3, "SCHEMA_RECOVERY_BACKUP_RECEIPT_INVALID");
  const captured = Date.parse(receipt.capturedAt), completed = Date.parse(receipt.completedAt);
  requireThat(Number.isFinite(captured) && Number.isFinite(completed) && captured <= completed &&
    completed <= now && now - captured <= 86400000, "SCHEMA_RECOVERY_BACKUP_STALE");
  for (const name of ["candidate", "prior"]) {
    const value = receipt[name], expected = plan[name];
    requireThat(record(value) && value.sourceRevision === expected.sourceRevision &&
      Number(value.buildId) === expected.buildId &&
      value.artifactDigest === expected.artifactDigest,
      "SCHEMA_RECOVERY_BACKUP_RELEASE_MISMATCH");
  }
  const rows = new Map();
  for (const row of receipt.databases) {
    requireThat(record(row) && ROLES.includes(row.role) && !rows.has(row.role) && row.sourcePath === LIVE[row.role] &&
      row.backupPath === backupPath(row.role) && originalIdentity(row.sourceIdentity) &&
      digest(row.backupSha256) && Number.isSafeInteger(row.backupBytes) && row.backupBytes > 0 && row.backupBytes <= MAX_DB &&
      row.integrityCheck === "ok" && row.sourceUnchangedAtReadback === true &&
      record(row.snapshot) && digest(row.snapshot.schemaSha256) && digest(row.snapshot.digest) &&
      record(row.snapshot.tables), "SCHEMA_RECOVERY_BACKUP_SCOPE_INVALID");
    rows.set(row.role, row);
  }
  return Object.freeze(Object.fromEntries(ROLES.map(role => [role, Object.freeze(clone(rows.get(role)))])));
}

function pathWithoutSymlinks(path) {
  requireThat(typeof path === "string" && isAbsolute(path) && resolve(path) === path, "SCHEMA_RECOVERY_PATH_INVALID");
  for (let current = path; ; current = dirname(current)) {
    if (existsSync(current)) requireThat(!lstatSync(current).isSymbolicLink() && realpathSync(current) === current,
      "SCHEMA_RECOVERY_SYMLINK_FORBIDDEN");
    if (dirname(current) === current) break;
  }
}
function fileState(path, { uid = null, mode = null, max = MAX_DB, min = 1 } = {}) {
  pathWithoutSymlinks(path);
  const stat = lstatSync(path);
  requireThat(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 &&
    stat.size >= min && stat.size <= max && (uid === null || stat.uid === uid) &&
    (mode === null ? (stat.mode & 0o022) === 0 : (stat.mode & 0o777) === mode),
    "SCHEMA_RECOVERY_FILE_CUSTODY_INVALID");
  return { path, ...backupIdentity(stat), mode: stat.mode & 0o777, bytes: stat.size,
    mtimeMs: stat.mtimeMs, sha256: sha(readFileSync(path)) };
}
function sealedJson(path, expectedHash, max = MAX_JSON) {
  const state = fileState(path, { uid: 0, max });
  requireThat((state.mode & 0o077) === 0 && (!expectedHash || state.sha256 === expectedHash),
    "SCHEMA_RECOVERY_SEALED_INPUT_CHANGED");
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path))); }
  catch { fail("SCHEMA_RECOVERY_JSON_INVALID"); }
  return { value, state };
}
function verifyTreeCustody(root, count = { value: 0 }) {
  pathWithoutSymlinks(root);
  const stat = lstatSync(root);
  requireThat(stat.isDirectory() && stat.uid === 0 && (stat.mode & 0o022) === 0, "SCHEMA_RECOVERY_ARTIFACT_CUSTODY_INVALID");
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    requireThat(++count.value <= 20000 && !entry.isSymbolicLink(), "SCHEMA_RECOVERY_ARTIFACT_BOUND_EXCEEDED");
    const path = join(root, entry.name);
    if (entry.isDirectory()) verifyTreeCustody(path, count);
    else fileState(path, { uid: 0, max: 32 * 1024 * 1024, min: 0 });
  }
}
async function artifactModules(identity, kind, verifySupportCandidate) {
  const root = releaseRoot(identity);
  verifyTreeCustody(root);
  const manifest = sealedArtifactManifest(root, identity);
  const verified = verifySupportCandidate(root);
  requireThat(verified.verified === true && verified.sourceCommit === identity.sourceRevision &&
    Number(verified.buildId) === identity.buildId && verified.contentDigest === identity.artifactDigest,
    "SCHEMA_RECOVERY_ARTIFACT_IDENTITY_MISMATCH");
  const required = ["server/support-client-intake.js", "server/support-work-items.js",
    ...(kind === "candidate" ? ["scripts/support-v2-migration.mjs", "server/support-task-status.js"] : [])];
  const code = {};
  for (const path of required) {
    const entry = manifest.files.find(row => row.path === path);
    requireThat(entry?.origin === "git:" + identity.sourceRevision && digest(entry.sha256),
      "SCHEMA_RECOVERY_FACTORY_SOURCE_UNVERIFIED");
    const state = fileState(join(root, path), { uid: 0, max: 1024 * 1024 });
    requireThat(state.sha256 === entry.sha256, "SCHEMA_RECOVERY_FACTORY_SOURCE_UNVERIFIED");
    code[path] = state.sha256;
  }
  const intake = await import(pathToFileURL(join(root, "server/support-client-intake.js")).href);
  requireThat(typeof intake.createClientIntakeWorkflow === "function", "SCHEMA_RECOVERY_FACTORY_MISSING");
  const migration = kind === "candidate" ? await import(pathToFileURL(join(root, "scripts/support-v2-migration.mjs")).href) : null;
  if (migration) requireThat(["rehearseCandidateMigration", "captureCandidateSnapshot", "compareCandidatePreservation",
    "validateClientIntakeRecoveryReceipt"].every(name => typeof migration[name] === "function"), "SCHEMA_RECOVERY_VALIDATOR_MISSING");
  return { root, identity: releaseIdentity(identity), manifestSha256: identity.manifestSha256,
    factorySourceHashes: code, factory: intake.createClientIntakeWorkflow, migration };
}
async function verifiedCandidateVerifier(identity) {
  const root = releaseRoot(identity);
  verifyTreeCustody(root);
  const manifest = sealedArtifactManifest(root, identity);
  requireThat(manifest.sourceCommit === identity.sourceRevision && Number(manifest.buildId) === identity.buildId &&
    Array.isArray(manifest.files) && manifest.files.length > 0 && manifest.files.length <= 10000 &&
    sha(JSON.stringify(manifest.files)) === identity.artifactDigest && manifest.contentDigest === identity.artifactDigest,
    "SCHEMA_RECOVERY_VERIFIER_MANIFEST_UNVERIFIED");
  const matches = manifest.files.filter(row => row.path === "scripts/package-support-candidate.mjs");
  requireThat(matches.length === 1 && matches[0].origin === "git:" + identity.sourceRevision && digest(matches[0].sha256),
    "SCHEMA_RECOVERY_VERIFIER_SOURCE_UNVERIFIED");
  const path = join(root, matches[0].path), state = fileState(path, { uid: 0, max: 1024 * 1024 });
  requireThat(state.sha256 === matches[0].sha256, "SCHEMA_RECOVERY_VERIFIER_SOURCE_UNVERIFIED");
  const module = await import(pathToFileURL(path).href);
  requireThat(typeof module.verifySupportCandidate === "function", "SCHEMA_RECOVERY_VERIFIER_MISSING");
  return { verify: module.verifySupportCandidate, sha256: state.sha256 };
}
function sealedArtifactManifest(root, identity) {
  const state = fileState(join(root, "support-candidate-manifest.json"), { uid: 0, max: MAX_JSON });
  requireThat(state.sha256 === identity.manifestSha256, "SCHEMA_RECOVERY_ARTIFACT_MANIFEST_CHANGED");
  return JSON.parse(readFileSync(state.path, "utf8"));
}
function openReadonly(path) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000;");
  return db;
}
function quickCheck(db) {
  const rows = db.prepare("PRAGMA quick_check").all();
  requireThat(rows.length === 1 && Object.values(rows[0])[0] === "ok", "SCHEMA_RECOVERY_INTEGRITY_FAILED");
}
/** Hash-only snapshot for generic portal/auth and timelog schemas. */
export function captureOfflineDatabaseSnapshot(db) {
  quickCheck(db);
  const objects = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all();
  const definitions = objects.filter(row => row.type === "table");
  requireThat(definitions.length <= 256 && !definitions.some(row => /^CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql || "")),
    "SCHEMA_RECOVERY_UNSUPPORTED_DATABASE");
  const tables = {}; let totalRows = 0, totalBytes = 0;
  for (const table of definitions) {
    const columns = db.prepare("PRAGMA table_info(" + quoted(table.name) + ")").all().map(row => row.name);
    const statement = db.prepare("SELECT * FROM " + quoted(table.name)); statement.setReadBigInts(true);
    const hashes = [];
    for (const row of statement.iterate()) {
      requireThat(++totalRows <= MAX_ROWS, "SCHEMA_RECOVERY_DATABASE_BOUND_EXCEEDED");
      const encoded = JSON.stringify(canonical(columns.map(key => row[key])));
      totalBytes += Buffer.byteLength(encoded);
      requireThat(totalBytes <= 32 * 1024 * 1024, "SCHEMA_RECOVERY_DATABASE_BOUND_EXCEEDED");
      hashes.push(sha(encoded));
    }
    tables[table.name] = { columns, count: hashes.length, rowDigest: hashValue(hashes.sort()) };
  }
  return { schemaDigest: hashValue(objects), tables, dataDigest: hashValue(tables), integrityVerified: true };
}
const readonlySnapshot = (path, fn) => {
  const db = openReadonly(path);
  try { db.exec("BEGIN"); const value = fn(db); db.exec("COMMIT"); return value; }
  finally { db.close(); }
};
const receiptMetadata = db => {
  const columns = db.prepare("PRAGMA table_info(support_client_intake_files)").all().map(row => row.name).filter(name => name !== "content_base64");
  requireThat(columns.length > 0, "SCHEMA_RECOVERY_INTAKE_FILES_MISSING");
  const statement = db.prepare("SELECT " + columns.map(quoted).join(",") + " FROM support_client_intake_files");
  statement.setReadBigInts(true);
  const hashes = []; let bytes = 0;
  for (const row of statement.iterate()) {
    const encoded = JSON.stringify(canonical(columns.map(key => row[key])));
    bytes += Buffer.byteLength(encoded);
    requireThat(hashes.length < MAX_ROWS && bytes <= 32 * 1024 * 1024, "SCHEMA_RECOVERY_DATABASE_BOUND_EXCEEDED");
    hashes.push(sha(encoded));
  }
  return hashValue({ columns, hashes: hashes.sort() });
};
async function cloneDatabase(source, target) {
  requireThat(!existsSync(target), "SCHEMA_RECOVERY_OUTPUT_ALREADY_EXISTS");
  const db = openReadonly(source);
  try { await backup(db, target); } finally { db.close(); }
  chmodSync(target, 0o600);
}
function writeEvidence(path, value) {
  requireThat(!existsSync(path), "SCHEMA_RECOVERY_OUTPUT_ALREADY_EXISTS");
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + "\n");
  requireThat(bytes.length <= MAX_JSON, "SCHEMA_RECOVERY_EVIDENCE_BOUND_EXCEEDED");
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  return { path, bytes: bytes.length, sha256: sha(bytes) };
}

/**
 * Offline clone engine. No production path is accepted; each input must be an
 * independent regular backup beside the NEW output directory. Artifact
 * functions are supplied only after CLI manifest verification (or synthetic
 * Azure fixtures). Source backups are only read as file bytes, never opened by SQLite.
 */
export async function rehearseOfflineSupportSchemaRecovery({ backups, outputRoot, erpSite, reviewId, reviewedBy,
  candidate, prior, recovery } = {}) {
  requireThat(erpSite === SITE && id(reviewId) && id(reviewedBy) && record(backups) &&
    exactKeys(backups, ROLES) && [candidate, prior, recovery].every(value => record(value) && typeof value.factory === "function") &&
    candidate.migration && typeof candidate.migration.rehearseCandidateMigration === "function" &&
    new Set(ROLES.map(role => backups[role]?.path)).size === 3,
    "SCHEMA_RECOVERY_RUN_SCOPE_INVALID");
  pathWithoutSymlinks(outputRoot);
  requireThat(!existsSync(outputRoot) && !outputRoot.startsWith("/var/lib/") &&
    !outputRoot.startsWith("/opt/abit-support/releases/") && !outputRoot.startsWith("/opt/abit-support/configuration/") &&
    dirname(outputRoot) !== "/" && ROLES.every(role => dirname(backups[role].path) === dirname(outputRoot) &&
      !Object.values(LIVE).includes(backups[role].path)), "SCHEMA_RECOVERY_OFFLINE_PATH_REQUIRED");
  const original = {};
  for (const role of ROLES) {
    original[role] = fileState(backups[role].path);
    requireThat(original[role].sha256 === backups[role].sha256 && original[role].bytes === backups[role].bytes,
      "SCHEMA_RECOVERY_BACKUP_CHANGED");
  }
  mkdirSync(outputRoot, { mode: 0o700 });
  const inputs = {};
  for (const role of ROLES) {
    inputs[role] = join(outputRoot, role + "-offline-input.sqlite");
    copyFileSync(backups[role].path, inputs[role], constants.COPYFILE_EXCL); chmodSync(inputs[role], 0o600);
    requireThat(sha(readFileSync(inputs[role])) === original[role].sha256, "SCHEMA_RECOVERY_COPY_CHANGED");
    // Bound every store before the packaged snapshot materializes rows in memory.
    readonlySnapshot(inputs[role], captureOfflineDatabaseSnapshot);
  }
  let nativeOperations = 0;
  const noProvider = () => { nativeOperations++; fail("SCHEMA_RECOVERY_NATIVE_OPERATION_FORBIDDEN"); };
  const providers = new Proxy({}, { get: () => noProvider });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = noProvider;
  try {
    const untouched = Object.fromEntries(["portal", "timelog"].map(role =>
      [role, readonlySnapshot(inputs[role], captureOfflineDatabaseSnapshot)]));
    const beforeFileReceipts = readonlySnapshot(inputs.sessions, receiptMetadata);
    const migration = await candidate.migration.rehearseCandidateMigration({
      sourcePath: inputs.sessions, outputDirectory: join(outputRoot, "candidate-migration"),
      // DEV describes only this isolated executable rehearsal. The source is a
      // newly created offline input; the original production paths are never opened.
      manifest: { version: 1, environment: "DEV", engine: "sqlite", role: "SUPPORT", erpSite, reviewId, reviewedBy,
        candidate: candidate.identity },
    });
    requireThat(migration.verified === true && migration.originalOpenedReadOnly === true &&
      migration.originalUnchanged === true && migration.replayIdempotent === true && migration.restoreExact === true &&
      migration.nativeOperations === 0 && migration.runtimeChanges === 0 && migration.readyForCutover === false &&
      migration.before?.clientIntakeRetention?.version === 1 && migration.after?.clientIntakeRetention?.version === 2,
      "SCHEMA_RECOVERY_CANDIDATE_MIGRATION_FAILED");
    const before = migration.before, atMs = before.atMs;
    const baselineColumns = Object.fromEntries(before.tables.map(row => [row.name, row.columns]));
    const snapshot = db => { quickCheck(db); return candidate.migration.captureCandidateSnapshot(db,
      { erpSite, atMs, baselineColumns, maxRows: MAX_ROWS }); };
    const after = readonlySnapshot(migration.paths.candidate, snapshot);
    requireThat(same(after, migration.after) && candidate.migration.compareCandidatePreservation(before, after).preserved === true,
      "SCHEMA_RECOVERY_CANDIDATE_PRESERVATION_FAILED");
    const invoke = (factory, path, expectRefusal = false) => {
      const db = new DatabaseSync(path, { allowExtension: false }); let refusal = null, instance = null;
      try {
        try { instance = factory({ db, erpSite, providers, clock: () => atMs }); }
        catch (error) { refusal = error; }
        if (expectRefusal) requireThat(refusal?.status === 503 &&
          refusal.message === "Unsupported Client intake schema; reviewed migration required.",
          "SCHEMA_RECOVERY_PRIOR_REFUSAL_UNVERIFIED");
        else {
          requireThat(refusal === null && instance?.schemaVersion === 2, "SCHEMA_RECOVERY_REOPEN_FAILED");
        }
        return { snapshot: snapshot(db), fileReceipts: receiptMetadata(db),
          refusal: refusal ? { status: 503, code: "SCHEMA1_SOURCE_REFUSED_SCHEMA2" } : null };
      } finally { db.close(); }
    };
    const reopened = invoke(candidate.factory, migration.paths.candidate).snapshot;
    requireThat(same(reopened, after), "SCHEMA_RECOVERY_CANDIDATE_REOPEN_CHANGED");
    const priorPath = join(outputRoot, "prior-refusal.sqlite");
    await cloneDatabase(migration.paths.candidate, priorPath);
    const rejected = invoke(prior.factory, priorPath, true);
    requireThat(same(rejected.snapshot, after), "SCHEMA_RECOVERY_PRIOR_REFUSAL_CHANGED");
    const recoveryPath = join(outputRoot, "recovery-reopen.sqlite");
    await cloneDatabase(migration.paths.candidate, recoveryPath);
    const recovered = invoke(recovery.factory, recoveryPath);
    requireThat(same(recovered.snapshot, after), "SCHEMA_RECOVERY_RECOVERY_REOPEN_CHANGED");
    const afterFileReceipts = readonlySnapshot(migration.paths.candidate, receiptMetadata);
    requireThat(beforeFileReceipts === afterFileReceipts && rejected.fileReceipts === afterFileReceipts &&
      recovered.fileReceipts === afterFileReceipts, "SCHEMA_RECOVERY_NATIVE_FILE_RECEIPTS_CHANGED");
    for (const role of ["portal", "timelog"]) requireThat(same(untouched[role],
      readonlySnapshot(inputs[role], captureOfflineDatabaseSnapshot)), "SCHEMA_RECOVERY_UNRELATED_STORE_CHANGED");
    requireThat(nativeOperations === 0, "SCHEMA_RECOVERY_NATIVE_OPERATION_FORBIDDEN");
    const sourceBackups = {};
    for (const role of ROLES) {
      const current = fileState(backups[role].path);
      requireThat(same(current, original[role]), "SCHEMA_RECOVERY_BACKUP_CHANGED");
      sourceBackups[role] = { ...current, unchanged: true };
    }
    return { verified: true, erpSite, atMs, before, after, reopened, recovery: recovered.snapshot,
      priorReopen: { compatible: false, refusedWithoutChange: true }, sourceUnchanged: true,
      integrityVerified: true, nativeOperations: 0, runtimeChanges: 0, ownerDatabaseOpened: false,
      databaseRestorePerformed: false, nativeFileReceiptsPreserved: true, nativeFileReceiptDigest: afterFileReceipts,
      sourceBackups, untouchedStores: untouched, offlineRoot: outputRoot,
      candidateRehearsalReport: { path: migration.paths.report, sha256: sha(readFileSync(migration.paths.report)) },
      paths: { candidate: migration.paths.candidate, priorRefusal: priorPath, recovery: recoveryPath } };
  } finally { globalThis.fetch = originalFetch; }
}

/** Publish only bounded public metadata, independent of the service's private umask. */
export function publishSupportSchemaRecoveryResult(path, summary) {
  pathWithoutSymlinks(path);
  requireThat(record(summary), "SCHEMA_RECOVERY_PUBLIC_RESULT_INVALID");
  const bytes = Buffer.from(JSON.stringify(summary, null, 2) + "\n");
  requireThat(bytes.length <= 65536, "SCHEMA_RECOVERY_PUBLIC_RESULT_BOUND_EXCEEDED");
  const descriptor = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(descriptor, bytes);
    // Creation modes are masked by systemd UMask=0077. Set the reviewed public
    // mode explicitly on this exclusively-created descriptor, never another file.
    fchmodSync(descriptor, 0o644);
    fsyncSync(descriptor);
    const stat = fstatSync(descriptor);
    requireThat(stat.isFile() && stat.nlink === 1 && stat.size === bytes.length && (stat.mode & 0o777) === 0o644,
      "SCHEMA_RECOVERY_PUBLIC_RESULT_MODE_INVALID");
    return Object.freeze({ bytes: bytes.length, sha256: sha(bytes) });
  } finally { closeSync(descriptor); }
}

export function parseSupportSchemaRecoveryArguments(args) {
  requireThat(Array.isArray(args) && args.length === 4 && args[0] === "--plan" &&
    args[1] === SUPPORT_SCHEMA_RECOVERY_PATHS.plan && args[2] === "--expected-plan-sha256" && digest(args[3]),
    "SCHEMA_RECOVERY_USAGE_INVALID");
  return Object.freeze({ planPath: args[1], expectedPlanSha256: args[3] });
}

async function main(planPath, expectedPlanSha256) {
  requireThat(process.platform === "linux" && process.getuid?.() === 0 && /^v24\./.test(process.version) &&
    resolve(process.argv[1] || "") === SUPPORT_SCHEMA_RECOVERY_PATHS.helper && planPath === SUPPORT_SCHEMA_RECOVERY_PATHS.plan, "SCHEMA_RECOVERY_FIXED_ROOT_ENTRY_REQUIRED");
  requireThat(digest(expectedPlanSha256), "SCHEMA_RECOVERY_EXPECTED_PLAN_REQUIRED");
  const loaded = sealedJson(planPath, expectedPlanSha256, 65536), plan = loaded.value;
  validateSupportSchemaRecoveryPlan(plan);
  const helper = fileState(SUPPORT_SCHEMA_RECOVERY_PATHS.helper, { uid: 0, max: 1024 * 1024 });
  requireThat(helper.sha256 === plan.helperSha256, "SCHEMA_RECOVERY_HELPER_CHANGED");
  const loadedBackup = sealedJson(SUPPORT_SCHEMA_RECOVERY_PATHS.backupReceipt, plan.backupReceiptSha256);
  const receipt = validateSupportSchemaRecoveryBackupReceipt(loadedBackup.value, plan);
  for (const path of [SUPPORT_SCHEMA_RECOVERY_PATHS.outputRoot, SUPPORT_SCHEMA_RECOVERY_PATHS.report,
    SUPPORT_SCHEMA_RECOVERY_PATHS.workflow, SUPPORT_SCHEMA_RECOVERY_PATHS.publicResult])
    requireThat(!existsSync(path), "SCHEMA_RECOVERY_OUTPUT_ALREADY_EXISTS");
  for (const parent of [EVIDENCE, dirname(SUPPORT_SCHEMA_RECOVERY_PATHS.helper), dirname(SUPPORT_SCHEMA_RECOVERY_PATHS.publicResult)]) {
    pathWithoutSymlinks(parent);
    const stat = lstatSync(parent);
    requireThat(stat.isDirectory() && stat.uid === 0 && (stat.mode & 0o022) === 0, "SCHEMA_RECOVERY_DIRECTORY_CUSTODY_INVALID");
  }
  const backups = {};
  for (const role of ROLES) {
    const state = fileState(receipt[role].backupPath, { uid: 0, mode: 0o400 });
    requireThat(state.sha256 === receipt[role].backupSha256 && state.bytes === receipt[role].backupBytes,
      "SCHEMA_RECOVERY_BACKUP_CHANGED");
    backups[role] = { path: state.path, sha256: state.sha256, bytes: state.bytes };
  }
  const verifier = await verifiedCandidateVerifier(plan.candidate);
  const candidate = await artifactModules(plan.candidate, "candidate", verifier.verify);
  const prior = await artifactModules(plan.prior, "prior", verifier.verify);
  const recovery = await artifactModules(plan.recovery, "recovery", verifier.verify);
  const provenance = Object.fromEntries(Object.entries({ candidate, prior, recovery }).map(([name, value]) =>
    [name, { ...value.identity, manifestSha256: value.manifestSha256, factorySourceHashes: value.factorySourceHashes }]));
  let result;
  try {
    result = await rehearseOfflineSupportSchemaRecovery({ backups, outputRoot: SUPPORT_SCHEMA_RECOVERY_PATHS.outputRoot,
      erpSite: SITE, reviewId: plan.reviewId, reviewedBy: plan.reviewedBy, candidate, prior, recovery });
    validateSupportSchemaRecoveryPlan(plan);
    requireThat(sealedJson(planPath, loaded.state.sha256, 65536).state.sha256 === loaded.state.sha256 &&
      sealedJson(SUPPORT_SCHEMA_RECOVERY_PATHS.backupReceipt, plan.backupReceiptSha256).state.sha256 === loadedBackup.state.sha256,
      "SCHEMA_RECOVERY_SEALED_INPUT_CHANGED");
    for (const item of [candidate, prior, recovery]) {
      const verified = verifier.verify(item.root);
      requireThat(verified.sourceCommit === item.identity.sourceRevision && Number(verified.buildId) === item.identity.buildId &&
        verified.contentDigest === item.identity.artifactDigest, "SCHEMA_RECOVERY_ARTIFACT_CHANGED");
    }
    for (const role of ROLES) requireThat(same(fileState(backups[role].path, { uid: 0, mode: 0o400 }),
      Object.fromEntries(Object.entries(result.sourceBackups[role]).filter(([key]) => key !== "unchanged"))),
      "SCHEMA_RECOVERY_BACKUP_CHANGED");
    const workflow = { version: 1, purpose: "SUPPORT_WORKFLOW_SCHEMA_REHEARSAL", operation: "UPGRADE",
      verified: true, erpSite: SITE, store: "SUPPORT_SESSION_DB", atMs: result.atMs,
      source: { identity: receipt.sessions.sourceIdentity, backupSha256: receipt.sessions.backupSha256 },
      prior: prior.identity, candidate: candidate.identity, recoveryArtifact: recovery.identity,
      before: result.before, after: result.after, reopened: result.reopened, recovery: result.recovery,
      priorReopen: result.priorReopen, sourceUnchanged: true, integrityVerified: true, nativeOperations: 0,
      runtimeChanges: 0, backupReceiptSha256: plan.backupReceiptSha256, planSha256: loaded.state.sha256,
      helperSha256: helper.sha256, verifierSha256: verifier.sha256, artifactProvenance: provenance, nativeFileReceiptsPreserved: true };
    const workflowFile = writeEvidence(SUPPORT_SCHEMA_RECOVERY_PATHS.workflow, workflow);
    const report = { version: 1, purpose: "SUPPORT_SCHEMA_RECOVERY_REHEARSAL", boundary: "OFFLINE_SEALED_BACKUPS",
      verified: true, productionActivationReady: false, capturedAt: new Date().toISOString(),
      planSha256: loaded.state.sha256, helperSha256: helper.sha256, backupReceiptSha256: plan.backupReceiptSha256,
      ...result, workflowEvidence: workflowFile, artifactProvenance: provenance,
      clientIntakeSchemaEvidence: { schema: "support_client_intake", store: "SUPPORT_SESSION_DB",
        candidate: candidate.identity, prior: { sourceRevision: prior.identity.sourceRevision, buildId: prior.identity.buildId },
        beforeVersion: 1, afterVersion: 2, candidateReopenVerified: true, priorSourceReopenCompatible: false,
        priorRefusalPreservesState: true, automaticDatabaseRestore: false, automaticPriorRestart: false,
        rehearsalEvidenceSha256: workflowFile.sha256, recoveryArtifact: { ...recovery.identity,
          supportedSchemaVersions: [2], reopenVerified: true, testEvidenceSha256: workflowFile.sha256 },
        approvalRequired: true } };
    const saved = writeEvidence(SUPPORT_SCHEMA_RECOVERY_PATHS.report, report);
    const publicSummary = { version: 1, purpose: report.purpose, verified: true, boundary: report.boundary,
      sourceRevision: plan.candidate.sourceRevision, buildId: plan.candidate.buildId, artifactDigest: plan.candidate.artifactDigest,
      privatePlanSha256: loaded.state.sha256, receiptPath: saved.path, receiptSha256: saved.sha256,
      rehearsalSha256: saved.sha256, workflowMigrationEvidencePath: workflowFile.path,
      workflowMigrationEvidenceSha256: workflowFile.sha256, nativeWrites: 0, servicesChanged: 0,
      originalBackupsUnchanged: true, ownerDatabaseOpened: false, productionActivationReady: false };
    pathWithoutSymlinks(dirname(SUPPORT_SCHEMA_RECOVERY_PATHS.publicResult));
    const publicDirectory = lstatSync(dirname(SUPPORT_SCHEMA_RECOVERY_PATHS.publicResult));
    requireThat(publicDirectory.isDirectory() && publicDirectory.uid === 0 && (publicDirectory.mode & 0o022) === 0,
      "SCHEMA_RECOVERY_PUBLIC_RESULT_CUSTODY_INVALID");
    publishSupportSchemaRecoveryResult(SUPPORT_SCHEMA_RECOVERY_PATHS.publicResult, publicSummary);
    process.stdout.write(JSON.stringify(publicSummary) + "\n");
  } catch (error) {
    if (!existsSync(SUPPORT_SCHEMA_RECOVERY_PATHS.report)) writeEvidence(SUPPORT_SCHEMA_RECOVERY_PATHS.report, {
      version: 1, purpose: "SUPPORT_SCHEMA_RECOVERY_REHEARSAL", boundary: "OFFLINE_SEALED_BACKUPS", verified: false,
      productionActivationReady: false, errorCode: safeCode(error), planSha256: loaded.state.sha256,
      backupReceiptSha256: plan.backupReceiptSha256, helperSha256: helper.sha256, artifactProvenance: provenance });
    throw error;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  Promise.resolve().then(() => {
    const { planPath, expectedPlanSha256 } = parseSupportSchemaRecoveryArguments(args);
    return main(planPath, expectedPlanSha256);
  }).catch(error => { process.stderr.write(safeCode(error) + "\n"); process.exitCode = 1; });
}
