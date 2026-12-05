import { DatabaseSync, backup } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkItemRegistry, normalizeErpSite } from '../server/support-work-items.js';
import { createApplicationRegistry } from '../server/support-applications.js';
import { createSupportEnrollmentStore } from '../server/support-enrollments.js';
import { createInternalTaskWorkflow } from '../server/support-internal-create.js';
import { initializeSupportTaskStatusSchema } from '../server/support-task-status.js';
import { createClientIntakeWorkflow, CLIENT_INTAKE_FILE_GUARDS, clientIntakeFileGuardDigest,
  clientIntakeRetentionCandidates } from '../server/support-client-intake.js';
import { createTicketNotificationOutbox } from '../server/support-ticket-outbox.js';
import { createAssignmentWorkflow } from '../server/support-assignment-workflow.js';
import { createSupportMessageCommands } from '../server/support-message-commands.js';
import { createSupportDevPulseTimer } from '../server/support-devpulse-timer.js';
import { createSupportMultiTime } from '../server/support-multi-time.js';
import { TimeSessionStore } from '../server/vendor/devpulse/time-session-store.mjs';
import { allocateSharedTime } from '../server/vendor/devpulse/shared-time.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const quoted = name => '"' + name.replaceAll('"', '""') + '"';
const canonical = value => typeof value === 'bigint' ? ['integer', value.toString()] :
  value instanceof Uint8Array ? ['blob', Buffer.from(value).toString('base64')] :
  Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ?
    Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const digest = value => hash(canonical(value));
const safeInteger = value => { const n = Number(value); if (!Number.isSafeInteger(n)) fail('UNSAFE_INTEGER'); return n; };
const parse = value => value ? JSON.parse(value) : null;
const ACTIVE = new Set(['running', 'paused', 'syncing', 'needs_review']);
const DAY = 86400000, DUBAI = 4 * 3600000;
const schemaRead = db => db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' OR name='sqlite_sequence' ORDER BY type,name").all();
const rowsOf = (db, table, columns, limit) => {
  const statement = db.prepare('SELECT ' + columns.map(quoted).join(',') + ' FROM ' + quoted(table) + ' LIMIT ?');
  statement.setReadBigInts(true);
  const rows = statement.all(limit + 1);
  if (rows.length > limit) fail('SNAPSHOT_ROW_LIMIT');
  return rows;
};
const rowDigest = (rows, columns) => hash(rows.map(row => digest(columns.map(name => row[name]))).sort());
const period = ms => new Date(Math.floor((ms + DUBAI) / DAY) * DAY).toISOString().slice(0, 10);

/** SELECT-only inventory. Reports contain hashes, counts and time amounts, never row bodies. */
export function captureCandidateSnapshot(db, { erpSite, atMs = Date.now(), baselineColumns = {}, maxRows = 1000000 } = {}) {
  erpSite = normalizeErpSite(erpSite);
  atMs = safeInteger(atMs);
  if (atMs < 0 || !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 1000000) fail('INVALID_SNAPSHOT_SCOPE');
  const schema = schemaRead(db), tableDefinitions = schema.filter(item => item.type === 'table');
  if (tableDefinitions.length > 256 || tableDefinitions.some(item => /^CREATE\s+VIRTUAL\s+TABLE/i.test(item.sql || ''))) fail('UNSUPPORTED_SCHEMA_OBJECT');
  const check = db.prepare('PRAGMA quick_check').all();
  if (check.length !== 1 || Object.values(check[0])[0] !== 'ok') fail('SQLITE_INTEGRITY_FAILED');
  const tables = [], records = new Map(), flags = new Set();
  let totalRows = 0;
  for (const table of tableDefinitions) {
    const columns = db.prepare('PRAGMA table_info(' + quoted(table.name) + ')').all();
    const names = columns.map(column => column.name);
    if (!names.length) fail('UNSUPPORTED_TABLE_SCHEMA');
    const rows = rowsOf(db, table.name, names, maxRows);
    totalRows += rows.length;
    if (totalRows > maxRows) fail('SNAPSHOT_ROW_LIMIT');
    records.set(table.name, rows);
    if (names.includes('erp_site') && rows.some(row => row.erp_site !== erpSite)) flags.add('CROSS_SITE_RECORDS');
    const primary = columns.filter(column => column.pk).sort((a, b) => a.pk - b.pk).map(column => column.name);
    const old = baselineColumns[table.name] || names;
    const complete = old.every(name => names.includes(name));
    tables.push({ name: table.name, columns: names, count: rows.length, rowDigest: rowDigest(rows, names),
      identityDigest: rowDigest(rows, primary.length ? primary : names),
      preservedColumnDigest: complete ? rowDigest(rows, old) : null });
  }
  const get = name => records.get(name) || [];
  const appByTask = new Map(get('support_work_item_applications').map(row => [row.erp_task_id, row]));
  const apps = new Set(get('support_applications').map(row => row.app_id));
  const primaryKeys = new Set();
  let unclassified = 0;
  for (const row of get('support_work_item_applications')) {
    const key = digest([row.erp_site, row.erp_task_id]);
    if (primaryKeys.has(key)) flags.add('DUPLICATE_PRIMARY_APPLICATION');
    primaryKeys.add(key);
    if (!apps.has(row.app_id)) flags.add('UNKNOWN_APPLICATION');
    if (row.app_id === 'system:unclassified') unclassified++;
    if (row.origin === 'INTERNAL' && row.app_id === 'system:unclassified') flags.add('INTERNAL_APPLICATION_UNCLASSIFIED');
  }
  const taskKeys = new Set();
  for (const row of get('support_work_items')) {
    const key = digest([row.erp_site, row.erp_task_id]);
    if (taskKeys.has(key)) flags.add('DUPLICATE_WORK_ITEM');
    taskKeys.add(key);
    if (safeInteger(row.customer_visible) === 1 && !['CLIENT_TICKET', 'LEGACY_REVIEWED'].includes(row.origin)) flags.add('UNREVIEWED_CLIENT_VISIBILITY');
  }
  const groups = new Map(), manualGroups = new Map(), active = [], nativeReferences = [], saveIntents = [];
  const add = (user, project, application, mode, status, fromMs, toMs, allocation = 'segments', destination = groups) => {
    fromMs = safeInteger(fromMs); toMs = safeInteger(toMs);
    if (fromMs < 0 || toMs < fromMs || toMs - fromMs > 37000 * DAY) fail('INVALID_TIME_INTERVAL');
    for (let cursor = fromMs; cursor < toMs;) {
      const end = Math.min(toMs, (Math.floor((cursor + DUBAI) / DAY) + 1) * DAY - DUBAI);
      const day = period(cursor), keyHash = digest([erpSite, user, project, application, mode, status, day, allocation]);
      const group = destination.get(keyHash) || { keyHash, period: day, mode, status, allocation, milliseconds: 0, slices: 0 };
      group.milliseconds += end - cursor; group.slices++;
      if (!Number.isSafeInteger(group.milliseconds)) fail('UNSAFE_TIME_TOTAL');
      destination.set(keyHash, group); cursor = end;
    }
  };
  const bindingById = new Map(get('support_timer_bindings').map(row => [row.session_id, row]));
  const multiById = new Map(get('support_multi_time_bindings').map(row => [row.session_id, row]));
  const segmentsFor = (table, row) => get(table).filter(segment => segment.session_id === row.id)
    .map(segment => ({ from_ms: safeInteger(segment.from_ms), to_ms: safeInteger(segment.to_ms) }))
    .sort((a, b) => a.from_ms - b.from_ms || a.to_ms - b.to_ms);
  const clockRows = [['sessions', 'segments', 'SINGLE'], ['shared_sessions', 'shared_segments', 'SHARED']];
  for (const [table, segmentTable, defaultMode] of clockRows) {
    for (const row of get(table)) {
      const binding = defaultMode === 'SINGLE' ? bindingById.get(row.id) : multiById.get(row.id);
      const mode = binding?.mode || defaultMode, segments = segmentsFor(segmentTable, row);
      const storedMs = safeInteger(row.elapsed_ms);
      if (storedMs < 0) fail('NEGATIVE_ELAPSED_TIME');
      const segmentMs = segments.reduce((sum, segment) => sum + segment.to_ms - segment.from_ms, 0);
      if (segments.some((segment, index) => segment.to_ms < segment.from_ms || index > 0 && segment.from_ms < segments[index - 1].to_ms)) flags.add('INVALID_SEGMENT_ORDER');
      if (segmentMs !== storedMs) flags.add('LEGACY_SEGMENT_RECONCILIATION_REQUIRED');
      const currentMs = row.status === 'running' && row.active_since_ms !== null ? Math.max(0, atMs - safeInteger(row.active_since_ms)) : 0;
      if (row.status === 'running' && row.active_since_ms === null) flags.add('RUNNING_CLOCK_WITHOUT_ANCHOR');
      if (currentMs) segments.push({ from_ms: safeInteger(row.active_since_ms), to_ms: atMs });
      const selection = defaultMode === 'SHARED' ? parse(row.tasks_json) : [{ task: row.task, project: row.project }];
      const selectionHash = digest(selection), elapsedMs = storedMs + currentMs;
      if (!Number.isSafeInteger(elapsedMs)) fail('UNSAFE_TIME_TOTAL');
      if (ACTIVE.has(row.status)) active.push({ keyHash: digest([table, row.id]), ownerHash: digest([erpSite, row.user]), mode,
        status: row.status, elapsedMs, selectionHash, segmentsHash: digest(segments),
        bindingHash: binding ? digest({ ...binding, mode, native_schema_json: binding.native_schema_json ?? null }) : null, transferable: Boolean(binding?.native_schema_json) });
      if (row.timesheet) nativeReferences.push({ keyHash: digest([table, row.id]), documentHash: digest(row.timesheet),
        ownerHash: digest([erpSite, row.user]), elapsedMs, mode, status: row.status });
      if (defaultMode === 'SINGLE') {
        const application = binding?.application_id || appByTask.get(row.task)?.app_id || 'system:unclassified';
        if (!binding?.application_id) flags.add('LEGACY_TIME_APPLICATION_UNVERIFIED');
        if (segmentMs === storedMs) for (const segment of segments) add(row.user, row.project, application, mode, row.status, segment.from_ms, segment.to_ms);
        else add(row.user, row.project, application, mode, row.status, safeInteger(row.started_ms), safeInteger(row.started_ms) + elapsedMs, 'legacy-period-unverified');
      } else if (elapsedMs) {
        try {
          if (segmentMs !== storedMs || segments.some(segment => segment.from_ms % 1000 || segment.to_ms % 1000)) throw new Error();
          const allocation = allocateSharedTime(segments, selection);
          if (allocation.totalSeconds * 1000 !== elapsedMs) throw new Error();
          const selected = new Map((binding ? parse(binding.tasks_json) : []).map(task => [task.taskId, task.applicationId]));
          if (!binding) flags.add('LEGACY_TIME_APPLICATION_UNVERIFIED');
          for (const line of allocation.lines) add(row.user, line.project, selected.get(line.task) || 'system:unclassified', mode,
            row.status, Date.parse(line.from_time.replace(' ', 'T') + '+04:00'), Date.parse(line.to_time.replace(' ', 'T') + '+04:00'), 'proportional-virtual-slices');
        } catch {
          flags.add('SHARED_ALLOCATION_RECONCILIATION_REQUIRED');
          add(row.user, 'unresolved-shared:' + selectionHash, 'system:unclassified', mode, row.status,
            safeInteger(row.started_ms), safeInteger(row.started_ms) + elapsedMs, 'legacy-period-unverified');
        }
      }
    }
  }
  for (const row of get('support_timer_saves')) {
    if (!row.native_schema_json || !row.segments_json) flags.add('LEGACY_SAVE_INTENT_SCHEMA_UNVERIFIED');
    saveIntents.push({ keyHash: digest(row.session_id), state: row.state,
      seconds: safeInteger(row.seconds), bodyHash: row.body_hash, correlationHash: digest(row.correlation),
      documentHash: row.timesheet ? digest(row.timesheet) : null });
  }
  // User-reported manual totals remain separate from elapsed clocks and SaveIntent receipts.
  const manual = get('shared_manual_requests').map(row => {
    const from = safeInteger(row.started_ms), to = safeInteger(row.ended_ms);
    if (to <= from) fail('INVALID_MANUAL_INTERVAL');
    const selection = parse(row.tasks_json);
    const binding = get('support_multi_time_bindings').find(item => item.erp_user === row.user && item.request_id === row.request_key && item.mode === 'MANUAL');
    try {
      if (from % 1000 || to % 1000) throw new Error();
      const allocation = allocateSharedTime([{ from_ms: from, to_ms: to }], selection);
      const selected = new Map((binding ? parse(binding.tasks_json) : []).map(task => [task.taskId, task.applicationId]));
      if (!binding) flags.add('LEGACY_MANUAL_APPLICATION_UNVERIFIED');
      for (const line of allocation.lines) add(row.user, line.project, selected.get(line.task) || 'system:unclassified', 'MANUAL', row.status,
        Date.parse(line.from_time.replace(' ', 'T') + '+04:00'), Date.parse(line.to_time.replace(' ', 'T') + '+04:00'), 'proportional-virtual-slices', manualGroups);
    } catch { flags.add('MANUAL_ALLOCATION_RECONCILIATION_REQUIRED'); }
    return { keyHash: digest([row.user, row.request_key]), ownerHash: digest([erpSite, row.user]), state: row.status,
      milliseconds: to - from, documentHash: row.timesheet ? digest(row.timesheet) : null };
  });
  const intakeSchema = get('support_client_intake_schema');
  const intakeVersion = intakeSchema.length === 1 && safeInteger(intakeSchema[0].singleton) === 1
    ? safeInteger(intakeSchema[0].version) : null;
  const intakeGuard = schema.find(item => item.type === 'trigger' && item.name === 'support_client_file_identity_immutable');
  const intakeColumns = name => tables.find(table => table.name === name)?.columns || [];
  const eligible = clientIntakeRetentionCandidates({ erpSite, intakes: get('support_client_intakes'),
    files: get('support_client_intake_files'), tickets: get('support_client_tickets'), audit: get('support_client_intake_audit') });
  const eligibleRows = new Set(eligible);
  const clientIntakeRetention = intakeVersion === null ? null : {
    version: intakeVersion, guardDigest: clientIntakeFileGuardDigest(intakeGuard?.sql),
    reviewedGuard: [1, 2].includes(intakeVersion) && intakeGuard?.tbl_name === 'support_client_intake_files' &&
      clientIntakeFileGuardDigest(intakeGuard.sql) === clientIntakeFileGuardDigest(CLIENT_INTAKE_FILE_GUARDS[intakeVersion]),
    eligibleFileCount: eligible.length,
    expectedFileRowsDigest: rowDigest(get('support_client_intake_files').map(row => eligibleRows.has(row)
      ? { ...row, content_base64: '' } : row), intakeColumns('support_client_intake_files')),
    expectedSchemaRowsDigest: rowDigest(intakeSchema.map(row => ({ ...row,
      version: typeof row.version === 'bigint' ? 2n : 2 })), intakeColumns('support_client_intake_schema')),
  };
  const objects = schema.map(({ type, name, tbl_name, sql }) => ({ type, name, table: tbl_name, sqlHash: digest(sql) }));
  const timeGroups = [...groups.values()].sort((a, b) => a.keyHash.localeCompare(b.keyHash));
  const sorted = rows => rows.sort((a, b) => a.keyHash.localeCompare(b.keyHash));
  const result = { version: 1, engine: 'sqlite', boundary: 'CANDIDATE_ONLY', erpSite, atMs, businessRowsEmitted: false,
    schemaDigest: digest(objects), dataDigest: digest(tables.map(table => [table.name, table.count, table.rowDigest])),
    objects, tables, clientIntakeRetention, time: { timeZone: 'Asia/Dubai', groups: timeGroups,
      elapsedMilliseconds: timeGroups.reduce((sum, group) => sum + group.milliseconds, 0),
      active: sorted(active), manual: sorted(manual), manualGroups: [...manualGroups.values()].sort((a, b) => a.keyHash.localeCompare(b.keyHash)),
      pendingManualReports: get('support_manual_intakes').filter(row => row.state !== 'RECORDED').length, saveIntents: sorted(saveIntents), nativeReferences: sorted(nativeReferences) },
    visibility: { workItems: taskKeys.size, primaryMappings: primaryKeys.size, unclassified }, flags: [...flags].sort() };
  result.digest = digest([result.schemaDigest, result.dataDigest, result.time, result.visibility, result.flags, clientIntakeRetention]);
  return result;
}

export function compareCandidatePreservation(before, after) {
  const issues = [], current = new Map(after.tables.map(table => [table.name, table]));
  if (before.erpSite !== after.erpSite || before.atMs !== after.atMs) issues.push('SNAPSHOT_SCOPE_MISMATCH');
  const retentionBefore = before.clientIntakeRetention, retentionAfter = after.clientIntakeRetention;
  const retentionTransition = retentionBefore?.reviewedGuard === true && retentionAfter?.reviewedGuard === true &&
    [1, 2].includes(retentionBefore.version) && retentionAfter.version === 2 &&
    retentionBefore.guardDigest === clientIntakeFileGuardDigest(CLIENT_INTAKE_FILE_GUARDS[retentionBefore.version]) &&
    retentionAfter.guardDigest === clientIntakeFileGuardDigest(CLIENT_INTAKE_FILE_GUARDS[2]);
  for (const table of before.tables) {
    const fresh = current.get(table.name);
    const expected = retentionTransition && table.name === 'support_client_intake_files' ? retentionBefore.expectedFileRowsDigest :
      retentionTransition && table.name === 'support_client_intake_schema' ? retentionBefore.expectedSchemaRowsDigest : table.rowDigest;
    if (!fresh || fresh.count !== table.count || fresh.preservedColumnDigest !== expected) issues.push('ROWS_CHANGED:' + table.name);
  }
  // Only existing, audited candidate migrations may change these old schema objects.
  const allowedTables = new Set(['support_client_tickets', 'support_timer_bindings', 'support_timer_saves']);
  const freshObjects = new Map(after.objects.map(object => [object.type + ':' + object.name, object]));
  for (const object of before.objects) {
    const fresh = freshObjects.get(object.type + ':' + object.name);
    const permitted = object.type === 'table' && allowedTables.has(object.name) ||
      object.type === 'index' && object.name === 'sessions_one_active_user' ||
      retentionTransition && retentionBefore.version === 1 && object.type === 'trigger' &&
        object.name === 'support_client_file_identity_immutable' && fresh?.table === 'support_client_intake_files';
    if ((!fresh || fresh.sqlHash !== object.sqlHash) && !permitted) issues.push('SCHEMA_OBJECT_CHANGED:' + object.name);
  }
  if (digest(before.time) !== digest(after.time)) issues.push('TIME_RECONCILIATION_CHANGED');
  return { preserved: issues.length === 0, issues, beforeDigest: before.digest, afterDigest: after.digest };
}

/** Pure validation of a separately reviewed, exact-build recovery receipt.
 * This grants no deployment permission and never opens a store or artifact. */
export function validateClientIntakeRecoveryReceipt({ receipt, candidate, prior, now = Date.now() } = {}) {
  const invalid = () => fail('CLIENT_INTAKE_SCHEMA_RECOVERY_REVIEW_REQUIRED');
  const keys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join('|') === [...names].sort().join('|');
  const commit = value => typeof value === 'string' && value.length === 40 && /^[a-f0-9]{40}$/.test(value);
  const sha = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
  const build = value => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ||
    typeof value === 'string' && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value)) && value === String(Number(value))) ? String(value) : null;
  const identity = (value, artifact = false) => keys(value, ['sourceRevision', 'buildId', ...(artifact ? ['artifactDigest'] : [])]) &&
    commit(value.sourceRevision) && build(value.buildId) !== null && (!artifact || sha(value.artifactDigest));
  const same = (left, right, artifact = false) => identity(left, artifact) && identity(right, artifact) &&
    left.sourceRevision === right.sourceRevision && build(left.buildId) === build(right.buildId) &&
    (!artifact || left.artifactDigest === right.artifactDigest);
  if (!keys(receipt, ['version', 'purpose', 'schema', 'store', 'reviewed', 'candidate', 'prior', 'beforeVersion', 'afterVersion',
      'candidateReopenVerified', 'priorSourceReopenCompatible', 'priorRefusalPreservesState', 'automaticDatabaseRestore',
      'automaticPriorRestart', 'reviewedBy', 'reviewedAt', 'expiresAt', 'rehearsalEvidenceSha256', 'recoveryArtifact']) ||
      receipt.version !== 1 || receipt.purpose !== 'SUPPORT_CLIENT_INTAKE_SCHEMA_RECOVERY' || receipt.schema !== 'support_client_intake' ||
      receipt.store !== 'SUPPORT_SESSION_DB' || receipt.reviewed !== true || !same(receipt.candidate, candidate, true) ||
      !identity(receipt.prior) || prior !== undefined && !same(receipt.prior, prior) ||
      receipt.beforeVersion !== 2 && receipt.prior.sourceRevision === receipt.candidate.sourceRevision ||
      ![1, 2].includes(receipt.beforeVersion) || receipt.afterVersion !== 2 || receipt.candidateReopenVerified !== true ||
      receipt.priorSourceReopenCompatible !== (receipt.beforeVersion === 2) ||
      receipt.priorRefusalPreservesState !== (receipt.beforeVersion === 1 ? true : null) ||
      receipt.automaticDatabaseRestore !== false || receipt.automaticPriorRestart !== false ||
      typeof receipt.reviewedBy !== 'string' || !receipt.reviewedBy || receipt.reviewedBy !== receipt.reviewedBy.trim() ||
      receipt.reviewedBy.length > 180 || /[\u0000-\u001f\u007f]/.test(receipt.reviewedBy) ||
      !sha(receipt.rehearsalEvidenceSha256) || !Number.isSafeInteger(now)) invalid();
  const reviewed = Date.parse(receipt.reviewedAt), expires = Date.parse(receipt.expiresAt);
  if (typeof receipt.reviewedAt !== 'string' || typeof receipt.expiresAt !== 'string' ||
      !Number.isFinite(reviewed) || !Number.isFinite(expires) || reviewed > now || expires <= now ||
      expires <= reviewed || expires - reviewed > 86400000) invalid();
  const recovery = receipt.recoveryArtifact;
  if (!keys(recovery, ['sourceRevision', 'buildId', 'artifactDigest', 'supportedSchemaVersions', 'reopenVerified', 'testEvidenceSha256']) ||
      !commit(recovery.sourceRevision) || build(recovery.buildId) === null || !sha(recovery.artifactDigest) ||
      !Array.isArray(recovery.supportedSchemaVersions) || recovery.supportedSchemaVersions.length !== 1 || recovery.supportedSchemaVersions[0] !== 2 ||
      recovery.reopenVerified !== true || !sha(recovery.testEvidenceSha256) ||
      !receipt.priorSourceReopenCompatible && recovery.sourceRevision === receipt.prior.sourceRevision ||
      recovery.sourceRevision === candidate.sourceRevision && build(recovery.buildId) === build(candidate.buildId) &&
        recovery.artifactDigest !== candidate.artifactDigest) invalid();
  return Object.freeze({ beforeVersion: receipt.beforeVersion, afterVersion: 2, requiredSchemaVersion: 2,
    priorSourceReopenCompatible: receipt.priorSourceReopenCompatible, priorRestartAllowed: false, automaticDatabaseRestore: false,
    rehearsalEvidenceSha256: receipt.rehearsalEvidenceSha256,
    recoveryArtifact: Object.freeze({ ...recovery, supportedSchemaVersions: Object.freeze([2]) }) });
}

const noProvider = () => fail('REHEARSAL_NATIVE_OPERATION_FORBIDDEN');
function initializeSupportClone(db, erpSite) {
  createWorkItemRegistry({ db, erpSite }); createApplicationRegistry({ db, erpSite });
  // Add only the identity schema; no manifest is loaded and no principal/policy grant is written.
  createSupportEnrollmentStore({ db, erpSite });
  initializeSupportTaskStatusSchema(db);
  createInternalTaskWorkflow({ db, erpSite, providers: { validate: noProvider, createTask: noProvider,
    bindPrivateTask: noProvider, ensureAssignment: noProvider } });
  createClientIntakeWorkflow({ db, erpSite, providers: { validate: noProvider, createTask: noProvider,
    verifyTask: noProvider, commitTicket: noProvider } });
  createTicketNotificationOutbox({ db, erpSite });
  createAssignmentWorkflow({ db, erpSite, providers: { authorize: noProvider, readAssignments: noProvider,
    addAssignment: noProvider, removeAssignment: noProvider } });
  createSupportMessageCommands({ db, erpSite });
}
function initializeTimerClone(path, manifest) {
  const store = new TimeSessionStore(path);
  try {
    const providers = Object.fromEntries(['validate', 'assertWriter', 'listActivities', 'createTimesheet',
      'readTimesheet', 'readNativeTimeSchema'].map(key => [key, noProvider]));
    const timer = createSupportDevPulseTimer({ erpSite: manifest.erpSite, store, providers, writerConfigured: true,
      ledgerId: manifest.ledgerId, writerId: manifest.writerId });
    createSupportMultiTime({ erpSite: manifest.erpSite, store, timer, providers });
  } finally { store.db.close(); }
}
const assertNoSymlink = path => {
  if (!isAbsolute(path)) fail('ABSOLUTE_PATH_REQUIRED');
  for (let cursor = resolve(path);; cursor = dirname(cursor)) {
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) fail('SYMLINK_PATH_FORBIDDEN');
    if (dirname(cursor) === cursor) break;
  }
};
const openReadOnly = path => {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000;');
  return db;
};
const readSnapshot = (path, options) => {
  const db = openReadOnly(path);
  try { db.exec('BEGIN'); const result = captureCandidateSnapshot(db, options); db.exec('COMMIT'); return result; }
  finally { db.close(); }
};
const columnsOf = snapshot => Object.fromEntries(snapshot.tables.map(table => [table.name, table.columns]));
const writeReport = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });

/** No target migration API exists: the only mutations are new private rehearsal files. */
export async function rehearseCandidateMigration({ sourcePath, outputDirectory, manifest } = {}) {
  if (!manifest || manifest.version !== 1 || manifest.environment !== 'DEV' || manifest.engine !== 'sqlite' ||
      !['SUPPORT', 'DEVPULSE'].includes(manifest.role) || !manifest.reviewId || !manifest.reviewedBy) fail('REVIEWED_DEV_SQLITE_MANIFEST_REQUIRED');
  const erpSite = normalizeErpSite(manifest.erpSite);
  if (manifest.erpSite !== erpSite) fail('EXACT_SITE_REQUIRED');
  if (manifest.candidate !== undefined) {
    const candidate = manifest.candidate;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) ||
        Object.keys(candidate).sort().join('|') !== 'artifactDigest|buildId|sourceRevision' ||
        typeof candidate.sourceRevision !== 'string' || candidate.sourceRevision.length !== 40 || !/^[a-f0-9]{40}$/.test(candidate.sourceRevision) ||
        typeof candidate.artifactDigest !== 'string' || candidate.artifactDigest.length !== 64 || !/^[a-f0-9]{64}$/.test(candidate.artifactDigest) ||
        !(['number', 'string'].includes(typeof candidate.buildId) && String(candidate.buildId) === String(Number(candidate.buildId)) &&
          Number.isSafeInteger(Number(candidate.buildId)) && Number(candidate.buildId) > 0)) fail('EXACT_CANDIDATE_IDENTITY_REQUIRED');
  }
  if (manifest.role === 'DEVPULSE' && (!manifest.ledgerId || !manifest.writerId)) fail('TIMER_IDENTITY_REQUIRED');
  assertNoSymlink(sourcePath); assertNoSymlink(outputDirectory);
  if (!lstatSync(sourcePath).isFile()) fail('EXISTING_DATABASE_REQUIRED');
  const source = realpathSync(sourcePath), parent = realpathSync(dirname(outputDirectory));
  const output = join(parent, outputDirectory.split('/').at(-1));
  if (existsSync(output) || source === output || source.startsWith(output + '/')) fail('NEW_REHEARSAL_DIRECTORY_REQUIRED');
  const atMs = Date.now(), options = { erpSite, atMs };
  const before = readSnapshot(source, options);
  if (before.flags.includes('CROSS_SITE_RECORDS')) fail('CROSS_SITE_RECORDS');
  mkdirSync(output, { mode: 0o700 });
  const paths = { backup: join(output, 'before.sqlite'), candidate: join(output, 'candidate.sqlite'),
    restored: join(output, 'restored.sqlite'), report: join(output, 'report.json') };
  const report = { version: 1, boundary: 'CANDIDATE_ONLY', environment: 'DEV', role: manifest.role, erpSite,
    sourcePath: source, reviewId: manifest.reviewId, reviewedBy: manifest.reviewedBy,
    originalOpenedReadOnly: true, nativeOperations: 0, runtimeChanges: 0, readyForCutover: false,
    verified: false, before, paths, remainingAcceptance: ['ACTUAL_ORIGIN_ENGINE_SCHEMA', 'INSTALLED_DEV_REHEARSAL',
      'NATIVE_IDS_HISTORY_AND_TIME_READBACK', 'SOLE_WRITER_AND_PRODUCER_CUTOVER', 'CLIENT_BASELINE'] };
  let db;
  try {
    db = openReadOnly(source); await backup(db, paths.backup); db.close(); db = null; chmodSync(paths.backup, 0o600);
    const backed = readSnapshot(paths.backup, options);
    if (backed.digest !== before.digest) fail('SOURCE_CHANGED_DURING_BACKUP');
    db = openReadOnly(paths.backup); await backup(db, paths.candidate); db.close(); db = null; chmodSync(paths.candidate, 0o600);
    const initialize = () => {
      if (manifest.role === 'DEVPULSE') initializeTimerClone(paths.candidate, manifest);
      else { const clone = new DatabaseSync(paths.candidate, { allowExtension: false });
        try { initializeSupportClone(clone, erpSite); } finally { clone.close(); } }
    };
    initialize();
    const after = readSnapshot(paths.candidate, { ...options, baselineColumns: columnsOf(before) });
    report.after = after; report.preservation = compareCandidatePreservation(before, after);
    if (!report.preservation.preserved) fail('CLONE_PRESERVATION_FAILED');
    initialize();
    const repeated = readSnapshot(paths.candidate, options);
    report.replayIdempotent = repeated.digest === after.digest;
    if (!report.replayIdempotent) fail('MIGRATION_REPLAY_CHANGED_DATA');
    if (manifest.role === 'SUPPORT') report.clientIntakeSchemaEvidence = {
      schema: 'support_client_intake', store: 'SUPPORT_SESSION_DB',
      candidate: manifest.candidate || null, candidateBinding: manifest.candidate ? 'REVIEW_MANIFEST' : 'PENDING_REVIEW',
      beforeVersion: before.clientIntakeRetention?.version ?? null, afterVersion: after.clientIntakeRetention?.version ?? null,
      candidateReopenVerified: report.replayIdempotent, priorSourceReopenCompatible: null, priorRefusalPreservesState: null,
      priorSourceProofRequired: true, automaticDatabaseRestore: false, automaticPriorRestart: false,
      recoveryArtifact: null, productionActivationReady: false,
    };
    db = openReadOnly(paths.backup); await backup(db, paths.restored); db.close(); db = null; chmodSync(paths.restored, 0o600);
    report.restored = readSnapshot(paths.restored, options);
    report.restoreExact = report.restored.digest === before.digest;
    const sourceAfter = readSnapshot(source, options);
    report.originalUnchanged = sourceAfter.digest === before.digest;
    if (!report.restoreExact || !report.originalUnchanged) fail('RESTORE_OR_SOURCE_RECONCILIATION_FAILED');
    report.verified = true;
  } catch (error) {
    report.errorCode = /^[A-Z_]+$/.test(error.code || '') ? error.code : 'CLONE_REHEARSAL_FAILED';
  } finally {
    db?.close();
    try {
      report.originalUnchanged = readSnapshot(source, options).digest === before.digest;
      if (!report.originalUnchanged) { report.verified = false; report.errorCode = 'SOURCE_CHANGED_DURING_REHEARSAL'; }
    } catch { report.verified = false; report.originalUnchanged = false; report.errorCode = 'SOURCE_READBACK_UNAVAILABLE'; }
  }
  writeReport(paths.report, report);
  return report;
}

/** Evaluates trusted evidence; it never grants access, stops a process or activates a writer. */
export function evaluateWriterHandoff({ direction, before, after, ownership, notifications, native, activeDisposition } = {}) {
  const reasons = new Set(), deny = code => reasons.add(code);
  if (!['CUTOVER', 'ROLLBACK'].includes(direction) || before?.boundary !== 'CANDIDATE_ONLY' || after?.boundary !== 'CANDIDATE_ONLY' ||
      before.erpSite !== after.erpSite) deny('MATCHING_CANDIDATE_SCOPE_REQUIRED');
  if (!ownership || ownership.environment !== 'DEV' || ownership.erpSite !== before?.erpSite ||
      !ownership.ledgerId || ownership.beforeLedgerId !== ownership.ledgerId || ownership.afterLedgerId !== ownership.ledgerId ||
      !ownership.reviewId || !ownership.reviewedBy || !ownership.oldWriterId || !ownership.newWriterId ||
      ownership.oldWriterId === ownership.newWriterId || ownership.oldWriterFrozen !== true ||
      ownership.oldProcessesStopped !== true || ownership.oldSupervisorStopped !== true || ownership.activeWriterCount !== 1) {
    deny('SOLE_WRITER_FENCE_REQUIRED');
  }
  if (ownership?.sourceSnapshotDigest !== before?.digest || ownership?.targetSnapshotDigest !== after?.digest) deny('OWNERSHIP_SNAPSHOT_BINDING_REQUIRED');
  if (!native || native.verified !== true || native.complete !== true || native.erpSite !== before?.erpSite ||
      !native.beforeInventoryDigest || native.beforeInventoryDigest !== native.afterInventoryDigest ||
      native.idsPreserved !== true || native.draftSubmittedHistoryPreserved !== true ||
      native.attachmentsCommentsAssignmentsPreserved !== true) deny('COMPLETE_NATIVE_RECONCILIATION_REQUIRED');
  const receipts = Array.isArray(native?.receipts) ? native.receipts : [];
  const receiptIds = new Set();
  for (const receipt of receipts) {
    if (receiptIds.has(receipt.keyHash)) deny('DUPLICATE_NATIVE_RECEIPT');
    receiptIds.add(receipt.keyHash);
  }
  const required = new Map();
  for (const intent of [...(before?.time?.saveIntents || []), ...(after?.time?.saveIntents || [])]) {
    const old = required.get(intent.keyHash);
    if (old && (old.bodyHash !== intent.bodyHash || old.correlationHash !== intent.correlationHash || old.seconds !== intent.seconds)) deny('IMMUTABLE_SAVE_INTENT_CHANGED');
    if (['DISPATCHED', 'UNCERTAIN', 'VERIFIED'].includes(intent.state)) required.set(intent.keyHash, intent);
  }
  for (const intent of required.values()) {
    const proof = receipts.find(receipt => receipt.keyHash === intent.keyHash);
    if (!proof || proof.verified !== true || proof.readOnly !== true || proof.complete !== true ||
        !proof.documentHash || intent.documentHash && proof.documentHash !== intent.documentHash ||
        proof.bodyHash !== intent.bodyHash || proof.correlationHash !== intent.correlationHash || proof.seconds !== intent.seconds ||
        proof.docstatus !== 0) deny('ACCEPTED_OR_UNCERTAIN_WRITE_UNRECONCILED');
  }
  const oldActive = before?.time?.active || [], newActive = after?.time?.active || [];
  if (activeDisposition?.mode === 'DRAIN') {
    const drains = activeDisposition.records || [];
    if (newActive.length || drains.length !== oldActive.length) deny('ACTIVE_DRAIN_INCOMPLETE');
    for (const clock of oldActive) {
      const drained = drains.find(record => record.keyHash === clock.keyHash);
      if (!drained || drained.ownerHash !== clock.ownerHash || drained.selectionHash !== clock.selectionHash ||
          drained.nativeVerified !== true || !drained.documentHash || drained.elapsedMs < clock.elapsedMs ||
          !Number.isSafeInteger(drained.elapsedMs)) deny('ACTIVE_DRAIN_PROOF_MISMATCH');
    }
  } else if (activeDisposition?.mode === 'TRANSFER') {
    if (oldActive.some(clock => !clock.transferable) || digest(oldActive) !== digest(newActive) ||
        activeDisposition.immutableOwnership !== true || activeDisposition.newWriterCanResume !== true) deny('ACTIVE_TRANSFER_UNVERIFIED');
  } else if (oldActive.length || newActive.length) deny('ACTIVE_DISPOSITION_REQUIRED');
  if (!notifications || notifications.environment !== 'DEV' || notifications.erpSite !== before?.erpSite ||
      notifications.activeIntakeProducerCount !== 1 || notifications.oldProducerFrozen !== true ||
      notifications.historicalReplayCount !== 0 || !notifications.beforeCursorDigest ||
      notifications.beforeCursorDigest !== notifications.afterCursorDigest ||
      !notifications.beforeConsumersDigest || notifications.beforeConsumersDigest !== notifications.afterConsumersDigest ||
      notifications.hafilatUnchanged !== true) deny('SINGLE_NOTIFICATION_PRODUCER_REQUIRED');
  return { direction, readyForOperatorReview: reasons.size === 0, performed: false, productionAuthorized: false,
    reasons: [...reasons].sort(), sourceSnapshotDigest: before?.digest || null, targetSnapshotDigest: after?.digest || null };
}

async function cli(args) {
  const [command, manifestPath, sourcePath, outputDirectory] = args;
  if (command !== 'rehearse' || !manifestPath || !sourcePath || !outputDirectory || args.length !== 4) {
    fail('USAGE_rehearse_MANIFEST_SOURCE_NEW_OUTPUT_DIRECTORY');
  }
  assertNoSymlink(manifestPath);
  const stat = lstatSync(manifestPath);
  if (!stat.isFile() || stat.size > 65536 || (stat.mode & 0o077)) fail('PRIVATE_MANIFEST_REQUIRED');
  const result = await rehearseCandidateMigration({ sourcePath, outputDirectory,
    manifest: JSON.parse(readFileSync(manifestPath, 'utf8')) });
  process.stdout.write(JSON.stringify({ verified: result.verified, readyForCutover: false,
    errorCode: result.errorCode || null, report: result.paths.report }) + '\n');
  if (!result.verified) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  cli(process.argv.slice(2)).catch(error => { process.stderr.write((error.code || 'REHEARSAL_FAILED') + '\n'); process.exitCode = 1; });
}
