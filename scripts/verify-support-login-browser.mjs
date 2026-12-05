// Azure-only regression of the actual bundled portal. Every account/API is synthetic.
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
import { workspaceRegressionCatalog, workspaceRegressionOverview, workspaceRegressionRecovery, verifySupportWorkspaceBrowser } from "./verify-support-workspace-browser-cases.mjs";

const ci = validateCandidateCi(process.env);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const output = resolve(process.argv[2] || "");
assert.ok(process.argv[2] && lstatSync(output).isDirectory());
assert.equal(realpathSync(output), output);
assert.ok(output.startsWith(resolve(process.env.BUILD_ARTIFACTSTAGINGDIRECTORY) + sep));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const record = { schemaVersion: "support-login-browser-v1", sourceCommit: process.env.BUILD_SOURCEVERSION,
  buildId: process.env.BUILD_BUILDID, synthetic: true, actualBundledApplication: true,
  nativeErpAcceptance: false, realCredentialsUsed: false, checks: [], screenshots: [], passed: false,
  immediateLoginUx: { schemaVersion: "support-immediate-login-ux-v1", synthetic: true,
    actualBundledApplication: true, nativeErpAcceptance: false, realCredentialsUsed: false,
    thresholds: { shellVisibleWithinMs: 250, controlledDashboardWithinMs: 5000, slowStatusAfterMs: 5000 },
    checks: [], timings: {}, screenshots: [], passed: false } };
const immediateLoginUx = record.immediateLoginUx;
const identityBoundary = record.identityBoundary = { schemaVersion: "support-identity-boundary-v1",
  synthetic: true, actualBundledApplication: true, nativeErpAcceptance: false,
  realCredentialsUsed: false, checks: [], passed: false };
const attachmentJourney = record.attachmentJourney = { schemaVersion: "support-attachment-journey-v1",
  synthetic: true, actualBundledApplication: true, nativeErpAcceptance: false,
  realCredentialsUsed: false, checks: [], downloads: [], passed: false };
const barrier = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const site = "https://login-fixture.example.test";
const sessions = new Map();
const calls = [];
const state = { signInGate: null, overviewGate: null, personalGate: null, totalsGate: null, logoutGate: null, logoutStatus: 200, logoutReceipt: true, omitOverviewClientCode: false, totalsSeconds: 0, timeActive: [], overviewStatus: 200, workspaceRegression: false };
Object.assign(state, { attachmentRegression: false, attachmentListGate: null, attachmentContentGate: null,
  attachmentListStatus: 200, attachmentContentStatus: 200, attachmentEmpty: false, attachmentUnsafe: false,
  intakeGate: null, attachmentRecovered: false });
const intakeReceipts = new Map();
const fixtureAttachmentBytes = Buffer.from("Synthetic attachment bytes: اردو\n\x00\x01\xff", "utf8");
const fixtureTaskId = user => user.accountKind === "Client" ? "FIXTURE-" + user.customer + "-TASK" : "FIXTURE-LOGIN-TASK";
const fixtureAttachment = user => ({ id: "FIXTURE-FILE", fileName: "support-fixture-" + user.login + "-<safe>-اردو.txt",
  size: fixtureAttachmentBytes.length,
  downloadUrl: "/api/support/tasks/" + encodeURIComponent(fixtureTaskId(user)) + "/attachments/FIXTURE-FILE/content" });
const fixtureAttachmentTask = user => ({ id: fixtureTaskId(user), erpTaskId: fixtureTaskId(user),
  title: "Synthetic attachment task", stage: "Open", status: "Open", project: "Synthetic project",
  projectId: user.accountKind === "Client" ? "PROJECT-" + user.customer : "FIXTURE-PROJECT",
  assignedTo: user.erpUser, assignedUsers: [user.erpUser], priority: "Medium", updatedAt: new Date().toISOString(), description: "Synthetic attachment coverage." });
const fixtureIntakeResult = (user, requestId) => ({ success: true,
  task: { ...fixtureAttachmentTask(user), id: "FIXTURE-CREATED-" + user.customer, erpTaskId: "FIXTURE-CREATED-" + user.customer },
  attachmentCount: state.attachmentRecovered ? 1 : 0,
  attachmentErrors: state.attachmentRecovered ? [] : ["Attachment outcome is unconfirmed."],
  intake: { requestId, state: "COMPLETE", taskId: "FIXTURE-CREATED-" + user.customer, retryable: false,
    attachmentRecoveryAvailable: !state.attachmentRecovered } });
let tokenSequence = 0, navigationSequence = 0;
const identity = role => {
  const staff = role !== "Client", admin = role === "Admin";
  const clientCode = admin ? "ADMIN" : staff ? "STAFF" : role.toUpperCase();
  return { erpSite: site, erpUser: role.toLowerCase() + "@login-fixture.example.test",
    login: "fixture-" + role.toLowerCase(), name: "Fixture " + role, accountKind: staff ? "Staff" : "Client",
    roles: admin ? ["Admin", "Assignee"] : [role],
    capabilities: staff ? ["staff:tasks:read", "staff:task:create", "staff:time:record",
      ...(admin ? ["admin:manage"] : [])] : ["client:portal", "client:task:create"],
    company: { name: "Synthetic Company", code: clientCode },
    companyName: "Synthetic Company", customer: staff ? "" : "SYNTHETIC-CUSTOMER",
    clientCode, externalTimeTracking: null };
};
const baseCatalog = user => state.workspaceRegression ? workspaceRegressionCatalog(user) : ({ schemaVersion: "support-personal-catalog-v1",
  erpSite: user.erpSite, erpUser: user.erpUser, status: "complete", complete: true,
  freshness: "fresh", readOnly: false, verifiedAt: new Date().toISOString(), revision: "synthetic-login-revision",
  counts: { assignedTasks: 1, readableTasks: 1, availableTasks: 1 }, errors: [], notices: [],
  missingTaskIds: [], missingProjectIds: [], tasks: [{ id: "FIXTURE-LOGIN-TASK", erpTaskId: "FIXTURE-LOGIN-TASK",
    title: "Synthetic login regression task", company: "Synthetic Company", projectId: "FIXTURE-PROJECT",
    assignedTo: user.erpUser, assignedUsers: [user.erpUser],
    projectName: "Synthetic project", application: { id: "fixture-app", name: "Fixture application" },
    source: "INTERNAL", origin: "INTERNAL", status: "Open", stage: "Open", priority: "Medium",
    available: true, canStart: true, ownTimeSeconds: 0, ownTimeStatus: "verified" }] });
const catalog = (user, includeOwnTime = true) => {
  const value = baseCatalog(user);
  return { ...value, verifiedAt: Date.now(), ownTimeStatus: includeOwnTime ? "verified" : "unavailable",
    tasks: value.tasks.map(task => ({ ...task, ownTimeStatus: includeOwnTime ? "verified" : "unavailable",
      ownTimeSeconds: includeOwnTime ? state.totalsSeconds : null })) };
};
const personal = (user, includeOwnTime = true) => {
  const value = catalog(user, includeOwnTime);
  return { catalog: value, tasks: value.tasks, ownTimeDeferred: !includeOwnTime && value.tasks.length > 0,
    ownTimeScopeRevision: digest(JSON.stringify([user.erpSite, user.erpUser, state.workspaceRegression,
      value.tasks.map(task => [task.id, task.status, task.projectId, task.application?.id])])) };
};
const overview = (user, includeOwnTime = true) => state.workspaceRegression ? ({ ...workspaceRegressionOverview(user),
  ...(user.roles.length === 1 && user.roles[0] === "Assignee" ? personal(user, includeOwnTime) : {}) }) : ({ ...user, companies: [],
  projects: user.accountKind === "Client" ? [{ id: "PROJECT-" + user.customer, erpProjectId: "PROJECT-" + user.customer,
    title: "Synthetic project " + user.customer, stage: "Open", owner: "Synthetic owner", openTasks: 0, progress: 0 }] : [],
  tasks: state.attachmentRegression ? [fixtureAttachmentTask(user)] : [], tickets: [],
  summary: { lastUpdated: new Date().toISOString(), openTickets: 0, activeProjects: 0, openTasks: 0, blockedItems: 0 },
  ...(user.roles.length === 1 && user.roles[0] === "Assignee" ? personal(user, includeOwnTime) : {}) });
const send = (res, status, body) => {
  if (!res.destroyed) { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); }
};
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1"), path = url.pathname;
    const includeOwnTime = url.searchParams.get("include_time") !== "0";
    if (path.startsWith("/api/")) {
      const token = String(req.headers.authorization || "").replace(/^Bearer /, "");
      calls.push({ path, query: url.search, method: req.method, token });
      if (path === "/api/health") return send(res, 200, { ok: true });
      if (path === "/api/signin" && req.method === "POST") {
        let raw = ""; for await (const bytes of req) { raw += bytes; assert.ok(raw.length < 4096); }
        const body = JSON.parse(raw);
        if (state.signInGate) await state.signInGate.promise;
        if (body.password !== "synthetic-password")
          return send(res, 401, { error: "Synthetic credentials rejected." });
        const role = body.login === "fixture-assignee" ? "Assignee" : ["fixture-client", "fixture-client-b"].includes(body.login) ? "Client" : "Admin";
        const user = identity(role), sessionToken = "synthetic-token-" + (++tokenSequence);
        if (body.login === "fixture-client-b") Object.assign(user, {
          erpUser: "client-b@login-fixture.example.test", login: "fixture-client-b", name: "Fixture Client B",
          customer: "SYNTHETIC-CUSTOMER-B", clientCode: "CLIENT-B", company: { name: "Synthetic Company B", code: "CLIENT-B" }, companyName: "Synthetic Company B",
        });
        sessions.set(sessionToken, user); return send(res, 200, { user: { ...user, sessionToken } });
      }
      if (path === "/api/support/logout" && req.method === "POST") {
        const gate = state.logoutGate, status = state.logoutStatus, receipt = state.logoutReceipt;
        if (gate) await gate.promise;
        if (status === 0) { res.destroy(); return; }
        if (status !== 200) return send(res, status, { error: "Synthetic logout service unavailable." });
        if (!token) return send(res, 401, { error: "Synthetic bearer required.", code: "SUPPORT_SESSION_REQUIRED" });
        if (receipt) sessions.delete(token);
        return send(res, 200, { loggedOut: receipt });
      }
      const user = sessions.get(token);
      if (!user) return send(res, 401, { error: "Synthetic session expired." });
      if (state.attachmentRegression) {
        const taskRoute = /^\/api\/support\/tasks\/([^/]+)\/(activity|attachments)(?:\/([^/]+)\/content)?$/.exec(path);
        if (taskRoute && req.method === "GET") {
          if (decodeURIComponent(taskRoute[1]) !== fixtureTaskId(user)) return send(res, 404, { error: "Synthetic task is outside this account." });
          if (taskRoute[2] === "activity") return send(res, 200, { task: fixtureAttachmentTask(user), activity: [] });
          const file = fixtureAttachment(user);
          if (taskRoute[3]) {
            if (decodeURIComponent(taskRoute[3]) !== file.id) return send(res, 404, { error: "Synthetic file is outside this task." });
            const gate = state.attachmentContentGate, status = state.attachmentContentStatus;
            if (gate) await gate.promise;
            if (status !== 200) return send(res, status, { error: "Synthetic attachment access changed." });
            if (!res.destroyed) {
              res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(fixtureAttachmentBytes.length),
                "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.fileName),
                "cache-control": "private, no-store", "x-content-type-options": "nosniff" }); res.end(fixtureAttachmentBytes);
            }
            return;
          }
          const gate = state.attachmentListGate, status = state.attachmentListStatus,
            files = state.attachmentEmpty ? [] : [{ ...file, ...(state.attachmentUnsafe ? {downloadUrl:"https://foreign.fixture/private/files/secret.txt"} : {}) }];
          if (gate) await gate.promise;
          return send(res, status, status === 200 ? {attachments:files} : {error:"Synthetic attachment listing unavailable."});
        }
        if (path === "/api/support/tickets" && req.method === "POST") {
          if (user.accountKind !== "Client") return send(res, 403, {error:"Client only."});
          let raw = ""; for await (const bytes of req) { raw += bytes; assert.ok(raw.length < 10000); }
          const body = JSON.parse(raw); assert.match(body.requestId, /^[a-f0-9-]{36}$/i);
          const key = JSON.stringify([user.erpUser,user.customer,body.requestId]);
          intakeReceipts.set(key,body.requestId);
          const gate=state.intakeGate; if(gate) await gate.promise;
          return send(res,201,fixtureIntakeResult(user,body.requestId));
        }
        if (path.startsWith("/api/support/ticket-intake/") && req.method === "GET") {
          const requestId=decodeURIComponent(path.split("/").at(-1)),key=JSON.stringify([user.erpUser,user.customer,requestId]);
          if(!intakeReceipts.has(key))return send(res,404,{error:"Synthetic request is outside this account."});
          const result=fixtureIntakeResult(user,requestId);return send(res,200,{...result.intake,result});
        }
      }
      if (path === "/api/support/overview") {
        if (state.overviewGate) await state.overviewGate.promise;
        if (state.overviewStatus !== 200)
          return send(res, state.overviewStatus, { error: "The identity service is temporarily unavailable.",
            code: "SUPPORT_IDENTITY_VERIFICATION_UNAVAILABLE" });
        const result = overview(user, includeOwnTime);
        if (state.omitOverviewClientCode) delete result.clientCode;
        return send(res, 200, result);
      }
      if (path === "/api/support/my-tasks") {
        if (!includeOwnTime && state.personalGate) await state.personalGate.promise;
        if (includeOwnTime && state.totalsGate) await state.totalsGate.promise;
        return send(res, 200, { ...overview(user, includeOwnTime), ...personal(user, includeOwnTime) });
      }
      if (state.workspaceRegression && req.method === "GET" && path === "/api/support/commands")
        return send(res, 200, { erpSite: site, erpUser: user.erpUser, available: true,
          manualFallback: true, externalTimeTracking: null });
      if (state.workspaceRegression && req.method === "GET" && path.startsWith("/api/support/commands/requests/")) {
        const saved = workspaceRegressionRecovery;
        if (path !== "/api/support/commands/requests/" + saved.requestId ||
            user.erpSite !== saved.erpSite || user.erpUser !== saved.erpUser)
          return send(res, 404, { error: "No saved synthetic request belongs to this account." });
        return send(res, 200, saved);
      }
      if (state.workspaceRegression && req.method === "GET" && path === "/api/support/time-reports")
        return send(res, 200, { erpSite: site, erpUser: user.erpUser, available: true,
          externalTimeTracking: null, categories: ["WEB", "DESKTOP", "MOBILE"],
          scopes: user.roles.includes("Admin") ? ["OWN", "TEAM"] : ["OWN"] });
      if (path === "/api/support/time")
        return send(res, 200, { erpSite: site, erpUser: user.erpUser, available: true, externalTimeTracking: null,
          serverNow: new Date().toISOString(), active: state.timeActive.map(row => ({
            ...row, erpSite: site, erpUser: user.erpUser, serverNow: new Date().toISOString(),
          })), history: [], catalog: catalog(user),
          activities: [{ name: "Development" }], multi: { available: false, active: [], history: [] } });
      return send(res, 404, { error: "No such synthetic API." });
    }
    const file = path === "/" || path === "/index.html" ? join(dist, "index.html") : resolve(dist, "." + path);
    if (!file.startsWith(dist + sep) || !existsSync(file) || !lstatSync(file).isFile()) {
      res.writeHead(404); return res.end();
    }
    let bytes = readFileSync(file);
    if (file === join(dist, "index.html")) bytes = Buffer.from(bytes.toString().replace("<head>",
      '<head><meta name="abit-support-dev-runtime" content="verified-loopback">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'self\' data:; script-src \'self\' \'unsafe-inline\'; style-src \'self\' \'unsafe-inline\'; connect-src \'self\'; img-src \'self\' data:; font-src \'self\' data:; frame-src \'none\'">'));
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
      ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" }[extname(file)] || "application/octet-stream";
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" }); res.end(bytes);
  } catch (error) { send(res, 500, { error: "Synthetic fixture failed: " + error.message }); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const baseUrl = "http://127.0.0.1:" + server.address().port;
const directory = mkdtempSync(join(tmpdir(), "support-login-browser-"));
const count = path => calls.filter(item => item.path === path).length;
try {
  await withSupportSyntheticChrome({ baseUrl, directory }, async ({ call }) => {
    const evaluate = async expression => {
      const response = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      assert.equal(response.error, undefined); assert.equal(response.result?.exceptionDetails, undefined, "Browser script failed: " + expression.slice(0, 120));
      return response.result?.result?.value;
    };
    const inspect = () => evaluate(`(()=>{
      const visible=e=>{
        if(!e||e.getBoundingClientRect().height<=0)return false;
        for(let n=e;n;n=n.parentElement){
          const style=getComputedStyle(n);
          if(n.hidden||style.display==="none"||style.visibility==="hidden")return false;
        }
        return true;
      };
      const portal=document.querySelector("[data-support-portal]");
      const shell=portal?.querySelector("[data-support-auth-shell]");
      const message=portal?.querySelector("[data-support-auth-message]");
      const pending=portal?.querySelector("[data-support-auth-pending]");
      const workspace=portal?.querySelector("[data-support-signed-in]");
      const dashboard=portal?.querySelector('[data-support-view="dashboard"]');
      return{
        ready:document.readyState,href:location.href,state:portal?.dataset.supportAuthState,
        guest:visible(portal?.querySelector("[data-support-signed-out]")),
        form:visible(portal?.querySelector("[data-support-login-form]")),
        pending:visible(pending),shell:visible(shell),retry:visible(portal?.querySelector("[data-support-auth-retry]")),
        workspace:visible(workspace),
        active:[...document.querySelectorAll("[data-support-view]")].filter(visible).map(e=>e.dataset.supportView),
        personalLoading:!!document.querySelector("[data-support-personal-loading]"),
        username:document.querySelector("[data-support-login-form] [name=login]")?.value,
        feedback:document.querySelector("[data-auth-feedback]")?.textContent,
        stored:!!localStorage.getItem("abit-auth-user"),guestFlashes:window.__loginGuestFlashes||0,
        identityRefreshApplied:window.__identityRefreshApplied===true,
        shellText:shell?.textContent?.trim()||"",
        shellControls:shell?[...shell.querySelectorAll("a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)")].filter(visible).length:0,
        slow:portal?.dataset.supportAuthSlow==="true"||!!portal?.querySelector('[data-support-auth-slow="true"]'),
        message:message?.textContent?.trim()||"",
        statusAnnounced:!!message?.closest('[role="status"],[aria-live="polite"],[aria-live="assertive"]'),
        statusDeferred:!!message?.closest('[aria-busy="true"]'),
        sinceSubmitMs:typeof window.__loginSubmitStarted==="number"?performance.now()-window.__loginSubmitStarted:null,
        shellFrameMs:window.__loginShellFrameMs??null,
        dashboardVisibleTextLength:visible(dashboard)?dashboard.innerText.trim().length:0
      };
    })()`);
    const wait = async (predicate, label) => {
      const deadline = Date.now() + 15000; let result;
      while (Date.now() < deadline) { result = await inspect(); if (predicate(result)) return result; await delay(50); }
      throw new Error(label + ": " + JSON.stringify(result));
    };
    const check = (label, detail = {}) => record.checks.push({ label, passed: true, ...detail });
    const checkImmediate = (label, detail = {}) => immediateLoginUx.checks.push({ label, passed: true, ...detail });
    const assertNeutralPending = (value, stored) => {
      assert.equal(value.form, false, "Login form must disappear while the request is pending");
      assert.equal(value.guest, false, "The signed-out section must not flash while verification is pending");
      assert.equal(value.workspace, false, "Unverified users must not see the authenticated workspace");
      assert.equal(value.pending, true); assert.equal(value.shell, true);
      assert.equal(value.shellText, "", "The neutral skeleton must not contain User, company or task data");
      assert.equal(value.shellControls, 0, "The neutral skeleton must not expose enabled actions or links");
      assert.equal(value.statusAnnounced, true, "Pending status must be announced accessibly");
      assert.equal(value.statusDeferred, false, "Loading must not defer live status announcements until authentication finishes");
      assert.ok(value.message.length > 0); assert.equal(value.stored, stored);
    };
    const watchGuest = () => evaluate('(()=>{window.__loginGuestFlashes=0;const check=()=>{const e=document.querySelector("[data-support-signed-out]");if(localStorage.getItem("abit-auth-user")&&e&&!e.hidden&&e.getBoundingClientRect().height>0)window.__loginGuestFlashes++};new MutationObserver(check).observe(document.querySelector("[data-support-portal]"),{subtree:true,attributes:true,childList:true});return true})()');
    const submit = (login, password = "synthetic-password") => evaluate('(async()=>{const f=document.querySelector("[data-support-login-form]");f.elements.login.value=' + JSON.stringify(login) + ';f.elements.password.value=' + JSON.stringify(password) + ';window.__loginSubmitStarted=performance.now();f.requestSubmit();await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));window.__loginShellFrameMs=performance.now()-window.__loginSubmitStarted;return true})()');
    const capture = async (name, collection = record.screenshots) => {
      const response = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      assert.equal(response.error, undefined); const bytes = Buffer.from(response.result.data, "base64");
      const fileName = "support-login-" + name + ".png"; writeFileSync(join(output, fileName), bytes);
      collection.push({ fileName, sha256: digest(bytes), bytes: bytes.length, synthetic: true });
    };
    const freshLogin = async () => {
      state.totalsGate?.release(); state.totalsGate = null;
      state.logoutGate?.release(); state.logoutGate = null; state.logoutStatus = 200; state.logoutReceipt = true; state.omitOverviewClientCode = false;
      state.overviewGate = null; state.personalGate = null; state.signInGate = null; state.overviewStatus = 200;
      await evaluate('localStorage.removeItem("abit-auth-user");true');
      const target = baseUrl + "/?fixture-case=" + (++navigationSequence) + "#support-portal";
      await call("Page.navigate", { url: target });
      await wait(value => value.href === target && value.ready === "complete" && value.state === "signed-out" && value.form, "Fresh login");
      await watchGuest();
    };
    await call("Page.enable", {});
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await wait(value => value.ready === "complete" && value.state === "signed-out" && value.form, "Initial login");
    await watchGuest(); await capture("desktop-signed-out"); check("Initial login form remains visible and usable");

    state.signInGate = barrier(); state.overviewGate = barrier(); state.personalGate = barrier();
    const beforeSignIn = count("/api/signin"), beforeOverview = count("/api/support/overview");
    await submit("fixture-admin");
    const firstPending = await wait(value => value.state === "signing-in", "Signing in");
    assertNeutralPending(firstPending, false);
    assert.ok(firstPending.shellFrameMs >= 0 && firstPending.shellFrameMs <= immediateLoginUx.thresholds.shellVisibleWithinMs,
      "Neutral shell should be rendered within 250ms under the controlled fixture");
    assert.equal(count("/api/support/overview"), beforeOverview, "Identity reads must wait for the credential response");
    immediateLoginUx.timings.shellFrameMs = firstPending.shellFrameMs;
    await capture("desktop-immediate-shell", immediateLoginUx.screenshots);
    await evaluate('document.querySelector("[data-support-login-form]").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));true');
    for (let n = 0; n < 100 && count("/api/signin") === beforeSignIn; n++) await delay(25);
    assert.equal(count("/api/signin"), beforeSignIn + 1, "Duplicate login must not dispatch another password POST");
    assertNeutralPending(await inspect(), false);
    checkImmediate("Submitting credentials immediately hides the form and paints a neutral shell without duplicate credential POSTs",
      { shellVisibleWithinMs: firstPending.shellFrameMs, credentialPosts: 1 });
    immediateLoginUx.timings.controlledCredentialsReleasedMs = (await inspect()).sinceSubmitMs;
    state.signInGate.release(); state.signInGate = null;
    const checking = await wait(value => value.state === "checking" && value.pending && !value.form, "Verified credentials, pending workspace");
    assertNeutralPending(checking, true);
    assert.equal(count("/api/signin"), beforeSignIn + 1);
    assert.equal((await inspect()).guestFlashes, 0); await capture("desktop-checking");
    check("One credential POST; no login-form flash after credentials succeed");

    immediateLoginUx.timings.controlledOverviewReleasedMs = (await inspect()).sinceSubmitMs;
    state.overviewGate.release(); state.overviewGate = null;
    const firstDashboard = await wait(value => value.workspace && value.state === "authenticated" && value.active.includes("dashboard"), "Admin dashboard before personal catalog");
    assert.ok(firstDashboard.sinceSubmitMs <= immediateLoginUx.thresholds.controlledDashboardWithinMs,
      "Controlled credential and identity responses should open the verified dashboard within 5 seconds");
    assert.ok(firstDashboard.dashboardVisibleTextLength > 50, "Verified dashboard should contain useful visible content");
    assert.equal(firstDashboard.form, false); assert.equal(firstDashboard.pending, false);
    immediateLoginUx.timings.controlledDashboardMs = firstDashboard.sinceSubmitMs;
    for (let n = 0; n < 100 && count("/api/support/my-tasks") === 0; n++) await delay(25);
    const beforePersonal = count("/api/support/my-tasks");
    assert.ok(beforePersonal > 0, "Personal catalog should be loading independently");
    assert.equal((await inspect()).personalLoading, true);
    check("Verified Admin dashboard opens while personal tasks are deliberately delayed");
    checkImmediate("The verified Admin dashboard opens within 5 seconds under controlled responses while personal data continues loading",
      { dashboardWithinMs: firstDashboard.sinceSubmitMs, personalDataHeld: true });
    await evaluate('document.querySelector("[data-support-devpulse-nav]").open=true;document.querySelector(\'[data-support-tab="time"]\').click();true');
    await wait(value => value.active.includes("time"), "Time tab");
    for (let n = 0; n < 100; n++) {
      if (await evaluate('!!document.querySelector("[data-time-start] [name=description]:not(:disabled)")')) break;
      await delay(50);
    }
    await evaluate('document.querySelector("[data-time-start] [name=description]").value="Preserve unsaved timer description";true');
    state.personalGate.release(); state.personalGate = null;
    await wait(value => !value.personalLoading, "Personal catalog completed");
    assert.ok((await inspect()).active.includes("time"));
    assert.equal(await evaluate('document.querySelector("[data-time-start] [name=description]").value'), "Preserve unsaved timer description");
    assert.equal((await inspect()).guestFlashes, 0);
    check("Late personal catalog keeps current Time tab and unsaved timer form");

    const signInsBeforeReload = count("/api/signin"); state.overviewGate = barrier();
    await call("Page.reload", { ignoreCache: true });
    await wait(value => value.state === "checking" && value.pending && !value.form, "Stored-session refresh");
    await watchGuest();
    check("Refresh restores session through stable checking screen without asking for credentials");
    state.overviewStatus = 503; state.overviewGate.release(); state.overviewGate = null;
    await wait(value => value.state === "retry" && value.retry && !value.form, "Transient service failure");
    assert.equal((await inspect()).stored, true); assert.equal(count("/api/signin"), signInsBeforeReload);
    await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await capture("mobile-retry");
    check("Temporary identity service failure retains session and offers retry");
    state.overviewStatus = 200;
    await evaluate('document.querySelector("[data-support-auth-retry]").click();true');
    await wait(value => value.workspace && value.state === "authenticated", "Recovered session");
    assert.equal(count("/api/signin"), signInsBeforeReload); assert.equal((await inspect()).guestFlashes, 0);
    await capture("mobile-recovered"); check("Retry recovers without another credential POST");

    await freshLogin(); const beforeInvalid = count("/api/signin"); state.signInGate = barrier();
    await submit("fixture-admin", "wrong-synthetic-password");
    const invalidPending = await wait(value => value.state === "signing-in", "Invalid credentials pending");
    assertNeutralPending(invalidPending, false);
    state.signInGate.release(); state.signInGate = null;
    await wait(value => value.state === "signed-out" && value.form && value.feedback?.includes("rejected"), "Invalid password feedback");
    assert.equal((await inspect()).username, "fixture-admin"); assert.equal(count("/api/signin"), beforeInvalid + 1);
    check("Invalid password preserves username and gives stable feedback without replay");
    assert.equal((await inspect()).shell, false);
    checkImmediate("Rejected credentials restore the form and username after the neutral pending shell");

    await freshLogin(); const assigneeRequestStart = calls.length; state.totalsGate = barrier();
    await submit("fixture-assignee");
    await wait(value => value.workspace && value.active.includes("dashboard") && !value.personalLoading, "Assignee dashboard before time totals");
    for (let n = 0; n < 100 && !calls.slice(assigneeRequestStart).some(item =>
      item.path === "/api/support/my-tasks" && item.query === "?include_time=1"); n++) await delay(25);
    const assigneeReads = calls.slice(assigneeRequestStart).filter(item => item.path === "/api/support/my-tasks");
    assert.deepEqual(assigneeReads.map(item => item.query), ["?include_time=1"]);
    assert.match(await evaluate('document.querySelector("[data-support-personal-time-status]").textContent'), /Recorded time is loading/);
    assert.equal(await evaluate('document.querySelector("[data-staff-own-time]").textContent'), "Loading…");
    check("Assignee opens fast scoped overview while one separate totals read is delayed");
    await capture("mobile-assignee");
    state.totalsGate.release(); state.totalsGate = null;

    await freshLogin(); const personalBeforeClient = count("/api/support/my-tasks"); await submit("fixture-client");
    await wait(value => value.workspace && value.active.includes("dashboard"), "Client dashboard");
    assert.equal(count("/api/support/my-tasks"), personalBeforeClient);
    assert.equal(await evaluate('document.querySelector("[data-support-devpulse-nav]").hidden'), true);
    check("Existing Client dashboard remains isolated from Staff personal endpoints and navigation");

    const boundaryCheck = label => identityBoundary.checks.push({ label, passed: true });
    const storedToken = () => evaluate('JSON.parse(localStorage.getItem("abit-auth-user")||"null")?.sessionToken||""');
    const inspectClientDraft = () => evaluate(`(()=>{const f=document.querySelector("[data-support-ticket-form]"),box=document.querySelector("[data-support-selected-files]");return{
      subject:f.elements.subject.value,message:f.elements.message.value,priority:f.elements.priority.value,
      project:f.elements.projectId.value,files:f.elements.attachments.files.length,selected:box.textContent,hidden:box.hidden,
      disabled:f.querySelector('button[type="submit"]').disabled}})()`);
    const fillClientDraft = () => evaluate(`(()=>{
      document.querySelector('[data-support-tab="new-task"]').click();
      const f=document.querySelector("[data-support-ticket-form]");
      f.elements.subject.value="Private synthetic Client draft";f.elements.message.value="Dummy account-isolation details";f.elements.priority.value="3";
      const transfer=new DataTransfer();transfer.items.add(new File(["harmless synthetic attachment"],"private-fixture.txt",{type:"text/plain"}));
      f.elements.attachments.files=transfer.files;f.elements.attachments.dispatchEvent(new Event("change",{bubbles:true}));return true;
    })()`);
    const clickLogout = () => evaluate('document.querySelector("[data-auth-logout]").click();true');
    const waitLogoutCall = async start => {
      for(let n=0;n<100&&count("/api/support/logout")===start;n++)await delay(25);
      assert.equal(count("/api/support/logout"),start+1);
    };
    const assertEmptyDraft = (draft, expectedProject = "") => {
      assert.equal(draft.subject,"");assert.equal(draft.message,"");assert.equal(draft.priority,"1");
      assert.equal(draft.files,0);assert.equal(draft.selected,"");assert.equal(draft.hidden,true);
      assert.equal(draft.project,expectedProject);
    };

    assert.equal(await evaluate('document.querySelectorAll("[data-auth-panel]").length'),0,
      "The legacy auth panel must not attach a second local-only logout handler to Support");
    await fillClientDraft();
    for (const omitClientCode of [false, true]) {
      state.omitOverviewClientCode = omitClientCode; state.overviewGate = barrier();
      const beforeRefresh = count("/api/support/overview");
      await evaluate(`(()=>{window.__identityRefreshApplied=false;
        const observer=new MutationObserver(()=>{window.__identityRefreshApplied=true;observer.disconnect()});
        observer.observe(document.querySelector("[data-support-user]"),{childList:true});
        window.dispatchEvent(new Event("online"));return true})()`);
      for(let n=0;n<100&&count("/api/support/overview")===beforeRefresh;n++)await delay(25);
      assert.equal(count("/api/support/overview"),beforeRefresh+1);
      state.overviewGate.release();state.overviewGate=null;
      await wait(value=>value.identityRefreshApplied&&value.workspace,"Same Client overview applied");
      const kept=await inspectClientDraft();
      assert.equal(kept.subject,"Private synthetic Client draft");assert.equal(kept.message,"Dummy account-isolation details");
      assert.equal(kept.files,1);assert.equal(kept.priority,"3");assert.equal(kept.project,"PROJECT-SYNTHETIC-CUSTOMER");
    }
    state.omitOverviewClientCode=false;
    boundaryCheck("Same-identity refresh preserves the Client draft and file, including the optional clientCode fallback");
    const clientAToken=await storedToken(),logoutStart=count("/api/support/logout");
    assert.equal((await inspectClientDraft()).files,1);
    state.logoutGate=barrier();
    await evaluate('document.querySelector("[data-auth-logout]").click();document.querySelector("[data-auth-logout]").click();true');
    await wait(value=>value.form&&!value.workspace&&!value.stored,"Client logout clears local access immediately");
    await waitLogoutCall(logoutStart);
    assert.equal(calls.filter(item=>item.path==="/api/support/logout").at(-1).token,clientAToken);
    assertEmptyDraft(await inspectClientDraft());
    assert.equal((await inspectClientDraft()).disabled,true);
    assert.equal(sessions.has(clientAToken),true,"Server revocation is held so local cleanup is tested independently");
    state.logoutGate.release();state.logoutGate=null;
    await wait(value=>value.feedback?.includes("server session has ended"),"Confirmed server logout feedback");
    assert.equal(sessions.has(clientAToken),false);
    boundaryCheck("Logout immediately clears Client text/FileList and dispatches one captured-token revocation despite duplicate clicks");

    await submit("fixture-client-b");
    await wait(value=>value.workspace&&value.active.includes("dashboard"),"Second Client normal sign-in");
    await evaluate('document.querySelector(\'[data-support-tab="new-task"]\').click();true');
    assertEmptyDraft(await inspectClientDraft(),"PROJECT-SYNTHETIC-CUSTOMER-B");
    assert.equal((await inspectClientDraft()).disabled,false);
    boundaryCheck("A different Client signing in in the same page inherits no previous draft or selected file");

    await fillClientDraft();
    const clientBToken=await storedToken(),mapped=sessions.get(clientBToken);
    sessions.set(clientBToken,{...mapped,customer:"SYNTHETIC-CUSTOMER-C",clientCode:"CLIENT-C",
      companyName:"Synthetic Company C",company:{name:"Synthetic Company C",code:"CLIENT-C"}});
    await evaluate('window.dispatchEvent(new Event("online"));true');
    await wait(value=>value.workspace&&value.active.includes("dashboard"),"Changed server Client scope lands in a clean workspace");
    assertEmptyDraft(await inspectClientDraft(),"PROJECT-SYNTHETIC-CUSTOMER-C");
    boundaryCheck("A verified Client scope change clears the previous draft even when the bearer token is unchanged");

    await freshLogin();await submit("fixture-client");
    await wait(value=>value.workspace&&value.active.includes("dashboard"),"Client file-read cancellation fixture");
    await fillClientDraft();
    const ticketsBeforeRead=count("/api/support/tickets");
    await evaluate(`(()=>{
      window.__originalFixtureFileReader=window.FileReader;window.__fixtureFileReads=[];window.__fixtureFileAborts=0;
      window.FileReader=class{static LOADING=1;readyState=0;result=null;
        readAsDataURL(){this.readyState=1;this.lateLoad=this.onload;window.__fixtureFileReads.push(this)}
        abort(){this.readyState=2;window.__fixtureFileAborts++;this.onabort?.()}};
      document.querySelector("[data-support-ticket-form]").requestSubmit();return true;
    })()`);
    assert.equal(await evaluate('window.__fixtureFileReads.length'),1);
    await clickLogout();
    await wait(value=>value.form&&value.feedback?.includes("server session has ended"),"Logout during file preparation");
    assert.equal(await evaluate('window.__fixtureFileAborts'),1);
    assertEmptyDraft(await inspectClientDraft());
    await submit("fixture-client-b");
    await wait(value=>value.workspace&&value.active.includes("dashboard"),"Second Client after aborted file read");
    await evaluate(`(()=>{const reader=window.__fixtureFileReads[0];reader.result="data:text/plain;base64,ZHVtbXk=";reader.lateLoad();
      window.FileReader=window.__originalFixtureFileReader;delete window.__originalFixtureFileReader;delete window.__fixtureFileReads;return true})()`);
    assert.equal(count("/api/support/tickets"),ticketsBeforeRead);
    assertEmptyDraft(await inspectClientDraft(),"PROJECT-SYNTHETIC-CUSTOMER-B");
    boundaryCheck("Logout aborts prepared attachment reads and a late old-account read cannot dispatch or alter the next Client form");

    for(const failure of [{status:503,receipt:true,label:"HTTP failure"},{status:0,receipt:true,label:"network disconnect"},{status:200,receipt:false,label:"unverified success body"}]){
      await freshLogin();await submit("fixture-admin");
      await wait(value=>value.workspace&&value.active.includes("dashboard"),"Logout failure fixture login");
      const token=await storedToken();state.logoutStatus=failure.status;state.logoutReceipt=failure.receipt;
      await clickLogout();
      const failed=await wait(value=>value.form&&!value.stored&&value.feedback?.includes("could not be confirmed"),"Honest logout failure feedback");
      assert.doesNotMatch(failed.feedback,/server session has ended/);assert.equal(sessions.has(token),true);
      assert.equal(await evaluate('document.querySelector("[data-auth-feedback]").classList.contains("is-error")'),true);
      boundaryCheck("Logout "+failure.label+" clears local access without claiming server-session revocation");
    }

    await freshLogin();await submit("fixture-client");
    await wait(value=>value.workspace&&value.active.includes("dashboard"),"Delayed logout fixture login");
    const oldToken=await storedToken(),beforeDelayedLogout=count("/api/support/logout");state.logoutGate=barrier();
    await clickLogout();await wait(value=>value.form&&!value.stored,"Old account locally cleared");
    await waitLogoutCall(beforeDelayedLogout);
    await submit("fixture-client-b");await wait(value=>value.workspace&&value.active.includes("dashboard"),"New account precedes old logout response");
    const newToken=await storedToken();assert.notEqual(newToken,oldToken);
    state.logoutGate.release();state.logoutGate=null;
    for(let n=0;n<100&&sessions.has(oldToken);n++)await delay(25);
    assert.equal(sessions.has(oldToken),false);await delay(50);
    assert.equal(await storedToken(),newToken);assert.equal(sessions.has(newToken),true);
    assert.equal((await inspect()).workspace,true);assert.equal((await inspect()).state,"authenticated");
    assert.doesNotMatch((await inspect()).feedback||"",/server session has ended|could not be confirmed/);
    boundaryCheck("A late old-token logout response cannot clear the newer login or overwrite its feedback");

    sessions.delete(newToken);
    await clickLogout();await wait(value=>value.form&&value.feedback?.includes("server session has ended"),"Expired token logout remains idempotent");
    assert.equal((await inspect()).stored,false);
    boundaryCheck("An already-expired token still reaches the idempotent logout endpoint without requiring ERP identity reads");
    assert.equal(identityBoundary.checks.length,10);identityBoundary.passed=true;

    // G2 exercises the actual bundle against scoped, synthetic attachment endpoints.
    state.attachmentRegression = true;
    const attachmentCheck = (label, detail={}) => attachmentJourney.checks.push({label,passed:true,...detail});
    const waitUi = async (expression,label) => {
      const deadline=Date.now()+10000;let result;
      while(Date.now()<deadline){result=await evaluate(expression);if(result)return result;await delay(50);}
      throw new Error(label+": "+JSON.stringify(result));
    };
    const openAttachmentTask = async role => {
      if(role==="Assignee") {
        await evaluate(`document.querySelector("[data-support-devpulse-nav]").open=true;document.querySelector('[data-support-tab="my-tasks"]').click();true`);
        await waitUi(`!!document.querySelector('[data-staff-open-task="FIXTURE-LOGIN-TASK"]')`,"Visible Assignee task action");
        await evaluate(`document.querySelector('[data-staff-open-task="FIXTURE-LOGIN-TASK"]').click();true`);
      } else {
        await evaluate(`document.querySelector('[data-support-tab="tasks"]').click();document.querySelector("[data-task-thread-toggle]").click();true`);
      }
      await waitUi(`!!document.querySelector("[data-task-attachment-download]")`,"Authorized attachment list");
    };
    await call("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:output});
    for(const role of["Client","Assignee","Admin"]){
      await freshLogin();await submit("fixture-"+role.toLowerCase());
      await wait(value=>value.workspace&&value.state==="authenticated"&&!value.personalLoading,"Attachment "+role+" login");
      await openAttachmentTask(role);
      const user=identity(role),file=fixtureAttachment(user),fileName=file.fileName.replace(/[<>]/g,"_");
      assert.equal(await evaluate(`document.querySelector("[data-task-attachment-list] strong").textContent`),file.fileName);
      assert.equal(await evaluate(`document.querySelectorAll("[data-task-attachment-list] safe").length`),0);
      await evaluate(`document.querySelector("[data-task-attachment-download]").click();true`);
      await waitUi(`document.querySelector("[data-task-attachment-feedback]")?.textContent.includes("Download requested")`,"Honest browser download feedback");
      const path=join(output,fileName),deadline=Date.now()+10000;
      while(!existsSync(path)&&Date.now()<deadline)await delay(50);
      assert.ok(existsSync(path),"Chrome must save the actual attachment bytes");
      const bytes=readFileSync(path);assert.deepEqual(bytes,fixtureAttachmentBytes);
      attachmentJourney.downloads.push({role,fileName,bytes:bytes.length,sha256:digest(bytes)});
      attachmentCheck(role+" reaches its scoped attachments through visible controls and saves verified bytes",{role,sha256:digest(bytes)});
    }
    const listPath="/api/support/tasks/FIXTURE-LOGIN-TASK/attachments";
    state.attachmentListGate=barrier();
    await evaluate(`document.querySelector("[data-task-attachments-refresh]").click();true`);
    await waitUi(`document.querySelector("[data-task-attachment-feedback]")?.textContent.includes("Loading attachments")`,"Attachment loading state");
    assert.equal(await evaluate(`document.querySelectorAll("[data-task-attachment-download]").length`),0);
    state.attachmentListGate.release();state.attachmentListGate=null;
    await waitUi(`!!document.querySelector("[data-task-attachment-download]")`,"Attachment loading completed");
    state.attachmentListStatus=500;
    await evaluate(`document.querySelector("[data-task-attachments-refresh]").click();true`);
    await waitUi(`document.querySelector("[data-task-attachment-feedback]")?.getAttribute("role")==="alert"`,"Attachment error visible");
    assert.equal(await evaluate(`document.querySelectorAll("[data-task-attachment-download]").length`),0);
    state.attachmentListStatus=200;state.attachmentEmpty=true;
    await evaluate(`document.querySelector("[data-task-attachments-refresh]").click();true`);
    await waitUi(`document.querySelector("[data-task-attachment-feedback]")?.textContent.includes("No attachments")`,"Explicit empty attachment state");
    state.attachmentEmpty=false;state.attachmentUnsafe=true;
    await evaluate(`document.querySelector("[data-task-attachments-refresh]").click();true`);
    await waitUi(`document.querySelector("[data-task-attachment-feedback]")?.getAttribute("role")==="alert"`,"Foreign native file URL is rejected");
    assert.equal(await evaluate(`document.querySelectorAll("[data-task-attachment-download]").length`),0);
    state.attachmentUnsafe=false;
    await evaluate(`document.querySelector("[data-task-attachments-refresh]").click();true`);
    await waitUi(`!!document.querySelector("[data-task-attachment-download]")`,"Retry restores verified files");
    state.attachmentContentStatus=404;
    await evaluate(`document.querySelector("[data-task-attachment-download]").click();true`);
    await waitUi(`document.querySelector("[data-task-attachment-feedback]")?.textContent.includes("no longer available")`,"Revoked attachment scope denied");
    state.attachmentContentStatus=200;
    assert.ok(calls.filter(item=>item.path===listPath).every(item=>item.token&&!item.query));
    attachmentCheck("Loading, empty, API failure, invalid native URL and denied-file states remain explicit and recover through Refresh files");

    await freshLogin();await submit("fixture-client");await wait(value=>value.workspace,"Client before stale listing");
    state.attachmentListGate=barrier();
    await evaluate(`document.querySelector('[data-support-tab="tasks"]').click();document.querySelector("[data-task-thread-toggle]").click();true`);
    await waitUi(`document.querySelector("[data-task-attachment-feedback]")?.textContent.includes("Loading attachments")`,"Held old-account listing");
    await clickLogout();await wait(value=>value.form&&!value.stored,"Old listing account logout");
    await submit("fixture-client-b");await wait(value=>value.workspace,"New Client while old list is held");
    state.attachmentListGate.release();state.attachmentListGate=null;await delay(100);
    assert.equal(await evaluate(`document.querySelectorAll("[data-task-attachment-download]").length`),0);
    assert.equal(await evaluate(`document.body.textContent.includes("support-fixture-fixture-client-<safe>-اردو.txt")`),false);
    attachmentCheck("A delayed Client attachment listing is aborted and cannot appear in another Client workspace");
    await openAttachmentTask("Client");state.attachmentContentGate=barrier();
    const oldContentPath="/api/support/tasks/FIXTURE-SYNTHETIC-CUSTOMER-B-TASK/attachments/FIXTURE-FILE/content",beforeOldContent=count(oldContentPath);
    await evaluate(`document.querySelector("[data-task-attachment-download]").click();true`);
    for(let n=0;n<100&&count(oldContentPath)===beforeOldContent;n++)await delay(25);
    assert.equal(count(oldContentPath),beforeOldContent+1);
    await clickLogout();await wait(value=>value.form&&!value.stored,"Old download account logout");
    await submit("fixture-admin");await wait(value=>value.workspace,"Admin after Client download cancellation");
    state.attachmentContentGate.release();state.attachmentContentGate=null;await delay(150);
    assert.equal(existsSync(join(output,"support-fixture-fixture-client-b-_safe_-اردو.txt")),false);
    assert.equal(await evaluate(`document.querySelectorAll("[data-task-attachment-download]").length`),0);
    attachmentCheck("A file response released after Client-to-Admin identity change cannot create a download or stale feedback");

    await freshLogin();await submit("fixture-client");await wait(value=>value.workspace,"Client upload-recovery fixture");
    await evaluate(`document.querySelector('[data-support-tab="new-task"]').click();(()=>{const f=document.querySelector("[data-support-ticket-form]");f.elements.subject.value="Synthetic attachment recovery";f.elements.message.value="Synthetic upload receipt coverage";f.elements.projectId.selectedIndex=1;const files=new DataTransfer();files.items.add(new File(["synthetic receipt"],"fixture-recovery.txt",{type:"text/plain"}));f.elements.attachments.files=files.files;f.elements.attachments.dispatchEvent(new Event("change",{bubbles:true}));return true})()`);
    state.intakeGate=barrier();const beforeIntake=count("/api/support/tickets");
    await evaluate(`document.querySelector("[data-support-ticket-form]").requestSubmit();true`);
    await waitUi(`(()=>{const e=document.querySelector("[data-support-alert]");return e?.textContent.includes("Creating support ticket")&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=="none"&&e.getAttribute("role")==="status"})()`,"Visible announced creation progress");
    state.intakeGate.release();state.intakeGate=null;
    await waitUi(`!!document.querySelector("[data-client-attachment-check]")`,"Partial upload recovery reference exposed");
    const recoveryId=await evaluate(`document.querySelector("[data-client-attachment-check]").dataset.clientAttachmentCheck`);
    assert.equal(count("/api/support/tickets"),beforeIntake+1);
    await waitUi(`document.querySelector("[data-support-alert]")?.textContent.includes("Use Check attachment status")`,"Partial result and original request reference visible");
    assert.match(await evaluate(`document.querySelector("[data-support-alert]").textContent`),/Request:.*Check attachment status/);
    await call("Page.reload",{ignoreCache:true});await wait(value=>value.workspace,"Recovery metadata survives reload");
    await waitUi(`!!document.querySelector("[data-client-attachment-check]")`,"Scoped attachment reference restored");
    await clickLogout();await wait(value=>value.form&&!value.stored,"Recovery account logout");await submit("fixture-client-b");await wait(value=>value.workspace,"Foreign Client recovery isolation");
    assert.equal(await evaluate(`document.querySelectorAll("[data-client-attachment-check]").length`),0);
    await clickLogout();await wait(value=>value.form&&!value.stored,"Foreign account logout");await submit("fixture-client");await wait(value=>value.workspace,"Original Client recovery login");
    await waitUi(`!!document.querySelector("[data-client-attachment-check]")`,"Original recovery reference restored");
    state.attachmentRecovered=true;
    await evaluate(`document.querySelector("[data-client-attachment-check]").click();true`);
    await waitUi(`(()=>{const e=document.querySelector("[data-support-alert]");return e?.textContent.includes("All attachment results are confirmed")&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=="none"&&e.getAttribute("role")==="status"})()`,"Visible confirmed upload recovery feedback");
    assert.equal(await evaluate(`document.querySelectorAll("[data-client-attachment-check]").length`),0);
    assert.equal(count("/api/support/tickets"),beforeIntake+1);
    assert.equal(count("/api/support/ticket-intake/"+recoveryId),1);
    attachmentCheck("Creation progress and confirmed result are visible; partial files recover by scoped GET after reload without a repeated upload");
    assert.equal(attachmentJourney.checks.length,7);assert.equal(attachmentJourney.downloads.length,3);
    attachmentJourney.passed=true;state.attachmentRegression=false;

    // Deliberately exceed the soft deadline separately from the controlled <=5s dashboard case.
    await freshLogin(); state.signInGate = barrier(); state.overviewGate = barrier();
    const beforeSlowSignIn = count("/api/signin"), beforeSlowOverview = count("/api/support/overview");
    await submit("fixture-admin");
    assertNeutralPending(await wait(value => value.state === "signing-in", "Slow credentials pending"), false);
    const slowSignIn = await wait(value => value.state === "signing-in" && value.slow, "Soft slow-service feedback after 5 seconds");
    assertNeutralPending(slowSignIn, false);
    assert.ok(slowSignIn.sinceSubmitMs >= immediateLoginUx.thresholds.slowStatusAfterMs,
      "Soft delay feedback must not claim a slow request before its 5-second threshold");
    assert.match(slowSignIn.message, /taking longer than usual/i);
    assert.match(slowSignIn.message, /automatically/i);
    assert.equal(count("/api/signin"), beforeSlowSignIn + 1);
    assert.equal(count("/api/support/overview"), beforeSlowOverview);
    immediateLoginUx.timings.slowStatusVisibleMs = slowSignIn.sinceSubmitMs;
    await capture("mobile-slow-shell", immediateLoginUx.screenshots);
    checkImmediate("A credential response delayed beyond 5 seconds keeps a neutral shell and explains the wait without replaying credentials",
      { slowStatusAfterMs: slowSignIn.sinceSubmitMs, credentialPosts: 1 });
    state.signInGate.release(); state.signInGate = null;
    const slowChecking = await wait(value => value.state === "checking" && value.pending, "Delayed credentials advance to identity verification");
    assertNeutralPending(slowChecking, true); assert.equal(slowChecking.slow, true,
      "Signing-in to checking must preserve elapsed time and the slow-service status");
    assert.match(slowChecking.message, /taking longer than usual/i);
    state.overviewStatus = 503; state.overviewGate.release(); state.overviewGate = null;
    const slowFailure = await wait(value => value.state === "retry" && value.retry && !value.form, "Delayed identity service failure");
    assert.equal(slowFailure.stored, true); assert.equal(slowFailure.workspace, false);
    assert.equal(count("/api/signin"), beforeSlowSignIn + 1); assert.ok(slowFailure.message.length > 0);
    checkImmediate("Slow status survives the credential-to-identity transition and a failed identity service offers recovery without another credential POST");
    assert.equal(immediateLoginUx.checks.length, 5);
    assert.equal(immediateLoginUx.screenshots.length, 2);
    immediateLoginUx.passed = true;

    // Preserve the ten login cases; supplemental actual-bundle checks
    // reuse this synthetic browser and publish their own independent register.
    assert.equal(record.checks.length, 10);
    await verifySupportWorkspaceBrowser({ call, evaluate, output, requests: () => calls,
      enableFixture: () => { state.workspaceRegression = true; state.overviewStatus = 200; },
      holdTotals: seconds => {
        state.totalsGate = barrier(); state.totalsSeconds = seconds;
        return () => { state.totalsGate?.release(); state.totalsGate = null; };
      }, setTimeRows: rows => { state.timeActive = structuredClone(rows); },
      signInAssignee: async () => {
        state.timeActive = []; state.totalsSeconds = 90;
        await freshLogin(); await submit("fixture-assignee");
        await wait(value => value.workspace && value.active.includes("dashboard") && !value.personalLoading,
          "Assignee personal Dashboard");
      } });

    record.requestCounts = Object.fromEntries([...new Set(calls.map(item => item.path))].map(path => [path, count(path)]));
    record.passed = true;
  });
} catch (error) {
  record.error = error.stack || error.message; throw error;
} finally {
  for (const gate of [state.signInGate, state.overviewGate, state.personalGate, state.totalsGate, state.logoutGate, state.attachmentListGate, state.attachmentContentGate, state.intakeGate]) gate?.release();
  server.closeAllConnections(); await new Promise(done => server.close(done));
  rmSync(directory, { recursive: true, force: true });
  writeFileSync(join(output, "support-login-browser.json"), JSON.stringify(record, null, 2) + "\n");
  console.log(JSON.stringify({ passed: record.passed, checks: record.checks.length, screenshots: record.screenshots.length, immediateLoginUxChecks: immediateLoginUx.checks.length, immediateLoginUxScreenshots: immediateLoginUx.screenshots.length, identityBoundaryChecks: identityBoundary.checks.length, attachmentJourneyChecks: attachmentJourney.checks.length, synthetic: true }));
}
