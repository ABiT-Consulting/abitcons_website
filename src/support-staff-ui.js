import { icon, statusPill } from "./support-dashboard-ui.js";

const escapeHtml = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const clientTabs = ["dashboard", "tasks", "new-task", "projects", "account"];
const staffTabs = ["my-tasks", "tasks", "projects", "account"];

// Call only with the current authenticated API response. Local storage and the
// route hash supply a session/route, never an entitlement.
export function supportWorkspaceAccess(response) {
  const roles = new Set(Array.isArray(response?.roles) ? response.roles : []);
  const capabilities = new Set(Array.isArray(response?.capabilities) ? response.capabilities : []);
  const isClient = response?.accountKind === "Client" && roles.has("Client") &&
    capabilities.has("client:portal") && !roles.has("Assignee") && !roles.has("Admin") &&
    !capabilities.has("staff:tasks:read") && !capabilities.has("admin:manage");
  const isStaff = response?.accountKind === "Staff" && roles.has("Assignee") &&
    capabilities.has("staff:tasks:read") && !roles.has("Client") && !capabilities.has("client:portal");
  const isAdmin = isStaff && roles.has("Admin") && capabilities.has("admin:manage");
  const inconsistentAdmin = isStaff && (roles.has("Admin") !== capabilities.has("admin:manage"));
  const kind = isClient ? "Client" : isStaff && !inconsistentAdmin ? (isAdmin ? "Admin" : "Assignee") : "Denied";
  const tabs = kind === "Client" ? clientTabs : kind === "Admin" ? ["dashboard", ...staffTabs] :
    kind === "Assignee" ? staffTabs : [];
  return Object.freeze({
    kind, isClient: kind === "Client", isStaff: kind === "Admin" || kind === "Assignee",
    isAdmin: kind === "Admin",
    canCreateClientTask: kind === "Client" && capabilities.has("client:task:create"),
    defaultTab: kind === "Assignee" ? "my-tasks" : "dashboard",
    tabs: Object.freeze([...tabs]),
  });
}

export function supportTabFor(access, requested) {
  return access?.tabs?.includes(requested) ? requested : access?.defaultTab || "dashboard";
}

const identityError = (message, status = 403, code = "") =>
  Object.assign(new Error(message), { status, code });

export async function loadVerifiedSupportWorkspace(request) {
  const overview = await request("/api/support/overview");
  const access = supportWorkspaceAccess(overview);
  if (access.kind === "Denied") throw identityError("Your current Support permissions could not be verified.");
  if (!access.isStaff) return { overview, access, myTasks: null, myTasksError: "" };
  try {
    const myTasks = await request("/api/support/my-tasks");
    const personalAccess = supportWorkspaceAccess(myTasks);
    if (personalAccess.kind === "Denied") throw identityError("Your current Support permissions could not be verified.");
    if (personalAccess.kind !== access.kind || !overview.erpUser ||
        myTasks.erpUser !== overview.erpUser) {
      throw identityError("Your Support permissions changed. Refreshing your workspace.", 409, "SUPPORT_ROLE_CHANGED");
    }
    return { overview, access, myTasks, myTasksError: "" };
  } catch (error) {
    if ([401, 403, 409].includes(error?.status)) throw error;
    // Clear old personal results on a failed refresh; an unavailable assignment
    // source must not be presented as an empty, successfully synced task list.
    return { overview, access, myTasks: null,
      myTasksError: error?.message || "Assigned tasks could not be loaded. Please retry." };
  }
}

export function renderSupportMyTasks(overview, user, error = "") {
  const tasks = Array.isArray(overview?.tasks) ? overview.tasks : [];
  const title = '<header class="sp-hero"><div class="sp-hero-copy"><span class="sp-eyebrow">MY WORK</span>' +
    '<h1>My Tasks</h1><p>Tasks assigned to ' + escapeHtml(user?.name || user?.login || "your ERP user") +
    '.</p></div></header>';
  if (error) return title + '<section class="sp-panel"><p class="sp-empty" role="status">' + escapeHtml(error) + '</p></section>';
  const rows = tasks.map(task => '<tr><td><button class="sp-task-link" type="button" data-staff-open-task="' +
    escapeHtml(task.erpTaskId || task.id) + '"><strong>' + escapeHtml(task.title || task.id) + '</strong><small>' +
    escapeHtml(task.erpTaskId || task.id) + '</small></button></td><td>' +
    escapeHtml(task.project || "") + '</td><td>' + statusPill(task.stage) + '</td><td>' +
    escapeHtml(task.assignedTo || "") + '</td></tr>').join("");
  return title + '<section class="sp-panel"><div class="sp-panel-head"><div><h2>Assigned Task List</h2>' +
    '<p>' + tasks.length + ' assigned task(s)</p></div><button type="button" class="sp-plain-btn" data-staff-refresh>' +
    icon("refresh") + ' Refresh</button></div>' + (tasks.length ?
    '<div class="sp-scroll"><table class="sp-table sp-task-table"><thead><tr><th>Task</th><th>Project</th><th>Status</th>' +
    '<th>Assigned to</th></tr></thead><tbody>' + rows + '</tbody></table></div>' :
    '<p class="sp-empty">No tasks are currently assigned to your ERP user.</p>') + '</section>';
}
