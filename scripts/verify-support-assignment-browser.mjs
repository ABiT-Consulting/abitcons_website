// Azure-only actual-bundle assignment UI checks. All accounts and ERP responses are synthetic.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { withSupportSyntheticChrome } from "./inspect-support-preview-browser.mjs";
import { validateCandidateCi } from "./package-support-candidate.mjs";

validateCandidateCi(process.env);
const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), dist = join(root, "dist");
const output = resolve(process.argv[2] || "");
assert.ok(process.argv[2] && lstatSync(output).isDirectory()); assert.equal(realpathSync(output), output);
assert.ok(output.startsWith(resolve(process.env.BUILD_ARTIFACTSTAGINGDIRECTORY) + sep));
const digest = value => createHash("sha256").update(value).digest("hex");
const record = { schemaVersion: "support-assignment-browser-v1", sourceCommit: process.env.BUILD_SOURCEVERSION,
  buildId: process.env.BUILD_BUILDID, synthetic: true, actualBundledApplication: true,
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
let postGate = null, tokenSequence = 0, navigationSequence = 0;
const identity = role => {
  const admin = role === "Admin", staff = role !== "Client";
  const clientCode = admin ? "ADMIN" : staff ? "STAFF" : role.toUpperCase();
  return { erpSite: SITE, erpUser: role.toLowerCase() + "@assignment-fixture.example.test",
    login: "fixture-" + role.toLowerCase(), name: "Fixture " + role, accountKind: staff ? "Staff" : "Client",
    roles: admin ? ["Admin", "Assignee"] : [role],
    capabilities: staff ? ["staff:tasks:read", "staff:task:create", "staff:time:record",
      ...(admin ? ["admin:manage"] : [])] : ["client:portal", "client:task:create"],
    company: { name: "Synthetic Company", code: clientCode },
    companyName: "Synthetic Company", customer: staff ? "" : "SYNTHETIC-CUSTOMER",
    clientCode, externalTimeTracking: null };
};
const catalog = user => ({ schemaVersion: "support-personal-catalog-v1", erpSite: SITE, erpUser: user.erpUser,
  status: "complete", complete: true, freshness: "fresh", readOnly: false, verifiedAt: new Date().toISOString(),
  revision: "synthetic-row-catalog", errors: [], notices: [], counts: { assignedTasks: 1, readableTasks: 1, availableTasks: 1 },
  tasks: [{ ...tasks[1], assignedUsers: [user.erpUser], assignedTo: user.erpUser }] });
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
      if (path === "/api/support/overview") return send(res, 200, overview(user));
      if (path === "/api/support/my-tasks") return send(res, 200, { ...overview(user), catalog: catalog(user), tasks: catalog(user).tasks });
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
  await withSupportSyntheticChrome({ baseUrl, directory }, async ({ call }) => {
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
    record.passed = true;
  });
} catch (error) { record.error = error.stack || error.message; throw error; }
finally {
  postGate?.release(); server.closeAllConnections(); await new Promise(done => server.close(done));
  rmSync(directory, { recursive: true, force: true });
  writeFileSync(join(output, "support-assignment-browser.json"), JSON.stringify(record, null, 2) + "\n");
  console.log(JSON.stringify({ passed: record.passed, checks: record.checks.length, screenshots: record.screenshots.length, synthetic: true }));
}
