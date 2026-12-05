import { SUPPORT_TASK_STATUS_SCHEMA_SQL } from "../server/support-task-status.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { verifySupportTimesheet } from "../server/support-time-writer.js";
import { validateClientIntakeRecoveryReceipt } from "../scripts/support-v2-migration.mjs";
import { supportUpgradeClientIntakeRecoveryInput, probeSupportPublicPackage, supportPublicManifestExpectation, validateStatePreservingUpgradePlan, validateSupportAssistantReferenceAmendment, validateSupportWhatsAppReferenceAmendment, validateSupportWhatsAppPausedSettings, validateSupportStoppedSavedPrecisionException, supportStoppedSaveRowSha256 } from "../scripts/support-state-preserving-upgrade.mjs";

const NOW = Date.parse("2026-12-04T10:00:00.000Z");
const SOURCE = "a".repeat(40), PRIOR = "b".repeat(40), PUBLICATION = "c".repeat(40);
const HASH = "d".repeat(64);
function plan() {
  return {
    version: 2, purpose: "SUPPORT_STATE_PRESERVING_UPGRADE", approved: true,
    sourceRevision: SOURCE, buildId: 12002, artifactId: 7001, artifactDigest: HASH,
    releaseRoot: "/opt/abit-support/releases/build-12002-aaaaaaaa",
    releaseId: "support-prod-20261204-aaaaaaaa",
    configPath: "/opt/abit-support/configuration/support-production-runtime-aaaaaaaa.json",
    clientScopePath: "/opt/abit-support/configuration/support-client-scope-aaaaaaaa.json",
    timerConfigurationPath: "/opt/abit-support/configuration/support-devpulse-timer-aaaaaaaa.json",
    validationPath: "/opt/abit-support/evidence/final-validation-12002.json",
    reviewPath: "/opt/abit-support/evidence/support-state-preserving-review-12002-aaaaaaaa.json",
    rollbackReviewPath: "/opt/abit-support/evidence/support-state-preserving-rollback-review-12002-aaaaaaaa.json",
    upgradeHelperPath: "/opt/abit-support/control/support-state-preserving-upgrade.mjs",
    controllerDropInPath: "/etc/systemd/system/abit-support-release-production.service.d/20-upgrade.conf",
    configSha256: HASH, validationSha256: HASH, reviewSha256: HASH, rollbackReviewSha256: HASH,
    upgradeHelperSha256: HASH, controllerUnitSha256: HASH, controllerDropInSha256: HASH,
    proposedBackendUnitSha256: HASH, publicationSha256: HASH, candidateVerifierSha256: HASH, candidateInstallerSha256: HASH,
    preparedAt: "2026-12-04T09:00:00.000Z", expiresAt: "2026-12-04T11:00:00.000Z",
    validationRequirements: { minimumPassedTests: 1078, minimumScreenshots: 28 },
    preservedPublication: { sourceRevision: PUBLICATION, buildId: 11000 },
    publicationPath: "/opt/abit-support/evidence/support-apps-publication-11000-cccccccc.json",
    appRoot: "/opt/abit-support/releases/apps-11000-cccccccc",
    ledger: { path: "/var/lib/abit-support-time/timelog.sqlite", initializeOwnerLock: false, fenceReceiptSha256: HASH },
    prior: {
      sourceRevision: PRIOR, buildId: 12001,
      releaseRoot: "/opt/abit-support/releases/build-12001-bbbbbbbb",
      releaseId: "support-prod-20261203-bbbbbbbb",
      configPath: "/opt/abit-support/configuration/support-production-runtime-bbbbbbbb.json",
      configSha256: HASH, backendUnitSha256: HASH, transportUnitSha256: HASH, retirementUnitSha256: HASH,
    },
  };
}
const denied = (edit, code) => {
  const value = plan(); edit(value);
  assert.throws(() => validateStatePreservingUpgradePlan(value, NOW), error => error.code === code);
};

test("same-ledger plan admits an exact newer candidate without modifying its input", () => {
  const value = plan(), original = structuredClone(value);
  const result = validateStatePreservingUpgradePlan(value, NOW);
  assert.deepEqual(result, { sourceRevision: SOURCE, buildId: 12002, priorSourceRevision: PRIOR, priorBuildId: 12001 });
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(value, original);
});

test("same-ledger plan refuses missing approval, unknown purpose and unsupported schema", () => {
  for (const value of [null, {}, { ...plan(), approved: false }, { ...plan(), approved: "true" },
    { ...plan(), purpose: "OTHER_UPGRADE" }, { ...plan(), version: 1 }]) {
    assert.throws(() => validateStatePreservingUpgradePlan(value, NOW), error => error.code === "UPGRADE_PLAN_INVALID");
  }
});

test("same-ledger plan refuses stale builds, invalid commits and unbound artifact identities", () => {
  for (const edit of [
    value => { value.sourceRevision = PRIOR; },
    value => { value.sourceRevision = "bad"; },
    value => { value.prior.sourceRevision = "bad"; },
    value => { value.buildId = value.prior.buildId; },
    value => { value.buildId = 12000; },
    value => { value.buildId = 12002.5; },
    value => { value.prior.buildId = 0; },
    value => { value.artifactId = 0; },
    value => { value.artifactDigest = "unverified"; },
  ]) denied(edit, "UPGRADE_IDENTITIES_INVALID");
});

test("same-ledger candidate paths are derived from the exact build and revision", () => {
  for (const field of ["releaseRoot", "configPath", "clientScopePath", "timerConfigurationPath"]) {
    denied(value => { value[field] += "/../other"; }, "UPGRADE_PATH_INVALID");
  }
  denied(value => { value.releaseId = "support-prod-20261204-bbbbbbbb"; }, "UPGRADE_PATH_INVALID");
});

test("same-ledger prior release cannot name a different root, config or source", () => {
  for (const field of ["releaseRoot", "configPath", "releaseId"]) {
    denied(value => { value.prior[field] = value[field]; }, "PRIOR_RELEASE_INVALID");
  }
});

test("same-ledger reviews and controller entry points stay at the sealed exact paths", () => {
  for (const field of ["validationPath", "reviewPath", "rollbackReviewPath", "upgradeHelperPath", "controllerDropInPath"]) {
    denied(value => { value[field] = "/tmp/other-review.json"; }, "REVIEW_PATH_INVALID");
  }
});

test("same-ledger plan requires exact current and prior integrity hashes", () => {
  for (const field of ["configSha256", "validationSha256", "reviewSha256", "rollbackReviewSha256",
    "upgradeHelperSha256", "controllerUnitSha256", "controllerDropInSha256", "proposedBackendUnitSha256", "publicationSha256",
    "candidateVerifierSha256", "candidateInstallerSha256"]) {
    denied(value => { delete value[field]; }, "UPGRADE_HASH_REQUIRED");
    denied(value => { value[field] = HASH.toUpperCase(); }, "UPGRADE_HASH_REQUIRED");
  }
  for (const field of ["configSha256", "backendUnitSha256", "transportUnitSha256", "retirementUnitSha256"]) {
    denied(value => { delete value.prior[field]; }, "PRIOR_HASH_REQUIRED");
  }
});

test("same-ledger approval must be current, already prepared and bounded to one day", () => {
  denied(value => { value.expiresAt = "2026-12-04T10:00:00.000Z"; }, "REVIEW_EXPIRED_OR_INVALID");
  denied(value => { value.preparedAt = "2026-12-04T10:01:00.000Z"; }, "REVIEW_EXPIRED_OR_INVALID");
  denied(value => { value.expiresAt = "2026-12-05T09:00:00.001Z"; }, "REVIEW_EXPIRED_OR_INVALID");
  denied(value => { value.expiresAt = "invalid"; }, "REVIEW_EXPIRED_OR_INVALID");
  assert.throws(() => validateStatePreservingUpgradePlan(plan(), NaN), error => error.code === "REVIEW_EXPIRED_OR_INVALID");
  const boundary = plan(); boundary.expiresAt = "2026-12-05T09:00:00.000Z";
  assert.equal(validateStatePreservingUpgradePlan(boundary, NOW).buildId, 12002);
});

test("same-ledger admission cannot lower test or screenshot evidence requirements", () => {
  for (const edit of [
    value => { value.validationRequirements.minimumPassedTests = 1077; },
    value => { value.validationRequirements.minimumPassedTests = 1078.5; },
    value => { value.validationRequirements.minimumScreenshots = 27; },
    value => { delete value.validationRequirements; },
  ]) denied(edit, "VALIDATION_REQUIREMENTS_INVALID");
});

test("preserved package roots must match their independently reviewed publication", () => {
  denied(value => { value.preservedPublication.sourceRevision = SOURCE; }, "PRESERVED_PACKAGE_BINDING_INVALID");
  denied(value => { value.preservedPublication.buildId = 0; }, "PRESERVED_PACKAGE_BINDING_INVALID");
  denied(value => { value.publicationPath = "/opt/abit-support/evidence/unrelated.json"; }, "PRESERVED_PACKAGE_BINDING_INVALID");
  denied(value => { value.appRoot = value.releaseRoot; }, "PRESERVED_PACKAGE_BINDING_INVALID");
});

test("same-ledger admission refuses another ledger, owner-lock initialization or missing fence digest", () => {
  denied(value => { value.ledger.path = "/tmp/other.sqlite"; }, "LEDGER_SCOPE_INVALID");
  denied(value => { value.ledger.initializeOwnerLock = true; }, "LEDGER_SCOPE_INVALID");
  denied(value => { delete value.ledger.initializeOwnerLock; }, "LEDGER_SCOPE_INVALID");
  denied(value => { delete value.ledger.fenceReceiptSha256; }, "LEDGER_SCOPE_INVALID");
});


const publishedManifest = () => ({
  id: "/support-app", name: "ABiT Support Portal", short_name: "Support",
  start_url: "/#support-portal", scope: "/", display: "standalone",
  background_color: "#ffffff", theme_color: "#0b3c68",
  icons: [
    { src: "/support-app/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/support-app/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
});
const manifestPublication = bytes => ({
  fileName: "manifest.webmanifest", bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});

test("public manifest verification preserves the sealed disk hash and matches the actual compact runtime response", () => {
  // Reproduces the 457-byte publication / 349-byte HTTP response observed in release 10913.
  const disk = Buffer.from(JSON.stringify(publishedManifest(), null, 2) + "\n");
  const asset = manifestPublication(disk), original = structuredClone(asset);
  assert.equal(disk.length, 457);
  assert.equal(asset.sha256, "edfe89dffd1f5d53dc190bc466644cb0f0af390dd4872ffb88a6039ea45ba6a2");
  const expected = supportPublicManifestExpectation(asset, disk);
  assert.equal(expected.bytes, 349);
  assert.equal(expected.sha256, "6df0b5fa1e7c5dfe6394bb561939fe498845d7add8385905bb1a1ebfbc26bb45");
  assert.equal(expected.publishedFileSha256, asset.sha256);
  assert.notEqual(expected.sha256, asset.sha256);
  assert.equal(Object.isFrozen(expected), true);
  assert.deepEqual(asset, original);
});

test("public manifest normalization cannot bypass the reviewed file name, byte count or disk hash", () => {
  const disk = Buffer.from(JSON.stringify(publishedManifest(), null, 2) + "\n");
  const asset = manifestPublication(disk);
  for (const [changedAsset, changedBytes] of [
    [{ ...asset, fileName: "bootstrap.js" }, disk],
    [{ ...asset, bytes: asset.bytes + 1 }, disk],
    [{ ...asset, sha256: "0".repeat(64) }, disk],
    [asset, Buffer.concat([disk, Buffer.from(" ")])],
  ]) {
    assert.throws(() => supportPublicManifestExpectation(changedAsset, changedBytes),
      error => error.code === "PWA_MANIFEST_DISK_DIFFERS");
  }
});

test("public manifest verification rejects unexpected fields, routes and icons even with matching disk evidence", () => {
  for (const edit of [
    value => { value.start_url = "/#support-portal/ADMIN"; },
    value => { value.scope = "/support-app/"; },
    value => { value.name = "Unreviewed application"; },
    value => { value.icons[0].src = "https://unreviewed.example/icon.png"; },
    value => { value.icons.push({ src: "/other.png", sizes: "128x128", type: "image/png" }); },
    value => { value.unreviewed = true; },
  ]) {
    const value = publishedManifest(); edit(value);
    const disk = Buffer.from(JSON.stringify(value, null, 2) + "\n");
    assert.throws(() => supportPublicManifestExpectation(manifestPublication(disk), disk),
      error => error.code === "PWA_MANIFEST_FIELDS_DIFFER");
  }
  const malformed = Buffer.from("{invalid");
  assert.throws(() => supportPublicManifestExpectation(manifestPublication(malformed), malformed),
    error => error.code === "PWA_MANIFEST_INVALID");
});



const publicPackageBody=Buffer.from("reviewed public package\n");
const publicPackageSpec=()=>({method:"GET",name:"bootstrap.js",bytes:publicPackageBody.length,
 sha256:createHash("sha256").update(publicPackageBody).digest("hex")});
const publicConnectFailure=()=>{
 const ipv4=Object.assign(new Error("secret connection address must not enter the receipt"),{code:"ETIMEDOUT"});
 const ipv6=Object.assign(new Error("secret IPv6 address must not enter the receipt"),{code:"ENETUNREACH"});
 const cause=Object.assign(new AggregateError([ipv4,ipv6],"private transport details"),{code:"ETIMEDOUT"});
 return Object.assign(new TypeError("fetch failed"),{cause});
};

test("public download HEAD retries a transient connect failure and retains sanitized cause and success evidence",async()=>{
 const probes=[],waits=[],requests=[];let call=0;
 const value=await probeSupportPublicPackage({method:"HEAD",name:"mac-arm64"},{
  fetchImpl:async(url,options)=>{requests.push({url,method:options.method,redirect:options.redirect,body:options.body});
   if(++call===1)throw publicConnectFailure();return new Response(null,{status:401});},
  wait:async ms=>waits.push(ms),onProbe:probe=>probes.push(probe),
 });
 assert.equal(value.verified,true);assert.equal(value.status,401);assert.equal(value.attempt,2);
 assert.deepEqual(waits,[1200]);assert.equal(requests.length,2);
 for(const request of requests)assert.deepEqual(request,{url:"https://support.abit.ai/api/support/platforms/downloads/mac-arm64",method:"HEAD",redirect:"manual",body:undefined});
 const complete=probes.filter(x=>x.completed);
 assert.equal(complete.length,2);assert.equal(complete[0].errorCode,"PUBLIC_PACKAGE_TRANSPORT_FAILED");
 assert.deepEqual(complete[0].causeCodes,["ETIMEDOUT","ENETUNREACH"]);assert.equal(complete[0].phase,"REQUEST");
 assert.equal(complete[0].status,null);assert.equal(complete[0].retryable,true);
 assert.equal(complete[1].errorCode,null);assert.deepEqual(complete[1].causeCodes,[]);assert.equal(complete[1].phase,"VERIFIED");
 assert.equal(JSON.stringify(probes).includes("secret"),false);assert.equal(JSON.stringify(probes).includes("private transport"),false);
});

test("public package persistent transport failure stops after exactly four attempts with the final failed probe",async()=>{
 const probes=[],waits=[];let calls=0;
 await assert.rejects(probeSupportPublicPackage({method:"HEAD",name:"windows-x64"},{
  fetchImpl:async()=>{calls++;throw publicConnectFailure();},wait:async ms=>waits.push(ms),onProbe:p=>probes.push(p),
 }),error=>error.code==="PUBLIC_PACKAGE_TRANSPORT_FAILED"&&error.publicPackageProbe.attempt===4&&
  error.publicPackageProbe.status===null&&error.publicPackageProbe.phase==="REQUEST"&&error.publicPackageProbe.retryable===false);
 assert.equal(calls,4);assert.deepEqual(waits,[1200,1200,1200]);assert.equal(probes.filter(p=>p.completed).length,4);
 assert.equal(probes.some(p=>p.verified),false);
});

test("all four reviewed installer HEAD endpoints require401 without optional Content-Length or reading a body",async()=>{
 const requests=[];
 for(const name of ["android","windows-x64","mac-arm64","mac-x64"]){
  const value=await probeSupportPublicPackage({method:"HEAD",name},{
   fetchImpl:async(url,options)=>{requests.push({url,method:options.method});return{status:401,
    arrayBuffer:async()=>{throw new Error("HEAD must not read a body");}};},
   wait:async()=>{throw new Error("No retry expected");},
  });
  assert.equal(value.status,401);assert.equal(value.verified,true);assert.equal(value.attempt,1);
 }
 assert.equal(requests.length,4);assert.equal(new Set(requests.map(x=>x.url)).size,4);
 assert.ok(requests.every(x=>x.method==="HEAD"));
});

test("download status mismatches and redirects fail immediately even when a later fetch would return401",async()=>{
 for(const status of [200,302,403,404,500]){
  let calls=0,waits=0;
  await assert.rejects(probeSupportPublicPackage({method:"HEAD",name:"android"},{
   fetchImpl:async()=>new Response(null,{status:++calls===1?status:401}),wait:async()=>{waits++;},
  }),error=>error.code==="DOWNLOAD_AUTHENTICATION_BOUNDARY_UNVERIFIED"&&
   error.publicPackageProbe.status===status&&error.publicPackageProbe.phase==="RESPONSE_HEADERS");
  assert.equal(calls,1);assert.equal(waits,0);
 }
});

test("public PWA GET retries a connect failure only while preserving exact reviewed byte and SHA acceptance",async()=>{
 let calls=0;const waits=[];
 const value=await probeSupportPublicPackage(publicPackageSpec(),{
  fetchImpl:async(_url,options)=>{assert.equal(options.method,"GET");assert.equal(options.redirect,"manual");
   if(++calls===1)throw publicConnectFailure();return new Response(publicPackageBody,{status:200});},
  wait:async ms=>waits.push(ms),
 });
 assert.equal(calls,2);assert.deepEqual(waits,[1200]);assert.equal(value.status,200);
 assert.equal(value.bytes,publicPackageSpec().bytes);assert.equal(value.sha256,publicPackageSpec().sha256);
});

test("public PWA incomplete response-body transport failure retries without accepting partial bytes",async()=>{
 let calls=0;const probes=[];
 const value=await probeSupportPublicPackage(publicPackageSpec(),{
  fetchImpl:async()=>++calls===1?{status:200,arrayBuffer:async()=>{
   throw Object.assign(new TypeError("terminated"),{cause:Object.assign(new Error("private socket"),{code:"UND_ERR_SOCKET"})});
  }}:new Response(publicPackageBody,{status:200}),
  wait:async()=>{},onProbe:p=>probes.push(p),
 });
 assert.equal(calls,2);assert.equal(value.verified,true);
 const failed=probes.find(p=>p.completed&&!p.verified);
 assert.equal(failed.phase,"BODY");assert.equal(failed.status,200);
 assert.deepEqual(failed.causeCodes,["UND_ERR_SOCKET"]);assert.equal(failed.errorCode,"PUBLIC_PACKAGE_TRANSPORT_FAILED");
});

test("public PWA status length and hash mismatches are terminal and cannot be hidden by a later correct response",async()=>{
 const altered=Buffer.from(publicPackageBody);altered[0]^=1;
 for(const first of [
  ()=>new Response("upstream error",{status:503}),
  ()=>new Response(Buffer.concat([publicPackageBody,Buffer.from("extra")]),{status:200}),
  ()=>new Response(altered,{status:200}),
 ]){
  let calls=0,waits=0;
  await assert.rejects(probeSupportPublicPackage(publicPackageSpec(),{
   fetchImpl:async()=>++calls===1?first():new Response(publicPackageBody,{status:200}),wait:async()=>{waits++;},
  }),error=>error.code==="PUBLIC_PWA_ASSET_DIFFERS"&&error.publicPackageProbe.retryable===false);
  assert.equal(calls,1);assert.equal(waits,0);
 }
});

test("public package probe internal request timeout retries only within its fixed read-only bound",async()=>{
 let calls=0;
 const value=await probeSupportPublicPackage({method:"HEAD",name:"mac-x64"},{
  fetchImpl:async()=>{if(++calls===1)throw Object.assign(new Error("private timeout context"),{name:"TimeoutError"});
   return new Response(null,{status:401});},wait:async()=>{},
 });
 assert.equal(calls,2);assert.equal(value.verified,true);
});

test("public package certificate and unexpected programming failures are not retried or mistaken for success",async()=>{
 for(const error of [
  Object.assign(new TypeError("fetch failed"),{cause:Object.assign(new Error("private certificate context"),{code:"DEPTH_ZERO_SELF_SIGNED_CERT"})}),
  new TypeError("unexpected application bug"),
 ]){
  let calls=0,waits=0;
  await assert.rejects(probeSupportPublicPackage({method:"HEAD",name:"android"},{
   fetchImpl:async()=>{calls++;throw error;},wait:async()=>{waits++;},
  }),value=>value.code==="PUBLIC_PACKAGE_PROBE_FAILED"&&value.publicPackageProbe.retryable===false);
  assert.equal(calls,1);assert.equal(waits,0);
 }
});

test("public package probes cannot send mutations credentials or unreviewed paths and cannot expand retry bounds",async()=>{
 const cases=[
  [{method:"POST",name:"android"},{}],
  [{method:"GET",name:"android"},{}],
  [{method:"HEAD",name:"../other"},{}],
  [{method:"HEAD",name:"android?secret=value"},{}],
  [{method:"HEAD",name:"android",body:"write"},{}],
  [{method:"HEAD",name:"android",headers:{Authorization:"secret"}},{}],
  [{method:"HEAD",name:"android"},{attempts:0}],
  [{method:"HEAD",name:"android"},{attempts:5}],
  [{method:"HEAD",name:"android"},{attempts:1.5}],
  [{method:"HEAD",name:"android"},{timeoutMs:0}],
  [{method:"HEAD",name:"android"},{timeoutMs:10001}],
 ];
 for(const [spec,options]of cases){
  let calls=0;
  await assert.rejects(probeSupportPublicPackage(spec,{...options,fetchImpl:async()=>{calls++;return new Response(null,{status:401});}}),
   error=>error.code==="PUBLIC_PACKAGE_PROBE_SCOPE_INVALID");
  assert.equal(calls,0);
 }
 for(const change of [spec=>{spec.bytes=0;},spec=>{spec.sha256="unverified";}]){
  const spec=publicPackageSpec();change(spec);let calls=0;
  await assert.rejects(probeSupportPublicPackage(spec,{fetchImpl:async()=>{calls++;return new Response(publicPackageBody);}}),
   error=>error.code==="PUBLIC_PWA_EXPECTATION_INVALID");
  assert.equal(calls,0);
 }
});


const RELAY_PATH = "/opt/abit-support/configuration/support-relay-master-20261204.json";
const RELAY_SCOPE = { erpSite: "https://erp.abit.ai", namespace: "abit:support",
  projectId: "g-p-6aeae0fee2148191a1c070d0bb8933dd", relayUrl: "http://127.0.0.1:8810/chatgpt-relay",
  tokenReference: "/srv/abit-dev-linux/relay-runtime/secrets/relay.token" };
function assistantFixture() {
  const upgrade = plan();
  const old = { sourceRevision: PRIOR, artifactDigest: HASH, releaseId: upgrade.prior.releaseId,
    reviewId: "old-review", reviewedBy: "reviewer", expiresAt: "2027-12-03T09:00:00.000Z",
    runtimeId: "same-runtime", stateRoot: "/var/lib/abit-support", host: { user: "mcpdev", serviceName: "abit-support-backend.service" },
    nativeScope: { erpSite: RELAY_SCOPE.erpSite, approvedProjects: [{ projectId: "PROJ-0189", company: "ABIT LLC" }],
      allowedOperations: ["DRAFT_TIME_CREATE"], clientScopeSha256: HASH },
    configurationReferences: { environmentFile: "/opt/abit-support/configuration/support.env",
      clientScopeFile: "/opt/abit-support/configuration/old-client.json", timerConfigurationFile: "/opt/abit-support/configuration/old-timer.json" },
    approval: { approvedBy: "existing-reviewer", authority: "UNCHANGED" },
    deployment: { allowNewService: false, expectedCurrentUnitSha256: HASH,
      rollback: { action: "RESTORE_PRIOR_UNIT_STOPPED", evidenceSha256: HASH },
      bridge: { frontendArtifactDigest: HASH, acceptanceEvidenceSha256: HASH } } };
  const newer = structuredClone(old);
  Object.assign(newer, { sourceRevision: SOURCE, releaseId: upgrade.releaseId, reviewId: "candidate-review" });
  Object.assign(newer.configurationReferences, { clientScopeFile: upgrade.clientScopePath,
    timerConfigurationFile: upgrade.timerConfigurationPath, relayConfigurationFile: RELAY_PATH });
  const configuration = { version: 1, environment: "PRODUCTION", reviewed: true, ...RELAY_SCOPE,
    reviewId: "support-assistant-master-20261204", expiresAt: newer.expiresAt };
  const preflight = { version: 1, purpose: "SUPPORT_ASSISTANT_EXISTING_RELAY_PREFLIGHT", ...RELAY_SCOPE,
    priorSourceRevision: PRIOR, capturedAt: "2026-12-04T09:30:00.000Z", runtimeUser: "mcpdev", runtimeUid: 999,
    readOnly: true, credentialsCopied: false, credentialContentsOutput: false, servicesChanged: false, promptsSent: 0, messagesSent: 0,
    accountHttpStatus: 200, accountEndpointVerified: true, projectsHttpStatus: 200, projectCatalogComplete: true,
    approvedMasterProjectMatched: true, accountScopeMatches: true };
  upgrade.assistantReferenceAmendment = { version: 1, purpose: "SUPPORT_ASSISTANT_REFERENCE_ADDITION",
    referenceKey: "relayConfigurationFile", previousReference: null, nextReference: RELAY_PATH,
    configurationSha256: HASH, preflightPath: "/opt/abit-support/evidence/support-relay-preflight-12002-aaaaaaaa.json", preflightSha256: HASH };
  upgrade.referenceHashes = {}; upgrade.prior.referenceHashes = {};
  const review = { approved: true, sourceRevision: SOURCE, buildId: upgrade.buildId, artifactId: upgrade.artifactId };
  const f = { upgrade, review, old, newer, configuration, preflight,
    configurationUid: 999, configurationMode: 0o600, preflightUid: 0, preflightMode: 0o600 };
  f.seal = () => {
    f.configurationBytes = Buffer.from(JSON.stringify(configuration) + "\n");
    f.preflightBytes = Buffer.from(JSON.stringify(preflight) + "\n");
    const amendment = upgrade.assistantReferenceAmendment;
    amendment.configurationSha256 = createHash("sha256").update(f.configurationBytes).digest("hex");
    amendment.preflightSha256 = createHash("sha256").update(f.preflightBytes).digest("hex");
    upgrade.referenceHashes[RELAY_PATH] = amendment.configurationSha256;
    review.assistantReferenceAmendment = structuredClone(amendment);
  };
  f.seal(); return f;
}
const assistantDenied = (change, code, reseal = false) => {
  const f = assistantFixture(); change(f); if (reseal) f.seal();
  assert.throws(() => validateSupportAssistantReferenceAmendment(f, NOW), error => error.code === code);
};

test("Assistant amendment admits only a sealed additive exact Master Project reference without mutating inputs", () => {
  for (const absent of [undefined, null]) {
    const f = assistantFixture();
    if (absent === null) f.old.configurationReferences.relayConfigurationFile = null;
    const original = JSON.stringify({ upgrade: f.upgrade, old: f.old, newer: f.newer, review: f.review });
    const result = validateSupportAssistantReferenceAmendment(f, NOW);
    assert.equal(result.nextReference, RELAY_PATH); assert.equal(result.projectId, RELAY_SCOPE.projectId);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(JSON.stringify({ upgrade: f.upgrade, old: f.old, newer: f.newer, review: f.review }), original);
    assert.equal(validateStatePreservingUpgradePlan(f.upgrade, NOW).buildId, 12002);
  }
});

test("Assistant amendment denies replacement, wrong paths, wrong reference keys and extra activation flags", () => {
  assistantDenied(f => { f.old.configurationReferences.relayConfigurationFile = "/opt/abit-support/configuration/existing.json"; }, "ASSISTANT_ADDITION_ONLY");
  assistantDenied(f => { f.newer.configurationReferences.relayConfigurationFile = "/tmp/relay.json"; }, "ASSISTANT_ADDITION_ONLY");
  for (const change of [f => { f.upgrade.assistantReferenceAmendment.previousReference = "/old.json"; },
    f => { f.upgrade.assistantReferenceAmendment.nextReference = "/opt/abit-support/configuration/../relay.json"; },
    f => { f.upgrade.assistantReferenceAmendment.referenceKey = "messagingConfigurationFile"; }]) {
    assistantDenied(change, "ASSISTANT_REFERENCE_SCOPE_INVALID");
  }
  assistantDenied(f => { f.upgrade.assistantReferenceAmendment.activateWhatsApp = true; }, "ASSISTANT_AMENDMENT_INVALID");
  assistantDenied(f => { f.upgrade.assistantReferenceAmendment.preflightPath = "/tmp/proof.json"; }, "ASSISTANT_PREFLIGHT_PATH_INVALID");
});

test("Assistant plan and exact candidate review must bind the same optional reference amendment", () => {
  for (const change of [f => { delete f.review.assistantReferenceAmendment; },
    f => { f.review.assistantReferenceAmendment.configurationSha256 = HASH; },
    f => { f.review.sourceRevision = PRIOR; }, f => { f.review.buildId--; },
    f => { f.review.artifactId++; }, f => { f.review.approved = false; }]) {
    assistantDenied(change, "ASSISTANT_REVIEW_NOT_BOUND");
  }
});

test("Assistant admission requires exact configuration/preflight bytes and owner identities", () => {
  assistantDenied(f => { f.configurationBytes = Buffer.concat([f.configurationBytes, Buffer.from(" ")]); }, "ASSISTANT_CONFIGURATION_HASH_MISMATCH");
  assistantDenied(f => { f.preflightBytes = Buffer.concat([f.preflightBytes, Buffer.from(" ")]); }, "ASSISTANT_PREFLIGHT_HASH_MISMATCH");
  for (const change of [f => { f.configurationUid = 0; }, f => { f.configurationMode = 0o640; },
    f => { f.preflightUid = 999; }, f => { f.preflightMode = 0o644; }]) {
    assistantDenied(change, "ASSISTANT_EVIDENCE_OWNER_INVALID");
  }
  assistantDenied(f => { f.upgrade.referenceHashes[RELAY_PATH] = HASH; }, "ASSISTANT_REFERENCE_HASH_NOT_BOUND");
  assistantDenied(f => { f.upgrade.prior.referenceHashes[RELAY_PATH] = f.upgrade.assistantReferenceAmendment.configurationSha256; }, "ASSISTANT_REFERENCE_HASH_NOT_BOUND");
});

test("Assistant config cannot change ERP, project, namespace, relay, credential or enable another provider", () => {
  for (const change of [f => { f.configuration.erpSite = "https://other.example"; },
    f => { f.configuration.projectId = "g-p-other-master-project"; }, f => { f.configuration.namespace = "another:tenant"; },
    f => { f.configuration.relayUrl = "http://127.0.0.1:18789/tools/invoke"; },
    f => { f.configuration.tokenReference = "/tmp/another-token"; }, f => { f.configuration.messagingEnabled = true; },
    f => { f.configuration.reviewed = false; }, f => { f.configuration.environment = "DEV"; }]) {
    assistantDenied(change, "ASSISTANT_CONFIGURATION_SCOPE_INVALID", true);
  }
  assistantDenied(f => { f.old.nativeScope.erpSite = "https://other.example"; }, "ASSISTANT_ERP_SCOPE_INVALID");
});

test("Assistant preflight must be fresh, passive, same account and exact Master Project with no sends", () => {
  for (const capturedAt of ["invalid", "2026-12-04T10:00:00.001Z", "2026-12-03T09:59:59.999Z"]) {
    assistantDenied(f => { f.preflight.capturedAt = capturedAt; }, "ASSISTANT_PREFLIGHT_STALE", true);
  }
  for (const change of [f => { f.preflight.priorSourceRevision = SOURCE; },
    f => { f.preflight.accountScopeMatches = false; }, f => { f.preflight.projectCatalogComplete = false; },
    f => { f.preflight.approvedMasterProjectMatched = false; }, f => { f.preflight.promptsSent = 1; },
    f => { f.preflight.messagesSent = 1; }, f => { f.preflight.credentialsCopied = true; },
    f => { f.preflight.servicesChanged = true; }, f => { f.preflight.runtimeUser = "root"; },
    f => { f.preflight.gatewayHealthOnly = true; }]) {
    assistantDenied(change, "ASSISTANT_PREFLIGHT_SCOPE_INVALID", true);
  }
});

test("Assistant allowance does not weaken full reference, native capability, service, owner or state equality", () => {
  for (const change of [f => { f.newer.configurationReferences.messagingConfigurationFile = "/opt/abit-support/configuration/mail.json"; },
    f => { f.newer.configurationReferences.speechConfigurationFile = "/opt/abit-support/configuration/speech.json"; },
    f => { f.newer.configurationReferences.environmentFile = "/opt/abit-support/configuration/other.env"; },
    f => { f.newer.nativeScope.allowedOperations.push("ASSIGN_ADD"); },
    f => { f.newer.nativeScope.approvedProjects.push({ projectId: "OTHER", company: "OTHER" }); },
    f => { f.newer.host.user = "root"; }, f => { f.newer.host.serviceName = "other.service"; },
    f => { f.newer.stateRoot = "/tmp/new-state"; }, f => { f.newer.runtimeId = "new-runtime"; },
    f => { f.newer.deployment.allowNewService = true; }]) {
    assistantDenied(change, "UNREVIEWED_CONFIGURATION_CHANGE");
  }
});

test("invalid optional Assistant plan is rejected before the release can read private references", () => {
  const f = assistantFixture(); f.upgrade.assistantReferenceAmendment.nextReference = "/tmp/untrusted.json";
  assert.throws(() => validateStatePreservingUpgradePlan(f.upgrade, NOW), error => error.code === "ASSISTANT_REFERENCE_SCOPE_INVALID");
  delete f.upgrade.assistantReferenceAmendment.configurationSha256;
  assert.throws(() => validateStatePreservingUpgradePlan(f.upgrade, NOW), error => error.code === "ASSISTANT_AMENDMENT_INVALID");
});


const STOPPED_PURPOSE = "SUPPORT_STOPPED_NATIVE_SAVE_PRECISION";
const STOPPED_ID = "11111111-2222-4333-8444-555555555555";
const STOPPED_USER = "qa-stopped@example.test";
const STOPPED_TS = "TS-QA-STOPPED";
const digestBytes = bytes => createHash("sha256").update(bytes).digest("hex");
function stoppedFixture() {
  const upgrade = plan();
  Object.assign(upgrade.ledger, { ledgerId: "qa-ledger", writerId: "qa-writer",
    identity: { device: "1", inode: "101", uid: 999 }, ownerIdentity: { device: "1", inode: "102", uid: 999 } });
  const start = NOW - 1600000, end = start + 1546000;
  const correlation = "[Support time: " + STOPPED_ID + "]";
  const body = { doctype: "Timesheet", docstatus: 0, company: "QA COMPANY", employee: "EMP-QA",
    user: STOPPED_USER, time_logs: [{ task: "TASK-QA", project: "PROJECT-QA", activity_type: "Development",
      from_time: "2026-12-03 23:33:20", to_time: "2026-12-03 23:59:06", hours: 1546 / 3600,
      is_billable: 0, description: "QA frozen work\n" + correlation + "\n[Support UTC " +
        new Date(start).toISOString() + " / " + new Date(end).toISOString() + "]" }] };
  const sessionRow = { id: STOPPED_ID, user: STOPPED_USER, task: "TASK-QA", project: "PROJECT-QA",
    activity: "Development", status: "needs_review", started_ms: start, ended_ms: end, elapsed_ms: 1546000,
    active_since_ms: null, timesheet: null, error_code: "NATIVE_TIME_MISMATCH", updated_ms: end + 1000 };
  const saveRow = { session_id: STOPPED_ID, erp_site: "https://erp.abit.ai", erp_user: STOPPED_USER,
    body_json: JSON.stringify(body), body_hash: digestBytes(JSON.stringify(body)), correlation, seconds: 1546,
    state: "UNCERTAIN", timesheet: STOPPED_TS, created_ms: end, updated_ms: end + 1000,
    native_schema_json: JSON.stringify({ erpSite: "https://erp.abit.ai", hoursPrecision: 3, timeZone: "America/Adak" }),
    segments_json: JSON.stringify([{ fromMs: start, toMs: end }]) };
  const doc = { ...structuredClone(body), name: STOPPED_TS, total_billable_hours: 0 };
  doc.time_logs[0].hours = 0.429444;
  const evidence = { version: 1, purpose: STOPPED_PURPOSE,
    capturedAt: new Date(NOW - 1000).toISOString(), expiresAt: new Date(NOW + 29 * 60000).toISOString(),
    erpSite: "https://erp.abit.ai", erpUser: STOPPED_USER, sessionId: STOPPED_ID, timesheetId: STOPPED_TS,
    sourceRevision: SOURCE, buildId: upgrade.buildId, artifactDigest: upgrade.artifactDigest,
    priorSourceRevision: PRIOR, priorBuildId: upgrade.prior.buildId,
    ledger: structuredClone(Object.fromEntries(["path", "ledgerId", "writerId", "identity", "ownerIdentity"].map(key => [key, upgrade.ledger[key]]))),
    readOnly: true, nativeWrites: 0, databaseWrites: 0, servicesChanged: 0,
    nativeRead: { method: "GET", doctype: "Timesheet", name: STOPPED_TS, httpStatus: 200 },
    nativeLookup: { method: "GET", doctype: "Timesheet",
      filters: [["Timesheet Detail", "description", "like", "%" + correlation + "%"]],
      httpStatus: 200, complete: true, matchingTimesheetIds: [STOPPED_TS] },
    sessionRow, saveRow, nativeDocumentJson: JSON.stringify(doc), candidateVerifierSha256: HASH,
    candidateVerificationAccepted: true, priorVerificationAccepted: false };
  upgrade.stoppedSavedPrecisionException = { version: 1, purpose: STOPPED_PURPOSE,
    erpSite: evidence.erpSite, erpUser: STOPPED_USER, sessionId: STOPPED_ID, timesheetId: STOPPED_TS,
    evidencePath: "/opt/abit-support/evidence/support-stopped-save-precision-12002-aaaaaaaa.json",
    evidenceSha256: HASH, sessionRowSha256: HASH, saveRowSha256: HASH, frozenBodySha256: HASH,
    nativeDocumentSha256: HASH, candidateVerifierSha256: HASH };
  const review = { approved: true, sourceRevision: SOURCE, buildId: upgrade.buildId, artifactId: upgrade.artifactId };
  const f = { upgrade, review, evidence, evidenceUid: 0, evidenceMode: 0o400,
    candidateVerifierSha256: HASH, verifyCandidate: verifySupportTimesheet };
  f.seal = () => {
    const a = upgrade.stoppedSavedPrecisionException;
    a.sessionRowSha256 = supportStoppedSaveRowSha256(evidence.sessionRow);
    a.saveRowSha256 = supportStoppedSaveRowSha256(evidence.saveRow);
    a.frozenBodySha256 = digestBytes(evidence.saveRow.body_json);
    a.nativeDocumentSha256 = digestBytes(evidence.nativeDocumentJson);
    f.evidenceBytes = Buffer.from(JSON.stringify(evidence) + "\n");
    a.evidenceSha256 = digestBytes(f.evidenceBytes);
    review.stoppedSavedPrecisionException = structuredClone(a);
  };
  f.seal(); return f;
}
const stoppedDenied = (change, code, reseal = false) => {
  const f = stoppedFixture(); change(f); if (reseal) f.seal();
  assert.throws(() => validateSupportStoppedSavedPrecisionException(f, NOW), error => error.code === code, code);
};
const changeNative = (f, change) => {
  const doc = JSON.parse(f.evidence.nativeDocumentJson); change(doc); f.evidence.nativeDocumentJson = JSON.stringify(doc);
};
const changeFrozen = (f, change) => {
  const body = JSON.parse(f.evidence.saveRow.body_json); change(body);
  f.evidence.saveRow.body_json = JSON.stringify(body); f.evidence.saveRow.body_hash = digestBytes(f.evidence.saveRow.body_json);
};

test("stopped precision exception admits one exact stopped native-saved intent without acknowledging or mutating it", () => {
  const f = stoppedFixture(), original = JSON.stringify({ upgrade: f.upgrade, review: f.review, evidence: f.evidence });
  const result = validateSupportStoppedSavedPrecisionException(f, NOW);
  assert.equal(result.sessionId, STOPPED_ID); assert.equal(result.timesheetId, STOPPED_TS);
  assert.equal(result.preserved, true); assert.equal(result.nativeWrites, 0); assert.equal(result.replayed, false);
  assert.equal(result.businessCompletionVerified, false); assert.equal(Object.isFrozen(result), true);
  assert.equal(JSON.stringify({ upgrade: f.upgrade, review: f.review, evidence: f.evidence }), original);
  assert.equal(validateStatePreservingUpgradePlan(f.upgrade, NOW).buildId, 12002);
  const ordinary = plan(); assert.equal(Object.hasOwn(ordinary, "stoppedSavedPrecisionException"), false);
  assert.equal(validateStatePreservingUpgradePlan(ordinary, NOW).buildId, 12002);
});

test("stopped precision optional plan refuses broad flags malformed identities and unbound paths", () => {
  for (const change of [
    f => { f.upgrade.stoppedSavedPrecisionException = null; },
    f => { f.upgrade.stoppedSavedPrecisionException.allowAnyPending = true; },
    f => { delete f.upgrade.stoppedSavedPrecisionException.nativeDocumentSha256; },
  ]) stoppedDenied(change, "STOPPED_SAVE_EXCEPTION_INVALID");
  for (const change of [
    f => { f.upgrade.stoppedSavedPrecisionException.erpSite = "https://another.example"; },
    f => { f.upgrade.stoppedSavedPrecisionException.erpUser = " " + STOPPED_USER; },
    f => { f.upgrade.stoppedSavedPrecisionException.sessionId = "any"; },
  ]) stoppedDenied(change, "STOPPED_SAVE_SCOPE_INVALID");
  stoppedDenied(f => { f.upgrade.stoppedSavedPrecisionException.evidencePath = "/tmp/proof.json"; }, "STOPPED_SAVE_EVIDENCE_PATH_INVALID");
  stoppedDenied(f => { f.upgrade.stoppedSavedPrecisionException.nativeDocumentSha256 = "none"; }, "STOPPED_SAVE_HASH_REQUIRED");
});

test("stopped precision exception requires an exact approved source build artifact and review binding", () => {
  for (const change of [
    f => { delete f.review.stoppedSavedPrecisionException; },
    f => { f.review.stoppedSavedPrecisionException.sessionRowSha256 = HASH; },
    f => { f.review.approved = false; }, f => { f.review.sourceRevision = PRIOR; },
    f => { f.review.buildId--; }, f => { f.review.artifactId++; },
  ]) stoppedDenied(change, "STOPPED_SAVE_REVIEW_NOT_BOUND");
  for (const change of [
    f => { f.evidence.sourceRevision = PRIOR; }, f => { f.evidence.buildId--; },
    f => { f.evidence.artifactDigest = "e".repeat(64); },
    f => { f.evidence.priorSourceRevision = SOURCE; }, f => { f.evidence.priorBuildId--; },
    f => { f.evidence.erpUser = "other@example.test"; }, f => { f.evidence.erpSite = "https://other.example"; },
    f => { f.evidence.sessionId = "other"; }, f => { f.evidence.timesheetId = "other"; },
    f => { f.evidence.readOnly = false; }, f => { f.evidence.nativeWrites = 1; },
    f => { f.evidence.databaseWrites = 1; }, f => { f.evidence.servicesChanged = 1; },
    f => { f.evidence.candidateVerificationAccepted = false; }, f => { f.evidence.priorVerificationAccepted = true; },
  ]) stoppedDenied(change, "STOPPED_SAVE_EVIDENCE_SCOPE_INVALID", true);
});

test("stopped precision evidence requires root-only exact bytes and unchanged ledger identity", () => {
  for (const change of [f => { f.evidenceUid = 999; }, f => { f.evidenceMode = 0o640; }, f => { f.evidenceMode = 0o644; }])
    stoppedDenied(change, "STOPPED_SAVE_EVIDENCE_OWNER_INVALID");
  stoppedDenied(f => { f.evidenceBytes = Buffer.concat([f.evidenceBytes, Buffer.from(" ")]); }, "STOPPED_SAVE_EVIDENCE_HASH_MISMATCH");
  stoppedDenied(f => { f.evidence.ledger.identity.inode = "999"; }, "STOPPED_SAVE_LEDGER_SCOPE_INVALID", true);
  stoppedDenied(f => { f.evidence.ledger.ownerIdentity = { device: "1", inode: "999", uid: 999 }; }, "STOPPED_SAVE_LEDGER_SCOPE_INVALID", true);
  stoppedDenied(f => { f.evidence.extra = true; }, "STOPPED_SAVE_EVIDENCE_SHAPE_INVALID", true);
  stoppedDenied(f => { f.evidence.sessionRow.updated_ms++; f.evidenceBytes = Buffer.from(JSON.stringify(f.evidence));
    f.upgrade.stoppedSavedPrecisionException.evidenceSha256 = digestBytes(f.evidenceBytes);
    f.review.stoppedSavedPrecisionException = structuredClone(f.upgrade.stoppedSavedPrecisionException); },
  "STOPPED_SAVE_ROW_HASH_MISMATCH");
});

test("stopped precision proof expires within thirty minutes and rejects future stale or invalid capture", () => {
  for (const change of [
    f => { f.evidence.capturedAt = new Date(NOW + 1).toISOString(); },
    f => { f.evidence.expiresAt = new Date(NOW).toISOString(); },
    f => { f.evidence.expiresAt = new Date(Date.parse(f.evidence.capturedAt) + 1800001).toISOString(); },
    f => { f.evidence.capturedAt = "invalid"; }, f => { f.evidence.expiresAt = "invalid"; },
    f => { f.evidence.capturedAt = new Date(NOW - 1800001).toISOString(); },
  ]) stoppedDenied(change, "STOPPED_SAVE_EVIDENCE_STALE", true);
  const f = stoppedFixture();
  assert.throws(() => validateSupportStoppedSavedPrecisionException(f, NaN), e => e.code === "STOPPED_SAVE_EVIDENCE_STALE");
});

test("stopped precision admission requires a complete unique native correlation GET and exact document GET", () => {
  for (const change of [
    f => { f.evidence.nativeLookup.matchingTimesheetIds.push("TS-OTHER"); },
    f => { f.evidence.nativeLookup.matchingTimesheetIds = []; },
    f => { f.evidence.nativeLookup.matchingTimesheetIds = ["TS-OTHER"]; },
    f => { f.evidence.nativeLookup.complete = false; },
    f => { f.evidence.nativeLookup.method = "POST"; },
    f => { f.evidence.nativeLookup.httpStatus = 404; },
    f => { f.evidence.nativeLookup.filters[0][3] = "%some other correlation%"; },
  ]) stoppedDenied(change, "STOPPED_SAVE_NATIVE_MATCH_NOT_UNIQUE", true);
  for (const change of [
    f => { f.evidence.nativeRead.method = "POST"; }, f => { f.evidence.nativeRead.name = "TS-OTHER"; },
    f => { f.evidence.nativeRead.httpStatus = 403; },
  ]) stoppedDenied(change, "STOPPED_SAVE_NATIVE_READ_INVALID", true);
});

test("stopped precision admission refuses active resumed completed or nonprecision sessions and altered frozen saves", () => {
  for (const change of [
    f => { f.evidence.sessionRow.status = "running"; }, f => { f.evidence.sessionRow.active_since_ms = NOW; },
    f => { f.evidence.sessionRow.status = "completed"; }, f => { f.evidence.sessionRow.timesheet = STOPPED_TS; },
    f => { f.evidence.sessionRow.error_code = "OTHER"; }, f => { f.evidence.sessionRow.elapsed_ms++; },
    f => { f.evidence.sessionRow.ended_ms++; }, f => { f.evidence.sessionRow.user = "another@example.test"; },
  ]) stoppedDenied(change, "STOPPED_SAVE_SESSION_NOT_STOPPED", true);
  for (const change of [
    f => { f.evidence.saveRow.state = "PENDING"; }, f => { f.evidence.saveRow.state = "DISPATCHED"; },
    f => { f.evidence.saveRow.timesheet = "TS-OTHER"; }, f => { f.evidence.saveRow.seconds++; },
    f => { f.evidence.saveRow.erp_user = "another@example.test"; }, f => { f.evidence.saveRow.body_hash = HASH; },
  ]) stoppedDenied(change, "STOPPED_SAVE_INTENT_INVALID", true);
  stoppedDenied(f => { f.evidence.saveRow.segments_json = JSON.stringify([{ fromMs: NOW - 2000, toMs: NOW - 1000 }]); },
    "STOPPED_SAVE_FROZEN_SCOPE_INVALID", true);
  stoppedDenied(f => changeFrozen(f, body => { body.time_logs[0].description = "missing frozen UTC"; }),
    "STOPPED_SAVE_FROZEN_INTERVAL_INVALID", true);
});

test("stopped precision candidate still enforces Draft owner company project dates descriptions and nonbillable values", () => {
  for (const change of [
    doc => { doc.docstatus = 1; }, doc => { doc.user = "other@example.test"; },
    doc => { doc.company = "OTHER"; }, doc => { doc.employee = "OTHER"; },
    doc => { doc.name = "TS-OTHER"; }, doc => { doc.total_billable_hours = 1; },
    doc => { doc.time_logs[0].task = "OTHER"; }, doc => { doc.time_logs[0].project = "OTHER"; },
    doc => { doc.time_logs[0].activity_type = "OTHER"; }, doc => { doc.time_logs[0].from_time += "x"; },
    doc => { doc.time_logs[0].to_time += "x"; }, doc => { doc.time_logs[0].description += "x"; },
    doc => { doc.time_logs[0].is_billable = 1; }, doc => { doc.time_logs[0].billable_hours = 1; },
    doc => { doc.time_logs.push({ ...doc.time_logs[0] }); }, doc => { doc.time_logs[0].hours += 1 / 3600; },
  ]) stoppedDenied(f => changeNative(f, change), "STOPPED_SAVE_CANDIDATE_REJECTED", true);
  stoppedDenied(f => { f.verifyCandidate = () => false; }, "STOPPED_SAVE_CANDIDATE_REJECTED");
  stoppedDenied(f => { f.candidateVerifierSha256 = "f".repeat(64); }, "STOPPED_SAVE_CANDIDATE_NOT_BOUND");
  stoppedDenied(f => { f.evidence.candidateVerifierSha256 = "f".repeat(64); }, "STOPPED_SAVE_CANDIDATE_NOT_BOUND", true);
});

test("stopped precision allowance is unavailable when exact or declared precision already verified", () => {
  for (const hours of [1546 / 3600, 0.429]) stoppedDenied(f => changeNative(f, doc => { doc.time_logs[0].hours = hours; }),
    "STOPPED_SAVE_NOT_PRECISION_ONLY", true);
  stoppedDenied(f => { const schema = JSON.parse(f.evidence.saveRow.native_schema_json);
    schema.hoursPrecision = 6; f.evidence.saveRow.native_schema_json = JSON.stringify(schema); },
  "STOPPED_SAVE_FROZEN_SCOPE_INVALID", true);
});

// Execute the actual embedded Python gate functions in CI, without calling its root
// entry point or touching files, services, SQLite, network or native business state.
function pythonLedgerGates(cases) {
  const source = readFileSync(new URL("../scripts/support-state-preserving-upgrade.mjs", import.meta.url), "utf8");
  const mark = "const LEDGER_PROOF=String.raw" + String.fromCharCode(96);
  const python = source.slice(source.indexOf(mark) + mark.length, source.indexOf("\ntry:main()", source.indexOf(mark)));
  const harness = "\npayload=json.loads(sys.stdin.read())\noutputs=[]\nfor c in payload:\n try:\n  if c['kind']=='rows':value=settled_state_gate(c['table'],c['column'],set(c['allowed']),c['rows'],c.get('exception'))\n  elif c['kind']=='shutdown':value=shutdown_work_gate(c['receipt'],c.get('exception'))\n  elif c['kind']=='preservation':same_work(c['before'],c['after']);value=True\n  elif c['kind']=='messaging':value=paused_messaging_row(c['row'],c['expected'])\n  else:raise RuntimeError('TEST_CASE_INVALID')\n  outputs.append({'ok':True,'value':value})\n except Exception as e:outputs.append({'ok':False,'code':str(e)})\nprint(json.dumps(outputs))\n";
  return JSON.parse(execFileSync("python3", ["-c", python + harness], {
    input: JSON.stringify(cases), encoding: "utf8", timeout: 10000, stdio: ["pipe", "pipe", "pipe"] }));
}
function rowCase(f, table, rows, exception = f.upgrade.stoppedSavedPrecisionException) {
  return { kind: "rows", table, column: table === "support_timer_saves" ? "state" : "status",
    allowed: table === "support_timer_saves" ? ["VERIFIED", "ZERO_DURATION"] : ["completed", "discarded"], rows, exception };
}

test("actual ledger gate preserves default rejection and permits only the exact two reviewed stopped rows", () => {
  const f = stoppedFixture(), s = f.evidence.sessionRow, v = f.evidence.saveRow;
  const [normal, blockedSession, blockedSave, approvedSession, approvedSave] = pythonLedgerGates([
    rowCase(f, "sessions", [{ id: "old", status: "completed", active_since_ms: null }], null),
    rowCase(f, "sessions", [s], null), rowCase(f, "support_timer_saves", [v], null),
    rowCase(f, "sessions", [s]), rowCase(f, "support_timer_saves", [v]),
  ]);
  assert.equal(normal.ok, true); assert.equal(blockedSession.code, "UNSETTLED_OR_UNKNOWN_SESSIONS");
  assert.equal(blockedSave.code, "UNSETTLED_OR_UNKNOWN_SUPPORT_TIMER_SAVES");
  assert.deepEqual(approvedSession.value, { needs_review: 1 }); assert.deepEqual(approvedSave.value, { UNCERTAIN: 1 });
});

test("actual ledger gate rejects every extra pending row active clock and changed reviewed row", () => {
  const f = stoppedFixture(), s = f.evidence.sessionRow, v = f.evidence.saveRow;
  const cases = [
    rowCase(f, "sessions", [s, { ...s, id: "other" }]), rowCase(f, "support_timer_saves", [v, { ...v, session_id: "other" }]),
    rowCase(f, "sessions", []), rowCase(f, "support_timer_saves", []),
    rowCase(f, "sessions", [{ ...s, active_since_ms: NOW }]),
    rowCase(f, "sessions", [s, { id: "complete-but-active", status: "completed", active_since_ms: NOW }]),
    rowCase(f, "shared_sessions", [{ status: "running", active_since_ms: NOW }]),
    rowCase(f, "sessions", [{ ...s, updated_ms: s.updated_ms + 1 }]),
    rowCase(f, "support_timer_saves", [{ ...v, updated_ms: v.updated_ms + 1 }]),
    rowCase(f, "shared_sessions", [{ status: "needs_review", active_since_ms: null }]),
    { kind: "rows", table: "support_manual_intakes", column: "state", allowed: ["RECORDED"], rows: [{ state: "PENDING" }], exception: f.upgrade.stoppedSavedPrecisionException },
    rowCase(f, "sessions", [{ ...s, status: null }]),
  ];
  const expected = ["STOPPED_SAVE_EXACT_PENDING_ROW_REQUIRED", "STOPPED_SAVE_EXACT_PENDING_ROW_REQUIRED",
    "STOPPED_SAVE_EXACT_PENDING_ROW_REQUIRED", "STOPPED_SAVE_EXACT_PENDING_ROW_REQUIRED",
    "ACTIVE_CLOCK_PRESENT", "ACTIVE_CLOCK_PRESENT", "ACTIVE_CLOCK_PRESENT",
    "STOPPED_SAVE_SESSION_CHANGED", "STOPPED_SAVE_INTENT_CHANGED", "UNSETTLED_OR_UNKNOWN_SHARED_SESSIONS",
    "UNSETTLED_OR_UNKNOWN_SUPPORT_MANUAL_INTAKES", "STOPPED_SAVE_SESSION_NOT_STOPPED"];
  assert.deepEqual(pythonLedgerGates(cases).map(row => row.code), expected);
});

test("actual shutdown gate permits only one unchanged reviewed ID and never pauses any clock", () => {
  const f = stoppedFixture(), e = f.upgrade.stoppedSavedPrecisionException;
  const normal = { pausedSingleIds: [], pausedSharedIds: [], unchangedUnsettledIds: [] };
  const approved = { ...normal, unchangedUnsettledIds: [STOPPED_ID] };
  const cases = [
    { kind: "shutdown", receipt: normal }, { kind: "shutdown", receipt: approved, exception: e },
    { kind: "shutdown", receipt: approved }, { kind: "shutdown", receipt: normal, exception: e },
    { kind: "shutdown", receipt: { ...approved, unchangedUnsettledIds: [STOPPED_ID, "other"] }, exception: e },
    { kind: "shutdown", receipt: { ...approved, pausedSingleIds: [STOPPED_ID] }, exception: e },
    { kind: "shutdown", receipt: { ...approved, pausedSharedIds: ["other"] }, exception: e },
  ];
  const result = pythonLedgerGates(cases);
  assert.deepEqual(result[0], { ok: true, value: [] }); assert.deepEqual(result[1], { ok: true, value: [STOPPED_ID] });
  assert.deepEqual(result.slice(2).map(x => x.code), ["SHUTDOWN_UNREVIEWED_UNSETTLED_WORK",
    "SHUTDOWN_UNREVIEWED_UNSETTLED_WORK", "SHUTDOWN_UNREVIEWED_UNSETTLED_WORK",
    "SHUTDOWN_PAUSED_OR_UNSETTLED_WORK", "SHUTDOWN_PAUSED_OR_UNSETTLED_WORK"]);
});

test("actual preservation gate still requires every table hash and exact deferred receipt across shutdown", () => {
  const f = stoppedFixture(), proof = validateSupportStoppedSavedPrecisionException(f, NOW);
  const before = { preservationSha256: HASH, tables: { sessions: { rows: 1, rowsSha256: HASH } },
    zeroActiveWork: true, zeroWork: false, deferredReconciliation: proof };
  const changedRows = structuredClone(before); changedRows.tables.sessions.rowsSha256 = "e".repeat(64);
  const changedProof = structuredClone(before); changedProof.deferredReconciliation.sessionId = "other";
  const falseZero = structuredClone(before); falseZero.zeroWork = true;
  const result = pythonLedgerGates([before, changedRows, changedProof, falseZero].map(after => ({ kind: "preservation", before, after })));
  assert.equal(result[0].ok, true);
  assert.deepEqual(result.slice(1).map(x => x.code), ["SETTLED_LEDGER_CHANGED_DURING_UPGRADE", "DEFERRED_RECONCILIATION_CHANGED", "DEFERRED_RECONCILIATION_CHANGED"]);
});

function receiptWorkGate(receipt, upgrade, statePreserving = true, menuDownloads = false) {
  const text = readFileSync(new URL("../azure-pipelines-support-linux-deploy.yml", import.meta.url), "utf8");
  const start = text.indexOf("// BEGIN SAME_LEDGER_WORK_RECEIPT_GATE"), end = text.indexOf("// END SAME_LEDGER_WORK_RECEIPT_GATE");
  assert.ok(start >= 0 && end > start);
  const code = text.slice(start, end);
  return new Function("assert", "receipt", "plan", "statePreserving", "menuDownloads", code)(
    assert, receipt, upgrade, statePreserving, menuDownloads);
}
const ordinaryWorkReceipt = () => ({ timerMode: "PRODUCTION_HANDOFF", sameLedgerVerified: true,
  ownerIdentityPreserved: true, zeroWorkGatePassed: true, noUserTimerPaused: true, retirementVerified: true, packageAssetsVerified: true });

test("Azure196 actual receipt gate keeps ordinary and historical menu zero-work acceptance unchanged", () => {
  receiptWorkGate(ordinaryWorkReceipt(), plan());
  receiptWorkGate(ordinaryWorkReceipt(), plan(), false, true);
  for (const change of [r => { r.zeroWorkGatePassed = false; }, r => { r.noUserTimerPaused = false; },
    r => { r.deferredReconciliation = { sessionId: STOPPED_ID }; }]) {
    const receipt = ordinaryWorkReceipt(); change(receipt);
    assert.throws(() => receiptWorkGate(receipt, plan()));
    assert.throws(() => receiptWorkGate(receipt, plan(), false, true));
  }
});

test("Azure196 actual exception receipt requires zero active work and exact bound unreplayed deferred proof", () => {
  const f = stoppedFixture();
  const receipt = { ...ordinaryWorkReceipt(), zeroWorkGatePassed: false, zeroActiveWorkGatePassed: true,
    deferredReconciliation: validateSupportStoppedSavedPrecisionException(f, NOW) };
  receiptWorkGate(receipt, f.upgrade);
  for (const change of [
    r => { r.zeroWorkGatePassed = true; }, r => { r.zeroActiveWorkGatePassed = false; },
    r => { delete r.deferredReconciliation; }, r => { r.deferredReconciliation.evidenceSha256 = "e".repeat(64); },
    r => { r.deferredReconciliation.sessionId = "other"; }, r => { r.deferredReconciliation.nativeWrites = 1; },
    r => { r.deferredReconciliation.replayed = true; }, r => { r.deferredReconciliation.businessCompletionVerified = true; },
    r => { r.deferredReconciliation.preserved = false; }, r => { r.deferredReconciliation.extraAllowance = true; },
    r => { r.noUserTimerPaused = false; }, r => { r.sameLedgerVerified = false; },
  ]) {
    const modified = structuredClone(receipt); change(modified);
    assert.throws(() => receiptWorkGate(modified, f.upgrade));
  }
  assert.throws(() => receiptWorkGate(receipt, f.upgrade, false, true));
});


const WA_KEY = "12002-aaaaaaaa";
const WA_PATH = "/opt/abit-support/configuration/support-whatsapp-" + WA_KEY + ".json";
const WA_TEMPLATES = "/opt/abit-support/configuration/support-whatsapp-templates-" + WA_KEY + ".json";
const WA_PREFLIGHT = "/opt/abit-support/evidence/support-whatsapp-preflight-" + WA_KEY + ".json";
const WA_SECRET_REF = "/opt/abit-support/configuration/support-openclaw-gateway.token";
const WA_ENDPOINT = "http://127.0.0.1:18789/tools/invoke";
function whatsappFixture() {
  // Synthetic review documents only; never written to production/reference paths.
  const base = assistantFixture(), { upgrade, old, newer } = base;
  delete upgrade.assistantReferenceAmendment;
  delete newer.configurationReferences.relayConfigurationFile;
  newer.configurationReferences.messagingConfigurationFile = WA_PATH;
  upgrade.referenceHashes = {}; upgrade.prior.referenceHashes = {};
  const envelope = { version: 1, application: "support", environment: "PRODUCTION", erpSite: RELAY_SCOPE.erpSite,
    reviewed: true, reviewId: "synthetic-whatsapp-review", reviewedBy: "synthetic-reviewer", expiresAt: newer.expiresAt };
  const configuration = { ...envelope, templatesRef: WA_TEMPLATES,
    recipientSource: { provider: "ERP_USER_DIRECTORY", reviewed: true, erpSite: RELAY_SCOPE.erpSite },
    secretRefs: { "support-openclaw-gateway": { path: WA_SECRET_REF } },
    whatsapp: { provider: "OPENCLAW_GATEWAY_HTTP", reviewed: true, accountVerified: true,
      accountId: "synthetic-account", supportRoutingReviewed: true, agentId: "synthetic-support",
      sessionKey: "agent:synthetic-support:ticket-notifications", endpoint: WA_ENDPOINT,
      gatewayTokenRef: "support-openclaw-gateway", timeoutMs: 10000 },
    dispatchEnabled: true, dispatchApproval: { reviewed: true, reviewId: envelope.reviewId,
      expiresAt: envelope.expiresAt, allAuthorizedRecipients: true },
    worker: { enabled: true, reviewed: true, ownershipReviewed: true, workerId: "synthetic-support-worker",
      expiresAt: envelope.expiresAt, intervalMs: 5000, leaseMs: 120000, batchSize: 20,
      dispatchPolicy: { version: 1, application: "support", environment: "PRODUCTION", erpSite: RELAY_SCOPE.erpSite,
        reviewed: true, reviewId: envelope.reviewId, notBeforeMs: NOW - 60000,
        allowedKinds: ["TICKET_CREATED"], channels: ["whatsapp"] } } };
  const templates = { ...envelope, templates: { TICKET_CREATED: { whatsapp: {
    version: "support-admin-ticket-created-v1",
    textBody: ["ABiT Support — New client ticket", "Ticket: {{payload.taskId}}", "Client: {{payload.customer}}",
      "Project: {{payload.projectId}}", "Subject: {{payload.subject}}", "Priority: {{payload.priority}}",
      "Review: https://support.abit.ai/#support-portal/ADMIN"].join("\n"),
  } } } };
  const settingsRow = { erp_site: RELAY_SCOPE.erpSite, revision: 1, whatsapp_enabled: 0, email_enabled: 0,
    worker_enabled: 0, updated_ms: NOW - 3600000, updated_by: "SYSTEM_DEFAULTS" };
  const settings = { erpSite: RELAY_SCOPE.erpSite, revision: 1, whatsappEnabled: false, emailEnabled: false,
    workerEnabled: false, rowSha256: supportStoppedSaveRowSha256(settingsRow) };
  const preflight = { version: 1, purpose: "SUPPORT_WHATSAPP_EXISTING_GATEWAY_PREFLIGHT",
    application: "support", environment: "PRODUCTION", erpSite: RELAY_SCOPE.erpSite,
    sourceRevision: SOURCE, buildId: upgrade.buildId, artifactId: upgrade.artifactId, priorSourceRevision: PRIOR,
    capturedAt: new Date(NOW - 120000).toISOString(), configurationSha256: HASH, templatesSha256: HASH,
    runtimeUser: "mcpdev", runtimeUid: 999, readOnly: true, credentialsCopied: false, credentialContentsOutput: false,
    servicesChanged: false, messagesSent: 0, nativeWrites: 0, endpoint: WA_ENDPOINT, accountId: "synthetic-account",
    account: { enabled: true, configured: true, linked: true, running: true, connected: true, lastError: null },
    routing: { reviewed: true, agentId: "synthetic-support", sessionKey: configuration.whatsapp.sessionKey,
      application: "support", supportOnly: true },
    credentialReference: { path: WA_SECRET_REF, uid: 999, mode: 0o600,
      privateRegularFile: true, runtimeReadable: true, approvedForSupport: true },
    workerOwnership: { reviewed: true, workerId: configuration.worker.workerId, priorWorkerId: null, activeConsumers: 0 },
    settings };
  upgrade.messagingReferenceAmendment = { version: 1, purpose: "SUPPORT_WHATSAPP_REFERENCE_ADDITION",
    referenceKey: "messagingConfigurationFile", previousReference: null, nextReference: WA_PATH,
    configurationSha256: HASH, templatesPath: WA_TEMPLATES, templatesSha256: HASH,
    preflightPath: WA_PREFLIGHT, preflightSha256: HASH };
  const review = { approved: true, sourceRevision: SOURCE, buildId: upgrade.buildId, artifactId: upgrade.artifactId };
  const f = { upgrade, old, newer, review, configuration, templates, preflight, settingsRow,
    configurationUid: 999, configurationMode: 0o600, templatesUid: 999, templatesMode: 0o400,
    preflightUid: 0, preflightMode: 0o600 };
  f.seal = () => {
    f.configurationBytes = Buffer.from(JSON.stringify(configuration) + "\n");
    f.templatesBytes = Buffer.from(JSON.stringify(templates) + "\n");
    const a = upgrade.messagingReferenceAmendment;
    a.configurationSha256 = digestBytes(f.configurationBytes); a.templatesSha256 = digestBytes(f.templatesBytes);
    preflight.configurationSha256 = a.configurationSha256; preflight.templatesSha256 = a.templatesSha256;
    f.preflightBytes = Buffer.from(JSON.stringify(preflight) + "\n"); a.preflightSha256 = digestBytes(f.preflightBytes);
    upgrade.referenceHashes[WA_PATH] = a.configurationSha256;
    review.messagingReferenceAmendment = structuredClone(a);
  };
  f.seal(); return f;
}
const whatsappDenied = (change, code, reseal = false) => {
  const f = whatsappFixture(); change(f); if (reseal) f.seal();
  assert.throws(() => validateSupportWhatsAppReferenceAmendment(f, NOW), error => error.code === code);
};

test("WhatsApp reference stages only the exact outbound configuration with all mutable switches off", () => {
  for (const absent of [undefined, null]) {
    const f = whatsappFixture();
    if (absent === null) f.old.configurationReferences.messagingConfigurationFile = null;
    const original = JSON.stringify({ upgrade: f.upgrade, review: f.review, old: f.old, newer: f.newer });
    const result = validateSupportWhatsAppReferenceAmendment(f, NOW);
    assert.equal(result.configurationStaged, true); assert.equal(result.dispatchEnabled, false);
    assert.equal(result.nativeAcceptanceVerified, false); assert.equal(result.settings.workerEnabled, false);
    assert.equal(result.nextReference, WA_PATH); assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.settings), true);
    assert.equal(JSON.stringify({ upgrade: f.upgrade, review: f.review, old: f.old, newer: f.newer }), original);
    assert.equal(validateStatePreservingUpgradePlan(f.upgrade, NOW).buildId, 12002);
  }
});

test("WhatsApp addition cannot replace a reference, change paths or accept extra amendment keys", () => {
  whatsappDenied(f => { f.old.configurationReferences.messagingConfigurationFile = WA_PATH; }, "WHATSAPP_ADDITION_ONLY");
  whatsappDenied(f => { f.newer.configurationReferences.messagingConfigurationFile = "/tmp/new.json"; }, "WHATSAPP_ADDITION_ONLY");
  for (const [field, value] of [["previousReference", "/old.json"], ["referenceKey", "relayConfigurationFile"],
    ["nextReference", "/opt/abit-support/configuration/../other.json"]])
    whatsappDenied(f => { f.upgrade.messagingReferenceAmendment[field] = value; }, "WHATSAPP_REFERENCE_SCOPE_INVALID");
  for (const field of ["templatesPath", "preflightPath"])
    whatsappDenied(f => { f.upgrade.messagingReferenceAmendment[field] = "/tmp/unsealed.json"; }, "WHATSAPP_EVIDENCE_PATH_INVALID");
  whatsappDenied(f => { f.upgrade.messagingReferenceAmendment.enable = true; }, "WHATSAPP_AMENDMENT_INVALID");
  whatsappDenied(f => { delete f.upgrade.messagingReferenceAmendment; }, "WHATSAPP_AMENDMENT_INVALID");
});

test("WhatsApp review binds exact approval, source, build, artifact and amendment", () => {
  for (const edit of [f => { delete f.review.messagingReferenceAmendment; },
    f => { f.review.approved = false; }, f => { f.review.sourceRevision = PRIOR; },
    f => { f.review.buildId--; }, f => { f.review.artifactId++; },
    f => { f.review.messagingReferenceAmendment.configurationSha256 = HASH; }])
    whatsappDenied(edit, "WHATSAPP_REVIEW_NOT_BOUND");
  whatsappDenied(f => { f.upgrade.referenceHashes[WA_PATH] = HASH; }, "WHATSAPP_REFERENCE_HASH_NOT_BOUND");
  whatsappDenied(f => { f.upgrade.prior.referenceHashes[WA_PATH] = f.upgrade.messagingReferenceAmendment.configurationSha256; },
    "WHATSAPP_REFERENCE_HASH_NOT_BOUND");
});

test("WhatsApp sealed input bytes and all three evidence custodians must match", () => {
  for (const [field, code] of [["configurationBytes", "WHATSAPP_CONFIGURATION_HASH_MISMATCH"],
    ["templatesBytes", "WHATSAPP_TEMPLATES_HASH_MISMATCH"], ["preflightBytes", "WHATSAPP_PREFLIGHT_HASH_MISMATCH"]])
    whatsappDenied(f => { f[field] = Buffer.concat([f[field], Buffer.from(" ")]); }, code);
  for (const field of ["configurationUid", "templatesUid", "preflightUid"])
    whatsappDenied(f => { f[field] = 1234; }, "WHATSAPP_EVIDENCE_OWNER_INVALID");
  for (const field of ["configurationMode", "templatesMode", "preflightMode"])
    for (const mode of [0o644, 0o660, 0o700, 0o000])
      whatsappDenied(f => { f[field] = mode; }, "WHATSAPP_EVIDENCE_OWNER_INVALID");
  const f = whatsappFixture();
  f.preflightBytes = Buffer.from("{bad-json"); f.upgrade.messagingReferenceAmendment.preflightSha256 = digestBytes(f.preflightBytes);
  f.review.messagingReferenceAmendment = structuredClone(f.upgrade.messagingReferenceAmendment);
  assert.throws(() => validateSupportWhatsAppReferenceAmendment(f, NOW), error => error.code === "WHATSAPP_EVIDENCE_JSON_INVALID");
});

test("WhatsApp configuration rejects other sites, static recipients, extra credentials and other message lanes", () => {
  for (const edit of [
    f => { f.configuration.erpSite = "https://other.example"; },
    f => { f.configuration.environment = "DEV"; }, f => { f.configuration.application = "other"; },
    f => { f.configuration.recipientMappingsRef = "/tmp/contacts.json"; },
    f => { f.configuration.recipientSource.provider = "STATIC"; },
    f => { f.configuration.secretRefs.extra = { path: "/tmp/other-secret" }; },
    f => { f.configuration.secretRefs["support-openclaw-gateway"].path = "/home/other/.openclaw/token"; },
    f => { f.configuration.secretRefs["support-openclaw-gateway"].key = "token"; },
    f => { f.configuration.whatsapp.token = "must-never-be-an-inline-secret"; },
    f => { f.configuration.email = {}; }, f => { f.configuration.whatsapp.webhook = {}; },
    f => { f.configuration.whatsapp.relayInbox = {}; },
    f => { f.configuration.worker.dispatchPolicy.allowedKinds.push("ACK"); },
    f => { f.configuration.worker.dispatchPolicy.channels.push("email"); },
    f => { f.configuration.dispatchApproval.approvedRecipientUserIds = ["synthetic@example.test"]; },
    f => { f.configuration.whatsapp.endpoint = "https://other.example/tools/invoke"; },
    f => { f.configuration.worker.batchSize = 1000; },
    f => { f.configuration.whatsapp.timeoutMs = 60000; },
  ]) whatsappDenied(edit, "WHATSAPP_CONFIGURATION_SCOPE_INVALID", true);
  whatsappDenied(f => { f.old.nativeScope.erpSite = "https://other.example"; }, "WHATSAPP_ERP_SCOPE_INVALID");
});

test("WhatsApp requires exact dedicated account and agent-bound non-default session syntax", () => {
  for (const edit of [f => { f.configuration.whatsapp.accountId = ""; },
    f => { f.configuration.whatsapp.accountId = ["first", "second"]; },
    f => { f.configuration.whatsapp.agentId = "support/other"; },
    f => { f.configuration.whatsapp.sessionKey = "agent:other:notifications"; },
    f => { f.configuration.whatsapp.sessionKey = "agent:synthetic-support:main"; },
    f => { f.configuration.whatsapp.sessionKey = "agent:synthetic-support:global:notifications"; }])
    whatsappDenied(edit, "WHATSAPP_ROUTING_INVALID", true);
});

test("WhatsApp template allows only the bounded reviewed new-ticket Admin alert", () => {
  for (const edit of [f => { f.templates.templates.ACK = {}; },
    f => { f.templates.templates.TICKET_CREATED.email = {}; },
    f => { f.templates.templates.TICKET_CREATED.whatsapp.version = "different"; },
    f => { f.templates.templates.TICKET_CREATED.whatsapp.textBody += "\n{{payload.description}}"; },
    f => { f.templates.erpSite = "https://other.example"; }, f => { f.templates.reviewed = false; }])
    whatsappDenied(edit, "WHATSAPP_TEMPLATE_SCOPE_INVALID", true);
});

test("WhatsApp freshness and fixed activation cutoff reject history replay, moving/future values and expiry", () => {
  for (const capturedAt of [new Date(NOW + 1).toISOString(), new Date(NOW - 900001).toISOString(), "invalid"])
    whatsappDenied(f => { f.preflight.capturedAt = capturedAt; }, "WHATSAPP_PREFLIGHT_STALE", true);
  for (const cutoff of [0, 1.1, String(NOW), NOW + 1, NOW - 120001, Number.MAX_SAFE_INTEGER])
    whatsappDenied(f => { f.configuration.worker.dispatchPolicy.notBeforeMs = cutoff; }, "WHATSAPP_ACTIVATION_CUTOFF_INVALID", true);
  whatsappDenied(f => { f.configuration.expiresAt = new Date(NOW).toISOString(); }, "WHATSAPP_CONFIGURATION_EXPIRED", true);
  whatsappDenied(f => { f.configuration.expiresAt = "2099-01-01T00:00:00Z"; }, "WHATSAPP_CONFIGURATION_EXPIRED", true);
});

test("WhatsApp preflight needs actual account connectivity, scoped routing and private runtime reference proof", () => {
  for (const edit of [f => { f.preflight.account.connected = false; }, f => { f.preflight.account.linked = false; },
    f => { f.preflight.account.running = false; }, f => { f.preflight.account.lastError = "DISCONNECTED"; },
    f => { f.preflight.accountId = "different"; }, f => { f.preflight.routing.supportOnly = false; },
    f => { f.preflight.routing.agentId = "other"; }, f => { f.preflight.runtimeUid = 1000; },
    f => { f.preflight.messagesSent = 1; }, f => { f.preflight.credentialsCopied = true; },
    f => { f.preflight.credentialContentsOutput = true; }, f => { f.preflight.credentialReference.runtimeReadable = false; },
    f => { f.preflight.credentialReference.path = "/tmp/unreviewed"; },
    f => { f.preflight.configurationSha256 = HASH; }, f => { f.preflight.templatesSha256 = HASH; }]) {
    const f = whatsappFixture(); edit(f);
    f.preflightBytes = Buffer.from(JSON.stringify(f.preflight) + "\n");
    f.upgrade.messagingReferenceAmendment.preflightSha256 = digestBytes(f.preflightBytes);
    f.review.messagingReferenceAmendment = structuredClone(f.upgrade.messagingReferenceAmendment);
    assert.throws(() => validateSupportWhatsAppReferenceAmendment(f, NOW), error => error.code === "WHATSAPP_PREFLIGHT_SCOPE_INVALID");
  }
  whatsappDenied(f => { f.preflight.credentialReference.mode = 0o644; }, "WHATSAPP_CREDENTIAL_CUSTODY_INVALID", true);
});

test("WhatsApp proof cannot activate Admin switches or substitute worker ownership", () => {
  for (const field of ["whatsappEnabled", "emailEnabled", "workerEnabled"])
    whatsappDenied(f => { f.preflight.settings[field] = true; }, "WHATSAPP_SETTINGS_NOT_PAUSED", true);
  for (const edit of [f => { f.preflight.settings.revision = 0; }, f => { f.preflight.settings.rowSha256 = ""; },
    f => { f.preflight.settings.extra = true; }]) whatsappDenied(edit, "WHATSAPP_SETTINGS_NOT_PAUSED", true);
  whatsappDenied(f => { f.preflight.workerOwnership.priorWorkerId = "other"; }, "WHATSAPP_WORKER_OWNER_CHANGED", true);
  whatsappDenied(f => { f.preflight.workerOwnership.activeConsumers = 1; }, "WHATSAPP_PREFLIGHT_SCOPE_INVALID", true);
  const f = whatsappFixture(); f.preflight.workerOwnership.priorWorkerId = f.configuration.worker.workerId; f.seal();
  assert.equal(validateSupportWhatsAppReferenceAmendment(f, NOW).configurationStaged, true);
});

test("WhatsApp preserves an installed Assistant reference and refuses combined activation amendments", () => {
  const f = whatsappFixture();
  f.old.configurationReferences.relayConfigurationFile = RELAY_PATH;
  f.newer.configurationReferences.relayConfigurationFile = RELAY_PATH;
  assert.equal(validateSupportWhatsAppReferenceAmendment(f, NOW).configurationStaged, true);
  f.newer.configurationReferences.relayConfigurationFile = "/tmp/other-relay.json";
  assert.throws(() => validateSupportWhatsAppReferenceAmendment(f, NOW), error => error.code === "UNREVIEWED_CONFIGURATION_CHANGE");
  const combined = whatsappFixture(); combined.upgrade.assistantReferenceAmendment = assistantFixture().upgrade.assistantReferenceAmendment;
  assert.throws(() => validateSupportWhatsAppReferenceAmendment(combined, NOW), error => error.code === "WHATSAPP_AMENDMENT_COMPOSITION_UNREVIEWED");
  assert.throws(() => validateStatePreservingUpgradePlan(combined.upgrade, NOW), error => error.code === "WHATSAPP_AMENDMENT_COMPOSITION_UNREVIEWED");
});

test("WhatsApp addition preserves native authority, state, services, timer owner and stopped-only rollback", () => {
  for (const edit of [f => { f.newer.nativeScope.allowedOperations.push("CLIENT_TASK_CREATE"); },
    f => { f.newer.nativeScope.approvedProjects.push({ projectId: "OTHER", company: "OTHER" }); },
    f => { f.newer.runtimeId = "other"; }, f => { f.newer.stateRoot = "/tmp/state"; },
    f => { f.newer.host.user = "root"; }, f => { f.newer.host.serviceName = "other.service"; },
    f => { f.newer.deployment.allowNewService = true; },
    f => { f.newer.deployment.rollback.action = "RESTORE_AND_START"; },
    f => { f.newer.deployment.rollback.automaticDatabaseRestore = true; },
    f => { f.newer.timerIntegration = { ownsTimerWriter: false }; },
    f => { f.newer.configurationReferences.speechConfigurationFile = "/tmp/speech.json"; }])
    whatsappDenied(edit, "UNREVIEWED_CONFIGURATION_CHANGE");
  const f = whatsappFixture(); f.upgrade.sourceRevision = PRIOR;
  assert.throws(() => validateStatePreservingUpgradePlan(f.upgrade, NOW), error => error.code === "UPGRADE_IDENTITIES_INVALID");
  const unchangedBuild = whatsappFixture(); unchangedBuild.upgrade.buildId = unchangedBuild.upgrade.prior.buildId;
  assert.throws(() => validateStatePreservingUpgradePlan(unchangedBuild.upgrade, NOW), error => error.code === "UPGRADE_IDENTITIES_INVALID");
});

test("actual read-only settings gate denies switch/revision/metadata races without changing its input", () => {
  const f = whatsappFixture(), row = f.settingsRow, expected = f.preflight.settings;
  const original = JSON.stringify({ row, expected });
  const cases = [{ kind: "messaging", row, expected }];
  for (const edit of [v => { v.whatsapp_enabled = 1; }, v => { v.email_enabled = 1; },
    v => { v.worker_enabled = 1; }, v => { v.revision++; }, v => { v.updated_ms++; },
    v => { v.updated_by = "different"; }, v => { v.erp_site = "https://other.example"; },
    v => { v.worker_enabled = false; }, v => { v.extra = "unreviewed"; }]) {
    const changed = structuredClone(row); edit(changed); cases.push({ kind: "messaging", row: changed, expected });
  }
  const results = pythonLedgerGates(cases);
  assert.equal(results[0].ok, true); assert.deepEqual(results[0].value, expected);
  assert.deepEqual(results.slice(1).map(value => value.code), [
    "WHATSAPP_SETTINGS_NOT_PAUSED", "WHATSAPP_SETTINGS_NOT_PAUSED", "WHATSAPP_SETTINGS_NOT_PAUSED",
    "WHATSAPP_SETTINGS_CHANGED", "WHATSAPP_SETTINGS_CHANGED", "WHATSAPP_SETTINGS_CHANGED",
    "WHATSAPP_SETTINGS_NOT_PAUSED", "WHATSAPP_SETTINGS_NOT_PAUSED", "WHATSAPP_SETTINGS_SCHEMA_INVALID",
  ]);
  assert.equal(JSON.stringify({ row, expected }), original);
  assert.equal(validateSupportWhatsAppPausedSettings(expected).workerEnabled, false);
});

const syntheticUpgradeRecoveryReceipt = () => ({
  version: 1, purpose: "SUPPORT_CLIENT_INTAKE_SCHEMA_RECOVERY", schema: "support_client_intake",
  store: "SUPPORT_SESSION_DB", reviewed: true,
  candidate: { sourceRevision: SOURCE, buildId: 12002, artifactDigest: HASH },
  prior: { sourceRevision: PRIOR, buildId: 12001 }, beforeVersion: 1, afterVersion: 2,
  candidateReopenVerified: true, priorSourceReopenCompatible: false, priorRefusalPreservesState: true,
  automaticDatabaseRestore: false, automaticPriorRestart: false, reviewedBy: "synthetic-upgrade-test",
  reviewedAt: new Date(NOW - 1000).toISOString(), expiresAt: new Date(NOW + 3600000).toISOString(),
  rehearsalEvidenceSha256: "e".repeat(64),
  recoveryArtifact: { sourceRevision: SOURCE, buildId: 12002, artifactDigest: HASH,
    supportedSchemaVersions: [2], reopenVerified: true, testEvidenceSha256: "f".repeat(64) },
});

test("upgrade schema recovery binds the same sealed config and rollback receipt to exact candidate and prior builds", () => {
  const receipt = syntheticUpgradeRecoveryReceipt();
  const input = { upgrade: plan(), configuration: { deployment: { rollback: { clientIntakeSchemaCompatibility: receipt } } },
    rollbackReview: { clientIntakeSchemaCompatibility: structuredClone(receipt) } };
  const original = structuredClone(input);
  const prepared = supportUpgradeClientIntakeRecoveryInput(input);
  assert.deepEqual(prepared.candidate, receipt.candidate);
  assert.deepEqual(prepared.prior, receipt.prior);
  const result = validateClientIntakeRecoveryReceipt({ ...prepared, now: NOW });
  assert.equal(result.requiredSchemaVersion, 2);
  assert.equal(result.priorSourceReopenCompatible, false);
  assert.equal(result.priorRestartAllowed, false);
  assert.equal(result.automaticDatabaseRestore, false);
  assert.deepEqual(input, original);
  for (const edit of [
    value => { delete value.configuration.deployment.rollback.clientIntakeSchemaCompatibility; },
    value => { delete value.rollbackReview.clientIntakeSchemaCompatibility; },
    value => { value.rollbackReview.clientIntakeSchemaCompatibility.rehearsalEvidenceSha256 = "a".repeat(64); },
    value => { value.upgrade.prior.sourceRevision = "c".repeat(40); },
    value => { value.upgrade.prior.buildId++; },
    value => { value.upgrade.artifactDigest = "c".repeat(64); },
    value => { value.upgrade.buildId++; },
  ]) {
    const changed = structuredClone(input); edit(changed);
    assert.throws(() => validateClientIntakeRecoveryReceipt({
      ...supportUpgradeClientIntakeRecoveryInput(changed), now: NOW,
    }), { code: "CLIENT_INTAKE_SCHEMA_RECOVERY_REVIEW_REQUIRED" });
  }
});

// The actual embedded gate is executed only by Azure against isolated SQLite fixtures.
// Production owner IDs remain asserted at the call boundary; only the fixture file owner is substituted.
function pythonMessagingStoreProof(cases) {
  const source = readFileSync(new URL("../scripts/support-state-preserving-upgrade.mjs", import.meta.url), "utf8");
  const mark = "const LEDGER_PROOF=String.raw" + String.fromCharCode(96);
  const begin = source.indexOf(mark), end = source.indexOf("\ntry:main()", begin);
  assert.ok(begin >= 0 && end > begin);
  const python = source.slice(begin + mark.length, end);
  const harness = String.raw`
import tempfile
cases=json.loads(sys.stdin.read())
outputs=[]
fixture_now=${NOW}
now=lambda:fixture_now
production_regular=regular
def fixture_regular(path,uid,private=True,max_bytes=1073741824):
 require(uid in[0,999],'TEST_UNEXPECTED_OWNER')
 return production_regular(path,os.getuid(),private,max_bytes)
regular=fixture_regular
original_connect=sqlite3.connect
for case in cases:
 with tempfile.TemporaryDirectory(prefix='support-settings-proof-')as temporary:
  ROOT=pathlib.Path(temporary);STATE=ROOT/'state';STATE.mkdir(mode=0o700)
  evidence=ROOT/'evidence';evidence.mkdir(mode=0o700)
  row=dict(case['row'])
  paths={name:STATE/name for name in['portal.sqlite','sessions.sqlite']}
  def initialize(path,settings):
   db=original_connect(path)
   try:
    if settings is not None:
     db.execute('CREATE TABLE support_messaging_settings(erp_site TEXT PRIMARY KEY,revision INTEGER NOT NULL,whatsapp_enabled INTEGER NOT NULL,email_enabled INTEGER NOT NULL,worker_enabled INTEGER NOT NULL,updated_ms INTEGER NOT NULL,updated_by TEXT NOT NULL)')
     db.execute('INSERT INTO support_messaging_settings VALUES(?,?,?,?,?,?,?)',tuple(settings[k]for k in['erp_site','revision','whatsapp_enabled','email_enabled','worker_enabled','updated_ms','updated_by']))
    if path.name=='sessions.sqlite'and case.get('worker'):
     db.execute('CREATE TABLE support_messaging_worker_ownership(erp_site TEXT PRIMARY KEY,worker_id TEXT,lease_until INTEGER)')
     worker=case['worker'];db.execute('INSERT INTO support_messaging_worker_ownership VALUES(?,?,?)',(SITE,worker['workerId'],worker['leaseUntil']))
    db.commit()
   finally:db.close()
   path.chmod(0o600)
  initialize(paths['portal.sqlite'],case.get('portalRow'))
  initialize(paths['sessions.sqlite'],None if case.get('missingSessionSettings')else{**row,**case.get('sessionPatch',{})})
  prepared={'erpSite':SITE,'revision':row['revision'],'whatsappEnabled':False,'emailEnabled':False,'workerEnabled':False,'rowSha256':sha(canonical(row))}
  preflight={'capturedAt':datetime.datetime.fromtimestamp((fixture_now-case.get('ageMs',0))/1000,datetime.timezone.utc).isoformat(),
   'settings':prepared,'workerOwnership':{'priorWorkerId':case.get('expectedWorkerId')}}
  proof_path=evidence/('support-whatsapp-preflight-12002-'+('a'*8)+'.json')
  proof_path.write_bytes(canonical(preflight));proof_path.chmod(0o600)
  planned={'buildId':12002,'sourceRevision':'a'*40,'messagingReferenceAmendment':{'preflightPath':str(proof_path),'preflightSha256':sha(proof_path.read_bytes())},
   'expectedState':{'files':{'sessions.sqlite':identity(paths['sessions.sqlite'])}}}
  if case.get('wrongIdentity'):planned['expectedState']['files']['sessions.sqlite']['inode']='0'
  if case.get('noAmendment'):del planned['messagingReferenceAmendment']
  hashes={name:sha(path.read_bytes())for name,path in paths.items()}
  stores=[];readonly_checks=[]
  def read_only_connect(path,*args,**kwargs):
   require(kwargs.get('uri')is True and str(path).endswith('?mode=ro'),'TEST_NOT_READ_ONLY')
   require(str(path)in{p.as_uri()+'?mode=ro'for p in paths.values()},'TEST_UNEXPECTED_DATABASE')
   stores.append(pathlib.Path(str(path).split('?')[0]).name)
   db=original_connect(path,*args,**kwargs)
   try:db.execute('CREATE TABLE forbidden_write_probe(id INTEGER)')
   except sqlite3.OperationalError as error:
    require('readonly'in str(error).lower(),'TEST_UNEXPECTED_WRITE_FAILURE');readonly_checks.append(True)
   else:raise RuntimeError('TEST_WRITE_WAS_ALLOWED')
   return db
  sqlite3.connect=read_only_connect
  try:
   value=messaging_pause(planned)
   result={'ok':True,'value':value}
  except Exception as error:result={'ok':False,'code':str(error)}
  finally:sqlite3.connect=original_connect
  result.update({'stores':stores,'readOnlyChecks':len(readonly_checks),
   'unchanged':all(sha(path.read_bytes())==hashes[name]for name,path in paths.items())})
  outputs.append(result)
print(json.dumps(outputs))
`;
  return JSON.parse(execFileSync("python3", ["-c", python + harness], {
    input: JSON.stringify(cases), encoding: "utf8", timeout: 10000, stdio: ["pipe", "pipe", "pipe"],
  }));
}

test("actual WhatsApp upgrade gate reads only the session workflow store and preserves both SQLite files", () => {
  const f = whatsappFixture(), row = f.settingsRow;
  const cases = [
    { row },
    { row, portalRow: { ...row, whatsapp_enabled: 1, worker_enabled: 1 } },
    { row, portalRow: row, sessionPatch: { whatsapp_enabled: 1 } },
    { row, portalRow: row, missingSessionSettings: true },
    { row, worker: { workerId: "fixture-worker", leaseUntil: NOW }, expectedWorkerId: "fixture-worker" },
    { row, worker: { workerId: "fixture-worker", leaseUntil: NOW + 1 }, expectedWorkerId: "fixture-worker" },
    { row, worker: { workerId: "fixture-worker", leaseUntil: NOW }, expectedWorkerId: "another-worker" },
    { row, wrongIdentity: true },
    { row, ageMs: 900001 },
    { row, sessionPatch: { erp_site: "https://foreign.fixture.test" } },
    { row, noAmendment: true },
  ];
  const results = pythonMessagingStoreProof(cases);
  for (const index of [0, 1, 4]) {
    assert.equal(results[index].ok, true);
    assert.deepEqual(results[index].value, f.preflight.settings);
    assert.deepEqual(results[index].stores, ["sessions.sqlite"]);
    assert.equal(results[index].readOnlyChecks, 1);
  }
  for (const [index, code] of [
    [2, "WHATSAPP_SETTINGS_NOT_PAUSED"], [3, "WHATSAPP_SETTINGS_SCHEMA_INVALID"],
    [5, "WHATSAPP_WORKER_ALREADY_ACTIVE"], [6, "WHATSAPP_WORKER_OWNER_CHANGED"],
    [7, "WHATSAPP_SETTINGS_STORE_CHANGED"], [8, "WHATSAPP_PREFLIGHT_STALE"],
    [9, "WHATSAPP_SETTINGS_ROW_REQUIRED"],
  ]) { assert.equal(results[index].ok, false); assert.equal(results[index].code, code); }
  assert.deepEqual(results[10], { ok: true, value: null, stores: [], readOnlyChecks: 0, unchanged: true });
  assert.ok(results.every(result => result.unchanged));
  assert.ok(results.every(result => result.stores.every(name => name === "sessions.sqlite")));
});


// Execute the exact embedded read-only status gate against isolated SQLite/files;
// no runtime/service command and no production database is opened.
function pythonTaskStatusProof(cases) {
  const source=readFileSync(new URL("../scripts/support-state-preserving-upgrade.mjs",import.meta.url),"utf8");
  const marker="const LEDGER_PROOF=String.raw"+String.fromCharCode(96),start=source.indexOf(marker),end=source.indexOf("\ntry:main()",start);
  assert.ok(start>=0&&end>start);
  const python=source.slice(start+marker.length,end);
  const harness=String.raw`
import tempfile
payload=json.loads(sys.stdin.read());outputs=[]
original_connect=sqlite3.connect
production_regular=regular
def fixture_regular(path,uid,private=True,max_bytes=1073741824):
 require(uid in[0,999],'TEST_UNEXPECTED_OWNER')
 return production_regular(path,os.getuid(),private,max_bytes)
regular=fixture_regular
schema=payload['schemaSql']
for case in payload['cases']:
 with tempfile.TemporaryDirectory(prefix='support-task-status-proof-')as directory:
  ROOT=pathlib.Path(directory);STATE=ROOT/'state';STATE.mkdir(mode=0o700)
  store=STATE/'sessions.sqlite';decoy=STATE/'portal.sqlite'
  def config_release(source,build,feature):
   root=ROOT/('release-'+str(build));(root/'server').mkdir(parents=True,mode=0o700)
   code='import "./support-task-status.js";'if feature else'// Synthetic verified pre-feature source.'
   erp=root/'server/erp-support.js';erp.write_text(code);erp.chmod(0o600)
   files=[{'path':'server/erp-support.js','bytes':len(code.encode()),'sha256':sha(code.encode()),'origin':'git:'+source}]
   if feature:
    module=root/'server/support-task-status.js';module.write_text('// Synthetic status module.');module.chmod(0o600)
    files.append({'path':'server/support-task-status.js','bytes':module.stat().st_size,'sha256':sha(module.read_bytes()),'origin':'git:'+source})
   digest=sha(json.dumps(files,separators=(',',':'),ensure_ascii=False).encode())
   manifest={'sourceCommit':source,'buildId':str(build),'contentDigest':digest,'files':files}
   target=root/'support-candidate-manifest.json';target.write_text(json.dumps(manifest,separators=(',',':'),ensure_ascii=False));target.chmod(0o600)
   config={'sourceRevision':source,'approval':{'artifactDigest':digest}}
   if case.get('wrongArtifact'):config['approval']['artifactDigest']='0'*64
   config_path=root/'runtime.json';config_path.write_bytes(canonical(config));config_path.chmod(0o600)
   return {'sourceRevision':source,'buildId':build,'releaseRoot':str(root),'configPath':str(config_path),'configSha256':sha(config_path.read_bytes())}
  def add_receipt(db,state='VERIFIED',site=SITE,number=1):
   request='00000000-0000-4000-8000-'+str(number).zfill(12)
   db.execute("INSERT INTO support_task_status_requests(erp_site,erp_user,request_id,task_id,project_id,company,payload_json,payload_hash,state,created_ms,updated_ms,lease_until,preparation_token,dispatched_ms)VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    (site,'fixture@site.test',request,'TASK-'+str(number),'PROJECT-1','Fixture Company','{"status":"Completed","expectedStatus":"Working","expectedModified":"2026-12-05 09:00:00.1"}','a'*64,state,1000,1001,2000,'fixture-preparation',None if state in['PREPARING','NOT_EXECUTED','CONFLICT'] else 1001))
  db=original_connect(store)
  try:
   db.execute('CREATE TABLE unrelated_fixture(id INTEGER)')
   if case.get('schema','full')=='full':db.executescript(schema)
   if case.get('schema')=='partial':db.execute('CREATE TABLE support_task_status_requests(unknown TEXT)')
   if case.get('dropTrigger'):db.execute('DROP TRIGGER support_task_status_terminal_immutable')
   if case.get('replaceTrigger'):
    db.execute('DROP TRIGGER support_task_status_terminal_immutable')
    db.execute("CREATE TRIGGER support_task_status_terminal_immutable BEFORE UPDATE ON support_task_status_requests BEGIN SELECT RAISE(ABORT,'Different unreviewed guard'); END")
   if case.get('state'):add_receipt(db,case['state'],case.get('site',SITE))
   if case.get('fence'):db.execute('INSERT INTO support_task_status_tasks VALUES(?,?,?,?,?)',(SITE,'TASK-1',1,'fixture@site.test','00000000-0000-4000-8000-000000000001'))
   if case.get('generation')is not None:db.execute('INSERT INTO support_task_status_tasks VALUES(?,?,?,?,?)',(SITE,'TASK-GENERATION',case['generation'],None,None))
   db.commit()
  finally:db.close()
  store.chmod(0o600);db=original_connect(decoy);db.execute('CREATE TABLE decoy(id INTEGER)');db.commit();db.close();decoy.chmod(0o600)
  prior=config_release('b'*40,12001,case.get('priorFeature',True))
  planned={**config_release('a'*40,12002,True),'prior':prior,'expectedState':{'files':{'sessions.sqlite':identity(store)}}}
  if case.get('wrongIdentity'):planned['expectedState']['files']['sessions.sqlite']['inode']='0'
  before={p.name:sha(p.read_bytes())for p in[store,decoy]};opens=[];checks=[]
  def only_readonly(path,*args,**kwargs):
   require(kwargs.get('uri')is True and str(path)=='file:'+str(store)+'?mode=ro','TEST_UNEXPECTED_STORE_ACCESS')
   opens.append(store.name);connection=original_connect(path,*args,**kwargs)
   try:connection.execute('CREATE TABLE forbidden_status_write(id INTEGER)')
   except sqlite3.OperationalError as error:
    require('readonly'in str(error).lower(),'TEST_UNEXPECTED_WRITE_FAILURE');checks.append(True)
   else:raise RuntimeError('TEST_STORE_WAS_WRITABLE')
   return connection
  sqlite3.connect=only_readonly
  try:
   value=read_task_status(planned,case.get('phase','before'))
   after={p.name:sha(p.read_bytes())for p in[store,decoy]}
   require(before==after,'TEST_GATE_CHANGED_BYTES')
   if case.get('transition'):
    sqlite3.connect=original_connect;db=original_connect(store)
    if case['transition'].startswith('initialize'):
     db.executescript(schema)
     if case['transition']=='initialize-nonempty':add_receipt(db)
    elif case['transition']=='evidence-changed':
     db.execute('INSERT INTO support_task_status_audit(erp_site,erp_user,request_id,task_id,event,reconciliation_actor,created_ms)VALUES(?,?,?,?,?,?,?)',
      (SITE,'fixture@site.test','00000000-0000-4000-8000-000000000001','TASK-1','SYNTHETIC','fixture@site.test',2000))
    db.commit();db.close();sqlite3.connect=only_readonly
    baseline=sha(store.read_bytes());current=read_task_status(planned,'after')
    require(sha(store.read_bytes())==baseline,'TEST_GATE_CHANGED_INITIALIZED_BYTES')
    same_task_status(value,current);value=current
   outputs.append({'ok':True,'value':value,'opens':opens,'readOnlyChecks':len(checks),'unchanged':True})
  except Exception as error:
   outputs.append({'ok':False,'code':str(error),'opens':opens,'readOnlyChecks':len(checks),
    'unchanged':bool(case.get('transition'))or before=={p.name:sha(p.read_bytes())for p in[store,decoy]}})
  finally:sqlite3.connect=original_connect
print(json.dumps(outputs))
`;
  return JSON.parse(execFileSync("python3",["-c",python+"\n"+harness],{
    input:JSON.stringify({schemaSql:SUPPORT_TASK_STATUS_SCHEMA_SQL,cases}),encoding:"utf8",maxBuffer:8*1024*1024,
  }));
}
test("release status gate proves exact schema, zero pending/fences and read-only access to the workflow store",()=>{
  const cases=[{},...["VERIFIED","NOT_EXECUTED","CONFLICT","REJECTED","SUPERSEDED"].map(state=>({state})),
    {schema:"absent",priorFeature:false},{schema:"absent",priorFeature:true},{schema:"absent",priorFeature:false,phase:"after"},
    {schema:"partial"},{dropTrigger:true},{replaceTrigger:true},...["PREPARING","DISPATCHING","PENDING"].map(state=>({state})),
    {fence:true},{state:"VERIFIED",site:"https://foreign.fixture.test"},{generation:9007199254740992},{wrongIdentity:true},{wrongArtifact:true}];
  const result=pythonTaskStatusProof(cases);
  for(let i=0;i<7;i++)assert.equal(result[i].ok,true,JSON.stringify(result[i]));
  assert.deepEqual(result.slice(7).map(row=>row.code),[
    "STATUS_SCHEMA_REQUIRED","STATUS_SCHEMA_REQUIRED","STATUS_SCHEMA_INVALID","STATUS_SCHEMA_INVALID","STATUS_SCHEMA_INVALID",
    "STATUS_PENDING_OR_FENCED","STATUS_PENDING_OR_FENCED","STATUS_PENDING_OR_FENCED","STATUS_PENDING_OR_FENCED",
    "STATUS_FOREIGN_SITE","STATUS_GENERATION_INVALID","STATUS_STORE_IDENTITY_CHANGED","STATUS_SOURCE_MANIFEST_UNVERIFIED"]);
  assert.ok(result.every(row=>row.unchanged));
  assert.ok(result.every(row=>row.opens.every(name=>name==="sessions.sqlite")&&row.readOnlyChecks===row.opens.length));
  assert.equal(result[6].value.preFeatureSourceVerified,true);
  assert.equal(result[0].value.schemaPresent,true);assert.equal(result[0].value.zeroWork,true);
});
test("release status preservation permits only verified pre-feature absence to exact empty schema initialization",()=>{
  const result=pythonTaskStatusProof([
    {schema:"absent",priorFeature:false,transition:"initialize-empty"},
    {schema:"absent",priorFeature:false,transition:"initialize-nonempty"},
    {state:"VERIFIED",generation:2,transition:"unchanged"},
    {state:"VERIFIED",generation:2,transition:"evidence-changed"},
  ]);
  assert.equal(result[0].ok,true);assert.equal(result[0].value.schemaPresent,true);
  assert.equal(result[1].code,"STATUS_INITIALIZATION_NOT_EMPTY");
  assert.equal(result[2].ok,true);
  assert.equal(result[3].code,"STATUS_EVIDENCE_CHANGED_DURING_UPGRADE");
  assert.ok(result.every(row=>row.unchanged));
});
