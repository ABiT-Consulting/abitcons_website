// Azure or explicit LOCAL assignment UI checks. Accounts and ERP responses are synthetic.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { withSupportSyntheticChrome } from "./inspect-support-preview-browser.mjs";
import { supportBrowserRunContext, supportBrowserOutput, supportBrowserBundleEvidence } from "./support-browser-validation.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), dist = join(root, "dist");
const localQa = process.argv.includes("--local-qa");
const ci = supportBrowserRunContext({ localQa, root });
const output = supportBrowserOutput(process.argv.slice(2), { localQa, root });
const digest = value => createHash("sha256").update(value).digest("hex");
const record = { schemaVersion: "support-assignment-browser-v1", ...ci,
  bundleAssets: supportBrowserBundleEvidence(root), synthetic: true, actualBundledApplication: true,
  nativeErpAcceptance: false, realCredentialsUsed: false, checks: [], screenshots: [], passed: false };
const SITE = "https://assignment-fixture.example.test", USER = "alex@assignment-fixture.example.test";
const priorUser = "sam@assignment-fixture.example.test";
const TASK_A = "FIXTURE-ROW-A", TASK_B = "FIXTURE-ROW-B";
const tasks = [
  { id: TASK_A, erpTaskId: TASK_A, title: "Investigate the client ticket", source: "CLIENT_TICKET", origin: "CLIENT_TICKET",
    approvalState: "PENDING_REVIEW", assignedUsers: [], assignedTo: "" },
  { id: TASK_B, erpTaskId: TASK_B, title: "Review the existing assignment", source: "INTERNAL", origin: "INTERNAL",
    approvalState: "APPROVED", assignedUsers: [priorUser], assignedTo: priorUser },
].map(task => ({ ...task, company: "Synthetic Company", project: "Synthetic project", projectId: "FIXTURE-PROJECT",
  projectName: "Synthetic project", application: { id: "fixture-app", name: "Fixture application" },
  stage: "Open", status: "Open", priority: "Medium", available: true, canStart: true, ownTimeStatus: "verified", ownTimeSeconds: 0 }));
const assignments = new Map([
  [TASK_A, { taskId: TASK_A, state: "PENDING_REVIEW", approved: false, version: "a".repeat(64), nativeAssignments: [] }],
  [TASK_B, { taskId: TASK_B, state: "APPROVED", approved: true, version: "c".repeat(64),
    nativeAssignments: [{ id: "FIXTURE-OLD-TODO", assignee: priorUser }] }],
]);
const barrier = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const sessions = new Map(), calls = [], posts = [], pending = new Map();
const statusPosts = [], statusReceipts = new Map(), statusPendingReads = new Map();
let statusGate = null, statusCatalogGate = null, statusMode = "verified", statusBlockTerminal = true, statusRevision = 0, statusOlderHistory = false;
const statusModified = "2026-12-05 10:15:32.123456";
for (const task of tasks) task.modified = statusModified;
const statusOptions = ["Open", "Working", "Pending Review", "Completed", "Cancelled"];
const statusAccess = (user, task) => Boolean(task && (user.roles.includes("Admin") ||
  user.roles.includes("Assignee") && task.id === TASK_B && !["Completed", "Cancelled"].includes(task.status)));
const ownStatusReceipt = (user, receipt) => receipt?.erpUser === user.erpUser && receipt.erpSite === SITE;
const savedStatusReceipt = (user, task, payload) => ({ version: 1, erpSite: SITE, erpUser: user.erpUser,
  requestId: payload.requestId, taskId: task.id, projectId: task.projectId, company: task.company,
  intent: { status: payload.status, expectedStatus: payload.expectedStatus, expectedModified: payload.expectedModified },
  intentHash: digest(JSON.stringify({ user: user.erpUser, taskId: task.id, ...payload })),
  state: "VERIFIED", code: "TASK_STATUS_VERIFIED", taskAccess: statusAccess(user, task) ? "ALLOWED" : "DENIED",
  evidence: "NATIVE_RESPONSE", attribution: "THIS_REQUEST", result: { status: task.status, modified: task.modified, observedAt: new Date().toISOString() },
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), dispatchedAt: new Date().toISOString() });
let postGate = null, tokenSequence = 0, navigationSequence = 0;
const identity = role => {
  const admin = role === "Admin", staff = role !== "Client";
  const clientCode = admin ? "ADMIN" : staff ? "STAFF" : role.toUpperCase();
  return { erpSite: SITE, erpUser: role.toLowerCase() + "@assignment-fixture.example.test",
    login: "fixture-" + role.toLowerCase(), name: "Fixture " + role, accountKind: staff ? "Staff" : "Client",
    roles: admin ? ["Admin", "Assignee"] : [role],
    capabilities: staff ? ["staff:tasks:read", "staff:task:create", "staff:time:record", "staff:task:status",
      ...(admin ? ["admin:manage"] : [])] : ["client:portal", "client:task:create"],
    company: { name: "Synthetic Company", code: clientCode },
    companyName: "Synthetic Company", customer: staff ? "" : "SYNTHETIC-CUSTOMER",
    clientCode, externalTimeTracking: null };
};
const catalog = user => ({ schemaVersion: "support-personal-catalog-v1", erpSite: SITE, erpUser: user.erpUser,
  status: "complete", complete: true, freshness: "fresh", readOnly: false, verifiedAt: new Date().toISOString(),
  revision: "synthetic-row-catalog", errors: [], notices: [], counts: { assignedTasks: 1, readableTasks: 1, availableTasks: 1 },
  tasks: [tasks[1]].filter(task => !["Completed", "Cancelled"].includes(task.status))
    .map(task => ({ ...task, assignedUsers: [user.erpUser], assignedTo: user.erpUser })) });
const overview = user => ({ ...user, companies: [], projects: [], tickets: [],
  tasks: user.accountKind === "Client" ? [tasks[0]] : tasks,
  summary: { lastUpdated: new Date().toISOString(), openTickets: 1, activeProjects: 1, openTasks: 2, blockedItems: 0 },
  ...(user.roles.length === 1 && user.roles[0] === "Assignee" ? { catalog: catalog(user), tasks: catalog(user).tasks } : {}) });
const verified = (id, body) => {
  const result = { requestId: body.requestId, taskId: id, assignee: body.assignee, state: "VERIFIED", verified: true,
    nativeToDoId: "FIXTURE-TODO-" + id, eventId: "FIXTURE-EVENT-" + id, version: (id === TASK_A ? "b" : "d").repeat(64) };
  assignments.set(id, { ...result, approved: true, nativeAssignments: [{ id: result.nativeToDoId, assignee: body.assignee }] });
  Object.assign(tasks.find(task => task.id === id), { assignedUsers: [body.assignee], assignedTo: body.assignee, approvalState: "APPROVED" });
  return result;
};
const send = (res, status, body) => { if (!res.destroyed) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body));
} };
const bodyOf = async req => { let raw = ""; for await (const part of req) { raw += part; assert.ok(raw.length < 16384); } return JSON.parse(raw); };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    if (path.startsWith("/api/")) {
      const token = String(req.headers.authorization || "").replace(/^Bearer /, "");
      calls.push({ path, method: req.method });
      if (path === "/api/health") return send(res, 200, { ok: true });
      if (path === "/api/signin" && req.method === "POST") {
        const body = await bodyOf(req); assert.equal(body.password, "synthetic-password");
        const user = identity(body.login === "fixture-assignee" ? "Assignee" : body.login === "fixture-client" ? "Client" : "Admin");
        const sessionToken = "synthetic-assignment-" + (++tokenSequence); sessions.set(sessionToken, user);
        return send(res, 200, { user: { ...user, sessionToken } });
      }
      const user = sessions.get(token); if (!user) return send(res, 401, { error: "Synthetic session required." });
      if (path === "/api/support/overview") { const value = overview(user); if (statusCatalogGate && user.roles.length === 1) delete value.catalog; return send(res, 200, value); }
      if (path === "/api/support/my-tasks") { if (statusCatalogGate) await statusCatalogGate.promise;
        return send(res, 200, { ...overview(user), catalog: catalog(user), tasks: catalog(user).tasks }); }
      const statusRoute = path.match(/^\/api\/support\/tasks\/([^/]+)\/status$/);
      if (statusRoute || path.startsWith("/api/support/task-status/requests")) {
        if (!user.capabilities.includes("staff:task:status")) return send(res, 403, { error: "Synthetic Staff status permission required." });
        if (path === "/api/support/task-status/requests") {
          const receipts = [...statusReceipts.values()].filter(row => ownStatusReceipt(user, row)).reverse();
          const oldId = "f1100000-0000-4000-8000-000000000099";
          const old = statusOlderHistory && user.roles.length === 1 ? { ...receipts[0], requestId: oldId, taskId: "FIXTURE-OLDER-STATUS",
            intentHash: "f".repeat(64), state: "PENDING", result: null, evidence: null, attribution: null,
            createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" } : null;
          const cursor = new URL(req.url, "http://127.0.0.1").searchParams.get("cursor");
          return send(res, 200, { erpSite: SITE, erpUser: user.erpUser,
            requests: (cursor ? old ? [old] : [] : receipts).map(row => ({ ...row, taskAccess: "UNKNOWN" })),
            nextCursor: !cursor && old ? "fixture-older-status-page" : null,
            pendingCount: (old ? 1 : 0) + receipts.filter(row => ["PREPARING", "DISPATCHING", "PENDING"].includes(row.state)).length });
        }
        if (!statusRoute) {
          const requestId = decodeURIComponent(path.split("/").at(-1)), receipt = statusReceipts.get(requestId);
          if (!ownStatusReceipt(user, receipt)) return send(res, 404, { error: "No such own request.", code: "TASK_STATUS_REQUEST_NOT_FOUND" });
          const left = statusPendingReads.get(requestId) || 0;
          if (left > 0) { statusPendingReads.set(requestId, left - 1); return send(res, 200, { receipt: { ...receipt,
            state: "PENDING", code: "TASK_STATUS_PENDING", evidence: null, attribution: null, result: null } }); }
          return send(res, 200, { receipt });
        }
        const id = decodeURIComponent(statusRoute[1]), task = tasks.find(item => item.id === id);
        if (!statusAccess(user, task)) return send(res, 404, { error: "Task no longer belongs to your scope.", code: "TASK_STATUS_ACCESS_DENIED" });
        if (req.method === "GET") return send(res, 200, { erpSite: SITE, erpUser: user.erpUser,
          task: { taskId: id, projectId: task.projectId, company: task.company, status: task.status, modified: task.modified },
          options: statusOptions, schemaRevision: "fixture-native-status-schema", canChange: true,
          unavailableOptions: statusBlockTerminal ? [{ status: "Completed", code: "TASK_STATUS_TIME_ACTIVE", reason: "Finish the active timer before closing this task." }] : [] });
        assert.equal(req.method, "POST"); const body = await bodyOf(req);
        assert.match(body.requestId, /^[0-9a-f-]{36}$/); assert.deepEqual(Object.keys(body).sort(), ["expectedModified", "expectedStatus", "requestId", "status"]);
        assert.equal(body.expectedStatus, task.status); assert.equal(body.expectedModified, task.modified);
        assert.ok(statusOptions.includes(body.status)); assert.notEqual(body.status, task.status);
        assert.ok(!(statusBlockTerminal && body.status === "Completed"));
        statusPosts.push({ id, body, actor: user.erpUser }); if (statusGate) await statusGate.promise;
        task.status = body.status; task.stage = body.status; task.modified = "2026-12-05 10:15:" + String(40 + (++statusRevision)).padStart(2, "0") + ".654321";
        const receipt = savedStatusReceipt(user, task, body);
        if (statusMode === "lost-ack") {
          receipt.evidence = "NATIVE_READBACK"; receipt.attribution = "DESIRED_STATE_OBSERVED";
          statusReceipts.set(body.requestId, receipt); statusPendingReads.set(body.requestId, 1);
          return send(res, 503, { error: "The fixture lost its acknowledgement after ERP saved." });
        }
        statusReceipts.set(body.requestId, receipt);
        if (statusMode === "unknown-scope") return send(res, 202, { receipt: { ...receipt, state: "PENDING", code: "TASK_STATUS_PENDING",
          taskAccess: "UNKNOWN", evidence: null, attribution: null, result: null } });
        return send(res, 200, { receipt });
      }
      const conversationRoute = path.match(/^\/api\/support\/tasks\/([^/]+)\/(activity|attachments)$/);
      if (conversationRoute) {
        const task = tasks.find(item => item.id === decodeURIComponent(conversationRoute[1]));
        if (!statusAccess(user, task) && user.accountKind !== "Client") return send(res, 404, { error: "Task access denied." });
        return send(res, 200, conversationRoute[2] === "attachments" ? { attachments: [] } : {
          task: { id: task.id, status: task.status, expectedDueDate: "2026-12-05" }, activity: [] });
      }
      if (!user.roles.includes("Admin")) return send(res, 403, { error: "Synthetic Admin permission required." });
      if (path === "/api/support/admin/assignment-options") return send(res, 200, {
        erpSite: SITE, erpUser: user.erpUser, complete: true, writesAvailable: true, reassignmentAvailable: true,
        tasks, assignees: [{ erpUser: USER, fullName: "Alex Morgan" }, { erpUser: priorUser, fullName: "Sam Taylor" }],
      });
      const selected = path.match(/^\/api\/support\/tasks\/([^/]+)\/assignment$/);
      if (selected) {
        const id = decodeURIComponent(selected[1]), current = assignments.get(id);
        assert.ok(current, "Unknown synthetic task");
        if (req.method === "GET") return send(res, 200, current);
        assert.equal(req.method, "POST"); const body = await bodyOf(req);
        assert.equal(body.assignee, USER); assert.equal(body.expectedVersion, current.version);
        assert.equal(body.action, id === TASK_A ? "ASSIGN" : "REASSIGN");
        assert.match(body.requestId, /^[0-9a-f-]{36}$/); if (id === TASK_B) assert.ok(body.reason.length >= 3);
        posts.push({ id, body }); if (postGate) await postGate.promise;
        if (id === TASK_A) return send(res, 200, verified(id, body));
        const receipt = { requestId: body.requestId, taskId: id, assignee: body.assignee, state: "PENDING", verified: false,
          intent: { action: body.action, expectedVersion: body.expectedVersion, channel: "PORTAL", reason: body.reason },
          recovery: { actor: user.erpUser, canResume: false, originalAssignments: current.nativeAssignments,
            nextAction: "Read the original request result before another command." } };
        pending.set(body.requestId, { id, body });
        assignments.set(id, { ...current, pendingRequestId: body.requestId, pendingCommand: receipt });
        return send(res, 503, { error: "Synthetic response is pending verification.", assignment: receipt });
      }
      const reconcile = path.match(/^\/api\/support\/admin\/assignment-requests\/([^/]+)$/);
      if (reconcile) { const original = pending.get(decodeURIComponent(reconcile[1])); assert.ok(original); return send(res, 200, verified(original.id, original.body)); }
      return send(res, 404, { error: "No such synthetic API." });
    }
    const file = path === "/" || path === "/index.html" ? join(dist, "index.html") : resolve(dist, "." + path);
    if (!file.startsWith(dist + sep) || !existsSync(file) || !lstatSync(file).isFile()) { res.writeHead(404); return res.end(); }
    let bytes = readFileSync(file);
    if (file === join(dist, "index.html")) bytes = Buffer.from(bytes.toString().replace("<head>",
      '<head><meta name="abit-support-dev-runtime" content="verified-loopback">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'self\' data:; script-src \'self\' \'unsafe-inline\'; style-src \'self\' \'unsafe-inline\'; connect-src \'self\'; img-src \'self\' data:; font-src \'self\' data:; frame-src \'none\'">'));
    res.writeHead(200, { "content-type": { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
      ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" }[extname(file)] || "application/octet-stream",
      "cache-control": "no-store" }); res.end(bytes);
  } catch (error) { send(res, 500, { error: "Synthetic fixture failed: " + error.message }); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const baseUrl = "http://127.0.0.1:" + server.address().port;
const directory = mkdtempSync(join(tmpdir(), "support-assignment-browser-"));
try {
  await withSupportSyntheticChrome({ baseUrl, directory, localQa }, async ({ call, networkPolicy }) => {
    record.networkPolicy = networkPolicy;
    const evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      assert.equal(result.error, undefined); assert.equal(result.result?.exceptionDetails, undefined, "Browser script failed: " + expression.slice(0, 100));
      return result.result?.result?.value;
    };
    const inspect = () => evaluate('(()=>{const visible=e=>!!e&&!e.hidden&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=="none";const d=document.querySelector("[data-support-assignment-dialog]"),r=d?.getBoundingClientRect();return{ready:document.readyState,href:location.href,auth:document.querySelector("[data-support-portal]")?.dataset.supportAuthState,dialog:!!d?.open,dialogText:d?.textContent||"",context:d?.querySelector("[data-assignment-task-context]")?.textContent||"",formReady:!!d?.querySelector("[data-assignment-command] select[name=assignee]:not(:disabled)"),reconcile:!!d?.querySelector("[data-assignment-reconcile]:not(:disabled)"),nav:!!document.querySelector(\'[data-support-tab="assignments"]\'),rows:[...document.querySelectorAll("[data-support-assign-task]")].filter(visible).map(e=>({task:e.dataset.supportAssignTask,label:e.textContent})),active:[...document.querySelectorAll("[data-support-view]")].filter(visible).map(e=>e.dataset.supportView),fit:!!r&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1}})()');
    const wait = async (predicate, label) => { const deadline = Date.now() + 15000; let value;
      while (Date.now() < deadline) { value = await inspect(); if (predicate(value)) return value; await delay(50); }
      throw new Error(label + ": " + JSON.stringify(value)); };
    const check = label => record.checks.push({ label, passed: true });
    const clickRow = id => evaluate('(()=>{const e=[...document.querySelectorAll("[data-support-assign-task]")].find(e=>e.dataset.supportAssignTask===' + JSON.stringify(id) + '&&e.getBoundingClientRect().height>0);if(!e)throw Error("Visible assignment row missing");e.click();return true})()');
    const close = () => evaluate('document.querySelector("[data-support-assignment-close]").click();true');
    const submit = reason => evaluate('(()=>{const f=document.querySelector("[data-support-assignment-dialog] [data-assignment-command]");f.elements.assignee.value=' + JSON.stringify(USER) + ';f.elements.reason.value=' + JSON.stringify(reason) + ';f.requestSubmit();return true})()');
    const signIn = async role => {
      if (navigationSequence) { await evaluate('localStorage.removeItem("abit-auth-user");true'); }
      const target = baseUrl + "/?assignment-case=" + (++navigationSequence) + "#support-portal";
      await call("Page.navigate", { url: target });
      await wait(value => value.href === target && value.ready === "complete" && value.auth === "signed-out", "Synthetic login");
      await evaluate('(()=>{const f=document.querySelector("[data-support-login-form]");f.elements.login.value=' + JSON.stringify("fixture-" + role) + ';f.elements.password.value="synthetic-password";f.requestSubmit();return true})()');
      await wait(value => value.auth === "authenticated", "Authenticated synthetic workspace");
    };
    const capture = async name => {
      const result = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      assert.equal(result.error, undefined); const bytes = Buffer.from(result.result.data, "base64"), fileName = "support-assignment-" + name + ".png";
      writeFileSync(join(output, fileName), bytes); record.screenshots.push({ fileName, bytes: bytes.length, sha256: digest(bytes), synthetic: true });
    };
    await call("Page.enable", {}); await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await signIn("admin");
    const initial = await wait(value => value.rows.some(row => row.task === TASK_A), "Admin row actions");
    assert.equal(initial.nav, false); assert.match(initial.rows.find(row => row.task === TASK_A).label, /Assign/i);
    assert.match(initial.rows.find(row => row.task === TASK_B).label, /Reassign/i);
    await clickRow(TASK_A); await wait(value => value.dialog && value.formReady && value.context.includes(TASK_A), "Task A dialog");
    assert.equal(await evaluate('!!document.querySelector("[data-support-assignment-dialog] [name=taskId], [data-support-assignment-dialog] [data-assignment-select], [data-support-assignment-dialog] select[name=action]")'), false);
    assert.equal(await evaluate('document.querySelector("[data-support-assignment-dialog] [name=action]").value'), "ASSIGN");
    const option = await evaluate('[...document.querySelectorAll("[data-support-assignment-dialog] [name=assignee] option")].find(e=>e.value===' + JSON.stringify(USER) + ')?.textContent');
    assert.ok(option.includes("Alex Morgan") && option.includes(USER)); assert.equal((await inspect()).fit, true);
    await capture("desktop-assign"); check("Admin task row opens a fixed task dialog with canonical assignees and no standalone menu");
    await close(); await wait(value => !value.dialog, "Close unsubmitted dialog"); assert.equal(posts.length, 0);
    assert.ok((await inspect()).active.includes("dashboard")); check("Closing an unsubmitted row dialog preserves the task list and sends no assignment");
    await clickRow(TASK_A); await wait(value => value.formReady && value.context.includes(TASK_A), "Reopen Task A");
    await submit(""); await wait(value => value.dialogText.includes("Assignment verified in ERP"), "Task A verified");
    assert.equal(posts.length, 1); assert.equal(posts[0].id, TASK_A); assert.equal(posts[0].body.expectedVersion, "a".repeat(64));
    assert.equal(posts[0].body.assignee, USER); check("Assign posts the selected row and canonical User with its verified immutable version");
    await close(); await wait(value => !value.dialog, "Close verified assignment");

    await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await clickRow(TASK_B); await wait(value => value.formReady && value.context.includes(TASK_B), "Task B dialog");
    assert.equal(await evaluate('document.querySelector("[data-support-assignment-dialog] [name=action]").value'), "REASSIGN");
    assert.equal(await evaluate('document.querySelector("[data-support-assignment-dialog] [name=reason]").required'), true);
    assert.equal((await inspect()).fit, true); await capture("mobile-reassign");
    postGate = barrier(); await submit("Redistribute this synthetic work");
    for (let n = 0; n < 100 && posts.length < 2; n++) await delay(25); assert.equal(posts.length, 2);
    await evaluate('document.querySelector("[data-support-assignment-dialog] [data-assignment-command]").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));true');
    postGate.release(); postGate = null; await wait(value => value.reconcile && value.context.includes(TASK_B), "Pending native result");
    await evaluate('document.querySelector("[data-support-assignment-dialog] [data-assignment-command]").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));true');
    assert.equal(posts.length, 2); const oldReads = calls.filter(row => row.path === "/api/support/tasks/" + TASK_A + "/assignment").length;
    await close(); await clickRow(TASK_A);
    await wait(value => value.dialog && value.reconcile && value.context.includes(TASK_B), "Pending task context retained");
    assert.equal(calls.filter(row => row.path === "/api/support/tasks/" + TASK_A + "/assignment").length, oldReads);
    await evaluate('document.querySelector("[data-support-assignment-dialog] [data-assignment-reconcile]").click();true');
    await wait(value => value.dialogText.includes("Assignment verified in ERP") && value.context.includes(TASK_B), "Original request reconciled");
    assert.equal(posts.length, 2); assert.equal(posts[1].id, TASK_B); assert.equal(posts[1].body.expectedVersion, "c".repeat(64));
    check("Reassign requires a reason; duplicate submit and row switching cannot replace an uncertain command or replay its POST");

    await signIn("assignee");
    const assigneeDashboard = await wait(value => value.active.includes("dashboard"), "Assignee personal Dashboard");
    assert.match(assigneeDashboard.href, /#support-portal\/STAFF\?view=dashboard$/);
    assert.equal(assigneeDashboard.rows.length, 0); assert.equal(assigneeDashboard.nav, false);
    assert.equal(await evaluate('document.querySelector(\'[data-support-view="dashboard"] [data-assignee-metric="outstanding"]\')?.textContent'), "1");
    await evaluate('(()=>{const e=document.querySelector(\'[data-support-tab="my-tasks"]\');const d=e.closest("details");if(d&&!d.open)d.querySelector("summary").click();e.click();return true})()');
    await wait(value => value.active.includes("my-tasks"), "Assignee task list");
    assert.deepEqual(await evaluate('[...document.querySelectorAll(\'[data-support-view="my-tasks"] [data-staff-open-task]:not(:disabled)\')].map(e=>e.dataset.staffOpenTask)'), [TASK_B]);
    assert.equal((await inspect()).rows.length, 0); assert.equal((await inspect()).nav, false);
    await signIn("client"); await evaluate('document.querySelector(\'[data-support-tab="tasks"]\').click();true');
    await wait(value => value.active.includes("tasks"), "Client task list");
    assert.equal((await inspect()).rows.length, 0); assert.equal((await inspect()).nav, false);
    assert.equal(posts.length, 2); check("Ordinary Assignee and Client task lists expose no assignment control");
    record.assignmentPosts = posts.map(row => ({ taskId: row.id, action: row.body.action, assignee: row.body.assignee, expectedVersion: row.body.expectedVersion }));

    // Requirement 37 uses this same actual bundle, distinct synthetic native receipts and no real ERP writes.
    const inspectStatus = () => evaluate('(()=>{const visible=e=>!!e&&!e.hidden&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=="none";const d=document.querySelector("[data-support-task-status-dialog]"),r=d?.getBoundingClientRect(),h=document.querySelector("[data-support-task-status-recovery]");return{dialog:!!d?.open,text:d?.textContent||"",task:d?.dataset.taskId,form:!!d?.querySelector("[data-task-status-command] select:not(:disabled)"),save:!!d?.querySelector("[data-task-status-command] button:not(:disabled)"),check:!!d?.querySelector("[data-task-status-check]:not(:disabled)"),choices:[...d?.querySelectorAll("select[name=status] option")||[]].map(e=>({value:e.value,disabled:e.disabled})),history:visible(h),historyText:h?.textContent||"",rows:[...document.querySelectorAll("[data-support-status-task]")].filter(visible).map(e=>e.dataset.supportStatusTask),fit:!!r&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1}})()');
    const waitStatus = async (predicate, label) => { const deadline=Date.now()+15000;let value;while(Date.now()<deadline){value=await inspectStatus();if(predicate(value))return value;await delay(50);}throw Error(label+": "+JSON.stringify(value)); };
    const clickStatus = id => evaluate('(()=>{const e=[...document.querySelectorAll("[data-support-status-task]")].find(e=>e.dataset.supportStatusTask===' + JSON.stringify(id) + '&&e.getBoundingClientRect().height>0&&!e.disabled);if(!e)throw Error("Visible status action missing");e.click();return true})()');
    const chooseStatus = value => evaluate('(()=>{const e=document.querySelector("[data-support-task-status-dialog] [name=status]");e.value=' + JSON.stringify(value) + ';e.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
    const closeStatus = () => evaluate('document.querySelector("[data-support-task-status-close]").click();true');
    const saveStatus = () => evaluate('(()=>{const f=document.querySelector("[data-task-status-command]");f.requestSubmit();f.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));return true})()');
    assert.deepEqual((await inspectStatus()).rows, []); assert.equal((await inspectStatus()).history, false);
    const deniedStatusReads=calls.filter(row=>row.path.endsWith("/status")).length;
    await evaluate('(()=>{const b=document.createElement("button");b.dataset.supportStatusTask=' + JSON.stringify(TASK_A) + ';document.querySelector("[data-support-portal]").append(b);b.click();b.remove();return true})()');
    assert.equal(calls.filter(row=>row.path.endsWith("/status")).length,deniedStatusReads);
    check("Client has no Task status controls or receipt panel; a forged UI action cannot call the API");

    await call("Emulation.setDeviceMetricsOverride", { width:1440,height:1000,deviceScaleFactor:1,mobile:false });
    await signIn("admin"); await waitStatus(value=>value.rows.includes(TASK_A),"Admin status action on another user's Task");
    await evaluate('document.querySelector(\'[data-admin-open-task="'+TASK_A+'"]\').click();true');
    await wait(value=>value.active.includes("tasks"),"Admin Task conversation");
    for(let n=0;n<200;n++){if(await evaluate('!!document.querySelector(\'[data-task-card="'+TASK_A+'"] [data-task-reply-form] textarea\')'))break;await delay(25);}
    await evaluate('(()=>{const a=document.querySelector(\'[data-task-card="'+TASK_A+'"] [data-task-reply-form] textarea\');if(!a)throw Error("Reply missing");a.value="Unsent reply survives status save";a.dispatchEvent(new Event("input",{bubbles:true}));a.setSelectionRange(6,11);window.__statusReplyNode=a;const q=document.querySelector("[data-premium-search]");q.value="Investigate";q.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
    const statusHash=await evaluate('location.hash');
    await clickStatus(TASK_A); let state=await waitStatus(value=>value.form&&value.task===TASK_A,"Fresh native Task status choices");
    assert.ok(state.choices.some(option=>option.value==="Pending Review"));assert.ok(state.choices.some(option=>option.value==="Completed"&&option.disabled));
    assert.match(state.text,/Finish the active timer/);assert.equal(state.save,false);assert.equal(state.fit,true);
    await chooseStatus("Working");await waitStatus(value=>value.save,"Explicit native status selected");
    statusGate=barrier();await saveStatus();
    for(let n=0;n<200&&statusPosts.length<1;n++)await delay(25);assert.equal(statusPosts.length,1);
    assert.equal(statusPosts[0].body.expectedModified,statusModified);assert.equal(statusPosts[0].id,TASK_A);
    statusGate.release();statusGate=null;await waitStatus(value=>value.text.includes("Your request was verified"),"Native status receipt verified");
    for(let n=0;n<200;n++){if(await evaluate('document.querySelector(\'[data-task-card="'+TASK_A+'"] .support-task-status\')?.textContent==="Working"'))break;await delay(25);}
    const preserved=await evaluate('(()=>{const a=document.querySelector(\'[data-task-card="'+TASK_A+'"] [data-task-reply-form] textarea\');return{same:a===window.__statusReplyNode,text:a?.value,start:a?.selectionStart,end:a?.selectionEnd,query:document.querySelector("[data-premium-search]").value,hash:location.hash,stage:document.querySelector(\'[data-task-card="'+TASK_A+'"] .support-task-status\')?.textContent,thread:document.querySelector(\'[data-task-card="'+TASK_A+'"] .support-thread-status\')?.textContent}})()');
    assert.deepEqual(preserved,{same:true,text:"Unsent reply survives status save",start:6,end:11,query:"Investigate",hash:statusHash,stage:"Working",thread:"Working"});
    assert.equal(statusPosts.length,1);await closeStatus();
    check("Admin updates any authorized Task using exact raw native revision; duplicate submit cannot replay and Task draft node, cursor, filter and tab survive refresh");

    statusBlockTerminal=false;statusMode="unknown-scope";
    await call("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await signIn("assignee");
    await evaluate('(()=>{const e=document.querySelector(\'[data-support-tab="my-tasks"]\');const d=e.closest("details");if(d&&!d.open)d.querySelector("summary").click();e.click();return true})()');
    await waitStatus(value=>value.rows.includes(TASK_B),"Assignee own My Tasks status action");
    await evaluate('document.querySelector(\'[data-support-view="my-tasks"] [data-staff-open-task="'+TASK_B+'"]\').click();true');
    await wait(value=>value.active.includes("tasks"),"Assignee conversation before overlapping scope reads");
    for(let n=0;n<200;n++){if(await evaluate('!!document.querySelector(\'[data-task-card="'+TASK_B+'"] [data-task-reply-form] textarea\')'))break;await delay(25);}
    await evaluate('(()=>{const a=document.querySelector(\'[data-task-card="'+TASK_B+'"] [data-task-reply-form] textarea\');a.value="Retained through overlapping scope locks";a.dispatchEvent(new Event("input",{bubbles:true}));a.setSelectionRange(5,13);window.__statusScopeDraft=a;return true})()');
    await clickStatus(TASK_B);await waitStatus(value=>value.form&&value.task===TASK_B,"Assignee nonterminal status version");
    await chooseStatus("Working");statusGate=barrier();await saveStatus();
    for(let n=0;n<200&&statusPosts.length<2;n++)await delay(25);assert.equal(statusPosts.length,2);
    await closeStatus();await evaluate('document.querySelector(\'[data-support-tab="my-tasks"]\').click();true');
    statusCatalogGate=barrier();
    await evaluate('document.querySelector(\'[data-support-view="my-tasks"] [data-staff-refresh]\').click();true');
    for(let n=0;n<200;n++){if(await evaluate('window.__statusScopeDraft.disabled'))break;await delay(25);}
    assert.equal(await evaluate('window.__statusScopeDraft.disabled'),true);
    statusGate.release();statusGate=null;
    await waitStatus(value=>value.text.includes("awaiting verification")&&value.text.includes("access is being checked"),"UNKNOWN receipt arrives during progressive catalog refresh");
    statusCatalogGate.release();statusCatalogGate=null;
    for(let n=0;n<200;n++){if(await evaluate('window.__statusScopeDraft.isConnected&&!window.__statusScopeDraft.disabled&&!!document.querySelector(\'[data-task-card="'+TASK_B+'"] [data-task-reply-form] button:not(:disabled)\')'))break;await delay(25);}
    assert.deepEqual(await evaluate('(()=>{const a=document.querySelector(\'[data-task-card="'+TASK_B+'"] [data-task-reply-form] textarea\');return{same:a===window.__statusScopeDraft,disabled:a?.disabled,text:a?.value,start:a?.selectionStart,end:a?.selectionEnd,send:!!document.querySelector(\'[data-task-card="'+TASK_B+'"] [data-task-reply-form] button:not(:disabled)\')}})()'),
      {same:true,disabled:false,text:"Retained through overlapping scope locks",start:5,end:13,send:true});
    const workingRequest=statusPosts[1].body.requestId;
    await evaluate('(()=>{document.querySelector("[data-task-status-history]").open=true;[...document.querySelectorAll("[data-task-status-receipt]")].find(e=>e.dataset.taskStatusReceipt==='+JSON.stringify(workingRequest)+').click();return true})()');
    await waitStatus(value=>value.text.includes("Your request was verified"),"Pending nonterminal request checked without replay");await closeStatus();
    assert.equal(statusPosts.length,2);
    check("UNKNOWN receipt during a delayed canonical refresh composes scope locks; reply node, text and cursor survive and controls re-enable after fresh scope");
    statusMode="lost-ack";
    await waitStatus(value=>value.rows.includes(TASK_B),"Assignee Task remains available after nonterminal update");
    await evaluate('(()=>{const f=document.querySelector("[data-staff-task-filters]");f.elements.status.value="Working";f.elements.status.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
    await clickStatus(TASK_B);state=await waitStatus(value=>value.form&&value.task===TASK_B,"Assignee own status options");assert.equal(state.fit,true);
    await chooseStatus("Completed");await saveStatus();
    state=await waitStatus(value=>value.check&&value.text.includes("awaiting verification"),"Lost acknowledgement retained after ToDo closure");
    assert.equal(statusPosts.length,3);assert.equal(statusPosts[2].actor,identity("Assignee").erpUser);
    assert.match(state.text,/no longer available/);assert.doesNotMatch(state.text,/Your request was verified/);
    await evaluate('document.querySelector("[data-task-status-check]").click();true');
    state=await waitStatus(value=>value.text.includes("Task was observed as Completed"),"Read-only original receipt recovery after assignment loss");
    assert.equal(statusPosts.length,3);assert.equal(state.fit,true);await capture("mobile-task-status-receipt");
    await closeStatus();
    for(let n=0;n<200;n++){if(await evaluate('!document.querySelector(\'[data-support-view="my-tasks"] [data-staff-open-task="'+TASK_B+'"]\')'))break;await delay(25);}
    assert.equal(await evaluate('document.querySelector("[data-staff-task-filters] [name=status]").value'),"Working");
    assert.equal(await evaluate('!!document.querySelector(\'[data-task-card="'+TASK_B+'"]\')'),false);
    check("Assignee can complete an own Task; closed-assignment receipt recovery uses GET only and preserves the empty selected status filter");

    statusOlderHistory=true;
    await call("Page.reload",{});await wait(value=>value.auth==="authenticated"&&value.active.includes("my-tasks"),"Same actor reload after completion");
    const completedRequest=statusPosts[2].body.requestId;
    await waitStatus(value=>value.history&&value.historyText.includes(completedRequest)&&value.historyText.includes("1 unresolved"),"Durable actor receipt list after reload");
    await evaluate('(()=>{document.querySelector("[data-task-status-history]").open=true;document.querySelector("[data-task-status-history-more]").click();return true})()');
    await waitStatus(value=>value.historyText.includes("FIXTURE-OLDER-STATUS"),"Paginated earlier unresolved receipt");
    await evaluate('[...document.querySelectorAll("[data-task-status-receipt]")].find(e=>e.dataset.taskStatusReceipt==='+JSON.stringify(completedRequest)+').click();true');
    await waitStatus(value=>value.dialog&&value.text.includes("Task was observed as Completed"),"Completed receipt remains independently reviewable");
    assert.equal(statusPosts.length,3);
    check("Same-actor reload recovers terminal receipts without Task access; earlier history is paginated and exact pending count remains visible");
    record.taskStatusPosts=statusPosts.map(row=>({taskId:row.id,actor:row.actor,requestId:row.body.requestId,status:row.body.status,expectedStatus:row.body.expectedStatus,expectedModified:row.body.expectedModified}));
    record.passed = true;
  });
} catch (error) { record.error = error.stack || error.message; throw error; }
finally {
  postGate?.release(); statusGate?.release(); statusCatalogGate?.release(); server.closeAllConnections(); await new Promise(done => server.close(done));
  rmSync(directory, { recursive: true, force: true });
  writeFileSync(join(output, "support-assignment-browser.json"), JSON.stringify(record, null, 2) + "\n");
  console.log(JSON.stringify({ passed: record.passed, checks: record.checks.length, screenshots: record.screenshots.length, synthetic: true }));
}
