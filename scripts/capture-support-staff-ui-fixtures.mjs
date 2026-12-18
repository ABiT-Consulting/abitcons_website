// Azure-only component layout evidence. These are synthetic renderer fixtures,
// never authenticated sessions and never native ERP workflow acceptance.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, lstatSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { withSupportSyntheticChrome } from "./inspect-support-preview-browser.mjs";
import { validateCandidateCi } from "./package-support-candidate.mjs";
import { renderSupportMyTasks, supportWorkspaceAccess, renderSupportDevPulseNavigation } from "../src/support-staff-ui.js";
import { renderSupportInternalTask } from "../src/support-internal-ui.js";
import { renderSupportAssigneeDashboard, renderSupportAssigneeReports } from "../src/support-assignee-ui.js";
import { renderSupportReports } from "../src/support-reports-ui.js";
import { renderSupportAssignments, renderSupportTime } from "../src/support-operations-ui.js";
import { renderSupportMessaging } from "../src/support-messaging-ui.js";
import { renderSupportCommands } from "../src/support-command-ui.js";
import { renderSupportPlatformControls } from "../src/support-platforms-ui.js";

const ci = validateCandidateCi(process.env);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const destination = resolve(process.argv[2] || "");
assert.ok(process.argv[2] && lstatSync(destination).isDirectory(), "Existing Azure evidence directory required");
assert.equal(realpathSync(destination), destination);
assert.ok(destination.startsWith(resolve(process.env.BUILD_ARTIFACTSTAGINGDIRECTORY) + sep),
  "UI evidence must stay in this Azure job's artifact staging directory");
const sha = value => createHash("sha256").update(value).digest("hex");
const external = { mode: "EXTERNAL_DEVPULSE_EXISTING", origin: "https://devpulse.abit.ai",
  url: "https://devpulse.abit.ai/timelog", available: false, ownedTimeWriters: 0, migrationAccepted: false };
const identity = { erpSite: "https://staff-ui.fixture", erpUser: "alex@example.test", name: "Alex Morgan",
  accountKind: "Staff", roles: ["Admin", "Assignee"],
  capabilities: ["staff:tasks:read", "staff:task:create", "staff:time:record", "admin:manage"],
  externalTimeTracking: external };
const task = { id: "FIXTURE-TASK-1", erpTaskId: "FIXTURE-TASK-1",
  title: "Review the support workspace layout", company: "Example Company",
  projectId: "FIXTURE-PROJECT", projectName: "Support workspace",
  application: { id: "fixture-app", name: "General Work" }, source: "INTERNAL",
  status: "Open", priority: "Medium", dueDate: "2026-12-10", available: true, ownTimeStatus: "unavailable" };
const internalIdentity = { ...identity, externalTimeTracking: null };
const internalTasks = [{ ...task, ownTimeStatus: "verified", ownTimeSeconds: 3661, canStart: true },
  { ...task, id: "FIXTURE-TASK-2", erpTaskId: "FIXTURE-TASK-2", title: "Improve the report filters",
    ownTimeStatus: "verified", ownTimeSeconds: 125, canStart: true }];
const internalCatalog = { status: "partial", complete: false, freshness: "fresh", readOnly: false,
  revision: "fixture-internal-revision", verifiedAt: "2026-12-03T12:00:00Z",
  counts: { assignedTasks: 3, readableTasks: 2, availableTasks: 2 },
  missingTaskIds: ["UNAVAILABLE-FIXTURE"], missingProjectIds: [], errors: [], tasks: internalTasks };
const channel = { configured: false, dispatchApproved: false, canEnable: false, enabled: false,
  requestedEnabled: false, state: "UNCONFIGURED" };
const navigationAdmin = supportWorkspaceAccess(internalIdentity);
const navigationAssignee = supportWorkspaceAccess({ ...internalIdentity, roles: ["Assignee"],
  capabilities: internalIdentity.capabilities.filter(value => value !== "admin:manage") });
const publishedPackages = {
  available: false, identity: internalIdentity, environment: "PRODUCTION", applicationId: "ai.abit.supportportal",
  downloads: { origin: "https://support.abit.ai", applicationId: "ai.abit.supportportal",
    entries: [["windows-x64", ".exe"], ["android", ".apk"], ["mac-arm64", ".zip"], ["mac-x64", ".zip"]]
      .map(([id, suffix]) => ({ id, available: true, packageKind: "release", version: "1.0.0",
        fileName: "ABiT-Support-1.0.0-" + id + suffix, bytes: 246810, sha256: "ab".repeat(32),
        signing: id === "android" ? "signed" : "unsigned-internal",
        signerSha256: id === "android" ? "cd".repeat(32) : null, notarized: false,
        url: "/api/support/platforms/downloads/" + id })) },
};
const assigneeIdentity = { ...internalIdentity, roles: ["Assignee"],
  capabilities: internalIdentity.capabilities.filter(value => value !== "admin:manage") };
const assigneeNow = new Date("2026-12-04T12:00:00Z");
const assigneeTasks = [
  { ...task, id: "FIXTURE-ASSIGNEE-1", erpTaskId: "FIXTURE-ASSIGNEE-1",
    title: "Resolve an overdue support request", priority: "High", dueDate: "2026-12-02",
    ownTimeSeconds: 3600 },
  { ...task, id: "FIXTURE-ASSIGNEE-2", erpTaskId: "FIXTURE-ASSIGNEE-2",
    title: "Review " + "LONG_UNBROKEN_".repeat(12), status: "Working", dueDate: "2026-12-10",
    ownTimeSeconds: 60 },
  { ...task, id: "FIXTURE-ASSIGNEE-3", erpTaskId: "FIXTURE-ASSIGNEE-3",
    title: "Completed assigned request", projectId: "FIXTURE-PROJECT-2", projectName: "Second project",
    status: "Completed", dueDate: "2026-12-01", ownTimeSeconds: 1800 },
].map(row => ({ ...row, assignedTo: assigneeIdentity.erpUser, assignedUsers: [assigneeIdentity.erpUser],
  ownTimeStatus: "verified" }));
const assigneeCatalog = { schemaVersion: "support-personal-catalog-v1",
  erpSite: assigneeIdentity.erpSite, erpUser: assigneeIdentity.erpUser,
  status: "complete", complete: true, freshness: "fresh", readOnly: false,
  revision: "fixture-assignee-revision", verifiedAt: "2026-12-04T12:00:00Z",
  counts: { assignedTasks: 3, readableTasks: 3, availableTasks: 3 },
  missingTaskIds: [], missingProjectIds: [], errors: [], notices: [], ownTimeStatus: "verified",
  tasks: assigneeTasks };
const assigneePersonal = { ...assigneeIdentity, catalog: assigneeCatalog, tasks: assigneeTasks,
  projects: [{ id: "UNRELATED-PROJECT", name: "Project without my assigned tasks", progress: 99, openTasks: 99 }] };
const emptyAssignee = { ...assigneePersonal, tasks: [], projects: [],
  catalog: { ...assigneeCatalog, tasks: [], counts: { assignedTasks: 0, readableTasks: 0, availableTasks: 0 } } };
const assigneeOptions = { identity: assigneeIdentity, now: assigneeNow };
const fixtures = [
  { id: "assignee-dashboard", screen: "dashboard", assignee: true, noExternalLinks: true,
    expectedMetrics: { outstanding: "2", overdue: "1", completed: "1", projects: "2" }, expectedTime: "1h 31m 0s",
    requiredControls: ['[data-assignee-go="task-reports"]', '[data-staff-open-task="FIXTURE-ASSIGNEE-1"]'],
    html: renderSupportAssigneeDashboard(assigneePersonal, assigneeIdentity, assigneeOptions) },
  { id: "assignee-dashboard-empty", screen: "dashboard", assignee: true, noExternalLinks: true,
    requiredSelectors: ["[data-assignee-empty]"],
    expectedMetrics: { outstanding: "0", overdue: "0", completed: "0", projects: "0" }, expectedTime: "—",
    html: renderSupportAssigneeDashboard(emptyAssignee, assigneeIdentity, assigneeOptions) },
  { id: "assignee-dashboard-error", screen: "dashboard", assignee: true, noExternalLinks: true,
    requiredSelectors: ['[role="alert"]'],
    html: renderSupportAssigneeDashboard(null, assigneeIdentity,
      { ...assigneeOptions, error: "Synthetic assignment service is temporarily unavailable." }) },
  { id: "assignee-dashboard-loading", screen: "dashboard", assignee: true, noExternalLinks: true,
    requiredSelectors: ['[data-assignee-loading][role="status"][aria-busy="true"]'],
    html: renderSupportAssigneeDashboard(null, assigneeIdentity, { ...assigneeOptions, loading: true }) },
  { id: "assignee-task-reports", screen: "task-reports", assignee: true, noExternalLinks: true,
    requiredForm: "[data-assignee-task-filters]",
    requiredControls: ['[name="query"]', '[name="status"]', '[name="project"]', '[name="priority"]'],
    expectedTaskIds: ["FIXTURE-ASSIGNEE-1", "FIXTURE-ASSIGNEE-2", "FIXTURE-ASSIGNEE-3"],
    html: renderSupportAssigneeReports(assigneePersonal, assigneeIdentity, assigneeOptions) },
  { id: "assignee-task-reports-empty", screen: "task-reports", assignee: true, noExternalLinks: true,
    requiredForm: "[data-assignee-task-filters]", requiredControls: ["[data-assignee-filter-reset]"],
    requiredSelectors: ["[data-assignee-empty]"], expectedTaskIds: [],
    html: renderSupportAssigneeReports(assigneePersonal, assigneeIdentity,
      { ...assigneeOptions, filters: { query: "no-matching-assigned-task" } }) },
  { id: "install-published", screen: "install", noExternalLinks: true, expandDetails: true,
    requiredControls: ["windows-x64", "android", "mac-arm64", "mac-x64"].map(id => '[data-platform-download="' + id + '"]'),
    html: renderSupportPlatformControls({ identity: internalIdentity, state: publishedPackages }) },
  { id: "navigation-admin", screen: "navigation", navigation: true, access: navigationAdmin,
    expectedTabs: ["my-tasks", "internal-task", "time", "reports", "assistant", "install", "applications", "messaging"],
    html: renderSupportDevPulseNavigation({ access: navigationAdmin, activeTab: "time", expanded: true }) },
  { id: "navigation-assignee", screen: "navigation", navigation: true, access: navigationAssignee,
    expectedTabs: ["my-tasks", "internal-task", "time", "reports", "assistant", "install"],
    html: renderSupportDevPulseNavigation({ access: navigationAssignee, activeTab: "my-tasks", expanded: true }) },
  { id: "reports-unavailable", screen: "reports", noForms: true,
    html: renderSupportReports({ authorized: true, admin: true, busy: false, externalTimeTracking: external,
      options: { available: false, externalTimeTracking: external, scopes: ["OWN", "TEAM"] }, report: null, error: "" }) },
  { id: "reports-configured", screen: "reports", requiredForm: "[data-time-report-query]", expandDetails: true,
    html: renderSupportReports({ authorized: true, admin: true, busy: false, externalTimeTracking: null,
      options: { available: true, categories: ["WEB", "DESKTOP", "MOBILE"], scopes: ["OWN", "TEAM"] },
      filters: { scope: "OWN", from: "2026-12-01", to: "2026-12-03" }, report: null, error: "" }) },
  { id: "my-tasks", screen: "my-tasks",
    html: renderSupportMyTasks({ ...identity, catalog: { status: "partial", complete: false,
      freshness: "fresh", readOnly: false, revision: "fixture-revision", verifiedAt: "2026-12-03T12:00:00Z",
      notices: [{ code: "ASSIGNED_TASKS_UNAVAILABLE", severity: "warning", count: 1,
        message: "One assigned task is unavailable.", scope: "TASKS" }],
      errors: [], missingTaskIds: ["UNAVAILABLE-FIXTURE"], missingProjectIds: [], tasks: [task] } }, identity) },
  { id: "my-tasks-internal", screen: "my-tasks", noExternalLinks: true,
    requiredControls: ['[data-staff-track-time="FIXTURE-TASK-1"]', '[data-staff-track-time="FIXTURE-TASK-2"]'],
    html: renderSupportMyTasks({ ...internalIdentity, catalog: internalCatalog }, internalIdentity) },
  { id: "time-configured", screen: "time", noExternalLinks: true, expandDetails: true,
    requiredForm: "[data-time-start]",
    requiredControls: ["[data-time-shared-start]", "[data-time-independent-start]", "[data-time-manual-save]",
      "[data-support-timer-display]", '[data-time-action="stop"]'],
    html: renderSupportTime({ authorized: true, admin: true, busy: false, error: "", notice: "Selected task: Review the support workspace layout (FIXTURE-TASK-1).", selectedTimeTaskId: "FIXTURE-TASK-1", externalTimeTracking: null,
      time: { erpSite: identity.erpSite, erpUser: identity.erpUser, available: true, externalTimeTracking: null,
        serverNow: "2026-12-03T12:00:00.000Z", catalog: internalCatalog, activities: [{ name: "Development" }],
        active: [{ id: "FIXTURE-SESSION-1", taskId: task.id, mode: "SINGLE", status: "running", verified: true,
          erpSite: identity.erpSite, erpUser: identity.erpUser, elapsedSeconds: 125,
          serverNow: "2026-12-03T12:00:00.000Z", saveState: "NOT_REQUESTED" }], history: [],
        multi: { erpSite: identity.erpSite, erpUser: identity.erpUser, available: true, complete: true,
          manualAvailable: true, serverNow: "2026-12-03T12:00:00.000Z", active: [], history: [] } } }) },
  { id: "internal-task", screen: "internal-task",
    html: renderSupportInternalTask({ authorized: true, identity, loading: false, busy: false,
      options: { creationAvailable: true, timerAvailable: false, externalTimeTracking: external,
        projects: [{ id: "FIXTURE-PROJECT", name: "Support workspace", company: "Example Company" }],
        applications: [{ id: "fixture-app", name: "General Work", company: "Example Company",
          projectIds: ["FIXTURE-PROJECT"], state: "ACTIVE", isSystem: false }],
        assignees: [{ erpUser: identity.erpUser, fullName: identity.name }] },
      draft: { requestId: "123e4567-e89b-42d3-a456-426614174000", subject: "", details: "",
        projectId: "FIXTURE-PROJECT", applicationId: "fixture-app", priority: "Medium",
        assignee: identity.erpUser, dueDate: null, start: false }, error: "", notice: "" }) },
  { id: "assignments", screen: "assignments",
    html: renderSupportAssignments({ authorized: true, admin: true, busy: false, error: "", notice: "",
      taskId: "FIXTURE-TASK-1", options: { complete: true, writesAvailable: true, reassignmentAvailable: false,
        tasks: [{ id: "FIXTURE-TASK-1", title: "Review support workspace", approvalState: "PENDING_REVIEW" }],
        assignees: [{ erpUser: identity.erpUser, fullName: identity.name }] },
      assignment: { taskId: "FIXTURE-TASK-1", state: "PENDING_REVIEW", nativeAssignments: [] } }) },
  { id: "time", screen: "time", noForms: true,
    html: renderSupportTime({ authorized: true, admin: true, busy: false, error: "", notice: "",
      externalTimeTracking: external, time: { available: false, externalTimeTracking: external,
        active: [], history: [], catalog: { tasks: [] } } }) },
  { id: "messaging", screen: "messaging",
    html: renderSupportMessaging({ authorized: true, loading: false, saving: false, error: "", notice: "",
      settings: { revision: 1, settings: { whatsappEnabled: false, emailEnabled: false, workerEnabled: false },
        channels: { whatsapp: channel, email: channel }, worker: channel,
        updatedAt: "2026-12-03T12:00:00Z", updatedBy: "Release setup" },
      draft: { whatsappEnabled: false, emailEnabled: false, workerEnabled: false },
      readiness: { whatsappInbound: false, whatsappOutbound: false, emailInbound: false,
        emailOutbound: false, dispatchApproved: false } }) },
  { id: "assistant-configured", screen: "assistant", noExternalLinks: true,
    requiredForm: "[data-support-command-form]",
    requiredControls: ['[data-support-command-recovery-form] [name="requestId"]',
      '[data-support-command-recovery-form] button[type="submit"]'],
    html: renderSupportCommands({ authorized: true, busy: false, externalTimeTracking: null,
      options: { available: true, manualFallback: true }, text: "", language: "en-US", error: "", notice: "",
      pending: null, receipt: null, recoveryRequestId: "", recording: false }) },
  { id: "assistant-recovered", screen: "assistant", noExternalLinks: true, noForms: true,
    requiredControls: ["[data-command-status]", "[data-command-new]"],
    html: renderSupportCommands({ authorized: true, busy: false, externalTimeTracking: null,
      options: { available: true, manualFallback: true }, text: "", language: "en-US", error: "", notice: "",
      pending: { requestId: "fixture-recovered-help-request", recoveryOnly: true },
      receipt: { requestId: "fixture-recovered-help-request", state: "CLARIFY", planHash: "a".repeat(64),
        plan: { action: "CLARIFY", question: "Open DevPulse, then My Tasks for your assigned work or Time Reports for your recorded hours." },
        confirmationRequired: false, manualFallback: true }, recording: false }) },
  { id: "assistant", screen: "assistant", noForms: true,
    html: renderSupportCommands({ authorized: true, busy: false, externalTimeTracking: external,
      options: { available: false, manualFallback: true, externalTimeTracking: external },
      text: "", language: "en-US", error: "", notice: "", pending: null, receipt: null, recording: false }) },
  { id: "install", screen: "install",
    html: renderSupportPlatformControls({ identity, state: { available: false, identity, environment: "PRODUCTION" } }) },
];
const builtIndex = readFileSync(join(root, "dist/index.html"), "utf8");
const originalNavigation = readFileSync(join(root, "index.html"), "utf8")
  .match(/<nav class="support-app-nav"[^>]*>[\s\S]*?<\/nav>/)?.[0];
assert.ok(originalNavigation, "Original Support navigation missing");
const originalTabOrder = ["dashboard", "tasks", "new-task", "projects", "account"];
const navigationFrame = fixture => {
  const oldNavigation = originalNavigation.replace(/<button\b([^>]*)>/g, (whole, attributes) => {
    const tab = attributes.match(/data-support-tab="([^"]+)"/)?.[1];
    const visible = fixture.access.tabs.includes(tab) && !(fixture.access.kind === "Assignee" && tab === "tasks");
    return "<button" + attributes.replace(" is-active", "") + (visible ? "" : " hidden") + ">";
  });
  return '<div class="support-app-shell"><aside class="support-panel support-app-sidebar" data-support-navigation-fixture>' +
    oldNavigation + fixture.html + '<div class="sp-sidebar-links" data-original-support-links>Existing company and project links</div>' +
    '</aside><div class="support-panel support-app-content"><h1>Workspace navigation</h1>' +
    '<p>Synthetic navigation layout. Original Support entries stay in their own navigation.</p></div></div>';
};
const cssPaths = [...new Set([...builtIndex.matchAll(/href=["'](\/assets\/[^"']+\.css)["']/g)].map(row => row[1]))];
assert.ok(cssPaths.length, "Built frontend stylesheet is missing");
const stylesheets = cssPaths.map(path => {
  const bytes = readFileSync(join(root, "dist", path.slice(1)));
  return { path, bytes: bytes.length, sha256: sha(bytes) };
});
for (const fixture of fixtures) {
  assert.ok(fixture.navigation ? fixture.html.includes("data-support-devpulse-nav") :
    fixture.html.includes('data-support-staff-screen="' + fixture.screen + '"'),
    "Actual Staff renderer wrapper missing: " + fixture.id);
}
const temporary = mkdtempSync(join(tmpdir(), "support-staff-visual-"));
const requests = [];
const contentTypes = { ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".webp": "image/webp" };
const page = fixture => '<!doctype html><html lang="en" class="support-host"><head>' +
  '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Synthetic Staff UI fixture · ' + fixture.id + '</title>' +
  cssPaths.map(path => '<link rel="stylesheet" href="' + path + '">').join("") +
  '</head><body><div data-synthetic-note style="font:12px system-ui;padding:12px 24px;color:#334155;background:#e8eef6">' +
  'SYNTHETIC COMPONENT FIXTURE · ' + fixture.id + ' · No account, authentication or ERP connection</div>' +
  '<section class="support-portal" id="support-portal" data-support-portal style="padding:24px 0">' +
  '<div class="container">' + (fixture.navigation ? navigationFrame(fixture) :
    '<div class="support-panel support-workspace support-app-content">' + fixture.html + '</div>') +
  '</div></section></body></html>';
const server = createServer((request, response) => {
  const path = new URL(request.url, "http://127.0.0.1").pathname;
  requests.push({ method: request.method, path });
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'none'; script-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'");
  if (!["GET", "HEAD"].includes(request.method)) { response.writeHead(405); response.end(); return; }
  const fixture = path === "/" ? fixtures[0] : fixtures.find(row => path === "/__fixture/" + row.id);
  if (fixture) { response.setHeader("Content-Type", "text/html; charset=utf-8"); response.end(request.method === "HEAD" ? "" : page(fixture)); return; }
  if (path.startsWith("/assets/")) {
    const candidate = resolve(root, "dist", "." + path);
    if (candidate.startsWith(resolve(root, "dist") + sep) && existsSync(candidate) && lstatSync(candidate).isFile()) {
      response.setHeader("Content-Type", contentTypes[extname(candidate)] || "application/octet-stream");
      response.end(request.method === "HEAD" ? "" : readFileSync(candidate)); return;
    }
  }
  response.writeHead(404); response.end();
});
await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
const baseUrl = "http://127.0.0.1:" + server.address().port;
const evidence = { version: 1, evidenceKind: "SYNTHETIC_STAFF_COMPONENT_VISUALS",
  ...ci, capturedAt: new Date().toISOString(), synthetic: true, authenticated: false, nativeErpAcceptance: false,
  realCredentialsUsed: false, sessionOrRoleInjection: false, productionApplicationBooted: false,
  formSubmissions: 0, externalLinksFollowed: 0, stylesheets, screenshots: [], failures: [], passed: false };
try {
  await withSupportSyntheticChrome({ baseUrl, directory: temporary }, async ({ call }) => {
    const cdp = async (method, params = {}) => {
      const result = await call(method, params);
      assert.equal(result.error, undefined, method + " failed");
      return result.result;
    };
    const evaluate = async expression => {
      const result = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      assert.equal(result.exceptionDetails, undefined, "Synthetic fixture evaluation failed");
      return result.result?.value;
    };
    await cdp("Page.enable");
    for (const viewport of [{ name: "desktop", width: 1440, height: 1000, mobile: false },
      { name: "mobile", width: 390, height: 844, mobile: true }]) {
      await cdp("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height,
        deviceScaleFactor: 1, mobile: viewport.mobile });
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" },
        { name: "prefers-reduced-motion", value: "reduce" }] });
      for (const fixture of fixtures) {
        await cdp("Page.navigate", { url: baseUrl + "/__fixture/" + fixture.id });
        for (let attempt = 0; attempt < 100; attempt++) {
          if (await evaluate('document.readyState==="complete" && location.pathname===' + JSON.stringify("/__fixture/" + fixture.id))) break;
          await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
        }
        await evaluate("document.fonts.ready.then(()=>true)");
        if (fixture.expandDetails) await evaluate("[...document.querySelectorAll('details')].forEach(e=>e.open=true)");
        let navigation = null;
        if (fixture.navigation) {
          const snapshot = () => evaluate("(()=>{const group=document.querySelector('[data-support-devpulse-nav]'),legacy=document.querySelector('.support-app-nav');return{groups:document.querySelectorAll('[data-support-devpulse-nav]').length,open:group.open,summary:group.querySelector('summary').textContent.trim(),legacyTabs:[...legacy.querySelectorAll('[data-support-tab]')].map(e=>e.dataset.supportTab),childTabs:[...group.querySelectorAll('[data-support-tab]')].filter(e=>!e.hidden).map(e=>e.dataset.supportTab),legacyBeforeGroup:legacy.nextElementSibling===group,linksAfterGroup:group.nextElementSibling.hasAttribute('data-original-support-links')}})()");
          const initial = await snapshot();
          await evaluate("document.querySelector('[data-support-devpulse-nav] summary').focus()");
          for (const type of ["keyDown", "keyUp"])
            await cdp("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32 });
          const collapsed = await snapshot();
          for (const type of ["keyDown", "keyUp"])
            await cdp("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
          const collapsedChildFocusable = await evaluate("!!document.activeElement.closest('[data-support-devpulse-nav] [data-support-tab]')");
          // Tab from the last collapsed control can leave the document. Return
          // the target to the foreground before the next independent key check.
          await cdp("Page.bringToFront");
          await evaluate("document.querySelector('[data-support-devpulse-nav] summary').focus()");
          const reopenFocus = await evaluate("({documentFocused:document.hasFocus(),summaryFocused:document.activeElement===document.querySelector('[data-support-devpulse-nav] summary')})");
          // A complete Enter press includes its character payload. Without it,
          // CDP emits keydown/keyup but omits native summary activation.
          await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter",
            windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" });
          await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
          const expanded = await snapshot();
          navigation = { initial, collapsed, expanded, collapsedChildFocusable, reopenFocus,
            passed: initial.groups === 1 && initial.summary === "DevPulse" && initial.open &&
              !collapsed.open && !collapsedChildFocusable && reopenFocus.documentFocused && reopenFocus.summaryFocused && expanded.open &&
              JSON.stringify(expanded.legacyTabs) === JSON.stringify(originalTabOrder) &&
              JSON.stringify(expanded.childTabs) === JSON.stringify(fixture.expectedTabs) &&
              expanded.legacyBeforeGroup && expanded.linksAfterGroup };
        }
        const metrics = await evaluate("(()=>{const root=document.querySelector('[data-support-staff-screen],[data-support-navigation-fixture]');const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'};const controls=[...root.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select,textarea,button,a.sp-plain-btn,a.support-button,summary.support-devpulse-nav__toggle')].filter(visible);const boxes=controls.map(e=>{const r=e.getBoundingClientRect();return{tag:e.tagName,name:e.getAttribute('name')||e.textContent.trim().slice(0,60),x:r.x,y:r.y,width:r.width,height:r.height,disabled:!!e.disabled}});const overlaps=[];for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){const a=boxes[i],b=boxes[j];if(Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)>1&&Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y)>1)overlaps.push([i,j])}return{screen:root.dataset.supportStaffScreen||'navigation',viewport:innerWidth,pageWidth:document.documentElement.scrollWidth,screenWidth:root.getBoundingClientRect().width,forms:root.querySelectorAll('form').length,formGrids:[...root.querySelectorAll('form,.support-form-grid,.sp-filter-row,.support-staff-form-grid,.support-staff-channels,.support-platform-grid')].filter(visible).filter(e=>getComputedStyle(e).display==='grid').map(e=>({className:e.className,columns:getComputedStyle(e).gridTemplateColumns})),controls:boxes,overlaps,heading:root.querySelector('h1,h2')?.textContent||'',stylesheets:[...document.styleSheets].filter(x=>x.href).length}})()");
        const failures = [];
        if (navigation && !navigation.passed) failures.push("DevPulse navigation role/order/keyboard disclosure failed");
        if (metrics.pageWidth > viewport.width + 1 || metrics.screenWidth > viewport.width + 1) failures.push("Horizontal page overflow");
        if (!metrics.controls.length && fixture.id !== "install") failures.push("No visible control in expected screen");
        if (metrics.controls.some(row => row.height < 36 || row.width < 28)) failures.push("Visible control smaller than36px high/28px wide");
        if (metrics.overlaps.length) failures.push("Overlapping controls");
        // Exercise the actual expanded weight controls, not the retained layout
        // rectangles of inputs hidden inside closed native <details>.
        if (fixture.id === "time-configured") {
          const expanded = await evaluate("document.querySelectorAll('[data-time-shared-start] details[open], [data-time-manual-save] details[open]').length");
          if (expanded !== 2 || metrics.controls.filter(row => row.name.startsWith("weight:")).length !== 4)
            failures.push("Shared/manual effort weights were not fully expanded and measured");
        }
        if (viewport.width <= 700 && metrics.formGrids.some(row => row.columns.trim().split(/\s+/).length > 1))
          failures.push("Mobile form/filter grid must stack to one readable column");
        if (fixture.noForms && metrics.forms !== 0) failures.push("Unavailable feature exposed a form");
        if (fixture.requiredForm && !await evaluate("!!document.querySelector(" + JSON.stringify(fixture.requiredForm) + ")")) failures.push("Configured form missing");
        for (const selector of [...fixture.requiredControls || [], ...fixture.requiredSelectors || []]) {
          if (!await evaluate("!!document.querySelector(" + JSON.stringify(selector) + ")")) failures.push("Required screen element missing: " + selector);
        }
        if (fixture.assignee) {
          const scope = await evaluate("(()=>{const root=document.querySelector('[data-support-staff-screen]');return{adminControls:root.querySelectorAll('[data-admin-panel],[data-admin-company],[data-admin-status],[data-support-assign-task],[name=scope] option[value=TEAM]').length,metrics:Object.fromEntries([...root.querySelectorAll('[data-assignee-metric]')].map(e=>[e.dataset.assigneeMetric,e.textContent.trim()])),tasks:[...root.querySelectorAll('[data-assignee-task-row]')].map(e=>e.dataset.assigneeTaskRow),time:root.querySelector('[data-assignee-time-value]')?.textContent,unrelatedProject:root.textContent.includes('Project without my assigned tasks')}})()");
          if (scope.adminControls || scope.unrelatedProject) failures.push("Assignee screen exposed team controls or an unassigned project");
          for (const [metric, expected] of Object.entries(fixture.expectedMetrics || {}))
            if (scope.metrics[metric] !== expected) failures.push("Assigned-task metric mismatch: " + metric);
          if (fixture.expectedTime !== undefined && scope.time !== fixture.expectedTime) failures.push("Own recorded-time summary mismatch");
          if (fixture.expectedTaskIds && JSON.stringify([...scope.tasks].sort()) !== JSON.stringify([...fixture.expectedTaskIds].sort()))
            failures.push("Personal report task rows do not match the scoped result");
        }
        if (fixture.noExternalLinks && await evaluate("[...document.querySelectorAll('[data-support-staff-screen] a[href]')].some(a=>a.href.startsWith('https://devpulse.abit.ai/'))"))
          failures.push("Integrated Support workspace exposed a DevPulse action");
        await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        const focus = await evaluate("(()=>{const e=document.activeElement,s=getComputedStyle(e);return{tag:e.tagName,insideStaff:!!e.closest('[data-support-staff-screen],[data-support-navigation-fixture]'),focusVisible:e.matches(':focus-visible'),outlineStyle:s.outlineStyle,outlineWidth:s.outlineWidth,outlineColor:s.outlineColor,boxShadow:s.boxShadow}})()");
        if (metrics.controls.some(row => !row.disabled) && (!focus.insideStaff || !focus.focusVisible ||
          !((focus.outlineStyle !== "none" && parseFloat(focus.outlineWidth) >= 1) || focus.boxShadow !== "none")))
          failures.push("Keyboard focus indicator is not visible");
        const layout = await cdp("Page.getLayoutMetrics");
        const height = Math.max(viewport.height, Math.ceil(layout.cssContentSize?.height || layout.contentSize.height));
        assert.ok(height <= 10000, "Fixture unexpectedly exceeds capture bound");
        const capture = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: viewport.width, height, scale: 1 } });
        const bytes = Buffer.from(capture.data, "base64");
        const filename = "staff-ui-" + fixture.id + "-" + viewport.name + ".png";
        writeFileSync(join(destination, filename), bytes, { flag: "wx" });
        evidence.screenshots.push({ fixture: fixture.id, viewport, file: filename, bytes: bytes.length,
          sha256: sha(bytes), rendererHtmlSha256: sha(fixture.html), metrics, focus, navigation, passed: !failures.length, failures });
        evidence.failures.push(...failures.map(message => ({ fixture: fixture.id, viewport: viewport.name, message })));
      }
    }
  });
  assert.equal(requests.some(row => row.path.startsWith("/api/") || !["GET", "HEAD"].includes(row.method)), false,
    "A synthetic fixture attempted an API request or form submission");
  evidence.fixtureRequests = requests;
  evidence.passed = evidence.failures.length === 0;
} catch (error) {
  evidence.failures.push({ stage: "capture", message: String(error.message).slice(0, 400) });
} finally {
  await new Promise(resolveClose => server.close(resolveClose));
  rmSync(temporary, { recursive: true, force: true });
  const file = join(destination, "staff-ui-visual-evidence.json");
  writeFileSync(file, JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" });
  console.log(JSON.stringify({ evidence: basename(file), screenshots: evidence.screenshots.length,
    passed: evidence.passed, failures: evidence.failures, authenticated: false, nativeErpAcceptance: false }));
}
assert.equal(evidence.passed, true, "Synthetic Staff layout validation failed; review published screenshots");
