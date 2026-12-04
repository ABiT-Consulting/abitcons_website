import test from "node:test";
import assert from "node:assert/strict";
import { createSupportAssignmentCatalog, supportAssignmentRowsActionable, supportAssignmentScopeRevision, supportPersonalReadOptions } from "../server/support-assignment-catalog.js";
import { resolveSupportIdentity } from "../server/support-identity.js";

const SITE = "https://catalog-erp.test";
const USER = "assignee@catalog.test";
const OTHER = "assignee@other.test";
const principal = (erpUser = USER, admin = false) => resolveSupportIdentity({
  name: erpUser, enabled: 1, custom_support_portal_enabled: 1,
  custom_support_admin: admin ? 1 : 0, full_name: "Synthetic Assignee",
}, { expectedErpUser: erpUser, enrollment: { erpUser, accountKind: "Staff", enabled: true } });
const todo = (name, reference_name, options = {}) => ({
  name, reference_name, reference_type: "Task", allocated_to: USER, status: "Open", ...options,
});
const task = (name, project = "PROJECT-A", options = {}) => ({
  name, project, subject: "Synthetic " + name, description: "Synthetic work description.",
  status: "Open", priority: "High", exp_end_date: "2026-12-10", modified: "2026-12-02 09:00:00", ...options,
});
const project = (name, options = {}) => ({
  name, project_name: "Synthetic " + name, company: "Fixture Company",
  status: "Open", is_active: "Yes", ...options,
});
function fixture(options = {}) {
  const data = {
    ToDo: options.assignments || [
      todo("TODO-OWN", "TASK-A"), todo("TODO-DUPLICATE", "TASK-A"),
      todo("TODO-FOREIGN", "TASK-FOREIGN", { allocated_to: OTHER }),
      todo("TODO-PROJECT", "PROJECT-B", { reference_type: "Project" }),
    ],
    Task: options.tasks || [task("TASK-A"), task("TASK-FOREIGN", "PROJECT-B")],
    Project: options.projects || [project("PROJECT-A"), project("PROJECT-B")],
  };
  const state = { now: 1000, outage: false, intercept: null, calls: [] };
  const workItems = new Map(data.Task.map(row => [row.name, {
    erpSite: SITE, erpTaskId: row.name, origin: "ERP_IMPORT", customerVisible: false,
  }]));
  const applications = new Map(data.Project.map(row => ["app-" + row.name, {
    id: "app-" + row.name, erpSite: SITE, code: "FIXTURE_" + row.name.replaceAll("-", "_"),
    name: "Synthetic application " + row.name, category: "WEB", owner: USER,
    company: row.company, projectIds: [row.name], state: "ACTIVE", revision: 1, isSystem: false,
  }]));
  const primaries = new Map(data.Task.filter(row => row.project).map(row => [row.name, {
    erpSite: SITE, erpTaskId: row.name, projectId: row.project,
    company: data.Project.find(value => value.name === row.project)?.company || "Fixture Company",
    applicationId: "app-" + row.project, origin: "ERP_IMPORT", revision: 1,
  }]));
  const listPage = async (doctype, query) => {
    assert.ok(["ToDo", "Task", "Project"].includes(doctype), "No unrelated provider reads");
    state.calls.push({ doctype, ...structuredClone(query) });
    if (state.outage) throw Object.assign(new Error("PRIVATE upstream details must not be returned"), { status: 503 });
    let rows = (data[doctype] || []).filter(row => query.filters.every(([field, operator, value]) =>
      operator === "=" ? row[field] === value : operator === "in" ? value.includes(row[field]) : false));
    rows = rows.sort((a, b) => a.name.localeCompare(b.name)).slice(query.start, query.start + query.limit);
    if (state.intercept) {
      const replacement = await state.intercept(doctype, query, structuredClone(rows));
      if (replacement !== undefined) return replacement;
    }
    return structuredClone(rows);
  };
  const catalog = createSupportAssignmentCatalog({ erpSite: SITE, listPage,
    getWorkItem: id => workItems.get(id), getPrimary: id => primaries.get(id),
    getApplication: id => applications.get(id), now: () => state.now,
    pageSize: 2, maxPages: 100, ...options.config });
  return { catalog, data, state, workItems, applications, primaries, listPage };
}
const fresh = (catalog, identity = principal()) => catalog.read(identity, { fresh: true, allowStale: false });
const defer = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test("personal catalog follows every native page and deduplicates tasks without hiding required fields", async () => {
  const ids = Array.from({ length: 9 }, (_, i) => "TASK-" + String(i).padStart(2, "0"));
  const f = fixture({ assignments: [
    ...ids.map((id, i) => todo("TODO-" + String(i).padStart(2, "0"), id)),
    todo("TODO-DUP", ids[0]), todo("TODO-OTHER", "TASK-OTHER", { allocated_to: OTHER }),
  ], tasks: ids.map((id, i) => task(id, i % 2 ? "PROJECT-B" : "PROJECT-A")) });
  f.workItems.get(ids[0]).origin = "INTERNAL";
  f.primaries.get(ids[0]).origin = "INTERNAL";
  const value = await fresh(f.catalog);
  assert.equal(value.status, "complete");
  assert.equal(value.readOnly, false);
  assert.deepEqual(value.tasks.map(row => row.id), ids);
  assert.equal(value.counts.assignedTasks, 9);
  assert.equal(value.counts.availableTasks, 9);
  assert.ok(f.state.calls.some(call => call.doctype === "ToDo" && call.start >= 4));
  assert.ok(f.state.calls.some(call => call.doctype === "Task" && call.start >= 4));
  const first = value.tasks[0];
  assert.equal(first.title, "Synthetic TASK-00");
  assert.equal(first.projectName, "Synthetic PROJECT-A");
  assert.equal(first.application.name, "Synthetic application PROJECT-A");
  assert.equal(first.source, "INTERNAL");
  assert.equal(first.status, "Open");
  assert.equal(first.priority, "High");
  assert.equal(first.dueDate, "2026-12-10");
  assert.equal(first.ownTimeSeconds, null);
  assert.equal(first.ownTimeStatus, "unavailable");
  assert.equal(first.canStart, true);
  assert.equal(Object.isFrozen(value.tasks), true);
  assert.throws(() => { first.application.name = "Changed"; }, TypeError);
});

test("Admin personal work stays exact-user scoped and project metadata never grants another task", async () => {
  const f = fixture({ assignments: [
    todo("TODO-A", "TASK-A"),
    todo("TODO-OTHER", "TASK-FOREIGN", { allocated_to: OTHER }),
    todo("TODO-CLOSED", "TASK-CLOSED", { status: "Closed" }),
    todo("TODO-CANCELLED", "TASK-CANCELLED", { status: "Cancelled" }),
    todo("TODO-PROJECT", "PROJECT-B", { reference_type: "Project" }),
  ], tasks: [task("TASK-A"), task("TASK-FOREIGN"), task("TASK-CLOSED"), task("TASK-CANCELLED"),
    task("TASK-JSON-ONLY", "PROJECT-A", { _assign: JSON.stringify([USER]) })],
  projects: [project("PROJECT-A"), project("PROJECT-B"),
    project("PROJECT-JSON-ONLY", { _assign: JSON.stringify([USER]) })] });
  const admin = await fresh(f.catalog, principal(USER, true));
  assert.deepEqual(admin.tasks.map(row => row.id), ["TASK-A"]);
  assert.deepEqual(admin.projects.map(row => row.id), ["PROJECT-A", "PROJECT-B"]);
  assert.equal(admin.projects.find(row => row.id === "PROJECT-B").directlyAssigned, true);
  assert.equal(admin.projects.find(row => row.id === "PROJECT-B").canCreate, true);
  const other = await fresh(f.catalog, principal(OTHER, true));
  assert.deepEqual(other.tasks.map(row => row.id), ["TASK-FOREIGN"]);
  assert.notEqual(admin.revision, other.revision);
});

test("Client, noncanonical, conflicting role and foreign-site identities are rejected before provider reads", async () => {
  const f = fixture();
  const client = resolveSupportIdentity({ name: USER, enabled: 1, custom_support_portal_enabled: 1,
    custom_support_customer: "Synthetic Customer" }, { expectedErpUser: USER });
  for (const invalid of [
    client, { ...principal(), erpUser: " " + USER }, { ...principal(), erpUser: "Guest" },
    { ...principal(), roles: ["Assignee", "Team Lead"] },
    { ...principal(), roles: ["Assignee", "Admin"] },
    { ...principal(), erpSite: "https://foreign-erp.test" },
    { ...principal(), erpSite: "invalid-site" },
  ]) await assert.rejects(() => fresh(f.catalog, invalid), error => error.status === 403);
  assert.equal(f.state.calls.length, 0);
});

test("fresh partial catalog preserves verified work while unavailable and unlinked references stay scoped", async () => {
  const f = fixture({ assignments: [
    todo("TODO-A", "TASK-A"), todo("TODO-MISSING", "TASK-MISSING"),
    todo("TODO-PROJECT", "PROJECT-MISSING", { reference_type: "Project" }),
    todo("TODO-UNLINKED", "TASK-UNLINKED"), todo("TODO-PROJECT-DENIED", "TASK-PROJECT-DENIED"),
  ], tasks: [task("TASK-A"), task("TASK-UNLINKED", ""),
    task("TASK-PROJECT-DENIED", "PROJECT-MISSING")] });
  const value = await fresh(f.catalog);
  assert.equal(value.status, "partial");
  assert.equal(value.complete, false);
  assert.equal(value.freshness, "fresh");
  assert.equal(value.readOnly, false);
  assert.equal(supportAssignmentRowsActionable(value), true);
  assert.deepEqual(value.missingTaskIds, ["TASK-MISSING"]);
  assert.deepEqual(value.missingProjectIds, ["PROJECT-MISSING"]);
  assert.deepEqual(value.unlinkedTaskIds, ["TASK-UNLINKED"]);
  assert.equal(value.counts.assignedTasks, 4);
  assert.equal(value.counts.readableTasks, 3);
  assert.equal(value.counts.availableTasks, 1);
  assert.deepEqual(value.errors, []);
  assert.deepEqual(value.notices.map(({ code, count, severity, scope }) => ({ code, count, severity, scope })), [
    { code: "ASSIGNED_TASKS_UNAVAILABLE", count: 1, severity: "warning", scope: "TASKS" },
    { code: "ASSIGNED_PROJECTS_UNAVAILABLE", count: 1, severity: "warning", scope: "PROJECTS" },
    { code: "TASKS_WITHOUT_PROJECT", count: 1, severity: "warning", scope: "TASKS" },
  ]);
  assert.doesNotMatch(JSON.stringify(value.notices), /deleted|not exist/i,
    "A filtered read does not establish deletion or nonexistence");
  assert.equal(value.tasks.find(row => row.id === "TASK-A").canStart, true);
  assert.equal(value.tasks.find(row => row.id === "TASK-A").available, true);
  assert.equal(value.tasks.some(row => row.id === "TASK-MISSING"), false);
  for (const id of ["TASK-UNLINKED", "TASK-PROJECT-DENIED"]) {
    const row = value.tasks.find(task => task.id === id);
    assert.equal(row.canStart, false);
    assert.equal(row.available, false);
    assert.ok(row.unavailableReason);
  }
  assert.equal(value.projects.find(row => row.id === "PROJECT-A").canCreate, true);
  assert.equal(value.projects.some(row => row.id === "PROJECT-MISSING"), false);
  assert.ok(Object.isFrozen(value.notices));
});

test("partial application review affects only the corresponding verified task", async () => {
  const f = fixture({ assignments: [todo("TODO-A", "TASK-A"), todo("TODO-B", "TASK-B"),
    todo("TODO-C", "TASK-C")],
  tasks: [task("TASK-A"), task("TASK-B", "PROJECT-B"), task("TASK-C", "PROJECT-C")],
  projects: [project("PROJECT-A"), project("PROJECT-B"), project("PROJECT-C")] });
  f.applications.delete("app-PROJECT-B");
  f.primaries.get("TASK-C").company = "Changed Company";
  const value = await fresh(f.catalog);
  assert.equal(value.status, "partial");
  assert.equal(value.readOnly, false);
  assert.deepEqual(value.errors, []);
  assert.deepEqual(new Set(value.notices.map(row => row.code)),
    new Set(["APPLICATION_UNAVAILABLE", "APPLICATION_SCOPE_REVIEW"]));
  assert.equal(value.tasks.find(row => row.id === "TASK-A").canStart, true);
  assert.equal(value.tasks.find(row => row.id === "TASK-B").canStart, false);
  assert.equal(value.tasks.find(row => row.id === "TASK-C").canStart, false);
  assert.equal(value.tasks.find(row => row.id === "TASK-C").applicationStatus, "scope_changed");
});

test("completed task with an open ToDo stays readable without becoming an unavailable-reference warning", async () => {
  const f = fixture({ assignments: [todo("TODO-A", "TASK-A"), todo("TODO-DONE", "TASK-DONE")],
    tasks: [task("TASK-A"), task("TASK-DONE", "PROJECT-A", { status: "Completed" })] });
  const value = await fresh(f.catalog);
  assert.equal(value.status, "complete");
  assert.deepEqual(value.notices, []);
  assert.equal(value.tasks.find(row => row.id === "TASK-DONE").available, true);
  assert.equal(value.tasks.find(row => row.id === "TASK-DONE").canStart, false);
  assert.equal(value.tasks.find(row => row.id === "TASK-A").canStart, true);
});

test("cached or failed-refresh partial catalogs never retain action eligibility", async () => {
  const f = fixture({ assignments: [todo("TODO-A", "TASK-A"), todo("TODO-MISSING", "TASK-MISSING")] });
  const original = await fresh(f.catalog);
  assert.equal(original.status, "partial");
  assert.equal(supportAssignmentRowsActionable(original), true);
  for (const malformed of [
    { ...original, complete: true }, { ...original, status: "complete" },
    { ...original, complete: undefined }, { ...original, complete: 0 },
  ]) assert.equal(supportAssignmentRowsActionable(malformed), false,
    "Only an explicit matching status/completeness contract may enable verified rows");
  const cached = await f.catalog.read(principal(), { fresh: false });
  assert.equal(cached.status, "partial");
  assert.equal(cached.freshness, "cached");
  assert.equal(supportAssignmentRowsActionable(cached), false);
  assert.ok(cached.tasks.every(row => !row.canStart));
  assert.ok(cached.projects.every(row => !row.canCreate));
  f.state.outage = true;
  const stale = await f.catalog.read(principal(), { fresh: true, allowStale: true });
  assert.equal(stale.status, "incomplete");
  assert.equal(stale.freshness, "stale");
  assert.equal(stale.readOnly, true);
  assert.equal(supportAssignmentRowsActionable(stale), false);
  assert.ok(stale.errors.length);
  const strict = await fresh(f.catalog);
  assert.equal(strict.status, "error");
  assert.equal(strict.counts.assignedTasks, null);
  assert.deepEqual(strict.tasks, []);
  assert.equal(supportAssignmentRowsActionable(strict), false);
});

test("a verified empty catalog is distinguishable from an unavailable upstream and never leaks provider errors", async () => {
  const f = fixture({ assignments: [] });
  const empty = await fresh(f.catalog);
  assert.equal(empty.status, "complete");
  assert.equal(empty.counts.assignedTasks, 0);
  assert.deepEqual(empty.tasks, []);
  f.state.outage = true;
  const failed = await fresh(f.catalog);
  assert.equal(failed.status, "error");
  assert.equal(failed.readOnly, true);
  assert.equal(failed.counts.assignedTasks, null);
  assert.equal(failed.revision, null);
  assert.deepEqual(failed.tasks, []);
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE/);
});

test("a later paging failure never labels a partial or old task set as complete", async () => {
  const f = fixture({ assignments: [
    todo("TODO-1", "TASK-A"), todo("TODO-2", "TASK-B"), todo("TODO-3", "TASK-C"),
  ], tasks: [task("TASK-A"), task("TASK-B"), task("TASK-C")] });
  assert.equal((await fresh(f.catalog)).tasks.length, 3);
  f.state.intercept = (doctype, query) => {
    if (doctype === "ToDo" && query.start >= 2) throw Object.assign(new Error("Disconnected"), { status: 503 });
  };
  const value = await fresh(f.catalog);
  assert.equal(value.status, "error");
  assert.deepEqual(value.tasks, []);
  assert.equal(value.readOnly, true);
  assert.equal(value.counts.assignedTasks, null);
});

test("explicit cached/stale views disable every action and a strict concurrent caller never receives stale rows", async () => {
  const f = fixture();
  const original = await fresh(f.catalog);
  const cached = await f.catalog.read(principal(), { fresh: false });
  assert.equal(cached.revision, original.revision);
  assert.equal(cached.freshness, "cached");
  assert.ok(cached.tasks.every(row => !row.canStart));
  assert.ok(cached.projects.every(row => !row.canCreate));
  const entered = defer(), release = defer();
  f.state.intercept = async doctype => {
    if (doctype === "ToDo") {
      entered.resolve();
      await release.promise;
      throw Object.assign(new Error("Upstream unavailable"), { status: 503 });
    }
  };
  const permissive = f.catalog.read(principal(), { fresh: true, allowStale: true });
  await entered.promise;
  const strict = fresh(f.catalog);
  release.resolve();
  const [stale, denied] = await Promise.all([permissive, strict]);
  assert.equal(stale.freshness, "stale");
  assert.equal(stale.status, "incomplete");
  assert.equal(stale.readOnly, true);
  assert.equal(stale.tasks[0].canStart, false);
  assert.equal(denied.status, "error");
  assert.deepEqual(denied.tasks, []);
  f.state.now += 900001;
  const expired = await f.catalog.read(principal(), { allowStale: true });
  assert.equal(expired.status, "error");
  assert.deepEqual(expired.tasks, []);
});

test("fresh refresh removes revoked assignments while the same-project foreign assignment never substitutes", async () => {
  const f = fixture();
  const before = await fresh(f.catalog);
  for (const row of f.data.ToDo) if (row.reference_name === "TASK-A") row.status = "Closed";
  const after = await fresh(f.catalog);
  assert.equal(after.status, "complete");
  assert.deepEqual(after.tasks, []);
  assert.notEqual(after.revision, before.revision);
  assert.deepEqual(after.projects.map(row => row.id), ["PROJECT-B"]);
  assert.equal(after.projects[0].directlyAssigned, true);
});

test("revision is stable across unchanged reads and changes with authoritative assignment/application data", async () => {
  const f = fixture();
  const first = await fresh(f.catalog);
  f.state.now += 1000;
  assert.equal((await fresh(f.catalog)).revision, first.revision);
  f.applications.get("app-PROJECT-A").name = "Reviewed renamed application";
  f.applications.get("app-PROJECT-A").revision = 2;
  const changed = await fresh(f.catalog);
  assert.notEqual(changed.revision, first.revision);
  assert.equal(changed.tasks[0].application.name, "Reviewed renamed application");
  f.primaries.get("TASK-A").revision = 2;
  assert.notEqual((await fresh(f.catalog)).revision, changed.revision);
  const otherSite = createSupportAssignmentCatalog({ erpSite: "https://different-catalog.test",
    listPage: async () => [], now: () => 1000 });
  const emptyLocal = fixture({ assignments: [] });
  assert.notEqual((await fresh(emptyLocal.catalog)).revision, (await fresh(otherSite)).revision);
});

test("invalidation during a pending lookup cannot repopulate an actionable stale snapshot", async () => {
  const f = fixture();
  const entered = defer(), release = defer();
  let held = false;
  f.state.intercept = async doctype => {
    if (doctype === "Task" && !held) {
      held = true;
      entered.resolve();
      await release.promise;
    }
  };
  const pending = fresh(f.catalog);
  await entered.promise;
  f.catalog.invalidate(USER);
  release.resolve();
  const invalidated = await pending;
  assert.equal(invalidated.status, "error");
  assert.deepEqual(invalidated.tasks, []);
  f.state.intercept = null;
  for (const row of f.data.ToDo) if (row.reference_name === "TASK-A") row.status = "Closed";
  assert.deepEqual((await fresh(f.catalog)).tasks, []);
});

test("own-time values require exact protected scope, preserve verified zero and never invent missing totals", async () => {
  const f = fixture({ assignments: [todo("TODO-A", "TASK-A"), todo("TODO-B", "TASK-B")],
    tasks: [task("TASK-A"), task("TASK-B")],
    config: { readOwnTime: async input => {
      assert.equal(input.erpSite, SITE);
      assert.equal(input.erpUser, USER);
      return { erpSite: SITE, erpUser: USER, entries: [{ erpTaskId: "TASK-A", seconds: 0 }] };
    } } });
  const value = await fresh(f.catalog);
  assert.equal(value.tasks[0].ownTimeSeconds, 0);
  assert.equal(value.tasks[0].ownTimeStatus, "verified");
  assert.equal(value.tasks[1].ownTimeSeconds, null);
  assert.equal(value.tasks[1].ownTimeStatus, "unavailable");
  for (const invalid of [
    { erpSite: SITE, erpUser: OTHER, entries: [{ erpTaskId: "TASK-A", seconds: 500 }] },
    { erpSite: "https://other.test", erpUser: USER, entries: [{ erpTaskId: "TASK-A", seconds: 500 }] },
    { erpSite: SITE, erpUser: USER, entries: [{ erpTaskId: "TASK-A", seconds: -1 }] },
    { erpSite: SITE, erpUser: USER, entries: [{ erpTaskId: "TASK-FOREIGN", seconds: 500 }] },
    { erpSite: SITE, erpUser: USER, entries: [
      { erpTaskId: "TASK-A", seconds: 500 }, { erpTaskId: "TASK-A", seconds: 600 }] },
  ]) {
    const bad = fixture({ config: { readOwnTime: async () => invalid } });
    const result = await fresh(bad.catalog);
    assert.equal(result.tasks[0].ownTimeSeconds, null);
    assert.equal(result.tasks[0].ownTimeStatus, "unavailable");
    assert.equal(result.ownTimeStatus, "unavailable");
  }
});

test("unmapped, archived, removed-project and Internal-Unclassified applications never enable Start", async () => {
  const f = fixture();
  f.primaries.delete("TASK-A");
  let value = await fresh(f.catalog);
  assert.equal(value.tasks[0].application, null);
  assert.equal(value.tasks[0].applicationStatus, "unmapped");
  assert.equal(value.tasks[0].canStart, false);
  f.primaries.set("TASK-A", { erpSite: SITE, erpTaskId: "TASK-A", projectId: "PROJECT-A",
    company: "Fixture Company", applicationId: "app-PROJECT-A", origin: "ERP_IMPORT" });
  const app = f.applications.get("app-PROJECT-A");
  app.state = "ARCHIVED";
  value = await fresh(f.catalog);
  assert.equal(value.tasks[0].applicationStatus, "ineligible");
  assert.equal(value.tasks[0].canStart, false);
  app.state = "ACTIVE";
  app.projectIds = ["PROJECT-B"];
  assert.equal((await fresh(f.catalog)).tasks[0].canStart, false);
  app.projectIds = ["PROJECT-A"];
  app.isSystem = true;
  f.workItems.get("TASK-A").origin = "INTERNAL";
  f.primaries.get("TASK-A").origin = "INTERNAL";
  assert.equal((await fresh(f.catalog)).tasks[0].canStart, false);
  app.isSystem = false;
  f.data.Task.find(row => row.name === "TASK-A").status = "Pending Review";
  value = await fresh(f.catalog);
  assert.equal(value.tasks[0].canStart, false);
  assert.match(value.tasks[0].unavailableReason, /approval is pending/);
  f.data.Task.find(row => row.name === "TASK-A").status = "Open";
  f.data.Project.find(row => row.name === "PROJECT-A").status = "Hold";
  value = await fresh(f.catalog);
  assert.equal(value.tasks[0].canStart, false);
  assert.equal(value.projects.find(row => row.id === "PROJECT-A").canCreate, false);
});

test("malformed, repeated and safety-limited paging produce explicit errors instead of silent truncation", async () => {
  for (const scenario of ["malformed", "repeated", "limit"]) {
    const f = fixture({ config: { maxPages: scenario === "limit" ? 1 : 5 } });
    f.state.intercept = (doctype, query, rows) => {
      if (doctype !== "ToDo") return;
      if (scenario === "malformed") return { data: rows };
      if (scenario === "repeated") return [todo("SAME-1", "TASK-A"), todo("SAME-2", "TASK-A")];
      if (scenario === "limit") return [todo("LIMIT-1", "TASK-A"), todo("LIMIT-2", "TASK-A")];
    };
    const value = await fresh(f.catalog);
    assert.equal(value.status, "error", scenario);
    assert.deepEqual(value.tasks, [], scenario);
    assert.equal(value.readOnly, true);
    assert.ok(value.errors.length);
  }
});

test("long Unicode task IDs are fetched completely through byte-bounded request batches", async () => {
  const ids = Array.from({ length: 22 }, (_, i) => "TASK-" + i + "-" + "آ".repeat(75));
  const f = fixture({ assignments: ids.map((id, i) => todo("TODO-" + String(i).padStart(2, "0"), id)),
    tasks: ids.map(id => task(id)), config: { pageSize: 10 } });
  const value = await fresh(f.catalog);
  assert.equal(value.status, "complete");
  assert.deepEqual(new Set(value.tasks.map(row => row.id)), new Set(ids));
  const taskCalls = f.state.calls.filter(call => call.doctype === "Task");
  assert.ok(taskCalls.length > 1);
  for (const call of taskCalls) {
    const query = new URLSearchParams({ fields: JSON.stringify(call.fields),
      filters: JSON.stringify(call.filters), order_by: call.orderBy,
      limit_start: String(call.start), limit_page_length: String(call.limit) });
    assert.ok(Buffer.byteLength("/api/resource/Task?" + query, "utf8") < 3500);
  }
});

test("provider filter drift cannot expose foreign task rows and mismatched local attribution fails closed", async () => {
  const f = fixture({ config: { pageSize: 10 } });
  f.state.intercept = (doctype, query, rows) => doctype === "Task" && query.start === 0
    ? [...rows, task("TASK-UNREQUESTED", "PROJECT-B")] : undefined;
  const value = await fresh(f.catalog);
  assert.deepEqual(value.tasks.map(row => row.id), ["TASK-A"]);
  f.workItems.set("TASK-A", { erpSite: "https://foreign.test", erpTaskId: "TASK-A", origin: "INTERNAL" });
  const bad = await fresh(f.catalog);
  assert.equal(bad.status, "error");
  assert.deepEqual(bad.tasks, []);
  assert.equal(bad.readOnly, true);
});

test("provider authorization failure never falls back to a prior cached task list", async () => {
  const f = fixture();
  await fresh(f.catalog);
  f.state.intercept = () => { throw Object.assign(new Error("Read forbidden"), { status: 403 }); };
  await assert.rejects(() => f.catalog.read(principal(), { allowStale: true }),
    error => error.status === 403);
  f.state.intercept = null;
  f.data.ToDo = [];
  assert.deepEqual((await f.catalog.read(principal(), { fresh: false })).tasks, []);
});


test("sole eligible application preview enables only verified task rows without creating mappings", async () => {
  const seen = [];
  const f = fixture({ config: { resolveTimeApplication(scope) {
    seen.push(scope);
    return { erpSite: SITE, ...scope, applicationId: "app-PROJECT-A", revision: 0 };
  } } });
  f.primaries.delete("TASK-A");
  const value = await fresh(f.catalog);
  const row = value.tasks.find(item => item.id === "TASK-A");
  assert.equal(row.canStart, true);
  assert.equal(row.application.id, "app-PROJECT-A");
  assert.equal(f.primaries.has("TASK-A"), false, "Reading My Tasks never persists a primary mapping");
  assert.deepEqual(seen, [{ erpTaskId: "TASK-A", origin: "ERP_IMPORT",
    company: "Fixture Company", projectId: "PROJECT-A" }]);
  f.primaries.set("TASK-A", { erpSite: SITE, erpTaskId: "TASK-A", origin: "ERP_IMPORT",
    company: "Fixture Company", projectId: "PROJECT-A", applicationId: "app-PROJECT-A", revision: 1 });
  await fresh(f.catalog);
  assert.equal(seen.length, 1, "An existing primary remains authoritative");
});

test("an unavailable project never invokes the application default resolver or enables Start", async () => {
  let calls = 0;
  const f = fixture({ projects: [project("PROJECT-B")], config: {
    resolveTimeApplication() { calls++; throw new Error("Unverified scope must never reach application resolution"); },
  } });
  f.primaries.delete("TASK-A");
  const value = await fresh(f.catalog);
  assert.equal(value.status, "partial");
  assert.equal(value.tasks.find(item => item.id === "TASK-A").canStart, false);
  assert.equal(calls, 0);
  assert.equal(f.primaries.has("TASK-A"), false);
});


test("task eligibility options omit historical totals without weakening assignments or poisoning the full catalog", async () => {
  let totals = 0;
  const f = fixture({config:{readOwnTime: async input => {
    totals++; return {erpSite:SITE,erpUser:input.erpUser,
      entries:input.taskIds.map(erpTaskId=>({erpTaskId,seconds:60}))};
  }}});
  const options = await f.catalog.read(principal(), {fresh:true,allowStale:false,includeOwnTime:false});
  assert.equal(totals, 0); assert.equal(options.readOnly, false);
  assert.equal(options.tasks[0].canStart, true); assert.equal(options.tasks[0].ownTimeSeconds, null);
  const full = await fresh(f.catalog);
  assert.equal(totals, 1); assert.equal(full.tasks[0].ownTimeSeconds, 60);
  f.data.ToDo = [];
  const refreshed = await f.catalog.read(principal(), {fresh:true,allowStale:false,includeOwnTime:false});
  assert.equal(refreshed.tasks.length, 0); assert.equal(totals, 1);
});

test("fast and full catalog scopes match across read timestamps but include native assignment and application revisions", async () => {
  const f=fixture({config:{readOwnTime:async scope=>({erpSite:SITE,erpUser:USER,
    entries:scope.taskIds.map(erpTaskId=>({erpTaskId,seconds:60}))})}});
  const fast=await f.catalog.read(principal(),{fresh:true,allowStale:false,includeOwnTime:false});
  f.state.now+=60000;
  const full=await fresh(f.catalog);
  assert.equal(fast.assignmentScopeRevision,full.assignmentScopeRevision);
  assert.notEqual(fast.revision,full.revision);
  assert.equal(fast.tasks[0].ownTimeSeconds,null);assert.equal(full.tasks[0].ownTimeSeconds,60);
  f.data.ToDo[0].name="TODO-REPLACED";
  const reassigned=await f.catalog.read(principal(),{fresh:true,allowStale:false,includeOwnTime:false});
  assert.notEqual(reassigned.assignmentScopeRevision,fast.assignmentScopeRevision);
  f.applications.get("app-PROJECT-A").revision++;
  const revised=await f.catalog.read(principal(),{fresh:true,allowStale:false,includeOwnTime:false});
  assert.notEqual(revised.assignmentScopeRevision,reassigned.assignmentScopeRevision);
});

test("presentation scope excludes only volatile read metadata and retains nested application revision", () => {
  const base={tasks:[{id:"T",canStart:true,application:{id:"A",revision:1},ownTimeSeconds:null,ownTimeStatus:"unavailable"}],
    verifiedAt:1,fetchedAt:2,generatedAt:3,revision:"fast",ownTimeStatus:"unavailable"};
  const full={...base,verifiedAt:4,fetchedAt:5,generatedAt:6,revision:"full",ownTimeStatus:"verified",
    tasks:[{...base.tasks[0],ownTimeSeconds:60,ownTimeStatus:"verified"}]};
  assert.equal(supportAssignmentScopeRevision(base),supportAssignmentScopeRevision(full));
  assert.notEqual(supportAssignmentScopeRevision(base),supportAssignmentScopeRevision({...full,
    tasks:[{...full.tasks[0],application:{id:"A",revision:2}}]}));
  assert.notEqual(supportAssignmentScopeRevision(base),supportAssignmentScopeRevision({...base,
    tasks:[{...base.tasks[0],canStart:false}]}));
});

test("only the explicit personal-time read option selects fast or supplemental mode", () => {
  for(const [query,expected] of [["",true],["?include_time=0",false],["?include_time=1",true]])
    assert.deepEqual(supportPersonalReadOptions(new URL("https://fixture.test/api/support/my-tasks"+query)),{includeOwnTime:expected});
  for(const query of ["?include_time=false","?include_time=","?include_time=0&include_time=1","?include_time=0&q=x"])
    assert.throws(()=>supportPersonalReadOptions(new URL("https://fixture.test/api/support/my-tasks"+query)),{status:422});
});
