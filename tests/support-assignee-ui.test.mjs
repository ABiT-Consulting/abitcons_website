import test from "node:test";
import assert from "node:assert/strict";
import {
  supportAssigneeModel, renderSupportAssigneeDashboard, renderSupportAssigneeReports,
  patchSupportAssigneeTime,
} from "../src/support-assignee-ui.js";

const identity = {
  accountKind: "Staff", roles: ["Assignee"], capabilities: ["staff:tasks:read", "staff:time:record"],
  erpUser: "worker@example.test", erpSite: "https://erp.example.test",
};
const user = { name: "Test Assignee", login: "worker" };
const now = new Date("2026-12-04T12:00:00Z");
const task = (id, overrides = {}) => ({
  id, erpTaskId: id, title: "Assigned " + id, assignedTo: identity.erpUser,
  projectId: "PROJECT-1", projectName: "My first project", status: "Open", priority: "Medium",
  dueDate: "2026-12-04", available: true, ownTimeSeconds: 0, ownTimeStatus: "verified", ...overrides,
});
const personal = (tasks = [], overrides = {}) => ({
  ...identity,
  tasks: [{ id: "UNRELATED-TASK", title: "Not a personal catalog task" }],
  projects: [{ id: "UNRELATED-PROJECT", title: "Unrelated company project", openTasks: 999, progress: 100 }],
  catalog: {
    schemaVersion: "support-personal-catalog-v1", erpUser: identity.erpUser, erpSite: identity.erpSite,
    status: "complete", complete: true, freshness: "fresh", readOnly: false, verifiedAt: 1796385600000,
    tasks, projects: [{ id: "DIRECT-PROJECT", name: "Direct project with no own task" }],
    counts: { assignedTasks: tasks.length }, missingTaskIds: [], missingProjectIds: [],
    ...overrides,
  },
});
const fixture = () => personal([
  task("TASK-OPEN", { priority: "High", dueDate: "2026-12-03", ownTimeSeconds: 3600 }),
  task("TASK-WORKING", { status: "Working", ownTimeSeconds: 1800 }),
  task("TASK-DONE", { projectId: "PROJECT-2", projectName: "My second project", status: "Completed", dueDate: "2026-11-01", ownTimeSeconds: 600 }),
  task("TASK-CANCELLED", { status: "Cancelled", dueDate: "2026-11-01", ownTimeSeconds: 0 }),
]);

test("Assignee dashboard derives only current personal catalog tasks, not project or overview aggregates", () => {
  const value = fixture();
  const model = supportAssigneeModel(value, { identity, now });
  assert.equal(model.valid, true);
  assert.deepEqual(model.counts, { assigned: 4, outstanding: 2, overdue: 1, dueToday: 1, completed: 1, cancelled: 1, projects: 2 });
  assert.equal(model.time.seconds, 6000);
  assert.equal(model.projects.length, 2);
  assert.deepEqual(model.attention.map(row => row.id), ["TASK-OPEN", "TASK-WORKING"]);
  const html = renderSupportAssigneeDashboard(value, user, { identity, now, filters: { status: "Completed" } });
  assert.match(html, /data-assignee-metric="outstanding">2<\/strong>/);
  assert.match(html, /data-assignee-metric="completed">1<\/strong>/);
  assert.match(html, /Within current assignments/);
  assert.doesNotMatch(html, /UNRELATED|DIRECT-PROJECT|999|100%|data-admin-|data-support-assign-task/);
  assert.match(html, /data-assignee-go="task-reports"/);
  assert.match(html, /data-assignee-go="reports"/);
});

test("Task/project reports apply all filters to the same personally assigned rows", () => {
  const value = fixture();
  const filters = { query: "assigned task-open", status: "Open", project: "PROJECT-1", priority: "High" };
  const model = supportAssigneeModel(value, { identity, now, filters });
  assert.deepEqual(model.rows.map(row => row.id), ["TASK-OPEN"]);
  assert.equal(model.counts.projects, 1);
  assert.equal(model.projects[0].counts.assigned, 1);
  assert.equal(model.time.seconds, 3600);
  const html = renderSupportAssigneeReports(value, user, { identity, now, filters });
  assert.match(html, /data-assignee-task-filters/);
  assert.match(html, /data-assignee-task-row="TASK-OPEN"/);
  assert.doesNotMatch(html, /data-assignee-task-row="TASK-WORKING"/);
  assert.match(html, /data-assignee-metric="assigned">1<\/strong>/);
  assert.match(html, /data-assignee-project-time="PROJECT-1">1h 0m 0s/);
  assert.match(html, /Recorded time includes all dates/);
  assert.doesNotMatch(html, /Team time|data-admin-|data-support-assign-task/);
});

test("Overdue uses Dubai calendar dates and excludes completed/cancelled and malformed dates", () => {
  const value = personal([
    task("DUE-YESTERDAY", { dueDate: "2026-12-04" }),
    task("DUE-TODAY", { dueDate: "2026-12-05" }),
    task("DONE", { dueDate: "2026-12-01", status: "Completed" }),
    task("CANCELLED", { dueDate: "2026-12-01", status: "Cancelled" }),
    task("INVALID-DATE", { dueDate: "2026-02-30" }),
    task("NO-STATUS", { status: "", dueDate: "2026-12-01" }),
  ]);
  const model = supportAssigneeModel(value, { identity, now: "2026-12-04T20:01:00Z" });
  assert.equal(model.today, "2026-12-05");
  assert.equal(model.counts.overdue, 1);
  assert.equal(model.counts.dueToday, 1);
  assert.equal(model.counts.outstanding, 3);
  assert.equal(model.rows.find(row => row.id === "INVALID-DATE").dueDay, "");
});

test("Fresh personal identity and canonical row ownership are required before rendering metrics or task details", () => {
  const value = fixture();
  const wrongCatalog = structuredClone(value);
  wrongCatalog.catalog.erpUser = "other@example.test";
  const wrongRow = structuredClone(value);
  wrongRow.catalog.tasks[0].assignedTo = "other@example.test";
  const duplicate = structuredClone(value);
  duplicate.catalog.tasks.push({ ...duplicate.catalog.tasks[0] });
  const wrongSite = { ...value, erpSite: "https://other.example.test" };
  for (const invalid of [wrongCatalog, wrongRow, duplicate, wrongSite]) {
    assert.equal(supportAssigneeModel(invalid, { identity, now }).valid, false);
    const html = renderSupportAssigneeDashboard(invalid, user, { identity, now });
    assert.match(html, /role="alert"/);
    assert.doesNotMatch(html, /data-assignee-metric|data-staff-open-task|TASK-OPEN/);
  }
  for (const denied of [
    { ...identity, accountKind: "Client", roles: ["Client"], capabilities: ["client:portal"] },
    { ...identity, roles: ["Admin", "Assignee"], capabilities: [...identity.capabilities, "admin:manage"] },
    { ...identity, roles: ["Assignee", "Admin"] },
  ]) {
    assert.equal(supportAssigneeModel(value, { identity: denied, now }).authorized, false);
    assert.equal(renderSupportAssigneeReports(value, user, { identity: denied, now }), "");
  }
});

test("Partial assignments show readable counts and disable unavailable task actions without a false full time total", () => {
  const value = personal([task("READABLE"), task("NO-PROJECT", { available: false, ownTimeSeconds: 7200 })], {
    status: "partial", complete: false, counts: { assignedTasks: 3 }, missingTaskIds: ["MISSING"],
  });
  const model = supportAssigneeModel(value, { identity, now });
  assert.equal(model.valid, true);
  assert.equal(model.partial, true);
  assert.equal(model.counts.assigned, 2);
  assert.equal(model.time.complete, false);
  assert.equal(model.time.seconds, null);
  const html = renderSupportAssigneeReports(value, user, { identity, now });
  assert.match(html, /data-assignee-partial/);
  assert.match(html, /2 of 3 assigned task\(s\) are readable/);
  assert.match(html, /data-staff-open-task="NO-PROJECT" disabled/);
  assert.match(html, /data-assignee-time-value>Unavailable/);
});

test("Empty, filtered-empty, loading, error and stale catalogs never collapse into the same zero state", () => {
  const emptyHtml = renderSupportAssigneeDashboard(personal(), user, { identity, now });
  assert.match(emptyHtml, /data-assignee-metric="outstanding">0<\/strong>/);
  assert.match(emptyHtml, /No tasks are currently assigned to you/);
  const filtered = renderSupportAssigneeReports(fixture(), user, { identity, now, filters: { query: "no matching work" } });
  assert.match(filtered, /No assigned tasks match these filters/);
  assert.match(filtered, /name="query" value="no matching work"/);
  const loading = renderSupportAssigneeDashboard(null, user, { identity, now, loading: true });
  assert.match(loading, /data-assignee-loading role="status" aria-busy="true"/);
  assert.doesNotMatch(loading, /data-assignee-metric|No tasks are currently/);
  const error = renderSupportAssigneeReports(null, user, { identity, now, error: "ERP unavailable" });
  assert.match(error, /role="alert"/);
  assert.match(error, /ERP unavailable/);
  assert.doesNotMatch(error, /data-assignee-metric|No tasks are currently/);
  for (const overrides of [
    { freshness: "stale", readOnly: true },
    { status: "incomplete", complete: false, readOnly: true },
    { status: "error", freshness: "unavailable", readOnly: true },
  ]) {
    const html = renderSupportAssigneeDashboard(personal([task("STALE-SECRET")], overrides), user, { identity, now });
    assert.match(html, /needs a refresh/);
    assert.doesNotMatch(html, /data-assignee-metric|STALE-SECRET/);
  }
});

test("Missing own time stays unavailable while verified zero is valid and cached totals remain explicitly dated", () => {
  const zero = supportAssigneeModel(personal([task("ZERO")]), { identity, now });
  assert.equal(zero.time.complete, true);
  assert.equal(zero.time.value, "0h 0m 0s");
  const missing = supportAssigneeModel(personal([task("ZERO"), task("UNKNOWN", { ownTimeStatus: "unavailable", ownTimeSeconds: null })]), { identity, now });
  assert.equal(missing.time.complete, false);
  assert.equal(missing.time.value, "Unavailable");
  assert.equal(missing.time.seconds, null);
  const updating = supportAssigneeModel(fixture(), { identity, now, timeState: { status: "loading", verifiedAt: 1796385600000 } });
  assert.equal(updating.time.seconds, 6000);
  assert.match(updating.time.message, /Updating recorded time/);
  assert.match(updating.time.message, /may be out of date/);
});

test("All task/filter markup is escaped and controls remain native keyboard-accessible elements", () => {
  const value = personal([task('TASK-"ESC', { title: "<img src=x onerror=alert(1)>", projectName: "<svg>", priority: "<b>High</b>" })]);
  const html = renderSupportAssigneeReports(value, user, { identity, now, filters: { query: '"><script>' } });
  assert.doesNotMatch(html, /<script>|<img|<svg>/);
  assert.match(html, /value="&quot;&gt;&lt;script&gt;"/);
  const rows = renderSupportAssigneeReports(value, user, { identity, now });
  assert.match(rows, /data-staff-open-task="TASK-&quot;ESC"/);
  assert.match(rows, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(rows, /tabindex="0" role="region" aria-label="My assigned task report"/);
  assert.match(rows, /<button type="submit"/);
});

const node = (value = "", attributes = {}) => ({
  textContent: value, hidden: false, getAttribute: name => attributes[name] ?? null,
});
function timeDom() {
  const value = node(), detail = node(), message = node(), own = node("", { "data-assignee-own-time": "TASK-OPEN" });
  const project = node("", { "data-assignee-project-time": "PROJECT-1" });
  const elements = { "[data-assignee-time-value]": [value], "[data-assignee-time-detail]": [detail],
    "[data-assignee-time-message]": [message], "[data-assignee-own-time]": [own], "[data-assignee-project-time]": [project] };
  const screen = { querySelectorAll: selector => elements[selector] || [],
    set innerHTML(_) { throw new Error("Time refresh must not replace the screen or its form"); } };
  return { root: { querySelectorAll: selector => selector.includes('"task-reports"') ? [screen] : [] }, value, detail, message, own, project };
}

test("Supplemental own-time refresh updates only matching time text and respects preserved report filters", () => {
  const dom = timeDom(), value = fixture();
  const result = patchSupportAssigneeTime(dom.root, value, user, { identity, now, filters: { status: "Open" } });
  assert.equal(result, true);
  assert.equal(dom.value.textContent, "1h 0m 0s");
  assert.equal(dom.own.textContent, "1h 0m 0s");
  assert.equal(dom.project.textContent, "1h 0m 0s");
  assert.equal(dom.message.hidden, true);
  for (const options of [{ error: "Current assignments could not be refreshed" }, { loading: true }, { identity: { ...identity, erpUser: "other@example.test" } }]) {
    patchSupportAssigneeTime(dom.root, value, user, { identity, now, ...options });
    assert.equal(dom.value.textContent, "Unavailable");
    assert.equal(dom.own.textContent, "Unavailable");
    assert.equal(dom.project.textContent, "Unavailable");
  }
});
