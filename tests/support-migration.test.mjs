import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, lstatSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWorkItemRegistry } from '../server/support-work-items.js';
import { createApplicationRegistry } from '../server/support-applications.js';
import { createSupportEnrollmentStore } from '../server/support-enrollments.js';
import { createClientIntakeWorkflow, CLIENT_INTAKE_FILE_GUARDS } from '../server/support-client-intake.js';
import { TimeSessionStore } from '../server/vendor/devpulse/time-session-store.mjs';
import { SharedTimeService } from '../server/vendor/devpulse/shared-time.mjs';
import { captureCandidateSnapshot, compareCandidatePreservation, rehearseCandidateMigration,
  evaluateWriterHandoff, validateClientIntakeRecoveryReceipt } from '../scripts/support-v2-migration.mjs';

const SITE = 'https://migration-fixture.test';
const AT = Date.UTC(2026, 11, 2, 8, 0, 0);
const forbidden = () => { throw Error('No native operation is permitted in a migration rehearsal.'); };
const manifest = (extra = {}) => ({ version: 1, environment: 'DEV', engine: 'sqlite', role: 'SUPPORT',
  erpSite: SITE, reviewId: 'synthetic-review-v1', reviewedBy: 'synthetic-reviewer', ...extra });
const snapshot = (db, extra = {}) => captureCandidateSnapshot(db, { erpSite: SITE, atMs: AT, ...extra });
const columns = before => Object.fromEntries(before.tables.map(table => [table.name, table.columns]));
const temporary = async run => {
  const directory = mkdtempSync(join(tmpdir(), 'support-migration-'));
  try { return await run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
};
function supportFixture(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE preserved_history(id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL);');
  const insert = db.prepare('INSERT INTO preserved_history VALUES(?,?,?)');
  for (const kind of ['Task', 'Assignment', 'File', 'Comment', 'Draft', 'Submitted', 'Audit']) insert.run('existing-' + kind, kind, 'private-original-' + kind);
  const registry = createWorkItemRegistry({ db, erpSite: SITE });
  registry.importReviewedLegacy([{ erpTaskId: 'LEGACY-CLIENT-TASK', origin: 'LEGACY_REVIEWED', customerVisible: true }],
    { reviewId: 'legacy-visibility-fixture', reviewedBy: 'synthetic-reviewer' });
  registry.record({ erpTaskId: 'ERP-PRIVATE-IMPORT', origin: 'ERP_IMPORT' }, { actor: 'synthetic-reviewer', reason: 'Preserve default-private import' });
  createApplicationRegistry({ db, erpSite: SITE });
  createClientIntakeWorkflow({ db, erpSite: SITE, providers: { validate: forbidden, createTask: forbidden,
    verifyTask: forbidden, commitTicket: forbidden } });
  db.prepare('INSERT INTO support_client_tickets VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
    SITE, 'TICKET-EXISTING', 'request-existing', 'ERP-TASK-EXISTING', 'client@fixture.test', 'Client Company',
    'ERP Company', 'ERP-PROJECT', 'PENDING_REVIEW', 1, 'EVENT-EXISTING', AT - 100000);
  return db;
}
function timerFixture(path) {
  const store = new TimeSessionStore(path, { now: () => AT });
  new SharedTimeService({ store, timer: {}, list: forbidden, get: forbidden, erp: forbidden });
  const from = Date.UTC(2026, 11, 1, 19, 59, 30);
  store.db.prepare('INSERT INTO sessions(id,user,project,task,activity,description,status,started_ms,active_since_ms,elapsed_ms,ended_ms,timesheet,error_code,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('single-old', 'staff@fixture.test', 'PROJECT-1', 'TASK-1', 'Support', 'private historical description',
      'completed', from, null, 60000, from + 60000, 'TIMESHEET-EXISTING', null, from + 60000);
  store.db.prepare('INSERT INTO segments(session_id,from_ms,to_ms) VALUES(?,?,?)').run('single-old', from, from + 60000);
  const selected = [{ task: 'TASK-2', project: 'PROJECT-1', weight: 1 }, { task: 'TASK-3', project: 'PROJECT-1', weight: 1 },
    { task: 'TASK-4', project: 'PROJECT-1', weight: 1 }];
  store.db.prepare('INSERT INTO shared_sessions(id,user,tasks_json,activity,description,status,started_ms,active_since_ms,elapsed_ms,ended_ms,timesheet,allocation_json,error_code,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('shared-old', 'other@fixture.test', JSON.stringify(selected), 'Support', 'private shared description', 'paused',
      AT - 4000000, null, 3601000, null, null, null, null, AT - 399000);
  store.db.prepare('INSERT INTO shared_segments(session_id,from_ms,to_ms) VALUES(?,?,?)').run('shared-old', AT - 4000000, AT - 399000);
  store.db.prepare('INSERT INTO shared_manual_requests VALUES(?,?,?,?,?,?,?,?,?)').run('manual@fixture.test', 'manual-old', 'payload-hash',
    'completed', 'TIMESHEET-MANUAL', AT, JSON.stringify(selected.slice(0, 2)), AT - 120000, AT);
  return store;
}

test('W14 SELECT-only snapshot preserves full identity/history hashes and emits no row bodies', () => {
  const db = supportFixture(':memory:');
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
    const result = snapshot(db), serialized = JSON.stringify(result);
    assert.equal(result.boundary, 'CANDIDATE_ONLY'); assert.equal(result.businessRowsEmitted, false);
    assert.equal(result.tables.find(table => table.name === 'preserved_history').count, 7);
    assert.equal(result.visibility.workItems, 2);
    assert.equal(result.flags.includes('UNREVIEWED_CLIENT_VISIBILITY'), false);
    for (const secret of ['private-original', 'ERP-TASK-EXISTING', 'client@fixture.test', 'LEGACY-CLIENT-TASK']) assert.equal(serialized.includes(secret), false);
    assert.deepEqual(snapshot(db), result);
    assert.throws(() => db.exec("INSERT INTO preserved_history VALUES('forbidden','Task','forbidden')"), /readonly|read-only/i);
  } finally { db.close(); }
});

test('W14 online backup includes WAL and rehearses W07 approval upgrade, idempotent replay and exact separate restore', async () => {
  await temporary(async directory => {
    const source = join(directory, 'support.sqlite'), db = supportFixture(source);
    try {
      // Keep the original WAL connection open: a raw main-file copy would lose this row.
      db.prepare('INSERT INTO preserved_history VALUES(?,?,?)').run('wal-only-task', 'Task', 'private-wal-only');
      const original = snapshot(db);
      const result = await rehearseCandidateMigration({ sourcePath: source, outputDirectory: join(directory, 'rehearsal'), manifest: manifest() });
      assert.equal(result.verified, true, JSON.stringify({ error: result.errorCode, preservation: result.preservation }));
      assert.equal(result.originalOpenedReadOnly, true); assert.equal(result.originalUnchanged, true);
      assert.equal(result.nativeOperations, 0); assert.equal(result.runtimeChanges, 0); assert.equal(result.readyForCutover, false);
      assert.equal(result.restoreExact, true); assert.equal(result.replayIdempotent, true);
      assert.equal(result.preservation.preserved, true);
      assert.equal(result.before.tables.find(table => table.name === 'preserved_history').count, 8);
      assert.equal(result.after.tables.find(table => table.name === 'support_ticket_notification_events').count, 0);
      assert.equal(result.after.tables.find(table => table.name === 'support_message_deliveries').count, 0);
      assert.equal(result.after.tables.find(table => table.name === 'support_assignee_policy_reviews').count, 0);
      assert.equal(result.after.tables.find(table => table.name === 'support_principal_enrollments').count, 0);
      for (const name of ['support_task_status_requests', 'support_task_status_tasks', 'support_task_status_audit']) {
        assert.equal(result.before.tables.some(table => table.name === name), false);
        assert.equal(result.after.tables.find(table => table.name === name).count, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sqlite_schema WHERE name=?').get(name).n, 0);
      }
      assert.deepEqual(snapshot(db), original);
      assert.match(db.prepare("SELECT sql FROM sqlite_schema WHERE name='support_client_tickets'").get().sql, /approval_state='PENDING_REVIEW'/);
      const migrated = new DatabaseSync(result.paths.candidate);
      try {
        assert.match(migrated.prepare("SELECT sql FROM sqlite_schema WHERE name='support_client_tickets'").get().sql, /approval_state IN/);
        assert.equal(migrated.prepare('SELECT erp_task_id FROM support_client_tickets').get().erp_task_id, 'ERP-TASK-EXISTING');
        assert.equal(migrated.prepare('SELECT customer_visible FROM support_work_items WHERE erp_task_id=?').get('LEGACY-CLIENT-TASK').customer_visible, 1);
        assert.equal(migrated.prepare('SELECT customer_visible FROM support_work_items WHERE erp_task_id=?').get('ERP-PRIVATE-IMPORT').customer_visible, 0);
      } finally { migrated.close(); }
      for (const path of Object.values(result.paths)) assert.equal(lstatSync(path).mode & 0o777, 0o600);
      assert.equal(lstatSync(join(directory, 'rehearsal')).mode & 0o777, 0o700);
    } finally { db.close(); }
  });
});

test('W14 pinned DevPulse clone preserves single/shared/manual history, daily seconds and active owner without a second writer', async () => {
  await temporary(async directory => {
    const source = join(directory, 'devpulse.sqlite'), store = timerFixture(source);
    try {
      const before = snapshot(store.db);
      assert.equal(before.time.elapsedMilliseconds, 3661000);
      assert.equal(before.time.manual[0].milliseconds, 120000);
      assert.equal(before.time.manualGroups.reduce((sum, group) => sum + group.milliseconds, 0), 120000);
      const singleDays = before.time.groups.filter(group => group.mode === 'SINGLE').sort((a, b) => a.period.localeCompare(b.period));
      assert.deepEqual(singleDays.map(group => [group.period, group.milliseconds]), [['2026-12-01', 30000], ['2026-12-02', 30000]]);
      assert.equal(before.time.groups.filter(group => group.mode === 'SHARED').reduce((sum, group) => sum + group.milliseconds, 0), 3601000);
      const result = await rehearseCandidateMigration({ sourcePath: source, outputDirectory: join(directory, 'rehearsal'),
        manifest: manifest({ role: 'DEVPULSE', ledgerId: 'synthetic-existing-ledger', writerId: 'synthetic-owner' }) });
      assert.equal(result.verified, true, JSON.stringify({ error: result.errorCode, preservation: result.preservation }));
      assert.equal(result.preservation.preserved, true); assert.equal(result.restoreExact, true); assert.equal(result.replayIdempotent, true);
      assert.equal(result.after.time.elapsedMilliseconds, result.before.time.elapsedMilliseconds);
      assert.deepEqual(result.after.time.active, result.before.time.active);
      assert.equal(result.before.time.active[0].transferable, false, 'Legacy active clock still needs a reviewed drain or attribution transfer.');
      assert.deepEqual(snapshot(store.db), before);
      assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name='support_timer_saves'").get().n, 0);
    } finally { store.db.close(); }
  });
});

test('W14 schema failure preserves original rows and keeps the immutable backup available for review', async () => {
  await temporary(async directory => {
    const source = join(directory, 'support.sqlite'), db = supportFixture(source);
    try {
      db.exec('ALTER TABLE support_client_tickets ADD COLUMN unknown_custom_column TEXT');
      const before = snapshot(db);
      const result = await rehearseCandidateMigration({ sourcePath: source, outputDirectory: join(directory, 'failed-rehearsal'), manifest: manifest() });
      assert.equal(result.verified, false); assert.equal(result.readyForCutover, false);
      assert.ok(result.errorCode); assert.equal(result.originalUnchanged, true); assert.deepEqual(snapshot(db), before);
      const backed = new DatabaseSync(result.paths.backup, { readOnly: true });
      try { assert.deepEqual(snapshot(backed), before); } finally { backed.close(); }
    } finally { db.close(); }
  });
});

test('W14 cannot infer a different engine, accept production scope, follow symlinks or overwrite a prior rehearsal', async () => {
  await temporary(async directory => {
    const source = join(directory, 'support.sqlite'), db = supportFixture(source); db.close();
    for (const extra of [{ environment: 'PRODUCTION' }, { engine: 'postgresql' }, { role: 'UNVERIFIED_ORIGIN' }]) {
      await assert.rejects(rehearseCandidateMigration({ sourcePath: source, outputDirectory: join(directory, 'denied'), manifest: manifest(extra) }),
        error => error.code === 'REVIEWED_DEV_SQLITE_MANIFEST_REQUIRED');
    }
    const link = join(directory, 'linked.sqlite'); symlinkSync(source, link);
    await assert.rejects(rehearseCandidateMigration({ sourcePath: link, outputDirectory: join(directory, 'denied'), manifest: manifest() }),
      error => error.code === 'SYMLINK_PATH_FORBIDDEN');
    await assert.rejects(rehearseCandidateMigration({ sourcePath: source, outputDirectory: directory, manifest: manifest() }),
      error => error.code === 'NEW_REHEARSAL_DIRECTORY_REQUIRED');
  });
});

test('W14 refuses cross-site stores and never silently truncates inventory', async () => {
  await temporary(async directory => {
    const source = join(directory, 'support.sqlite'), db = supportFixture(source);
    try {
      assert.throws(() => snapshot(db, { maxRows: 1 }), error => error.code === 'SNAPSHOT_ROW_LIMIT');
      db.exec("CREATE TABLE foreign_site(erp_site TEXT NOT NULL, id TEXT NOT NULL); INSERT INTO foreign_site VALUES('https://another.test','private-other-site')");
      assert.ok(snapshot(db).flags.includes('CROSS_SITE_RECORDS'));
      await assert.rejects(rehearseCandidateMigration({ sourcePath: source, outputDirectory: join(directory, 'denied'), manifest: manifest() }),
        error => error.code === 'CROSS_SITE_RECORDS');
    } finally { db.close(); }
  });
});

test('W14 preservation compares old columns and retained triggers while detecting lost history and elapsed time', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE retained(id INTEGER PRIMARY KEY, data TEXT NOT NULL); INSERT INTO retained VALUES(1,'original'); CREATE TRIGGER retained_identity BEFORE DELETE ON retained BEGIN SELECT RAISE(ABORT,'keep history'); END;");
    const before = snapshot(db);
    db.exec('ALTER TABLE retained ADD COLUMN added TEXT');
    const additive = snapshot(db, { baselineColumns: columns(before) });
    assert.equal(compareCandidatePreservation(before, additive).preserved, false, 'Unreviewed schema alteration is not silently permitted.');
    db.exec("UPDATE retained SET data='modified'; DROP TRIGGER retained_identity;");
    const changed = compareCandidatePreservation(before, snapshot(db, { baselineColumns: columns(before) }));
    assert.ok(changed.issues.includes('ROWS_CHANGED:retained'));
    assert.ok(changed.issues.includes('SCHEMA_OBJECT_CHANGED:retained_identity'));
  } finally { db.close(); }
});

function handoff(extra = {}) {
  const base = { boundary: 'CANDIDATE_ONLY', erpSite: SITE, digest: 'snapshot-before', time: { active: [], saveIntents: [] } };
  const after = structuredClone(base); after.digest = 'snapshot-after';
  return { direction: 'CUTOVER', before: base, after,
    ownership: { environment: 'DEV', erpSite: SITE, ledgerId: 'one-ledger', beforeLedgerId: 'one-ledger', afterLedgerId: 'one-ledger',
      reviewId: 'handoff-review', reviewedBy: 'named-operator', oldWriterId: 'old-writer', newWriterId: 'new-writer',
      oldWriterFrozen: true, oldProcessesStopped: true, oldSupervisorStopped: true, activeWriterCount: 1,
      sourceSnapshotDigest: base.digest, targetSnapshotDigest: after.digest },
    native: { verified: true, complete: true, erpSite: SITE, beforeInventoryDigest: 'native-inventory', afterInventoryDigest: 'native-inventory',
      idsPreserved: true, draftSubmittedHistoryPreserved: true, attachmentsCommentsAssignmentsPreserved: true, receipts: [] },
    notifications: { environment: 'DEV', erpSite: SITE, activeIntakeProducerCount: 1, oldProducerFrozen: true,
      historicalReplayCount: 0, beforeCursorDigest: 'cursor', afterCursorDigest: 'cursor', beforeConsumersDigest: 'consumers',
      afterConsumersDigest: 'consumers', hafilatUnchanged: true }, ...extra };
}
const activeClock = (extra = {}) => ({ keyHash: 'one-clock', ownerHash: 'same-owner', selectionHash: 'frozen-selection',
  segmentsHash: 'frozen-segments', bindingHash: 'frozen-application', transferable: true,
  mode: 'SHARED', status: 'paused', elapsedMs: 3601000, ...extra });

test('W14 handoff evaluator reports operator readiness only; no deployment or production authorization is implied', () => {
  const result = evaluateWriterHandoff(handoff());
  assert.equal(result.readyForOperatorReview, true); assert.equal(result.performed, false);
  assert.equal(result.productionAuthorized, false); assert.deepEqual(result.reasons, []);
});

test('W14 active shared/single/independent transfer requires exact owner, selection, elapsed segments and a fenced sole writer', () => {
  for (const mode of ['SINGLE', 'SHARED', 'INDEPENDENT']) {
    const evidence = handoff(); evidence.before.time.active = [activeClock({ mode })]; evidence.after.time.active = structuredClone(evidence.before.time.active);
    evidence.activeDisposition = { mode: 'TRANSFER', immutableOwnership: true, newWriterCanResume: true };
    assert.equal(evaluateWriterHandoff(evidence).readyForOperatorReview, true);
    evidence.after.time.active[0].elapsedMs--;
    assert.ok(evaluateWriterHandoff(evidence).reasons.includes('ACTIVE_TRANSFER_UNVERIFIED'));
    evidence.after.time.active = structuredClone(evidence.before.time.active); evidence.ownership.oldSupervisorStopped = false;
    assert.ok(evaluateWriterHandoff(evidence).reasons.includes('SOLE_WRITER_FENCE_REQUIRED'));
  }
});

test('W14 legacy active clocks cannot transfer; a complete exact native drain is required', () => {
  const evidence = handoff(); evidence.before.time.active = [activeClock({ transferable: false })];
  evidence.after.time.active = structuredClone(evidence.before.time.active);
  evidence.activeDisposition = { mode: 'TRANSFER', immutableOwnership: true, newWriterCanResume: true };
  assert.ok(evaluateWriterHandoff(evidence).reasons.includes('ACTIVE_TRANSFER_UNVERIFIED'));
  evidence.after.time.active = []; evidence.activeDisposition = { mode: 'DRAIN', records: [{ ...activeClock(), nativeVerified: true, documentHash: 'exact-native-doc' }] };
  assert.equal(evaluateWriterHandoff(evidence).readyForOperatorReview, true);
  evidence.activeDisposition.records[0].ownerHash = 'different-owner';
  assert.ok(evaluateWriterHandoff(evidence).reasons.includes('ACTIVE_DRAIN_PROOF_MISMATCH'));
});

test('W14 rollback cannot restore any writer until every accepted or uncertain time intent has exact read-only Draft proof', () => {
  const evidence = handoff({ direction: 'ROLLBACK' });
  const intent = { keyHash: 'save-1', state: 'UNCERTAIN', seconds: 3601, bodyHash: 'immutable-body', correlationHash: 'immutable-key', documentHash: null };
  evidence.before.time.saveIntents = [intent]; evidence.after.time.saveIntents = [structuredClone(intent)];
  assert.ok(evaluateWriterHandoff(evidence).reasons.includes('ACCEPTED_OR_UNCERTAIN_WRITE_UNRECONCILED'));
  evidence.native.receipts = [{ ...intent, verified: true, readOnly: true, complete: true, documentHash: 'verified-native-document', docstatus: 0 }];
  assert.equal(evaluateWriterHandoff(evidence).readyForOperatorReview, true);
  evidence.native.receipts[0].seconds = 3600;
  assert.ok(evaluateWriterHandoff(evidence).reasons.includes('ACCEPTED_OR_UNCERTAIN_WRITE_UNRECONCILED'));
  evidence.native.receipts[0].seconds = 3601; evidence.native.receipts.push({ ...evidence.native.receipts[0] });
  assert.ok(evaluateWriterHandoff(evidence).reasons.includes('DUPLICATE_NATIVE_RECEIPT'));
});

test('W14 rollback detects changed immutable SaveIntent even when native receipt matches the changed value', () => {
  const evidence = handoff({ direction: 'ROLLBACK' });
  evidence.before.time.saveIntents = [{ keyHash: 'save-1', state: 'VERIFIED', seconds: 60, bodyHash: 'body-old', correlationHash: 'correlation' }];
  evidence.after.time.saveIntents = [{ ...evidence.before.time.saveIntents[0], seconds: 120, bodyHash: 'body-changed' }];
  evidence.native.receipts = [{ ...evidence.after.time.saveIntents[0], verified: true, complete: true, readOnly: true, documentHash: 'native-doc', docstatus: 0 }];
  assert.ok(evaluateWriterHandoff(evidence).reasons.includes('IMMUTABLE_SAVE_INTENT_CHANGED'));
});

test('W14 preserves one notification producer, existing Hafilat consumers and historical delivery cursor', () => {
  for (const changed of [{ activeIntakeProducerCount: 2 }, { historicalReplayCount: 1 }, { oldProducerFrozen: false },
    { afterCursorDigest: 'reset-cursor' }, { afterConsumersDigest: 'replaced-Hafilat-consumers' }, { hafilatUnchanged: false }]) {
    const evidence = handoff(); Object.assign(evidence.notifications, changed);
    assert.ok(evaluateWriterHandoff(evidence).reasons.includes('SINGLE_NOTIFICATION_PRODUCER_REQUIRED'));
  }
});

test('W14 incomplete native pagination or changed source snapshot prevents cutover approval', () => {
  const incomplete = handoff(); incomplete.native.complete = false;
  assert.ok(evaluateWriterHandoff(incomplete).reasons.includes('COMPLETE_NATIVE_RECONCILIATION_REQUIRED'));
  const stale = handoff(); stale.ownership.sourceSnapshotDigest = 'stale-readback';
  assert.ok(evaluateWriterHandoff(stale).reasons.includes('OWNERSHIP_SNAPSHOT_BINDING_REQUIRED'));
  const other = handoff(); other.after.erpSite = 'https://foreign-site.test';
  assert.ok(evaluateWriterHandoff(other).reasons.includes('MATCHING_CANDIDATE_SCOPE_REQUIRED'));
});


test('W14 adds current W10 columns without reclassifying old binding or altering uncertain save intent', async () => {
  await temporary(async directory => {
    const source = join(directory, 'old-w10.sqlite'), store = timerFixture(source);
    try {
      store.db.exec(`CREATE TABLE support_timer_bindings(
        session_id TEXT PRIMARY KEY,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,company TEXT NOT NULL,
        task_id TEXT NOT NULL,project_id TEXT NOT NULL,application_id TEXT NOT NULL,application_json TEXT NOT NULL,
        employee TEXT NOT NULL,activity TEXT NOT NULL,description TEXT NOT NULL,assignment_json TEXT NOT NULL,created_ms INTEGER NOT NULL);
        CREATE TABLE support_timer_saves(
        session_id TEXT PRIMARY KEY,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,body_json TEXT NOT NULL,
        body_hash TEXT NOT NULL,correlation TEXT NOT NULL,seconds INTEGER NOT NULL,state TEXT NOT NULL,
        timesheet TEXT,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL);`);
      store.db.prepare('INSERT INTO support_timer_bindings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run('single-old', SITE, 'staff@fixture.test',
        'ERP Company', 'TASK-1', 'PROJECT-1', 'APP-OLD', '{"applicationId":"APP-OLD"}', 'EMPLOYEE-OLD', 'Support', 'Retain old description', '{}', AT - 60000);
      store.db.prepare('INSERT INTO support_timer_saves VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('single-old', SITE, 'staff@fixture.test',
        '{"doctype":"Timesheet","docstatus":0}', 'frozen-old-body', '[old-save-correlation]', 60, 'UNCERTAIN', null, AT - 60000, AT);
      const before = snapshot(store.db);
      const result = await rehearseCandidateMigration({ sourcePath: source, outputDirectory: join(directory, 'rehearsal'),
        manifest: manifest({ role: 'DEVPULSE', ledgerId: 'synthetic-existing-ledger', writerId: 'synthetic-owner' }) });
      assert.equal(result.verified, true, JSON.stringify({ error: result.errorCode, preservation: result.preservation }));
      assert.deepEqual(result.after.time.saveIntents, result.before.time.saveIntents);
      assert.ok(result.after.flags.includes('LEGACY_SAVE_INTENT_SCHEMA_UNVERIFIED'));
      assert.deepEqual(snapshot(store.db), before);
      const migrated = new DatabaseSync(result.paths.candidate);
      try {
        const binding = migrated.prepare('SELECT mode,native_schema_json FROM support_timer_bindings WHERE session_id=?').get('single-old');
        assert.equal(binding.mode, 'SINGLE'); assert.equal(binding.native_schema_json, null);
        const intent = migrated.prepare('SELECT state,seconds,body_hash,native_schema_json,segments_json FROM support_timer_saves WHERE session_id=?').get('single-old');
        assert.equal(intent.state, 'UNCERTAIN'); assert.equal(intent.seconds, 60); assert.equal(intent.body_hash, 'frozen-old-body');
        assert.equal(intent.native_schema_json, null); assert.equal(intent.segments_json, null);
      } finally { migrated.close(); }
    } finally { store.db.close(); }
  });
});

test('W14 additive identity migration preserves existing enrollment and adopted checkbox policy through replay', async () => {
  await temporary(async directory => {
    const source = join(directory, 'support.sqlite'), db = supportFixture(source);
    const enrollmentPath = join(directory, 'reviewed-enrollment.json');
    const user = 'staff@fixture.test';
    writeFileSync(enrollmentPath, JSON.stringify({
      version: 1, erpSite: SITE, reviewId: 'synthetic-checkbox-policy', reviewedBy: 'synthetic-reviewer',
      principals: [{ erpUser: user, accountKind: 'Staff', enabled: true }],
      assigneeCheckbox: { version: 1, state: 'ACTIVE', fieldName: 'custom_support_assignee',
        schemaEvidenceSha256: 'a'.repeat(64), backfillEvidenceSha256: 'b'.repeat(64) },
    }));
    try {
      const store = createSupportEnrollmentStore({ db, erpSite: SITE, manifestPath: enrollmentPath });
      store.context(user, { name: user, enabled: 1, custom_support_assignee: 1 });
      const original = snapshot(db);
      const result = await rehearseCandidateMigration({
        sourcePath: source, outputDirectory: join(directory, 'rehearsal'), manifest: manifest(),
      });
      assert.equal(result.verified, true);
      assert.equal(result.originalUnchanged, true);
      assert.equal(result.restoreExact, true);
      assert.equal(result.replayIdempotent, true);
      assert.equal(result.nativeOperations, 0);
      for (const name of ['support_principal_enrollments', 'support_principal_audit', 'support_assignee_policy_reviews']) {
        const before = result.before.tables.find(table => table.name === name);
        const after = result.after.tables.find(table => table.name === name);
        assert.equal(before.count, 1);
        assert.equal(after.rowDigest, before.rowDigest);
      }
      assert.deepEqual(snapshot(db), original);
    } finally { db.close(); }
  });
});


async function seedLegacyRetention(db) {
  const ctx = { erpUser: 'retention@fixture.test', erpSite: SITE };
  const input = { requestId: '11c1f906-e743-4d38-a0c5-7fdf35898201', subject: 'Retention fixture', message: 'Private retention fixture',
    projectId: 'RETENTION-PROJECT', attachments: ['verified fixture bytes', 'unresolved fixture bytes'].map((text, index) =>
      ({ fileName: 'retention-' + index + '.txt', contentType: 'text/plain', contentBase64: Buffer.from(text).toString('base64') })) };
  const workflow = createClientIntakeWorkflow({ db, erpSite: SITE, clock: () => AT, providers: {
    validate: () => ({ customer: 'Retention Customer', company: 'Retention Company', projectId: input.projectId, projectTitle: 'Retention Project' }),
    createTask: () => ({ taskId: 'RETENTION-TASK' }),
    verifyTask: (_ctx, value) => ({ verified: true, taskId: value.taskId, projectId: value.projectId,
      subject: value.payload.subject, status: 'Open', modified: new Date(AT).toISOString() }),
    commitTicket: () => ({ verified: true }),
    uploadAttachment: (_ctx, value) => ({ verified: true, fileId: 'RETENTION-FILE-' + value.index, taskId: value.taskId, hash: value.hash }),
  } });
  await workflow.execute(ctx, input);
  // Synthetic historical bytes use the known old guard, while the separate
  // intake tests execute the SHA-bound actual prior production/branch factories.
  db.exec('DROP TRIGGER support_client_file_identity_immutable');
  for (let index = 0; index < input.attachments.length; index++) db.prepare(
    'UPDATE support_client_intake_files SET content_base64=?,state=? WHERE request_id=? AND file_index=?')
    .run(input.attachments[index].contentBase64, index ? 'UNCERTAIN' : 'VERIFIED', input.requestId, index);
  db.exec(CLIENT_INTAKE_FILE_GUARDS[1]);
  db.exec('UPDATE support_client_intake_schema SET version=1');
  return input;
}
function initializeRetention(db) {
  return createClientIntakeWorkflow({ db, erpSite: SITE, providers: { validate: forbidden, createTask: forbidden,
    verifyTask: forbidden, commitTicket: forbidden } });
}

test('B09 rehearsal proves only the schema2 byte transformation, exact source/backup restore and pending recovery preservation', async () => {
  await temporary(async directory => {
    const source = join(directory, 'retention.sqlite'), db = supportFixture(source);
    try {
      const input = await seedLegacyRetention(db), before = snapshot(db);
      assert.equal(before.clientIntakeRetention.version, 1);
      assert.equal(before.clientIntakeRetention.eligibleFileCount, 1);
      const candidate = { sourceRevision: 'a'.repeat(40), buildId: 12010, artifactDigest: 'b'.repeat(64) };
      const result = await rehearseCandidateMigration({ sourcePath: source, outputDirectory: join(directory, 'retention-rehearsal'),
        manifest: manifest({ candidate }) });
      assert.equal(result.verified, true, JSON.stringify({ error: result.errorCode, preservation: result.preservation }));
      assert.equal(result.restoreExact, true); assert.equal(result.originalUnchanged, true); assert.equal(result.replayIdempotent, true);
      assert.equal(result.after.clientIntakeRetention.version, 2); assert.equal(result.after.clientIntakeRetention.eligibleFileCount, 0);
      assert.equal(result.clientIntakeSchemaEvidence.candidateReopenVerified, true);
      assert.deepEqual(result.clientIntakeSchemaEvidence.candidate, candidate);
      assert.equal(result.clientIntakeSchemaEvidence.priorSourceReopenCompatible, null);
      assert.equal(result.clientIntakeSchemaEvidence.priorRefusalPreservesState, null);
      assert.equal(result.clientIntakeSchemaEvidence.productionActivationReady, false);
      assert.equal(result.clientIntakeSchemaEvidence.automaticDatabaseRestore, false);
      assert.equal(result.clientIntakeSchemaEvidence.automaticPriorRestart, false);
      assert.equal(result.clientIntakeSchemaEvidence.recoveryArtifact, null);
      assert.equal(result.nativeOperations, 0); assert.equal(result.runtimeChanges, 0);
      assert.deepEqual(snapshot(db), before);
      const clone = new DatabaseSync(result.paths.candidate);
      try {
        const files = clone.prepare('SELECT state,content_base64,file_id FROM support_client_intake_files ORDER BY file_index').all();
        assert.deepEqual(files.map(row => [row.state, row.content_base64, row.file_id]),
          [['VERIFIED', '', 'RETENTION-FILE-0'], ['UNCERTAIN', input.attachments[1].contentBase64, 'RETENTION-FILE-1']]);
      } finally { clone.close(); }
      const serialized = JSON.stringify(result);
      for (const hidden of ['Private retention fixture', 'Retention Customer', 'RETENTION-FILE-', ...input.attachments.map(file => file.contentBase64)])
        assert.equal(serialized.includes(hidden), false, 'Rehearsal metadata must not emit private row bodies.');
    } finally { db.close(); }
  });
});

test('B09 preservation rejects every neighboring row, byte, receipt and guard alteration', async () => {
  for (const change of ['native-id', 'hash', 'restore-bytes', 'pending-bytes', 'delete-file', 'audit', 'guard', 'version', 'history']) {
    const db = supportFixture(':memory:');
    try {
      await seedLegacyRetention(db);
      const before = snapshot(db);
      initializeRetention(db);
      assert.equal(compareCandidatePreservation(before, snapshot(db, { baselineColumns: columns(before) })).preserved, true);
      if (['native-id', 'hash', 'restore-bytes', 'pending-bytes'].includes(change)) {
        db.exec('DROP TRIGGER support_client_file_identity_immutable');
        const sql = { 'native-id': "file_id='UNRELATED-FILE'", hash: "content_hash='changed'",
          'restore-bytes': "content_base64='YQ=='", 'pending-bytes': "content_base64=''" }[change];
        db.exec('UPDATE support_client_intake_files SET ' + sql + ' WHERE file_index=' + (change === 'pending-bytes' ? 1 : 0));
        db.exec(CLIENT_INTAKE_FILE_GUARDS[2]);
      } else if (change === 'delete-file') db.exec('DELETE FROM support_client_intake_files WHERE file_index=0');
      else if (change === 'audit') db.exec("DELETE FROM support_client_intake_audit WHERE event='ATTACHMENT_VERIFIED'");
      else if (change === 'guard') db.exec('DROP TRIGGER support_client_file_identity_immutable');
      else if (change === 'version') db.exec('UPDATE support_client_intake_schema SET version=3');
      else db.exec("UPDATE preserved_history SET payload='tampered'");
      assert.equal(compareCandidatePreservation(before, snapshot(db, { baselineColumns: columns(before) })).preserved, false, change);
    } finally { db.close(); }
  }
});

const recoveryReceiptFixture = () => {
  const candidate = { sourceRevision: 'a'.repeat(40), buildId: '12010', artifactDigest: 'a'.repeat(64) };
  const prior = { sourceRevision: 'b'.repeat(40), buildId: 12009 };
  return { candidate, prior, now: AT, receipt: {
    version: 1, purpose: 'SUPPORT_CLIENT_INTAKE_SCHEMA_RECOVERY', schema: 'support_client_intake', store: 'SUPPORT_SESSION_DB',
    reviewed: true, candidate: { ...candidate }, prior: { ...prior }, beforeVersion: 1, afterVersion: 2,
    candidateReopenVerified: true, priorSourceReopenCompatible: false, priorRefusalPreservesState: true,
    automaticDatabaseRestore: false, automaticPriorRestart: false, reviewedBy: 'Synthetic Release Reviewer',
    reviewedAt: new Date(AT - 1000).toISOString(), expiresAt: new Date(AT + 3600000).toISOString(),
    rehearsalEvidenceSha256: 'c'.repeat(64), recoveryArtifact: { sourceRevision: 'd'.repeat(40), buildId: 12011,
      artifactDigest: 'e'.repeat(64), supportedSchemaVersions: [2], reopenVerified: true, testEvidenceSha256: 'f'.repeat(64) },
  } };
};

test('B09 recovery validator requires exact reviewed candidate/prior and a tested schema2-compatible artifact', () => {
  const fixture = recoveryReceiptFixture(), before = structuredClone(fixture);
  const result = validateClientIntakeRecoveryReceipt(fixture);
  assert.equal(result.requiredSchemaVersion, 2); assert.equal(result.priorRestartAllowed, false);
  assert.equal(result.automaticDatabaseRestore, false); assert.equal(result.priorSourceReopenCompatible, false);
  assert.deepEqual(result.recoveryArtifact, fixture.receipt.recoveryArtifact);
  assert.deepEqual(fixture, before, 'Read-only validation does not mutate its receipt.');
  assert.ok(Object.isFrozen(result)); assert.ok(Object.isFrozen(result.recoveryArtifact));
  const compatible = recoveryReceiptFixture();
  compatible.receipt.beforeVersion = 2; compatible.receipt.priorSourceReopenCompatible = true;
  compatible.receipt.priorRefusalPreservesState = null;
  compatible.receipt.recoveryArtifact.sourceRevision = compatible.prior.sourceRevision;
  compatible.receipt.recoveryArtifact.buildId = compatible.prior.buildId;
  assert.equal(validateClientIntakeRecoveryReceipt(compatible).priorSourceReopenCompatible, true);
});

test('B09 recovery validator denies unreviewed, missing, expired, misbound or schema1-only restart claims', () => {
  const changes = [
    f => { f.receipt = null; }, f => { f.receipt.reviewed = false; }, f => { f.receipt.beforeVersion = 0; },
    f => { f.receipt.afterVersion = 1; }, f => { f.receipt.candidateReopenVerified = false; },
    f => { f.receipt.priorSourceReopenCompatible = true; }, f => { f.receipt.priorRefusalPreservesState = false; },
    f => { f.receipt.automaticDatabaseRestore = true; }, f => { f.receipt.automaticPriorRestart = true; },
    f => { f.receipt.candidate.sourceRevision = '0'.repeat(40); }, f => { f.receipt.candidate.buildId = 12012; },
    f => { f.receipt.candidate.artifactDigest = '0'.repeat(64); }, f => { f.receipt.prior.sourceRevision = '0'.repeat(40); },
    f => { f.receipt.prior.buildId = 1; }, f => { f.receipt.rehearsalEvidenceSha256 = 'missing'; },
    f => { f.receipt.reviewedBy = ''; }, f => { f.receipt.reviewedAt = new Date(AT + 1).toISOString(); },
    f => { f.receipt.expiresAt = new Date(AT).toISOString(); }, f => { f.receipt.expiresAt = new Date(AT + 86400001).toISOString(); },
    f => { f.receipt.recoveryArtifact = null; }, f => { f.receipt.recoveryArtifact.supportedSchemaVersions = [1]; },
    f => { f.receipt.recoveryArtifact.reopenVerified = false; }, f => { f.receipt.recoveryArtifact.testEvidenceSha256 = null; },
    f => { f.receipt.recoveryArtifact.sourceRevision = f.prior.sourceRevision; },
    f => { f.receipt.recoveryArtifact.buildId = '12011\n'; }, f => { f.receipt.recoveryArtifact.artifactDigest += '\n'; },
    f => { f.receipt.restoreBusinessData = true; }, f => { f.receipt.store = 'portal.sqlite'; },
    f => { f.now = NaN; }, f => { f.receipt.beforeVersion = 2; },
  ];
  for (const change of changes) {
    const fixture = recoveryReceiptFixture(); change(fixture);
    assert.throws(() => validateClientIntakeRecoveryReceipt(fixture), { code: 'CLIENT_INTAKE_SCHEMA_RECOVERY_REVIEW_REQUIRED' });
  }
});


test('B09 schema2 compatibility permits a reviewed same-source redeployment with exact build and recovery binding', () => {
  const fixture = recoveryReceiptFixture();
  fixture.prior.sourceRevision = fixture.candidate.sourceRevision;
  fixture.receipt.prior.sourceRevision = fixture.prior.sourceRevision;
  fixture.receipt.beforeVersion = 2;
  fixture.receipt.priorSourceReopenCompatible = true;
  fixture.receipt.priorRefusalPreservesState = null;
  fixture.receipt.recoveryArtifact = { ...fixture.candidate, supportedSchemaVersions: [2], reopenVerified: true,
    testEvidenceSha256: 'f'.repeat(64) };
  const result = validateClientIntakeRecoveryReceipt(fixture);
  assert.equal(result.priorSourceReopenCompatible, true);
  assert.equal(result.priorRestartAllowed, false);
  assert.equal(result.recoveryArtifact.artifactDigest, fixture.candidate.artifactDigest);
  fixture.receipt.recoveryArtifact.artifactDigest = '0'.repeat(64);
  assert.throws(() => validateClientIntakeRecoveryReceipt(fixture), { code: 'CLIENT_INTAKE_SCHEMA_RECOVERY_REVIEW_REQUIRED' });
});
