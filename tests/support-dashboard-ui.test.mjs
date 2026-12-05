import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {renderSupportAdminDashboard,renderSupportClientDashboard,renderSupportSidebar,taskState,supportTaskAssignmentAction,renderSupportTaskAssignmentAction,supportAdminTaskSelection,renderSupportAdminTaskResults,supportTaskStatusAction,renderSupportTaskStatusAction} from "../src/support-dashboard-ui.js";

const task={id:"TASK-SAMPLE",erpTaskId:"TASK-SAMPLE",title:"A task assigned to a developer",project:"PROJ-SAMPLE",company:"Sample Client",stage:"Working",assignedTo:"Developer One",assignedUsers:["dev@example.test"],priority:"High",deadline:"2026-11-05"};
const overview={
 companies:[{name:"Sample Client",projectCount:1,totalTasks:1,openTasks:0,inProgressTasks:1,completedTasks:0,blockedTasks:0}],
 projects:[{id:"PROJ-SAMPLE",erpProjectId:"PROJ-SAMPLE",title:"Example Project",company:"Sample Client",openTasks:1,progress:40,stage:"Open"}],
 tasks:[task]
};
test("ERP status categories stay distinct",()=>{
 assert.equal(taskState("Working"),"working");
 assert.equal(taskState("Cancelled"),"cancelled");
 assert.equal(taskState("Completed"),"completed");
});
test("admin dashboard includes live assignee, company and task controls",()=>{
 const html=renderSupportAdminDashboard(overview,{name:"Admin User",login:"admin"});
 assert.match(html,/Developer One/);
 assert.match(html,/Sample Client/);
 assert.match(html,/data-admin-notify-task/);
 assert.match(html,/Task status/);
 assert.doesNotMatch(html,/T-1042/);
});
test("client dashboard includes its own assigned task and project",()=>{
 const html=renderSupportClientDashboard(overview,{company:{name:"Sample Client"}});
 assert.match(html,/Developer One/);
 assert.match(html,/Example Project/);
 assert.match(html,/data-admin-open-task/);
});
test("sidebar is company-scoped or admin-wide",()=>{
 assert.match(renderSupportSidebar(overview,true),/Sample Client/);
 assert.match(renderSupportSidebar(overview,false),/Example Project/);
});
test("signed-out view wins over forced app grid",()=>{
 const css=readFileSync(new URL("../src/support-dashboard-ui.css",import.meta.url),"utf8");
 assert.match(css,/\.support-app-shell\[hidden\]\{display:none!important\}/);
 assert.match(css,/not\(\.support-authenticated\).*data-support-signed-in/);
});

test("support task badges use explicit status-specific classes", () => {
 const source=readFileSync(new URL("../src/main.js",import.meta.url),"utf8");
 assert.match(source,/support-task-status--' \+ normalizeTaskStatus\(stage\)/);
});
test("light and dark status palettes meet WCAG AA text contrast", () => {
 const css=readFileSync(new URL("../src/support-dashboard-ui.css",import.meta.url),"utf8");
 const section=css.split("Contrast-safe task statuses and actions for both portal roles.")[1];
 assert.ok(section,"status-specific palette definitions exist");
 const parsePalette=(text) => {
   const values={};
   for (const match of text.matchAll(/--sp-state-(completed|open|working|blocked|cancelled)-(bg|fg):\s*(#[0-9a-f]{6})/gi)) {
     values[match[1]+"-"+match[2]]=match[3];
   }
   return values;
 };
 const blocks=[...section.matchAll(/html\.support-host(?:\[data-support-theme="dark"\])?\s*\{([^}]+)\}/g)].slice(0,2);
 assert.equal(blocks.length,2,"explicit light and dark palettes");
 const lum=(hex)=>{
   const channels=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255);
   const linear=channels.map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
   return linear[0]*0.2126+linear[1]*0.7152+linear[2]*0.0722;
 };
 for(const [theme,block] of ["light","dark"].map((x,i)=>[x,blocks[i][1]])) {
   const values=parsePalette(block);
   for(const status of ["completed","open","working","blocked","cancelled"]) {
     const bg=values[status+"-bg"],fg=values[status+"-fg"];
     assert.ok(bg&&fg,theme+" "+status+" palette");
     const l1=lum(bg),l2=lum(fg);
     const ratio=(Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05);
     assert.ok(ratio>=4.5,theme+" "+status+" contrast="+ratio.toFixed(2));
   }
 }
});


const assignmentAdmin = { name: "Admin User", erpUser: "admin@example.test", accountKind: "Staff",
 roles: ["Admin", "Assignee"], capabilities: ["staff:tasks:read", "admin:manage"] };

test("Admin task rows show contextual Assign or Reassign while unavailable rows stay read-only", () => {
 const unassigned = { ...task, id: "TASK-UNASSIGNED", erpTaskId: "TASK-UNASSIGNED", assignedUsers: [], assignedTo: "Unassigned" };
 const hidden = { ...task, id: "TASK-UNAVAILABLE", erpTaskId: "TASK-UNAVAILABLE", available: false };
 const html = renderSupportAdminDashboard({ ...overview, ...assignmentAdmin, tasks: [unassigned, task, hidden] }, assignmentAdmin);
 assert.match(html, /data-support-assign-task="TASK-UNASSIGNED"[^>]*data-support-assignment-action="ASSIGN"[^>]*>Assign<\/button>/);
 assert.match(html, /data-support-assign-task="TASK-SAMPLE"[^>]*data-support-assignment-action="REASSIGN"[^>]*>Reassign<\/button>/);
 assert.doesNotMatch(html, /data-support-assign-task="TASK-UNAVAILABLE"/);
 assert.match(html, /data-admin-notify-task="TASK-SAMPLE"/);
});

test("Admin personal card uses sibling buttons with the canonical task ID", () => {
 const html = renderSupportAdminDashboard({ ...overview, ...assignmentAdmin }, assignmentAdmin, { tasks: [task] });
 const row = html.match(/<div class="support-admin-personal-row">(.*?)<\/div>/s)?.[1];
 assert.ok(row);
 assert.equal((row.match(/<button /g) || []).length, 2);
 assert.match(row, /data-admin-open-task="TASK-SAMPLE"/);
 assert.match(row, /<\/button><button[^>]*data-support-assign-task="TASK-SAMPLE"/);
 assert.doesNotMatch(renderSupportAdminDashboard({ ...overview, ...assignmentAdmin }, assignmentAdmin,
   { tasks: [task], actionable: false }).split("My assigned tasks")[1], /data-support-assign-task/);
});

test("Assignment buttons require explicit Admin context and never appear in the existing Client renderer", () => {
 assert.doesNotMatch(renderSupportClientDashboard({ ...overview, ...assignmentAdmin }, assignmentAdmin), /data-support-assign-task/);
 for (const [view,user] of [[overview,assignmentAdmin],[{...overview,...assignmentAdmin},{name:"Unverified Admin"}],
   [{...overview,...assignmentAdmin,roles:["Admin","Assignee","Client"]},assignmentAdmin]]) {
   assert.doesNotMatch(renderSupportAdminDashboard(view,user), /data-support-assign-task/);
 }
 for (const options of [{},{isAdmin:false},{isAdmin:true,actionable:false}])
   assert.equal(supportTaskAssignmentAction(task,options),null);
});

test("Assignment row identity is preserved and escaped without accepting unavailable or malformed rows", () => {
 for (const row of [{}, {id:""}, {id:17}, {id:"\u0000bad"}, {...task,available:false}])
   assert.equal(supportTaskAssignmentAction(row,{isAdmin:true}),null);
 const row = { id: 'TASK-"<unsafe>', assignedUsers: [], assignedTo: "Unassigned" };
 assert.deepEqual(supportTaskAssignmentAction(row,{isAdmin:true}),{taskId:row.id,action:"ASSIGN",label:"Assign"});
 const html = renderSupportTaskAssignmentAction(row,{isAdmin:true});
 assert.match(html,/data-support-assign-task="TASK-&quot;&lt;unsafe&gt;"/);
 assert.doesNotMatch(html,/<unsafe>/);
 assert.equal(supportTaskAssignmentAction(row,{isAdmin:true,knownAssigned:true}).action,"REASSIGN");
});

test("terminal and held task rows never offer assignment while eligible review rows remain assignable", () => {
 for (const status of ["Completed","Closed","Resolved","Done","Cancelled","Canceled","Hold","On Hold","on-hold"]) {
   assert.equal(supportTaskAssignmentAction({...task,stage:status},{isAdmin:true}),null,status);
   assert.equal(supportTaskAssignmentAction({...task,status},{isAdmin:true}),null,"native "+status);
   assert.doesNotMatch(renderSupportTaskAssignmentAction({...task,stage:status},{isAdmin:true}),/data-support-assign-task/);
 }
 for (const stage of ["Open","Working","Overdue","Pending Review","Blocked"]) {
   assert.equal(supportTaskAssignmentAction({...task,stage},{isAdmin:true}).action,"REASSIGN",stage);
 }
});

test("Admin summary and company rows classify Open, Overdue and Pending Review consistently", () => {
 const tasks = [
   {...task,id:"A",company:"Company A",stage:"Open"},
   {...task,id:"B",company:"Company A",stage:"Overdue"},
   {...task,id:"C",company:"Company B",stage:"Pending Review"},
   {...task,id:"D",company:"Company B",stage:"Working"},
   {...task,id:"E",company:"Company B",stage:"Completed"},
 ];
 const html=renderSupportAdminDashboard({...overview,tasks,companies:[
   {name:"Company A",id:"CO-A",projectCount:1,totalTasks:2,completedTasks:0,openTasks:0},
   {name:"Company B",id:"CO-B",projectCount:1,totalTasks:3,completedTasks:1,openTasks:99},
 ]},assignmentAdmin);
 assert.match(html,/sp-metric-label">Open tasks<\/div><div class="sp-metric-value">3<\/div>/);
 const rows=[...html.matchAll(/<tr data-admin-company-row="([^"]+)"[^>]*>(.*?)<\/tr>/gs)];
 const counts=Object.fromEntries(rows.map(([,name,body])=>{
   const cells=[...body.matchAll(/<td>(.*?)<\/td>/gs)].map(match=>match[1]);
   return [name,Number(cells[4])];
 }));
 assert.deepEqual(counts,{"Company A":2,"Company B":1});
 assert.equal(Object.values(counts).reduce((a,b)=>a+b,0),3);
 assert.match(html,/data-support-company-search="Company A CO-A"/);
});

test("company search metadata escapes native company text", () => {
 const html=renderSupportAdminDashboard({...overview,companies:[{...overview.companies[0],
   name:'Unsafe "><img>',id:"CO-1"}]},assignmentAdmin);
 assert.match(html,/data-support-company-search="Unsafe &quot;&gt;&lt;img&gt; CO-1"/);
 assert.doesNotMatch(html,/<img>/);
});

test("responsive Task repairs are Staff-scoped and retain scrollable tables rather than masking the page", () => {
 const css=readFileSync(new URL("../src/support-dashboard-ui.css",import.meta.url),"utf8");
 const section=css.split("/* Verified Staff layout: contain intrinsic task widths without hiding content. */")[1]
   .split("/* Signed-out form accessibility;")[0];
 assert.ok(section);
 for(const rule of section.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
   if(rule[1].trim().startsWith("@media")) continue;
   assert.match(rule[1],/#support-portal\[data-support-staff="true"\]/);
 }
 assert.match(section,/grid-template-columns:\s*minmax\(0,1fr\)/);
 assert.match(section,/overflow-wrap:\s*anywhere/);
 assert.doesNotMatch(section,/overflow(?:-x)?:\s*hidden/);
 const nav=readFileSync(new URL("../src/support-staff-ui.css",import.meta.url),"utf8")
   .split("/* The sidebar scrolls as one region; primary navigation must never collapse. */")[1];
 assert.match(nav,/data-support-staff="true"[\s\S]*flex-shrink:\s*0/);
 assert.match(nav,/@media\(min-width:761px\)/);
 assert.match(nav,/min-height:\s*50px/);
});

test("signed-out login heading and focus affordances do not restyle authenticated Client screens", () => {
 const css=readFileSync(new URL("../src/support-dashboard-ui.css",import.meta.url),"utf8")
   .split("/* Signed-out form accessibility; authenticated Client screens are unaffected. */")[1];
 assert.ok(css);
 for(const rule of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
   assert.match(rule[1],/not\(\.support-authenticated\).*\[data-support-signed-out\]/);
 }
 assert.match(css,/support-login-panel::before[\s\S]*content:\s*none/);
 assert.match(css,/support-login-heading/);
 assert.match(css,/:focus-visible[\s\S]*outline:\s*3px solid/);
 assert.match(css,/data-support-forgot-password[\s\S]*min-height:\s*44px/);
});

test("Admin company, status and text filters run over the full task set before the latest-80 window",()=>{
 const tasks=Array.from({length:90},(_,i)=>({...task,id:"TASK-"+i,erpTaskId:"TASK-"+i,title:"Ordinary "+i,company:"Company A",stage:"Open"}));
 tasks.push({...task,id:"TASK-OLDER",erpTaskId:"TASK-OLDER",title:"Older audit needle",company:"Company B",stage:"Working"});
 const unfiltered=supportAdminTaskSelection(tasks);assert.equal(unfiltered.visible.length,80);assert.equal(unfiltered.matched,91);
 const filter={company:"Company B",status:"Working",query:"audit needle"};
 const selected=supportAdminTaskSelection(tasks,filter);assert.equal(selected.matched,1);assert.equal(selected.total,91);assert.equal(selected.visible[0].id,"TASK-OLDER");
 const html=renderSupportAdminTaskResults(tasks,filter,true);assert.match(html,/data-admin-open-task="TASK-OLDER"/);assert.match(html,/Showing 1 matching task/);
 assert.match(renderSupportAdminTaskResults(tasks,{},true),/latest 80 of 91 matching/);
 assert.match(renderSupportAdminTaskResults(tasks,{query:"does not exist"},true),/No tasks match/);
 assert.equal(supportAdminTaskSelection([task],{query:"Nov"}).matched,1,"Displayed date text remains searchable");
});
test("Admin filter values survive dashboard refresh even when the current selection has no records",()=>{
 const html=renderSupportAdminDashboard({...overview,...assignmentAdmin},assignmentAdmin,null,{company:"Old Company",status:"Completed",query:"missing"});
 assert.match(html,/<option value="Old Company" selected>/);assert.match(html,/<option value="Completed" selected>/);
 assert.match(html,/No tasks match these filters/);assert.doesNotMatch(html.split('<div data-admin-task-results>')[1].split('</table>')[0],/data-admin-open-task="TASK-SAMPLE"/);
});


test("Task status actions require canonical current Staff capability and exact assignment for ordinary Assignees",()=>{
 const worker={accountKind:"Staff",roles:["Assignee"],capabilities:["staff:tasks:read","staff:task:status"],erpSite:"https://fixture.example.test",erpUser:"dev@example.test"};
 const manager={...worker,erpUser:"admin@example.test",roles:["Assignee","Admin"],capabilities:[...worker.capabilities,"admin:manage"]};
 assert.equal(supportTaskStatusAction(task,{identity:worker}).taskId,task.id);
 assert.equal(supportTaskStatusAction({...task,assignedUsers:[],assignedTo:"someone@example.test"},{identity:worker}),null);
 assert.equal(supportTaskStatusAction({...task,stage:"Completed",assignedUsers:[],assignedTo:""},{identity:manager}).taskId,task.id);
 for(const identity of [null,{...worker,capabilities:["staff:tasks:read"]},{...worker,accountKind:"Client",roles:["Client"]},
   {...manager,roles:["Assignee"]},{...worker,roles:["Assignee","Client"]}]) assert.equal(supportTaskStatusAction(task,{identity}),null);
 assert.equal(supportTaskStatusAction(task,{identity:worker,actionable:false}),null);
 assert.equal(supportTaskStatusAction({...task,available:false},{identity:manager}),null);
 const escaped=renderSupportTaskStatusAction({...task,id:'TASK-"quoted',erpTaskId:'TASK-"quoted'},{identity:manager});
 assert.match(escaped,/data-support-status-task="TASK-&quot;quoted"/);assert.doesNotMatch(escaped,/taskId.*select/);
 const filtered=renderSupportAdminTaskResults([task],{query:"developer"},true,manager);
 assert.match(filtered,/data-support-status-task="TASK-SAMPLE"/);
});
