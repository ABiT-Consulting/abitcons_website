import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { supportPublicManifestExpectation, validateStatePreservingUpgradePlan, validateSupportAssistantReferenceAmendment } from "../scripts/support-state-preserving-upgrade.mjs";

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
