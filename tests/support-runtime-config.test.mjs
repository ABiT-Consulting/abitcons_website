import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { readSupportAssignmentContract, validSupportAssignmentContract, supportAssignmentContractAllowsScope }
  from "../server/support-assignment-config.js";
import { configuredDevPulseFactory } from "../server/support-devpulse-config.js";

const SITE = "https://isolated-runtime.test", USER = "engineer@isolated.test";
const CTX = { erpSite: SITE, erpUser: USER };
const NOW = Date.UTC(2026, 11, 2, 8);
const contract = () => ({ version: 1, environment: "DEV", erpSite: SITE, verified: true,
  nativeNotificationsSuppressed: true, assignmentApi: "frappe.desk.form.assign_to",
  reviewId: "approved-fixture", reviewedBy: "synthetic-owner", expiresAt: "2099-01-01T00:00:00Z",
  approvedDevProjectIds: ["PROJECT-DEV"] });

test("native assignment contract requires exact site, DEV scope and current notification suppression proof", () => {
  assert.equal(validSupportAssignmentContract(contract(), SITE, NOW), true);
  for (const edit of [
    v => { v.environment = "PRODUCTION"; }, v => { v.erpSite = "https://other.test"; },
    v => { v.verified = false; }, v => { v.nativeNotificationsSuppressed = false; },
    v => { v.expiresAt = "2025-01-01T00:00:00Z"; }, v => { v.approvedDevProjectIds = []; },
    v => { v.approvedDevProjectIds.push("PROJECT-DEV"); }, v => { v.assignmentApi = "custom.unreviewed"; },
    v => { v.reviewedBy = ""; },
  ]) {
    const value = contract(); edit(value);
    assert.equal(validSupportAssignmentContract(value, SITE, NOW), false);
  }
});
const nativeDefaultContract = () => ({ version: 2, environment: "PRODUCTION", erpSite: SITE, verified: true,
  nativeNotificationsSuppressed: false, assignmentApi: "frappe.resource.ToDo",
  reviewId: "production-native-fixture", reviewedBy: "synthetic-owner", expiresAt: "2099-01-01T00:00:00Z",
  approvedProjectIds: ["PROJECT-RELEASE"], approvedActorUserIds: [USER], approvedAssigneeUserIds: [USER],
  apiPrincipalUserId: USER, nativeToDoWritesReviewed: true, nativeTaskAssignmentSyncReviewed: true,
  nativeNotificationPolicy: { mode: "PRESERVE_NATIVE_DEFAULTS", installedHooksReviewed: true,
    installedHooksEvidenceSha256: "a".repeat(64), authorizationReference: "synthetic-owner-release-reference",
    normalBusinessNotificationsAuthorized: true } });

test("production may preserve reviewed native notifications without asserting suppression", () => {
  const value = nativeDefaultContract();
  assert.equal(validSupportAssignmentContract(value, SITE, NOW, "PRODUCTION"), true);
  assert.equal(validSupportAssignmentContract(value, SITE, NOW, "DEV"), false);
  const scope = { erpSite: SITE, environment: "PRODUCTION", projectId: "PROJECT-RELEASE",
    actorUserId: USER, assigneeUserId: USER, apiPrincipalUserId: USER };
  assert.equal(supportAssignmentContractAllowsScope(value, scope, NOW), true);
  for (const field of ["projectId", "actorUserId", "assigneeUserId", "apiPrincipalUserId"])
    assert.equal(supportAssignmentContractAllowsScope(value, { ...scope, [field]: "foreign-scope" }, NOW), false, field);
});
test("native-default production policy fails closed without exact review, authorization and native flags", () => {
  for (const edit of [
    v => { v.nativeNotificationPolicy = undefined; }, v => { v.nativeNotificationsSuppressed = true; },
    v => { v.nativeNotificationPolicy.mode = "ALLOW_ALL"; },
    v => { v.nativeNotificationPolicy.installedHooksReviewed = false; },
    v => { v.nativeNotificationPolicy.installedHooksEvidenceSha256 = "not-a-digest"; },
    v => { v.nativeNotificationPolicy.authorizationReference = ""; },
    v => { v.nativeNotificationPolicy.normalBusinessNotificationsAuthorized = false; },
    v => { v.nativeToDoWritesReviewed = false; }, v => { v.nativeTaskAssignmentSyncReviewed = false; },
    v => { v.expiresAt = "2025-01-01T00:00:00Z"; }, v => { v.version = 1; },
  ]) {
    const value = nativeDefaultContract(); edit(value);
    assert.equal(validSupportAssignmentContract(value, SITE, NOW, "PRODUCTION"), false);
  }
  for (const version of [1, 2]) {
    const value = version === 1 ? contract() : { ...nativeDefaultContract(), environment: "DEV" };
    value.nativeNotificationPolicy = nativeDefaultContract().nativeNotificationPolicy;
    for (const suppressed of [true, false]) {
      value.nativeNotificationsSuppressed = suppressed;
      assert.equal(validSupportAssignmentContract(value, SITE, NOW, "DEV"), false);
    }
  }
  const previousProduction = nativeDefaultContract(); delete previousProduction.nativeNotificationPolicy;
  previousProduction.nativeNotificationsSuppressed = true;
  assert.equal(validSupportAssignmentContract(previousProduction, SITE, NOW, "PRODUCTION"), true);
});

test("assignment configuration references accept only private regular files", t => {
  const root = mkdtempSync(join(tmpdir(), "support-assignment-config-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "review.json"), link = join(root, "link.json");
  writeFileSync(path, JSON.stringify(contract()), { mode: 0o600 });
  assert.deepEqual(readSupportAssignmentContract(path).approvedDevProjectIds, ["PROJECT-DEV"]);
  assert.equal(Object.isFrozen(readSupportAssignmentContract(path).approvedDevProjectIds), true);
  chmodSync(path, 0o644);
  assert.equal(readSupportAssignmentContract(path), null);
  chmodSync(path, 0o600); symlinkSync(path, link);
  assert.equal(readSupportAssignmentContract(link), null);
  assert.equal(readSupportAssignmentContract("relative.json"), null);
  assert.equal(readSupportAssignmentContract(""), null);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "support-writer-config-"));
  const ledgerPath = join(root, "existing-ledger.sqlite");
  const db = new DatabaseSync(ledgerPath);
  db.exec("CREATE TABLE preserved_fixture(id TEXT PRIMARY KEY); INSERT INTO preserved_fixture VALUES('unchanged')");
  db.close();
  const configPath = join(root, "config.json"), receiptPath = join(root, "fence.json");
  const schema = { verified: true, reviewed: true, erpSite: SITE,
    timeZone: "America/Adak", hoursPrecision: 3, revision: "reviewed-native-schema" };
  const config = { version: 1, environment: "DEV", erpSite: SITE, ledgerId: "fixture-ledger",
    writerId: "support-fixture", ledgerPath, fenceReceiptFile: receiptPath,
    approvedDevProjectIds: ["PROJECT-DEV"], nativeTimeSchema: { timeZone: schema.timeZone,
      hoursPrecision: schema.hoursPrecision, revision: schema.revision } };
  const receipt = { version: 1, environment: "DEV", erpSite: SITE, ledgerId: config.ledgerId,
    writerId: config.writerId, ledgerPath, exclusive: true, previousWriterFenced: true,
    reviewId: "fixture-fence", reviewedBy: "synthetic-owner", expiresAt: "2099-01-01T00:00:00Z",
    previousWriterPids: [12345], previousWriterServiceUnits: ["isolated-fixture.service"] };
  const controls = { pidStopped: true, serviceStopped: true };
  let posted = 0, timer;
  const providers = {
    validate: async () => ({ verified: true, erpSite: SITE, erpUser: USER }),
    readNativeTimeSchema: async () => structuredClone(schema),
    listActivities: async () => ({ verified: true, complete: true, activities: [] }),
    createTimesheet: async () => { posted++; throw new Error("Configuration tests must never dispatch."); },
    readTimesheet: async () => { throw new Error("Configuration tests must never read business rows."); },
  };
  const factory = configuredDevPulseFactory(configPath, {
    now: () => NOW, readJson: path => structuredClone(path === configPath ? config : receipt),
    pidStopped: pid => pid === 12345 && controls.pidStopped,
    serviceStopped: unit => unit === "isolated-fixture.service" && controls.serviceStopped,
  });
  const attach = () => { timer = factory({ erpSite: SITE, providers }); return timer; };
  t.after(() => { timer?.close?.(); rmSync(root, { recursive: true, force: true }); });
  return { attach, config, receipt, schema, controls, posted: () => posted,
    preserved: () => { const check = new DatabaseSync(ledgerPath, { readOnly: true });
      const value = check.prepare("SELECT id FROM preserved_fixture").get().id; check.close(); return value; } };
}
test("timer factory does not attach when either old process or supervisor can still write", t => {
  const f = fixture(t);
  f.controls.pidStopped = false;
  assert.equal(f.attach().available, false);
  f.controls.pidStopped = true; f.controls.serviceStopped = false;
  assert.equal(f.attach().available, false);
  assert.equal(f.preserved(), "unchanged"); assert.equal(f.posted(), 0);
});
test("timer factory rejects expired, foreign or unreviewed handoff without changing ledger evidence", t => {
  const f = fixture(t);
  f.receipt.expiresAt = "2026-01-01T00:00:00Z";
  assert.equal(f.attach().available, false);
  f.receipt.expiresAt = "2099-01-01T00:00:00Z"; f.receipt.erpSite = "https://foreign.test";
  assert.equal(f.attach().available, false);
  f.receipt.erpSite = SITE; f.receipt.previousWriterFenced = false;
  assert.equal(f.attach().available, false);
  assert.equal(f.preserved(), "unchanged"); assert.equal(f.posted(), 0);
});
test("reviewed existing ledger attaches a single common writer and verifies native schema pin", async t => {
  const f = fixture(t), timer = f.attach();
  assert.equal(timer.available, true); assert.equal(timer.multiTime.available, true);
  assert.equal((await timer.nativeWriter.assertOwnership(CTX)).exclusive, true);
  assert.equal((await timer.nativeWriter.readSchema(CTX)).timeZone, "America/Adak");
  f.schema.hoursPrecision = 6;
  await assert.rejects(() => timer.nativeWriter.readSchema(CTX), { status: 503 });
  assert.equal(f.preserved(), "unchanged"); assert.equal(f.posted(), 0);
});
test("writer fence, site and exact configuration are checked again after attachment", async t => {
  const f = fixture(t), timer = f.attach();
  f.controls.serviceStopped = false;
  await assert.rejects(() => timer.nativeWriter.assertOwnership(CTX), { status: 503 });
  f.controls.serviceStopped = true;
  await assert.rejects(() => timer.nativeWriter.assertOwnership({ ...CTX, erpSite: "https://foreign.test" }), { status: 401 });
  f.config.writerId = "changed-after-attachment";
  await assert.rejects(() => timer.nativeWriter.assertOwnership(CTX), { status: 503 });
  assert.equal(f.posted(), 0);
});
