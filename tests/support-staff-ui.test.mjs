import test from "node:test";
import assert from "node:assert/strict";
import { supportWorkspaceAccess, supportTabFor, loadVerifiedSupportWorkspace, renderSupportMyTasks, renderSupportDevPulseNavigation, supportDevPulseMenuState } from "../src/support-staff-ui.js";
import { renderSupportAdminDashboard } from "../src/support-dashboard-ui.js";

const client = { accountKind: "Client", roles: ["Client"], capabilities: ["client:portal", "client:task:create"], erpUser: "client@example.test" };
const staff = { accountKind: "Staff", roles: ["Assignee"], capabilities: ["staff:tasks:read"], erpUser: "worker@example.test" };
const admin = { ...staff, roles: ["Assignee", "Admin"], capabilities: ["staff:tasks:read", "admin:manage"] };

test("Client navigation stays on existing views and rejects staff routes", () => {
  const access = supportWorkspaceAccess(client);
  assert.equal(access.defaultTab, "dashboard");
  for (const tab of ["dashboard", "tasks", "new-task", "projects", "account"]) assert.equal(supportTabFor(access, tab), tab);
  assert.equal(supportTabFor(access, "my-tasks"), "dashboard");
  for (const tab of ["install", "reports", "assistant", "time", "internal-task", "assignments"])
    assert.equal(supportTabFor(access, tab), "dashboard");
  assert.equal(access.canCreateClientTask, true);
});

test("Assignee lands on My Tasks without Admin or Client create access", () => {
  const access = supportWorkspaceAccess(staff);
  assert.equal(access.defaultTab, "my-tasks");
  assert.equal(supportTabFor(access, "dashboard"), "my-tasks");
  assert.equal(supportTabFor(access, "new-task"), "my-tasks");
  assert.equal(access.isAdmin, false);
  assert.equal(access.canCreateClientTask, false);
  assert.equal(supportWorkspaceAccess(admin).isStaff, true);
  assert.equal(supportTabFor(supportWorkspaceAccess(admin), "my-tasks"), "my-tasks");
});

test("Stored Admin flags and conflicting server claims cannot produce privileged navigation", () => {
  for (const response of [
    { isSupportAdmin: true, clientCode: "ADMIN" },
    { ...client, isSupportAdmin: true, roles: ["Client", "Admin"] },
    { ...staff, roles: ["Admin"] },
    { ...staff, capabilities: ["staff:tasks:read", "admin:manage"] },
    { ...admin, accountKind: "Client" },
  ]) assert.equal(supportWorkspaceAccess(response).kind, "Denied");
  assert.equal(supportWorkspaceAccess({ ...client, isSupportAdmin: true }).isAdmin, false);
});

test("Client workspace never requests a staff endpoint", async () => {
  const paths = [];
  const result = await loadVerifiedSupportWorkspace(async path => { paths.push(path); return client; });
  assert.deepEqual(paths, ["/api/support/overview"]);
  assert.equal(result.access.kind, "Client");
  assert.equal(result.myTasks, null);
});

test("Admin personal tasks come from the canonical backend endpoint without truncation", async () => {
  const tasks = Array.from({ length: 85 }, (_, index) => ({ id: "TASK-" + index, title: "Assigned " + index, stage: "Open" }));
  const paths = [];
  const result = await loadVerifiedSupportWorkspace(async path => {
    paths.push(path);
    return path.endsWith("my-tasks") ? { ...admin, tasks } : { ...admin, tasks: [{ id: "UNRELATED" }] };
  });
  assert.deepEqual(paths, ["/api/support/overview", "/api/support/my-tasks"]);
  const html = renderSupportMyTasks(result.myTasks, { login: "worker" });
  assert.match(html, /85 assigned task/);
  assert.match(html, /TASK-84/);
  assert.doesNotMatch(html, /UNRELATED|data-admin-notify-task|Create Support Task/);
});

test("Permission or principal change between requests rejects stale Admin presentation", async () => {
  for (const changed of [staff, { ...admin, erpUser: "other@example.test" }]) {
    await assert.rejects(loadVerifiedSupportWorkspace(async path => path.endsWith("my-tasks") ? changed : admin),
      { status: 409, code: "SUPPORT_ROLE_CHANGED" });
  }
});

test("Temporary assignment failure is distinguished from an empty assigned list", async () => {
  const result = await loadVerifiedSupportWorkspace(async path => {
    if (path.endsWith("my-tasks")) throw Object.assign(new Error("ERP temporarily unavailable"), { status: 503 });
    return admin;
  });
  assert.equal(result.myTasks, null);
  assert.match(renderSupportMyTasks(result.myTasks, {}, result.myTasksError), /ERP temporarily unavailable/);
  assert.doesNotMatch(renderSupportMyTasks(result.myTasks, {}, result.myTasksError), /No tasks are currently/);
});

test("Personal task titles are escaped and Admin summary never infers assignment from username", () => {
  const dangerous = { id: 'TASK-"', title: "<script>alert(1)</script>", assignedUsers: ["worker@other.test"] };
  assert.doesNotMatch(renderSupportMyTasks({ tasks: [dangerous] }, {}), /<script>/);
  const html = renderSupportAdminDashboard({ tasks: [dangerous], companies: [], projects: [] },
    { login: "worker", email: "worker@example.test" }, { tasks: [] });
  const personal = html.split("My assigned tasks")[1];
  assert.ok(personal);
  assert.doesNotMatch(personal, /data-admin-open-task/);
});

const navigationButtons = html => [...html.matchAll(/<button\b([^>]*)>/g)].map(([, attributes]) => ({
  tab: attributes.match(/data-support-tab="([^"]+)"/)?.[1],
  hidden: /(?:^|\s)hidden(?:\s|$)/.test(attributes),
}));

test("DevPulse contains the eight additions without a standalone assignment menu and preserves each role's capabilities", () => {
  const fullAdmin = supportWorkspaceAccess({ ...admin,
    capabilities: [...admin.capabilities, "staff:task:create", "staff:time:record"] });
  const html = renderSupportDevPulseNavigation({ access: fullAdmin, activeTab: "reports", expanded: true });
  const all = ["my-tasks", "internal-task", "time", "reports", "assistant", "install", "applications", "messaging"];
  assert.deepEqual(navigationButtons(html).filter(row => !row.hidden).map(row => row.tab), all);
  assert.match(html, /<summary[^>]*aria-controls="support-devpulse-menu"/);
  assert.match(html, /class="support-devpulse-nav__label">DevPulse<\/span>/);
  assert.match(html, /data-support-tab="install"[^>]*>[\s\S]*?App Downloads/);
  assert.match(html, /data-support-devpulse-nav open>/);
  assert.doesNotMatch(html, /data-support-tab="(?:dashboard|tasks|new-task|projects|account)"/);
  assert.doesNotMatch(html, /data-support-tab="assignments"|Approve and Assign/);
  assert.equal(supportTabFor(fullAdmin, "assignments"), "dashboard");
  const ordinary = supportWorkspaceAccess({ ...staff,
    capabilities: [...staff.capabilities, "staff:task:create", "staff:time:record"] });
  assert.deepEqual(navigationButtons(renderSupportDevPulseNavigation({ access: ordinary }))
    .filter(row => !row.hidden).map(row => row.tab), all.slice(0, 6));
  assert.deepEqual(navigationButtons(renderSupportDevPulseNavigation({ access: supportWorkspaceAccess(staff) }))
    .filter(row => !row.hidden).map(row => row.tab), ["my-tasks", "install"]);
});

test("Clients and unverified identities cannot expose the DevPulse menu or its actions", () => {
  for (const value of [client, null, { isSupportAdmin: true, clientCode: "ADMIN" }, { ...client, roles: ["Client", "Admin"] }]) {
    const html = renderSupportDevPulseNavigation({ access: supportWorkspaceAccess(value), activeTab: "applications", expanded: true });
    assert.match(html, /data-support-devpulse-nav hidden>/);
    assert.ok(navigationButtons(html).every(row => row.hidden));
    assert.doesNotMatch(html, /aria-current="page"|data-support-devpulse-nav[^>]*\bopen\b/);
  }
});

test("DevPulse reveals activated child routes without reopening a user-collapsed group on refresh", () => {
  const current = { isStaff: true, visibleTabs: ["my-tasks", "time", "install"], activeTab: "time", expanded: false };
  assert.deepEqual(supportDevPulseMenuState(current), { visible: true, active: true, expanded: false });
  assert.deepEqual(supportDevPulseMenuState({ ...current, revealActive: true }),
    { visible: true, active: true, expanded: true });
  assert.deepEqual(supportDevPulseMenuState({ ...current, activeTab: "dashboard", revealActive: true }),
    { visible: true, active: false, expanded: false });
  assert.deepEqual(supportDevPulseMenuState({ ...current, activeTab: "applications", revealActive: true }),
    { visible: true, active: false, expanded: false });
  assert.deepEqual(supportDevPulseMenuState({ ...current, expanded: true, isStaff: false }),
    { visible: false, active: false, expanded: false });
  assert.deepEqual(supportDevPulseMenuState({ ...current, expanded: true, visibleTabs: ["dashboard", "account"] }),
    { visible: false, active: false, expanded: false });
});


const assignmentCatalog = (identity, fields = {}) => ({ ...identity, catalog: {
  status: "complete", complete: true, freshness: "fresh", readOnly: false,
  erpSite: "https://assignment-ui.example.test", erpUser: identity.erpUser,
  revision: "assignment-row-fixture", verifiedAt: "2026-12-04T00:00:00Z", errors: [],
  tasks: [{ id: "TASK-ROW", erpTaskId: "TASK-ROW", title: "Assigned row",
    status: "Open", available: true, assignedTo: identity.erpUser }], ...fields,
} });

test("Admin My Tasks exposes row reassignment only for a current actionable personal catalog", () => {
  const fresh = assignmentCatalog(admin);
  const html = renderSupportMyTasks(fresh, admin);
  assert.match(html, /data-support-assign-task="TASK-ROW"[^>]*data-support-assignment-action="REASSIGN"[^>]*>Reassign<\/button>/);
  for (const fields of [{ freshness: "stale" }, { readOnly: true }, { status: "incomplete", complete: false },
    { tasks: [{ ...fresh.catalog.tasks[0], available: false }] }]) {
    assert.doesNotMatch(renderSupportMyTasks(assignmentCatalog(admin, fields), admin), /data-support-assign-task/);
  }
  const partial = assignmentCatalog(admin, { status: "partial", complete: false });
  assert.match(renderSupportMyTasks(partial, admin), /data-support-assign-task="TASK-ROW"/);
});

test("Client, ordinary Assignee and conflicting row identities cannot show assignment controls", () => {
  for (const [overviewIdentity, user] of [[staff, staff], [client, client], [staff, admin], [admin, staff],
    [admin, { isSupportAdmin: true, clientCode: "ADMIN" }]]) {
    assert.doesNotMatch(renderSupportMyTasks(assignmentCatalog(overviewIdentity), user), /data-support-assign-task/);
  }
});
