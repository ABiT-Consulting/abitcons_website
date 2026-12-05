/* ABiT Support: data-driven presentation. No demo records or fabricated KPIs. */
import { supportDateLabel } from "./support-activity-ui.js";
const esc = (value) => String(value ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
const short = (value, max=58) => { const s=String(value || ""); return s.length>max ? s.slice(0,max-1)+"…" : s; };
const count = (list, fn) => list.filter(fn).length;
export const taskState = (value) => {
  const s = String(value || "").toLowerCase().trim();
  if (["completed","closed","resolved","done"].includes(s)) return "completed";
  if (["working","in progress","pending","started"].includes(s)) return "working";
  if (["blocked","hold","on hold"].includes(s)) return "blocked";
  if (["cancelled","canceled"].includes(s)) return "cancelled";
  return "open";
};
const dateText = value => supportDateLabel(value, { empty: "Not set" });
export const statusPill = (status) => '<span class="sp-status sp-status--'+taskState(status)+'">'+esc(status||"Open")+'</span>';
const initials = (name) => String(name||"AB").split(/\s+/).filter(Boolean).slice(0,2).map(x=>x[0]).join("").toUpperCase();
const avatar = (name) => '<span class="sp-avatar">'+esc(initials(name))+'</span>';
const bar = (pct) => '<span class="sp-progress"><i style="width:'+Math.min(100,Math.max(0,Number(pct)||0))+'%"></i></span>';
export const icon = (name) => {
  const paths={
    building:'<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h2m4 0h2M8 11h2m4 0h2M10 21v-5h4v5"/>',
    folder:'<path d="M3 7V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    tasks:'<rect x="3" y="4" width="18" height="17" rx="3"/><path d="m7 12 3 3 6-7"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
    bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
    search:'<circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/>',
    sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2"/>',
    moon:'<path d="M20 15a8 8 0 0 1-11-11 8 8 0 1 0 11 11z"/>',
    menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
    user:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
    plus:'<path d="M12 4v16M4 12h16"/>',
    home:'<path d="m3 10 9-7 9 7v11h-7v-7h-4v7H3z"/>',
    chevron:'<path d="m9 6 6 6-6 6"/>',
    chat:'<path d="M4 4h16v13H9l-5 4zM8 9h8m-8 4h6"/>',
    refresh:'<path d="M20 11a8 8 0 0 0-14-5L4 8m0-5v5h5M4 13a8 8 0 0 0 14 5l2-2m0 5v-5h-5"/>'
  };
  return '<svg viewBox="0 0 24 24" class="sp-icon" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(paths[name]||paths.tasks)+'</svg>';
};
const metrics = (items) => '<div class="sp-metrics">'+items.map((m)=>
  '<article class="sp-metric"><span class="sp-metric-icon sp-metric-icon--'+m.tone+'">'+icon(m.icon)+'</span>'+
  '<div><div class="sp-metric-label">'+esc(m.label)+'</div><div class="sp-metric-value">'+esc(m.value)+
  '</div><div class="sp-metric-note">'+esc(m.note||"Live ERPNext data")+'</div></div></article>').join("")+'</div>';
const hero = (eyebrow, title, subtitle) => '<header class="sp-hero"><div class="sp-hero-copy">'+
  '<span class="sp-eyebrow">'+esc(eyebrow)+'</span><h1>'+esc(title)+'</h1><p>'+esc(subtitle)+'</p></div>'+
  '<div class="sp-hero-decoration" aria-hidden="true"><i></i><i></i><i></i></div></header>';
const panel = (heading, subtitle, content, extra="") =>
  '<section class="sp-panel"><div class="sp-panel-head"><div><h2>'+esc(heading)+'</h2><p>'+esc(subtitle)+'</p></div>'+extra+
  '</div>'+content+'</section>';
const percent = (a,b) => b ? Math.round(a/b*100) : 0;
// Row actions are presentation only. The selected task is verified again by the
// existing assignment API before any command can be submitted.
export function supportTaskAssignmentAction(task, { isAdmin = false, actionable = true, knownAssigned = false } = {}) {
  const taskId = task?.erpTaskId || task?.id;
  if (isAdmin !== true || actionable !== true || task?.available === false ||
      typeof taskId !== "string" || !taskId.trim() || taskId.length > 200 || /[\u0000-\u001f\u007f]/u.test(taskId)) return null;
  // Match known native assignment exclusions before offering the row action.
  // The server still rechecks the current Task, Project and recipient authority.
  if ([task.stage, task.status].some(value =>
    /^(completed|closed|resolved|done|cancelled|canceled|hold|on hold|on-hold)$/i.test(String(value || "").trim()))) return null;
  const assignedTo = typeof task.assignedTo === "string" ? task.assignedTo.trim() : "";
  const assigned = knownAssigned === true || Array.isArray(task.assignedUsers) &&
    task.assignedUsers.some(value => typeof value === "string" && value.trim()) ||
    Boolean(assignedTo && !/^(unassigned|not assigned|none|—|-)$/i.test(assignedTo));
  return { taskId, action: assigned ? "REASSIGN" : "ASSIGN", label: assigned ? "Reassign" : "Assign" };
}
export function renderSupportTaskAssignmentAction(task, options) {
  const action = supportTaskAssignmentAction(task, options);
  return action ? '<button class="sp-row-action" type="button" data-support-assign-task="' + esc(action.taskId) +
    '" data-support-assignment-action="' + action.action + '" aria-label="' + esc(action.label + " " + action.taskId) +
    '">' + action.label + '</button>' : "";
}
// Native choices and the optimistic version are loaded only after this contextual action.
export function supportTaskStatusAction(task, { identity, actionable = true } = {}) {
  const taskId = task?.erpTaskId || task?.id, roles = identity?.roles || [], capabilities = identity?.capabilities || [];
  const staff = identity?.accountKind === "Staff" && Array.isArray(roles) && roles.includes("Assignee") &&
    !roles.includes("Client") && Array.isArray(capabilities) && capabilities.includes("staff:tasks:read") &&
    capabilities.includes("staff:task:status") && !capabilities.includes("client:portal") &&
    roles.includes("Admin") === capabilities.includes("admin:manage");
  if (!staff || actionable !== true || !identity.erpSite || !identity.erpUser || task?.available === false ||
      typeof taskId !== "string" || !taskId.trim() || taskId.length > 200 || /[\u0000-\u001f\u007f]/u.test(taskId)) return null;
  if (!roles.includes("Admin") && task.assignedTo !== identity.erpUser &&
      !(Array.isArray(task.assignedUsers) && task.assignedUsers.includes(identity.erpUser))) return null;
  return { taskId, label: "Change status" };
}
export function renderSupportTaskStatusAction(task, options) {
  const action = supportTaskStatusAction(task, options);
  return action ? '<button class="sp-row-action" type="button" data-support-status-task="' + esc(action.taskId) +
    '" aria-label="Change status of ' + esc(action.taskId) + '">Change status</button>' : "";
}
const isAssignmentAdmin = identity => identity?.accountKind === "Staff" &&
  Array.isArray(identity.roles) && identity.roles.includes("Admin") && identity.roles.includes("Assignee") && !identity.roles.includes("Client") &&
  Array.isArray(identity.capabilities) && identity.capabilities.includes("admin:manage") && identity.capabilities.includes("staff:tasks:read") &&
  !identity.capabilities.includes("client:portal");
const taskRow = (task, admin=false, canAssign=false, statusIdentity=null) => {
  const id = task.erpTaskId||task.id;
  return '<tr data-admin-task-company="'+esc(task.company||"")+'" data-admin-task-status="'+esc(task.stage||"Open")+'" data-support-row>'+
   '<td><button class="sp-task-link" type="button" data-admin-open-task="'+esc(id)+'"><strong>'+esc(short(task.title,76))+'</strong><small>'+esc(id)+'</small></button></td>'+
   (admin?'<td>'+esc(short(task.company,32))+'</td>':"")+
   '<td>'+esc(short(task.project,30))+'</td><td>'+statusPill(task.stage)+'</td>'+
   '<td><div class="sp-assignee">'+avatar(task.assignedTo||"Unassigned")+'<span>'+esc(task.assignedTo||"Unassigned")+'</span></div></td>'+
   '<td>'+esc(dateText(task.deadline))+'</td>'+
   (admin?'<td><div class="support-task-row-actions">'+renderSupportTaskAssignmentAction(task,{isAdmin:canAssign})+
     '<button class="sp-row-action" type="button" data-admin-notify-task="'+esc(id)+'">Notify</button>'+
     renderSupportTaskStatusAction(task,{identity:statusIdentity,actionable:canAssign})+'</div></td>':"")+'</tr>';
};

export function supportAdminTaskSelection(tasks = [], filters = {}) {
  const source = Array.isArray(tasks) ? tasks : [], query = String(filters.query || "").trim().toLowerCase();
  const matching = source.filter(task => (!filters.company || task.company === filters.company) &&
    (!filters.status || (task.stage || "Open") === filters.status) && (!query ||
      [task.id, task.erpTaskId, task.title, task.company, task.project, task.stage, task.assignedTo, task.priority, task.deadline, dateText(task.deadline)]
        .map(value => String(value || "")).join(" ").toLowerCase().includes(query)));
  return { total: source.length, matched: matching.length, visible: matching.slice(0, 80) };
}
export function renderSupportAdminTaskResults(tasks, filters = {}, canAssign = false, statusIdentity = null) {
  const selection = supportAdminTaskSelection(tasks, filters);
  const count = selection.matched > 80 ? "Showing the latest 80 of " + selection.matched + " matching tasks. Open Tasks to view all."
    : "Showing " + selection.matched + " matching task(s) from " + selection.total + " support task(s).";
  return '<p role="status" data-admin-task-match-count>'+esc(count)+'</p>' +
    '<div class="sp-scroll"><table class="sp-table sp-task-table"><thead><tr><th>Task</th><th>Company</th><th>Project</th><th>Status</th><th>Assigned to</th><th>Due</th><th></th></tr></thead>'+
    '<tbody>'+selection.visible.map(task=>taskRow(task,true,canAssign,statusIdentity)).join("")+'</tbody></table></div>'+
    (selection.matched ? "" : '<p class="sp-empty" data-admin-task-empty>No tasks match these filters.</p>');
}

export function renderSupportAdminDashboard(overview, user, personal = null, filtersState = {}) {
  const canAssign = isAssignmentAdmin(overview) && isAssignmentAdmin(user);
  const companies=overview.companies||[], projects=overview.projects||[], tasks=overview.tasks||[];
  const n={open:0,working:0,completed:0,blocked:0,cancelled:0};
  tasks.forEach(t=>{n[taskState(t.stage)]++;});
  const names=["open","working","completed","blocked","cancelled"];
  const labels=["Open","In progress","Completed","Blocked","Cancelled"];
  const colors=["#f34454","#3986fb","#13ba81","#f6b53c","#778aa8"];
  let x=0;
  const gradient=names.map((k,i)=>{const next=x+(tasks.length?n[k]*100/tasks.length:0);
    const stop=colors[i]+" "+x.toFixed(2)+"% "+next.toFixed(2)+"%";x=next;return stop;}).join(",");
  // Use the same status grouping as the summary instead of the legacy
  // server aggregate, which classifies Overdue and Pending Review differently.
  const openByCompany = new Map();
  tasks.forEach(task => {
    if (taskState(task.stage) === "open") openByCompany.set(task.company, (openByCompany.get(task.company) || 0) + 1);
  });
  const rows=companies.map(c=>{
    const progress=percent(c.completedTasks,c.totalTasks);
    return '<tr data-admin-company-row="'+esc(c.name)+'" data-support-company-search="'+esc([c.name,c.id].filter(Boolean).join(" "))+'"><td><button type="button" class="sp-company-btn" data-select-company="'+esc(c.name)+'">'+
       avatar(c.name)+'<span>'+esc(c.name)+'</span></button></td><td>'+c.projectCount+'</td><td>'+c.totalTasks+'</td>'+
       '<td><div class="sp-progress-cell">'+bar(progress)+'<span>'+progress+'%</span></div></td><td>'+(openByCompany.get(c.name) || 0)+
       '</td><td>'+c.completedTasks+'</td><td><span class="sp-status sp-status--completed">Support enabled</span></td></tr>';
  }).join("");
  const companyTable='<div class="sp-scroll"><table class="sp-table"><thead><tr><th>Company</th><th>Projects</th><th>Tasks</th><th>Progress</th><th>Open</th><th>Done</th><th>Status</th></tr></thead>'+
    '<tbody>'+rows+'</tbody></table></div>';
  const statusLegend=names.map((k,i)=>'<div class="sp-legend-line"><span><i style="background:'+colors[i]+'"></i>'+labels[i]+
    '</span><strong>'+n[k]+'</strong><small>'+percent(n[k],tasks.length)+'%</small></div>').join("");
  const statusHtml='<div class="sp-donut-layout"><div class="sp-donut" style="background:conic-gradient('+
    (tasks.length?gradient:"#344860 0 100%")+')"><div class="sp-donut-core"><strong>'+tasks.length+
    '</strong><small>Total tasks</small></div></div><div class="sp-legend">'+statusLegend+'</div></div>';
  const recent=tasks.slice(0,4);
  const alerts='<div class="sp-activity"><div class="sp-activity-title">'+icon("bell")+
    '<strong>Latest support activity</strong></div>'+
    (recent.map(t=>'<button type="button" class="sp-activity-item" data-admin-open-task="'+esc(t.erpTaskId||t.id)+'">'+
      '<i class="sp-activity-dot"></i><span>'+esc(short(t.title,43))+
      '<small>'+esc(t.company||"")+' · '+esc(t.stage||"Open")+'</small></span></button>').join("")||
    '<div class="sp-empty">No task activity yet.</div>')+'</div>';
  const companySection=panel("Companies overview","Project and task health across all support-enabled companies.",
    companyTable,'<button class="sp-plain-btn" type="button" data-admin-scroll-tasks>View tasks '+icon("chevron")+'</button>');
  const statSection=panel("Task status","Live ERPNext task status breakdown.",statusHtml+alerts);
  // Personal assignments come only from the current server-scoped My Tasks response.
  const mine=Array.isArray(personal?.tasks) ? personal.tasks : [];
  const mineHtml=personal?.error ? '<p class="sp-empty" role="status">'+esc(personal.error)+'</p>' :
    mine.length?mine.slice(0,6).map(t=>{
      const open='<button type="button" class="sp-my-task" data-admin-open-task="'+esc(t.erpTaskId||t.id)+'">'+
        '<span class="sp-state-dot sp-state-dot--'+taskState(t.stage)+'"></span><span><strong>'+esc(short(t.title,50))+
        '</strong><small>'+esc(t.company)+' · '+esc(t.project)+'</small></span>'+statusPill(t.stage)+'</button>';
      const assign=renderSupportTaskAssignmentAction(t,{isAdmin:canAssign,actionable:personal?.actionable!==false,knownAssigned:true});
      const changeStatus=renderSupportTaskStatusAction(t,{identity:canAssign?user:null,actionable:personal?.actionable!==false});
      return assign||changeStatus?'<div class="support-admin-personal-row">'+open+assign+changeStatus+'</div>':open;
    }).join(""):
    '<p class="sp-empty">'+(personal?'No ERP tasks currently assigned to your user.':'Assigned tasks have not been loaded.')+'</p>';
  const projectsHtml=projects.slice(0,8).map(p=>
    '<div class="sp-project-row"><div><strong>'+esc(p.title)+'</strong><small>'+esc(p.company)+' · '+esc(p.stage)+'</small></div>'+
    bar(p.progress)+'<span>'+Math.round(Number(p.progress)||0)+'%</span></div>').join("")||
    '<p class="sp-empty">No projects linked to support-enabled companies.</p>';
  const filters='<div class="sp-filter-row"><select data-admin-company aria-label="Filter by company"><option value="">All companies</option>'+
    [...new Set([...companies.map(c=>c.name), ...(filtersState.company?[filtersState.company]:[])])].map(name=>'<option value="'+esc(name)+'"'+(filtersState.company===name?' selected':'')+'>'+esc(name)+'</option>').join("")+
    '</select><select data-admin-status aria-label="Filter by task status"><option value="">All statuses</option>'+
    [...new Set([...tasks.map(t=>t.stage||"Open"), ...(filtersState.status?[filtersState.status]:[])])].sort().map(st=>'<option value="'+esc(st)+'"'+(filtersState.status===st?' selected':'')+'>'+esc(st)+'</option>').join("")+'</select></div>';
  const taskTable='<div data-admin-task-results>'+renderSupportAdminTaskResults(tasks,filtersState,canAssign,canAssign?user:null)+'</div>';
  const taskPanel='<div id="sp-admin-tasks">'+panel("Recent support tasks","Filters include every support task; the latest 80 matching tasks are shown.",filters+taskTable)+'</div>';
  return hero("SUPPORT OPERATIONS","Welcome back, "+(user?.name||user?.login||"Support Admin"),
      "Every support company, project and task in one place.")+
    metrics([{label:"Support companies",value:companies.length,icon:"building",tone:"blue",note:"Enabled customer workspaces"},
      {label:"Active projects",value:projects.length,icon:"folder",tone:"blue",note:"ERP-linked projects"},
      {label:"All support tasks",value:tasks.length,icon:"tasks",tone:"green",note:n.completed+" completed"},
      {label:"Open tasks",value:n.open,icon:"clock",tone:"red",note:n.working+" in progress"}])+
    '<div class="sp-columns"><div>'+companySection+'</div><div>'+statSection+'</div></div>'+
    taskPanel+'<div class="sp-columns sp-columns--secondary">'+panel("Projects snapshot","Live progress from ERPNext.",projectsHtml)+
    panel("My assigned tasks","Tasks assigned specifically to your ERP user.",mineHtml,'<button type="button" class="sp-plain-btn" data-admin-go-my-tasks>View all My Tasks '+icon("chevron")+'</button>')+'</div>'+
    '<div class="support-admin-notice" role="status" data-admin-notice hidden></div>';
}

export function renderSupportClientDashboard(overview, user) {
  const projects=overview.projects||[], tasks=overview.tasks||[];
  const n={open:0,working:0,completed:0,blocked:0,cancelled:0};
  tasks.forEach(t=>n[taskState(t.stage)]++);
  const company=user?.company?.name||overview.companyName||"your company";
  const projectRows=projects.map(p=>
    '<tr><td><div class="sp-project-name">'+avatar(p.title)+'<span><strong>'+esc(p.title)+'</strong><small>'+esc(p.erpProjectId||p.id)+'</small></span></div></td>'+
    '<td>'+esc(p.stage||"Active")+'</td><td><div class="sp-progress-cell">'+bar(p.progress)+'<small>'+Math.round(Number(p.progress)||0)+'%</small></div></td>'+
    '<td>'+p.openTasks+'</td><td>'+statusPill(p.stage||"Active")+'</td></tr>').join("");
  const projectsHtml='<div class="sp-scroll"><table class="sp-table"><thead><tr><th>Project</th><th>Stage</th><th>Progress</th><th>Open tasks</th><th>Status</th></tr></thead>'+
    '<tbody>'+projectRows+'</tbody></table></div>';
  const names=["open","working","completed","blocked","cancelled"];
  const colors=["#f34454","#3986fb","#13ba81","#f6b53c","#778aa8"];
  let x=0;
  const gradient=names.map((k,i)=>{const next=x+(tasks.length?n[k]*100/tasks.length:0);
    const stop=colors[i]+" "+x.toFixed(2)+"% "+next.toFixed(2)+"%"; x=next; return stop;}).join(",");
  const donut='<div class="sp-donut-layout"><div class="sp-donut" style="background:conic-gradient('+
    (tasks.length?gradient:"#344860 0 100%")+')"><div class="sp-donut-core"><strong>'+tasks.length+
    '</strong><small>Total tickets</small></div></div><div class="sp-legend">'+
    names.map((key,i)=>'<div class="sp-legend-line"><span><i style="background:'+colors[i]+'"></i>'+
      ["Open","In progress","Resolved","Blocked","Cancelled"][i]+'</span><strong>'+n[key]+'</strong><small>'+
      percent(n[key],tasks.length)+'%</small></div>').join("")+'</div></div>';
  const recent='<div class="sp-timeline">'+tasks.slice(0,5).map(t=>
    '<button type="button" data-admin-open-task="'+esc(t.erpTaskId||t.id)+'">'+
    '<span class="sp-state-dot sp-state-dot--'+taskState(t.stage)+'"></span><span><strong>'+
    esc(short(t.title,62))+'</strong><small>'+esc(t.project)+' · '+esc(t.stage||"Open")+
    ' · Updated '+esc(dateText(t.updatedAt))+'</small></span></button>').join("")+
    (tasks.length===0?'<p class="sp-empty">No task activity yet.</p>':"")+'</div>';
  const projectPanel=panel("Active projects","Your ERP-linked projects and progress.",projectsHtml,
    '<button type="button" class="sp-plain-btn" data-client-go-projects>View projects '+icon("chevron")+'</button>');
  const statusPanel=panel("Ticket status","Live overview of your support tasks.",donut);
  const taskTable='<div class="sp-scroll"><table class="sp-table sp-task-table"><thead>'+
    '<tr><th>Task</th><th>Project</th><th>Status</th><th>Assigned to</th><th>Due</th></tr></thead><tbody>'+
    tasks.slice(0,15).map(t=>taskRow(t,false)).join("")+'</tbody></table></div>';
  return hero("CLIENT WORKSPACE","Welcome back, "+company,
      "Track your projects, follow task progress and collaborate with ABiT Support.")+
    metrics([{label:"Active projects",value:projects.length,icon:"folder",tone:"blue",note:"Mapped to your company"},
      {label:"Total support tasks",value:tasks.length,icon:"tasks",tone:"blue",note:"All ERP task statuses"},
      {label:"Resolved tasks",value:n.completed,icon:"tasks",tone:"green",note:percent(n.completed,tasks.length)+"% complete"},
      {label:"Open tasks",value:n.open,icon:"clock",tone:"red",note:n.working+" in progress"}])+
    '<div class="sp-columns"><div>'+projectPanel+'</div><div>'+statusPanel+'</div></div>'+
    '<div class="sp-columns sp-columns--secondary"><div>'+
    panel("My support tickets","Latest tickets and their assigned team members.",taskTable,
      '<button type="button" class="sp-plain-btn" data-client-go-tasks>View all '+icon("chevron")+'</button>')+
    '</div><div>'+panel("Recent activity","Latest ERPNext updates on your tasks.",recent)+'</div></div>';
}

export function renderSupportSidebar(overview, admin) {
  const items=admin?(overview.companies||[]).map(c=>({
    name:c.name,count:c.totalTasks,company:c.name
  })):(overview.projects||[]).map(p=>({
    name:p.title,count:p.openTasks,project:p.erpProjectId||p.id
  }));
  return '<div class="sp-sidebar-section"><h3>'+ (admin?"CUSTOMER COMPANIES":"MY PROJECTS")+'</h3>'+
    items.slice(0,12).map(item=>
    '<button class="sp-sidebar-link" type="button" '+(admin?'data-select-company="'+esc(item.company)+'"':
      'data-client-go-projects')+'>'+avatar(item.name)+'<span>'+esc(short(item.name,28))+
    '</span><b>'+item.count+'</b></button>').join("")+
    '<button class="sp-sidebar-all" type="button" data-sidebar-open-list="'+(admin?"dashboard":"projects")+'">'+
    (admin?"View all companies":"View all projects")+' '+icon("chevron")+'</button></div>';
}
