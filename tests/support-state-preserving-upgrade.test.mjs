import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { supportPublicManifestExpectation, validateStatePreservingUpgradePlan } from "../scripts/support-state-preserving-upgrade.mjs";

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
