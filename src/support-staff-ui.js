import { icon, statusPill } from "./support-dashboard-ui.js";

const escapeHtml = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const clientTabs = ["dashboard", "tasks", "new-task", "projects", "account"];
const staffTabs = ["my-tasks", "tasks", "projects", "account", "install"];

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
  const canCreateInternalTask = ["Admin", "Assignee"].includes(kind) && capabilities.has("staff:task:create");
  const canRecordTime = ["Admin", "Assignee"].includes(kind) && capabilities.has("staff:time:record");
  const createTabs = canCreateInternalTask ? [...staffTabs, "internal-task"] : staffTabs;
  const currentStaffTabs = canRecordTime ? [...createTabs, "time", "reports", "assistant"] : createTabs;
  const tabs = kind === "Client" ? clientTabs : kind === "Admin" ? ["dashboard", "assignments", "messaging", ...currentStaffTabs] :
    kind === "Assignee" ? currentStaffTabs : [];
  return Object.freeze({
    kind, isClient: kind === "Client", isStaff: kind === "Admin" || kind === "Assignee",
    isAdmin: kind === "Admin",
    canCreateClientTask: kind === "Client" && capabilities.has("client:task:create"),
    canCreateInternalTask, canRecordTime,
    defaultTab: kind === "Assignee" ? "my-tasks" : "dashboard",
    tabs: Object.freeze([...tabs]),
  });
}

export function supportExternalTimeUrl(value) {
  return value?.mode === "EXTERNAL_DEVPULSE_EXISTING" && value.origin === "https://devpulse.abit.ai" &&
    value.url === "https://devpulse.abit.ai/timelog" && value.available === false &&
    value.ownedTimeWriters === 0 && value.migrationAccepted === false ? value.url : "";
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
    if (myTasks.catalog && myTasks.catalog.erpUser !== overview.erpUser) {
      throw identityError("Your assigned-task catalog identity changed. Refreshing your workspace.", 409, "SUPPORT_ROLE_CHANGED");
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

export function supportMyTaskCatalog(overview) {
  if (overview?.catalog) {
    const catalog = overview.catalog;
    if (Array.isArray(catalog.tasks) && ["complete", "incomplete", "error"].includes(catalog.status) &&
        ["fresh", "cached", "stale"].includes(catalog.freshness) && typeof catalog.readOnly === "boolean") return catalog;
    return { tasks: [], status: "error", freshness: "stale", readOnly: true, revision: null,
      errors: ["The assigned-task catalog response could not be verified. Refresh your workspace."] };
  }
  // A pre-W05 response stays readable, but supplies no evidence of completeness,
  // freshness, time or permission to act on its rows.
  return { status: "unverified", freshness: "unverified", readOnly: true, revision: null,
    tasks: (Array.isArray(overview?.tasks) ? overview.tasks : []).map(task => ({
      id: task.erpTaskId || task.id, erpTaskId: task.erpTaskId || task.id, title: task.title,
      projectId: task.projectId || task.project, projectName: task.projectName || task.project,
      company: task.company, application: null, origin: task.origin, source: task.source || task.origin,
      status: task.stage, priority: task.priority, dueDate: task.deadline, assignedTo: task.assignedTo,
      available: false, ownTimeSeconds: null, ownTimeStatus: "unavailable",
      unavailableReason: "Refresh to verify this task in the current assignment catalog.",
    })), errors: ["The assignment catalog is unverified. These legacy rows are read-only until refreshed."] };
}

export function supportMyTasksNotice(overview) {
  const catalog = supportMyTaskCatalog(overview);
  if (catalog.status === "complete" && catalog.freshness === "fresh" && catalog.readOnly === false) return "";
  return (catalog.errors || []).filter(Boolean).join(" ") ||
    "The assigned-task catalog is " + catalog.status + "/" + catalog.freshness + ". Refresh to verify the complete list.";
}

export function filterSupportMyTasks(catalog, filters = {}) {
  const query = String(filters.query || "").trim().toLowerCase();
  return (catalog?.tasks || []).filter(task => {
    if (filters.status && task.status !== filters.status) return false;
    if (filters.project && task.projectId !== filters.project) return false;
    if (filters.application && (task.application?.id || "unclassified") !== filters.application) return false;
    if (filters.source && (task.source || task.origin || "") !== filters.source) return false;
    if (filters.priority && task.priority !== filters.priority) return false;
    return !query || [task.erpTaskId, task.id, task.title, task.projectId, task.projectName,
      task.application?.code, task.application?.name, task.company, task.assignedTo]
      .some(value => String(value || "").toLowerCase().includes(query));
  });
}

function ownTaskTime(task) {
  if (task.ownTimeStatus !== "verified" || !Number.isFinite(task.ownTimeSeconds) || task.ownTimeSeconds < 0) return "Unavailable";
  const seconds = Math.floor(task.ownTimeSeconds);
  return Math.floor(seconds / 3600) + "h " + Math.floor(seconds % 3600 / 60) + "m " + seconds % 60 + "s";
}

const filterOptions = (rows, getValue, getLabel, selected, emptyLabel) => {
  const entries = new Map();
  rows.forEach(row => { const value = getValue(row); if (value) entries.set(value, getLabel(row) || value); });
  return '<option value="">' + escapeHtml(emptyLabel) + "</option>" +
    [...entries].sort((a, b) => String(a[1]).localeCompare(String(b[1]))).map(([value, label]) =>
      '<option value="' + escapeHtml(value) + '"' + (selected === value ? " selected" : "") + ">" + escapeHtml(label) + "</option>").join("");
};

export function renderSupportMyTasks(overview, user, error = "", filters = {}) {
  const title = '<header class="sp-hero"><div class="sp-hero-copy"><span class="sp-eyebrow">MY WORK</span>' +
    '<h1>My Tasks</h1><p>Tasks assigned to ' + escapeHtml(user?.name || user?.login || "your ERP user") +
    '.</p></div></header>';
  const refresh = '<button type="button" class="sp-plain-btn" data-staff-refresh>' + icon("refresh") + " Refresh</button>";
  if (error) return title + '<section class="sp-panel"><p class="sp-empty" role="alert">' + escapeHtml(error) + "</p>" + refresh + "</section>";
  const catalog = supportMyTaskCatalog(overview);
  const tasks = catalog.tasks;
  const filtered = filterSupportMyTasks(catalog, filters);
  const actionable = catalog.status === "complete" && catalog.freshness === "fresh" && catalog.readOnly === false;
  const externalUrl = supportWorkspaceAccess(overview).canRecordTime
    ? supportExternalTimeUrl(overview?.externalTimeTracking) : "";
  const externalTime = externalUrl ? '<p role="status">Record time in your existing DevPulse workspace. Select the same ERP task there. ' +
    '<a class="sp-plain-btn" href="' + externalUrl + '" target="_blank" rel="noopener noreferrer">Open DevPulse time tracking</a></p>' : "";
  const create = supportWorkspaceAccess(user).canCreateInternalTask
    ? '<button type="button" class="sp-plain-btn" data-staff-internal-create>New Internal Task</button> ' : "";
  const warnings = (catalog.errors || []).map(message => '<p role="status">' + escapeHtml(message) + "</p>").join("");
  const missing = [
    ["Task", catalog.missingTaskIds], ["Project", catalog.missingProjectIds],
  ].filter(([, ids]) => Array.isArray(ids) && ids.length).map(([label, ids]) =>
    "<details><summary>" + ids.length + " unresolved " + label.toLowerCase() + " reference(s)</summary><p>" +
    ids.map(escapeHtml).join(", ") + "</p></details>").join("");
  const metadata = '<div class="support-alert" role="status"><strong>Catalog: ' + escapeHtml(catalog.status) +
    "</strong> · Freshness: " + escapeHtml(catalog.freshness) + " · Revision: " + escapeHtml(catalog.revision || "Unavailable") +
    (catalog.verifiedAt ? " · Verified: " + escapeHtml(catalog.verifiedAt) : "") +
    (actionable ? "" : "<p>This list is read-only until the complete assignment catalog is verified.</p>") +
    warnings + missing + "</div>";
  const controls = '<form class="sp-filter-row" data-staff-task-filters aria-label="Filter assigned tasks">' +
    '<label>Search<input name="query" type="search" value="' + escapeHtml(filters.query || "") + '" placeholder="Task, project or application"></label>' +
    '<label>Status<select name="status">' + filterOptions(tasks, row => row.status, row => row.status, filters.status, "All statuses") + "</select></label>" +
    '<label>Project<select name="project">' + filterOptions(tasks, row => row.projectId, row => row.projectName, filters.project, "All projects") + "</select></label>" +
    '<label>Application<select name="application">' + filterOptions(tasks, row => row.application?.id || "unclassified", row => row.application?.name || "Unclassified", filters.application, "All applications") + "</select></label>" +
    '<label>Source<select name="source">' + filterOptions(tasks, row => row.source || row.origin, row => row.source || row.origin, filters.source, "All sources") + "</select></label>" +
    '<label>Priority<select name="priority">' + filterOptions(tasks, row => row.priority, row => row.priority, filters.priority, "All priorities") + "</select></label>" +
    '<button type="button" class="sp-plain-btn" data-staff-filter-reset>Reset filters</button></form>';
  const rows = filtered.map(task => {
    const enabled = actionable && task.available !== false;
    const reason = !enabled ? task.unavailableReason || "The current assignment catalog must be verified before opening this task." : "";
    return '<tr><td><button class="sp-task-link" type="button" data-staff-open-task="' + escapeHtml(task.erpTaskId || task.id) +
      '"' + (enabled ? "" : ' disabled title="' + escapeHtml(reason) + '"') + "><strong>" + escapeHtml(task.title || task.erpTaskId || task.id) +
      "</strong><small>" + escapeHtml(task.erpTaskId || task.id) + "</small></button>" +
      (task.available === false ? '<small class="support-field-hint">' + escapeHtml(reason) + "</small>" : "") +
      "</td><td>" + escapeHtml(task.company || "—") + "</td><td>" + escapeHtml(task.projectName || task.projectId || "Unavailable") +
      "</td><td>" + escapeHtml(task.application?.name || "Unclassified") + "</td><td>" +
      escapeHtml(task.source || task.origin || "Unavailable") + "</td><td>" + statusPill(task.status || "Unavailable") +
      "</td><td>" + escapeHtml(task.priority || "Unavailable") + "</td><td>" + escapeHtml(task.dueDate || "—") +
      "</td><td>" + ownTaskTime(task) + "</td></tr>";
  }).join("");
  const empty = tasks.length ? "No assigned tasks match these filters." : actionable
    ? "No tasks are currently assigned to your ERP user." : "A complete assigned task list is not available.";
  return title + '<section class="sp-panel"><div class="sp-panel-head"><div><h2>Assigned Task List</h2><p>' +
    tasks.length + " assigned task(s)" + (filtered.length !== tasks.length ? " · " + filtered.length + " match filters" : "") +
    "</p></div><div>" + create + refresh + "</div></div>" + externalTime + metadata + controls +
    (filtered.length ? '<div class="sp-scroll"><table class="sp-table"><thead><tr><th scope="col">Task</th><th scope="col">Company</th>' +
      '<th scope="col">Project</th><th scope="col">Application</th><th scope="col">Source</th><th scope="col">Status</th>' +
      '<th scope="col">Priority</th><th scope="col">Due</th><th scope="col">Own time</th></tr></thead><tbody>' +
      rows + "</tbody></table></div>" : '<p class="sp-empty">' + empty + "</p>") + "</section>";
}
