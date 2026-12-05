import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const yaml = readFileSync(new URL("../azure-pipelines-support-linux-deploy.yml", import.meta.url), "utf8");
const HASH = "a".repeat(64), OTHER = "b".repeat(64), NOW = Date.parse("2026-12-05T12:00:00Z");
function gate(name, args, values) {
  const start = "// BEGIN " + name, end = "// END " + name;
  assert.equal(yaml.split(start).length, 2);
  assert.equal(yaml.split(end).length, 2);
  const code = yaml.slice(yaml.indexOf(start) + start.length, yaml.indexOf(end));
  return new Function("assert", ...args, code)(assert, ...values);
}
const scope = (receipt, plan, statePreserving = true) =>
  gate("SCOPED_OPERATION_RECEIPT_GATE", ["receipt", "plan", "statePreserving"], [receipt, plan, statePreserving]);
function statusFixture(recovery = false) {
  const plan = {
    purpose: recovery ? "SUPPORT_STATE_PRESERVING_RECOVERY" : "SUPPORT_STATE_PRESERVING_UPGRADE",
    sourceRevision: recovery ? "3ba78bb4bec6b3e319ab7fe1dd517d4ea1db8a95" : "93cac57f515b4b337e340f167b21b0a6b23d24e3",
    buildId: recovery ? 10999 : 11003, artifactDigest: HASH,
    taskStatusOperationAmendment: { version: 1,
      purpose: recovery ? "SUPPORT_TASK_STATUS_OPERATION_REMOVAL" : "SUPPORT_TASK_STATUS_OPERATION_ADDITION",
      operation: "TASK_STATUS_UPDATE", erpSite: "https://erp.abit.ai", approvedProjectCount: 192,
      approvedProjectsSha256: HASH, previousOperationsSha256: HASH, nextOperationsSha256: OTHER },
    workflowMigration: { version: 1, purpose: "SUPPORT_WORKFLOW_SCHEMA_MIGRATION", evidenceSha256: HASH },
  };
  const receipt = {
    capabilitiesExpanded: !recovery,
    allowedOperationAdditions: recovery ? [] : ["TASK_STATUS_UPDATE"],
    allowedOperationRemovals: recovery ? ["TASK_STATUS_UPDATE"] : [],
    workflowMigration: { verified: true, store: "SUPPORT_SESSION_DB",
      operation: recovery ? "RECOVERY" : "UPGRADE", evidenceSha256: HASH,
      beforeVersion: recovery ? 2 : 1, afterVersion: 2, nativeOperations: 0, existingRecordsPreserved: true },
    workflowStatePreserved: true, applicationStatePreserved: true,
  };
  if (recovery) {
    plan.recovery = { initialState: "ACTIVE", observedBackend: "CANDIDATE", observedBackendUnitSha256: HASH,
      originalPlanSha256: HASH, originalReceiptSha256: HASH, installationReceiptSha256: HASH, reconciliationSha256: HASH };
    receipt.stage = "LIVE_STATE_PRESERVING_RECOVERY_VERIFIED";
    receipt.recovery = { ...plan.recovery, verified: true, sourceRevision: plan.sourceRevision,
      buildId: plan.buildId, artifactDigest: plan.artifactDigest, databaseRestore: false,
      nativeReplay: false, postCutoverStateMustBePreserved: true };
  }
  return { plan, receipt };
}
test("Azure196 accepts the truthful single status-operation addition with preserved schemas", () => {
  const f = statusFixture(); scope(f.receipt, f.plan);
});
test("Azure196 rejects hidden capability additions, wrong scopes and false capability receipts", () => {
  const mutations = [
    f => { f.receipt.capabilitiesExpanded = false; },
    f => { f.receipt.allowedOperationAdditions.push("ASSIGN_REMOVE"); },
    f => { f.receipt.allowedOperationRemovals.push("STAFF_REPLY_CREATE"); },
    f => { f.plan.taskStatusOperationAmendment.operation = "ASSIGN_REMOVE"; },
    f => { f.plan.taskStatusOperationAmendment.erpSite = "https://other.invalid"; },
    f => { f.plan.taskStatusOperationAmendment.approvedProjectCount = 0; },
    f => { f.plan.taskStatusOperationAmendment.approvedProjectsSha256 = "invalid"; },
    f => { f.plan.taskStatusOperationAmendment.purpose = "SUPPORT_TASK_STATUS_OPERATION_REMOVAL"; },
  ];
  for (const mutate of mutations) { const f = statusFixture(); mutate(f); assert.throws(() => scope(f.receipt, f.plan)); }
});
test("Azure196 normal upgrade cannot add operations without an explicit amendment", () => {
  scope({ capabilitiesExpanded: false }, {});
  for (const receipt of [
    { capabilitiesExpanded: true },
    { capabilitiesExpanded: false, allowedOperationAdditions: ["TASK_STATUS_UPDATE"] },
    { capabilitiesExpanded: false, allowedOperationRemovals: ["STAFF_REPLY_CREATE"] },
  ]) assert.throws(() => scope(receipt, {}));
});
test("Azure196 does not admit a status amendment through a historical non-state-preserving operation", () => {
  const f = statusFixture(); assert.throws(() => scope(f.receipt, f.plan, false));
});
test("Azure196 schema acceptance requires the exact reviewed evidence and both stores preserved", () => {
  const mutations = [
    f => { f.receipt.workflowMigration.evidenceSha256 = OTHER; },
    f => { f.receipt.workflowMigration.verified = false; },
    f => { f.receipt.workflowMigration.store = "PORTAL_DB"; },
    f => { f.receipt.workflowMigration.operation = "RECOVERY"; },
    f => { f.receipt.workflowMigration.afterVersion = 1; },
    f => { f.receipt.workflowMigration.nativeOperations = 1; },
    f => { f.receipt.workflowMigration.existingRecordsPreserved = false; },
    f => { f.receipt.workflowStatePreserved = false; },
    f => { f.receipt.applicationStatePreserved = false; },
    f => { delete f.receipt.workflowMigration; },
  ];
  for (const mutate of mutations) { const f = statusFixture(); mutate(f); assert.throws(() => scope(f.receipt, f.plan)); }
});
test("Azure196 compatible recovery accepts only exact receipt-bound status permission removal", () => {
  const f = statusFixture(true); scope(f.receipt, f.plan);
  f.plan.recovery.initialState = "STOPPED"; f.receipt.recovery.initialState = "STOPPED";
  f.plan.recovery.observedBackend = "RESTORED_PRIOR"; f.receipt.recovery.observedBackend = "RESTORED_PRIOR";
  scope(f.receipt, f.plan);
});
test("Azure196 recovery rejects stale original receipts, different target and unverified writes or restore", () => {
  const mutations = [
    f => { f.receipt.recovery.originalReceiptSha256 = OTHER; },
    f => { f.receipt.recovery.reconciliationSha256 = OTHER; },
    f => { f.receipt.recovery.observedBackendUnitSha256 = OTHER; },
    f => { f.receipt.recovery.initialState = "STOPPED"; },
    f => { f.receipt.recovery.buildId = 10976; },
    f => { f.receipt.recovery.databaseRestore = true; },
    f => { f.receipt.recovery.nativeReplay = true; },
    f => { f.receipt.recovery.postCutoverStateMustBePreserved = false; },
    f => { f.receipt.capabilitiesExpanded = true; },
    f => { f.receipt.stage = "RECONCILIATION_REQUIRED"; },
  ];
  for (const mutate of mutations) { const f = statusFixture(true); mutate(f); assert.throws(() => scope(f.receipt, f.plan)); }
});
function dispatchFixture() {
  return { version: 1, purpose: "SUPPORT_SCHEMA_RECOVERY_DISPATCH", approved: true,
    sourceRevision: "93cac57f515b4b337e340f167b21b0a6b23d24e3", buildId: 11003, artifactId: 6248,
    artifactDigest: "13799cf92b14b283971bf190b3f37604045719c7226d8b8139ed0ed9c9382148",
    privatePlanPath: "/opt/abit-support/evidence/support-schema-recovery-plan-11003-93cac57f.json",
    helperPath: "/opt/abit-support/control/support-schema-recovery-rehearsal.mjs",
    controllerDropInPath: "/etc/systemd/system/abit-support-release-rehearsal.service.d/30-schema-recovery.conf",
    privatePlanSha256: HASH, helperSha256: HASH, controllerUnitSha256: HASH, controllerDropInSha256: HASH,
    preparedAt: new Date(NOW - 1000).toISOString(), expiresAt: new Date(NOW + 60000).toISOString() };
}
const dispatchGate = dispatch => gate("SCHEMA_RECOVERY_DISPATCH_GATE", ["dispatch", "now"], [dispatch, NOW]);
function rehearsalFixture(dispatch = dispatchFixture()) {
  return { version: 1, purpose: "SUPPORT_SCHEMA_RECOVERY_REHEARSAL", verified: true, boundary: "OFFLINE_SEALED_BACKUPS",
    sourceRevision: dispatch.sourceRevision, buildId: dispatch.buildId, artifactDigest: dispatch.artifactDigest,
    privatePlanSha256: dispatch.privatePlanSha256,
    receiptPath: "/opt/abit-support/evidence/support-schema-recovery-rehearsal-11003-93cac57f.json",
    workflowMigrationEvidencePath: "/opt/abit-support/evidence/support-workflow-migration-11003-93cac57f.json",
    receiptSha256: HASH, rehearsalSha256: HASH, workflowMigrationEvidenceSha256: HASH,
    nativeWrites: 0, servicesChanged: 0, originalBackupsUnchanged: true, ownerDatabaseOpened: false, productionActivationReady: false };
}
const rehearsalGate = (receipt, dispatch) =>
  gate("SCHEMA_RECOVERY_RECEIPT_GATE", ["receipt", "dispatch"], [receipt, dispatch]);
test("Azure196 schema rehearsal dispatch pins the approved candidate and fixed existing unit", () => dispatchGate(dispatchFixture()));
test("Azure196 schema rehearsal dispatch rejects foreign, stale or unapproved plans before service start", () => {
  const mutations = [
    p => { p.approved = false; }, p => { p.buildId = 10999; }, p => { p.artifactId = 6249; },
    p => { p.sourceRevision = "f".repeat(40); }, p => { p.artifactDigest = OTHER; },
    p => { p.privatePlanPath = "/var/lib/abit-support/sessions.sqlite"; },
    p => { p.helperPath = "/tmp/helper.mjs"; }, p => { p.controllerDropInPath = "/tmp/unit.conf"; },
    p => { p.privatePlanSha256 = "bad"; }, p => { p.expiresAt = new Date(NOW - 1).toISOString(); },
    p => { p.preparedAt = new Date(NOW + 1).toISOString(); },
    p => { p.expiresAt = new Date(NOW + 86400000).toISOString(); },
  ];
  for (const mutate of mutations) { const p = dispatchFixture(); mutate(p); assert.throws(() => dispatchGate(p)); }
});
test("Azure196 schema rehearsal receipt accepts exact offline evidence without claiming activation", () => {
  const p = dispatchFixture(); rehearsalGate(rehearsalFixture(p), p);
});
test("Azure196 schema rehearsal cannot substitute old evidence or claim live writes as a rehearsal", () => {
  const mutations = [
    r => { r.privatePlanSha256 = OTHER; }, r => { r.buildId = 10999; },
    r => { r.artifactDigest = OTHER; }, r => { r.boundary = "PRODUCTION"; },
    r => { r.verified = false; }, r => { r.receiptPath = "/tmp/rehearsal.json"; },
    r => { r.workflowMigrationEvidencePath = "/tmp/workflow.json"; },
    r => { r.workflowMigrationEvidenceSha256 = "bad"; }, r => { r.originalBackupsUnchanged = false; },
    r => { r.nativeWrites = 1; }, r => { r.servicesChanged = 1; },
    r => { r.ownerDatabaseOpened = true; }, r => { r.productionActivationReady = true; },
  ];
  for (const mutate of mutations) {
    const p = dispatchFixture(), r = rehearsalFixture(p); mutate(r); assert.throws(() => rehearsalGate(r, p));
  }
});

function actionFixture(recovery) {
  const plan = { upgradeHelperPath: "/opt/abit-support/control/support-state-preserving-upgrade.mjs" };
  const command = "/usr/local/bin/node " + plan.upgradeHelperPath + (recovery ? " recover" : "");
  return { plan, command, actionDropIn: "[Service]\nExecStart=\nExecStart=" + command + "\n",
    actionProperties: { ActiveState: "inactive", NeedDaemonReload: "no",
      ExecStart: "{ path=/usr/local/bin/node ; argv[]=" + command + " ; ignore_errors=no ; pid=0 ; code=(null) ; status=0/0 }" } };
}
function productionAction(f, recovery) {
  return gate("FIXED_PRODUCTION_ACTION_GATE", ["plan","recovery","actionDropIn","actionProperties"],
    [f.plan,recovery,f.actionDropIn,f.actionProperties]);
}
test("Azure196 production action binds loaded and sealed commands before upgrade or recovery", () => {
  for (const recovery of [false,true]) productionAction(actionFixture(recovery), recovery);
  const f = actionFixture(false); assert.throws(() => productionAction(f, true));
  const r = actionFixture(true); assert.throws(() => productionAction(r, false));
});
test("Azure196 refuses stale no-op action, unloaded changes and multiple or substituted production commands", () => {
  const mutations = [
    f => { f.actionProperties.ActiveState = "active"; },
    f => { f.actionProperties.ActiveState = "failed"; },
    f => { f.actionProperties.NeedDaemonReload = "yes"; },
    f => { f.actionProperties.ExecStart = f.actionProperties.ExecStart.replace(" recover", ""); },
    f => { f.actionDropIn = f.actionDropIn.replace(" recover", ""); },
    f => { f.actionDropIn += "ExecStart=/usr/bin/true\n"; },
    f => { f.actionProperties.ExecStart += " { path=/usr/bin/true ; argv[]=/usr/bin/true ; }"; },
    f => { f.actionProperties.ExecStart = f.actionProperties.ExecStart.replace("path=/usr/local/bin/node", "path=/usr/bin/sh"); },
  ];
  for (const mutate of mutations) { const f = actionFixture(true); mutate(f); assert.throws(() => productionAction(f, true)); }
});
test("Azure196 schema rehearsal requires the exact loaded private-plan-bound command and inactive action", () => {
  const command = "/usr/local/bin/node /opt/abit-support/control/support-schema-recovery-rehearsal.mjs --plan /opt/abit-support/evidence/support-schema-recovery-plan-11003-93cac57f.json --expected-plan-sha256 " + HASH;
  const loadedAction = { ActiveState:"inactive",NeedDaemonReload:"no",ExecStart:"{ path=/usr/local/bin/node ; argv[]=" + command + " ; ignore_errors=no ; }" };
  const run = p => gate("FIXED_SCHEMA_ACTION_GATE",["loadedAction","expectedExec","verifyOnly"],[p,"ExecStart="+command,false]);
  run(loadedAction);
  for (const bad of [
    { ...loadedAction, ActiveState:"active" }, { ...loadedAction, NeedDaemonReload:"yes" },
    { ...loadedAction, ExecStart:loadedAction.ExecStart.replace(HASH,OTHER) },
    { ...loadedAction, ExecStart:loadedAction.ExecStart + " { argv[]=/usr/bin/true ; }" },
  ]) assert.throws(()=>run(bad));
});

function publicationFixture(recovery = false) {
  const f = statusFixture(recovery);
  const value = { configurationSha256:HASH, manifestSha256:HASH, receiptSha256:HASH };
  if (recovery) f.plan.publicationPreservation = value;
  else f.plan.publicationReferenceAmendment = { ...value, next:{receiptSha256:HASH},previous:{receiptSha256:OTHER} };
  f.receipt.nativePublication = { sourceRevision:"93cac57f515b4b337e340f167b21b0a6b23d24e3",buildId:11003,
    changed:!recovery,receiptSha256:HASH,configurationSha256:HASH,manifestSha256:HASH,version:"1.0.1",
    androidVersionCode:2,assetCount:12,installerCount:4,nativeDeviceAcceptance:false,installedWorkflowVerified:false,
    ...(recovery ? {explicitRecoveryPreservation:true} : {previousReceiptSha256:OTHER,
      previousSourceRevision:"9bf407aa7d2ebb33e1d583a6d289cd665ae56954",previousBuildId:10897,previousImmutablePublicationPreserved:true}),
    backendCompatibility:{verified:true,readOnly:true,sourceRevision:f.plan.sourceRevision,buildId:f.plan.buildId,
      artifactDigest:f.plan.artifactDigest,publicAssets:6,downloadEntries:4,staffAuthorizationInvoked:false,nativeWrites:0} };
  return f;
}
test("Azure196 native publication binds exact assets and the actual target backend compatibility", () => {
  for (const recovery of [false,true]) { const f=publicationFixture(recovery);scope(f.receipt,f.plan); }
});
test("Azure196 rejects mismatched publication, lost prior assets, false device acceptance and foreign recovery backend", () => {
  const mutations=[
    f=>{f.receipt.nativePublication.receiptSha256=OTHER;},
    f=>{f.receipt.nativePublication.configurationSha256=OTHER;},
    f=>{f.receipt.nativePublication.assetCount=13;},
    f=>{f.receipt.nativePublication.nativeDeviceAcceptance=true;},
    f=>{f.receipt.nativePublication.installedWorkflowVerified=true;},
    f=>{f.receipt.nativePublication.backendCompatibility.buildId=10976;},
    f=>{f.receipt.nativePublication.backendCompatibility.staffAuthorizationInvoked=true;},
    f=>{f.receipt.nativePublication.backendCompatibility.nativeWrites=1;},
  ];
  for(const recovery of[false,true])for(const mutate of mutations){
    const f=publicationFixture(recovery);mutate(f);assert.throws(()=>scope(f.receipt,f.plan));
  }
  const f=publicationFixture();f.receipt.nativePublication.previousImmutablePublicationPreserved=false;
  assert.throws(()=>scope(f.receipt,f.plan));
  const r=publicationFixture(true);r.receipt.nativePublication.explicitRecoveryPreservation=false;
  assert.throws(()=>scope(r.receipt,r.plan));
});

function reconciliationFixture() {
  const dispatch=dispatchFixture(),receipt=rehearsalFixture(dispatch);
  const verification={version:1,purpose:"SUPPORT_SCHEMA_RECOVERY_READBACK_RECONCILIATION",reviewed:true,
    originalDeploymentBuildId:11008,originalPipelineSourceRevision:"c8dafdf7eee8e14b01aa6aecbce7243944cb94cd",
    sourceRevision:dispatch.sourceRevision,buildId:11003,privatePlanSha256:dispatch.privatePlanSha256,
    dispatchSha256:HASH,publicReceiptSha256:HASH,privateReceiptSha256:receipt.receiptSha256,
    workflowMigrationEvidenceSha256:receipt.workflowMigrationEvidenceSha256,repairEvidenceSha256:HASH,
    originalFailureLogSha256:HASH,originalFailureStage:"PUBLIC_RECEIPT_READBACK",
    publicModeBefore:"0600",publicModeAfter:"0644",rehearsalReexecuted:false,runtimeServicesChanged:0,nativeWrites:0,
    preparedAt:dispatch.preparedAt,expiresAt:dispatch.expiresAt};
  return{dispatch,receipt,verification};
}
function reconcile(f) {
  return gate("SCHEMA_RECOVERY_RECONCILIATION_GATE",
    ["verification","dispatch","receipt","dispatchSha256","publicReceiptSha256","now"],
    [f.verification,f.dispatch,f.receipt,HASH,HASH,NOW]);
}
test("Azure196 read-only reconciliation binds the exact failed readback to unchanged successful rehearsal evidence",()=>{
  reconcile(reconciliationFixture());
});
test("Azure196 readback repair cannot stand in for failed migration, different evidence or additional execution",()=>{
  const mutations=[
    f=>{f.verification.originalDeploymentBuildId=11009;},
    f=>{f.verification.originalPipelineSourceRevision="f".repeat(40);},
    f=>{f.verification.publicReceiptSha256=OTHER;},f=>{f.verification.privateReceiptSha256=OTHER;},
    f=>{f.verification.workflowMigrationEvidenceSha256=OTHER;},f=>{f.verification.dispatchSha256=OTHER;},
    f=>{f.verification.originalFailureStage="MIGRATION";},f=>{f.verification.reviewed=false;},
    f=>{f.verification.publicModeAfter="0666";},f=>{f.verification.rehearsalReexecuted=true;},
    f=>{f.verification.runtimeServicesChanged=1;},f=>{f.verification.nativeWrites=1;},
    f=>{f.verification.expiresAt=new Date(NOW-1).toISOString();},
  ];
  for(const mutate of mutations){const f=reconciliationFixture();mutate(f);assert.throws(()=>reconcile(f));}
});
test("Azure196 verification-only dispatch requires completed successful action and the same loaded command",()=>{
  const expectedExec="ExecStart=/usr/local/bin/node /opt/abit-support/control/support-schema-recovery-rehearsal.mjs --plan /opt/abit-support/evidence/support-schema-recovery-plan-11003-93cac57f.json --expected-plan-sha256 "+HASH;
  const loadedAction={ActiveState:"active",SubState:"exited",Result:"success",ExecMainStatus:"0",NeedDaemonReload:"no",
    ExecStart:"{ path=/usr/local/bin/node ; argv[]="+expectedExec.slice(10)+" ; ignore_errors=no ; }"};
  const run=p=>gate("FIXED_SCHEMA_ACTION_GATE",["loadedAction","expectedExec","verifyOnly"],[p,expectedExec,true]);
  run(loadedAction);
  for(const bad of[{...loadedAction,SubState:"running"},{...loadedAction,ActiveState:"inactive"},
    {...loadedAction,Result:"failed"},{...loadedAction,ExecMainStatus:"1"},{...loadedAction,NeedDaemonReload:"yes"}])
    assert.throws(()=>run(bad));
});
