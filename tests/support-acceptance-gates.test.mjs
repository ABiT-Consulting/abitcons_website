import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { acceptanceRecordDigest, assessAcceptanceRecord, evaluateAcceptance, validateAcceptanceRegister }
  from '../scripts/support-acceptance-gates.mjs';

// These objects exercise the evidence validator only. They are never installed
// evidence and are not added to the real register's empty acceptanceRecords.
const base = JSON.parse(readFileSync(new URL('../docs/support-v2/acceptance-register.json', import.meta.url), 'utf8'));
const COMMIT = 'a'.repeat(40), HASH = 'b'.repeat(64), SITE = 'https://synthetic-evidence-erp.test';
const START = '2026-12-02T08:00:00Z', END = '2026-12-02T08:05:00Z';
const clone = value => structuredClone(value);
function registry() {
  const register = clone(base);
  register.acceptanceTarget = { environment: 'DEV', verified: true, origin: 'https://synthetic-dev.test', erpSite: SITE,
    sourceCommit: COMMIT, scopeId: 'synthetic-reviewed-scope', approvedDevProjectIds: ['DEV-PROJECT'] };
  register.baselineTarget = { environment: 'PRODUCTION', readOnly: true, verified: true, origin: 'https://synthetic-baseline.test', erpSite: SITE,
    sourceCommit: COMMIT, scopeId: 'synthetic-baseline-scope', clientCompany: 'CHT' };
  return register;
}
const policy = (register, id) => register.tests.find(row => row.id === id);
const target = (register, id) => id === 'T01' ? register.baselineTarget : register.acceptanceTarget;
function reviewed(record) {
  record.review = { verified: true, reviewedBy: 'synthetic-validator-test-reviewer', reviewedAt: '2026-12-02T08:10:00Z',
    recordHash: acceptanceRecordDigest(record) };
  return record;
}
function artifact(record, kind, extra = {}) {
  return { id: kind, kind, sha256: HASH, uri: 'artifact://synthetic-validator/' + record.testId + '/' + kind,
    capturedAt: END, observed: true, synthetic: false, targetOrigin: record.target.origin, sourceCommit: COMMIT,
    erpSite: SITE, scopeId: record.target.scopeId, actorIds: record.actors.map(actor => actor.id), ...extra };
}
function recordFor(register, id) {
  const test = policy(register, id), where = target(register, id);
  const roles = test.requiredRoles.length ? test.requiredRoles : [null];
  const actors = roles.map((role, index) => ({ id: 'actor-' + index, erpUser: String(role || 'operator').toLowerCase() + '@synthetic.test',
    kind: role ? 'ERP_IDENTITY' : 'OPERATOR', name: role || 'Authorized host operator', role, company: 'CHT', erpSite: SITE,
    verified: true, authorizedAt: START, authorizationArtifactId: 'AUTHORIZATION' }));
  const record = { id: 'validator-' + id, testId: id, result: 'PASS', synthetic: false,
    executionKind: id === 'T01' ? 'INSTALLED_READ_ONLY' : ['T27','T28'].includes(id) ? 'PHYSICAL_DEVICE' : 'INSTALLED_DEV',
    readOnly: id === 'T01', sourceCommit: COMMIT, target: clone(where),
    scope: { projectIds: ['DEV-PROJECT'], taskIds: ['DEV-TASK'], companyIds: ['DEV Company'] },
    startedAt: START, completedAt: END, actors, artifacts: [], assertions: [], readbacks: [], messages: [], approvals: [] };
  record.artifacts = [...new Set(['SOURCE_RUNTIME','AUTHORIZATION',...test.requiredArtifactKinds])].map(kind => artifact(record, kind));
  record.runtime = { observed: true, deployed: true, sourceCommit: COMMIT, origin: where.origin,
    deploymentId: 'observed-deployment', assetHash: HASH, artifactId: 'SOURCE_RUNTIME', databaseEngine: 'MariaDB', schemaHash: HASH,
    hostingPlatform: 'Windows/IIS', activeBinding: 'synthetic-baseline.test:443', processOrService: 'Existing IIS pool',
    deployedPath: 'C:\\inetpub\\Support', bridgeRevision: COMMIT, effectiveBridgeDestination: 'https://synthetic-backend.test',
    backendRevision: COMMIT, backendSourcePath: 'C:\\Code\\Support', localChangesHash: HASH };
  record.assertions = test.requiredScenarios.map(scenario => ({ scenario, result: 'PASS',
    expected: { fixtureObservation: 'matching synthetic validator input' }, actual: { fixtureObservation: 'matching synthetic validator input' },
    artifactIds: [test.requiredArtifactKinds[0]] }));
  const owner = actors.find(actor => actor.role === 'Assignee') || actors.find(actor => actor.role === 'Admin') || actors[0];
  for (const kind of test.requiredNativeReadbacks) {
    const value = kind === 'NATIVE_TASK' ? { taskId: 'DEV-TASK', projectId: 'DEV-PROJECT', company: 'DEV Company' } :
      kind === 'NATIVE_ASSIGNMENT' ? { taskId: 'DEV-TASK', assignee: owner.erpUser, nativeToDoId: 'NATIVE-TODO-1', status: 'Open' } :
      { timesheetId: 'NATIVE-TIMESHEET-1', erpUser: owner.erpUser, employee: 'NATIVE-EMPLOYEE-1', company: 'DEV Company',
        seconds: 60, docstatus: 0, isBillable: false, billableHours: 0,
        rows: [{ taskId: 'DEV-TASK', projectId: 'DEV-PROJECT', applicationId: 'APP-FROZEN-1', activity: 'Support',
          fromUtc: START, toUtc: '2026-12-02T08:01:00Z', seconds: 60 }] };
    record.readbacks.push({ id: 'readback-' + kind, kind, verified: true, readOnly: true, complete: true, erpSite: SITE,
      artifactId: kind, expected: clone(value), actual: clone(value), observedAt: END,
      immutableAttributionVerified: true, nativeTimeSchema: { timeZone: 'America/Adak', hoursPrecision: 3, revision: 'reviewed-schema' } });
  }
  return reviewed(record);
}
const assess = (register, record) => assessAcceptanceRecord(policy(register, record.testId), record,
  target(register, record.testId), register.baselineTarget);
function providerMessages(record, channels = ['WHATSAPP','EMAIL'], recipients = ['c'.repeat(64)]) {
  record.approvals = [{ id: 'approved-recipients', kind: 'REAL_RECIPIENT_MESSAGES', status: 'APPROVED', approvedBy: 'named-test-approver',
    approvedAt: '2026-12-02T07:59:00Z', scopeId: record.target.scopeId, channels, recipientHashes: recipients,
    evidenceUri: 'artifact://synthetic-validator/approval' }];
  record.messages = recipients.flatMap((recipientHash, index) => channels.map(channel => ({ channel, recipientHash, verified: true,
    observedProviderReceipt: true, realRecipient: true, status: 'DELIVERED', providerMessageId: 'provider-' + index + '-' + channel,
    artifactId: 'MESSAGE_DELIVERY', approvalId: 'approved-recipients', purpose: 'ASSIGNEE_NOTICE', eventId: 'event-one' })));
  return record;
}
function device(record, kind, index = 0) {
  return { kind, physical: true, deviceIdHash: String(index + 1).repeat(64), osVersion: 'approved-version', installed: true,
    packageSha256: HASH, packageId: 'ai.abit.synthetic.support', targetOrigin: record.target.origin,
    signatureVerified: true, permissionsVerified: true, recoveryVerified: true, upgradeVerified: true,
    nativeBinary: kind.startsWith('NATIVE_'), distributionApproved: true, backgroundResumeVerified: true };
}
function addDevices(record, kinds) {
  record.artifacts = record.artifacts.filter(item => item.kind !== 'DEVICE');
  kinds.forEach((kind, index) => record.artifacts.push(artifact(record, 'DEVICE', { id: 'device-' + index, device: device(record, kind, index) })));
  const signature = record.artifacts.find(item => item.kind === 'PACKAGE_SIGNATURE');
  if (signature) Object.assign(signature, { packageSha256: HASH, signatureVerified: true });
  const ipa = record.artifacts.find(item => item.kind === 'NATIVE_IPA');
  if (ipa) Object.assign(ipa, { bundleId: 'ai.abit.synthetic.support', distributionApprovalRef: 'approved-apple-route' });
  return record;
}

test('W15 exact specification/register preserves 28 acceptance cases, 20 areas and 16 packages with zero installed passes', () => {
  assert.equal(validateAcceptanceRegister(base), true);
  const report = evaluateAcceptance(base);
  assert.equal(base.supportingEvidence.find(row => row.buildId === 10741).passed, 540);
  assert.equal(base.acceptanceRecords.length, 0);
  assert.deepEqual(report.counts, { totalPackages: 16, fullAcceptanceCompleted: 0,
    installedAcceptancePassed: 0, totalAcceptanceTests: 28, auditAreasAccepted: 0, totalAuditAreas: 20 });
  assert.equal(report.complete, false); assert.deepEqual(report.performedActions, []);
  assert.ok(report.packages.every(row => row.erpStatusUpdated === false));
});

test('W15 cannot quietly remove native iOS, change approved wording or create a Team Lead product role', () => {
  const missing = clone(base); missing.tests.pop(); assert.throws(() => validateAcceptanceRegister(missing), /EXACT_T01_T28/);
  const text = clone(base); text.tests[27].criterion = 'PWA is enough'; assert.throws(() => validateAcceptanceRegister(text), /APPROVED_CRITERIA_CHANGED/);
  const roles = clone(base); roles.businessRules.productRoles.push('Team Lead'); assert.throws(() => validateAcceptanceRegister(roles), /SETTLED_BUSINESS_RULES_CHANGED/);
  const weakened = clone(base); weakened.tests[27].physicalDeviceKinds = []; assert.throws(() => validateAcceptanceRegister(weakened), /ACCEPTANCE_POLICY_CHANGED/);
});

test('W15 package dependencies, ERP links and all audit areas are pinned to the approved scope', () => {
  const weakened = clone(base); weakened.packages.find(row => row.id === 'W13').tests = ['T27'];
  assert.throws(() => validateAcceptanceRegister(weakened), /APPROVED_PACKAGE_AUDIT_GATE_MAPPING_CHANGED/);
  const missingArea = clone(base); missingArea.auditAreas.pop(); assert.throws(() => validateAcceptanceRegister(missingArea), /EXACT_SP01_SP20/);
  const link = clone(base); link.packages[0].taskId = 'TASK-2026-99999';
  assert.throws(() => validateAcceptanceRegister(link), /APPROVED_PACKAGE_AUDIT_GATE_MAPPING_CHANGED/);
});

test('W15 successful build, source presence and synthetic fixtures cannot satisfy installed acceptance', () => {
  const r = registry();
  for (const executionKind of ['BUILD_SUCCESS','SOURCE_PRESENT','SYNTHETIC_CI','TEST_FIXTURE']) {
    const record = recordFor(r, 'T21'); record.executionKind = executionKind; record.synthetic = true; reviewed(record);
    const result = assess(r, record); assert.equal(result.accepted, false); assert.ok(result.issues.includes('INSTALLED_EXECUTION_REQUIRED'));
  }
});

test('W15 exact deployed actor/scope/artifacts and full native time proof satisfy only the tested criterion shape', () => {
  const r = registry(), record = recordFor(r, 'T21');
  const result = assess(r, record); assert.equal(result.accepted, true, JSON.stringify(result));
  const report = evaluateAcceptance(r, { records: [record] });
  assert.equal(report.counts.installedAcceptancePassed, 1); assert.equal(report.counts.fullAcceptanceCompleted, 0);
  assert.equal(report.complete, false); assert.equal(report.packages.find(row => row.id === 'W16').accepted, false);
});

test('W15 source tracing permits a verified Windows/IIS and non-SQLite origin without assuming Linux or SQLite', () => {
  const r = registry(), record = recordFor(r, 'T01');
  assert.equal(assess(r, record).accepted, true, JSON.stringify(assess(r, record)));
  record.runtime.backendRevision = ''; reviewed(record);
  assert.ok(assess(r, record).issues.includes('FRONTEND_BRIDGE_BACKEND_SCHEMA_RECONCILIATION_REQUIRED'));
});

test('W15 native time requires exact duration, owner, immutable attribution, Draft and non-billable readback', () => {
  const r = registry();
  for (const mutate of [
    proof => { proof.actual.seconds = 61; },
    proof => { proof.expected.erpUser = proof.actual.erpUser = 'foreign@synthetic.test'; },
    proof => { proof.expected.docstatus = proof.actual.docstatus = 1; },
    proof => { proof.expected.isBillable = proof.actual.isBillable = true; },
    proof => { proof.immutableAttributionVerified = false; },
    proof => { proof.expected.rows[0].seconds = proof.actual.rows[0].seconds = 61; proof.expected.seconds = proof.actual.seconds = 61; },
  ]) {
    const record = recordFor(r, 'T21'), native = record.readbacks.find(proof => proof.kind === 'NATIVE_TIMESHEET');
    mutate(native); reviewed(record); assert.equal(assess(r, record).accepted, false);
  }
});

function employeeOptionalRecord(register) {
  const record = recordFor(register, 'T21');
  const proof = record.readbacks.find(row => row.kind === 'NATIVE_TIMESHEET');
  proof.expected.employee = proof.actual.employee = null;
  record.artifacts.push(artifact(record, 'NATIVE_TIME_SCHEMA'), artifact(record, 'NATIVE_EMPLOYEE_LOOKUP'));
  Object.assign(proof.nativeTimeSchema, { verified: true, reviewed: true, erpSite: SITE,
    artifactId: 'NATIVE_TIME_SCHEMA', observedAt: END,
    identity: { version: 1, revision: 'reviewed-installed-identity', doctype: 'Timesheet',
      userField: 'user', userFieldType: 'Link', userOptions: 'User', userReadOnly: true,
      employeeField: 'employee', employeeFieldType: 'Link', employeeOptions: 'Employee', employeeRequired: false,
      companyField: 'company', companyFieldType: 'Link', companyOptions: 'Company' } });
  proof.employeeLookup = { verified: true, readOnly: true, complete: true, erpSite: SITE,
    erpUser: proof.actual.erpUser, company: proof.actual.company, matches: [],
    artifactId: 'NATIVE_EMPLOYEE_LOOKUP', observedAt: END };
  return reviewed(record);
}
test('W15 optional Employee needs actual reviewed schema and exact empty native User lookup', () => {
  const r = registry(), record = employeeOptionalRecord(r);
  assert.equal(assess(r, record).accepted, true, JSON.stringify(assess(r, record)));
  const result = evaluateAcceptance(r, { records: [record] });
  assert.equal(result.counts.installedAcceptancePassed, 1);
  assert.equal(result.counts.fullAcceptanceCompleted, 0);
  assert.equal(result.complete, false);
  assert.equal(base.acceptanceRecords.length, 0);
});
test('W15 missing Employee cannot be accepted from absent, foreign, stale or incomplete metadata', () => {
  const r = registry();
  for (const mutate of [
    proof => { proof.expected.employee = proof.actual.employee = undefined; },
    proof => { proof.expected.employee = proof.actual.employee = ''; },
    proof => { proof.nativeTimeSchema.verified = false; },
    proof => { proof.nativeTimeSchema.reviewed = false; },
    proof => { proof.nativeTimeSchema.erpSite = 'https://foreign.test'; },
    proof => { proof.nativeTimeSchema.identity.employeeRequired = true; },
    proof => { proof.nativeTimeSchema.identity.userOptions = 'Employee'; },
    proof => { proof.nativeTimeSchema.identity = null; },
    proof => { proof.nativeTimeSchema.artifactId = 'missing'; },
    proof => { proof.nativeTimeSchema.observedAt = '2026-01-01T00:00:00Z'; },
    proof => { proof.employeeLookup = null; },
    proof => { proof.employeeLookup.complete = false; },
    proof => { proof.employeeLookup.readOnly = false; },
    proof => { proof.employeeLookup.erpUser = 'foreign@synthetic.test'; },
    proof => { proof.employeeLookup.company = 'Other Company'; },
    proof => { proof.employeeLookup.matches = [{ name: 'EMPLOYEE-EXISTS' }]; },
    proof => { proof.employeeLookup.artifactId = 'missing'; },
    proof => { proof.employeeLookup.observedAt = '2026-01-01T00:00:00Z'; },
  ]) {
    const record = employeeOptionalRecord(r), proof = record.readbacks.find(row => row.kind === 'NATIVE_TIMESHEET');
    mutate(proof); reviewed(record);
    assert.equal(assess(r, record).accepted, false);
    assert.ok(assess(r, record).issues.includes('DRAFT_NONBILLABLE_TIME_IDENTITY_REQUIRED'));
  }
});

test('W15 stale actors, foreign record scope, unknown deployment or changed source commit cannot close a criterion', () => {
  const r = registry();
  for (const mutate of [
    record => { record.actors[0].authorizedAt = '2026-12-01T08:00:00Z'; },
    record => { record.scope.projectIds = ['UNAPPROVED-PROJECT']; },
    record => { record.runtime.deployed = false; },
    record => { record.sourceCommit = 'f'.repeat(40); },
    record => { record.target.origin = 'https://another.test'; },
    record => { record.artifacts[0].capturedAt = '2020-01-01T00:00:00Z'; },
  ]) {
    const record = recordFor(r, 'T21'); mutate(record); reviewed(record); assert.equal(assess(r, record).accepted, false);
  }
});

test('W15 every required scenario and the exact immutable review hash are mandatory', () => {
  const r = registry(), changed = recordFor(r, 'T21'); changed.runtime.assetHash = 'd'.repeat(64);
  assert.ok(assess(r, changed).issues.includes('BOUND_EVIDENCE_REVIEW_REQUIRED'));
  const incomplete = recordFor(r, 'T21'); incomplete.assertions.pop(); reviewed(incomplete);
  assert.ok(assess(r, incomplete).issues.some(issue => issue.startsWith('EXPECTED_ACTUAL_SCENARIO_PROOF_REQUIRED')));
});

test('W15 Client baseline requires all five screens at mobile and desktop before/after; health/login is insufficient', () => {
  const r = registry(), record = recordFor(r, 'T02');
  assert.equal(assess(r, record).accepted, false);
  record.artifacts = record.artifacts.filter(item => item.kind !== 'CLIENT_VISUAL_BASELINE');
  for (const phase of ['BEFORE','AFTER']) for (const viewport of ['MOBILE','DESKTOP']) for (const screen of ['dashboard','tasks','new-ticket','projects','account']) {
    record.artifacts.push(artifact(record, 'CLIENT_VISUAL_BASELINE', { id: phase + '-' + viewport + '-' + screen, phase, viewport, screen,
      targetOrigin: phase === 'BEFORE' ? r.baselineTarget.origin : record.target.origin }));
  }
  for (const assertion of record.assertions) assertion.artifactIds = [record.artifacts.find(item => item.kind === 'CLIENT_VISUAL_BASELINE').id];
  reviewed(record); assert.equal(assess(r, record).accepted, true, JSON.stringify(assess(r, record)));
  record.artifacts.find(item => item.screen === 'account').screen = 'login'; reviewed(record);
  assert.equal(assess(r, record).accepted, false);
});

test('W15 WhatsApp full acceptance needs approved exact recipients, delivered ACK and both assignee channels', () => {
  const r = registry(), record = providerMessages(recordFor(r, 'T16'));
  record.messages.push({ ...record.messages[0], providerMessageId: 'ack-original', purpose: 'ACK' });
  reviewed(record); assert.equal(assess(r, record).accepted, true, JSON.stringify(assess(r, record)));
  const unapproved = clone(record); unapproved.approvals = []; reviewed(unapproved);
  assert.ok(assess(r, unapproved).issues.includes('SCOPED_REAL_RECIPIENT_APPROVAL_REQUIRED'));
  const acceptedOnly = clone(record); acceptedOnly.messages.forEach(message => { message.status = 'ACCEPTED'; }); reviewed(acceptedOnly);
  assert.equal(assess(r, acceptedOnly).accepted, false);
  const noAck = clone(record); noAck.messages = noAck.messages.filter(message => message.purpose !== 'ACK'); reviewed(noAck);
  assert.ok(assess(r, noAck).issues.includes('SAME_CHANNEL_ACK_AND_ASSIGNEE_NOTICES_REQUIRED'));
});

test('W15 all-Admin delivery cannot be replaced by static recipients or duplicate provider receipts', () => {
  const r = registry(), recipients = ['c'.repeat(64),'d'.repeat(64)];
  const record = providerMessages(recordFor(r, 'T12'), ['WHATSAPP','EMAIL'], recipients);
  record.adminRoster = { verified: true, complete: true, recipientHashes: recipients, eventId: 'event-one', artifactId: 'NOTIFICATION_ROSTER' };
  reviewed(record); assert.equal(assess(r, record).accepted, true, JSON.stringify(assess(r, record)));
  const missing = clone(record); missing.messages.pop(); reviewed(missing);
  assert.ok(assess(r, missing).issues.includes('EXACT_ADMIN_CHANNEL_FANOUT_REQUIRED'));
  const duplicate = clone(record); duplicate.messages.push(clone(duplicate.messages[0])); reviewed(duplicate);
  assert.ok(assess(r, duplicate).issues.includes('EXACT_ADMIN_CHANNEL_FANOUT_REQUIRED'));
});

test('W15 signed native iPhone/iPad physical proof cannot be replaced by PWA or simulator output', () => {
  const r = registry(), record = addDevices(recordFor(r, 'T28'), ['NATIVE_IPHONE','NATIVE_IPAD']);
  reviewed(record); assert.equal(assess(r, record).accepted, true, JSON.stringify(assess(r, record)));
  const pwa = clone(record); pwa.artifacts.filter(item => item.kind === 'DEVICE').forEach(item => { item.device.kind = 'PWA_MOBILE'; item.device.nativeBinary = false; }); reviewed(pwa);
  assert.equal(assess(r, pwa).accepted, false);
  const simulator = clone(record); simulator.artifacts.filter(item => item.kind === 'DEVICE').forEach(item => { item.device.physical = false; }); reviewed(simulator);
  assert.equal(assess(r, simulator).accepted, false);
});

test('W15 timer sleep/restart acceptance requires two distinct physical devices and native exact proof', () => {
  const r = registry(), record = addDevices(recordFor(r, 'T22'), ['WINDOWS','ANDROID']);
  reviewed(record); assert.equal(assess(r, record).accepted, true, JSON.stringify(assess(r, record)));
  const duplicate = clone(record), devices = duplicate.artifacts.filter(item => item.kind === 'DEVICE');
  devices[1].device.deviceIdHash = devices[0].device.deviceIdHash; reviewed(duplicate);
  assert.ok(assess(r, duplicate).issues.includes('TWO_PHYSICAL_DEVICES_REQUIRED'));
});

test('W15 manual current-ToDo evidence cannot stand in for historical intervals and complete native overlap', () => {
  const r = registry(), record = recordFor(r, 'T24');
  record.manualHistory = { verified: true, complete: true, coversWholeInterval: true, sourceKind: 'CURRENT_TODO',
    localOverlapVerified: true, allNativeOverlapPagesVerified: true, maxMinutes: 720, historyDays: 31, artifactId: 'MANUAL_HISTORY' };
  reviewed(record); assert.ok(assess(r, record).issues.includes('HISTORICAL_ASSIGNMENT_AND_ERP_OVERLAP_REQUIRED'));
  record.manualHistory.sourceKind = 'REVIEWED_HISTORICAL_ADAPTER'; reviewed(record);
  assert.equal(assess(r, record).accepted, true, JSON.stringify(assess(r, record)));
});

test('W15 installed sole-writer and accepted-write rollback evidence remain mandatory beyond timer fixtures', () => {
  const r = registry(), record = recordFor(r, 'T25');
  assert.ok(assess(r, record).issues.includes('INSTALLED_SOLE_WRITER_ROLLBACK_REQUIRED'));
  record.writerHandoff = { observed: true, activeWriterCount: 1, oldWriterFenced: true,
    nativeAcceptedWritesReconciled: true, rollbackRehearsed: true, artifactId: 'MIGRATION_REHEARSAL' };
  reviewed(record); assert.equal(assess(r, record).accepted, true, JSON.stringify(assess(r, record)));
  record.writerHandoff.activeWriterCount = 2; reviewed(record); assert.equal(assess(r, record).accepted, false);
});

test('W15 later failed evidence supersedes an earlier pass and duplicate evidence IDs fail closed', () => {
  const r = registry(), earlier = recordFor(r, 'T21'), later = clone(earlier);
  later.id = 'later-failed-run'; later.completedAt = '2026-12-02T08:06:00Z'; later.result = 'FAIL'; reviewed(later);
  const report = evaluateAcceptance(r, { records: [earlier,later] });
  assert.equal(report.tests.find(row => row.id === 'T21').accepted, false);
  assert.throws(() => evaluateAcceptance(r, { records: [earlier,clone(earlier)] }), /DUPLICATE_EVIDENCE_ID/);
});

test('W15 secret values or credential-bearing artifact links are rejected from evidence', () => {
  const r = registry(), record = recordFor(r, 'T21'); record.password = 'DO-NOT-EMIT'; reviewed(record);
  assert.ok(assess(r, record).issues.includes('SECRET_CONTENT_FORBIDDEN'));
  const url = recordFor(r, 'T21'); url.artifacts[0].uri = 'https://evidence.test/file?access_token=not-allowed'; reviewed(url);
  assert.ok(assess(r, url).issues.some(issue => issue.startsWith('OBSERVED_ARTIFACT_BINDING_REQUIRED')));
});
