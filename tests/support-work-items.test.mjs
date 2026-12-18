import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createWorkItemRegistry, normalizeErpSite, classifyTask, canClientAccessTask,
  assertClientTaskAccess, canEmitClientIntakeAlert,
} from "../server/support-work-items.js";

const SITE = "https://erp-work-items.test";
const SCOPE = { erpSite: SITE, customer: "Fixture Client", projectCustomer: "Fixture Client" };
const CONTEXT = { actor: "operator@fixture.test", reason: "Synthetic authorized fixture" };
const REVIEW = { reviewId: "review-fixture-1", reviewedBy: "reviewer@fixture.test" };
function fixture(t, erpSite = SITE) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return { db, registry: createWorkItemRegistry({ db, erpSite }) };
}
const denied = error => error.status === 404 && error.message === "Task not found.";
const conflict = error => error.status === 409;
const invalid = error => error.status === 422;

test("unknown tasks and unreviewed ERP imports confer no Client visibility or intake alerts", t => {
  const { registry } = fixture(t);
  assert.equal(registry.get("TASK-UNKNOWN"), null);
  assert.equal(canClientAccessTask(null, SCOPE), false);
  assert.throws(() => assertClientTaskAccess(null, SCOPE), denied);
  const record = registry.record({ erpTaskId: "TASK-IMPORT" }, CONTEXT);
  assert.deepEqual(classifyTask(record), { known: true, origin: "ERP_IMPORT", customerVisible: false });
  assert.equal(canClientAccessTask(record, SCOPE), false);
  assert.equal(canEmitClientIntakeAlert(record), false);
});

test("Internal work remains private in a Client-linked project and cannot carry a ticket reference", t => {
  const { registry, db } = fixture(t);
  const record = registry.record({ erpTaskId: "TASK-INTERNAL", origin: "INTERNAL" }, CONTEXT);
  assert.equal(canClientAccessTask(record, SCOPE), false);
  assert.throws(() => assertClientTaskAccess(record, SCOPE), denied);
  assert.equal(canEmitClientIntakeAlert(record), false);
  assert.throws(() => registry.record({
    erpTaskId: "TASK-INTERNAL", origin: "INTERNAL", customerVisible: true,
  }, CONTEXT), invalid);
  assert.throws(() => registry.record({
    erpTaskId: "TASK-INTERNAL-TICKET", origin: "INTERNAL", originatingSupportTicket: "TICKET-1",
  }, CONTEXT), invalid);
  // Persistence itself enforces privacy if a future caller bypasses JS validation.
  assert.throws(() => db.prepare(
    "UPDATE support_work_items SET customer_visible=1 WHERE erp_site=? AND erp_task_id=?"
  ).run(SITE, "TASK-INTERNAL"), /CHECK constraint failed/);
  assert.equal(registry.get("TASK-INTERNAL").customerVisible, false);
});

test("Client Ticket access requires the current project customer and the exact ERP site", t => {
  const { registry } = fixture(t);
  const record = registry.record({
    erpTaskId: "TASK-CLIENT", origin: "CLIENT_TICKET", customerVisible: true,
    originatingSupportTicket: null,
  }, CONTEXT);
  assert.equal(canClientAccessTask(record, SCOPE), true);
  assert.equal(canClientAccessTask(record, { ...SCOPE, customer: "Different Client" }), false);
  assert.equal(canClientAccessTask(record, { ...SCOPE, projectCustomer: "Different Client" }), false);
  assert.equal(canClientAccessTask(record, { ...SCOPE, customer: "" }), false);
  assert.equal(canClientAccessTask(record, { ...SCOPE, erpSite: "https://other-erp.test" }), false);
  assert.equal(canEmitClientIntakeAlert(record), true);
  assert.equal(record.originatingSupportTicket, null, "No separate SupportTicket is fabricated.");
});

test("canonical ERP site keys remain separate and ERP Task IDs retain case", t => {
  const { db, registry } = fixture(t);
  const other = createWorkItemRegistry({ db, erpSite: "https://other-erp.test/" });
  registry.record({ erpTaskId: "TASK-1", origin: "INTERNAL" }, CONTEXT);
  other.record({ erpTaskId: "TASK-1", origin: "CLIENT_TICKET", customerVisible: true }, CONTEXT);
  registry.record({ erpTaskId: "task-1", origin: "CLIENT_TICKET", customerVisible: true }, CONTEXT);
  assert.equal(registry.get("TASK-1").origin, "INTERNAL");
  assert.equal(other.get("TASK-1").origin, "CLIENT_TICKET");
  assert.equal(registry.get("task-1").origin, "CLIENT_TICKET");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM support_work_items").get().n, 3);
  assert.equal(normalizeErpSite("https://ERP-WORK-ITEMS.test:443/"), SITE);
});

test("ERP site identity rejects credentials, query strings and secret-bearing URLs", () => {
  for (const value of [
    "https://user:secret@erp.test", "https://erp.test/?token=secret",
    "https://erp.test/#secret", "file:///tmp/fixture", "https://erp.test/a%2fb",
    "not-a-url",
  ]) assert.throws(() => normalizeErpSite(value), invalid);
});

test("mapping writes require audit attribution and cannot replace origin or ticket identity", t => {
  const { registry } = fixture(t);
  assert.throws(() => registry.record({ erpTaskId: "TASK-1", origin: "INTERNAL" }), invalid);
  assert.throws(() => registry.record({
    erpTaskId: "TASK-LEGACY", origin: "LEGACY_REVIEWED", customerVisible: true,
  }, CONTEXT), conflict);
  assert.throws(() => registry.record({
    erpTaskId: "TASK-OTHER-SITE", erpSite: "https://other-erp.test", origin: "INTERNAL",
  }, CONTEXT), invalid);
  assert.throws(() => registry.record({
    erpTaskId: "TASK-1", origin: "ERP_IMPORT", customerVisible: true,
  }, CONTEXT), invalid);
  assert.throws(() => registry.record({
    erpTaskId: "TASK-1", origin: "CLIENT_TICKET", customerVisible: "true",
  }, CONTEXT), invalid);
  registry.record({
    erpTaskId: "TASK-1", origin: "CLIENT_TICKET", customerVisible: true,
    originatingSupportTicket: "TICKET-1",
  }, CONTEXT);
  assert.throws(() => registry.record({
    erpTaskId: "TASK-1", origin: "INTERNAL",
  }, CONTEXT), conflict);
  assert.throws(() => registry.record({
    erpTaskId: "TASK-1", origin: "CLIENT_TICKET", customerVisible: true,
    originatingSupportTicket: "TICKET-2",
  }, CONTEXT), conflict);
  assert.equal(registry.audit("TASK-1").length, 1);
});

test("visibility revocation is audited and stale revision writes cannot restore access", t => {
  const { registry } = fixture(t);
  const initial = registry.record({
    erpTaskId: "TASK-CLIENT", origin: "CLIENT_TICKET", customerVisible: true,
  }, CONTEXT);
  const revoked = registry.record({
    erpTaskId: "TASK-CLIENT", origin: "CLIENT_TICKET", customerVisible: false,
  }, { ...CONTEXT, expectedRevision: initial.revision, reason: "Reviewer removed Client visibility" });
  assert.equal(canClientAccessTask(revoked, SCOPE), false);
  assert.throws(() => registry.record({
    erpTaskId: "TASK-CLIENT", origin: "CLIENT_TICKET", customerVisible: true,
  }, { ...CONTEXT, expectedRevision: initial.revision }), conflict);
  const history = registry.audit("TASK-CLIENT");
  assert.equal(history.length, 2);
  assert.equal(history[1].before.customerVisible, true);
  assert.equal(history[1].after.customerVisible, false);
  assert.equal(history[1].actor, CONTEXT.actor);
});

test("reviewed legacy imports retain canonical IDs and never emit new-ticket alerts", t => {
  const { registry } = fixture(t);
  registry.record({ erpTaskId: "TASK-LEGACY-1" }, CONTEXT);
  const result = registry.importReviewedLegacy([
    { erpTaskId: "TASK-LEGACY-1" }, { erpTaskId: "TASK-LEGACY-2" },
  ], REVIEW);
  assert.equal(result.changed, 2);
  for (const taskId of ["TASK-LEGACY-1", "TASK-LEGACY-2"]) {
    const record = registry.get(taskId);
    assert.equal(record.erpTaskId, taskId);
    assert.equal(record.origin, "LEGACY_REVIEWED");
    assert.equal(canClientAccessTask(record, SCOPE), true);
    assert.equal(canEmitClientIntakeAlert(record), false);
  }
});

test("duplicate IDs in one reviewed allowlist abort all visibility changes", t => {
  const { registry, db } = fixture(t);
  assert.throws(() => registry.importReviewedLegacy([
    { erpTaskId: "TASK-A" }, { erpTaskId: "TASK-B" }, { erpTaskId: "TASK-A" },
  ], REVIEW), conflict);
  assert.equal(registry.get("TASK-A"), null);
  assert.equal(registry.get("TASK-B"), null);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM support_work_item_reviews").get().n, 0);
});

test("a reviewed legacy import cannot convert an Internal task or partially grant earlier entries", t => {
  const { registry } = fixture(t);
  registry.record({ erpTaskId: "TASK-Z-INTERNAL", origin: "INTERNAL" }, CONTEXT);
  assert.throws(() => registry.importReviewedLegacy([
    { erpTaskId: "TASK-A-LEGACY" }, { erpTaskId: "TASK-Z-INTERNAL" },
  ], REVIEW), conflict);
  assert.equal(registry.get("TASK-A-LEGACY"), null);
  assert.equal(registry.get("TASK-Z-INTERNAL").origin, "INTERNAL");
  assert.equal(registry.audit("TASK-Z-INTERNAL").length, 1);
});

test("review replay is deterministic and changed allowlist or reviewer cannot reuse its ID", t => {
  const { registry } = fixture(t);
  const entries = [{ erpTaskId: "TASK-A" }, { erpTaskId: "TASK-B" }];
  registry.importReviewedLegacy(entries, REVIEW);
  const first = registry.get("TASK-A");
  const replay = registry.importReviewedLegacy([...entries].reverse(), REVIEW);
  assert.equal(replay.replayed, true);
  assert.deepEqual(registry.get("TASK-A"), first);
  assert.equal(registry.audit("TASK-A").length, 1);
  assert.throws(() => registry.importReviewedLegacy([{ erpTaskId: "TASK-A" }], REVIEW), conflict);
  assert.throws(() => registry.importReviewedLegacy(entries, {
    ...REVIEW, reviewedBy: "another@fixture.test",
  }), conflict);
});

test("bulk lookups preserve all identities across SQL parameter batches", t => {
  const { registry } = fixture(t);
  const ids = Array.from({ length: 850 }, (_, i) => "TASK-" + String(i).padStart(4, "0"));
  registry.importReviewedLegacy(ids.map(erpTaskId => ({ erpTaskId })), REVIEW);
  const result = registry.getMany([...ids, ids[0], "TASK-UNKNOWN"]);
  assert.equal(result.size, ids.length);
  assert.equal(result.get(ids[0]).erpTaskId, ids[0]);
  assert.equal(result.get(ids.at(-1)).erpTaskId, ids.at(-1));
  assert.equal(result.has("TASK-UNKNOWN"), false);
});

test("rollback retains ERP identities and audit history while removing review-granted visibility", t => {
  const { registry } = fixture(t);
  registry.record({ erpTaskId: "TASK-OLD" }, CONTEXT);
  registry.importReviewedLegacy([{ erpTaskId: "TASK-OLD" }, { erpTaskId: "TASK-NEW" }], REVIEW);
  const result = registry.rollbackReview(REVIEW.reviewId, {
    reviewedBy: REVIEW.reviewedBy, reason: "Synthetic rollback rehearsal",
  });
  assert.equal(result.changed, 2);
  for (const id of ["TASK-OLD", "TASK-NEW"]) {
    assert.equal(registry.get(id).erpTaskId, id);
    assert.equal(registry.get(id).origin, "ERP_IMPORT");
    assert.equal(canClientAccessTask(registry.get(id), SCOPE), false);
    assert.equal(registry.audit(id).at(-1).event, "REVIEW_ROLLBACK");
  }
  assert.equal(registry.audit("TASK-OLD").length, 3);
  assert.equal(registry.audit("TASK-NEW").length, 2);
  assert.equal(registry.rollbackReview(REVIEW.reviewId, {
    reviewedBy: REVIEW.reviewedBy, reason: "Repeated rollback",
  }).replayed, true);
  assert.throws(() => registry.importReviewedLegacy([
    { erpTaskId: "TASK-OLD" }, { erpTaskId: "TASK-NEW" },
  ], REVIEW), conflict);
});

test("rollback refuses to overwrite a later privacy decision and applies no partial reversal", t => {
  const { registry } = fixture(t);
  registry.importReviewedLegacy([{ erpTaskId: "TASK-A" }, { erpTaskId: "TASK-B" }], REVIEW);
  registry.record({
    erpTaskId: "TASK-B", origin: "LEGACY_REVIEWED", customerVisible: false,
  }, { ...CONTEXT, reason: "Separate later privacy decision" });
  assert.throws(() => registry.rollbackReview(REVIEW.reviewId, {
    reviewedBy: REVIEW.reviewedBy, reason: "Must not overwrite later work",
  }), conflict);
  assert.equal(registry.get("TASK-A").customerVisible, true);
  assert.equal(registry.get("TASK-B").customerVisible, false);
  assert.throws(() => registry.importReviewedLegacy([{ erpTaskId: "TASK-B" }], {
    reviewId: "review-new", reviewedBy: REVIEW.reviewedBy,
  }), conflict);
});

test("a second review of already-visible legacy rows does not own or revoke the first grant", t => {
  const { registry } = fixture(t);
  registry.importReviewedLegacy([{ erpTaskId: "TASK-A" }], REVIEW);
  const second = registry.importReviewedLegacy([{ erpTaskId: "TASK-A" }], {
    reviewId: "review-second", reviewedBy: REVIEW.reviewedBy,
  });
  assert.equal(second.changed, 0);
  registry.rollbackReview("review-second", {
    reviewedBy: REVIEW.reviewedBy, reason: "Rollback duplicate review only",
  });
  assert.equal(canClientAccessTask(registry.get("TASK-A"), SCOPE), true);
  assert.equal(registry.audit("TASK-A").length, 1);
});

test("registry restart preserves review identity, visibility and repeatable reconciliation", t => {
  const directory = mkdtempSync(join(tmpdir(), "support-work-item-restart-"));
  const path = join(directory, "fixture.sqlite");
  let db = new DatabaseSync(path);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  let registry = createWorkItemRegistry({ db, erpSite: SITE });
  registry.importReviewedLegacy([{ erpTaskId: "TASK-RESTART" }], REVIEW);
  const before = registry.get("TASK-RESTART");
  db.close();
  db = new DatabaseSync(path);
  registry = createWorkItemRegistry({ db, erpSite: SITE });
  assert.deepEqual(registry.get("TASK-RESTART"), before);
  assert.equal(registry.importReviewedLegacy([{ erpTaskId: "TASK-RESTART" }], REVIEW).replayed, true);
  assert.equal(registry.audit("TASK-RESTART").length, 1);
});

test("unsupported candidate schema versions fail closed without rewriting metadata", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE support_work_item_schema(singleton INTEGER PRIMARY KEY,version INTEGER NOT NULL); INSERT INTO support_work_item_schema VALUES(1,99)");
  assert.throws(() => createWorkItemRegistry({ db, erpSite: SITE }), error => error.status === 503);
  assert.equal(db.prepare("SELECT version FROM support_work_item_schema").get().version, 99);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='support_work_items'").get().n, 0);
});
