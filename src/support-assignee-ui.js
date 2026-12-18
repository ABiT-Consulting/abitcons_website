import { icon, statusPill, taskState } from "./support-dashboard-ui.js";
import {
  supportWorkspaceAccess, supportMyTaskCatalog, supportTaskCatalogActionable,
  renderSupportStaffPage, renderSupportStaffError, ownTaskTime, supportPersonalTimeMessage,
  supportExternalTimeUrl,
} from "./support-staff-ui.js";

const esc = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const text = value => typeof value === "string" ? value : "";
const validId = value => typeof value === "string" && Boolean(value.trim()) &&
  value === value.trim() && value.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(value);
const validDay = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return "";
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : "";
};
const dubaiDay = value => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date).filter(part => part.type !== "literal").map(part => [part.type, part.value]));
  return parts.year + "-" + parts.month + "-" + parts.day;
};
const dateLabel = value => value ? new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Dubai",
}).format(new Date(value + "T00:00:00Z")) : "No due date";
const priorityRank = value => ({ urgent: 0, critical: 0, high: 1, medium: 2, normal: 2, low: 3 })[text(value).toLowerCase()] ?? 4;
const verifiedTime = task => task.ownTimeStatus === "verified" && Number.isFinite(task.ownTimeSeconds) && task.ownTimeSeconds >= 0;
const duration = seconds => {
  const rounded = Math.round(seconds);
  return Math.floor(rounded / 3600) + "h " + Math.floor(rounded % 3600 / 60) + "m " + rounded % 60 + "s";
};
const compareDue = (a, b) => (a.dueDay || "9999").localeCompare(b.dueDay || "9999");
const countRows = rows => ({
  assigned: rows.length,
  outstanding: rows.filter(row => row.outstanding).length,
  overdue: rows.filter(row => row.overdue).length,
  dueToday: rows.filter(row => row.dueToday && row.outstanding).length,
  completed: rows.filter(row => row.state === "completed").length,
  cancelled: rows.filter(row => row.state === "cancelled").length,
  projects: new Set(rows.map(row => row.projectId).filter(Boolean)).size,
});
const timeSummary = (rows, partial, timeState = {}) => {
  const verified = rows.filter(verifiedTime);
  const seconds = verified.reduce((sum, row) => sum + row.ownTimeSeconds, 0);
  const complete = rows.length > 0 && !partial && verified.length === rows.length && Number.isFinite(seconds);
  return {
    complete, seconds: complete ? seconds : null, verified: verified.length, count: rows.length,
    value: !rows.length ? "—" : complete ? duration(seconds) : timeState.status === "loading" ? "Loading…" : "Unavailable",
    detail: !rows.length ? "No current assigned tasks in this view."
      : complete ? "All recorded dates · " + rows.length + " currently assigned task(s)."
      : partial ? "The assignment list is incomplete. A full time total is unavailable."
      : verified.length + " of " + rows.length + " assigned task time totals verified.",
    message: supportPersonalTimeMessage(timeState),
  };
};
const scopeFailure = (authorized, error) => ({ authorized, valid: false, error });

/**
 * Personal presentation only. Input must be the current server-bound personal
 * catalog; no company/project aggregate or client-supplied identity is a source.
 * Completed/time values describe current assignments, never lifetime throughput.
 */
export function supportAssigneeModel(personal, { identity = personal, filters = {}, now = Date.now(), timeState = {} } = {}) {
  if (supportWorkspaceAccess(identity).kind !== "Assignee" || !validId(identity?.erpUser) || !text(identity?.erpSite))
    return scopeFailure(false, "Your personal workspace permissions could not be verified.");
  if (!personal) return scopeFailure(true, "Your assigned work has not been loaded. Refresh to try again.");
  if (supportWorkspaceAccess(personal).kind !== "Assignee" || personal.erpUser !== identity.erpUser ||
      personal.erpSite !== identity.erpSite)
    return scopeFailure(true, "Your assigned work no longer matches the signed-in account. Refresh your workspace.");
  const catalog = supportMyTaskCatalog(personal);
  if (catalog !== personal.catalog || catalog.schemaVersion !== "support-personal-catalog-v1" ||
      catalog.erpUser !== identity.erpUser || catalog.erpSite !== identity.erpSite)
    return scopeFailure(true, "The current assignment list could not be verified. Refresh your workspace.");
  if (!supportTaskCatalogActionable(catalog))
    return scopeFailure(true, "Current assignments could not be refreshed. Refresh before viewing personal totals.");
  const seen = new Set();
  if (catalog.tasks.some(task => {
    const id = task?.erpTaskId || task?.id;
    if (!validId(id) || task?.assignedTo !== identity.erpUser || seen.has(id)) return true;
    seen.add(id); return false;
  })) return scopeFailure(true, "The current assignment list could not be verified. Refresh your workspace.");
  const today = dubaiDay(now);
  const tasks = catalog.tasks.map(task => {
    const status = text(task.status).trim() || "Unavailable";
    const state = text(task.status).trim() ? taskState(status) : "unknown";
    const dueDay = validDay(task.dueDate);
    const outstanding = !["completed", "cancelled", "unknown"].includes(state);
    return { ...task, id: task.erpTaskId || task.id, status, state, dueDay, outstanding,
      projectId: text(task.projectId), projectName: text(task.projectName) || text(task.projectId) || "No project linked",
      priority: text(task.priority) || "Unavailable",
      overdue: outstanding && Boolean(today && dueDay && dueDay < today),
      dueToday: Boolean(today && dueDay === today), canOpen: task.available !== false,
    };
  });
  const selected = Object.fromEntries(["query", "status", "project", "priority"].map(key => [key, text(filters?.[key])]));
  const query = selected.query.trim().toLowerCase();
  const rows = tasks.filter(task => (!selected.status || task.status === selected.status) &&
    (!selected.project || task.projectId === selected.project) && (!selected.priority || task.priority === selected.priority) &&
    (!query || [task.id, task.title, task.projectId, task.projectName].some(value => text(value).toLowerCase().includes(query))));
  const partial = catalog.status !== "complete" || catalog.complete !== true ||
    (Array.isArray(catalog.missingTaskIds) && catalog.missingTaskIds.length > 0) ||
    (Array.isArray(catalog.missingProjectIds) && catalog.missingProjectIds.length > 0) ||
    (Number.isSafeInteger(catalog.counts?.assignedTasks) && catalog.counts.assignedTasks > tasks.length);
  const assignedCount = Number.isSafeInteger(catalog.counts?.assignedTasks) && catalog.counts.assignedTasks >= tasks.length
    ? catalog.counts.assignedTasks : null;
  const projectMap = new Map(), statusMap = new Map();
  rows.forEach(task => {
    if (!projectMap.has(task.projectId)) projectMap.set(task.projectId, { id: task.projectId, name: task.projectName, rows: [] });
    projectMap.get(task.projectId).rows.push(task);
    if (!statusMap.has(task.status)) statusMap.set(task.status, { label: task.status, state: task.state, count: 0 });
    statusMap.get(task.status).count++;
  });
  const projects = [...projectMap.values()].map(project => ({ ...project,
    counts: countRows(project.rows), time: timeSummary(project.rows, partial, timeState),
  })).sort((a, b) => b.counts.outstanding - a.counts.outstanding || a.name.localeCompare(b.name));
  const statuses = [...statusMap.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const attention = rows.filter(task => task.outstanding).sort((a, b) =>
    Number(b.overdue) - Number(a.overdue) || (a.overdue && b.overdue ? compareDue(a, b) : 0) ||
    Number(b.dueToday) - Number(a.dueToday) || priorityRank(a.priority) - priorityRank(b.priority) ||
    compareDue(a, b) || a.id.localeCompare(b.id));
  return { authorized: true, valid: true, tasks, rows, filters: selected, today, catalog, partial,
    assignedCount, counts: countRows(rows), projects, statuses, attention,
    time: timeSummary(rows, partial, timeState), canReadTime: supportWorkspaceAccess(identity).canRecordTime,
    externalTimeUrl: supportWorkspaceAccess(identity).canRecordTime ? supportExternalTimeUrl(identity.externalTimeTracking) : "",
  };
}

const navButton = (route, label, iconName = "chevron") => '<button type="button" class="sp-plain-btn" data-assignee-go="' +
  route + '">' + esc(label) + icon(iconName) + '</button>';
const refresh = () => '<button type="button" class="sp-plain-btn" data-staff-refresh>' + icon("refresh") + ' Refresh</button>';
const panel = (title, description, body, actions = "") => '<section class="sp-panel"><div class="sp-panel-head"><div><h2>' +
  esc(title) + '</h2><p>' + esc(description) + '</p></div>' + (actions ? '<div>' + actions + '</div>' : "") + '</div>' + body + '</section>';
const empty = message => '<p class="sp-empty" data-assignee-empty role="status">' + esc(message) + '</p>';
const scopeNotice = model => model.partial
  ? '<div class="support-staff-notice support-staff-notice--warning" role="status" data-assignee-partial><strong>Some assignments need a refresh</strong><p>' +
    esc(model.assignedCount === null ? model.tasks.length + " readable task(s)." : model.tasks.length + " of " + model.assignedCount + " assigned task(s) are readable.") +
    ' Counts cover the readable tasks only; some task or project details are unavailable.</p></div>' : "";
const scopeLine = model => '<p class="support-assignee-scope">' + icon("user") +
  '<span>Current task assignments · ' + model.tasks.length + ' readable task(s)' +
  (model.partial ? ' · Partial list' : '') + '</span><span>Due dates use Dubai time</span></p>';
const metrics = values => '<div class="support-assignee-metrics">' + values.map(value =>
  '<article class="support-assignee-metric support-assignee-metric--' + value.tone + '"><span class="support-assignee-metric__icon">' +
  icon(value.icon) + '</span><div><p>' + esc(value.label) + '</p><strong data-assignee-metric="' + value.key + '">' +
  esc(value.value) + '</strong><small>' + esc(value.note) + '</small></div></article>').join("") + '</div>';
const dueLabel = task => task.overdue ? "Overdue · " + dateLabel(task.dueDay)
  : task.dueToday && task.outstanding ? "Due today" : dateLabel(task.dueDay);
const taskButton = task => '<button type="button" class="sp-task-link" data-staff-open-task="' + esc(task.id) + '"' +
  (task.canOpen ? "" : ' disabled title="' + esc(task.unavailableReason || "This task is unavailable. Refresh to check access.") + '"') +
  '><strong>' + esc(task.title || task.id) + '</strong><small>' + esc(task.id) + '</small></button>';
const priorityPill = task => '<span class="support-assignee-priority' + (priorityRank(task.priority) <= 1 ? ' is-high' : '') + '">' +
  esc(task.priority) + '</span>';
const rowTime = (task, model, timeState) => !verifiedTime(task) && model.externalTimeUrl ? "View in DevPulse" : ownTaskTime(task, timeState);

function timePanel(model) {
  const action = model.canReadTime ? navButton("reports", "My Time Reports", "clock") : "";
  const external = model.externalTimeUrl ? '<a class="sp-plain-btn" href="' + model.externalTimeUrl +
    '" target="_blank" rel="noopener noreferrer">Open DevPulse' + icon("chevron") + '</a>' : "";
  return panel("My recorded time", "Your time on tasks in the current assignment list.",
    '<div class="support-assignee-time"><span class="support-assignee-time__icon">' + icon("clock") +
    '</span><div><strong data-assignee-time-value>' + esc(model.time.value) +
    '</strong><p data-assignee-time-detail>' + esc(model.time.detail) + '</p></div></div>' +
    '<p class="support-assignee-time-message" data-assignee-time-message role="status"' + (model.time.message ? '' : ' hidden') + '>' +
    esc(model.time.message) + '</p>' + (model.canReadTime ? '<div class="support-assignee-time-footer"><p>Use Time Reports for date ranges and your past assignments.</p>' +
      '<div class="support-staff-actions">' + action + external + '</div></div>' : ""));
}

function statusPanel(model) {
  const rows = model.statuses.map(status => '<li><div><span>' + statusPill(status.label) + '</span><strong>' + status.count +
    '<small> / ' + model.counts.assigned + '</small></strong></div><span class="support-assignee-status-track" aria-hidden="true"><i class="is-' +
    status.state + '" style="width:' + (model.counts.assigned ? status.count / model.counts.assigned * 100 : 0) +
    '%"></i></span></li>').join("");
  return panel("My task status", "Status of your currently assigned tasks.",
    rows ? '<ul class="support-assignee-status-list">' + rows + '</ul>' : empty("Your task status breakdown will appear when work is assigned."));
}

function heading(view, user, body) {
  return renderSupportStaffPage({
    id: view, title: view === "dashboard" ? "My Dashboard" : "My Reports",
    eyebrow: "My work", iconName: view === "dashboard" ? "home" : "tasks",
    description: view === "dashboard" ? "Your assigned work, priorities and recorded time."
      : "Task and project reports for " + (user?.name || user?.login || "your ERP user") + ".",
    actions: refresh(), body: '<div class="support-assignee" data-assignee-view="' + view + '">' + body + '</div>',
  });
}
function initialState(view, personal, user, options) {
  const identity = options.identity || personal;
  if (supportWorkspaceAccess(identity).kind !== "Assignee") return { html: "", model: null };
  if (options.loading) return { html: heading(view, user, '<section class="sp-panel" data-assignee-loading role="status" aria-busy="true">' +
    '<h2>Loading your assigned work</h2><p>Your current task assignments are being checked.</p></section>'), model: null };
  if (options.error) return { html: heading(view, user, renderSupportStaffError(options.error, "Your assigned work could not be loaded.")), model: null };
  const model = supportAssigneeModel(personal, options);
  if (!model.authorized) return { html: "", model: null };
  if (!model.valid) return { html: heading(view, user, renderSupportStaffError(model.error, "Your assigned work needs a refresh.")), model: null };
  return { html: null, model };
}

export function renderSupportAssigneeDashboard(personal, user, options = {}) {
  // Dashboard totals must never inherit a task-report filter.
  const state = initialState("dashboard", personal, user, { ...options, filters: {} });
  if (!state.model) return state.html;
  const model = state.model, counts = model.counts;
  const cards = metrics([
    { key: "outstanding", label: "Open work", value: counts.outstanding, note: "Tasks still to finish", icon: "tasks", tone: "blue" },
    { key: "overdue", label: "Overdue", value: counts.overdue, note: counts.dueToday + " due today", icon: "clock", tone: "red" },
    { key: "completed", label: "Completed", value: counts.completed, note: "Within current assignments", icon: "tasks", tone: "green" },
    { key: "projects", label: "My task projects", value: counts.projects, note: "Projects with assigned tasks", icon: "folder", tone: "blue" },
  ]);
  const attention = model.attention.slice(0, 6).map(task =>
    '<li data-assignee-task-row="' + esc(task.id) + '"><div class="support-assignee-focus__task">' +
    taskButton(task) + '<p>' + esc(task.projectName) + '</p></div><div class="support-assignee-focus__meta">' +
    priorityPill(task) + statusPill(task.status) + '<small class="' + (task.overdue ? 'is-overdue' : '') + '">' +
    esc(dueLabel(task)) + '</small></div></li>').join("");
  const focus = panel("What needs my attention", "Overdue work first, then tasks due today and higher priorities.",
    attention ? '<ol class="support-assignee-focus">' + attention + '</ol>'
      : empty(model.tasks.length ? "No outstanding work in your current assignments." : "No tasks are currently assigned to you."),
    navButton("my-tasks", "My Tasks"));
  const projects = model.projects.slice(0, 5).map(project => '<li><div><strong>' + esc(project.name) +
    '</strong><small>' + project.counts.assigned + ' assigned task(s)</small></div><span>' + project.counts.outstanding +
    ' open' + (project.counts.overdue ? ' · ' + project.counts.overdue + ' overdue' : '') + '</span></li>').join("");
  return heading("dashboard", user, scopeNotice(model) + scopeLine(model) + cards +
    '<div class="support-assignee-grid">' + focus + statusPanel(model) + '</div>' +
    '<div class="support-assignee-grid">' + timePanel(model) +
    panel("My project workload", "Counts include only tasks assigned to you.",
      projects ? '<ul class="support-assignee-project-list">' + projects + '</ul>' : empty("No projects are linked to your current assigned tasks."),
      navButton("task-reports", "My Reports")) + '</div>');
}

const filterOptions = (rows, valueOf, labelOf, selected, all) => {
  const values = new Map();
  rows.forEach(row => { const value = valueOf(row); if (value) values.set(value, labelOf(row) || value); });
  return '<option value="">' + esc(all) + '</option>' +
    (selected && !values.has(selected) ? '<option value="' + esc(selected) + '" selected>Previous filter is unavailable</option>' : '') +
    [...values].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => '<option value="' + esc(value) + '"' +
      (selected === value ? " selected" : "") + '>' + esc(label) + '</option>').join("");
};
function reportFilters(model) {
  const filters = model.filters;
  return '<form class="sp-filter-row support-assignee-filters" data-assignee-task-filters aria-label="Filter my task reports">' +
    '<label>Search<input type="search" name="query" value="' + esc(filters.query) + '" placeholder="Task or project"></label>' +
    '<label>Status<select name="status">' + filterOptions(model.tasks, row => row.status, row => row.status, filters.status, "All statuses") + '</select></label>' +
    '<label>Project<select name="project">' + filterOptions(model.tasks, row => row.projectId, row => row.projectName, filters.project, "All my task projects") + '</select></label>' +
    '<label>Priority<select name="priority">' + filterOptions(model.tasks, row => row.priority, row => row.priority, filters.priority, "All priorities") + '</select></label>' +
    '<div class="support-staff-actions"><button type="submit" class="sp-plain-btn">Apply filters</button>' +
    '<button type="button" class="sp-plain-btn" data-assignee-filter-reset>Reset filters</button></div></form>';
}
function projectReport(model) {
  return model.projects.length ? '<div class="sp-scroll" tabindex="0" role="region" aria-label="My project task breakdown"><table class="sp-table support-assignee-project-table">' +
    '<thead><tr><th scope="col">Project</th><th scope="col">Assigned</th><th scope="col">Open work</th><th scope="col">Overdue</th>' +
    '<th scope="col">Completed</th><th scope="col">My recorded time</th></tr></thead><tbody>' +
    model.projects.map(project => '<tr><th scope="row">' + esc(project.name) + (project.id ? '<small>' + esc(project.id) + '</small>' : '') + '</th>' +
      '<td>' + project.counts.assigned + '</td><td>' + project.counts.outstanding + '</td><td>' + project.counts.overdue + '</td><td>' +
      project.counts.completed + '</td><td><span data-assignee-project-time="' + esc(project.id) + '">' + esc(project.time.value) + '</span></td></tr>').join("") +
    '</tbody></table></div>' : empty(model.tasks.length ? "No projects match these task filters." : "Your project report will appear when tasks are assigned.");
}

export function renderSupportAssigneeReports(personal, user, options = {}) {
  const state = initialState("task-reports", personal, user, options);
  if (!state.model) return state.html;
  const model = state.model;
  const rows = model.rows.map(task => '<tr data-assignee-task-row="' + esc(task.id) + '"><td>' + taskButton(task) +
    (!task.canOpen ? '<small class="support-field-hint">Task details are unavailable. Refresh to check access.</small>' : '') +
    '</td><td>' + esc(task.projectName) + '</td><td>' + statusPill(task.status) + '</td><td>' + priorityPill(task) +
    '</td><td><span class="' + (task.overdue ? 'is-overdue' : '') + '">' + esc(dueLabel(task)) + '</span></td>' +
    '<td><span data-assignee-own-time="' + esc(task.id) + '">' + esc(rowTime(task, model, options.timeState)) + '</span></td></tr>').join("");
  const table = rows ? '<div class="sp-scroll" tabindex="0" role="region" aria-label="My assigned task report"><table class="sp-table support-assignee-task-table"><thead><tr>' +
    '<th scope="col">Task</th><th scope="col">Project</th><th scope="col">Status</th><th scope="col">Priority</th>' +
    '<th scope="col">Due date</th><th scope="col">My recorded time</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
    : empty(model.tasks.length ? "No assigned tasks match these filters." : "No tasks are currently assigned to you.");
  const cards = metrics([
    { key: "assigned", label: "Matching tasks", value: model.counts.assigned, note: "From your current assignments", icon: "tasks", tone: "blue" },
    { key: "outstanding", label: "Open work", value: model.counts.outstanding, note: model.counts.completed + " completed in this view", icon: "tasks", tone: "green" },
    { key: "overdue", label: "Overdue", value: model.counts.overdue, note: model.counts.dueToday + " due today", icon: "clock", tone: "red" },
    { key: "projects", label: "Matching projects", value: model.counts.projects, note: "With matching assigned tasks", icon: "folder", tone: "blue" },
  ]);
  return heading("task-reports", user, scopeNotice(model) + scopeLine(model) +
    panel("My report filters", "Filter your current assignments by task, project, status or priority.", reportFilters(model)) +
    cards + panel("My task report", "Showing " + model.rows.length + " of " + model.tasks.length +
      " readable assigned tasks. Recorded time includes all dates.", table, navButton("my-tasks", "My Tasks")) +
    panel("My project report", "The same task filters apply. Completed counts and time cover current assignments only.", projectReport(model)) +
    timePanel(model));
}

/** Supplementary time refresh must leave task rows, filters, focus and actions intact. */
export function patchSupportAssigneeTime(root, personal, user, options = {}) {
  if (!root?.querySelectorAll) return false;
  let patched = false;
  for (const view of ["dashboard", "task-reports"]) {
    const model = options.error || options.loading ? { valid: false }
      : supportAssigneeModel(personal, { ...options, filters: view === "dashboard" ? {} : options.filters || {} });
    for (const screen of root.querySelectorAll('[data-support-staff-screen="' + view + '"]')) {
      const set = (selector, value) => screen.querySelectorAll(selector).forEach(node => { node.textContent = value; });
      if (!model.valid) {
        set("[data-assignee-time-value]", "Unavailable");
        set("[data-assignee-time-detail]", "Refresh to verify your current assignments and recorded time.");
        set("[data-assignee-own-time]", "Unavailable");
        set("[data-assignee-project-time]", "Unavailable");
        screen.querySelectorAll("[data-assignee-time-message]").forEach(node => { node.textContent = ""; node.hidden = true; });
        continue;
      }
      set("[data-assignee-time-value]", model.time.value);
      set("[data-assignee-time-detail]", model.time.detail);
      screen.querySelectorAll("[data-assignee-time-message]").forEach(node => {
        node.textContent = model.time.message; node.hidden = !model.time.message;
      });
      const tasks = new Map(model.rows.map(task => [task.id, task]));
      screen.querySelectorAll("[data-assignee-own-time]").forEach(node => {
        const task = tasks.get(node.getAttribute("data-assignee-own-time"));
        node.textContent = task ? rowTime(task, model, options.timeState) : "Unavailable";
      });
      const projects = new Map(model.projects.map(project => [project.id, project]));
      screen.querySelectorAll("[data-assignee-project-time]").forEach(node => {
        node.textContent = projects.get(node.getAttribute("data-assignee-project-time"))?.time.value || "Unavailable";
      });
      patched = true;
    }
  }
  return patched;
}
