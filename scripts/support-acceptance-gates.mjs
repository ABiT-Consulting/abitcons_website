import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeSupportTimeIdentityPolicy } from '../server/support-time-identity.js';

export const SPECIFICATION_SHA256 = '3c5e9576615af661d747b6059844e35619726f5d6e93e8c810aebbfb3fc310ae';
export const REQUIREMENTS_SHA256 = '577cd30424426e9a39a630d821b42ccd60ac477ba5184340c8742dba2779aa8c';
export const POLICY_SHA256 = '6b07d214c9aa48b8ff583b24139e1c6859a447aa5533c07d6fb8fb55a19952db';
export const STRUCTURE_SHA256 = '97c8ddf5df7a28200a4bfdccc2b2f34b437997144c2934266da2387ce4bd9799';
const IDS = Array.from({ length: 28 }, (_, index) => 'T' + String(index + 1).padStart(2, '0'));
const PACKAGES = Array.from({ length: 16 }, (_, index) => 'W' + String(index + 1).padStart(2, '0'));
const POLICY_FIELDS = ['id', 'requiredArtifactKinds', 'requiredScenarios', 'requiredRoles', 'requiredNativeReadbacks', 'requiredDeliveryChannels', 'physicalDeviceKinds'];
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ?
  Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value === undefined ? { missing: true } : value))).digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const commit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 500 && !/[\u0000-\u001f\u007f]/.test(value);
const instant = value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const equal = (left, right) => hash(left) === hash(right);
const noSecrets = value => {
  if (!value || typeof value !== 'object') return true;
  return Object.entries(value).every(([key, child]) => !/^(password|passwd|otp|authorization|cookie|cookies|access_token|refresh_token|api_secret|api_key|private_key|credential_value)$/i.test(key) && noSecrets(child));
};
const safeUri = value => {
  if (!text(value)) return false;
  try {
    const url = new URL(value);
    return ['https:', 'artifact:', 'erp-file:'].includes(url.protocol) && !url.username && !url.password &&
      ![...url.searchParams.keys()].some(key => /token|secret|password|signature|api.?key|^sig$|^code$/i.test(key));
  } catch { return false; }
};
const httpsOrigin = value => {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && url.origin === value; }
  catch { return false; }
};
const add = (set, code, detail) => set.add(detail ? code + ':' + detail : code);
export const acceptanceRecordDigest = record => {
  const { review, ...observed } = record;
  return hash(observed);
};

/** Source-backed policy integrity; this is not a credential or authority grant. */
export function validateAcceptanceRegister(register) {
  if (!object(register) || register.version !== 1 || register.project !== 'PROJ-0189' ||
      register.specification?.sha256 !== SPECIFICATION_SHA256 || register.specification?.version !== '2.0') throw Error('SPECIFICATION_IDENTITY_MISMATCH');
  if (!Array.isArray(register.tests) || !equal(register.tests.map(row => row.id), IDS)) throw Error('EXACT_T01_T28_REQUIRED');
  const criteria = Object.fromEntries(register.tests.map(row => [row.id, row.criterion]));
  if (hash(criteria) !== REQUIREMENTS_SHA256 || register.requirementsDigest !== REQUIREMENTS_SHA256) throw Error('APPROVED_CRITERIA_CHANGED');
  const policy = register.tests.map(row => Object.fromEntries(POLICY_FIELDS.map(key => [key, row[key]])));
  if (hash(policy) !== POLICY_SHA256 || register.policyDigest !== POLICY_SHA256) throw Error('ACCEPTANCE_POLICY_CHANGED');
  if (!Array.isArray(register.packages) || !equal(register.packages.map(row => row.id), PACKAGES)) throw Error('EXACT_W01_W16_REQUIRED');
  for (const pkg of register.packages) {
    if (!Array.isArray(pkg.tests) || pkg.tests.some(id => !IDS.includes(id)) || !Array.isArray(pkg.dependencies) ||
        pkg.dependencies.some(id => !PACKAGES.includes(id) || id >= pkg.id) || !/^TASK-2026-\d{5}$/.test(pkg.taskId)) throw Error('INVALID_PACKAGE_MAPPING');
  }
  const areas = Array.from({ length: 20 }, (_, index) => 'SP-' + String(index + 1).padStart(2, '0'));
  if (!Array.isArray(register.auditAreas) || !equal(register.auditAreas.map(row => row.id), areas) ||
      register.auditAreas.some(row => !row.tests.length || row.tests.some(id => !IDS.includes(id)))) throw Error('EXACT_SP01_SP20_REQUIRED');
  const structure = {
    packages: register.packages.map(row => Object.fromEntries(['id','taskId','dependencies','tests'].map(key => [key, row[key]]))),
    auditAreas: register.auditAreas.map(row => Object.fromEntries(['id','area','tests'].map(key => [key, row[key]]))),
    releaseGates: register.releaseGates?.map(row => Object.fromEntries(['id','packages'].map(key => [key, row[key]]))),
  };
  if (hash(structure) !== STRUCTURE_SHA256 || register.structureDigest !== STRUCTURE_SHA256) throw Error('APPROVED_PACKAGE_AUDIT_GATE_MAPPING_CHANGED');
  const rules = register.businessRules;
  if (!equal(rules?.productRoles, ['Client', 'Assignee', 'Admin']) || rules.adminIncludesAssignee !== true ||
      rules.separateTeamLeadRole !== false || rules.clientWorkflowUnchanged !== true || rules.internalDataPrivate !== true ||
      rules.reuseDevPulseWriter !== true || rules.reuseHafilatWithoutMutation !== true || rules.productionRequiresApproval !== true ||
      rules.realRecipientsRequireApproval !== true) throw Error('SETTLED_BUSINESS_RULES_CHANGED');
  return true;
}

function verifiedNativeEmployee(readback, value, record, artifactIds) {
  if (text(value.employee)) return true;
  // Absence is an explicit native result, never inferred from a missing field.
  if (value.employee !== null) return false;
  const schema = readback.nativeTimeSchema, lookup = readback.employeeLookup;
  const observedDuring = observedAt => instant(observedAt) &&
    Date.parse(observedAt) >= Date.parse(record.startedAt) && Date.parse(observedAt) <= Date.parse(record.completedAt);
  if (schema?.verified !== true || schema.reviewed !== true || schema.erpSite !== record.target.erpSite ||
      !artifactIds.has(schema.artifactId) || !observedDuring(schema.observedAt) ||
      lookup?.verified !== true || lookup.readOnly !== true || lookup.complete !== true ||
      lookup.erpSite !== record.target.erpSite || lookup.erpUser !== value.erpUser || lookup.company !== value.company ||
      !Array.isArray(lookup.matches) || lookup.matches.length !== 0 ||
      !artifactIds.has(lookup.artifactId) || !observedDuring(lookup.observedAt)) return false;
  try {
    return normalizeSupportTimeIdentityPolicy(schema.identity)?.employeeRequired === false;
  } catch { return false; }
}

function validateNativeReadback(readback, kind, record, artifactIds, issues) {
  if (!object(readback) || readback.kind !== kind || readback.verified !== true || readback.readOnly !== true ||
      readback.complete !== true || readback.erpSite !== record.target.erpSite || !artifactIds.has(readback.artifactId) ||
      !object(readback.expected) || !Object.keys(readback.expected).length || !object(readback.actual) ||
      !equal(readback.expected, readback.actual) || !instant(readback.observedAt) ||
      Date.parse(readback.observedAt) < Date.parse(record.startedAt) || Date.parse(readback.observedAt) > Date.parse(record.completedAt)) {
    add(issues, 'EXACT_NATIVE_READBACK_REQUIRED', kind); return;
  }
  const value = readback.actual;
  if (kind === 'NATIVE_TASK' && (!text(value.taskId) || !text(value.projectId) || !text(value.company) ||
      !record.scope?.taskIds?.includes(value.taskId) || !record.scope?.projectIds?.includes(value.projectId) || !record.scope?.companyIds?.includes(value.company))) add(issues, 'NATIVE_TASK_IDENTITY_REQUIRED');
  if (kind === 'NATIVE_ASSIGNMENT') {
    const assigned = text(value.taskId) && text(value.assignee) && text(value.nativeToDoId) && value.status === 'Open' &&
      record.scope?.taskIds?.includes(value.taskId) && (Array.isArray(record.actors) ? record.actors : []).some(actor => actor.erpUser === value.assignee && ['Assignee','Admin'].includes(actor.role));
    const denied = text(value.taskId) && record.scope?.taskIds?.includes(value.taskId) && value.assignmentCount === 0 && Array.isArray(value.assignments) && value.assignments.length === 0;
    if (!assigned && !denied) add(issues, 'EXACT_OPEN_TODO_OR_VERIFIED_DENIAL_REQUIRED');
  }
  if (kind === 'NATIVE_TIMESHEET') {
    if (!text(value.timesheetId) || !text(value.erpUser) || !verifiedNativeEmployee(readback, value, record, artifactIds) || !text(value.company) ||
        !(Array.isArray(record.actors) ? record.actors : []).some(actor => actor.erpUser === value.erpUser && ['Assignee','Admin'].includes(actor.role)) || !record.scope?.companyIds?.includes(value.company) ||
        !Number.isSafeInteger(value.seconds) || value.seconds <= 0 || value.docstatus !== 0 ||
        value.isBillable !== false || value.billableHours !== 0 || !Array.isArray(value.rows) || !value.rows.length ||
        readback.immutableAttributionVerified !== true || !text(readback.nativeTimeSchema?.timeZone) ||
        !Number.isInteger(readback.nativeTimeSchema?.hoursPrecision) || readback.nativeTimeSchema.hoursPrecision < 0 ||
        readback.nativeTimeSchema.hoursPrecision > 9 || !text(readback.nativeTimeSchema?.revision)) {
      add(issues, 'DRAFT_NONBILLABLE_TIME_IDENTITY_REQUIRED'); return;
    }
    let seconds = 0;
    for (const row of value.rows) {
      if (!text(row.taskId) || !text(row.projectId) || !text(row.applicationId) || !text(row.activity) ||
          !record.scope?.taskIds?.includes(row.taskId) || !record.scope?.projectIds?.includes(row.projectId) ||
          !instant(row.fromUtc) || !instant(row.toUtc) || !Number.isSafeInteger(row.seconds) || row.seconds <= 0 ||
          Date.parse(row.toUtc) - Date.parse(row.fromUtc) !== row.seconds * 1000) add(issues, 'EXACT_TIME_ROW_REQUIRED');
      seconds += row.seconds;
    }
    if (seconds !== value.seconds) add(issues, 'NATIVE_TIME_TOTAL_MISMATCH');
  }
}

function validateMessages(test, record, artifactIds, issues) {
  const messages = Array.isArray(record.messages) ? record.messages : [];
  const approvals = Array.isArray(record.approvals) ? record.approvals : [];
  const delivery = message => message.verified === true && message.observedProviderReceipt === true &&
    message.status === 'DELIVERED' && text(message.providerMessageId) && sha(message.recipientHash) && artifactIds.has(message.artifactId);
  for (const channel of test.requiredDeliveryChannels) {
    if (!messages.some(message => message.channel === channel && delivery(message))) add(issues, 'DELIVERED_CHANNEL_RECEIPT_REQUIRED', channel);
  }
  for (const message of messages) {
    if (message.realRecipient !== true || !delivery(message)) { add(issues, 'REAL_PROVIDER_DELIVERY_UNVERIFIED'); continue; }
    const approval = approvals.find(item => item.id === message.approvalId && item.kind === 'REAL_RECIPIENT_MESSAGES');
    if (!approval || approval.status !== 'APPROVED' || !text(approval.approvedBy) || !instant(approval.approvedAt) ||
        Date.parse(approval.approvedAt) > Date.parse(record.startedAt) || approval.scopeId !== record.target.scopeId ||
        !approval.channels?.includes(message.channel) || !approval.recipientHashes?.includes(message.recipientHash) || !safeUri(approval.evidenceUri)) {
      add(issues, 'SCOPED_REAL_RECIPIENT_APPROVAL_REQUIRED');
    }
  }
  if (test.id === 'T12') {
    const roster = record.adminRoster;
    if (!roster || roster.complete !== true || roster.verified !== true || !Array.isArray(roster.recipientHashes) ||
        !roster.recipientHashes.length || new Set(roster.recipientHashes).size !== roster.recipientHashes.length || !text(roster.eventId) ||
        !artifactIds.has(roster.artifactId)) add(issues, 'COMPLETE_CURRENT_ADMIN_ROSTER_REQUIRED');
    else for (const recipient of roster.recipientHashes) for (const channel of ['WHATSAPP', 'EMAIL']) {
      if (messages.filter(message => message.recipientHash === recipient && message.channel === channel &&
          message.eventId === roster.eventId && delivery(message)).length !== 1) add(issues, 'EXACT_ADMIN_CHANNEL_FANOUT_REQUIRED');
    }
  }
  if (test.id === 'T16' && (!messages.some(message => message.channel === 'WHATSAPP' && message.purpose === 'ACK' && delivery(message)) ||
      ['WHATSAPP', 'EMAIL'].some(channel => !messages.some(message => message.channel === channel && message.purpose === 'ASSIGNEE_NOTICE' && delivery(message))))) {
    add(issues, 'SAME_CHANNEL_ACK_AND_ASSIGNEE_NOTICES_REQUIRED');
  }
  if (test.id === 'T19' && !messages.some(message => message.channel === 'EMAIL' && message.purpose === 'ACK' &&
      text(message.threadId) && text(message.inReplyTo) && delivery(message))) add(issues, 'THREADED_EMAIL_ACK_REQUIRED');
}

function validateDevices(test, record, artifacts, issues) {
  const devices = artifacts.filter(artifact => artifact.kind === 'DEVICE').map(artifact => artifact.device);
  const valid = device => device?.physical === true && sha(device.deviceIdHash) && text(device.osVersion) &&
    device.installed === true && sha(device.packageSha256) && text(device.packageId) && device.targetOrigin === record.target.origin;
  if (test.id === 'T22' && new Set(devices.filter(valid).map(device => device.deviceIdHash)).size < 2) add(issues, 'TWO_PHYSICAL_DEVICES_REQUIRED');
  for (const kind of test.physicalDeviceKinds) {
    const device = devices.find(candidate => candidate?.kind === kind && valid(candidate));
    if (!device || device.permissionsVerified !== true || device.recoveryVerified !== true || device.upgradeVerified !== true) {
      add(issues, 'PHYSICAL_DEVICE_PARITY_REQUIRED', kind); continue;
    }
    if (!kind.startsWith('PWA_') && device.signatureVerified !== true) add(issues, 'PACKAGE_SIGNATURE_REQUIRED', kind);
    if (kind.startsWith('NATIVE_') && (device.nativeBinary !== true || device.distributionApproved !== true || device.backgroundResumeVerified !== true)) {
      add(issues, 'NATIVE_IPA_DISTRIBUTION_AND_RESUME_REQUIRED', kind);
    }
    if (!artifacts.some(artifact => artifact.kind === 'PACKAGE_SIGNATURE' && artifact.packageSha256 === device.packageSha256 &&
        artifact.signatureVerified === true)) add(issues, 'SIGNATURE_ARTIFACT_BINDING_REQUIRED', kind);
    if (kind.startsWith('NATIVE_') && !artifacts.some(artifact => artifact.kind === 'NATIVE_IPA' &&
        artifact.sha256 === device.packageSha256 && artifact.bundleId === device.packageId && text(artifact.distributionApprovalRef))) {
      add(issues, 'NATIVE_IPA_ARTIFACT_REQUIRED', kind);
    }
  }
}

export function assessAcceptanceRecord(test, record, target, baselineTarget = null) {
  const issues = new Set();
  if (!object(record)) return { id: test.id, status: 'PENDING', accepted: false, issues: ['INSTALLED_EVIDENCE_MISSING'] };
  if (!noSecrets(record)) add(issues, 'SECRET_CONTENT_FORBIDDEN');
  if (record.testId !== test.id || record.result !== 'PASS' || record.synthetic !== false ||
      !['INSTALLED_DEV', 'INSTALLED_READ_ONLY', 'PHYSICAL_DEVICE'].includes(record.executionKind)) add(issues, 'INSTALLED_EXECUTION_REQUIRED');
  if (test.id !== 'T01' && record.executionKind === 'INSTALLED_READ_ONLY') add(issues, 'DEV_WORKFLOW_EXECUTION_REQUIRED');
  if (!target?.verified || !httpsOrigin(target.origin) || !httpsOrigin(target.erpSite) || !commit(target.sourceCommit) ||
      !text(target.scopeId) || !object(record.target) || ['origin', 'erpSite', 'sourceCommit', 'scopeId', 'environment'].some(key => record.target[key] !== target[key])) {
    add(issues, 'VERIFIED_EXACT_TARGET_REQUIRED');
    return { id: test.id, status: 'PENDING', accepted: false, evidenceId: record.id || null, issues: [...issues].sort() };
  }
  if (test.id === 'T01' ? target.environment !== 'PRODUCTION' || target.readOnly !== true || record.readOnly !== true :
    target.environment !== 'DEV' || !Array.isArray(target.approvedDevProjectIds) || !target.approvedDevProjectIds.length) add(issues, 'AUTHORIZED_ENVIRONMENT_SCOPE_REQUIRED');
  if (test.id !== 'T01' && (!object(record.scope) || !Array.isArray(record.scope.projectIds) || !record.scope.projectIds.length ||
      record.scope.projectIds.some(id => !target.approvedDevProjectIds?.includes(id)) || !Array.isArray(record.scope.taskIds) ||
      !record.scope.taskIds.every(text) || !Array.isArray(record.scope.companyIds) || !record.scope.companyIds.length ||
      !record.scope.companyIds.every(text))) add(issues, 'EXACT_DEV_RECORD_SCOPE_REQUIRED');
  if (record.sourceCommit !== target.sourceCommit || !commit(record.sourceCommit) || !text(record.id) ||
      !instant(record.startedAt) || !instant(record.completedAt) || Date.parse(record.completedAt) < Date.parse(record.startedAt)) add(issues, 'EXACT_EXECUTION_IDENTITY_REQUIRED');
  if (!object(record.review) || record.review.verified !== true || !text(record.review.reviewedBy) || !instant(record.review.reviewedAt) ||
      Date.parse(record.review.reviewedAt) < Date.parse(record.completedAt) || record.review.recordHash !== acceptanceRecordDigest(record)) add(issues, 'BOUND_EVIDENCE_REVIEW_REQUIRED');
  const artifacts = Array.isArray(record.artifacts) ? record.artifacts : [], artifactIds = new Set(artifacts.map(artifact => artifact.id));
  if (artifactIds.size !== artifacts.length) add(issues, 'DUPLICATE_ARTIFACT_ID');
  const actors = Array.isArray(record.actors) ? record.actors : [], actorIds = new Set(actors.map(actor => actor.id));
  if (!actors.length || actorIds.size !== actors.length) add(issues, 'EXACT_ACTOR_IDENTITIES_REQUIRED');
  for (const actor of actors) {
    const operator = test.id === 'T01' && actor.kind === 'OPERATOR' && actor.role === null && text(actor.name);
    if (!text(actor.id) || !operator && (!text(actor.erpUser) || !['Client', 'Assignee', 'Admin'].includes(actor.role)) || actor.erpSite !== target.erpSite ||
        actor.verified !== true || !artifactIds.has(actor.authorizationArtifactId) || !instant(actor.authorizedAt) ||
        Date.parse(actor.authorizedAt) < Date.parse(record.startedAt) - 300000 || Date.parse(actor.authorizedAt) > Date.parse(record.completedAt)) add(issues, 'FRESH_ACTOR_READBACK_REQUIRED');
  }
  for (const role of test.requiredRoles) if (!actors.some(actor => actor.role === role)) add(issues, 'REQUIRED_ACTOR_ROLE_MISSING', role);
  for (const artifact of artifacts) {
    const before = test.id === 'T02' && artifact.phase === 'BEFORE';
    const expectedOrigin = before ? baselineTarget?.origin : target.origin;
    const expectedCommit = before ? baselineTarget?.sourceCommit : target.sourceCommit;
    if (!text(artifact.id) || !text(artifact.kind) || !sha(artifact.sha256) || !safeUri(artifact.uri) || !instant(artifact.capturedAt) ||
        artifact.observed !== true || artifact.synthetic !== false || artifact.targetOrigin !== expectedOrigin || artifact.sourceCommit !== expectedCommit ||
        artifact.erpSite !== target.erpSite || artifact.scopeId !== target.scopeId || !Array.isArray(artifact.actorIds) || !artifact.actorIds.length ||
        artifact.actorIds.some(id => !actorIds.has(id)) || before && baselineTarget?.verified !== true ||
        !before && (Date.parse(artifact.capturedAt) < Date.parse(record.startedAt) || Date.parse(artifact.capturedAt) > Date.parse(record.completedAt))) add(issues, 'OBSERVED_ARTIFACT_BINDING_REQUIRED', artifact.id || 'unknown');
  }
  for (const kind of new Set(['SOURCE_RUNTIME', 'AUTHORIZATION', ...test.requiredArtifactKinds])) {
    if (!artifacts.some(artifact => artifact.kind === kind)) add(issues, 'REQUIRED_ARTIFACT_MISSING', kind);
  }
  const runtime = record.runtime;
  if (!runtime || runtime.observed !== true || runtime.deployed !== true || runtime.sourceCommit !== target.sourceCommit ||
      runtime.origin !== target.origin || !text(runtime.deploymentId) || !sha(runtime.assetHash) || !artifactIds.has(runtime.artifactId) ||
      !text(runtime.databaseEngine) || !sha(runtime.schemaHash)) add(issues, 'DEPLOYED_RUNTIME_READBACK_REQUIRED');
  if (test.id === 'T01' && (!text(runtime?.hostingPlatform) || !text(runtime?.activeBinding) || !text(runtime?.processOrService) ||
      !text(runtime?.deployedPath) || !commit(runtime?.bridgeRevision) || !httpsOrigin(runtime?.effectiveBridgeDestination) ||
      !commit(runtime?.backendRevision) || !text(runtime?.backendSourcePath) || !sha(runtime?.localChangesHash))) add(issues, 'FRONTEND_BRIDGE_BACKEND_SCHEMA_RECONCILIATION_REQUIRED');
  const assertions = Array.isArray(record.assertions) ? record.assertions : [];
  if (new Set(assertions.map(assertion => assertion.scenario)).size !== assertions.length) add(issues, 'DUPLICATE_SCENARIO_ASSERTION');
  for (const scenario of test.requiredScenarios) {
    const assertion = assertions.find(item => item.scenario === scenario);
    if (!assertion || assertion.result !== 'PASS' || !object(assertion.expected) || !Object.keys(assertion.expected).length ||
        !object(assertion.actual) || !equal(assertion.expected, assertion.actual) || !Array.isArray(assertion.artifactIds) || !assertion.artifactIds.length ||
        assertion.artifactIds.some(id => !artifactIds.has(id))) add(issues, 'EXPECTED_ACTUAL_SCENARIO_PROOF_REQUIRED', scenario);
  }
  for (const kind of test.requiredNativeReadbacks) {
    const proofs = Array.isArray(record.readbacks) ? record.readbacks.filter(proof => proof.kind === kind) : [];
    if (!proofs.length) add(issues, 'EXACT_NATIVE_READBACK_REQUIRED', kind);
    else for (const proof of proofs) validateNativeReadback(proof, kind, record, artifactIds, issues);
  }
  if (test.id === 'T02') {
    const client = actors.find(actor => actor.role === 'Client');
    if (!text(client?.company) || baselineTarget?.clientCompany && client.company !== baselineTarget.clientCompany) add(issues, 'AUTHORIZED_CLIENT_COMPANY_REQUIRED');
    for (const phase of ['BEFORE', 'AFTER']) for (const viewport of ['MOBILE', 'DESKTOP']) for (const screen of ['dashboard', 'tasks', 'new-ticket', 'projects', 'account']) {
      if (!artifacts.some(artifact => artifact.kind === 'CLIENT_VISUAL_BASELINE' && artifact.phase === phase && artifact.viewport === viewport &&
          artifact.screen === screen && artifact.actorIds.includes(client?.id))) add(issues, 'CLIENT_SCREEN_BASELINE_REQUIRED', phase + '/' + viewport + '/' + screen);
    }
  }
  if (test.id === 'T05') {
    const admin = actors.find(actor => actor.role === 'Admin'), transition = record.adminRoleTransition;
    if (!admin || !actors.some(actor => actor.role === 'Assignee' && actor.erpUser === admin.erpUser) ||
        !transition || transition.erpUser !== admin.erpUser || transition.adminIncludedAssignee !== true ||
        transition.enabledAfterRevocation !== true || transition.assigneeAfterRevocation !== true || transition.staleAdminDenied !== true ||
        !record.readbacks?.some(proof => proof.kind === 'NATIVE_ASSIGNMENT' && proof.actual?.assignee === admin.erpUser) ||
        !record.readbacks?.some(proof => proof.kind === 'NATIVE_TIMESHEET' && proof.actual?.erpUser === admin.erpUser)) add(issues, 'SAME_ACCOUNT_ADMIN_INHERITANCE_AND_REVOCATION_REQUIRED');
  }
  if (test.id === 'T14') {
    const concurrency = record.concurrency;
    if (new Set(actors.filter(actor => actor.role === 'Admin').map(actor => actor.erpUser)).size < 2 ||
        !concurrency || concurrency.observed !== true || concurrency.oneWinner !== true || concurrency.currentStateReturnedToLoser !== true ||
        concurrency.exactNativeAssignmentCount !== 1 || new Set(concurrency.channels || []).size < 2 ||
        !concurrency.channels.every(channel => ['PORTAL','WHATSAPP','EMAIL'].includes(channel))) add(issues, 'OBSERVED_TWO_ADMIN_TWO_CHANNEL_COLLISION_REQUIRED');
  }
  if (test.requiredArtifactKinds.includes('PAGINATION') && (!record.pagination?.complete ||
      record.pagination.identityBound !== true || record.pagination.allPagesReadBack !== true ||
      !Number.isSafeInteger(record.pagination.uniqueCount) || record.pagination.uniqueCount < 0 ||
      record.pagination.recordCount !== record.pagination.uniqueCount || !Array.isArray(record.pagination.pageArtifactIds) ||
      !record.pagination.pageArtifactIds.length || record.pagination.pageArtifactIds.some(id => !artifactIds.has(id)))) add(issues, 'COMPLETE_PAGINATION_SCOPE_REQUIRED');
  if (test.id === 'T23') {
    for (const [seconds, allocations] of [[14400,[7200,7200]],[3601,[1200,1200,1201]]]) {
      const sample = record.sharedAllocations?.find(item => item.seconds === seconds);
      const proof = sample && record.readbacks?.find(item => item.id === sample.readbackId && item.kind === 'NATIVE_TIMESHEET');
      if (!sample || sample.frozenSelectionVerified !== true || sample.sameCompanyVerified !== true || !proof ||
          proof.actual?.seconds !== seconds || !Array.isArray(proof.actual.rows) ||
          !equal(proof.actual.rows.map(row => row.seconds).sort((a,b) => a-b), allocations)) add(issues, 'EXACT_SHARED_ALLOCATION_READBACK_REQUIRED', String(seconds));
    }
  }
  if (test.id === 'T24') {
    const history = record.manualHistory;
    if (!history || history.verified !== true || history.complete !== true || history.coversWholeInterval !== true ||
        !['NATIVE_AUDIT','REVIEWED_HISTORICAL_ADAPTER'].includes(history.sourceKind) || history.localOverlapVerified !== true ||
        history.allNativeOverlapPagesVerified !== true || history.maxMinutes !== 720 || history.historyDays !== 31 ||
        !artifactIds.has(history.artifactId)) add(issues, 'HISTORICAL_ASSIGNMENT_AND_ERP_OVERLAP_REQUIRED');
  }
  if (test.id === 'T26' && (!record.reportReconciliation?.complete || record.reportReconciliation.erpPagesComplete !== true ||
      !sha(record.reportReconciliation.sourceReportHash) || record.reportReconciliation.csvReportHash !== record.reportReconciliation.sourceReportHash ||
      record.reportReconciliation.pdfReportHash !== record.reportReconciliation.sourceReportHash || record.reportReconciliation.timeZone !== 'Asia/Dubai' ||
      record.reportReconciliation.exactTotalsVerified !== true || record.reportReconciliation.existingRelayVerified !== true)) add(issues, 'PAGINATED_REPORT_EXPORT_RELAY_RECONCILIATION_REQUIRED');
  if (test.id === 'T25' && (!record.writerHandoff?.observed || record.writerHandoff.activeWriterCount !== 1 ||
      record.writerHandoff.oldWriterFenced !== true || record.writerHandoff.nativeAcceptedWritesReconciled !== true ||
      record.writerHandoff.rollbackRehearsed !== true || !artifactIds.has(record.writerHandoff.artifactId))) add(issues, 'INSTALLED_SOLE_WRITER_ROLLBACK_REQUIRED');
  validateMessages(test, record, artifactIds, issues);
  validateDevices(test, record, artifacts, issues);
  return { id: test.id, status: issues.size ? 'PENDING' : 'ACCEPTED', accepted: issues.size === 0,
    evidenceId: record.id || null, sourceCommit: record.sourceCommit || null, issues: [...issues].sort() };
}

function releaseComplete(release, tests, target) {
  if (!release || tests.some(test => !test.accepted)) return false;
  const approval = release.approval, deployed = release.deployment;
  return approval?.kind === 'PRODUCTION_RELEASE' && approval.status === 'APPROVED' && text(approval.approvedBy) &&
    instant(approval.approvedAt) && approval.sourceCommit === target?.sourceCommit && sha(approval.artifactSha256) &&
    httpsOrigin(approval.targetOrigin) && safeUri(approval.evidenceUri) && deployed?.status === 'DEPLOYED' && deployed.observed === true &&
    instant(deployed.deployedAt) && Date.parse(deployed.deployedAt) >= Date.parse(approval.approvedAt) &&
    deployed.sourceCommit === approval.sourceCommit && deployed.artifactSha256 === approval.artifactSha256 &&
    deployed.targetOrigin === approval.targetOrigin && text(deployed.releaseId) && deployed.readbackVerified === true &&
    safeUri(deployed.readbackUri) && release.rollbackVerified === true && release.postReleaseClientRegressionVerified === true &&
    release.unresolvedCriticalDefects === 0 && ['BUSINESS', 'ERP', 'OPERATIONS', 'QA'].every(role =>
      release.signoffs?.some(signoff => signoff.role === role && signoff.verified === true && text(signoff.reviewedBy) && safeUri(signoff.evidenceUri)));
}

export function evaluateAcceptance(register, { records = register.acceptanceRecords || [], productionReleaseEvidence = register.productionReleaseEvidence } = {}) {
  validateAcceptanceRegister(register);
  if (!Array.isArray(records)) throw Error('EVIDENCE_ARRAY_REQUIRED');
  if (new Set(records.map(record => record.id)).size !== records.length) throw Error('DUPLICATE_EVIDENCE_ID');
  if (records.some(record => !IDS.includes(record.testId))) throw Error('UNKNOWN_ACCEPTANCE_TEST');
  const tests = register.tests.map(test => {
    const related = records.filter(record => record.testId === test.id).sort((a, b) =>
      (Date.parse(b.completedAt) || Number.MAX_SAFE_INTEGER) - (Date.parse(a.completedAt) || Number.MAX_SAFE_INTEGER));
    return assessAcceptanceRecord(test, related[0], test.id === 'T01' ? register.baselineTarget : register.acceptanceTarget, register.baselineTarget);
  });
  const accepted = new Set(tests.filter(test => test.accepted).map(test => test.id));
  const packageResults = [];
  for (const pkg of register.packages) {
    const dependenciesPass = pkg.dependencies.every(id => packageResults.find(item => item.id === id)?.accepted);
    const acceptedPackage = dependenciesPass && (pkg.id === 'W16' ? releaseComplete(productionReleaseEvidence, tests, register.acceptanceTarget) :
      pkg.tests.length > 0 && pkg.tests.every(id => accepted.has(id)));
    packageResults.push({ id: pkg.id, taskId: pkg.taskId, accepted: acceptedPackage, status: acceptedPackage ? 'ACCEPTANCE_VERIFIED' : 'PENDING',
      pendingTests: pkg.tests.filter(id => !accepted.has(id)), pendingDependencies: pkg.dependencies.filter(id => !packageResults.find(item => item.id === id)?.accepted),
      erpStatusUpdated: false });
  }
  const areas = register.auditAreas.map(area => ({ id: area.id, accepted: area.tests.every(id => accepted.has(id)) }));
  const gates = register.releaseGates.map(gate => ({ id: gate.id,
    accepted: gate.packages.every(id => packageResults.find(item => item.id === id)?.accepted) }));
  return { version: 1, project: register.project, performedActions: [], tests, packages: packageResults, auditAreas: areas, releaseGates: gates,
    counts: { totalPackages: 16, fullAcceptanceCompleted: packageResults.filter(pkg => pkg.accepted).length,
      installedAcceptancePassed: accepted.size, totalAcceptanceTests: 28, auditAreasAccepted: areas.filter(area => area.accepted).length, totalAuditAreas: 20 },
    complete: packageResults.every(pkg => pkg.accepted) && areas.every(area => area.accepted),
    interpretation: 'Evidence eligibility only. No ERP status write, deployment, native action, device test or message send is performed.' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [registerPath, evidencePath] = process.argv.slice(2);
    if (!registerPath || process.argv.length > 4) throw Error('USAGE_REGISTER_OPTIONAL_EVIDENCE_JSON');
    const register = JSON.parse(readFileSync(registerPath, 'utf8'));
    const evidence = evidencePath ? JSON.parse(readFileSync(evidencePath, 'utf8')) : {};
    const report = evaluateAcceptance(register, evidence);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (!report.complete) process.exitCode = 2;
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
