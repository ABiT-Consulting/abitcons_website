import { icon, statusPill, renderSupportTaskAssignmentAction, renderSupportTaskStatusAction } from "./support-dashboard-ui.js";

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
  const canChangeTaskStatus = ["Admin", "Assignee"].includes(kind) && capabilities.has("staff:task:status");
  const createTabs = canCreateInternalTask ? [...staffTabs, "internal-task"] : staffTabs;
  const currentStaffTabs = canRecordTime ? [...createTabs, "time", "reports", "assistant"] : createTabs;
  const tabs = kind === "Client" ? clientTabs : kind === "Admin" ? ["dashboard", "messaging", ...currentStaffTabs] :
    kind === "Assignee" ? ["dashboard", "task-reports", ...currentStaffTabs] : [];
  return Object.freeze({
    kind, isClient: kind === "Client", isStaff: kind === "Admin" || kind === "Assignee",
    isAdmin: kind === "Admin",
    canCreateClientTask: kind === "Client" && capabilities.has("client:task:create"),
    canCreateInternalTask, canRecordTime, canChangeTaskStatus,
    defaultTab: "dashboard",
    tabs: Object.freeze([...tabs]),
  });
}

export function supportExternalTimeUrl(value) {
  return value?.mode === "EXTERNAL_DEVPULSE_EXISTING" && value.origin === "https://devpulse.abit.ai" &&
    value.url === "https://devpulse.abit.ai/timelog" && value.available === false &&
    value.ownedTimeWriters === 0 && value.migrationAccepted === false ? value.url : "";
}

// Shared presentation for Staff-only modules. None of these wrappers is used by
// the existing Client renderer; CSS is scoped to support-staff-screen.
export function renderSupportStaffPage({ id, title, description, eyebrow = "My work", iconName = "tasks", actions = "", body = "" }) {
  return '<div class="support-staff-screen" data-support-staff-screen="' + escapeHtml(id) + '">' +
    '<header class="support-staff-header"><span class="support-staff-icon">' + icon(iconName) + '</span>' +
    '<div class="support-staff-header__copy"><p class="support-staff-eyebrow">' + escapeHtml(eyebrow) +
    '</p><h1>' + escapeHtml(title) + '</h1><p>' + escapeHtml(description) + '</p></div>' +
    (actions ? '<div class="support-staff-actions">' + actions + '</div>' : '') +
    '</header><div class="support-staff-body">' + body + '</div></div>';
}

export function renderSupportStaffError(error, title = "We couldn't refresh this information.") {
  if (!error) return "";
  return '<div class="support-staff-notice support-staff-notice--error" role="alert"><strong>' +
    escapeHtml(title) + '</strong><p>Refresh to try again. If the issue continues, share the details below with your administrator.</p>' +
    '<details><summary>Error details</summary><p>' + escapeHtml(error) + '</p></details></div>';
}

export function renderSupportStaffUnavailable({ title, description, externalTimeTracking, actionLabel = "Open DevPulse", notes = [], navigateTo = "my-tasks", navigateLabel = "Go to My Tasks" }) {
  const externalUrl = supportExternalTimeUrl(externalTimeTracking);
  return '<section class="sp-panel support-staff-unavailable"><div class="support-staff-unavailable__copy">' +
    '<span class="support-staff-badge">' + (externalUrl ? 'Continue in DevPulse' : 'Not available in this workspace') + '</span>' +
    '<h2>' + escapeHtml(title) + '</h2><p>' + escapeHtml(description) + '</p>' +
    '<div class="support-staff-actions">' + (externalUrl ? '<a class="sp-plain-btn support-staff-primary" href="' + externalUrl +
      '" target="_blank" rel="noopener noreferrer">' + escapeHtml(actionLabel) + icon("chevron") + '</a>' : '') +
    '<button type="button" class="sp-plain-btn" data-staff-go="' + escapeHtml(navigateTo) + '">' + escapeHtml(navigateLabel) + '</button></div>' +
    '</div><div class="support-staff-unavailable__notes">' +
    (notes.length ? notes : ['Use My Tasks to view your assigned work.', 'Your existing work and time entries are preserved.'])
      .map(text => '<p>' + icon("tasks") + '<span>' + escapeHtml(text) + '</span></p>').join('') + '</div></section>';
}

export function supportTaskCatalogActionable(catalog) {
  return catalog?.freshness === "fresh" && catalog.readOnly === false &&
    (catalog.status === "complete" && catalog.complete === true ||
      catalog.status === "partial" && catalog.complete === false);
}

function partialCatalogNotice(catalog) {
  const counts = {
    tasks: (catalog.missingTaskIds || []).length,
    projects: (catalog.missingProjectIds || []).length,
  };
  const parts = [];
  if (counts.tasks) parts.push(counts.tasks + " assigned task reference(s) could not be accessed.");
  if (counts.projects) parts.push(counts.projects + " linked project reference(s) could not be accessed.");
  if ((catalog.notices || []).some(item => ["TASKS_WITHOUT_PROJECT", "APPLICATION_SCOPE_REVIEW", "APPLICATION_UNAVAILABLE"].includes(item.code))) {
    parts.push("Some tasks need a project or application review.");
  }
  return (parts.join(" ") || "Some assignment references need review.") + " Available tasks can still be opened.";
}


const devPulseNavigation = Object.freeze([
  ["my-tasks", "My Tasks", "tasks"],
  ["internal-task", "New Internal Task", "plus"],
  ["time", "My Time", "clock"],
  ["reports", "Time Reports", "clock"],
  ["assistant", "Assistant", "chat"],
  ["install", "App Downloads", "folder"],
  ["applications", "Applications", "folder"],
  ["messaging", "Messaging", "bell"],
]);

// Presentation only: callers supply current server-derived access/visibility.
export function supportDevPulseMenuState({ isStaff = false, visibleTabs = [], activeTab = "",
  expanded = false, revealActive = false } = {}) {
  const tabs = devPulseNavigation.map(([tab]) => tab).filter(tab => visibleTabs.includes(tab));
  const visible = isStaff === true && tabs.length > 0;
  const active = visible && tabs.includes(activeTab);
  return { visible, active, expanded: visible && (expanded === true || revealActive === true && active) };
}

export function renderSupportDevPulseNavigation({ access = null, activeTab = "", expanded = false } = {}) {
  const visibleTabs = devPulseNavigation.filter(([tab]) => access?.isStaff === true &&
    (tab === "applications" ? access.isAdmin === true : access.tabs?.includes(tab))).map(([tab]) => tab);
  const state = supportDevPulseMenuState({ isStaff: access?.isStaff, visibleTabs, activeTab, expanded });
  return '<details class="support-devpulse-nav' + (state.active ? ' has-active-child' : '') +
    '" data-support-devpulse-nav' + (state.visible ? '' : ' hidden') + (state.expanded ? ' open' : '') + '>' +
    '<summary class="support-app-nav__item support-devpulse-nav__toggle" aria-controls="support-devpulse-menu">' +
    '<span aria-hidden="true">' + icon("folder") + '</span><span class="support-devpulse-nav__label">DevPulse</span>' +
    '<span class="support-devpulse-nav__chevron" aria-hidden="true">' + icon("chevron") + '</span></summary>' +
    '<div id="support-devpulse-menu" class="support-devpulse-nav__items" role="group" aria-label="DevPulse tools">' +
    devPulseNavigation.map(([tab, label, iconName]) => '<button class="support-app-nav__item' +
      (visibleTabs.includes(tab) && tab === activeTab ? ' is-active' : '') + '" type="button" data-support-tab="' + tab +
      '" aria-current="' + (visibleTabs.includes(tab) && tab === activeTab ? 'page' : 'false') + '"' +
      (visibleTabs.includes(tab) ? '' : ' hidden') + '><span aria-hidden="true">' + icon(iconName) +
      '</span><span>' + label + '</span></button>').join("") + '</div></details>';
}

export function supportTabFor(access, requested) {
  return access?.tabs?.includes(requested) ? requested : access?.defaultTab || "dashboard";
}

const identityError = (message, status = 403, code = "") =>
  Object.assign(new Error(message), { status, code });

const workspaceIdentity = value => JSON.stringify([value?.erpSite || "", value?.erpUser || "",
  value?.accountKind || "", [...new Set(value?.roles || [])].sort(), [...new Set(value?.capabilities || [])].sort()]);

// An Assignee overview is already the native personal-catalog response. Reuse
// only its exact scoped, versioned proof; an older response still takes the
// normal personal endpoint path.
const reusablePersonalOverview = (overview, access) => access.kind === "Assignee" &&
  typeof overview.erpSite === "string" && Boolean(overview.erpSite) &&
  typeof overview.erpUser === "string" && Boolean(overview.erpUser) &&
  overview.catalog?.schemaVersion === "support-personal-catalog-v1" &&
  overview.catalog.erpSite === overview.erpSite && overview.catalog.erpUser === overview.erpUser &&
  supportMyTaskCatalog(overview) === overview.catalog;

export async function loadSupportWorkspaceOverview(request, { progressiveOwnTime = false } = {}) {
  const overview = await request("/api/support/overview" + (progressiveOwnTime ? "?include_time=0" : ""));
  const access = supportWorkspaceAccess(overview);
  if (access.kind === "Denied") throw identityError("Your current Support permissions could not be verified.");
  const reuse = access.isStaff && reusablePersonalOverview(overview, access);
  return { overview, access, myTasks: reuse ? overview : null, myTasksError: "",
    myTasksLoading: access.isStaff && !reuse };
}

export async function loadSupportPersonalCatalog(request, workspace, { progressiveOwnTime = false } = {}) {
  const { overview, access } = workspace;
  if (!workspace.myTasksLoading) return workspace;
  try {
    const myTasks = await request("/api/support/my-tasks" + (progressiveOwnTime ? "?include_time=0" : ""));
    const personalAccess = supportWorkspaceAccess(myTasks);
    if (personalAccess.kind === "Denied") throw identityError("Your current Support permissions could not be verified.");
    if (personalAccess.kind !== access.kind || !overview.erpUser ||
        workspaceIdentity(myTasks) !== workspaceIdentity(overview)) {
      throw identityError("Your Support permissions changed. Refreshing your workspace.", 409, "SUPPORT_ROLE_CHANGED");
    }
    if (myTasks.catalog && (myTasks.catalog.erpUser !== overview.erpUser ||
        myTasks.catalog.erpSite !== undefined && myTasks.catalog.erpSite !== overview.erpSite)) {
      throw identityError("Your assigned-task catalog identity changed. Refreshing your workspace.", 409, "SUPPORT_ROLE_CHANGED");
    }
    return { overview, access, myTasks, myTasksError: "", myTasksLoading: false };
  } catch (error) {
    if (error?.name === "AbortError" || [401, 403, 409].includes(error?.status)) throw error;
    return { overview, access, myTasks: null, myTasksLoading: false,
      myTasksError: error?.message || "Assigned tasks could not be loaded. Please retry." };
  }
}

// Existing callers retain the fully verified combined result. The browser can
// render the verified overview first and call the personal loader separately.
export async function loadVerifiedSupportWorkspace(request) {
  return loadSupportPersonalCatalog(request, await loadSupportWorkspaceOverview(request));
}

export function supportMyTaskCatalog(overview) {
  if (overview?.catalog) {
    const catalog = overview.catalog;
    if (Array.isArray(catalog.tasks) && ["complete", "partial", "incomplete", "error"].includes(catalog.status) &&
        ["fresh", "cached", "stale", "unavailable"].includes(catalog.freshness) && typeof catalog.readOnly === "boolean" &&
        (catalog.status !== "partial" || catalog.complete === false)) return catalog;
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
  if (supportTaskCatalogActionable(catalog) && catalog.status === "complete") return "";
  if (supportTaskCatalogActionable(catalog) && catalog.status === "partial") return partialCatalogNotice(catalog);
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

export function ownTaskTime(task, timeState = {}) {
  if (task.ownTimeStatus !== "verified" || !Number.isFinite(task.ownTimeSeconds) || task.ownTimeSeconds < 0) return timeState.status === "loading" ? "Loading…" : "Unavailable";
  // Native decimal-hour serialization can be just below an exact second.
  // Round only this display value; retain the verified raw total unchanged.
  const seconds = Math.round(task.ownTimeSeconds);
  return Math.floor(seconds / 3600) + "h " + Math.floor(seconds % 3600 / 60) + "m " + seconds % 60 + "s";
}

const filterOptions = (rows, getValue, getLabel, selected, emptyLabel) => {
  const entries = new Map();
  rows.forEach(row => { const value = getValue(row); if (value) entries.set(value, getLabel(row) || value); });
  return '<option value="">' + escapeHtml(emptyLabel) + "</option>" +
    (selected && !entries.has(selected) ? '<option value="' + escapeHtml(selected) + '" selected>' + escapeHtml(selected) + ' (no current matches)</option>' : "") +
    [...entries].sort((a, b) => String(a[1]).localeCompare(String(b[1]))).map(([value, label]) =>
      '<option value="' + escapeHtml(value) + '"' + (selected === value ? " selected" : "") + ">" + escapeHtml(label) + "</option>").join("");
};

export function renderSupportMyTasks(overview, user, error = "", filters = {}, loading = false, timeState = {}) {
  const refresh = '<button type="button" class="sp-plain-btn" data-staff-refresh>' + icon("refresh") + ' Refresh</button>';
  const heading = { id: "my-tasks", title: "My Tasks", description: "Tasks assigned to " +
    (user?.name || user?.login || "your ERP user") + ".", iconName: "tasks", actions: refresh };
  if (loading) return renderSupportStaffPage({ ...heading,
    body: '<section class="sp-panel" data-support-personal-loading role="status" aria-busy="true">' +
      '<h2>Loading your assigned tasks</h2><p>Your workspace is ready. Current assignments and recorded time are still loading.</p></section>' });
  if (error) return renderSupportStaffPage({ ...heading,
    body: renderSupportStaffError(error, "Your assigned tasks couldn't be loaded.") });
  const catalog = supportMyTaskCatalog(overview), tasks = catalog.tasks;
  const filtered = filterSupportMyTasks(catalog, filters);
  const actionable = supportTaskCatalogActionable(catalog);
  const externalUrl = supportWorkspaceAccess(overview).canRecordTime
    ? supportExternalTimeUrl(overview?.externalTimeTracking) : "";
  const externalTime = externalUrl ? '<div class="support-staff-notice support-staff-inline-help" role="status">' +
    '<p>Keep recording time in DevPulse against the same ERP task.</p><a class="sp-plain-btn" href="' +
    externalUrl + '" target="_blank" rel="noopener noreferrer">' + icon("clock") + ' Open DevPulse time tracking</a></div>' : "";
  const create = supportWorkspaceAccess(user).canCreateInternalTask
    ? '<button type="button" class="sp-plain-btn support-staff-primary" data-staff-internal-create>' + icon("plus") + ' New Internal Task</button>' : "";
  const missing = [
    ["Task", catalog.missingTaskIds], ["Project", catalog.missingProjectIds],
  ].filter(([, ids]) => Array.isArray(ids) && ids.length).map(([label, ids]) =>
    '<p>' + label + ' references: ' + ids.map(escapeHtml).join(", ") + '</p>').join("");
  const notice = catalog.status === "partial" && actionable
    ? '<div class="support-staff-notice support-staff-notice--warning" role="status"><strong>Some assignments need attention</strong><p>' +
      escapeHtml(partialCatalogNotice(catalog)) + '</p></div>'
    : !actionable ? renderSupportStaffError((catalog.errors || []).join(" ") || "The assigned task list is not verified.",
      "This task list is read-only until it can be refreshed.") : "";
  const metadata = '<details class="support-staff-details"><summary>Sync details' +
    (catalog.verifiedAt ? ' · ' + escapeHtml(catalog.verifiedAt) : '') + '</summary><p>Catalog: ' +
    escapeHtml(catalog.status) + ' · Freshness: ' + escapeHtml(catalog.freshness) + ' · Revision: ' +
    escapeHtml(catalog.revision || "Unavailable") + '</p>' + missing + '</details>';
  const controls = '<form class="sp-filter-row" data-staff-task-filters aria-label="Filter assigned tasks">' +
    '<label>Search<input name="query" type="search" value="' + escapeHtml(filters.query || "") + '" placeholder="Task, project or application"></label>' +
    '<label>Status<select name="status">' + filterOptions(tasks, row => row.status, row => row.status, filters.status, "All statuses") + '</select></label>' +
    '<label>Project<select name="project">' + filterOptions(tasks, row => row.projectId, row => row.projectName, filters.project, "All projects") + '</select></label>' +
    '<label>Application<select name="application">' + filterOptions(tasks, row => row.application?.id || "unclassified", row => row.application?.name || "Unclassified", filters.application, "All applications") + '</select></label>' +
    '<label>Source<select name="source">' + filterOptions(tasks, row => row.source || row.origin, row => row.source || row.origin, filters.source, "All sources") + '</select></label>' +
    '<label>Priority<select name="priority">' + filterOptions(tasks, row => row.priority, row => row.priority, filters.priority, "All priorities") + '</select></label>' +
    '<button type="button" class="sp-plain-btn" data-staff-filter-reset>Reset filters</button></form>';
  const rows = filtered.map(task => {
    const enabled = actionable && task.available !== false && Boolean(task.erpTaskId || task.id);
    const reason = !enabled ? task.unavailableReason || "Refresh the assignment catalog before opening this task." : "";
    const time = externalUrl && task.ownTimeStatus !== "verified" ? "View in DevPulse" : ownTaskTime(task, timeState);
    const track = enabled && !externalUrl && supportWorkspaceAccess(user).canRecordTime && task.canStart === true && task.application?.id
      ? '<button type="button" class="sp-plain-btn" data-staff-track-time="' +
        escapeHtml(task.erpTaskId || task.id) + '" aria-label="Track time for ' + escapeHtml(task.erpTaskId || task.id) + '">' +
        icon("clock") + ' Track time</button>' : "";
    const assign = renderSupportTaskAssignmentAction(task, {
      isAdmin: supportWorkspaceAccess(overview).isAdmin && supportWorkspaceAccess(user).isAdmin,
      actionable: enabled, knownAssigned: true,
    });
    const changeStatus = renderSupportTaskStatusAction(task, { identity: user,
      actionable: enabled && supportWorkspaceAccess(overview).canChangeTaskStatus &&
        catalog.erpSite === user?.erpSite && catalog.erpUser === user?.erpUser });
    const actions = track || assign || changeStatus ? '<div class="support-staff-actions">' + track + assign + changeStatus + '</div>' : "";
    return '<tr><td><button class="sp-task-link" type="button" data-staff-open-task="' + escapeHtml(task.erpTaskId || task.id) +
      '"' + (enabled ? "" : ' disabled title="' + escapeHtml(reason) + '"') + '><strong>' +
      escapeHtml(task.title || task.erpTaskId || task.id) + '</strong><small>' + escapeHtml(task.erpTaskId || task.id) +
      '</small></button>' + (task.available === false ? '<small class="support-field-hint">' + escapeHtml(reason) + '</small>' : "") + actions +
      '</td><td>' + escapeHtml(task.company || "—") + '</td><td>' + escapeHtml(task.projectName || task.projectId || "Unavailable") +
      '</td><td>' + escapeHtml(task.application?.name || "Unclassified") + '</td><td>' +
      escapeHtml(task.source || task.origin || "Unavailable") + '</td><td>' + statusPill(task.status || "Unavailable") +
      '</td><td>' + escapeHtml(task.priority || "Unavailable") + '</td><td>' + escapeHtml(task.dueDate || "—") +
      '</td><td data-staff-own-time="' + escapeHtml(task.erpTaskId || task.id) + '">' + time + '</td></tr>';
  }).join("");
  const empty = tasks.length ? "No assigned tasks match these filters." : actionable
    ? catalog.status === "partial" ? "No accessible assigned tasks could be displayed. Review the sync details." : "No tasks are currently assigned to your ERP user."
    : "A complete assigned task list is not available.";
  const assignmentCount = Number.isSafeInteger(catalog.counts?.assignedTasks) && catalog.counts.assignedTasks >= tasks.length
    ? tasks.length + ' visible of ' + catalog.counts.assignedTasks + ' assigned tasks'
    : tasks.length + ' assigned task(s)';
  const timeMessage = supportPersonalTimeMessage(timeState);
  const timeNotice = '<p class="support-staff-notice" data-support-personal-time-status data-support-personal-time-loading="' + (timeState.loading ? 'true' : 'false') + '" role="status"' +
    (timeMessage ? '' : ' hidden') + '>' + escapeHtml(timeMessage) + '</p>';
  const body = externalTime + notice + timeNotice + '<section class="sp-panel"><div class="sp-panel-head"><div><h2>Assigned Task List</h2><p>' +
    assignmentCount + (filtered.length !== tasks.length ? ' · ' + filtered.length + ' match filters' : '') +
    '</p></div><div>' + create + '</div></div>' + controls +
    (filtered.length ? '<div class="sp-scroll"><table class="sp-table"><thead><tr><th scope="col">Task</th><th scope="col">Company</th>' +
      '<th scope="col">Project</th><th scope="col">Application</th><th scope="col">Source</th><th scope="col">Status</th>' +
      '<th scope="col">Priority</th><th scope="col">Due</th><th scope="col">Own time</th></tr></thead><tbody>' +
      rows + '</tbody></table></div>' : '<p class="sp-empty">' + empty + '</p>') + metadata + '</section>';
  return renderSupportStaffPage({ ...heading, body });
}

/** Merge display totals only. Fresh assignment/eligibility metadata is never
 * replaced by the older, slower time response. */
export function mergeSupportPersonalTotals(base, supplement) {
  if (workspaceIdentity(base) !== workspaceIdentity(supplement))
    throw identityError("Your Support permissions changed. Refreshing your workspace.", 409, "SUPPORT_ROLE_CHANGED");
  const catalog = supportMyTaskCatalog(base), incoming = supportMyTaskCatalog(supplement);
  if (!supportTaskCatalogActionable(catalog) || !supportTaskCatalogActionable(incoming) ||
      !base.ownTimeScopeRevision || base.ownTimeScopeRevision !== supplement.ownTimeScopeRevision ||
      incoming.erpSite !== base.erpSite || incoming.erpUser !== base.erpUser) return null;
  const ids = rows => rows.map(row => row.erpTaskId || row.id).sort();
  if (JSON.stringify(ids(catalog.tasks)) !== JSON.stringify(ids(incoming.tasks))) return null;
  const times = new Map(incoming.tasks.map(row => [row.erpTaskId || row.id, row]));
  const merge = row => {
    const time = times.get(row.erpTaskId || row.id);
    const verified = time?.ownTimeStatus === "verified" && Number.isFinite(time.ownTimeSeconds) && time.ownTimeSeconds >= 0;
    return { ...row, ownTimeSeconds: verified ? time.ownTimeSeconds : null, ownTimeStatus: verified ? "verified" : "unavailable" };
  };
  return { ...base, ownTimeDeferred: false, tasks: (base.tasks || []).map(merge),
    catalog: { ...catalog, tasks: catalog.tasks.map(merge),
      ownTimeStatus: incoming.ownTimeStatus === "verified" && incoming.tasks.every(row =>
        row.ownTimeStatus === "verified" && Number.isFinite(row.ownTimeSeconds) && row.ownTimeSeconds >= 0)
        ? "verified" : "unavailable" } };
}

/**
 * One bounded supplemental read per exact session, identity and assignment
 * scope. This cache is presentation-only; it is never used to authorize work.
 * Workspace refreshes revalidate assignments independently. Reuse neither
 * restarts the expensive proof nor replaces row metadata, filters or forms.
 */
export function createSupportPersonalTotalsCoordinator({ request, onChange = () => {},
  now = () => Date.now(), reuseMs = 300000 } = {}) {
  if (typeof request !== "function" || typeof onChange !== "function" || !Number.isFinite(reuseMs) || reuseMs < 0)
    throw new TypeError("A scoped personal-time reader is required.");
  let current = null;
  const reset = () => { current?.pending?.controller.abort(); current = null; };
  const publish = (entry, status) => {
    if (current !== entry || !entry.latest?.isCurrent()) return;
    const { workspace } = entry.latest;
    const merged = entry.cache ? mergeSupportPersonalTotals(workspace.myTasks, entry.cache.response) : null;
    onChange({ ...workspace, myTasks: merged || workspace.myTasks }, {
      status, loading: status === "loading", verifiedAt: entry.cache?.verifiedAt ?? null,
      error: entry.error || "", reused: Boolean(entry.cache),
    });
  };
  const start = entry => {
    if (current !== entry || entry.pending || !entry.latest?.isCurrent()) return entry.pending?.promise || Promise.resolve();
    const version = entry.version, controller = new AbortController();
    entry.error = ""; entry.lastAttemptAt = now();
    const work = { controller, promise: null };
    entry.pending = work;
    publish(entry, "loading");
    work.promise = Promise.resolve().then(() => request("/api/support/my-tasks?include_time=1", {
      auth: true, sessionToken: entry.token, signal: controller.signal, allowPhpFallback: false,
    })).then(response => {
      if (current !== entry || controller.signal.aborted || entry.version !== version) return;
      const merged = mergeSupportPersonalTotals(entry.latest.workspace.myTasks, response);
      if (!merged || merged.catalog.ownTimeStatus !== "verified") {
        entry.cache = null;
        entry.error = !merged ? "Assignments changed while recorded time was loading. Select Refresh to verify the current list."
          : "Recorded time could not be verified. Select Refresh to retry.";
        publish(entry, "unavailable"); return;
      }
      entry.cache = { response, at: now(), verifiedAt: Number.isFinite(response.catalog?.verifiedAt)
        ? response.catalog.verifiedAt : now() };
      publish(entry, "verified");
    }).catch(error => {
      if (current !== entry || controller.signal.aborted || entry.version !== version) return;
      if ([401, 403, 409].includes(error?.status)) {
        entry.cache = null; entry.latest?.onAccessLost?.(error); return;
      }
      entry.error = error?.message || "Recorded time could not be loaded. Select Refresh to retry.";
      publish(entry, "unavailable");
    }).finally(() => { if (entry.pending === work) entry.pending = null; }).then(() => {
      // A confirmed time write invalidates an in-flight older proof. Finish it
      // once, then start one new proof only after a current fresh catalog exists.
      if (current === entry && entry.version !== version && entry.latest?.isCurrent()) return start(entry);
    });
    return work.promise;
  };
  const update = (workspace, { sessionToken, refresh = false, isCurrent = () => true, onAccessLost = () => {} } = {}) => {
    const myTasks = workspace?.myTasks;
    if (!workspace?.access?.isStaff || !sessionToken) { reset(); return Promise.resolve(); }
    if (!myTasks || !supportTaskCatalogActionable(supportMyTaskCatalog(myTasks))) return Promise.resolve();
    if (!myTasks.ownTimeDeferred) return Promise.resolve();
    if (!myTasks.ownTimeScopeRevision) {
      onChange(workspace, { status: "unavailable", loading: false, verifiedAt: null,
        error: "Recorded-time scope could not be verified. Select Refresh to retry." });
      return Promise.resolve();
    }
    const key = JSON.stringify([sessionToken, workspaceIdentity(myTasks), myTasks.ownTimeScopeRevision]);
    if (current?.key !== key) {
      reset();
      current = { key, token: sessionToken, version: 0, cache: null, pending: null, lastAttemptAt: null, error: "" };
    }
    const entry = current;
    entry.latest = { workspace, isCurrent, onAccessLost };
    if (entry.pending) { publish(entry, "loading"); return entry.pending.promise; }
    const recent = entry.cache ? now() - entry.cache.at < reuseMs
      : entry.lastAttemptAt !== null && now() - entry.lastAttemptAt < reuseMs;
    if (!refresh && recent) { publish(entry, entry.cache ? "verified" : "unavailable"); return Promise.resolve(); }
    return start(entry);
  };
  const invalidate = () => {
    if (!current) return;
    current.version++; current.cache = null; current.lastAttemptAt = null; current.error = "";
  };
  return Object.freeze({ update, invalidate, reset });
}

export function supportPersonalTimeMessage(state = {}) {
  const at = Number.isFinite(state.verifiedAt) ? new Date(state.verifiedAt).toLocaleString() : "";
  if (state.status === "loading") return at
    ? "Updating recorded time. Showing values last verified at " + at + "; they may be out of date."
    : "Recorded time is loading. Your tasks are ready to use.";
  if (state.status === "verified" && at) return "Recorded time verified at " + at + ". Refresh to retrieve later entries.";
  if (state.status === "unavailable") return at
    ? "Recorded time could not be refreshed. Showing values last verified at " + at + "; they may be out of date. Select Refresh to retry."
    : state.error || "Recorded time is unavailable. Your assigned tasks remain available. Select Refresh to retry.";
  return "";
}
