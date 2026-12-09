import test from "node:test";
import assert from "node:assert/strict";
import { supportWorkspaceAccess, supportTabFor, loadVerifiedSupportWorkspace, loadSupportWorkspaceOverview, loadSupportPersonalCatalog, createSupportPersonalTotalsCoordinator, mergeSupportPersonalTotals, supportPersonalTimeMessage, ownTaskTime, renderSupportMyTasks, renderSupportDevPulseNavigation, supportDevPulseMenuState } from "../src/support-staff-ui.js";
import { renderSupportAdminDashboard } from "../src/support-dashboard-ui.js";

const client = { accountKind: "Client", roles: ["Client"], capabilities: ["client:portal", "client:task:create"], erpUser: "client@example.test" };
const staff = { accountKind: "Staff", roles: ["Assignee"], capabilities: ["staff:tasks:read"], erpUser: "worker@example.test" };
const admin = { ...staff, roles: ["Assignee", "Admin"], capabilities: ["staff:tasks:read", "admin:manage"] };

test("Client navigation stays on existing views and rejects staff routes", () => {
  const access = supportWorkspaceAccess(client);
  assert.equal(access.defaultTab, "dashboard");
  for (const tab of ["dashboard", "tasks", "new-task", "projects", "account"]) assert.equal(supportTabFor(access, tab), tab);
  assert.equal(supportTabFor(access, "my-tasks"), "dashboard");
  for (const tab of ["install", "reports", "task-reports", "assistant", "time", "internal-task", "assignments"])
    assert.equal(supportTabFor(access, tab), "dashboard");
  assert.equal(access.canCreateClientTask, true);
});

test("Assignee lands on personal Dashboard and can open own Reports without Admin or Client create access", () => {
  const access = supportWorkspaceAccess(staff);
  assert.equal(access.defaultTab, "dashboard");
  assert.equal(supportTabFor(access, "dashboard"), "dashboard");
  assert.equal(supportTabFor(access, "task-reports"), "task-reports");
  assert.equal(supportTabFor(access, "my-tasks"), "my-tasks");
  for (const tab of ["applications", "messaging", "assignments", "reports", "time"])
    assert.equal(supportTabFor(access, tab), "dashboard");
  assert.equal(supportWorkspaceAccess(admin).tabs.includes("task-reports"), false);
  assert.equal(supportTabFor(access, "new-task"), "dashboard");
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

const progressiveTaskResponse = (options = {}) => {
  const row = { id: "TASK-PROGRESSIVE", erpTaskId: "TASK-PROGRESSIVE", title: "Fresh task title", status: "Open",
    available: true, canStart: true, projectId: "PROJECT-P", application: { id: "APP-P", name: "Progressive app" },
    ownTimeStatus: options.full ? "verified" : "unavailable", ownTimeSeconds: options.full ? options.seconds ?? 42 : null };
  return { ...admin, erpSite: "https://progressive.test", ownTimeScopeRevision: options.scope || "a".repeat(64),
    ownTimeDeferred: !options.full, tasks: [row], catalog: {
      schemaVersion: "support-personal-catalog-v1", erpSite: "https://progressive.test", erpUser: admin.erpUser,
      status: "complete", complete: true, freshness: "fresh", readOnly: false, revision: options.full ? "full" : "fast",
      ownTimeStatus: options.full ? "verified" : "unavailable", verifiedAt: 1700000000000,
      tasks: [row], projects: [], errors: [], notices: [] } };
};
const progressiveWorkspace = response => ({ overview: response, access: supportWorkspaceAccess(response),
  myTasks: response, myTasksLoading: false, myTasksError: "" });
const progressiveDeferred = () => { let resolve, reject; const promise = new Promise((a,b) => {resolve=a;reject=b;}); return {promise,resolve,reject}; };

test("progressive Admin assignment read exposes usable rows without awaiting historical totals", async () => {
  const paths = [], fast = progressiveTaskResponse();
  const request = async path => { paths.push(path); return fast; };
  const overview = await loadSupportWorkspaceOverview(request, { progressiveOwnTime: true });
  const result = await loadSupportPersonalCatalog(request, overview, { progressiveOwnTime: true });
  assert.deepEqual(paths, ["/api/support/overview?include_time=0", "/api/support/my-tasks?include_time=0"]);
  assert.equal(result.myTasksLoading, false); assert.equal(result.myTasks.catalog.tasks.length, 1);
  const html = renderSupportMyTasks(result.myTasks, fast, "", {}, false, { status: "loading" });
  assert.match(html, /Fresh task title/); assert.match(html, /Recorded time is loading/);
  assert.match(html, /data-staff-own-time="TASK-PROGRESSIVE">Loading…/);
  assert.doesNotMatch(html, /0h 0m 0s/);
});

test("progressive ordinary Assignee reuses fast overview and Client never requests Staff totals", async () => {
  const fast = progressiveTaskResponse();
  const ordinary = { ...fast, ...staff, erpSite: fast.erpSite,
    catalog: { ...fast.catalog, erpUser: staff.erpUser } };
  const paths = [];
  const result = await loadSupportWorkspaceOverview(async path => { paths.push(path); return ordinary; }, { progressiveOwnTime: true });
  assert.equal(result.myTasks, ordinary); assert.equal(result.myTasksLoading, false);
  assert.deepEqual(paths, ["/api/support/overview?include_time=0"]);
  const clientPaths = [];
  const clientResult = await loadSupportWorkspaceOverview(async path => { clientPaths.push(path); return client; }, { progressiveOwnTime: true });
  const totals = createSupportPersonalTotalsCoordinator({ request: () => assert.fail("Client Staff request") });
  await totals.update(clientResult, { sessionToken: "synthetic-client" });
  assert.equal(clientResult.overview, client); assert.equal(clientResult.myTasks, null);
  assert.deepEqual(clientPaths, ["/api/support/overview?include_time=0"]);
});

test("time merge retains current assignment and row metadata instead of publishing slow response fields", () => {
  const base = progressiveTaskResponse(), full = progressiveTaskResponse({ full: true, seconds: 90 });
  full.tasks[0] = { ...full.tasks[0], title: "Slow old title", canStart: false };
  full.catalog.tasks[0] = full.tasks[0];
  const merged = mergeSupportPersonalTotals(base, full);
  assert.equal(merged.tasks[0].title, "Fresh task title"); assert.equal(merged.tasks[0].canStart, true);
  assert.equal(merged.catalog.tasks[0].ownTimeSeconds, 90); assert.equal(merged.catalog.revision, "fast");
  assert.equal(mergeSupportPersonalTotals(base, { ...full, ownTimeScopeRevision: "b".repeat(64) }), null);
  assert.throws(() => mergeSupportPersonalTotals(base, { ...full, roles: ["Assignee"], capabilities: staff.capabilities }),
    { status: 409, code: "SUPPORT_ROLE_CHANGED" });
});

test("one in-flight totals proof is shared across same-scope refresh generations and publishes only latest metadata", async () => {
  const gate = progressiveDeferred(), published = [], calls = [];
  let firstCurrent = true;
  const coordinator = createSupportPersonalTotalsCoordinator({ request: (path, options) => { calls.push({path,options}); return gate.promise; },
    onChange: (result,state) => published.push({result,state}) });
  const fast = progressiveTaskResponse(), next = structuredClone(fast);
  next.tasks[0].title = "Latest title"; next.catalog.tasks[0].title = "Latest title";
  const first = coordinator.update(progressiveWorkspace(fast), { sessionToken: "synthetic", isCurrent: () => firstCurrent });
  firstCurrent = false;
  const second = coordinator.update(progressiveWorkspace(next), { sessionToken: "synthetic", refresh: true });
  assert.equal(first, second); await Promise.resolve(); assert.equal(calls.length, 1);
  gate.resolve(progressiveTaskResponse({full:true})); await first;
  assert.equal(published.at(-1).result.myTasks.tasks[0].title, "Latest title");
  assert.equal(published.at(-1).state.status, "verified"); assert.equal(calls[0].options.signal.aborted, false);
});

test("same-scope background refresh reuses as-of display for five minutes and explicit Refresh revalidates", async () => {
  let clock = 1000, calls = 0; const shown = [];
  const coordinator = createSupportPersonalTotalsCoordinator({ now: () => clock,
    request: async () => { calls++; return progressiveTaskResponse({full:true,seconds:calls}); },
    onChange: (result,state) => shown.push({result,state}) });
  const workspace = progressiveWorkspace(progressiveTaskResponse());
  await coordinator.update(workspace,{sessionToken:"synthetic"});
  clock += 60000; await coordinator.update(workspace,{sessionToken:"synthetic"});
  assert.equal(calls,1); assert.match(supportPersonalTimeMessage(shown.at(-1).state), /verified at/);
  await coordinator.update(workspace,{sessionToken:"synthetic",refresh:true}); assert.equal(calls,2);
  clock += 300001; await coordinator.update(workspace,{sessionToken:"synthetic"}); assert.equal(calls,3);
});

test("confirmed native write invalidates older in-flight totals and starts exactly one later proof", async () => {
  const old = progressiveDeferred(), next = progressiveDeferred(), secondStarted = progressiveDeferred();
  let calls=0; const shown=[];
  const coordinator=createSupportPersonalTotalsCoordinator({
    request: () => { calls++; if(calls===1)return old.promise;secondStarted.resolve();return next.promise; },
    onChange:(result,state)=>shown.push({result,state}) });
  const workspace=progressiveWorkspace(progressiveTaskResponse());
  const first=coordinator.update(workspace,{sessionToken:"synthetic"});await Promise.resolve();
  coordinator.invalidate();coordinator.update(workspace,{sessionToken:"synthetic"});
  old.resolve(progressiveTaskResponse({full:true,seconds:1}));await secondStarted.promise;
  assert.equal(shown.some(row=>row.state.status==="verified"),false);
  next.resolve(progressiveTaskResponse({full:true,seconds:2}));await first;
  assert.equal(calls,2);assert.equal(shown.at(-1).result.myTasks.catalog.tasks[0].ownTimeSeconds,2);
});

test("superseded token or assignment scope cannot publish a late proof or erase fresh task data", async () => {
  const old=progressiveDeferred(), shown=[], requests=[];
  const coordinator=createSupportPersonalTotalsCoordinator({request:(path,options)=>{
    requests.push(options);return requests.length===1?old.promise:Promise.resolve(progressiveTaskResponse({full:true,scope:"b".repeat(64)}));},
    onChange:(result,state)=>shown.push({result,state})});
  const first=coordinator.update(progressiveWorkspace(progressiveTaskResponse()),{sessionToken:"old"});await Promise.resolve();
  const second=coordinator.update(progressiveWorkspace(progressiveTaskResponse({scope:"b".repeat(64)})),{sessionToken:"new"});
  await second;const count=shown.length;
  old.resolve(progressiveTaskResponse({full:true}));await first;
  assert.equal(shown.length,count);assert.equal(requests[0].signal.aborted,true);
  assert.equal(shown.at(-1).result.myTasks.ownTimeScopeRevision,"b".repeat(64));
});

test("totals timeout keeps task rows available, stops loading and allows explicit retry without silent refresh storms", async () => {
  let calls=0;const shown=[];
  const coordinator=createSupportPersonalTotalsCoordinator({now:()=>1000,request:async()=>{
    calls++;if(calls===1)throw Object.assign(new Error("Recorded time timed out. Select Refresh to retry."),{code:"SUPPORT_READ_TIMEOUT"});
    return progressiveTaskResponse({full:true,seconds:0});},onChange:(result,state)=>shown.push({result,state})});
  const workspace=progressiveWorkspace(progressiveTaskResponse());
  await coordinator.update(workspace,{sessionToken:"synthetic"});
  assert.equal(shown.at(-1).state.loading,false);assert.equal(shown.at(-1).state.status,"unavailable");
  assert.equal(shown.at(-1).result.myTasks.catalog.tasks.length,1);
  assert.equal(ownTaskTime(shown.at(-1).result.myTasks.catalog.tasks[0]),"Unavailable");
  await coordinator.update(workspace,{sessionToken:"synthetic"});assert.equal(calls,1);
  await coordinator.update(workspace,{sessionToken:"synthetic",refresh:true});assert.equal(calls,2);
  assert.equal(ownTaskTime(shown.at(-1).result.myTasks.catalog.tasks[0]),"0h 0m 0s");
});

test("supplemental identity rejection uses access-loss handling and never displays cached totals as authorization", async () => {
  for(const status of [401,403,409]){
    const denied=[],shown=[];
    const coordinator=createSupportPersonalTotalsCoordinator({request:async()=>{throw Object.assign(new Error("Denied"),{status});},
      onChange:(result,state)=>shown.push(state)});
    await coordinator.update(progressiveWorkspace(progressiveTaskResponse()),{sessionToken:"synthetic",onAccessLost:error=>denied.push(error)});
    assert.deepEqual(denied.map(error=>error.status),[status]);assert.equal(shown.some(state=>state.status==="verified"),false);
  }
});

test("supplement with unavailable or malformed time never manufactures a zero and assignment mismatch requires refresh", async () => {
  for(const mode of ["unavailable","negative","scope"]){
    const shown=[],full=progressiveTaskResponse({full:true});
    if(mode==="unavailable"){full.catalog.ownTimeStatus="unavailable";full.catalog.tasks[0].ownTimeStatus="unavailable";}
    if(mode==="negative")full.catalog.tasks[0].ownTimeSeconds=-1;
    if(mode==="scope")full.ownTimeScopeRevision="c".repeat(64);
    const coordinator=createSupportPersonalTotalsCoordinator({request:async()=>full,onChange:(result,state)=>shown.push({result,state})});
    await coordinator.update(progressiveWorkspace(progressiveTaskResponse()),{sessionToken:"synthetic"});
    assert.equal(shown.at(-1).state.status,"unavailable");
    assert.equal(ownTaskTime(shown.at(-1).result.myTasks.catalog.tasks[0]),"Unavailable");
  }
});


test("My Tasks displays observed native fractional hours without losing a second or changing raw totals", () => {
  const response = progressiveTaskResponse({ full: true, seconds: 0.429444 * 3600 });
  const before = structuredClone(response);
  const html = renderSupportMyTasks(response, admin);
  assert.match(html, /0h 25m 46s/);
  assert.doesNotMatch(html, /0h 25m 45s/);
  assert.deepEqual(response, before, "Presentation must not alter native stored-hour totals.");
});

test("Recorded time presentation handles fractional minute boundaries while preserving zero and unavailable states", () => {
  for (const [seconds, expected] of [
    [0, "0h 0m 0s"], [59.499, "0h 0m 59s"], [59.5, "0h 1m 0s"], [3599.9984, "1h 0m 0s"],
  ]) assert.equal(ownTaskTime({ ownTimeStatus: "verified", ownTimeSeconds: seconds }), expected);
  for (const seconds of [null, NaN, Infinity, -1]) {
    const task = { ownTimeStatus: "verified", ownTimeSeconds: seconds };
    assert.equal(ownTaskTime(task), "Unavailable");
    assert.equal(ownTaskTime(task, { status: "loading" }), "Loading…");
  }
  assert.equal(ownTaskTime({ ownTimeStatus: "unavailable", ownTimeSeconds: 0 }), "Unavailable");
});


test("My Tasks status control follows fresh actor catalog and preserves a filter after its last matching task leaves",()=>{
 const user={...staff,erpSite:"https://fixture.example.test",capabilities:[...staff.capabilities,"staff:task:status"]};
 const row={id:"TASK-STATUS",erpTaskId:"TASK-STATUS",title:"Own assigned task",status:"Open",projectId:"P",projectName:"Project",
  company:"Company",available:true,assignedTo:user.erpUser,assignedUsers:[user.erpUser]};
 const base={...user,catalog:{erpSite:user.erpSite,erpUser:user.erpUser,status:"complete",complete:true,freshness:"fresh",readOnly:false,tasks:[row]}};
 assert.equal(supportWorkspaceAccess(user).canChangeTaskStatus,true);assert.equal(supportWorkspaceAccess(client).canChangeTaskStatus,false);
 assert.match(renderSupportMyTasks(base,user),/data-support-status-task="TASK-STATUS"/);
 assert.doesNotMatch(renderSupportMyTasks({...base,catalog:{...base.catalog,erpUser:"other@example.test"}},user),/data-support-status-task/);
 assert.doesNotMatch(renderSupportMyTasks({...base,catalog:{...base.catalog,freshness:"stale",readOnly:true}},user),/data-support-status-task/);
 const empty=renderSupportMyTasks({...base,catalog:{...base.catalog,tasks:[]}},user,"",{status:"Open",query:"retained query"});
 assert.match(empty,/value="Open" selected>Open \(no current matches\)/);assert.match(empty,/value="retained query"/);
});
