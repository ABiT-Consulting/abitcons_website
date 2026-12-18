import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createClientIntakeWorkflow, CLIENT_INTAKE_FILE_GUARDS } from "../server/support-client-intake.js";
import { createSupportTaskStatusWorkflow } from "../server/support-task-status.js";
import * as migration from "../scripts/support-v2-migration.mjs";
import { SUPPORT_SCHEMA_RECOVERY_PATHS, SUPPORT_SCHEMA_RECOVERY_RELEASES,
  validateSupportSchemaRecoveryPlan, validateSupportSchemaRecoveryBackupReceipt, parseSupportSchemaRecoveryArguments,
  captureOfflineDatabaseSnapshot, rehearseOfflineSupportSchemaRecovery, publishSupportSchemaRecoveryResult } from "../scripts/support-schema-recovery-rehearsal.mjs";

const SITE = "https://erp.abit.ai", AT = Date.UTC(2026, 11, 5, 10), HASH = "d".repeat(64);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const pins = {
  prior: "dcee714489a87ede56a8e6adc35009e0f58b5400c82092f35b54a9591a767919",
  recovery: "f74a301a689d52bfe06198e7421092fa1015cf920946a38e97b4d09df09c8fcf",
};
const plan = () => ({ version: 1, purpose: "SUPPORT_OFFLINE_SCHEMA_RECOVERY_REHEARSAL", reviewed: true,
  reviewId: "synthetic-offline-schema-review", reviewedBy: "synthetic-reviewer", erpSite: SITE,
  preparedAt: new Date(AT - 1000).toISOString(), expiresAt: new Date(AT + 3600000).toISOString(),
  helperSha256: HASH, backupReceiptSha256: HASH,
  ...Object.fromEntries(Object.entries(SUPPORT_SCHEMA_RECOVERY_RELEASES).map(([name, value]) =>
    [name, { ...value, artifactDigest: HASH, manifestSha256: HASH }])) });
function backupReceipt() {
  return { version: 1, purpose: "SUPPORT_PRODUCTION_PREACTIVATION_BACKUP", capturedAt: new Date(AT - 2000).toISOString(),
    completedAt: new Date(AT - 1000).toISOString(), candidate: plan().candidate, prior: plan().prior,
    allSnapshotIntegrityVerified: true, allSourcesUnchangedAtReadback: true,
    servicesChanged: 0, nativeWrites: 0, ownerDatabaseOpened: false, credentialsOutput: false, databaseRestorePerformed: false,
    databases: ["sessions", "portal", "timelog"].map((role, index) => ({
      role, sourcePath: role === "timelog" ? "/var/lib/abit-support-time/timelog.sqlite" : "/var/lib/abit-support/" + role + ".sqlite",
      sourceIdentity: { device: "1", inode: String(100 + index), uid: 999 },
      backupPath: "/opt/abit-support/evidence/support-preactivation-11003-93cac57f-" + role + ".sqlite",
      backupSha256: HASH, backupBytes: 4096, integrityCheck: "ok", snapshot: { schemaSha256: HASH, tables: {}, digest: HASH },
      sourceUnchangedAtReadback: true,
    })) };
}

test("offline rehearsal plan admits only exact 11003 candidate, 10976 prior and 10999 recovery within a bounded review", () => {
  const value = plan(), original = structuredClone(value);
  const result = validateSupportSchemaRecoveryPlan(value, AT);
  assert.equal(result.candidate.buildId, 11003); assert.equal(result.recovery.buildId, 10999);
  assert.deepEqual(value, original); assert.ok(Object.isFrozen(result));
  for (const edit of [
    value => { value.reviewed = false; }, value => { value.purpose = "SUPPORT_LIVE_MIGRATION"; },
    value => { value.candidate.sourceRevision = "a".repeat(40); }, value => { value.recovery.buildId = 10976; },
    value => { value.prior.artifactDigest = "unbound"; }, value => { value.erpSite = "https://foreign.test"; },
    value => { value.preparedAt = new Date(AT + 1).toISOString(); }, value => { value.expiresAt = new Date(AT).toISOString(); },
    value => { value.expiresAt = new Date(AT + 86400001).toISOString(); }, value => { value.allowLiveWrites = true; },
  ]) { const bad = plan(); edit(bad); assert.throws(() => validateSupportSchemaRecoveryPlan(bad, AT)); }
  assert.ok(SUPPORT_SCHEMA_RECOVERY_PATHS.plan.endsWith("support-schema-recovery-plan-11003-93cac57f.json"));
});

test("CLI requires the exact plan and independently supplied digest before any initialization", () => {
  const good = ["--plan", SUPPORT_SCHEMA_RECOVERY_PATHS.plan, "--expected-plan-sha256", HASH];
  assert.deepEqual(parseSupportSchemaRecoveryArguments(good), { planPath: SUPPORT_SCHEMA_RECOVERY_PATHS.plan, expectedPlanSha256: HASH });
  for (const bad of [good.slice(0, 2), [...good, "--force"],
    ["--plan", "/tmp/unreviewed-plan.json", "--expected-plan-sha256", HASH],
    ["--expected-plan-sha256", HASH, "--plan", SUPPORT_SCHEMA_RECOVERY_PATHS.plan],
    ["--plan", SUPPORT_SCHEMA_RECOVERY_PATHS.plan, "--expected-plan-sha256", HASH.toUpperCase()],
    ["--plan", SUPPORT_SCHEMA_RECOVERY_PATHS.plan, "--expected-plan-sha256", ""],
    ["--plan", SUPPORT_SCHEMA_RECOVERY_PATHS.plan, "--plan", SUPPORT_SCHEMA_RECOVERY_PATHS.plan],
    null, { length: 4 }]) assert.throws(() => parseSupportSchemaRecoveryArguments(bad), { code: "SCHEMA_RECOVERY_USAGE_INVALID" });
});

test("immutable backup receipt binds exact roles, original identities and offline copies without creating authority", () => {
  const value = backupReceipt(), original = structuredClone(value);
  const result = validateSupportSchemaRecoveryBackupReceipt(value, plan(), AT);
  assert.deepEqual(Object.keys(result), ["sessions", "portal", "timelog"]);
  assert.deepEqual(value, original);
  for (const edit of [
    value => { value.ownerDatabaseOpened = true; }, value => { value.servicesChanged = 1; },
    value => { value.nativeWrites = 1; }, value => { value.databaseRestorePerformed = true; },
    value => { value.databases[0].backupPath = value.databases[0].sourcePath; },
    value => { value.databases[0].sourceIdentity.uid = 0; },
    value => { value.databases[0].sourcePath = "/var/lib/abit-support-time/owner.sqlite"; },
    value => { value.databases[1].role = "sessions"; },
    value => { value.databases[0].sourceUnchangedAtReadback = false; },
    value => { value.databases[0].integrityCheck = "failed"; },
    value => { value.databases[0].backupBytes = 129 * 1024 * 1024; },
    value => { value.candidate.buildId = 11004; },
    value => { delete value.candidate.artifactDigest; },
    value => { value.prior.artifactDigest = "a".repeat(64); },
    value => { value.capturedAt = new Date(AT - 86400001).toISOString(); },
  ]) { const bad = backupReceipt(); edit(bad); assert.throws(() => validateSupportSchemaRecoveryBackupReceipt(bad, plan(), AT)); }
});

async function pinnedFactory(directory, name) {
  const revision = SUPPORT_SCHEMA_RECOVERY_RELEASES[name].sourceRevision;
  const source = execFileSync("git", ["show", revision + ":server/support-client-intake.js"],
    { cwd: new URL("..", import.meta.url), encoding: "utf8", maxBuffer: 262144 });
  assert.equal(sha(source), pins[name], "Use the exact sealed prior/recovery factory, never an imitation.");
  const path = join(directory, name + "-pinned-factory.mjs");
  writeFileSync(path, source.replace('"./support-work-items.js"',
    JSON.stringify(new URL("../server/support-work-items.js", import.meta.url).href)), { mode: 0o600 });
  return (await import(pathToFileURL(path).href)).createClientIntakeWorkflow;
}
async function fixture(t, { statusHistory = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "support-offline-schema-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const seedPath = join(directory, "seed.sqlite"), seed = new DatabaseSync(seedPath);
  seed.exec("CREATE TABLE preserved_history(id TEXT PRIMARY KEY,payload TEXT NOT NULL);");
  seed.prepare("INSERT INTO preserved_history VALUES(?,?)").run("history-1", "private-existing-history-fixture");
  seed.close();
  const identity = name => ({ ...SUPPORT_SCHEMA_RECOVERY_RELEASES[name], artifactDigest: HASH });
  const seeded = await migration.rehearseCandidateMigration({ sourcePath: seedPath, outputDirectory: join(directory, "seed"),
    manifest: { version: 1, environment: "DEV", engine: "sqlite", role: "SUPPORT", erpSite: SITE,
      reviewId: "synthetic-schema-fixture", reviewedBy: "synthetic-reviewer", candidate: identity("candidate") } });
  assert.equal(seeded.verified, true);
  const paths = Object.fromEntries(["sessions", "portal", "timelog"].map(role => [role, join(directory, role + "-backup.sqlite")]));
  copyFileSync(seeded.paths.candidate, paths.sessions);
  const db = new DatabaseSync(paths.sessions);
  db.exec("DROP TRIGGER support_client_file_identity_immutable; UPDATE support_client_intake_schema SET version=1;");
  db.exec(CLIENT_INTAKE_FILE_GUARDS[1]);
  for (const table of ["support_task_status_requests", "support_task_status_tasks", "support_task_status_audit"]) db.exec("DROP TABLE " + table);
  if (statusHistory) {
    const user = "synthetic-staff@offline.test", task = { erpSite: SITE, erpUser: user, taskId: "TASK-SYNTHETIC",
      projectId: "PROJECT-SYNTHETIC", company: "Company Synthetic", status: "Working", modified: "2026-12-05 09:00:00.000001" };
    const workflow = createSupportTaskStatusWorkflow({ db, erpSite: SITE, clock: () => AT, providers: {
      authorizeActor: async () => ({ erpSite: SITE, erpUser: user, isSupportAdmin: true }),
      authorizeTask: async () => ({ ...task }), prepareChange: async () => {},
      dispatchChange: async (_ctx, op, { beforeDispatch }) => {
        beforeDispatch(); task.status = op.intent.status; task.modified = "2026-12-05 09:00:01.000001"; return { ...task };
      },
      readReceiptTask: async () => ({ ...task }), getTaskAccess: async () => "ALLOWED",
    } });
    const changed = await workflow.change({ erpSite: SITE, erpUser: user }, task.taskId, {
      requestId: "00000000-0000-4000-8000-000000000001", status: "Completed",
      expectedStatus: "Working", expectedModified: "2026-12-05 09:00:00.000001" });
    assert.equal(changed.receipt.state, "VERIFIED");
  }
  db.close();
  const portal = new DatabaseSync(paths.portal);
  portal.exec("CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,expires_at TEXT);");
  portal.prepare("INSERT INTO sessions VALUES(?,?,?)").run("private-auth-hash-fixture", "synthetic-user", "2027-01-01");
  portal.close();
  const timer = new DatabaseSync(paths.timelog);
  timer.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY,user TEXT,status TEXT,elapsed_ms INTEGER,timesheet TEXT);");
  timer.prepare("INSERT INTO sessions VALUES(?,?,?,?,?)").run("clock-1", "synthetic-user", "completed", 60000, "TS-SYNTHETIC");
  timer.close();
  const backups = {};
  for (const [role, path] of Object.entries(paths)) {
    chmodSync(path, 0o400); const bytes = readFileSync(path);
    backups[role] = { path, bytes: bytes.length, sha256: sha(bytes) };
  }
  const originalBackups = structuredClone(backups);
  const options = { backups, outputRoot: join(directory, "schema-recovery"), erpSite: SITE,
    reviewId: "synthetic-offline-schema", reviewedBy: "synthetic-reviewer",
    candidate: { factory: createClientIntakeWorkflow, migration, identity: identity("candidate") },
    prior: { factory: await pinnedFactory(directory, "prior"), identity: identity("prior") },
    recovery: { factory: await pinnedFactory(directory, "recovery"), identity: identity("recovery") } };
  return { directory, options, backups, paths,
    unchanged: () => { for (const row of Object.values(originalBackups)) assert.equal(sha(readFileSync(row.path)), row.sha256); } };
}

test("actual isolated migration, exact prior refusal and 10999 recovery preserve sealed backups and generic auth/time stores", async t => {
  const f = await fixture(t), originalFetch = globalThis.fetch;
  const result = await rehearseOfflineSupportSchemaRecovery(f.options);
  assert.equal(result.verified, true); assert.equal(result.before.clientIntakeRetention.version, 1);
  assert.equal(result.after.clientIntakeRetention.version, 2);
  assert.deepEqual(result.priorReopen, { compatible: false, refusedWithoutChange: true });
  for (const name of ["reopened", "recovery"]) assert.deepEqual(result[name], result.after);
  assert.equal(result.nativeOperations, 0); assert.equal(result.runtimeChanges, 0);
  assert.equal(result.ownerDatabaseOpened, false); assert.equal(result.databaseRestorePerformed, false);
  assert.equal(result.nativeFileReceiptsPreserved, true); assert.equal(globalThis.fetch, originalFetch);
  for (const name of ["support_task_status_requests", "support_task_status_tasks", "support_task_status_audit"]) {
    assert.equal(result.before.tables.some(row => row.name === name), false);
    assert.equal(result.after.tables.find(row => row.name === name).count, 0);
  }
  assert.equal(result.untouchedStores.portal.tables.sessions.count, 1);
  assert.equal(result.untouchedStores.timelog.tables.sessions.count, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-existing-history-fixture|private-auth-hash-fixture|TS-SYNTHETIC/);
  f.unchanged();
});

test("10999 recovery retains terminal status receipts, audit and generation history exactly", async t => {
  const f = await fixture(t, { statusHistory: true });
  const result = await rehearseOfflineSupportSchemaRecovery(f.options);
  for (const name of ["support_task_status_requests", "support_task_status_tasks", "support_task_status_audit"]) {
    const before = result.before.tables.find(row => row.name === name), after = result.recovery.tables.find(row => row.name === name);
    assert.ok(before.count > 0); assert.equal(after.rowDigest, before.rowDigest); assert.equal(after.count, before.count);
  }
  const db = new DatabaseSync(result.paths.recovery, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT state FROM support_task_status_requests").get().state, "VERIFIED");
    const fence = db.prepare("SELECT generation,active_actor,active_request FROM support_task_status_tasks").get();
    assert.equal(fence.generation, 2); assert.equal(fence.active_actor, null); assert.equal(fence.active_request, null);
  } finally { db.close(); }
  f.unchanged();
});

test("wrong refusal, prior partial changes and recovery changes never produce compatible-recovery proof", async t => {
  for (const mode of ["wrong-refusal", "prior-mutates", "recovery-mutates", "provider-called"]) await t.test(mode, async child => {
    const f = await fixture(child), actual = f.options.recovery.factory, originalFetch = globalThis.fetch;
    if (mode === "wrong-refusal") f.options.prior.factory = () => { throw Object.assign(new Error("Other initialization failure"), { status: 503 }); };
    if (mode === "prior-mutates") f.options.prior.factory = ({ db }) => {
      db.exec("UPDATE preserved_history SET payload='changed'");
      throw Object.assign(new Error("Unsupported Client intake schema; reviewed migration required."), { status: 503 });
    };
    if (mode === "recovery-mutates") f.options.recovery.factory = input => {
      const result = actual(input); input.db.exec("UPDATE preserved_history SET payload='changed'"); return result;
    };
    if (mode === "provider-called") f.options.recovery.factory = input => { input.providers.createTask(); return actual(input); };
    const expected = { "wrong-refusal": "SCHEMA_RECOVERY_PRIOR_REFUSAL_UNVERIFIED",
      "prior-mutates": "SCHEMA_RECOVERY_PRIOR_REFUSAL_CHANGED", "recovery-mutates": "SCHEMA_RECOVERY_RECOVERY_REOPEN_CHANGED",
      "provider-called": "SCHEMA_RECOVERY_REOPEN_FAILED" }[mode];
    await assert.rejects(rehearseOfflineSupportSchemaRecovery(f.options), { code: expected });
    assert.equal(globalThis.fetch, originalFetch); f.unchanged();
  });
});

test("changed backup bytes, symlink inputs, live path attempts and occupied output are refused before cloning", async t => {
  for (const mode of ["hash", "symlink", "live", "existing", "duplicate"]) await t.test(mode, async child => {
    const f = await fixture(child);
    if (mode === "hash") f.options.backups.sessions.sha256 = "a".repeat(64);
    if (mode === "symlink") {
      const path = join(f.directory, "linked-backup.sqlite"); symlinkSync(f.paths.sessions, path);
      f.options.backups.sessions = { ...f.backups.sessions, path };
    }
    if (mode === "live") f.options.outputRoot = "/var/lib/abit-support/unapproved-schema-rehearsal";
    if (mode === "existing") f.options.outputRoot = f.directory;
    if (mode === "duplicate") f.options.backups.portal = { ...f.backups.sessions };
    await assert.rejects(rehearseOfflineSupportSchemaRecovery(f.options));
    assert.equal(existsSync(join(f.directory, "schema-recovery")), false); f.unchanged();
  });
});

test("generic SQLite hash proof includes every row and schema while emitting no private payload", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,payload BLOB);");
    db.prepare("INSERT INTO sessions VALUES(?,?)").run("private-synthetic-token", Buffer.from("private-synthetic-bytes"));
    const before = captureOfflineDatabaseSnapshot(db);
    assert.equal(before.tables.sessions.count, 1);
    assert.doesNotMatch(JSON.stringify(before), /private-synthetic-token|private-synthetic-bytes/);
    db.prepare("UPDATE sessions SET payload=?").run(Buffer.from("different"));
    assert.notEqual(captureOfflineDatabaseSnapshot(db).dataDigest, before.dataDigest);
    db.exec("CREATE INDEX sessions_token ON sessions(token_hash)");
    assert.notEqual(captureOfflineDatabaseSnapshot(db).schemaDigest, before.schemaDigest);
  } finally { db.close(); }
});


test("public recovery metadata remains readable under systemd UMask0077 without overwriting an existing receipt", t => {
  const directory = mkdtempSync(join(tmpdir(), "support-public-recovery-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "schema-recovery-result.json");
  const summary = { version: 1, purpose: "SUPPORT_SCHEMA_RECOVERY_REHEARSAL", verified: true,
    sourceRevision: SUPPORT_SCHEMA_RECOVERY_RELEASES.candidate.sourceRevision, buildId: 11003,
    nativeWrites: 0, servicesChanged: 0, originalBackupsUnchanged: true, ownerDatabaseOpened: false };
  const expected = Buffer.from(JSON.stringify(summary, null, 2) + "\n");
  const previousUmask = process.umask(0o077);
  try {
    const result = publishSupportSchemaRecoveryResult(path, summary);
    assert.equal(lstatSync(path).mode & 0o777, 0o644);
    assert.deepEqual(readFileSync(path), expected);
    assert.deepEqual(result, { bytes: expected.length, sha256: sha(expected) });
    assert.throws(() => publishSupportSchemaRecoveryResult(path, { verified: false }), { code: "EEXIST" });
    assert.deepEqual(readFileSync(path), expected);
    const oversized = join(directory, "oversized.json");
    assert.throws(() => publishSupportSchemaRecoveryResult(oversized, { value: "x".repeat(65536) }),
      { code: "SCHEMA_RECOVERY_PUBLIC_RESULT_BOUND_EXCEEDED" });
    assert.equal(existsSync(oversized), false);
  } finally { process.umask(previousUmask); }
});
