import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createApplicationRegistry, APPLICATION_CATEGORIES, UNCLASSIFIED_APPLICATION_ID,
} from "../server/support-applications.js";

const SITE = "https://application-erp.test";
const COMPANY = "Fixture Company";
const ACTOR = { actor: "reviewer@fixture.test", reason: "Synthetic governed application fixture" };
const status = expected => failure => failure.status === expected;
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return { db, registry: createApplicationRegistry({ db, erpSite: SITE }) };
}
const appInput = (overrides = {}) => ({
  code: "WEB_APP", name: "Fixture Portal", category: "WEB", owner: "developer@fixture.test",
  company: COMPANY, projectIds: ["PROJ-A"], ...overrides,
});
const scope = (erpTaskId = "TASK-1", overrides = {}) => ({
  erpTaskId, origin: "CLIENT_TICKET", company: COMPANY, projectId: "PROJ-A", ...overrides,
});

test("application registry generates stable identities, canonical codes and multiple apps per project", t => {
  const { registry, db } = fixture(t);
  const web = registry.createApplication(appInput({ code: "web_app", projectIds: ["PROJ-B", "PROJ-A"] }), ACTOR);
  const mobile = registry.createApplication(appInput({ code: "MOBILE_APP", category: "ANDROID_APK" }), ACTOR);
  assert.match(web.id, /^[0-9a-f-]{36}$/);
  assert.equal(web.code, "WEB_APP");
  assert.equal(web.owner, "developer@fixture.test");
  assert.equal(web.company, COMPANY);
  assert.deepEqual(web.projectIds, ["PROJ-A", "PROJ-B"]);
  assert.equal(web.state, "ACTIVE");
  assert.equal(web.isSystem, false);
  assert.notEqual(web.id, mobile.id);
  assert.deepEqual(registry.listApplications({ projectId: "PROJ-A" }).map(app => app.id).sort(), [web.id, mobile.id].sort());
  assert.equal(registry.listApplications({ company: "Other Company" }).length, 0);
  const other = createApplicationRegistry({ db, erpSite: "https://other-erp.test/" });
  const sameIdentityOtherSite = other.createApplication(appInput({ id: web.id }), ACTOR);
  assert.equal(sameIdentityOtherSite.id, web.id);
  assert.notEqual(sameIdentityOtherSite.erpSite, web.erpSite);
  assert.equal(registry.getApplication(web.id).erpSite, SITE);
});

test("eight controlled categories keep native iOS distinct from PWA", t => {
  const { registry } = fixture(t);
  assert.deepEqual(APPLICATION_CATEGORIES, [
    "WEB", "WINDOWS_EXE", "ANDROID_APK", "MACOS", "IOS", "PWA", "INTEGRATION", "OTHER",
  ]);
  assert.equal(Object.isFrozen(APPLICATION_CATEGORIES), true);
  for (const category of APPLICATION_CATEGORIES) {
    assert.equal(registry.createApplication(appInput({ code: "APP_" + category, category }), ACTOR).category, category);
  }
  assert.throws(() => registry.createApplication(appInput({ category: "TEAM_LEAD" }), ACTOR), status(422));
  assert.equal(registry.listApplications().length, 8);
});

test("canonical company, owner, code and project limits fail before catalog writes", t => {
  const { registry } = fixture(t);
  for (const invalid of [
    { company: "" }, { company: " Fixture Company" }, { owner: "developer\n@fixture.test" },
    { owner: "x".repeat(141) }, { projectIds: [] }, { projectIds: ["PROJ-A", "PROJ-A"] },
    { projectIds: [" PROJ-A"] }, { projectIds: Array.from({ length: 201 }, (_, i) => "PROJ-" + i) },
    { code: "A" }, { code: "WEB-APP" }, { code: "9APP" }, { code: "A".repeat(65) },
    { name: "" }, { name: "x".repeat(181) }, { state: "DELETED" },
  ]) assert.throws(() => registry.createApplication(appInput(invalid), ACTOR));
  assert.equal(registry.listApplications().length, 0);
  assert.equal(registry.audit().length, 0);
  const projects = Array.from({ length: 200 }, (_, i) => "PROJ-" + String(i).padStart(3, "0"));
  assert.equal(registry.createApplication(appInput({ projectIds: projects }), ACTOR).projectIds.length, 200);
});

test("duplicate code and stable identity cannot create duplicate applications", t => {
  const { registry } = fixture(t);
  const original = registry.createApplication(appInput({ id: "fixture-stable-id" }), ACTOR);
  assert.throws(() => registry.createApplication(appInput({ code: "web_app" }), ACTOR), status(409));
  assert.throws(() => registry.createApplication(appInput({ id: original.id, code: "SECOND_APP" }), ACTOR), status(409));
  assert.equal(registry.listApplications().length, 1);
  assert.equal(registry.audit({ applicationId: original.id }).length, 1);
});

test("application edits require current revision and preserve identity/company boundaries", t => {
  const { registry, db } = fixture(t);
  const original = registry.createApplication(appInput(), ACTOR);
  assert.throws(() => registry.updateApplication(original.id, { name: "Renamed" }, ACTOR), status(422));
  for (const forbidden of [
    { id: "different" }, { code: "DIFFERENT" }, { company: "Other Company" }, { erpSite: "https://other.test" },
  ]) assert.throws(() => registry.updateApplication(original.id, forbidden, { ...ACTOR, expectedRevision: 1 }), status(422));
  const changed = registry.updateApplication(original.id, {
    name: "Renamed Portal", category: "PWA", owner: "new-owner@fixture.test", projectIds: ["PROJ-B", "PROJ-A"],
  }, { ...ACTOR, expectedRevision: 1 });
  assert.equal(changed.id, original.id);
  assert.equal(changed.code, original.code);
  assert.equal(changed.company, original.company);
  assert.equal(changed.revision, 2);
  assert.throws(() => registry.updateApplication(original.id, { name: "Stale change" }, {
    ...ACTOR, expectedRevision: 1,
  }), status(409));
  assert.equal(registry.updateApplication(original.id, { name: changed.name }, {
    ...ACTOR, expectedRevision: 2,
  }).revision, 2);
  assert.throws(() => db.prepare("UPDATE support_applications SET erp_company=? WHERE erp_site=? AND app_id=?")
    .run("Other Company", SITE, original.id), /identity is immutable/);
  assert.equal(registry.audit({ applicationId: original.id }).length, 2);
});

test("stable Unclassified is explicit and cannot be created, edited or deleted by operators", t => {
  const { registry, db } = fixture(t);
  const system = registry.getApplication(UNCLASSIFIED_APPLICATION_ID);
  assert.equal(system.code, "UNCLASSIFIED");
  assert.equal(system.name, "Unclassified");
  assert.equal(system.isSystem, true);
  assert.deepEqual(system.projectIds, []);
  assert.equal(registry.listApplications().length, 0);
  assert.equal(registry.listApplications({ includeSystem: true }).length, 1);
  assert.throws(() => registry.createApplication(appInput({ code: "UNCLASSIFIED" }), ACTOR), status(409));
  assert.throws(() => registry.createApplication(appInput({ id: UNCLASSIFIED_APPLICATION_ID }), ACTOR), status(409));
  assert.throws(() => registry.updateApplication(system.id, { name: "Misleading" }, {
    ...ACTOR, expectedRevision: 1,
  }), status(403));
  assert.throws(() => db.prepare("DELETE FROM support_applications WHERE erp_site=? AND app_id=?")
    .run(SITE, system.id), /immutable/);
  assert.deepEqual(createApplicationRegistry({ db, erpSite: SITE }).getApplication(system.id), system);
});

test("Client/legacy attribution derives exactly one active mapping or records Unclassified", t => {
  const { registry } = fixture(t);
  assert.equal(registry.assignPrimary(scope("TASK-NONE"), ACTOR).applicationId, UNCLASSIFIED_APPLICATION_ID);
  const web = registry.createApplication(appInput(), ACTOR);
  assert.equal(registry.assignPrimary(scope("TASK-ONE", { origin: "LEGACY_REVIEWED" }), ACTOR).applicationId, web.id);
  registry.createApplication(appInput({ code: "MOBILE_APP", category: "ANDROID_APK" }), ACTOR);
  const ambiguous = registry.assignPrimary(scope("TASK-MANY", { origin: "ERP_IMPORT" }), ACTOR);
  assert.equal(ambiguous.applicationId, UNCLASSIFIED_APPLICATION_ID);
  assert.equal(ambiguous.company, COMPANY);
  assert.equal(ambiguous.projectId, "PROJ-A");
  const otherCompany = registry.assignPrimary(scope("TASK-OTHER", { company: "Different Company" }), ACTOR);
  assert.equal(otherCompany.applicationId, UNCLASSIFIED_APPLICATION_ID);
});

test("Internal work requires an explicit real active application matching company and project", t => {
  const { registry } = fixture(t);
  const web = registry.createApplication(appInput(), ACTOR);
  const internal = scope("TASK-INTERNAL", { origin: "INTERNAL" });
  assert.throws(() => registry.assignPrimary(internal, ACTOR), status(422));
  assert.throws(() => registry.assignPrimary({ ...internal, applicationId: UNCLASSIFIED_APPLICATION_ID }, ACTOR), status(422));
  assert.throws(() => registry.assignPrimary({ ...internal, applicationId: web.id, company: "Wrong Company" }, ACTOR), status(409));
  assert.throws(() => registry.assignPrimary({ ...internal, applicationId: web.id, projectId: "PROJ-WRONG" }, ACTOR), status(409));
  const selected = registry.assignPrimary({ ...internal, applicationId: web.id }, { ...ACTOR, expectedRevision: 0 });
  assert.equal(selected.applicationId, web.id);
  registry.updateApplication(web.id, { state: "ARCHIVED" }, { ...ACTOR, expectedRevision: 1 });
  assert.throws(() => registry.assignPrimary({ ...internal, erpTaskId: "TASK-NEW", applicationId: web.id }, ACTOR), status(409));
  assert.equal(registry.getPrimary("TASK-INTERNAL").applicationId, web.id);
});

test("one primary per WorkItem is idempotent and reviewed reassignment uses optimistic revisions", t => {
  const { registry, db } = fixture(t);
  const web = registry.createApplication(appInput(), ACTOR);
  const mobile = registry.createApplication(appInput({ code: "MOBILE_APP", category: "ANDROID_APK" }), ACTOR);
  const first = registry.assignPrimary({ ...scope(), applicationId: web.id }, ACTOR);
  assert.deepEqual(registry.assignPrimary({ ...scope(), applicationId: web.id }, ACTOR), first);
  for (const applicationId of [web.id, mobile.id]) {
    assert.throws(() => registry.assignPrimary({ ...scope(), applicationId }, {
      ...ACTOR, expectedRevision: 0,
    }), status(409));
  }
  for (const expectedRevision of [-1, 1.5, "1"]) {
    assert.throws(() => registry.assignPrimary({ ...scope(), applicationId: web.id }, {
      ...ACTOR, expectedRevision,
    }), status(422));
  }
  assert.deepEqual(registry.getPrimary("TASK-1"), first);
  assert.equal(registry.audit({ erpTaskId: "TASK-1" }).length, 1);
  assert.throws(() => registry.assignPrimary({ ...scope(), applicationId: mobile.id }, ACTOR), status(422));
  const second = registry.assignPrimary({ ...scope(), applicationId: mobile.id }, { ...ACTOR, expectedRevision: first.revision });
  assert.equal(second.revision, 2);
  assert.equal(second.applicationId, mobile.id);
  assert.throws(() => registry.assignPrimary({ ...scope(), applicationId: web.id }, {
    ...ACTOR, expectedRevision: first.revision,
  }), status(409));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM support_work_item_applications WHERE erp_site=? AND erp_task_id=?")
    .get(SITE, "TASK-1").n, 1);
});

test("primary attribution cannot silently cross company/project/origin boundaries", t => {
  const { registry, db } = fixture(t);
  const web = registry.createApplication(appInput({ projectIds: ["PROJ-A", "PROJ-B"] }), ACTOR);
  registry.assignPrimary({ ...scope(), applicationId: web.id }, ACTOR);
  for (const changed of [
    { company: "Other Company" }, { projectId: "PROJ-B" }, { origin: "LEGACY_REVIEWED" },
  ]) assert.throws(() => registry.assignPrimary({ ...scope(), ...changed, applicationId: web.id }, {
    ...ACTOR, expectedRevision: 1,
  }), status(409));
  assert.throws(() => db.prepare("UPDATE support_work_item_applications SET project_id=? WHERE erp_site=? AND erp_task_id=?")
    .run("PROJ-B", SITE, "TASK-1"), /scope is immutable/);
  assert.equal(registry.getPrimary("TASK-1").projectId, "PROJ-A");
});

test("immutable time snapshots preserve historical report grouping through rename and reclassification", t => {
  const { registry } = fixture(t);
  const web = registry.createApplication(appInput(), ACTOR);
  registry.assignPrimary({ ...scope(), applicationId: web.id }, ACTOR);
  const first = registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1" }, ACTOR);
  const earlierTotals = { [first.category]: 90 };
  registry.updateApplication(web.id, { name: "Native mobile", category: "IOS" }, { ...ACTOR, expectedRevision: 1 });
  const second = registry.snapshotTime({ entryId: "TIME-2", erpTaskId: "TASK-1" }, ACTOR);
  assert.equal(first.applicationName, "Fixture Portal");
  assert.equal(first.category, "WEB");
  assert.equal(first.applicationRevision, 1);
  assert.equal(second.applicationName, "Native mobile");
  assert.equal(second.category, "IOS");
  assert.equal(second.applicationRevision, 2);
  assert.deepEqual(registry.getTimeSnapshot("TIME-1"), first);
  // Synthetic ledger durations join immutable snapshots, never today's app category.
  const historicalTotals = [{ entryId: "TIME-1", minutes: 90 }].reduce((totals, entry) => {
    const snapshot = registry.getTimeSnapshot(entry.entryId);
    totals[snapshot.category] = (totals[snapshot.category] || 0) + entry.minutes;
    return totals;
  }, {});
  assert.deepEqual(historicalTotals, earlierTotals);
  assert.deepEqual([first, second].map(item => item.applicationId), [web.id, web.id]);
});

test("reviewed primary reassignment and rollback change future entries without rewriting historical attribution", t => {
  const { registry } = fixture(t);
  const web = registry.createApplication(appInput(), ACTOR);
  const mobile = registry.createApplication(appInput({ code: "ANDROID_APP", category: "ANDROID_APK" }), ACTOR);
  registry.assignPrimary({ ...scope(), applicationId: web.id }, ACTOR);
  const initial = registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1" }, ACTOR);
  registry.assignPrimary({ ...scope(), applicationId: mobile.id }, { ...ACTOR, expectedRevision: 1 });
  const moved = registry.snapshotTime({ entryId: "TIME-2", erpTaskId: "TASK-1" }, ACTOR);
  registry.assignPrimary({ ...scope(), applicationId: web.id }, {
    ...ACTOR, expectedRevision: 2, reason: "Reviewed rollback to original primary application",
  });
  const reverted = registry.snapshotTime({ entryId: "TIME-3", erpTaskId: "TASK-1" }, ACTOR);
  assert.deepEqual([initial.applicationId, moved.applicationId, reverted.applicationId], [web.id, mobile.id, web.id]);
  assert.deepEqual([initial.primaryRevision, moved.primaryRevision, reverted.primaryRevision], [1, 2, 3]);
  assert.deepEqual(registry.getTimeSnapshot("TIME-2"), moved);
  assert.equal(registry.audit({ erpTaskId: "TASK-1" }).filter(event => event.event === "PRIMARY_APPLICATION_ASSIGNED").length, 3);
});

test("removed project mapping preserves primary/history, denies new time and supports audited rollback", t => {
  const { registry } = fixture(t);
  const web = registry.createApplication(appInput({ projectIds: ["PROJ-A", "PROJ-B"] }), ACTOR);
  const primary = registry.assignPrimary({ ...scope(), applicationId: web.id }, ACTOR);
  const historical = registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1" }, ACTOR);
  registry.updateApplication(web.id, { projectIds: ["PROJ-B"] }, { ...ACTOR, expectedRevision: 1 });
  assert.deepEqual(registry.getPrimary("TASK-1"), primary);
  assert.deepEqual(registry.getTimeSnapshot("TIME-1"), historical);
  assert.throws(() => registry.snapshotTime({ entryId: "TIME-2", erpTaskId: "TASK-1" }, ACTOR), status(409));
  assert.throws(() => registry.assignPrimary({ ...scope("TASK-NEW"), applicationId: web.id }, ACTOR), status(409));
  registry.updateApplication(web.id, { projectIds: ["PROJ-A", "PROJ-B"] }, {
    ...ACTOR, expectedRevision: 2, reason: "Reviewed mapping rollback",
  });
  assert.equal(registry.snapshotTime({ entryId: "TIME-3", erpTaskId: "TASK-1" }, ACTOR).applicationRevision, 3);
  assert.deepEqual(registry.getTimeSnapshot("TIME-1"), historical);
});

test("archive excludes new selections/time while historical snapshot retries remain idempotent", t => {
  const { registry } = fixture(t);
  const web = registry.createApplication(appInput(), ACTOR);
  registry.assignPrimary({ ...scope(), applicationId: web.id }, ACTOR);
  const initial = registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1" }, ACTOR);
  registry.updateApplication(web.id, { state: "ARCHIVED" }, { ...ACTOR, expectedRevision: 1 });
  assert.equal(registry.listApplications().length, 0);
  assert.equal(registry.listApplications({ includeArchived: true })[0].id, web.id);
  assert.deepEqual(registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1" }, ACTOR), initial);
  assert.throws(() => registry.snapshotTime({ entryId: "TIME-NEW", erpTaskId: "TASK-1" }, ACTOR), status(409));
  assert.throws(() => registry.assignPrimary({ ...scope("TASK-NEW"), applicationId: web.id }, ACTOR), status(409));
  assert.equal(registry.getPrimary("TASK-1").applicationId, web.id);
});

test("snapshot identity cannot be reused for a different WorkItem or attribution revision", t => {
  const { registry } = fixture(t);
  assert.throws(() => registry.snapshotTime({ entryId: "TIME-MISSING", erpTaskId: "TASK-MISSING" }, ACTOR), status(409));
  registry.assignPrimary(scope(), ACTOR);
  const before = registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1", expectedPrimaryRevision: 1 }, ACTOR);
  assert.deepEqual(registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1", expectedPrimaryRevision: 1 }, ACTOR), before);
  assert.equal(registry.audit({ entryId: "TIME-1" }).length, 1);
  assert.throws(() => registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-OTHER" }, ACTOR), status(409));
  assert.throws(() => registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1", expectedPrimaryRevision: 2 }, ACTOR), status(409));
  assert.throws(() => registry.snapshotTime({ entryId: "TIME-NEW", erpTaskId: "TASK-1", expectedPrimaryRevision: 2 }, ACTOR), status(409));
});

test("database guards reject changing, deleting or replacing a historical snapshot", t => {
  const { registry, db } = fixture(t);
  registry.assignPrimary(scope(), ACTOR);
  const before = registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1" }, ACTOR);
  assert.throws(() => db.prepare("UPDATE support_application_time_snapshots SET snapshot_json='{}' WHERE erp_site=? AND entry_id=?")
    .run(SITE, "TIME-1"), /immutable/);
  assert.throws(() => db.prepare("DELETE FROM support_application_time_snapshots WHERE erp_site=? AND entry_id=?")
    .run(SITE, "TIME-1"), /immutable/);
  assert.throws(() => db.prepare(`INSERT OR REPLACE INTO support_application_time_snapshots
    (erp_site,entry_id,erp_task_id,app_id,snapshot_json,created_at) VALUES(?,?,?,?,?,?)`)
    .run(SITE, "TIME-1", "TASK-OTHER", UNCLASSIFIED_APPLICATION_ID, "{}", "2026-01-01"), /already exists/);
  assert.deepEqual(registry.getTimeSnapshot("TIME-1"), before);
});

test("all mutations require an audit actor/reason and preserve before/after revisions", t => {
  const { registry } = fixture(t);
  assert.throws(() => registry.createApplication(appInput(), { actor: ACTOR.actor, reason: "" }), status(422));
  const app = registry.createApplication(appInput(), ACTOR);
  registry.updateApplication(app.id, { name: "Reviewed name" }, { ...ACTOR, expectedRevision: 1 });
  const audit = registry.audit({ applicationId: app.id });
  assert.equal(audit.length, 2);
  assert.equal(audit[0].before, null);
  assert.equal(audit[1].before.name, app.name);
  assert.equal(audit[1].after.name, "Reviewed name");
  assert.equal(audit[1].after.revision, 2);
  assert.equal(audit.every(event => event.actor === ACTOR.actor && event.reason === ACTOR.reason), true);
  assert.throws(() => registry.assignPrimary(scope(), { reason: ACTOR.reason }), status(422));
});

test("restart preserves catalog, Unclassified identity, primary mappings and immutable snapshots", t => {
  const directory = mkdtempSync(join(tmpdir(), "support-applications-restart-"));
  const path = join(directory, "fixture.sqlite");
  let db = new DatabaseSync(path);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  let registry = createApplicationRegistry({ db, erpSite: SITE });
  const app = registry.createApplication(appInput(), ACTOR);
  const primary = registry.assignPrimary({ ...scope(), applicationId: app.id }, ACTOR);
  const snapshot = registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1" }, ACTOR);
  const system = registry.getApplication(UNCLASSIFIED_APPLICATION_ID);
  db.close();
  db = new DatabaseSync(path);
  registry = createApplicationRegistry({ db, erpSite: SITE });
  assert.deepEqual(registry.getApplication(app.id), app);
  assert.deepEqual(registry.getApplication(system.id), system);
  assert.deepEqual(registry.getPrimary("TASK-1"), primary);
  assert.deepEqual(registry.snapshotTime({ entryId: "TIME-1", erpTaskId: "TASK-1" }, ACTOR), snapshot);
});

test("unknown application schema version fails closed without rewriting existing metadata", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE support_application_schema(singleton INTEGER PRIMARY KEY,version INTEGER NOT NULL); INSERT INTO support_application_schema VALUES(1,99)");
  assert.throws(() => createApplicationRegistry({ db, erpSite: SITE }), status(503));
  assert.equal(db.prepare("SELECT version FROM support_application_schema").get().version, 99);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='support_applications'").get().n, 0);
});

test("first time action binds the sole eligible application once without catalog writes", t => {
  const { registry, db } = fixture(t);
  const application = registry.createApplication(appInput(), ACTOR);
  const target = scope("TASK-TIME", { origin: "ERP_IMPORT" });
  const preview = registry.resolveTimeApplication(target);
  assert.equal(preview.applicationId, application.id);
  assert.equal(preview.revision, 0);
  assert.equal(registry.getPrimary(target.erpTaskId), null);
  assert.equal(registry.audit({ erpTaskId: target.erpTaskId }).length, 0);
  const first = registry.ensureTimeApplication(target, { ...ACTOR, expectedApplicationId: application.id });
  assert.equal(first.revision, 1);
  assert.deepEqual(registry.ensureTimeApplication(target, { ...ACTOR, expectedApplicationId: application.id }), first);
  assert.equal(registry.audit({ erpTaskId: target.erpTaskId }).length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM support_work_item_applications").get().total, 1);
});

test("time default selection rejects ambiguous, archived, foreign and system-only choices", t => {
  const { registry } = fixture(t);
  const target = scope("TASK-AMBIGUOUS", { origin: "ERP_IMPORT" });
  assert.equal(registry.resolveTimeApplication(target), null);
  assert.throws(() => registry.ensureTimeApplication(target, { ...ACTOR,
    expectedApplicationId: UNCLASSIFIED_APPLICATION_ID }), status(409));
  const first = registry.createApplication(appInput(), ACTOR);
  registry.createApplication(appInput({ code: "SECOND_APP" }), ACTOR);
  assert.equal(registry.resolveTimeApplication(target), null);
  assert.throws(() => registry.ensureTimeApplication(target, { ...ACTOR, expectedApplicationId: first.id }), status(409));
  assert.equal(registry.resolveTimeApplication({ ...target, company: "Other Company" }), null);
  assert.equal(registry.resolveTimeApplication({ ...target, projectId: "OTHER-PROJECT" }), null);
  assert.equal(registry.getPrimary(target.erpTaskId), null);
  registry.updateApplication(first.id, { state: "ARCHIVED" }, { ...ACTOR, expectedRevision: 1 });
  assert.throws(() => registry.ensureTimeApplication(target, { ...ACTOR, expectedApplicationId: first.id }), status(409));
  assert.equal(registry.audit({ erpTaskId: target.erpTaskId }).length, 0);
});

test("time first-binding never overrides a concurrent explicit mapping or historical snapshot", t => {
  const { registry } = fixture(t);
  const first = registry.createApplication(appInput(), ACTOR);
  const target = scope("TASK-CONCURRENT", { origin: "ERP_IMPORT" });
  const preview = registry.resolveTimeApplication(target);
  assert.equal(preview.applicationId, first.id);
  const second = registry.createApplication(appInput({ code: "EXPLICIT_APP" }), ACTOR);
  const explicit = registry.assignPrimary({ ...target, applicationId: second.id }, { ...ACTOR, expectedRevision: 0 });
  const historic = registry.snapshotTime({ entryId: "EXISTING-TIME", erpTaskId: target.erpTaskId,
    expectedPrimaryRevision: 1 }, ACTOR);
  assert.throws(() => registry.ensureTimeApplication(target, { ...ACTOR, expectedApplicationId: first.id }), status(409));
  assert.deepEqual(registry.getPrimary(target.erpTaskId), explicit);
  assert.deepEqual(registry.getTimeSnapshot("EXISTING-TIME"), historic);
  assert.equal(registry.resolveTimeApplication(target).applicationId, second.id);
  assert.equal(registry.ensureTimeApplication(target, { ...ACTOR, expectedApplicationId: second.id }).revision, 1);
  for (const change of [{ company: "Other Company" }, { projectId: "OTHER-PROJECT" }, { origin: "INTERNAL" }]) {
    assert.equal(registry.resolveTimeApplication({ ...target, ...change }), null);
    assert.throws(() => registry.ensureTimeApplication({ ...target, ...change },
      { ...ACTOR, expectedApplicationId: second.id }), status(409));
  }
});

test("time first-binding revalidates application eligibility after a catalog preview", t => {
  const { registry } = fixture(t);
  const application = registry.createApplication(appInput(), ACTOR);
  const target = scope("TASK-REVIEW", { origin: "ERP_IMPORT" });
  assert.equal(registry.resolveTimeApplication(target).applicationId, application.id);
  registry.updateApplication(application.id, { projectIds: ["PROJ-B"] }, { ...ACTOR, expectedRevision: 1 });
  assert.throws(() => registry.ensureTimeApplication(target, { ...ACTOR, expectedApplicationId: application.id }), status(409));
  assert.equal(registry.getPrimary(target.erpTaskId), null);
  assert.equal(registry.audit({ erpTaskId: target.erpTaskId }).length, 0);
});
