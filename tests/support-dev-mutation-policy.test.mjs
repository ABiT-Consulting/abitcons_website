import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createSupportDevMutationPolicy, createSupportDevMutationProvenance } from "../server/support-dev-mutation-policy.js";

const SITE = "https://native-scope.fixture.test", ACTOR = "actor@fixture.test", OTHER = "other@fixture.test";
const PROJECT = "PROJECT-DEV", COMPANY = "Fixture Company", TASK = "TASK-EXPLICIT";
const runtimeIdentity = { environment: "DEV", applicationId: "fixture-app", runtimeId: "fixture-runtime",
  sourceRevision: "a".repeat(40) };
const NOW = Date.UTC(2026, 11, 2, 12);
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const config = (patch = {}) => ({ version: 1, reviewed: true, reviewId: "fixture-scope-review",
  reviewedBy: "fixture-reviewer", expiresAt: new Date(NOW + 3600000).toISOString(),
  ...runtimeIdentity, erpSite: SITE, approvedActorUserIds: [ACTOR],
  approvedAssigneeUserIds: [ACTOR, OTHER], projects: [{ projectId: PROJECT, company: COMPANY }],
  existingTasks: [{ taskId: TASK, projectId: PROJECT, company: COMPANY }], ...patch });
function fixture(t, patch = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE support_internal_create_requests(erp_site TEXT,creator TEXT,request_id TEXT,payload_hash TEXT," +
    "payload_json TEXT,company TEXT,task_id TEXT,creation_status TEXT)");
  t.after(() => db.close());
  let now = NOW;
  const policy = createSupportDevMutationPolicy(config(patch), { runtimeIdentity, now: () => now });
  const mint = createSupportDevMutationProvenance({ db, erpSite: SITE, runtimeIdentity });
  const created = (taskId = "TASK-RUNTIME", creator = ACTOR) => {
    const payload = { requestId: "scope-internal-create-001", projectId: PROJECT, assignee: creator };
    db.prepare("INSERT INTO support_internal_create_requests VALUES(?,?,?,?,?,?,?,'CREATED')")
      .run(SITE, creator, payload.requestId, digest(payload), JSON.stringify(payload), COMPANY, taskId);
    return taskId;
  };
  const add = (taskId = TASK, patch = {}, bodyPatch = {}) => {
    const body = { args: { doctype: "Task", name: taskId, assign_to: [OTHER], notify: 0,
      description: "Synthetic scoped assignment", ...bodyPatch } };
    const provenance = mint({ operation: "ASSIGN_ADD", actorUserId: ACTOR, company: COMPANY,
      projectIds: [PROJECT], taskRefs: [{ taskId, projectId: PROJECT }], targetUserIds: [OTHER], body, ...patch });
    return { method: "POST", path: "/api/method/frappe.desk.form.assign_to.add", body, provenance };
  };
  return { db, policy, mint, created, add, advance: value => { now += value; } };
}
test("reviewed DEV policy permits exact internal create and explicitly declared Task assignment", t => {
  const f = fixture(t), body = { subject: "Synthetic internal work", description: "", project: PROJECT,
    status: "Open", priority: "Medium" };
  const provenance = f.mint({ operation: "INTERNAL_TASK_CREATE", actorUserId: ACTOR, company: COMPANY,
    projectIds: [PROJECT], taskRefs: [], targetUserIds: [ACTOR], requestId: "scope-create-001", body });
  assert.equal(f.policy.assertMutation({ method: "POST", path: "/api/resource/Task", body, provenance }).verified, true);
  assert.equal(f.policy.assertMutation(f.add()).verified, true);
  assert.equal(f.policy.summary.actors, 1);
  assert.equal(JSON.stringify(f.policy.summary).includes(ACTOR), false);
});
test("missing, unreviewed, expired, runtime-mismatched and malformed native scopes fail at construction", () => {
  const invalid = [undefined, config({ reviewed: false }), config({ expiresAt: new Date(NOW).toISOString() }),
    config({ sourceRevision: "b".repeat(40) }), config({ existingTasks: [{ taskId: TASK }] }),
    config({ projects: [{ projectId: PROJECT }] }), config({ approvedActorUserIds: [] }),
    config({ projects: [{ projectId: PROJECT, company: COMPANY }, { projectId: PROJECT, company: "Other" }] })];
  for (const value of invalid) assert.throws(() => createSupportDevMutationPolicy(value, { runtimeIdentity, now: () => NOW }),
    { code: "SUPPORT_DEV_NATIVE_SCOPE_UNVERIFIED" });
});
test("copied JSON and missing provenance cannot authorize old Comment notification upload or Task mutations", t => {
  const f = fixture(t), good = f.add();
  assert.throws(() => f.policy.assertMutation({ ...good, provenance: structuredClone(good.provenance) }),
    { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  for (const path of ["/api/resource/Comment", "/api/resource/Notification%20Log", "/api/method/upload_file", "/api/resource/Task"]) {
    assert.throws(() => f.policy.assertMutation({ method: "POST", path, body: {} }),
      { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  }
});
test("a minted proof cannot authorize another path, altered recipient or notification-enabled payload", t => {
  const f = fixture(t), good = f.add();
  assert.throws(() => f.policy.assertMutation({ ...good, path: "/api/resource/Comment" }),
    { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  assert.throws(() => f.policy.assertMutation({ ...good, body: { args: { ...good.body.args, assign_to: [ACTOR] } } }),
    { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  assert.throws(() => f.policy.assertMutation(f.add(TASK, {}, { notify: 1 })),
    { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
});
test("actor recipient related previous user and exact Project Company boundaries are enforced", t => {
  const f = fixture(t);
  for (const patch of [{ actorUserId: "outside@fixture.test" }, { company: "Unapproved Company" },
    { relatedUserIds: ["outside@fixture.test"] }]) {
    assert.throws(() => f.policy.assertMutation(f.add(TASK, patch)), { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  }
  assert.throws(() => f.policy.assertMutation(f.add(TASK, { targetUserIds: ["outside@fixture.test"] },
    { assign_to: ["outside@fixture.test"] })), { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
});
test("an unrelated existing Task in an approved Project remains denied", t => {
  const f = fixture(t);
  assert.throws(() => f.policy.assertMutation(f.add("TASK-UNRELATED")), { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
});
test("a real private internal creation receipt admits its Task and is revalidated before each dispatch", t => {
  const f = fixture(t, { existingTasks: [] }), taskId = f.created(), event = f.add(taskId);
  assert.equal(f.policy.assertMutation(event).verified, true);
  f.db.prepare("UPDATE support_internal_create_requests SET creation_status='UNCERTAIN' WHERE task_id=?").run(taskId);
  assert.throws(() => f.policy.assertMutation(event), { code: "SUPPORT_DEV_NATIVE_SCOPE_UNVERIFIED" });
});
test("corrupt or ambiguous private receipts cannot extend the allowed native Task set", t => {
  const f = fixture(t, { existingTasks: [] }), taskId = f.created();
  f.db.prepare("UPDATE support_internal_create_requests SET payload_hash='forged' WHERE task_id=?").run(taskId);
  assert.throws(() => f.add(taskId), { code: "SUPPORT_DEV_NATIVE_SCOPE_UNVERIFIED" });
  f.db.prepare("DELETE FROM support_internal_create_requests").run();
  f.created(taskId); f.created(taskId);
  assert.throws(() => f.add(taskId), { code: "SUPPORT_DEV_NATIVE_SCOPE_UNVERIFIED" });
});
test("Draft time validates every exact Task and refuses mixed unapproved or billable targets", t => {
  const f = fixture(t);
  const make = (taskId, patch = {}) => {
    const body = { doctype: "Timesheet", docstatus: 0, user: ACTOR, company: COMPANY, employee: null,
      time_logs: [{ task: taskId, project: PROJECT, activity_type: "Development", from_time: "2026-12-02 12:00:00",
        to_time: "2026-12-02 12:01:00", hours: 1 / 60, is_billable: 0, billable_hours: 0, description: "Synthetic time" }],
      ...patch };
    const proof = f.mint({ operation: "DRAFT_TIME_CREATE", actorUserId: ACTOR, company: COMPANY,
      projectIds: [PROJECT], taskRefs: [...new Map(body.time_logs.map(row => [row.task,
        { taskId: row.task, projectId: row.project }])).values()], targetUserIds: [ACTOR], body });
    return { method: "POST", path: "/api/resource/Timesheet", body, provenance: proof };
  };
  assert.equal(f.policy.assertMutation(make(TASK)).verified, true);
  assert.throws(() => f.policy.assertMutation(make("TASK-OTHER")), { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  assert.throws(() => f.policy.assertMutation(make(TASK, { user: OTHER })), { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  const rows = make(TASK).body.time_logs;
  assert.throws(() => f.policy.assertMutation(make(TASK, { time_logs: [...rows,
    { ...rows[0], task: "TASK-UNRELATED" }] })), { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  assert.throws(() => f.policy.assertMutation(make(TASK, { time_logs: [{ ...rows[0], is_billable: 1 }] })),
    { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
});
test("scope expiry and caller mutation cannot silently extend native authority", t => {
  const f = fixture(t), event = f.add();
  f.advance(3600000);
  assert.throws(() => f.policy.assertMutation(event), { code: "SUPPORT_DEV_NATIVE_SCOPE_UNVERIFIED" });
  const original = config(), policy = createSupportDevMutationPolicy(original, { runtimeIdentity, now: () => NOW });
  original.approvedActorUserIds.push("outside@fixture.test");
  assert.throws(() => policy.assertMutation(f.add(TASK, { actorUserId: "outside@fixture.test" })),
    { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
});

const STATUS_REQUEST = "8f2c7a52-9658-44b4-b37c-c5e37c8ba0c9";
const statusEvent = (f, { proofPatch = {}, bodyPatch = {}, intentPatch = {}, eventPatch = {} } = {}) => {
  const statusIntent = { status: "Completed", expectedStatus: "Working",
    expectedModified: "2026-12-05 12:14:32.123456", ...intentPatch };
  const body = { status: statusIntent.status, modified: statusIntent.expectedModified, ...bodyPatch };
  const method = "PUT", path = "/api/resource/Task/" + encodeURIComponent(TASK);
  const provenance = f.mint({ operation: "TASK_STATUS_UPDATE", actorUserId: ACTOR, company: COMPANY,
    projectIds: [PROJECT], taskRefs: [{ taskId: TASK, projectId: PROJECT }], targetUserIds: [ACTOR],
    relatedUserIds: [OTHER], requestId: STATUS_REQUEST, statusIntent, method, path, body, ...proofPatch });
  return { method, path, body, provenance, ...eventPatch };
};
test("Task status update requires an explicit operation review and exact frozen status/version intent", t => {
  const unapproved = fixture(t);
  assert.throws(() => unapproved.policy.assertMutation(statusEvent(unapproved)), { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  const approved = fixture(t, { allowedOperations: ["TASK_STATUS_UPDATE"] });
  const event = statusEvent(approved);
  assert.equal(approved.policy.assertMutation(event).operation, "TASK_STATUS_UPDATE");
  assert.equal(Object.isFrozen(event.provenance.statusIntent), true);
  assert.throws(() => { event.provenance.statusIntent.status = "Open"; }, TypeError);
  assert.equal(event.body.modified, "2026-12-05 12:14:32.123456");
  assert.deepEqual(unapproved.policy.summary.allowedOperations,
    ["INTERNAL_TASK_CREATE", "ASSIGN_ADD", "ASSIGN_REMOVE", "DRAFT_TIME_CREATE"]);
});
test("Task status provenance rejects altered native revision, payload, route, recipients and company", t => {
  const f = fixture(t, { allowedOperations: ["TASK_STATUS_UPDATE"] });
  for (const patch of [
    { bodyPatch: { status: "Open" } }, { bodyPatch: { modified: "2026-12-05 12:14:33.123456" } },
    { bodyPatch: { project: "OTHER" } }, { bodyPatch: { description: "tampered" } },
    { bodyPatch: { modified: undefined } }, { intentPatch: { expectedModified: "2026-12-05T12:14:32Z" } },
    { intentPatch: { status: " Completed" } }, { intentPatch: { expectedStatus: "" } },
    { proofPatch: { statusIntent: null } }, { proofPatch: { statusIntent: { status: "Completed", expectedStatus: "Working", expectedModified: "2026-12-05 12:14:32", extra: true } } },
    { proofPatch: { requestId: "not-a-uuid" } }, { proofPatch: { requestId: STATUS_REQUEST.toUpperCase() } },
    { proofPatch: { targetUserIds: [OTHER] } }, { proofPatch: { company: "OTHER-COMPANY" } },
    { proofPatch: { actorUserId: "outside@fixture.test" } },
    { proofPatch: { relatedUserIds: ["outside@fixture.test"] } },
    { eventPatch: { method: "PATCH" } }, { eventPatch: { path: "/api/resource/Task/OTHER" } },
    { eventPatch: { path: "/api/resource/Task/" + TASK + "?run_method=delete" } },
    { proofPatch: { taskRefs: [] } },
    { proofPatch: { projectIds: [PROJECT, "OTHER-PROJECT"] } },
  ]) assert.throws(() => f.policy.assertMutation(statusEvent(f, patch)),
    { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" }, JSON.stringify(patch));
  const event = statusEvent(f);
  assert.throws(() => f.policy.assertMutation({ ...event, provenance: structuredClone(event.provenance) }),
    { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
});
test("Task status cannot use collection POST or reference a Task outside reviewed DEV records", t => {
  const f = fixture(t, { allowedOperations: ["TASK_STATUS_UPDATE"] });
  const body = { status: "Working", modified: "2026-12-05 12:14:32" };
  const statusIntent = { status: "Working", expectedStatus: "Open", expectedModified: body.modified };
  for (const taskId of [TASK, "TASK-UNRELATED"]) {
    const method = taskId === TASK ? "POST" : "PUT";
    const path = taskId === TASK ? "/api/resource/Task/" : "/api/resource/Task/" + taskId;
    const provenance = f.mint({ operation: "TASK_STATUS_UPDATE", actorUserId: ACTOR, company: COMPANY,
      projectIds: [PROJECT], taskRefs: [{ taskId, projectId: PROJECT }], targetUserIds: [ACTOR],
      requestId: STATUS_REQUEST, method, path, statusIntent, body });
    assert.throws(() => f.policy.assertMutation({ method, path, body, provenance }),
      { code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" });
  }
});
