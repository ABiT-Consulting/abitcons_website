import { createSupportNativeAssignmentHistory } from "../server/support-native-assignment-history.js";
import { createSupportOperationsController } from "../src/support-operations-ui.js";
import { createSupportTimeLedgerReports } from "../server/support-time-ledger-reports.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { createRequire } from "node:module";
const { PDFDocument } = createRequire(import.meta.url)("../server/vendor/devpulse/pdf-lib.cjs");
import { createErpSupportService } from "../server/erp-support.js";
import { createSupportDevMutationPolicy } from "../server/support-dev-mutation-policy.js";
import { createSupportV2Routes } from "../server/support-v2-routes.js";
import { createWorkItemRegistry } from "../server/support-work-items.js";
import { createSupportMultiTime } from "../server/support-multi-time.js";
import { createSupportDevPulseTimer } from "../server/support-devpulse-timer.js";
import { TimeSessionStore } from "../server/vendor/devpulse/time-session-store.mjs";
import { createApplicationRegistry } from "../server/support-applications.js";
import { makeLegacyDevPulseFixture } from "./fixtures/support-legacy-devpulse.mjs";

const SITE = "https://internal-erp.test";
const ADMIN = "admin@internal.test";
const STAFF = "assignee@internal.test";
const OTHER = "other@internal.test";
const CLIENT = "client@internal.test";
const DISABLED = "disabled@internal.test";
const UNENROLLED = "unenrolled@internal.test";
const COMPANY = "Internal Fixture Company";
const OTHER_COMPANY = "Foreign Fixture Company";
const CUSTOMER = "Client Fixture Customer";
const PROJECT = "PROJECT-INTERNAL-A";
const OTHER_PROJECT = "PROJECT-INTERNAL-B";
const CLIENT_TASK = "TASK-CLIENT-EXISTING";
const OWN_TASK = "TASK-OWN-EXISTING";
const json = (status, value, headers = {}) => new Response(JSON.stringify(value), {
  status, headers: { "content-type": "application/json", ...headers },
});

async function withFixture(run, config = {}) {
  const directory = mkdtempSync(join(tmpdir(), "support-internal-integration-"));
  const dbPath = join(directory, "candidate.sqlite");
  const enrollmentPath = join(directory, "enrollments.json");
  const envKeys = ["ERPNEXT_SUPPORT_URL", "ERPNEXT_SUPPORT_API_KEY", "ERPNEXT_SUPPORT_API_SECRET",
    "SUPPORT_SESSION_DB", "SUPPORT_ENROLLMENTS_FILE", "SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE",
    "SUPPORT_SESSION_TTL_HOURS", "SUPPORT_INTERNAL_CREATE_ENABLED"];
  const oldEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  Object.assign(process.env, {
    ERPNEXT_SUPPORT_URL: SITE, ERPNEXT_SUPPORT_API_KEY: "synthetic-key",
    ERPNEXT_SUPPORT_API_SECRET: "synthetic-secret", SUPPORT_SESSION_DB: dbPath,
    SUPPORT_ENROLLMENTS_FILE: enrollmentPath, SUPPORT_SESSION_TTL_HOURS: "8",
  });
  delete process.env.SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE;
  delete process.env.SUPPORT_INTERNAL_CREATE_ENABLED;
  const manifest = {
    version: 1, erpSite: SITE, reviewId: "internal-fixture-enrollment", reviewedBy: "reviewer@internal.test",
    principals: [STAFF, OTHER, DISABLED].map(erpUser => ({ erpUser, accountKind: "Staff", enabled: true })),
  };
  writeFileSync(enrollmentPath, JSON.stringify(manifest));
  const user = (name, extra = {}) => ({ name, username: name.split("@")[0], full_name: name, email: name,
    enabled: 1, custom_support_portal_enabled: 1, custom_support_admin: 0, custom_support_customer: "", ...extra });
  const users = {
    [ADMIN]: user(ADMIN, { custom_support_admin: 1 }),
    [STAFF]: user(STAFF), [OTHER]: user(OTHER), [DISABLED]: user(DISABLED, { enabled: 0 }),
    [UNENROLLED]: user(UNENROLLED), [CLIENT]: user(CLIENT, { custom_support_customer: CUSTOMER }),
  };
  if (config.builtin === true) {
    users.Administrator = user("Administrator", { custom_support_admin: 1, email: "builtin@internal.test" });
  }
  const companies = [{ name: COMPANY, company_name: COMPANY }, { name: OTHER_COMPANY, company_name: OTHER_COMPANY }];
  const projects = [
    { name: PROJECT, project_name: "Internal fixture project", company: COMPANY, status: "Open",
      is_active: "Yes", custom_support_customer: CUSTOMER, _assign: "[]" },
    { name: OTHER_PROJECT, project_name: "Foreign fixture project", company: OTHER_COMPANY, status: "Open",
      is_active: "Yes", custom_support_customer: "", _assign: JSON.stringify([STAFF]) },
  ];
  const tasks = [
    { name: CLIENT_TASK, project: PROJECT, subject: "Existing Client fixture", description: "Existing Client details",
      status: "Open", priority: "Medium", modified: "2026-12-02 09:00:00", _assign: "[]" },
    { name: OWN_TASK, project: PROJECT, subject: "Existing Staff fixture", description: "Existing Staff details",
      status: "Open", priority: "High", modified: "2026-12-02 09:00:00", _assign: JSON.stringify([STAFF]) },
  ];
  const todos = [
    { name: "TODO-PROJECT-STAFF", reference_type: "Project", reference_name: PROJECT, allocated_to: STAFF, status: "Open" },
    { name: "TODO-TASK-STAFF", reference_type: "Task", reference_name: OWN_TASK, allocated_to: STAFF, status: "Open" },
  ];
  const files = [], timesheets = [];
  const employees = [STAFF, OTHER, ADMIN].map((user_id, index) => ({ name: "EMP-FIXTURE-" + index, user_id, company: COMPANY, status: "Active" }));
  const activities = [{ name: "Development" }, { name: "Support" }];
  const docTypes = [{ name: "Timesheet Detail", fields: [{ fieldname: "hours", fieldtype: "Float" },
    { fieldname: "from_time", fieldtype: "Datetime" }, { fieldname: "to_time", fieldtype: "Datetime" }] },
    { name: "Timesheet", fields: [{ fieldname: "user", fieldtype: "Link", options: "User", reqd: 0, read_only: 1 },
      { fieldname: "employee", fieldtype: "Link", options: "Employee", reqd: 0, read_only: 0 },
      { fieldname: "company", fieldtype: "Link", options: "Company", reqd: 0, read_only: 0 }] }];
  const propertySetters = [], customFields = [];
  const nativeSheet = doc => ({ ...doc, time_logs: doc.time_logs.map((line,index) => ({ ...line,
    name: line.name || doc.name + "-DETAIL-" + index })) });
  let timerStore, nativeProviders, timeMs = Date.UTC(2026, 11, 2, 7, 0, 0);
  const events = [], timerEvents = [], pendingAssignments = [], relayEvents = [];
  const controls = { taskPost: "success", assignmentPost: "success", onGet: null, afterTaskPost: null, timesheetMode: "success",
    nativeApiPrincipal: ADMIN };
  let service, inspectDb, workItems, applications, app, otherApp, createdCount = 0;
  const matches = (row, filters) => filters.every(filter => {
    if (filter.length === 4) {
      const [doctype,field,operator,value] = filter;
      return doctype === "Timesheet Detail" && Array.isArray(row.time_logs) && row.time_logs.some(line => matches(line, [[field,operator,value]]));
    }
    const [field,operator,value] = filter;
    return operator === "=" ? row[field] === value : operator === "in" ? value.includes(row[field]) :
      operator === "!=" ? row[field] !== value : operator === "<=" ? row[field] <= value :
      operator === ">=" ? row[field] >= value : operator === "like" ? true : false;
  });
  const page = (rows, url) => rows.slice(Number(url.searchParams.get("limit_start") || 0),
    Number(url.searchParams.get("limit_start") || 0) + Number(url.searchParams.get("limit_page_length") || 500));
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input)), method = options.method || "GET";
    assert.equal(url.origin, SITE, "No request may leave the synthetic ERP fixture.");
    const filters = JSON.parse(url.searchParams.get("filters") || "[]");
    let body;
    if (options.body && method !== "GET" && url.pathname !== "/api/method/login") body = JSON.parse(options.body);
    const event = { method, path: url.pathname, filters, body };
    events.push(event);
    if (method === "GET") await controls.onGet?.(url);
    if (url.pathname === "/api/method/login") {
      const form = new URLSearchParams(String(options.body)), login = form.get("usr");
      if (!users[login] || form.get("pwd") !== "fixture-password") return json(401, {});
      return json(200, { message: "Logged In" }, {
        "set-cookie": "sid=fixture-" + encodeURIComponent(login) + "; Path=/; HttpOnly",
      });
    }
    if (url.pathname === "/api/method/frappe.auth.get_logged_user") {
      const match = String(options.headers?.Cookie || "").match(/sid=fixture-([^;]+)/);
      const apiPrincipal = options.headers?.Authorization === "token synthetic-key:synthetic-secret"
        ? controls.nativeApiPrincipal : "Guest";
      return json(200, { message: match ? decodeURIComponent(match[1]) : apiPrincipal });
    }
    if (method === "POST" && url.pathname === "/api/resource/Task") {
      if (controls.taskPost === "reject") return json(403, { message: "Synthetic Task write denied" });
      const row = { ...body, name: "TASK-INTERNAL-" + String(++createdCount).padStart(4, "0"),
        modified: "2026-12-02 10:00:00", _assign: "[]" };
      tasks.push(row);
      await controls.afterTaskPost?.(row);
      if (controls.taskPost === "lost") throw new Error("Synthetic lost Task creation response");
      return json(200, { data: row });
    }
    if (method === "POST" && url.pathname === "/api/method/frappe.desk.form.assign_to.add") {
      assert.equal(body.args.doctype, "Task");
      assert.equal(body.args.notify, 0, "Native assignment must not send test notifications");
      assert.equal(body.args.assign_to.length, 1);
      const row = { name: "TODO-CREATED-" + events.length, reference_type: "Task",
        reference_name: body.args.name, allocated_to: body.args.assign_to[0], status: "Open" };
      if (controls.assignmentPost === "reject") return json(403, { message: "Synthetic assignment denied" });
      if (controls.assignmentPost === "lost_late") {
        pendingAssignments.push(row);
        throw new Error("Synthetic lost assignment response");
      }
      todos.push(row);
      if (controls.assignmentPost === "lost_confirmed") throw new Error("Synthetic lost assignment response");
      return json(200, { message: [row] });
    }
    if (method === "POST" && url.pathname === "/api/resource/Timesheet") {
      assert.equal(body.docstatus, 0); assert.equal(body.company, COMPANY);
      assert.ok(body.time_logs.every(row => row.is_billable === 0 && row.billable_hours === 0));
      if (controls.timesheetMode === "unavailable") throw new Error("Synthetic native time service unavailable before acknowledgement");
      const name = "TIMESHEET-FIXTURE-" + (timesheets.length + 1);
      const doc = { ...body, name, total_billable_hours: 0,
        start_date: body.time_logs.map(row => row.from_time.slice(0,10)).sort()[0],
        end_date: body.time_logs.map(row => row.to_time.slice(0,10)).sort().at(-1),
        time_logs: body.time_logs.map((row,index) => ({ ...row, name: name + "-DETAIL-" + index })) };
      if (controls.timesheetMode === "wrong_user") doc.user = OTHER;
      if (controls.timesheetMode === "drop_user") delete doc.user;
      timesheets.push(doc);
      if (controls.timesheetMode === "lost") throw new Error("Synthetic lost native time response");
      return json(200, { data: doc });
    }
    if (method === "POST" && url.pathname === "/api/method/frappe.desk.form.assign_to.remove") {
      assert.equal(body.doctype, "Task");
      const matching = todos.filter(row => row.reference_type === "Task" && row.reference_name === body.name &&
        row.allocated_to === body.assign_to && row.status === "Open");
      matching.forEach(row => { row.status = "Cancelled"; });
      return json(200, { message: [] });
    }
    const resource = url.pathname.match(/^\/api\/resource\/([^/]+)(?:\/(.+))?$/);
    if (resource && method === "GET") {
      const type = decodeURIComponent(resource[1]), id = resource[2] ? decodeURIComponent(resource[2]) : null;
      if (config.builtin === true && type === "User" && id === "Administrator") {
        const match = String(options.headers?.Cookie || "").match(/sid=fixture-([^;]+)/);
        event.cookiePrincipal = match ? decodeURIComponent(match[1]) : null;
        event.serviceTokenDenied = event.cookiePrincipal !== "Administrator";
        if (event.serviceTokenDenied) return json(403, { message: "Synthetic built-in User token restriction" });
      }
      const rows = type === "User" ? Object.values(users) : type === "Company" ? companies :
        type === "Project" ? projects : type === "Task" ? tasks : type === "ToDo" ? todos : type === "File" ? files :
        type === "System Settings" ? [{ name: "System Settings", time_zone: "America/Adak", float_precision: "3" }] :
        type === "DocType" ? docTypes : type === "Custom Field" ? customFields :
        type === "Property Setter" ? propertySetters : type === "Employee" ? employees : type === "Activity Type" ? activities : type === "Timesheet" ? timesheets.map(nativeSheet) :
        type === "Timesheet Detail" ? timesheets.map(nativeSheet).flatMap(doc => doc.time_logs.map(row => ({ ...row,
          parent: doc.name, parenttype: "Timesheet" }))) : null;
      if (rows) {
        if (id) {
          const row = rows.find(value => value.name === id);
          return row ? json(200, { data: row }) : json(404, {});
        }
        let parentRows = rows.filter(row => matches(row, filters));
        if (config.nativeParentJoin === true && type === "Timesheet" &&
            filters.some(filter => filter.length === 4 && filter[0] === "Timesheet Detail")) {
          // The installed resource route ignores distinct=1 unless group_by=name
          // is requested. A faulty grouped response must still fail closed.
          if (url.searchParams.get("group_by") !== "name" || controls.duplicateGroupedParents) {
            parentRows = parentRows.flatMap(row => row.time_logs.map(() => row));
          }
        }
        const selected = page(parentRows, url);
        const fields = JSON.parse(url.searchParams.get("fields") || '["*"]');
        return json(200, { data: config.projectToDoFields === true && type === "ToDo" && !fields.includes("*")
          ? selected.map(row => Object.fromEntries(fields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]])))
          : selected });
      }
    }
    throw new Error("Unexpected synthetic route/write: " + method + " " + url.pathname);
  };
  const syntheticFetch = globalThis.fetch;
  try {
    const timer = config.timer ? { available: true, supportsIdempotency: true,
      start: async input => {
        timerEvents.push(structuredClone(input));
        return config.timer(input, { users, tasks, todos, timerEvents });
      }, ...config.timerFlags } : null;
    const serviceOptions = { rootDir: directory, internalTaskTimer: timer, assignmentClock: () => timeMs,
      assignmentWritesEnabled: config.assignment === true,
      assignmentContract: config.contractMissing !== true ? { version: 1, environment: "DEV", verified: true, erpSite: SITE,
        nativeNotificationsSuppressed: true, assignmentApi: "frappe.desk.form.assign_to", reviewId: "synthetic-contract",
        reviewedBy: "fixture-only", expiresAt: "2099-01-01T00:00:00Z", approvedDevProjectIds: config.approvedDevProjectIds || [PROJECT, OTHER_PROJECT] } : null };
    // These integration cases use only the exact fake ERP origin asserted by fetch.
    // Explicit admission belongs to the fixture; an absent production callback must
    // continue to deny writes. Preserve explicit null for the denial regression.
    serviceOptions.assertNativeMutationAdmission = Object.hasOwn(config, "assertNativeMutationAdmission")
      ? config.assertNativeMutationAdmission : event => {
        assert.equal(new URL(SITE).hostname.endsWith(".test"), true);
        assert.equal(globalThis.fetch, syntheticFetch);
        assert.equal(event.method, "POST");
        assert.ok(new Set(["/api/resource/Task", "/api/resource/Timesheet",
          "/api/method/frappe.desk.form.assign_to.add", "/api/method/frappe.desk.form.assign_to.remove"])
          .has(event.path), "Only explicit fake ERP mutation routes may be admitted.");
      };
    serviceOptions.nativeMutationRuntimeIdentity = config.nativeMutationRuntimeIdentity || null;
    serviceOptions.clientIntakeAdapter = config.clientIntakeAdapter || null;
    serviceOptions.legacyTimeProvenanceConfiguration = config.legacyTimeProvenanceConfiguration || null;
    if (config.enabled !== "default") serviceOptions.internalCreateEnabled = config.enabled !== false;
    if (config.nativeRevisionHistory) {
      serviceOptions.historicalAssignmentsFactory = ({ erpSite, nativeReaders }) =>
        createSupportNativeAssignmentHistory({ erpSite, providers: nativeReaders, now: () => timeMs,
          configuration: { version: 1, mode: "NATIVE_REVISION", environment: "DEV", erpSite, reviewed: true,
            reviewId: "synthetic-native-revision", reviewedBy: ADMIN, sourceId: "fixture-native-revisions",
            evidenceId: "fixture-document-revisions", expiresAt: "2099-01-01T00:00:00Z",
            nativeTimeZone: "America/Adak", approvedProjectIds: [PROJECT], approvedCompanyIds: [COMPANY] } });
    }
    if (config.nativeTimer) {
      timerStore = new TimeSessionStore(join(directory, "authoritative-timer-fixture.sqlite"), { now: () => timeMs });
      serviceOptions.timerFactory = ({ erpSite, providers }) => {
        nativeProviders = providers;
        const scopedProviders = { ...providers, assertWriter: async () => ({ verified: true, erpSite, ledgerId: "isolated-synthetic-ledger",
          writerId: "synthetic-only", exclusive: true, previousWriterFenced: true }) };
        const timer = createSupportDevPulseTimer({ erpSite, store: timerStore, ledgerId: "isolated-synthetic-ledger",
          writerId: "synthetic-only", writerConfigured: true, providers: scopedProviders });
        return { ...timer, multiTime: createSupportMultiTime({ erpSite, store: timerStore, timer, providers: scopedProviders }),
          reportLedger: createSupportTimeLedgerReports({ erpSite, store: timerStore, nativeWriter: timer.nativeWriter, authorize: scopedProviders.authorizeReport }) };
      };
    }
    if (config.relay) serviceOptions.relayFactory = ({ erpSite }) => ({
      available: true, projectId: "g-p-support-integration-fixture",
      plan: async (scope,input) => {
        relayEvents.push({erpUser:scope.erpUser,requestId:input.requestId,channel:input.channel});
        const plan = await config.relay(scope,input,{users,tasks,todos,controls});
        return {verified:true,erpSite,erpUser:scope.erpUser,requestId:input.requestId,
          namespace:"abit:support",projectId:"g-p-support-integration-fixture",plan};
      },
    });
    service = createErpSupportService(serviceOptions);
    inspectDb = new DatabaseSync(dbPath);
    workItems = createWorkItemRegistry({ db: inspectDb, erpSite: SITE });
    applications = createApplicationRegistry({ db: inspectDb, erpSite: SITE });
    workItems.record({ erpTaskId: CLIENT_TASK, origin: "CLIENT_TICKET", customerVisible: true },
      { actor: ADMIN, reason: "Synthetic existing Client scope" });
    workItems.record({ erpTaskId: OWN_TASK, origin: "INTERNAL", customerVisible: false },
      { actor: ADMIN, reason: "Synthetic existing Staff scope" });
    app = applications.createApplication({ code: "INTERNAL_APP", name: "Internal fixture application",
      category: "WEB", owner: STAFF, company: COMPANY, projectIds: [PROJECT] },
    { actor: ADMIN, reason: "Synthetic reviewed application" });
    otherApp = applications.createApplication({ code: "FOREIGN_APP", name: "Foreign fixture application",
      category: "INTEGRATION", owner: OTHER, company: OTHER_COMPANY, projectIds: [OTHER_PROJECT] },
    { actor: ADMIN, reason: "Synthetic other application" });
    applications.assignPrimary({ erpTaskId: OWN_TASK, origin: "INTERNAL", company: COMPANY,
      projectId: PROJECT, applicationId: app.id }, { actor: ADMIN, reason: "Synthetic initial binding", expectedRevision: 0 });
    const login = async principal => {
      const identity = await service.login(principal, "fixture-password");
      return { identity, request: { headers: { authorization: "Bearer " + identity.sessionToken } } };
    };
    const sendJson = (response, status, value) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const routes = createSupportV2Routes({ service, sendJson, readJsonBody: async request => request.fixtureBody ?? {} });
    const streamRoutes = createSupportV2Routes({ service, sendJson });
    const route = async (path, request, { method = "GET", body, realStream = false,
      rawBody, contentType = "application/json" } = {}) => {
      const response = { status: null, headers: {}, bytes: Buffer.alloc(0),
        writeHead(status, headers) { this.status = status; this.headers = headers; },
        end(value) { this.bytes = Buffer.isBuffer(value) ? value : ArrayBuffer.isView(value) ?
          Buffer.from(value.buffer,value.byteOffset,value.byteLength) : Buffer.from(String(value ?? "")); } };
      const activeRequest = realStream ? Object.assign(Readable.from([rawBody ?? JSON.stringify(body ?? {})]),
        request, { method, headers: { ...request?.headers, "content-type": contentType } }) :
        { ...request, method, fixtureBody: body };
      const handled = await (realStream ? streamRoutes : routes)(activeRequest, response,
        new URL(path, "http://fixture-local.test"));
      const text = response.bytes.toString();
      let value = null;
      try { value = text ? JSON.parse(text) : null; } catch { /* CSV remains text. */ }
      return { ...response, text, value, handled };
    };
    const payload = (extra = {}) => ({ requestId: "internal-fixture-request-0001", projectId: PROJECT,
      applicationId: app.id, subject: "Create internal synthetic work", details: "Synthetic internal work details.",
      priority: "High", dueDate: "2026-12-10", start: false, ...extra });
    const taskWrites = () => events.filter(event => event.method === "POST" && event.path === "/api/resource/Task");
    const assignmentWrites = () => events.filter(event => event.method === "POST" &&
      event.path === "/api/method/frappe.desk.form.assign_to.add");
    await run({ service, login, route, payload, taskWrites, assignmentWrites, events, timerEvents, relayEvents,
      controls, users, projects, tasks, todos, files, app, otherApp, applications, workItems,
      inspectDb, manifest, enrollmentPath, pendingAssignments, timesheets, employees, timerStore, nativeProviders,
      docTypes, propertySetters, customFields, advance: seconds => { timeMs += seconds * 1000; } });
  } finally {
    service?.close();
    inspectDb?.close();
    timerStore?.db.close();
    globalThis.fetch = oldFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}
const outcome = response => response.value?.result || response.value;
const create = (f, request, body) => f.route("/api/support/internal-tasks", request, { method: "POST", body });
const retry = (f, request, requestId, action) => f.route("/api/support/internal-tasks/" +
  encodeURIComponent(requestId) + "/retry", request, { method: "POST", body: { action } });
const requestStatus = (f, request, requestId) => f.route("/api/support/internal-tasks/" + encodeURIComponent(requestId), request);
async function deniedBeforeNativeWrite(f, operation, expected = [403, 409, 422]) {
  const tasks = f.taskWrites().length, assignments = f.assignmentWrites().length, timers = f.timerEvents.length;
  const result = await operation();
  assert.ok(expected.includes(result.status), "Expected rejection, received " + result.status + ": " + result.text);
  assert.equal(f.taskWrites().length, tasks);
  assert.equal(f.assignmentWrites().length, assignments);
  assert.equal(f.timerEvents.length, timers);
  return result;
}

test("internal options expose exact Staff project/application scope and eligible Admin recipients", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), admin = await f.login(ADMIN), client = await f.login(CLIENT);
    const personal = await f.route("/api/support/internal-task-options", staff.request);
    assert.equal(personal.status, 200, personal.text);
    assert.equal(personal.value.creationAvailable, true);
    assert.equal(personal.value.timerAvailable, false);
    assert.deepEqual(personal.value.projects.map(row => row.id), [PROJECT]);
    assert.deepEqual(personal.value.applications.map(row => row.id), [f.app.id]);
    assert.deepEqual(personal.value.assignees.map(row => row.erpUser), [STAFF]);
    assert.equal(personal.value.catalog.status, "complete");
    const managed = await f.route("/api/support/internal-task-options", admin.request);
    assert.equal(managed.status, 200, managed.text);
    assert.deepEqual(new Set(managed.value.projects.map(row => row.id)), new Set([PROJECT, OTHER_PROJECT]));
    assert.deepEqual(new Set(managed.value.assignees.map(row => row.erpUser)), new Set([ADMIN, STAFF, OTHER]));
    assert.equal((await f.route("/api/support/internal-task-options", client.request)).status, 403);
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.assignmentWrites().length, 0);
  });
});

test("fresh partial assignments preserve own-project creation and recheck exact authorization before writes", async () => {
  await withFixture(async f => {
    f.todos.push({ name: "TODO-STAFF-UNAVAILABLE", reference_type: "Task",
      reference_name: "TASK-UNAVAILABLE", allocated_to: STAFF, status: "Open" },
    { name: "TODO-STAFF-UNAVAILABLE-PROJECT", reference_type: "Project",
      reference_name: "PROJECT-UNAVAILABLE", allocated_to: STAFF, status: "Open" });
    const staff = await f.login(STAFF);
    const options = await f.route("/api/support/internal-task-options", staff.request);
    assert.equal(options.status, 200, options.text);
    assert.equal(options.value.catalog.status, "partial");
    assert.equal(options.value.catalog.complete, false);
    assert.equal(options.value.catalog.readOnly, false);
    assert.deepEqual(options.value.catalog.errors, []);
    assert.deepEqual(options.value.projects.map(row => row.id), [PROJECT]);
    assert.equal(options.value.creationAvailable, true);
    assert.equal(options.value.catalog.tasks.find(row => row.id === OWN_TASK).available, true);

    await deniedBeforeNativeWrite(f, () => create(f, staff.request, f.payload({
      requestId: "partial-foreign-project-001", projectId: OTHER_PROJECT, applicationId: f.otherApp.id,
    })), [403]);
    const created = await create(f, staff.request, f.payload({ requestId: "partial-own-project-0001" }));
    assert.equal(created.status, 201, created.text);
    assert.equal(outcome(created).creation.status, "CREATED");
    assert.equal(outcome(created).assignment.status, "CONFIRMED");
    assert.equal(f.taskWrites().length, 1);

    // A former valid row does not survive a fresh native assignment revocation.
    for (const row of f.todos) {
      if (row.allocated_to === STAFF &&
          (row.reference_name === PROJECT || f.tasks.some(task =>
            task.name === row.reference_name && task.project === PROJECT))) row.status = "Closed";
    }
    await deniedBeforeNativeWrite(f, () => create(f, staff.request, f.payload({
      requestId: "partial-revoked-project-001",
    })), [403]);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.timerEvents.length, 0);
  });
});

test("full assignment-source denial cannot become a usable partial catalog", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF);
    f.todos.push({ name: "TODO-STAFF-UNAVAILABLE", reference_type: "Task",
      reference_name: "TASK-UNAVAILABLE", allocated_to: STAFF, status: "Open" });
    f.controls.onGet = url => {
      if (url.pathname === "/api/resource/ToDo")
        throw Object.assign(new Error("Synthetic assignment read forbidden"), { status: 403 });
    };
    assert.equal((await f.route("/api/support/internal-task-options", staff.request)).status, 403);
    await deniedBeforeNativeWrite(f, () => create(f, staff.request, f.payload({
      requestId: "partial-entire-read-denied-001",
    })), [403]);
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.assignmentWrites().length, 0);
  });
});

test("unavailable report and command options disclose only the authorized existing DevPulse handoff", async () => {
  const external = Object.freeze({ mode: "EXTERNAL_DEVPULSE_EXISTING",
    origin: "https://devpulse.abit.ai", url: "https://devpulse.abit.ai/timelog",
    available: false, ownedTimeWriters: 0, migrationAccepted: false });
  await withFixture(async f => {
    const staff = await f.login(STAFF), client = await f.login(CLIENT);
    for (const path of ["/api/support/time-reports", "/api/support/commands"]) {
      const options = await f.route(path, staff.request);
      assert.equal(options.status, 200, options.text);
      assert.equal(options.value.available, false);
      assert.deepEqual(options.value.externalTimeTracking, external);
      const denied = await f.route(path, client.request);
      assert.equal(denied.status, 403);
      assert.equal(denied.value.externalTimeTracking, undefined);
    }
    const report = await f.route("/api/support/time-reports/query", staff.request, {
      method: "POST", body: { scope: "OWN", from: "2026-12-01", to: "2026-12-01" },
    });
    assert.equal(report.status, 503, report.text);
    assert.equal(report.value.complete, false);
    assert.equal(report.value.totals, undefined, "Unavailable reports cannot manufacture zero totals");
    assert.equal(f.timerEvents.length, 0);
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.assignmentWrites().length, 0);
  }, { timer: async () => { throw new Error("An external handoff must never start a native timer"); },
    timerFlags: { available: false, supportsIdempotency: false, externalTimeTracking: () => external } });
});

test("internal native writes remain disabled by default with an explicit unavailable result", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const options = await f.route("/api/support/internal-task-options", request);
    assert.equal(options.status, 200);
    assert.equal(options.value.creationAvailable, false);
    assert.ok(options.value.unavailableReason.length > 0);
    await deniedBeforeNativeWrite(f, () => create(f, request, f.payload()), [503]);
  }, { enabled: "default" });
});

test("Staff create-only persists private application-bound work, exact self assignment and replay-safe receipts", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), other = await f.login(OTHER);
    const body = f.payload();
    const created = await create(f, staff.request, body);
    assert.equal(created.status, 201, created.text);
    const result = outcome(created);
    assert.equal(result.creation.status, "CREATED");
    assert.equal(result.binding.status, "BOUND");
    assert.equal(result.assignment.status, "CONFIRMED");
    assert.equal(result.assignment.assignee, STAFF);
    assert.equal(result.assignment.creatorAssigned, true);
    assert.equal(result.timer.status, "NOT_REQUESTED");
    assert.deepEqual(result.retryActions, []);
    assert.ok(result.taskId);
    const mapping = f.workItems.get(result.taskId);
    assert.equal(mapping.origin, "INTERNAL");
    assert.equal(mapping.customerVisible, false);
    assert.equal(mapping.originatingSupportTicket, null);
    assert.equal(f.applications.getPrimary(result.taskId).applicationId, f.app.id);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.taskWrites()[0].body.project, PROJECT);
    assert.equal(f.taskWrites()[0].body.description, body.details);
    assert.equal(f.assignmentWrites().length, 1);
    assert.deepEqual(f.assignmentWrites()[0].body.args.assign_to, [STAFF]);
    assert.equal(f.assignmentWrites()[0].body.args.notify, 0);
    const stored = f.inspectDb.prepare("SELECT task_id FROM support_internal_create_requests WHERE erp_site=? AND creator=? AND request_id=?")
      .get(SITE, STAFF, body.requestId);
    assert.equal(stored.task_id, result.taskId);
    const replay = await create(f, staff.request, body);
    assert.equal(replay.status, 201, replay.text);
    assert.equal(outcome(replay).taskId, result.taskId);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 1);
    await deniedBeforeNativeWrite(f, () => create(f, staff.request, { ...body, subject: "Different bound payload" }), [409]);
    assert.equal((await requestStatus(f, other.request, body.requestId)).status, 404);
    const myTasks = await f.route("/api/support/my-tasks", staff.request);
    assert.equal(myTasks.status, 200, myTasks.text);
    const own = myTasks.value.catalog.tasks.find(row => row.id === result.taskId);
    assert.equal(own.origin, "INTERNAL");
    assert.equal(own.application.id, f.app.id);
    assert.equal(own.ownTimeSeconds, 0);
    assert.equal(own.ownTimeStatus, "verified");
    assert.ok(f.events.some(event => event.method === "GET" && event.path === "/api/resource/Employee" &&
      event.filters.some(([field, operator, value]) => field === "user_id" && operator === "=" && value === STAFF)));
    assert.ok(f.events.some(event => event.method === "GET" && event.path === "/api/resource/Timesheet" &&
      event.filters.some(([field, operator, value]) => field === "employee" && operator === "=" && value === "EMP-FIXTURE-0")));
    assert.equal(f.events.filter(event => event.method === "POST" && event.path === "/api/resource/Timesheet").length, 0);
    assert.equal(own.canStart, false);
  });
});


test("an ERP read failure during creation preparation remains unsent and retries the same native task exactly once", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const body = f.payload({ requestId: "predispatch-read-failure-20261208" });
    let failedReads = 0;
    f.controls.onGet = () => {
      const row = f.inspectDb.prepare("SELECT creation_status FROM support_internal_create_requests WHERE request_id=?").get(body.requestId);
      const authorized = f.inspectDb.prepare("SELECT details_json FROM support_internal_create_audit WHERE request_id=? AND event='STAGE_AUTHORIZED'")
        .all(body.requestId).some(event => JSON.parse(event.details_json).stage === "create");
      if (row && authorized && f.taskWrites().length === 0) {
        failedReads++;
        throw Object.assign(new Error("Synthetic pre-dispatch ERP read outage"), { status: 503 });
      }
    };
    const failed = await create(f, request, body);
    assert.equal(failed.status, 503, failed.text);
    assert.equal(outcome(failed).creation.status, "PENDING");
    assert.deepEqual(outcome(failed).retryActions, ["create"]);
    assert.equal(outcome(failed).taskId, null);
    assert.equal(f.taskWrites().length, 0);
    assert.ok(failedReads > 0);
    assert.doesNotMatch(failed.text, /synthetic-key|synthetic-secret|pre-dispatch ERP read outage/);
    f.controls.onGet = null;
    const recovered = await requestStatus(f, request, body.requestId);
    assert.equal(outcome(recovered).creation.status, "PENDING");
    assert.deepEqual(outcome(recovered).retryActions, ["create"]);
    const created = await retry(f, request, body.requestId, "create");
    assert.equal(created.status, 200, created.text);
    assert.equal(outcome(created).creation.status, "CREATED");
    assert.equal(outcome(created).assignment.status, "CONFIRMED");
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.taskWrites()[0].body.subject, body.subject);
    assert.equal(f.taskWrites()[0].body.description, body.details);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal((await retry(f, request, body.requestId, "create")).status, 409);
    assert.equal(f.taskWrites().length, 1);
  });
});

test("Client, forged fields, cross-project application and ordinary Assignee cross-assignment are denied before native writes", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), client = await f.login(CLIENT);
    await deniedBeforeNativeWrite(f, () => create(f, client.request, f.payload()), [403]);
    const invalid = [
      { assignee: OTHER },
      { projectId: OTHER_PROJECT, applicationId: f.otherApp.id },
      { applicationId: f.otherApp.id },
      { applicationId: "missing-application" },
      { applicationId: "system:unclassified" },
      { roles: ["Admin"] },
      { origin: "CLIENT_TICKET", customerVisible: true },
      { company: OTHER_COMPANY },
      { start: "true" },
      { dueDate: "2026-02-30" },
    ];
    for (let index = 0; index < invalid.length; index++) {
      const body = f.payload({ requestId: "internal-denied-request-" + index, ...invalid[index] });
      await deniedBeforeNativeWrite(f, () => create(f, staff.request, body));
    }
    for (const row of f.todos) if (row.allocated_to === STAFF) row.status = "Closed";
    await deniedBeforeNativeWrite(f, () => create(f, staff.request,
      f.payload({ requestId: "internal-revoked-project-001" })), [403]);
  });
});

test("Admin can create in a governed project for another eligible Assignee without gaining a personal timer", async () => {
  await withFixture(async f => {
    const admin = await f.login(ADMIN), other = await f.login(OTHER);
    const body = f.payload({ projectId: OTHER_PROJECT, applicationId: f.otherApp.id, assignee: OTHER });
    const created = await create(f, admin.request, body);
    assert.equal(created.status, 201, created.text);
    const result = outcome(created);
    assert.equal(result.assignment.status, "CONFIRMED");
    assert.equal(result.assignment.assignee, OTHER);
    assert.equal(result.assignment.creatorAssigned, false);
    assert.equal(result.timer.status, "NOT_REQUESTED");
    assert.deepEqual(f.assignmentWrites()[0].body.args.assign_to, [OTHER]);
    const adminTasks = await f.route("/api/support/my-tasks", admin.request);
    assert.equal(adminTasks.status, 200, adminTasks.text);
    assert.equal(adminTasks.value.catalog.tasks.some(row => row.id === result.taskId), false);
    const otherTasks = await f.route("/api/support/my-tasks", other.request);
    assert.equal(otherTasks.status, 200, otherTasks.text);
    assert.equal(otherTasks.value.catalog.tasks.some(row => row.id === result.taskId), true);
    await deniedBeforeNativeWrite(f, () => create(f, admin.request, {
      ...body, requestId: "internal-other-start-denied", start: true,
    }), [403]);
  });
});

test("stale Admin roles, disabled recipients and removed enrollment cannot authorize a new internal Task", async () => {
  await withFixture(async f => {
    const admin = await f.login(ADMIN), staff = await f.login(STAFF);
    assert.equal((await f.route("/api/support/internal-task-options", admin.request)).status, 200);
    f.users[ADMIN].custom_support_admin = 0;
    await deniedBeforeNativeWrite(f, () => create(f, admin.request, f.payload({ assignee: OTHER })), [403]);
    f.users[ADMIN].custom_support_admin = 1;
    for (const assignee of [CLIENT, DISABLED, UNENROLLED, "assignee", "assignee@foreign.test"]) {
      await deniedBeforeNativeWrite(f, () => create(f, admin.request, f.payload({
        requestId: "internal-recipient-" + f.events.length, assignee,
      })), [422, 403]);
    }
    f.manifest.principals = f.manifest.principals.filter(row => row.erpUser !== OTHER);
    writeFileSync(f.enrollmentPath, JSON.stringify(f.manifest));
    await deniedBeforeNativeWrite(f, () => create(f, admin.request, f.payload({
      requestId: "internal-enrollment-removed", assignee: OTHER,
    })), [422, 403]);
    f.users[STAFF].custom_support_portal_enabled = 0;
    await deniedBeforeNativeWrite(f, () => create(f, staff.request, f.payload()), [403]);
  });
});

test("application archival during native validation is detected before the Task POST", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    let changed = false;
    f.controls.onGet = url => {
      if (!changed && url.pathname === "/api/resource/Project/" + PROJECT) {
        changed = true;
        f.applications.updateApplication(f.app.id, { state: "ARCHIVED" },
          { actor: ADMIN, reason: "Synthetic concurrent archive", expectedRevision: 1 });
      }
    };
    await deniedBeforeNativeWrite(f, () => create(f, request, f.payload()), [409]);
    assert.equal(changed, true);
  });
});

test("failed native assignment retains the already-created Task ID and retries never create or assign twice", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    f.controls.assignmentPost = "reject";
    const body = f.payload();
    const created = await create(f, request, body);
    assert.equal(created.status, 201, created.text);
    const result = outcome(created);
    assert.equal(result.creation.status, "CREATED");
    assert.equal(result.binding.status, "BOUND");
    assert.equal(result.assignment.status, "FAILED");
    assert.ok(result.taskId);
    assert.ok(result.retryActions.includes("assignment"));
    assert.equal(f.workItems.get(result.taskId).customerVisible, false);
    assert.equal(f.inspectDb.prepare("SELECT task_id FROM support_internal_create_requests WHERE creator=? AND request_id=?")
      .get(STAFF, body.requestId).task_id, result.taskId);
    const again = await retry(f, request, body.requestId, "assignment");
    assert.equal(again.status, 200, again.text);
    assert.equal(outcome(again).taskId, result.taskId);
    assert.equal(outcome(again).assignment.status, "FAILED");
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 1);
    f.applications.updateApplication(f.app.id, { state: "ARCHIVED" },
      { actor: ADMIN, reason: "Synthetic post-creation archive", expectedRevision: 1 });
    const receipt = await requestStatus(f, request, body.requestId);
    assert.equal(receipt.status, 200, receipt.text);
    assert.equal(outcome(receipt).taskId, result.taskId);
    await deniedBeforeNativeWrite(f, () => retry(f, request, body.requestId, "assignment"), [409]);
  });
});

test("a lost assignment response is reconciled by later exact Open ToDo readback without a second assignment POST", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    f.controls.assignmentPost = "lost_late";
    const body = f.payload();
    const created = await create(f, request, body);
    assert.equal(created.status, 201, created.text);
    const taskId = outcome(created).taskId;
    assert.equal(outcome(created).assignment.status, "FAILED");
    assert.equal(f.pendingAssignments.length, 1);
    const replay = await create(f, request, body);
    assert.equal(outcome(replay).taskId, taskId);
    assert.equal(f.assignmentWrites().length, 1);
    f.todos.push(...f.pendingAssignments.splice(0));
    const verified = await retry(f, request, body.requestId, "assignment");
    assert.equal(verified.status, 200, verified.text);
    assert.equal(outcome(verified).assignment.status, "CONFIRMED");
    assert.equal(outcome(verified).assignment.creatorAssigned, true);
    assert.equal(outcome(verified).taskId, taskId);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 1);
  });
});

test("lost native Task creation stays uncertain without fabricated correlation or automatic duplicate creation", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), client = await f.login(CLIENT);
    f.controls.taskPost = "lost";
    const body = f.payload();
    const uncertain = await create(f, staff.request, body);
    assert.equal(uncertain.status, 202, uncertain.text);
    assert.equal(outcome(uncertain).creation.status, "UNCERTAIN");
    assert.equal((await retry(f, staff.request, body.requestId, "create")).status, 409);
    assert.equal(outcome(uncertain).taskId, null);
    assert.deepEqual(outcome(uncertain).retryActions, []);
    const replay = await create(f, staff.request, body);
    assert.equal(replay.status, 202, replay.text);
    assert.equal(outcome(replay).creation.status, "UNCERTAIN");
    const reconcile = await retry(f, staff.request, body.requestId, "reconcile");
    assert.equal(reconcile.status, 200, reconcile.text);
    assert.equal(outcome(reconcile).creation.status, "UNCERTAIN");
    assert.equal(outcome(reconcile).taskId, null);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 0);
    const nativeCreated = f.tasks.find(row => row.name.startsWith("TASK-INTERNAL-"));
    assert.ok(nativeCreated, "The fixture simulates a real native write with a lost reply.");
    assert.equal((await f.route("/api/support/tasks/" + nativeCreated.name, client.request)).status, 404);
    assert.equal((await requestStatus(f, staff.request, body.requestId)).status, 200);
  });
});

test("an absent timer adapter keeps Start explicitly pending while preserving completed creation and assignment", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const body = f.payload({ start: true });
    const created = await create(f, request, body);
    assert.equal(created.status, 201, created.text);
    const result = outcome(created);
    assert.equal(result.creation.status, "CREATED");
    assert.equal(result.assignment.status, "CONFIRMED");
    assert.equal(result.timer.status, "PENDING");
    assert.ok(result.timer.error.length > 0);
    assert.equal(result.retryActions.includes("start"), false);
    const repeated = await retry(f, request, body.requestId, "start");
    assert.equal(repeated.status, 200, repeated.text);
    assert.equal(outcome(repeated).timer.status, "PENDING");
    assert.equal(outcome(repeated).taskId, result.taskId);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.timerEvents.length, 0);
  });
});

test("verified Create and Start uses the creator's exact Task/application and never repeats on create replay", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const body = f.payload({ start: true });
    const created = await create(f, request, body);
    assert.equal(created.status, 201, created.text);
    const result = outcome(created);
    assert.equal(result.timer.status, "STARTED");
    assert.equal(result.timer.id, "synthetic-timer-001");
    assert.equal(result.assignment.creatorAssigned, true);
    assert.equal(f.timerEvents.length, 1);
    const input = f.timerEvents[0];
    assert.equal(input.erpSite, SITE);
    assert.equal(input.erpUser, STAFF);
    assert.equal(input.taskId, result.taskId);
    assert.equal(input.projectId, PROJECT);
    assert.equal(input.applicationId, f.app.id);
    assert.equal(input.company, COMPANY);
    assert.match(input.idempotencyKey, /^support-internal-start:/);
    assert.equal(outcome(await create(f, request, body)).timer.id, result.timer.id);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.timerEvents.length, 1);
  }, { timer: async input => ({ verified: true, id: "synthetic-timer-001",
    taskId: input.taskId, erpUser: input.erpUser }) });
});

test("an uncertain timer Start retries only the existing Task through the same idempotency key", async () => {
  const remoteTimers = new Map();
  let first = true;
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const body = f.payload({ start: true });
    const created = await create(f, request, body);
    assert.equal(created.status, 201, created.text);
    const result = outcome(created);
    assert.equal(result.timer.status, "UNCERTAIN");
    assert.deepEqual(result.retryActions, ["start"]);
    const recovered = await retry(f, request, body.requestId, "start");
    assert.equal(recovered.status, 200, recovered.text);
    assert.equal(outcome(recovered).timer.status, "STARTED");
    assert.equal(outcome(recovered).taskId, result.taskId);
    assert.equal(f.timerEvents.length, 2);
    assert.equal(f.timerEvents[0].idempotencyKey, f.timerEvents[1].idempotencyKey);
    assert.equal(remoteTimers.size, 1);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.events.some(event => event.method === "POST" && /Timesheet/.test(event.path)), false);
  }, { timer: async input => {
    if (!remoteTimers.has(input.idempotencyKey)) remoteTimers.set(input.idempotencyKey, "synthetic-recovered-timer");
    if (first) { first = false; throw new Error("Synthetic lost timer response"); }
    return { verified: true, id: remoteTimers.get(input.idempotencyKey), taskId: input.taskId, erpUser: input.erpUser };
  } });
});

test("Start retry after assignment revocation cannot reopen a native assignment or start time", async () => {
  let first = true;
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const body = f.payload({ start: true });
    const created = await create(f, request, body);
    const taskId = outcome(created).taskId;
    assert.equal(outcome(created).timer.status, "UNCERTAIN");
    const native = f.todos.find(row => row.reference_type === "Task" && row.reference_name === taskId);
    native.status = "Closed";
    const denied = await retry(f, request, body.requestId, "start");
    assert.equal(denied.status, 403, denied.text);
    assert.equal(denied.value.result, undefined);
    assert.equal(denied.text.includes(taskId), false);
    const retained = await requestStatus(f, request, body.requestId);
    assert.equal(retained.status, 200, retained.text);
    assert.equal(outcome(retained).taskId, taskId);
    assert.equal(outcome(retained).assignment.status, "FAILED");
    assert.equal(f.timerEvents.length, 1);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal(native.status, "Closed");
  }, { timer: async input => {
    if (first) { first = false; throw new Error("Synthetic uncertain Start"); }
    return { verified: true, id: "should-not-start", taskId: input.taskId, erpUser: input.erpUser };
  } });
});

test("an ERP auto-assignment cannot be recreated by retries after its native revocation", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const body = f.payload({ start: true });
    f.controls.afterTaskPost = row => {
      f.todos.push({ name: "TODO-ERP-AUTO-ASSIGNED", reference_type: "Task",
        reference_name: row.name, allocated_to: STAFF, status: "Open" });
    };
    const created = await create(f, request, body);
    assert.equal(created.status, 201, created.text);
    const taskId = outcome(created).taskId;
    assert.equal(outcome(created).assignment.status, "CONFIRMED");
    assert.equal(outcome(created).timer.status, "UNCERTAIN");
    assert.equal(f.assignmentWrites().length, 0);
    assert.equal(f.timerEvents.length, 1);
    const native = f.todos.find(row => row.name === "TODO-ERP-AUTO-ASSIGNED");
    native.status = "Closed";
    const denied = await retry(f, request, body.requestId, "start");
    assert.equal(denied.status, 403, denied.text);
    assert.equal(denied.value.result, undefined);
    assert.equal(denied.text.includes(taskId), false);
    const retained = await requestStatus(f, request, body.requestId);
    assert.equal(retained.status, 200, retained.text);
    assert.equal(outcome(retained).taskId, taskId);
    assert.equal(outcome(retained).assignment.status, "FAILED");
    const assignment = await retry(f, request, body.requestId, "assignment");
    assert.equal(assignment.status, 200, assignment.text);
    assert.equal(outcome(assignment).taskId, taskId);
    assert.equal(outcome(assignment).assignment.status, "FAILED");
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 0);
    assert.equal(f.timerEvents.length, 1);
    assert.equal(native.status, "Closed");
    assert.equal(f.todos.some(row => row.reference_type === "Task" &&
      row.reference_name === taskId && row.allocated_to === STAFF && row.status === "Open"), false);
  }, { timer: async () => { throw new Error("Synthetic lost auto-assigned timer response"); } });
});

test("new internal work stays absent from Client counts, lists, direct access, attachments and exports", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), client = await f.login(CLIENT);
    const created = await create(f, staff.request, f.payload());
    assert.equal(created.status, 201, created.text);
    const taskId = outcome(created).taskId;
    f.files.push({ name: "FILE-INTERNAL", attached_to_doctype: "Task", attached_to_name: taskId,
      is_private: 1, file_name: "synthetic-internal.txt", file_url: "/private/files/synthetic-internal.txt", file_size: 3 });
    const baseline = await f.service.overview(client.request);
    assert.equal(baseline.summary.totalTasks, 1);
    assert.deepEqual(baseline.tasks.map(row => row.id), [CLIENT_TASK]);
    const list = await f.route("/api/support/tasks", client.request);
    assert.equal(list.status, 200, list.text);
    assert.equal(list.value.total, 1);
    assert.deepEqual(list.value.tasks.map(row => row.id), [CLIENT_TASK]);
    const exported = await f.route("/api/support/tasks/export", client.request);
    assert.equal(exported.status, 200, exported.text);
    assert.match(exported.text, new RegExp(CLIENT_TASK));
    assert.equal(exported.text.includes(taskId), false);
    const before = f.events.length;
    for (const path of [
      "/api/support/tasks/" + taskId,
      "/api/support/tasks/" + taskId + "/attachments",
      "/api/support/tasks/" + taskId + "/attachments/FILE-INTERNAL/content",
    ]) assert.equal((await f.route(path, client.request)).status, 404);
    assert.equal(f.events.slice(before).some(event => event.path.includes("/File") || event.path.startsWith("/private/files/")), false);
    assert.equal((await requestStatus(f, client.request, f.payload().requestId)).status, 403);
    assert.equal(f.events.some(event => /Notification|sendmail|whatsapp/i.test(event.path)), false);
  });
});

test("internal HTTP routes enforce authentication, safe JSON parsing and explicit method/request errors", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    assert.equal((await f.route("/api/support/internal-task-options", {})).status, 401);
    assert.equal((await f.route("/api/support/internal-tasks", request, { method: "DELETE" })).status, 405);
    assert.equal((await f.route("/api/support/internal-tasks/%", request)).status, 400);
    assert.equal((await requestStatus(f, request, "unknown-internal-request")).status, 404);
    for (const [options, status] of [
      [{ rawBody: "{", realStream: true }, 400],
      [{ rawBody: "{}", realStream: true, contentType: "text/plain" }, 415],
      [{ rawBody: " ".repeat(65537), realStream: true }, 413],
    ]) {
      const result = await f.route("/api/support/internal-tasks", request, { method: "POST", ...options });
      assert.equal(result.status, status, result.text);
    }
    assert.equal(f.taskWrites().length, 0);
    const valid = await f.route("/api/support/internal-tasks", request,
      { method: "POST", realStream: true, body: f.payload() });
    assert.equal(valid.status, 201, valid.text);
    assert.equal(outcome(valid).creation.status, "CREATED");
    await deniedBeforeNativeWrite(f, () => retry(f, request, f.payload().requestId, "create"), [409]);
  });
});


test("built-in Administrator self-selection reuses only its own verified ERP session without crossing callers", async () => {
  await withFixture(async f => {
    const builtin = await f.login("Administrator");
    assert.equal(builtin.identity.erpUser, "Administrator");
    const applicationOptions = await f.route("/api/support/applications", builtin.request);
    assert.equal(applicationOptions.status, 200, applicationOptions.text);
    assert.equal(applicationOptions.value.erpUser, "Administrator");
    assert.ok(applicationOptions.value.owners.some(row => row.erpUser === "Administrator"));
    const internalOptions = await f.route("/api/support/internal-task-options", builtin.request);
    assert.equal(internalOptions.status, 200, internalOptions.text);
    assert.equal(internalOptions.value.erpUser, "Administrator");
    assert.ok(internalOptions.value.assignees.some(row => row.erpUser === "Administrator"));

    const appBody = { code: "BUILTIN_APP", name: "Built-in self-owned fixture",
      category: "WEB", owner: "Administrator", company: COMPANY, projectIds: [PROJECT],
      reason: "Synthetic built-in owner compatibility" };
    const appCreated = await f.route("/api/support/applications", builtin.request,
      { method: "POST", body: appBody });
    assert.equal(appCreated.status, 201, appCreated.text);
    assert.equal(appCreated.value.application.owner, "Administrator");
    const created = await create(f, builtin.request, f.payload({
      requestId: "builtin-internal-self-0001", applicationId: appCreated.value.application.id,
    }));
    assert.equal(created.status, 201, created.text);
    assert.equal(outcome(created).creation.status, "CREATED");
    assert.equal(outcome(created).assignment.status, "CONFIRMED");
    assert.equal(outcome(created).assignment.assignee, "Administrator");
    assert.equal(outcome(created).assignment.creatorAssigned, true);
    assert.deepEqual(f.assignmentWrites()[0].body.args.assign_to, ["Administrator"]);
    assert.ok(f.events.some(event => event.path === "/api/resource/User/Administrator" &&
      event.serviceTokenDenied === true));
    assert.ok(f.events.some(event => event.path === "/api/resource/User/Administrator" &&
      event.cookiePrincipal === "Administrator" && event.serviceTokenDenied === false));

    const ordinaryStart = f.events.length;
    const ordinary = await f.login(ADMIN);
    const ordinaryApps = await f.route("/api/support/applications", ordinary.request);
    assert.equal(ordinaryApps.status, 200, ordinaryApps.text);
    assert.equal(ordinaryApps.value.erpUser, ADMIN);
    assert.equal(ordinaryApps.value.owners.some(row => row.erpUser === "Administrator"), false);
    const ordinaryOptions = await f.route("/api/support/internal-task-options", ordinary.request);
    assert.equal(ordinaryOptions.status, 200, ordinaryOptions.text);
    assert.equal(ordinaryOptions.value.erpUser, ADMIN);
    assert.equal(ordinaryOptions.value.assignees.some(row => row.erpUser === "Administrator"), false);
    const applicationCount = f.applications.listApplications().length;
    const deniedApp = await f.route("/api/support/applications", ordinary.request,
      { method: "POST", body: { ...appBody, code: "UNVERIFIED_BUILTIN_OWNER" } });
    assert.equal(deniedApp.status, 422, deniedApp.text);
    assert.equal(f.applications.listApplications().length, applicationCount);
    await deniedBeforeNativeWrite(f, () => create(f, ordinary.request, f.payload({
      requestId: "ordinary-builtin-recipient-001", applicationId: appCreated.value.application.id,
      assignee: "Administrator",
    })), [422]);
    assert.equal(f.events.slice(ordinaryStart).some(event =>
      event.cookiePrincipal === "Administrator"), false, "Another caller must never inherit the built-in ERP session.");
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 1);
  }, { builtin: true });
});



test("W07 unified route denies Client/ordinary Assignee before reading assignment body", async () => {
  await withFixture(async f => {
    for (const principal of [CLIENT, STAFF]) {
      const { request } = await f.login(principal);
      for (const method of ["GET", "POST"]) {
        const response = await f.route("/api/support/tasks/" + CLIENT_TASK + "/assignment", request,
          { method, body: { assignee: OTHER } });
        assert.equal(response.status, 403);
      }
    }
    assert.equal(f.assignmentWrites().length, 0);
  }, { assignment: true });
});

test("W07 Admin assigns existing Task once; exact native readback precedes verified result and one event", async () => {
  await withFixture(async f => {
    const { request } = await f.login(ADMIN);
    const state = await f.service.getAssignmentState(request, CLIENT_TASK);
    const body = { requestId: "assignment-integration-first", action: "ASSIGN", assignee: STAFF, expectedVersion: state.version };
    const first = await f.route("/api/support/tasks/" + CLIENT_TASK + "/assignment", request, { method: "POST", body });
    assert.equal(first.status, 200);
    assert.equal(first.value.verified, true);
    assert.equal(first.value.state, "VERIFIED");
    assert.ok(f.todos.some(row => row.name === first.value.nativeToDoId && row.reference_name === CLIENT_TASK &&
      row.allocated_to === STAFF && row.status === "Open"));
    const repeated = await f.service.assignTask(request, CLIENT_TASK, { ...body, requestId: "assignment-integration-repeat" });
    assert.equal(repeated.eventId, first.value.eventId);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 1);
    assert.ok((await f.service.myTasks((await f.login(STAFF)).request)).tasks.some(row => row.id === CLIENT_TASK));
  }, { assignment: true });
});

test("W07 explicit reassign closes only prior native assignee, keeps Task and requires fresh version/reason", async () => {
  await withFixture(async f => {
    const { request } = await f.login(ADMIN);
    const initial = await f.service.getAssignmentState(request, OWN_TASK);
    await assert.rejects(f.service.assignTask(request, OWN_TASK, { requestId: "assignment-different-without-reassign",
      action: "ASSIGN", assignee: OTHER, expectedVersion: initial.version }), error => error.status === 409);
    await assert.rejects(f.service.assignTask(request, OWN_TASK, { requestId: "assignment-reassign-without-reason",
      action: "REASSIGN", assignee: OTHER, expectedVersion: initial.version }), error => error.status === 422);
    const result = await f.service.assignTask(request, OWN_TASK, { requestId: "assignment-explicit-reassign-001",
      action: "REASSIGN", assignee: OTHER, expectedVersion: initial.version, reason: "Approved DEV ownership handoff" });
    assert.equal(result.verified, true);
    assert.equal(f.todos.find(row => row.name === "TODO-TASK-STAFF").status, "Cancelled");
    assert.equal(f.todos.filter(row => row.reference_name === OWN_TASK && row.status === "Open").length, 1);
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.events.filter(event => event.method === "POST" && event.path.includes("Timesheet")).length, 0);
    assert.equal(f.inspectDb.prepare("SELECT previous_assignee FROM support_assignment_events").get().previous_assignee, STAFF);
  }, { assignment: true, nativeTimer: true });
});

test("W07 lost assignment reply stays pending until exact readback; receipt reconciliation never posts twice", async () => {
  await withFixture(async f => {
    const { request } = await f.login(ADMIN);
    const state = await f.service.getAssignmentState(request, CLIENT_TASK);
    f.controls.assignmentPost = "lost_late";
    const body = { requestId: "assignment-lost-native-response", action: "ASSIGN", assignee: STAFF, expectedVersion: state.version };
    const pending = await f.route("/api/support/tasks/" + CLIENT_TASK + "/assignment", request, { method: "POST", body });
    assert.equal(pending.status, 503); assert.equal(pending.value.assignment.state, "PENDING");
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 0);
    f.todos.push(...f.pendingAssignments.splice(0));
    const verified = await f.service.getAssignmentRequest(request, body.requestId);
    assert.equal(verified.verified, true); assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 1);
  }, { assignment: true });
});

test("W07 concurrent different-target commands have one winner and no duplicate native assignment", async () => {
  await withFixture(async f => {
    const { request } = await f.login(ADMIN);
    const state = await f.service.getAssignmentState(request, CLIENT_TASK);
    const outcomes = await Promise.allSettled([STAFF, OTHER].map((assignee, index) =>
      f.service.assignTask(request, CLIENT_TASK, { requestId: "assignment-concurrent-request-" + index,
        action: "ASSIGN", assignee, expectedVersion: state.version })));
    assert.equal(outcomes.filter(row => row.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter(row => row.status === "rejected").length, 1);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.taskWrites().length, 0);
  }, { assignment: true });
});

test("W07 unconfigured native writes fail closed before storing a command", async () => {
  await withFixture(async f => {
    const { request } = await f.login(ADMIN);
    const state = await f.service.getAssignmentState(request, CLIENT_TASK);
    await assert.rejects(f.service.assignTask(request, CLIENT_TASK, { requestId: "assignment-unconfigured-writer",
      action: "ASSIGN", assignee: STAFF, expectedVersion: state.version }), error => error.status === 503);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_commands").get().n, 0);
    assert.equal(f.assignmentWrites().length, 0);
  });
});


test("W10 service assigned Task to Start/Pause/Resume/Stop verifies exact Draft non-billable native time", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const before = await f.service.getTimeState(request);
    assert.equal(before.available, true); assert.equal(before.erpUser, STAFF);
    assert.ok(before.catalog.tasks.find(task => task.id === OWN_TASK).canStart);
    const started = await f.route("/api/support/time", request, { method: "POST", body: {
      requestId: "native-time-integration-start", taskId: OWN_TASK, applicationId: f.app.id,
      activity: "Development", description: "Verify isolated time adapter" } });
    assert.equal(started.status, 200); assert.equal(started.value.status, "running");
    f.advance(61);
    await f.service.timeAction(request, started.value.id, "pause", {});
    f.advance(300);
    await f.service.timeAction(request, started.value.id, "resume", {});
    f.advance(59);
    const stopped = await f.service.timeAction(request, started.value.id, "stop", {});
    assert.equal(stopped.status, "completed"); assert.equal(stopped.saveState, "VERIFIED");
    assert.equal(stopped.elapsedSeconds, 120); assert.equal(stopped.verified, true);
    assert.equal(f.timesheets.length, 1); assert.equal(f.timesheets[0].docstatus, 0);
    assert.equal(f.timesheets[0].employee, f.employees.find(row => row.user_id === STAFF).name);
    assert.ok(f.timesheets[0].time_logs.every(row => row.is_billable === 0 && row.task === OWN_TASK));
    assert.ok(Math.abs(f.timesheets[0].time_logs.reduce((total, row) => total + row.hours * 3600, 0) - 120) < 0.001);
    assert.equal((await f.service.timeAction(request, started.value.id, "stop", {})).timesheet, stopped.timesheet);
    assert.equal(f.timesheets.length, 1);
  }, { nativeTimer: true });
});

test("W10 native lost response reconciles by exact marker without another POST", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const started = await f.service.startTime(request, { requestId: "native-time-lost-response-start", taskId: OWN_TASK,
      applicationId: f.app.id, activity: "Development", description: "Lost native reply fixture" });
    f.advance(60); f.controls.timesheetMode = "lost";
    const pending = await f.service.timeAction(request, started.id, "stop", {});
    assert.equal(pending.status, "needs_review"); assert.equal(pending.verified, false);
    assert.equal(pending.elapsedSeconds, 60); assert.equal(f.timesheets.length, 1);
    const done = await f.service.timeAction(request, started.id, "reconcile", {});
    assert.equal(done.saveState, "VERIFIED"); assert.equal(done.verified, true);
    assert.equal(f.timesheets.length, 1);
  }, { nativeTimer: true });
});

test("W10 rejects Client, unassigned user, inactive Employee and native Pending Review", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), staff = await f.login(STAFF), other = await f.login(OTHER);
    assert.equal((await f.route("/api/support/time", client.request)).status, 403);
    const input = { requestId: "timer-denial-integration-fixture", taskId: OWN_TASK, applicationId: f.app.id,
      activity: "Development", description: "Denied timer fixture" };
    await assert.rejects(f.service.startTime(other.request, input), error => [403,404].includes(error.status));
    f.employees.find(row => row.user_id === STAFF).status = "Inactive";
    await assert.rejects(f.service.startTime(staff.request, input), error => error.status === 422);
    f.employees.find(row => row.user_id === STAFF).status = "Active";
    f.tasks.find(row => row.name === OWN_TASK).status = "Pending Review";
    await assert.rejects(f.service.startTime(staff.request, input), error => error.status === 409);
    assert.equal(f.timesheets.length, 0);
    assert.equal(f.timerStore.actives(STAFF).length, 0);
  }, { nativeTimer: true });
});

test("W07 reassign retains old elapsed timer and W10 saves it without reassigning old user", async () => {
  await withFixture(async f => {
    const admin = await f.login(ADMIN), staff = await f.login(STAFF);
    const started = await f.service.startTime(staff.request, { requestId: "timer-reassign-history-preserved", taskId: OWN_TASK,
      applicationId: f.app.id, activity: "Development", description: "Elapsed before reassignment" });
    f.advance(60);
    const state = await f.service.getAssignmentState(admin.request, OWN_TASK);
    await f.service.assignTask(admin.request, OWN_TASK, { requestId: "assignment-with-running-time", action: "REASSIGN",
      assignee: OTHER, expectedVersion: state.version, reason: "Recorded handoff preserves previous elapsed time" });
    const frozen = await f.service.getTimeState(staff.request);
    assert.equal(frozen.active.find(row => row.id === started.id).status, "paused");
    assert.equal(frozen.active.find(row => row.id === started.id).elapsedSeconds, 60);
    assert.equal(f.timesheets.length, 0, "Reassignment must not auto-submit retained time");
    f.advance(300);
    await assert.rejects(f.service.timeAction(staff.request, started.id, "resume", {}), error => [403,409].includes(error.status));
    const done = await f.service.timeAction(staff.request, started.id, "stop", {});
    assert.equal(done.saveState, "VERIFIED"); assert.equal(done.elapsedSeconds, 60);
    assert.equal(done.endedAt, "2026-12-02T07:01:00.000Z");
    assert.equal(f.todos.filter(row => row.reference_name === OWN_TASK && row.allocated_to === STAFF && row.status === "Open").length, 0);
    assert.equal(f.timesheets.length, 1);
  }, { nativeTimer: true, assignment: true });
});


test("W11 shared API uses the same writer and conserves exact seconds in installed native timezone", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const taskIds = [OWN_TASK, "TASK-SHARED-2", "TASK-SHARED-3"];
    for (const id of taskIds.slice(1)) {
      f.tasks.push({ ...f.tasks.find(row => row.name === OWN_TASK), name: id });
      f.todos.push({ name: "TODO-" + id, reference_type: "Task", reference_name: id, allocated_to: STAFF, status: "Open" });
      f.workItems.record({ erpTaskId: id, origin: "INTERNAL", customerVisible: false }, { actor: ADMIN, reason: "Synthetic shared fixture" });
      f.applications.assignPrimary({ erpTaskId: id, origin: "INTERNAL", company: COMPANY, projectId: PROJECT, applicationId: f.app.id },
        { actor: ADMIN, reason: "Synthetic shared fixture", expectedRevision: 0 });
    }
    const response = await f.route("/api/support/time/shared", request, { method: "POST", body: {
      requestId: "shared-integration-request-one", tasks: taskIds.map(taskId => ({ taskId, projectId: PROJECT, applicationId: f.app.id, weight: 1 })),
      activity: "Development", description: "Verify exact shared allocation" } });
    assert.equal(response.status, 200); assert.equal(response.value.mode, "SHARED");
    f.advance(3601);
    const stopped = await f.route("/api/support/time/shared/" + encodeURIComponent(response.value.id) + "/stop", request, { method: "POST", body: {} });
    assert.equal(stopped.status, 200); assert.equal(stopped.value.verified, true);
    assert.equal(stopped.value.elapsedSeconds, 3601);
    assert.deepEqual(stopped.value.allocation.map(row => row.seconds), [1201,1200,1200]);
    assert.equal(f.timesheets.length, 1);
    assert.equal(f.timesheets[0].time_logs[0].from_time, "2026-12-01 21:00:00");
    const again = await f.service.multiTimeAction(request, "shared", response.value.id, "stop", {});
    assert.equal(again.timesheet, stopped.value.timesheet); assert.equal(f.timesheets.length, 1);
  }, { nativeTimer: true });
});

test("W11 manual stays unavailable without historical proof while independent mode remains usable", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const state = await f.service.getTimeState(request);
    assert.equal(state.multi.available, true); assert.equal(state.multi.manualAvailable, false);
    const started = await f.service.multiTimeCommand(request, "independent", { requestId: "independent-service-request-one",
      taskId: OWN_TASK, applicationId: f.app.id, activity: "Development", description: "Independent clock fixture" });
    assert.equal(started.status, "running");
    f.advance(60);
    const stopped = await f.service.timeAction(request, started.id, "stop", {});
    assert.equal(stopped.saveState, "VERIFIED"); assert.equal(f.timesheets.length, 1);
  }, { nativeTimer: true });
});


test("native task and assignment writes fail before dispatch without reviewed notification suppression", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), admin = await f.login(ADMIN);
    const options = await f.route("/api/support/internal-task-options", staff.request);
    assert.equal(options.value.creationAvailable, false);
    await deniedBeforeNativeWrite(f, () => create(f, staff.request, f.payload()), [503]);
    const state = await f.route("/api/support/tasks/" + OWN_TASK + "/assignment", admin.request);
    assert.equal(state.status, 200, state.text);
    const assignment = await f.route("/api/support/tasks/" + OWN_TASK + "/assignment", admin.request,
      { method: "POST", body: { requestId: "denied-unreviewed-contract", assignee: STAFF, action: "ASSIGN", expectedVersion: state.value.version } });
    assert.equal(assignment.status, 503, assignment.text);
    assert.equal(f.assignmentWrites().length, 0);
  }, { assignment: true, contractMissing: true });
});

test("reviewed DEV assignment contract restricts native internal creation to its explicit projects", async () => {
  await withFixture(async f => {
    const admin = await f.login(ADMIN);
    const options = await f.route("/api/support/internal-task-options", admin.request);
    assert.deepEqual(options.value.projects.map(row => row.id), [PROJECT]);
    await deniedBeforeNativeWrite(f, () => create(f, admin.request, f.payload({ projectId: OTHER_PROJECT,
      applicationId: f.otherApp.id, assignee: OTHER })), [503]);
  }, { approvedDevProjectIds: [PROJECT] });
});


const reportFilters = {scope:"OWN",from:"2026-12-02",to:"2026-12-02"};
const queryReport = (f,request,filters={}) => f.route("/api/support/time-reports/query",request,
  {method:"POST",body:{...reportFilters,...filters}});
const startReportTime = (f,request,key) => f.service.startTime(request,{requestId:key,taskId:OWN_TASK,
  applicationId:f.app.id,activity:"Development",description:"Report integration proof"});

test("W12 service reports actual stopped native time and exports the exact filtered UI snapshot",async()=>{
  await withFixture(async f=>{
    const staff=await f.login(STAFF);
    const timer=await startReportTime(f,staff.request,"report-native-timer-start-01");
    f.advance(61);
    const stopped=await f.service.timeAction(staff.request,timer.id,"stop",{});
    assert.equal(stopped.verified,true);
    const response=await queryReport(f,staff.request,{taskIds:[OWN_TASK],projectIds:[PROJECT],
      applicationIds:[f.app.id],categories:["WEB"],states:["DRAFT"]});
    assert.equal(response.status,200,response.text);
    const report=response.value;
    assert.equal(report.complete,true);assert.equal(report.totals.seconds,61);
    assert.equal(report.totals.draftSeconds,61);assert.equal(report.totals.pendingSeconds,0);
    assert.equal(report.nativeTimeZone,"America/Adak");assert.equal(report.nativeHoursPrecision,3);
    assert.equal(report.entries[0].application.id,f.app.id);
    assert.equal(report.entries[0].application.name,"Internal fixture application");
    assert.deepEqual(report.entries[0].timesheetIds,[stopped.timesheet]);
    const nativeReads=f.events.filter(e=>e.method==="GET"&&e.path.startsWith("/api/resource/Timesheet/")).length;
    f.timesheets[0].time_logs[0].hours=100;
    const input={reportId:report.reportId,reportHash:report.reportHash};
    const csv=await f.route("/api/support/time-reports/export",staff.request,{method:"POST",body:{...input,format:"CSV"}});
    const pdf=await f.route("/api/support/time-reports/export",staff.request,{method:"POST",body:{...input,format:"PDF"}});
    assert.equal(csv.status,200,csv.text);assert.equal(pdf.status,200);
    assert.equal(csv.headers["x-support-report-hash"],report.reportHash);
    assert.equal(pdf.headers["x-support-report-hash"],report.reportHash);
    assert.ok(csv.text.includes(report.reportHash));assert.equal(pdf.bytes.subarray(0,5).toString(),"%PDF-");
    const metadata=JSON.parse((await PDFDocument.load(pdf.bytes)).getSubject());
    assert.deepEqual(metadata.totals,report.totals);assert.deepEqual(metadata.filters,report.filters);
    assert.equal(metadata.reportHash,report.reportHash);
    assert.equal(f.events.filter(e=>e.method==="GET"&&e.path.startsWith("/api/resource/Timesheet/")).length,nativeReads);
    assert.equal(f.timesheets.length,1);
  },{nativeTimer:true});
});

test("W12 Admin filtered Submitted report preserves native lifecycle while Client and Assignee team access are denied",async()=>{
  await withFixture(async f=>{
    const staff=await f.login(STAFF),admin=await f.login(ADMIN),client=await f.login(CLIENT);
    const timer=await startReportTime(f,staff.request,"report-submitted-timer-001");f.advance(120);
    await f.service.timeAction(staff.request,timer.id,"stop",{});
    f.timesheets[0].docstatus=1;
    const response=await queryReport(f,admin.request,{scope:"TEAM",userIds:[STAFF],states:["SUBMITTED"]});
    assert.equal(response.status,200,response.text);assert.equal(response.value.totals.submittedSeconds,120);
    assert.equal(response.value.totals.draftSeconds,0);assert.equal(response.value.entries[0].erpUser,STAFF);
    assert.equal(f.timesheets[0].docstatus,1);
    assert.equal((await queryReport(f,staff.request,{scope:"TEAM",userIds:[STAFF]})).status,403);
    assert.equal((await queryReport(f,staff.request,{userIds:[OTHER]})).status,403);
    assert.equal((await queryReport(f,client.request)).status,403);
    assert.equal((await f.route("/api/support/time-reports",client.request)).status,403);
    assert.equal((await f.route("/api/support/time-reports/export",client.request,{method:"POST",body:{
      reportId:response.value.reportId,reportHash:response.value.reportHash,format:"CSV"}})).status,403);
  },{nativeTimer:true});
});

test("Team exports deny Admin-to-Assignee revocation during their final native authorization read", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), admin = await f.login(ADMIN);
    const timer = await startReportTime(f, staff.request, "report-final-role-revoke-01");
    f.advance(60); await f.service.timeAction(staff.request, timer.id, "stop", {});
    const response = await queryReport(f, admin.request, { scope: "TEAM", userIds: [STAFF] });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.value.totals.seconds, 60);
    const beforeWrites = f.events.filter(event => event.method === "POST").length;
    for (const format of ["CSV", "PDF"]) {
      f.users[ADMIN].custom_support_admin = 1;
      let ownerLists = 0, armed = false, revoked = false;
      f.controls.onGet = url => {
        const path = decodeURIComponent(url.pathname);
        const filters = JSON.parse(url.searchParams.get("filters") || "[]");
        if (path === "/api/resource/User" && filters.some(filter => filter[0] === "custom_support_admin")) {
          // Export authorizes before formatting and again immediately before returning bytes.
          // Change only the final lookup of the second authorization, after its owner catalog.
          if (++ownerLists === 2) armed = true;
        }
        if (armed && path === "/api/resource/User/" + ADMIN) {
          f.users[ADMIN].custom_support_admin = 0;
          armed = false; revoked = true;
        }
      };
      const exported = await f.route("/api/support/time-reports/export", admin.request, { method: "POST", body: {
        reportId: response.value.reportId, reportHash: response.value.reportHash, format,
      } });
      assert.equal(ownerLists, 2, "Revocation targets the final, not the initial, export authorization.");
      assert.equal(revoked, true);
      assert.equal(exported.status, 403, exported.text);
      assert.equal(exported.value?.entries, undefined);
      assert.equal(exported.value?.totals, undefined);
      assert.equal(exported.headers["x-support-report-hash"], undefined);
      f.controls.onGet = null;
      const options = await f.route("/api/support/time-reports", admin.request);
      assert.equal(options.status, 200, options.text);
      assert.deepEqual(options.value.scopes, ["OWN"], "The actor remains a valid ordinary Assignee.");
    }
    assert.equal(f.events.filter(event => event.method === "POST").length, beforeWrites);
    assert.equal(f.timesheets.length, 1);
  }, { nativeTimer: true });
});

test("W12 native service uncertainty stays Needs Review until exact read-only native proof covers it without double counting",async()=>{
  await withFixture(async f=>{
    const staff=await f.login(STAFF);
    const timer=await startReportTime(f,staff.request,"report-uncertain-timer-001");f.advance(61);
    f.controls.timesheetMode="unavailable";
    const stopped=await f.service.timeAction(staff.request,timer.id,"stop",{});
    assert.equal(stopped.verified,false);assert.equal(f.timesheets.length,0);
    const pending=await queryReport(f,staff.request);
    assert.equal(pending.status,200,pending.text);assert.equal(pending.value.totals.seconds,0);
    assert.equal(pending.value.totals.needsReviewSeconds,61);
    const intent=f.timerStore.db.prepare("SELECT * FROM support_timer_saves WHERE session_id=?").get(timer.id);
    const body=JSON.parse(intent.body_json);
    f.timesheets.push({...body,name:"TIMESHEET-LATE-VISIBILITY",time_logs:body.time_logs.map((row,index)=>
      ({...row,name:"LATE-DETAIL-"+index}))});
    const reconciled=await queryReport(f,staff.request);
    assert.equal(reconciled.status,200,reconciled.text);assert.equal(reconciled.value.totals.seconds,61);
    assert.equal(reconciled.value.totals.needsReviewSeconds,0);
    assert.deepEqual(reconciled.value.reconciliation.nativeCoveredPendingIntents,[timer.id]);
    assert.equal(f.timerStore.db.prepare("SELECT state FROM support_timer_saves WHERE session_id=?").get(timer.id).state,"UNCERTAIN");
    assert.equal(f.events.filter(e=>e.method==="POST"&&e.path==="/api/resource/Timesheet").length,1);
  },{nativeTimer:true});
});

test("W12 native service exposes unvalidated manual work as an exception with no accepted time",async()=>{
  await withFixture(async f=>{
    const staff=await f.login(STAFF);
    const manual=await f.route("/api/support/time/manual",staff.request,{method:"POST",body:{
      requestId:"report-manual-unverified-001",tasks:[{taskId:OWN_TASK,projectId:PROJECT,applicationId:f.app.id}],
      activity:"Development",description:"Historical proof is still required",minutes:10,endedAt:"2026-12-02T06:00:00Z"}});
    assert.ok([409,503].includes(manual.status),manual.text);
    const report=await queryReport(f,staff.request);
    assert.equal(report.status,200,report.text);assert.equal(report.value.hasUnvalidatedTime,true);
    assert.equal(report.value.reconciliation.unvalidatedManualRequests,1);
    assert.equal(report.value.exceptions[0].reportedSeconds,600);
    assert.equal(report.value.exceptions[0].validated,false);
    assert.equal(report.value.totals.seconds,0);assert.equal(report.value.totals.pendingSeconds,0);
    assert.equal(f.timesheets.length,0);
  },{nativeTimer:true});
});

test("W12 command routes reuse actual W10 Start/Stop and recover uncertain native receipt without another write",async()=>{
  let timerId=null;
  await withFixture(async f=>{
    const staff=await f.login(STAFF),client=await f.login(CLIENT);
    assert.equal((await f.route("/api/support/commands",staff.request)).value.available,true);
    const interpret=await f.route("/api/support/commands/interpret",staff.request,{method:"POST",body:{
      requestId:"command-native-start-001",channel:"voice",text:"Apna assigned kaam ab shuru karein"}});
    assert.equal(interpret.status,200,interpret.text);assert.equal(interpret.value.state,"PLANNED");
    assert.equal(f.timerStore.actives(STAFF).length,0);
    const executeBody={requestId:interpret.value.requestId,planHash:interpret.value.planHash,confirmed:true};
    const executed=await f.route("/api/support/commands/execute",staff.request,{method:"POST",body:executeBody});
    assert.equal(executed.status,200,executed.text);assert.equal(executed.value.state,"COMPLETED");
    timerId=executed.value.result.id;
    assert.equal(f.timerStore.actives(STAFF).length,1);
    assert.equal((await f.route("/api/support/commands/execute",staff.request,{method:"POST",body:executeBody})).value.result.id,timerId);
    assert.equal(f.timerStore.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n,1);
    f.advance(61);f.controls.timesheetMode="lost";
    const stop=await f.route("/api/support/commands/interpret",staff.request,{method:"POST",body:{
      requestId:"command-native-stop-0001",channel:"text",text:"Stop the current timer"}});
    assert.equal(stop.status,200,stop.text);
    const stopped=await f.route("/api/support/commands/execute",staff.request,{method:"POST",body:{
      requestId:stop.value.requestId,planHash:stop.value.planHash,confirmed:true}});
    assert.equal(stopped.status,200,stopped.text);assert.equal(stopped.value.state,"PENDING");
    assert.equal(f.timesheets.length,1);
    const recovered=await f.route("/api/support/commands/requests/"+stop.value.requestId,staff.request);
    assert.equal(recovered.status,200,recovered.text);assert.equal(recovered.value.state,"COMPLETED");
    assert.equal(recovered.value.result.verified,true);assert.equal(recovered.value.result.elapsedSeconds,61);
    assert.equal(f.events.filter(e=>e.method==="POST"&&e.path==="/api/resource/Timesheet").length,1);
    const rows=f.inspectDb.prepare("SELECT * FROM support_command_intents").all();
    assert.ok(!JSON.stringify(rows).includes("Apna assigned kaam ab shuru karein"));
    assert.equal((await f.route("/api/support/commands",client.request)).status,403);
    assert.equal((await f.route("/api/support/commands/interpret",client.request,{method:"POST",body:{
      requestId:"client-command-denial-001",channel:"text",text:"Start"}})).status,403);
    assert.equal(f.relayEvents.length,2);assert.equal(f.assignmentWrites().length,0);
  },{nativeTimer:true,relay:async(_scope,input)=>input.text.startsWith("Stop")?
    {action:"STOP",timerId}:{action:"START",taskId:OWN_TASK,activity:"Development",description:"Voice uses manual clock"}});
});

test("W12 model assignment cannot grant ordinary Assignee Admin rights through integrated commands",async()=>{
  await withFixture(async f=>{
    const staff=await f.login(STAFF);
    const response=await f.route("/api/support/commands/interpret",staff.request,{method:"POST",body:{
      requestId:"command-deny-admin-0001",channel:"text",text:"Assign my task to someone else"}});
    assert.equal(response.status,403,response.text);assert.equal(f.assignmentWrites().length,0);
    assert.equal(f.inspectDb.prepare("SELECT state FROM support_command_intents").get().state,"UNCERTAIN");
    assert.equal(f.timerStore.actives(STAFF).length,0);
  },{nativeTimer:true,assignment:true,relay:async()=>({action:"ASSIGN",taskId:OWN_TASK,assignee:OTHER,expectedVersion:"a".repeat(64)})});
});


test("root platform endpoint uses current native Staff authorization and leaves Client workflow denied", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), client = await f.login(CLIENT), admin = await f.login(ADMIN);
    const state = await f.route("/api/support/platforms", staff.request);
    assert.equal(state.status, 200); assert.equal(state.value.identity.erpUser, STAFF);
    assert.equal(state.value.available, false); assert.equal(state.value.configuration, null);
    assert.equal((await f.route("/api/support/platforms", client.request)).status, 403);
    assert.equal((await f.route("/api/support/platforms", admin.request)).status, 200);
    f.users[STAFF].enabled = 0;
    assert.equal((await f.route("/api/support/platforms", staff.request)).status, 403);
    assert.equal(f.taskWrites().length, 0); assert.equal(f.assignmentWrites().length, 0);
  });
});

test("external native assignment removal freezes Stop evidence for review and never posts time with an invented cutoff", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF);
    const started = await f.service.startTime(staff.request, {
      requestId: "timer-external-removal-boundary-001", taskId: OWN_TASK, applicationId: f.app.id,
      activity: "Development", description: "Retain original clock for audited review" });
    f.advance(60);
    f.todos.find(row => row.name === "TODO-TASK-STAFF").status = "Cancelled";
    f.advance(300);
    await assert.rejects(f.service.timeAction(staff.request, started.id, "stop", {}),
      error => error.status === 409 && error.code === "HISTORICAL_ASSIGNMENT_BOUNDARY_REQUIRED");
    const intent = f.timerStore.db.prepare("SELECT * FROM support_timer_saves WHERE session_id=?").get(started.id);
    assert.equal(intent.state, "PENDING"); assert.equal(intent.seconds, 360);
    assert.equal(f.timerStore.get(started.id, STAFF).status, "needs_review");
    assert.equal(f.timerStore.get(started.id, STAFF).elapsed_ms, 360000);
    assert.equal(f.timesheets.length, 0);
    assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 0);
    assert.equal(f.timerStore.db.prepare("SELECT COUNT(*) AS n FROM support_timer_assignment_fences").get().n, 0);
  }, { nativeTimer: true });
});

test("Shared native reassignment freezes the full selection and delayed Stop saves only its original exact allocation", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), admin = await f.login(ADMIN);
    const otherTask = "TASK-SHARED-REASSIGN-SECOND";
    f.tasks.push({ ...f.tasks.find(row => row.name === OWN_TASK), name: otherTask });
    f.todos.push({ name: "TODO-SHARED-REASSIGN-SECOND", reference_type: "Task",
      reference_name: otherTask, allocated_to: STAFF, status: "Open" });
    f.workItems.record({ erpTaskId: otherTask, origin: "INTERNAL", customerVisible: false },
      { actor: ADMIN, reason: "Synthetic shared handoff integration" });
    f.applications.assignPrimary({ erpTaskId: otherTask, origin: "INTERNAL", company: COMPANY,
      projectId: PROJECT, applicationId: f.app.id },
      { actor: ADMIN, reason: "Synthetic shared handoff integration", expectedRevision: 0 });
    const started = await f.route("/api/support/time/shared", staff.request, { method: "POST", body: {
      requestId: "shared-native-reassign-clock-001",
      tasks: [OWN_TASK, otherTask].map(taskId => ({ taskId, projectId: PROJECT, applicationId: f.app.id, weight: 1 })),
      activity: "Development", description: "Preserve shared ownership at native reassignment" } });
    assert.equal(started.status, 200, started.text);
    f.advance(120);
    const state = await f.service.getAssignmentState(admin.request, OWN_TASK);
    const assigned = await f.route("/api/support/tasks/" + OWN_TASK + "/assignment", admin.request, {
      method: "POST", body: { requestId: "shared-native-reassign-owner-001", action: "REASSIGN",
        assignee: OTHER, expectedVersion: state.version, reason: "Verified shared timer ownership handoff" } });
    assert.equal(assigned.status, 200, assigned.text); assert.equal(assigned.value.verified, true);
    assert.equal(f.todos.find(row => row.name === "TODO-TASK-STAFF").status, "Cancelled");
    assert.equal(f.todos.find(row => row.name === "TODO-SHARED-REASSIGN-SECOND").status, "Open");
    assert.equal(f.timesheets.length, 0);
    const raw = f.timerStore.db.prepare("SELECT * FROM shared_sessions WHERE id=?").get(started.value.id);
    assert.equal(raw.status, "paused"); assert.equal(raw.elapsed_ms, 120000);
    const originalSelection = raw.tasks_json;
    f.advance(300);
    const resumed = await f.route("/api/support/time/shared/" + started.value.id + "/resume", staff.request,
      { method: "POST", body: {} });
    assert.ok([403,409].includes(resumed.status), resumed.text);
    const stopped = await f.route("/api/support/time/shared/" + started.value.id + "/stop", staff.request,
      { method: "POST", body: {} });
    assert.equal(stopped.status, 200, stopped.text); assert.equal(stopped.value.verified, true);
    assert.equal(stopped.value.elapsedSeconds, 120);
    assert.equal(stopped.value.endedAt, "2026-12-02T07:02:00.000Z");
    assert.deepEqual(stopped.value.allocation.map(row => row.seconds), [60,60]);
    assert.equal(f.timerStore.db.prepare("SELECT tasks_json FROM shared_sessions WHERE id=?").get(started.value.id).tasks_json,
      originalSelection);
    assert.equal(f.timesheets.length, 1); assert.equal(f.timesheets[0].employee, "EMP-FIXTURE-0");
    assert.deepEqual(new Set(f.timesheets[0].time_logs.map(row => row.task)), new Set([OWN_TASK, otherTask]));
    assert.ok(f.timesheets[0].time_logs.every(row => row.is_billable === 0));
    const repeated = await f.route("/api/support/time/shared/" + started.value.id + "/stop", staff.request,
      { method: "POST", body: {} });
    assert.equal(repeated.status, 200, repeated.text);
    assert.equal(repeated.value.timesheet, stopped.value.timesheet);
    assert.equal(f.events.filter(event => event.method === "POST" && event.path === "/api/resource/Timesheet").length, 1);
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 1);
  }, { nativeTimer: true, assignment: true });
});


const removeStaffEmployee = f => {
  const index = f.employees.findIndex(row => row.user_id === STAFF);
  if (index >= 0) f.employees.splice(index, 1);
};
const nativeOwnershipSheet = (name, patch = {}) => ({
  name, doctype: "Timesheet", user: STAFF, employee: null, company: COMPANY, docstatus: 0,
  time_logs: [{ name: name + "-ROW-1", task: OWN_TASK, project: PROJECT,
    from_time: "2026-12-01 21:00:00", to_time: "2026-12-01 21:01:00",
    hours: 1 / 60, is_billable: 0, billable_hours: 0, activity_type: "Development" }],
  ...patch,
});

test("optional native Employee supports internal create/assignment/My Tasks/Start/Stop and exact User-owned Draft readback", async () => {
  await withFixture(async f => {
    removeStaffEmployee(f);
    const staff = await f.login(STAFF);
    const created = await create(f, staff.request, f.payload({ requestId: "optional-employee-internal-001" }));
    assert.equal(created.status, 201, created.text);
    const taskId = outcome(created).taskId;
    assert.equal(outcome(created).assignment.status, "CONFIRMED");
    const before = await f.route("/api/support/my-tasks", staff.request);
    assert.equal(before.status, 200, before.text);
    assert.equal(before.value.catalog.tasks.find(row => row.id === taskId).ownTimeStatus, "verified");
    const started = await f.service.startTime(staff.request, { requestId: "optional-employee-timer-001",
      taskId, applicationId: f.app.id, activity: "Development", description: "Canonical User without a fabricated Employee" });
    f.advance(120);
    const stopped = await f.service.timeAction(staff.request, started.id, "stop", {});
    assert.equal(stopped.verified, true);
    assert.equal(stopped.saveState, "VERIFIED");
    assert.equal(f.timesheets.length, 1);
    assert.equal(f.timesheets[0].user, STAFF);
    assert.equal(f.timesheets[0].employee || null, null);
    assert.equal(f.timesheets[0].company, COMPANY);
    assert.equal(f.timesheets[0].docstatus, 0);
    assert.ok(f.timesheets[0].time_logs.every(row => row.task === taskId && row.is_billable === 0 && row.billable_hours === 0));
    assert.equal((await f.service.timeAction(staff.request, started.id, "stop", {})).timesheet, stopped.timesheet);
    const report = await queryReport(f, staff.request, { taskIds: [taskId], projectIds: [PROJECT] });
    assert.equal(report.status, 200, report.text);
    assert.equal(report.value.totals.seconds, 120);
    const after = await f.route("/api/support/my-tasks", staff.request);
    assert.equal(after.value.catalog.tasks.find(row => row.id === taskId).ownTimeStatus, "verified");
    assert.equal(after.value.catalog.tasks.find(row => row.id === taskId).ownTimeSeconds, 120);
    assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 1);
    assert.ok(f.events.some(row => row.path === "/api/resource/Timesheet" &&
      row.filters.some(filter => filter[0] === "user" && filter[2] === STAFF)));
    assert.equal(f.events.some(row => /\/api\/resource\/Timesheet%20Detail(?:\?|$)/.test(row.path)), false);
  }, { nativeTimer: true });
});

test("optional Employee cannot replace an existing wrong-Company, inactive or ambiguous mapping", async () => {
  for (const mode of ["wrong-company", "inactive", "duplicate"]) {
    await withFixture(async f => {
      const staff = await f.login(STAFF), employee = f.employees.find(row => row.user_id === STAFF);
      if (mode === "wrong-company") employee.company = OTHER_COMPANY;
      if (mode === "inactive") employee.status = "Inactive";
      if (mode === "duplicate") f.employees.push({ ...employee, name: "EMP-DUPLICATE" });
      await assert.rejects(f.service.startTime(staff.request, { requestId: "optional-employee-denial-001",
        taskId: OWN_TASK, applicationId: f.app.id, activity: "Development", description: "Reject ambiguous canonical mapping" }),
        error => error.status === 422);
      assert.equal(f.timerStore.actives(STAFF).length, 0);
      assert.equal(f.timesheets.length, 0);
    }, { nativeTimer: true });
  }
});

test("effective mandatory Employee and unreviewed User metadata overrides fail before timer creation", async () => {
  for (const mode of ["employee-required", "user-fetch", "user-type", "duplicate-field"]) {
    await withFixture(async f => {
      removeStaffEmployee(f);
      const staff = await f.login(STAFF);
      if (mode === "employee-required") f.propertySetters.push({ name: "Timesheet-employee-reqd",
        doc_type: "Timesheet", field_name: "employee", property: "reqd", value: "1", property_type: "Check" });
      if (mode === "user-fetch") f.propertySetters.push({ name: "Timesheet-user-fetch_from",
        doc_type: "Timesheet", field_name: "user", property: "fetch_from", value: "employee.user_id", property_type: "Data" });
      if (mode === "user-type") f.docTypes.find(row => row.name === "Timesheet").fields.find(row => row.fieldname === "user").fieldtype = "Data";
      if (mode === "duplicate-field") f.customFields.push({ name: "Timesheet-user-custom", dt: "Timesheet",
        fieldname: "user", fieldtype: "Link", options: "User", reqd: 0 });
      await assert.rejects(f.service.startTime(staff.request, { requestId: "optional-employee-metadata-001",
        taskId: OWN_TASK, applicationId: f.app.id, activity: "Development", description: "Require effective native metadata" }),
        error => [422,503].includes(error.status));
      assert.equal(f.timerStore.actives(STAFF).length, 0);
      assert.equal(f.timesheets.length, 0);
    }, { nativeTimer: true });
  }
});

test("native controller override or removal of canonical User cannot be acknowledged as saved time", async () => {
  for (const mode of ["wrong_user", "drop_user"]) {
    await withFixture(async f => {
      removeStaffEmployee(f);
      const staff = await f.login(STAFF);
      const started = await f.service.startTime(staff.request, { requestId: "native-user-readback-guard-001",
        taskId: OWN_TASK, applicationId: f.app.id, activity: "Development", description: "Exact native User readback" });
      f.advance(60); f.controls.timesheetMode = mode;
      const stopped = await f.service.timeAction(staff.request, started.id, "stop", {});
      assert.equal(stopped.verified, false);
      assert.equal(stopped.status, "needs_review");
      assert.equal(f.timesheets.length, 1);
      const frozen = f.timerStore.db.prepare("SELECT body_json FROM support_timer_saves WHERE session_id=?").get(started.id);
      assert.equal(JSON.parse(frozen.body_json).user, STAFF);
      const replay = await f.service.timeAction(staff.request, started.id, "reconcile", {});
      assert.equal(replay.verified, false);
      assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 1);
    }, { nativeTimer: true });
  }
});

test("native create provider denies another User or missing User without immutable legacy intent evidence", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), scope = { erpSite: SITE, erpUser: STAFF, request: staff.request };
    const body = nativeOwnershipSheet("IGNORED", { employee: "EMP-FIXTURE-0", user: OTHER });
    delete body.name;
    await assert.rejects(f.nativeProviders.createTimesheet(scope, body), { status: 403 });
    delete body.user;
    await assert.rejects(f.nativeProviders.createTimesheet(scope, body), { status: 403 });
    await assert.rejects(f.nativeProviders.createTimesheet(scope, body, { legacyEmployeeIntent: true,
      originalErpUser: STAFF, originalEmployee: body.employee, sessionId: "fake-context", intentHash: "wrong" }), { status: 403 });
    assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 0);
  }, { nativeTimer: true });
});

test("native overlap reads union canonical User and linked Employee paths exactly once via parent resources", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), scope = { erpSite: SITE, erpUser: STAFF, request: staff.request };
    f.timesheets.push(nativeOwnershipSheet("NATIVE-BOTH-PATHS", { employee: "EMP-FIXTURE-0" }));
    f.timesheets.push(nativeOwnershipSheet("NATIVE-USER-ONLY", { time_logs: [{ name: "USER-ONLY-ROW", task: OWN_TASK,
      project: PROJECT, from_time: "2026-12-01 21:03:00", to_time: "2026-12-01 21:04:00", hours: 1 / 60 }] }));
    f.timesheets.push(nativeOwnershipSheet("NATIVE-OTHER-USER", { user: OTHER, employee: "EMP-FIXTURE-1" }));
    const result = await f.nativeProviders.readOverlaps(scope, { fromMs: Date.UTC(2026,11,2,7,0), toMs: Date.UTC(2026,11,2,7,10) });
    assert.equal(result.complete, true);
    assert.equal(result.intervals.length, 2);
    assert.equal(new Set(result.intervals.map(row => row.id)).size, 2);
    assert.ok(result.intervals.every(row => !row.id.includes("OTHER-USER")));
    assert.equal(f.events.some(row => /\/api\/resource\/Timesheet%20Detail(?:\?|$)/.test(row.path)), false);
  }, { nativeTimer: true });
});

test("unattributed legacy, mismatched Company and missing interval endpoints cannot produce a verified report zero", async () => {
  for (const mode of ["unattributed", "wrong-company", "missing-endpoint"]) {
    await withFixture(async f => {
      removeStaffEmployee(f);
      const staff = await f.login(STAFF), sheet = nativeOwnershipSheet("NATIVE-UNRESOLVED");
      if (mode === "unattributed") { delete sheet.user; sheet.owner = STAFF; sheet.time_logs[0].description = "For " + STAFF; }
      if (mode === "wrong-company") sheet.company = OTHER_COMPANY;
      if (mode === "missing-endpoint") delete sheet.time_logs[0].to_time;
      f.timesheets.push(sheet);
      const result = await queryReport(f, staff.request, { taskIds: [OWN_TASK], projectIds: [PROJECT] });
      assert.equal(result.status, 503, result.text);
      assert.notEqual(result.value.complete, true);
      await assert.rejects(f.nativeProviders.readOverlaps({ erpSite: SITE, erpUser: STAFF, request: staff.request },
        { fromMs: Date.UTC(2026,11,2,7,0), toMs: Date.UTC(2026,11,2,7,10) }),
        error => error.status === 503);
      assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 0);
    }, { nativeTimer: true });
  }
});

test("Employee-free lost native response reconciles through a child-filtered parent query without another POST", async () => {
  await withFixture(async f => {
    removeStaffEmployee(f);
    const staff = await f.login(STAFF);
    const started = await f.service.startTime(staff.request, { requestId: "optional-user-parent-recovery-001",
      taskId: OWN_TASK, applicationId: f.app.id, activity: "Development", description: "Parent resource native reconciliation" });
    f.advance(60); f.controls.timesheetMode = "lost";
    assert.equal((await f.service.timeAction(staff.request, started.id, "stop", {})).verified, false);
    const result = await f.service.timeAction(staff.request, started.id, "reconcile", {});
    assert.equal(result.verified, true);
    assert.equal(f.timesheets.length, 1);
    assert.equal(f.timesheets[0].user, STAFF);
    assert.ok(f.events.some(row => row.path === "/api/resource/Timesheet" && row.filters.some(filter =>
      filter.length === 4 && filter[0] === "Timesheet Detail" && filter[1] === "description")));
    assert.equal(f.events.some(row => /\/api\/resource\/Timesheet%20Detail(?:\?|$)/.test(row.path)), false);
  }, { nativeTimer: true });
});

const nativeGateHold = (f, ready) => {
  let entered, release;
  const waiting = new Promise(resolve => { entered = resolve; });
  const continued = new Promise(resolve => { release = resolve; });
  f.controls.onGet = async () => {
    if (!ready()) return;
    f.controls.onGet = null;
    entered();
    await continued;
  };
  return { release, async waitFor(operation) {
    let timeout;
    try {
      await Promise.race([
        waiting,
        Promise.resolve(operation).then(result => {
          throw new Error("Synthetic native gate was not reached before the operation finished: " +
            (result?.status ?? "no response status"));
        }),
        new Promise((_, reject) => { timeout = setTimeout(() =>
          reject(new Error("Synthetic native gate was not reached within 10 seconds.")), 10000); }),
      ]);
    } catch (error) {
      release();
      throw error;
    } finally { clearTimeout(timeout); }
  } };
};
const closedNativeGate = () => { throw Object.assign(Error("Synthetic DEV runtime is stopping"), {
  status: 503, code: "SUPPORT_DEV_RUNTIME_STOPPING",
}); };

test("DEV native mutation gate blocks Task creation whose native validation crosses shutdown", async () => {
  let admissionOpen = true;
  await withFixture(async f => {
    const { request } = await f.login(STAFF), requestId = "dev-gate-delayed-create-001";
    const hold = nativeGateHold(f, () => f.inspectDb.prepare(
      "SELECT creation_status FROM support_internal_create_requests WHERE request_id=?").get(requestId)?.creation_status === "PENDING" &&
      f.inspectDb.prepare("SELECT details_json FROM support_internal_create_audit WHERE request_id=? AND event='STAGE_AUTHORIZED'")
        .all(requestId).some(event => JSON.parse(event.details_json).stage === "create"));
    const pending = create(f, request, f.payload({ requestId }));
    await hold.waitFor(pending); admissionOpen = false; hold.release();
    const response = await pending;
    assert.equal(outcome(response).creation.status, "UNCERTAIN");
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.assignmentWrites().length, 0);
    const retained = await requestStatus(f, request, requestId);
    assert.equal(outcome(retained).creation.status, "UNCERTAIN");
    assert.equal(outcome(retained).taskId, null);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_internal_create_requests WHERE request_id=?").get(requestId).n, 1);
  }, { assertNativeMutationAdmission: () => { if (!admissionOpen) closedNativeGate(); } });
});

test("DEV native mutation gate blocks an assignment after awaited native pre-dispatch readback", async () => {
  let admissionOpen = true;
  await withFixture(async f => {
    const { request } = await f.login(ADMIN), requestId = "dev-gate-delayed-assignment-001";
    const state = await f.service.getAssignmentState(request, CLIENT_TASK);
    const before = JSON.stringify(f.todos);
    const hold = nativeGateHold(f, () => f.inspectDb.prepare(
      "SELECT add_dispatched FROM support_assignment_commands WHERE request_id=?").get(requestId)?.add_dispatched === 1);
    const pending = f.route("/api/support/tasks/" + CLIENT_TASK + "/assignment", request, { method: "POST",
      body: { requestId, action: "ASSIGN", assignee: STAFF, expectedVersion: state.version } });
    await hold.waitFor(pending); admissionOpen = false; hold.release();
    const response = await pending;
    assert.equal(response.status, 503, response.text);
    assert.equal(response.value.assignment.verified, false);
    assert.equal(f.assignmentWrites().length, 0);
    assert.equal(JSON.stringify(f.todos), before);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 0);
    await assert.rejects(f.service.getAssignmentRequest(request, requestId),
      error => error.status === 503 && error.assignment?.verified === false);
  }, { assignment: true, assertNativeMutationAdmission: () => { if (!admissionOpen) closedNativeGate(); } });
});

test("DEV shutdown between reassignment add and remove preserves the exact partial native outcome", async () => {
  let admissionOpen = true;
  await withFixture(async f => {
    const { request } = await f.login(ADMIN), requestId = "dev-gate-delayed-remove-001";
    const state = await f.service.getAssignmentState(request, OWN_TASK);
    const hold = nativeGateHold(f, () => f.inspectDb.prepare(
      "SELECT remove_dispatched FROM support_assignment_commands WHERE request_id=?").get(requestId)?.remove_dispatched === 1);
    const pending = f.route("/api/support/tasks/" + OWN_TASK + "/assignment", request, { method: "POST",
      body: { requestId, action: "REASSIGN", assignee: OTHER, expectedVersion: state.version,
        reason: "Synthetic shutdown during a reviewed handoff" } });
    await hold.waitFor(pending); admissionOpen = false; hold.release();
    const response = await pending;
    assert.equal(response.status, 503, response.text);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.events.filter(row => row.method === "POST" &&
      row.path === "/api/method/frappe.desk.form.assign_to.remove").length, 0);
    assert.deepEqual(new Set(f.todos.filter(row => row.reference_name === OWN_TASK && row.status === "Open")
      .map(row => row.allocated_to)), new Set([STAFF, OTHER]));
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 0);
    let retained;
    await assert.rejects(f.service.getAssignmentRequest(request, requestId), error => {
      retained = error.assignment;
      return error.status === 503 && retained?.verified === false;
    });
    assert.equal(retained.recovery.nativeReadbackVerified, true);
    assert.deepEqual(new Set(retained.recovery.nativeAssignments.map(row => row.assignee)), new Set([STAFF, OTHER]));
  }, { nativeTimer: true, assignment: true, assertNativeMutationAdmission: () => { if (!admissionOpen) closedNativeGate(); } });
});

test("DEV mutation admission does not intercept password login or native readback", async () => {
  let gateCalls = 0;
  await withFixture(async f => {
    const { request, identity } = await f.login(STAFF);
    assert.equal(identity.erpUser, STAFF);
    const result = await f.route("/api/support/my-tasks", request);
    assert.equal(result.status, 200, result.text);
    assert.equal(gateCalls, 0);
    assert.ok(f.events.some(row => row.path === "/api/method/login" && row.method === "POST"));
    assert.ok(f.events.some(row => row.path === "/api/resource/Task" && row.method === "GET"));
  }, { assertNativeMutationAdmission: () => { gateCalls++; closedNativeGate(); } });
});

test("an asynchronous DEV dispatch gate fails closed before any native business write", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const result = await create(f, request, f.payload({ requestId: "dev-gate-async-invalid-001" }));
    assert.equal(outcome(result).creation.status, "UNCERTAIN");
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.assignmentWrites().length, 0);
  }, { assertNativeMutationAdmission: async () => undefined });
});

test("native Timesheet adapter rechecks its trusted dispatch callback after awaited validation", async () => {
  await withFixture(async f => {
    const staff = await f.login(STAFF), scope = { erpSite: SITE, erpUser: STAFF, request: staff.request };
    const body = nativeOwnershipSheet("UNSENT-NATIVE-GATE", { employee: "EMP-FIXTURE-0" });
    delete body.name;
    const hold = nativeGateHold(f, () => true);
    let open = true, calls = 0;
    const pending = f.nativeProviders.createTimesheet(scope, body, {
      assertDispatch: () => { calls++; if (!open) closedNativeGate(); },
    });
    await hold.waitFor(pending); open = false; hold.release();
    await assert.rejects(pending, { code: "SUPPORT_DEV_RUNTIME_STOPPING" });
    assert.equal(calls, 1);
    assert.equal(f.timesheets.length, 0);
    assert.equal(f.events.filter(row => row.path === "/api/resource/Timesheet" && row.method === "POST").length, 0);
    await assert.rejects(f.nativeProviders.createTimesheet(scope, body, { assertDispatch: true }), { status: 503 });
  }, { nativeTimer: true });
});

test("native adapter original-ledger own/report history stays single-counted while overlap conservatively covers both timezones", async t => {
  // Both Dubai report days must already have ended. Mock Date only so native
  // reads remain asynchronous and production future-date validation stays on.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 4, 12) });
  const legacy = makeLegacyDevPulseFixture({ erpSite: SITE, user: STAFF, company: COMPANY,
    projectId: PROJECT, taskId: OWN_TASK });
  try {
    await withFixture(async f => {
      removeStaffEmployee(f);
      f.timesheets.push(structuredClone(legacy.doc));
      const staff = await f.login(STAFF), client = await f.login(CLIENT);
      const scope = { erpSite: SITE, erpUser: STAFF, request: staff.request };
      const mine = await f.route("/api/support/my-tasks", staff.request);
      assert.equal(mine.status, 200, mine.text);
      const task = mine.value.catalog.tasks.find(row => row.id === OWN_TASK);
      assert.equal(task.ownTimeStatus, "verified");
      assert.ok(Math.abs(task.ownTimeSeconds - 60.012) < 1e-9);
      const sourceDay = await queryReport(f, staff.request, { taskIds: [OWN_TASK], projectIds: [PROJECT] });
      assert.equal(sourceDay.status, 200, sourceDay.text);
      assert.equal(sourceDay.value.totals.seconds, 0);
      const report = await queryReport(f, staff.request, { from: "2026-12-03", to: "2026-12-03",
        taskIds: [OWN_TASK], projectIds: [PROJECT] });
      assert.equal(report.status, 200, report.text);
      assert.equal(report.value.totals.seconds, 60);
      assert.equal(report.value.reconciliation.verifiedLegacyDocuments, 1);
      assert.equal(report.value.reconciliation.legacyChronology.nativeTimeZone, "America/Adak");
      assert.deepEqual(report.value.reconciliation.legacyChronology.sourceTimeZones, ["Asia/Dubai"]);
      assert.equal(report.value.reconciliation.legacyChronology.sourceNativeZoneDifferenceDocuments, 1);
      const sourceWindow = await f.nativeProviders.readOverlaps(scope, { fromMs: legacy.start, toMs: legacy.end });
      assert.equal(sourceWindow.complete, true);
      assert.equal(sourceWindow.intervals.length, 1);
      assert.equal(sourceWindow.intervals[0].chronology, "ORIGINAL_DEVPULSE_UTC");
      assert.equal(sourceWindow.chronologyReviewRequired, true);
      const nativeStart = legacy.start + 14 * 3600000, nativeEnd = legacy.end + 14 * 3600000;
      const nativeWindow = await f.nativeProviders.readOverlaps(scope, { fromMs: nativeStart, toMs: nativeEnd });
      assert.equal(nativeWindow.intervals.length, 1);
      assert.equal(nativeWindow.intervals[0].chronology, "CURRENT_NATIVE_TIMEZONE");
      assert.equal(nativeWindow.chronologyReviewRequired, true);
      const union = await f.nativeProviders.readOverlaps(scope, { fromMs: legacy.start, toMs: nativeEnd });
      assert.equal(union.intervals.length, 2);
      assert.equal(new Set(union.intervals.map(row => row.id)).size, 2);
      assert.equal((await f.route("/api/support/my-tasks", client.request)).status, 403);
      const forWriter = await f.nativeProviders.readTimesheet(scope, legacy.id);
      assert.equal(forWriter.user, "");
      assert.equal(Object.hasOwn(forWriter, "legacyOwnership"), false);
      const body = structuredClone(legacy.doc);delete body.name;
      await assert.rejects(f.nativeProviders.createTimesheet(scope, body), { status: 403 });
      assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 0);
      assert.equal(f.events.some(row => /\/api\/resource\/Timesheet%20Detail(?:\?|$)/.test(row.path)), false);
      assert.equal(legacy.db.prepare("SELECT status FROM sessions WHERE id=?").get(legacy.sessionId).status, "completed");
      assert.equal(f.timesheets.length, 1);
    }, { nativeTimer: true, legacyTimeProvenanceConfiguration: legacy.configuration });
  } finally { legacy.close(); }
});

test("reviewed original ledger cannot hide another unattributed native row or imply assignment history", async () => {
  const legacy = makeLegacyDevPulseFixture({ erpSite: SITE, user: STAFF, company: COMPANY,
    projectId: PROJECT, taskId: OWN_TASK });
  try {
    await withFixture(async f => {
      removeStaffEmployee(f);
      f.timesheets.push(structuredClone(legacy.doc));
      f.timesheets.push(nativeOwnershipSheet("UNATTRIBUTED-NATIVE-WITHOUT-ORIGINAL-LINK", { user: "" }));
      const staff = await f.login(STAFF), scope = { erpSite: SITE, erpUser: STAFF, request: staff.request };
      const report = await queryReport(f, staff.request, { taskIds: [OWN_TASK], projectIds: [PROJECT] });
      assert.equal(report.status, 503, report.text);
      await assert.rejects(f.nativeProviders.readOverlaps(scope, {
        fromMs: Date.UTC(2026,11,2,7), toMs: Date.UTC(2026,11,2,7,10),
      }), { status: 503, code: "TIME_OWNERSHIP_INCOMPLETE" });
      assert.equal(f.nativeProviders.historicalAssignmentsAvailable, false);
      assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 0);
    }, { nativeTimer: true, legacyTimeProvenanceConfiguration: legacy.configuration });
  } finally { legacy.close(); }
});



// Request-local native read optimization: fake ERP origin and isolated original
// ledger only. These cases never grant a writer or alter production state.
test("request-local ownership proofs halve duplicate native reads while every invocation stays fresh",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,11,4,12)});
  const legacy=makeLegacyDevPulseFixture({erpSite:SITE,user:STAFF,company:COMPANY,projectId:PROJECT,taskId:OWN_TASK});
  try{
    await withFixture(async f=>{
      removeStaffEmployee(f);f.timesheets.push(structuredClone(legacy.doc));
      const staff=await f.login(STAFF),other=await f.login(OTHER);
      const count=()=>f.events.filter(row=>row.method==="GET"&&row.path==="/api/resource/Timesheet/"+legacy.id).length;
      const filters={from:"2026-12-03",to:"2026-12-03",taskIds:[OWN_TASK],projectIds:[PROJECT]};
      for(let invocation=0;invocation<2;invocation++){
        const before=count(),result=await queryReport(f,staff.request,filters);
        assert.equal(result.status,200,result.text);assert.equal(result.value.totals.seconds,60);
        assert.equal(count()-before,4,"Both fresh proof bookends remain; duplicate middle reads are eliminated");
      }
      const before=count(),mine=await f.route("/api/support/my-tasks",staff.request);
      assert.equal(mine.status,200,mine.text);
      const task=mine.value.catalog.tasks.find(row=>row.id===OWN_TASK);
      assert.equal(task.ownTimeStatus,"verified");assert.ok(Math.abs(task.ownTimeSeconds-60.012)<1e-9);
      assert.equal(count()-before,4);
      const [own,foreign]=await Promise.all([queryReport(f,staff.request,filters),queryReport(f,other.request,filters)]);
      assert.equal(own.status,200,own.text);assert.equal(foreign.status,200,foreign.text);
      assert.equal(own.value.totals.seconds,60);assert.equal(foreign.value.totals.seconds,0);
      assert.equal(foreign.value.entries.length,0,"Concurrent users never inherit another request's proven documents");
      assert.equal(f.events.filter(row=>row.method==="POST"&&row.path==="/api/resource/Timesheet").length,0);
    },{nativeTimer:true,legacyTimeProvenanceConfiguration:legacy.configuration});
  }finally{legacy.close();}
});

test("request-local reuse still rejects changed native and full original snapshots before report disclosure",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,11,4,12)});
  for(const mode of ["native","original"]){
    const legacy=makeLegacyDevPulseFixture({erpSite:SITE,user:STAFF,company:COMPANY,projectId:PROJECT,taskId:OWN_TASK});
    try{
      await withFixture(async f=>{
        removeStaffEmployee(f);f.timesheets.push(structuredClone(legacy.doc));
        const staff=await f.login(STAFF);let changed=false;
        f.controls.onGet=async url=>{
          const filters=JSON.parse(url.searchParams.get("filters")||"[]");
          if(!changed&&url.pathname==="/api/resource/Timesheet"&&filters.some(row=>row[0]==="user")){
            changed=true;
            if(mode==="native"){
              f.timesheets[0].modified="2026-12-02 12:01:02";
              f.timesheets[0].time_logs[0].description="Valid native content changed between proof bookends";
            }else legacy.db.prepare("UPDATE sessions SET description=? WHERE id=?").run("Changed original payload",legacy.sessionId);
          }
        };
        const result=await queryReport(f,staff.request,{from:"2026-12-03",to:"2026-12-03",taskIds:[OWN_TASK],projectIds:[PROJECT]});
        assert.equal(changed,true);assert.equal(result.status,503,result.text);
        assert.notEqual(result.value.complete,true);
        assert.equal(f.events.filter(row=>row.method==="POST"&&row.path==="/api/resource/Timesheet").length,0);
      },{nativeTimer:true,legacyTimeProvenanceConfiguration:legacy.configuration});
    }finally{legacy.close();}
  }
});

test("request-local report reuse still reads and rejects an original-ledger orphan absent from native coverage",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,11,4,12)});
  const legacy=makeLegacyDevPulseFixture({erpSite:SITE,user:STAFF,company:COMPANY,projectId:PROJECT,taskId:OWN_TASK});
  try{
    await withFixture(async f=>{
      removeStaffEmployee(f);f.timesheets.push(structuredClone(legacy.doc));
      const staff=await f.login(STAFF),missing="TS-ORIGINAL-MISSING";let added=false;
      f.controls.onGet=async url=>{
        const filters=JSON.parse(url.searchParams.get("filters")||"[]");
        if(!added&&url.pathname==="/api/resource/Timesheet"&&filters.some(row=>row[0]==="user")){
          added=true;
          legacy.db.prepare("INSERT INTO sessions SELECT 'missing-source',user,project,task,activity,description,status,started_ms,active_since_ms,elapsed_ms,ended_ms,?,error_code,updated_ms FROM sessions WHERE id=?").run(missing,legacy.sessionId);
          legacy.db.prepare("INSERT INTO segments(session_id,from_ms,to_ms) VALUES(?,?,?)").run("missing-source",legacy.start,legacy.end);
        }
      };
      const result=await queryReport(f,staff.request,{from:"2026-12-03",to:"2026-12-03",taskIds:[OWN_TASK],projectIds:[PROJECT]});
      assert.equal(added,true);assert.ok([404,503].includes(result.status),result.text);
      assert.ok(f.events.some(row=>row.method==="GET"&&row.path==="/api/resource/Timesheet/"+missing));
      assert.equal(f.events.filter(row=>row.method==="POST"&&row.path==="/api/resource/Timesheet").length,0);
    },{nativeTimer:true,legacyTimeProvenanceConfiguration:legacy.configuration});
  }finally{legacy.close();}
});

test("request-local native document memory ceiling falls back to complete fresh reads",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,11,4,12)});
  const legacy=makeLegacyDevPulseFixture({erpSite:SITE,user:STAFF,company:COMPANY,projectId:PROJECT,taskId:OWN_TASK});
  try{
    await withFixture(async f=>{
      removeStaffEmployee(f);
      const large=structuredClone(legacy.doc);large.syntheticReadOnlyPadding="x".repeat(8*1024*1024);
      f.timesheets.push(large);
      const staff=await f.login(STAFF),before=f.events.length;
      const result=await queryReport(f,staff.request,{from:"2026-12-03",to:"2026-12-03",taskIds:[OWN_TASK],projectIds:[PROJECT]});
      assert.equal(result.status,200,result.text);assert.equal(result.value.totals.seconds,60);
      assert.equal(f.events.slice(before).filter(row=>row.method==="GET"&&row.path==="/api/resource/Timesheet/"+legacy.id).length,8,
        "Capacity fallback keeps all original initial/list/read/final proof requests");
      assert.equal(f.events.filter(row=>row.method==="POST"&&row.path==="/api/resource/Timesheet").length,0);
    },{nativeTimer:true,legacyTimeProvenanceConfiguration:legacy.configuration});
  }finally{legacy.close();}
});

// Synthetic service integration only: this contract is not an approved installed
// native test scope and is never written into runtime configuration.
const scopedRuntime = Object.freeze({ environment: "DEV", applicationId: "scope-fixture-app",
  runtimeId: "scope-fixture-runtime", sourceRevision: "c".repeat(40) });
function scopedNativeOptions(patch = {}, decisions = []) {
  const policy = createSupportDevMutationPolicy({ version: 1, reviewed: true,
    reviewId: "synthetic-native-scope", reviewedBy: "fixture-reviewer", ...scopedRuntime,
    expiresAt: "2099-01-01T00:00:00Z", erpSite: SITE,
    approvedActorUserIds: [ADMIN, STAFF], approvedAssigneeUserIds: [ADMIN, STAFF, OTHER],
    projects: [{ projectId: PROJECT, company: COMPANY }], existingTasks: [], ...patch },
  { runtimeIdentity: scopedRuntime });
  return { nativeMutationRuntimeIdentity: scopedRuntime,
    assertNativeMutationAdmission: event => {
      try {
        const result = policy.assertMutation(event);
        decisions.push({ allowed: true, operation: result.operation });
        return result;
      } catch (error) {
        decisions.push({ allowed: false, code: error.code });
        throw error;
      }
    } };
}

test("scoped DEV internal creation receipt connects native assignment My Tasks and one exact Draft time write", async () => {
  const decisions = [];
  await withFixture(async f => {
    const staff = await f.login(STAFF);
    const created = await create(f, staff.request, f.payload({ requestId: "scoped-create-to-time-001" }));
    assert.equal(created.status, 201, created.text);
    const result = outcome(created);
    assert.equal(result.assignment.status, "CONFIRMED");
    assert.equal(f.inspectDb.prepare("SELECT creation_status FROM support_internal_create_requests WHERE request_id=?")
      .get("scoped-create-to-time-001").creation_status, "CREATED");
    assert.ok((await f.service.myTasks(staff.request)).tasks.some(task => task.id === result.taskId));
    const started = await f.service.startTime(staff.request, { requestId: "scoped-create-to-time-clock",
      taskId: result.taskId, applicationId: f.app.id, activity: "Development", description: "Synthetic scoped workflow" });
    f.advance(60);
    const stopped = await f.service.timeAction(staff.request, started.id, "stop", {});
    assert.equal(stopped.verified, true);
    assert.equal(stopped.saveState, "VERIFIED");
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.timesheets.length, 1);
    assert.equal(f.timesheets[0].user, STAFF);
    assert.equal(f.timesheets[0].docstatus, 0);
    assert.ok(f.timesheets[0].time_logs.every(row => row.task === result.taskId && row.project === PROJECT &&
      row.is_billable === 0 && row.billable_hours === 0));
    assert.deepEqual(decisions.map(row => row.operation), ["INTERNAL_TASK_CREATE", "ASSIGN_ADD", "DRAFT_TIME_CREATE"]);
    assert.equal((await f.service.timeAction(staff.request, started.id, "stop", {})).timesheet, stopped.timesheet);
    assert.equal(f.timesheets.length, 1);
  }, { ...scopedNativeOptions({}, decisions), nativeTimer: true });
});

test("native DEV denies old Client create reply and Admin notification paths while login and reads remain available", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), admin = await f.login(ADMIN), staff = await f.login(STAFF);
    await assert.rejects(f.service.addTaskReply(client.request, CLIENT_TASK, { message: "Synthetic denied reply" }),
      { status: 503, message: "Client reply scope is not configured for this runtime." });
    const notify = await f.service.notifyTaskAssignees(admin.request, OWN_TASK, { message: "Synthetic denied alert" });
    assert.equal(notify.success, false); assert.equal(notify.notified, 0); assert.equal(notify.failed, 1);
    await assert.rejects(f.service.createTask(client.request, { requestId: "a86cc0fd-845c-4db6-95c8-6213395994da",
      projectId: PROJECT, subject: "Synthetic client mutation", message: "Must not reach native ERP", priority: "2", attachments: [] }),
    error => error.status === 503 && error.intake?.state === "PENDING_SYNC" &&
      error.intake.requestId === "a86cc0fd-845c-4db6-95c8-6213395994da" && error.intake.taskId === null &&
      error.intake.retryable === false);
    assert.equal(f.inspectDb.prepare("SELECT state FROM support_client_intakes WHERE request_id=?")
      .get("a86cc0fd-845c-4db6-95c8-6213395994da").state, "UNCERTAIN");
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.events.filter(event => event.method === "POST" && event.path !== "/api/method/login").length, 0);
    assert.ok((await f.service.myTasks(staff.request)).tasks.some(task => task.id === OWN_TASK));
  }, scopedNativeOptions());
});

test("native DEV denies delegated Client creation before an external adapter can dispatch", async () => {
  let delegated = 0;
  await withFixture(async f => {
    const client = await f.login(CLIENT);
    await assert.rejects(f.service.createTask(client.request, { requestId: "a86cc0fd-845c-4db6-95c8-6213395994db",
      projectId: PROJECT, subject: "Synthetic delegated mutation", message: "Must remain unsent", attachments: [] }),
    error => error.status === 503 && error.intake?.state === "PENDING_SYNC" &&
      error.intake.requestId === "a86cc0fd-845c-4db6-95c8-6213395994db" && error.intake.taskId === null);
    assert.equal(f.inspectDb.prepare("SELECT state FROM support_client_intakes WHERE request_id=?")
      .get("a86cc0fd-845c-4db6-95c8-6213395994db").state, "UNCERTAIN");
    assert.equal(delegated, 0); assert.equal(f.taskWrites().length, 0);
  }, { ...scopedNativeOptions(), clientIntakeAdapter: { supportsNativeCorrelation: true,
    createTask: async () => { delegated++; throw Error("Unsafe delegated call"); },
    resolveCreatedTask: async () => ({ complete: true, tasks: [] }) } });
});

test("native DEV W05 enforces approved actor assignee and exact Project Company independently of normal Admin rights", async () => {
  for (const kind of ["actor", "recipient", "company"]) {
    const decisions = [], patch = kind === "actor" ? { approvedActorUserIds: [STAFF] } :
      kind === "recipient" ? { approvedAssigneeUserIds: [STAFF] } : {};
    await withFixture(async f => {
      const admin = await f.login(ADMIN);
      const input = kind === "company" ? { projectId: OTHER_PROJECT, applicationId: f.otherApp.id, assignee: OTHER } :
        { assignee: kind === "recipient" ? OTHER : STAFF };
      const result = await create(f, admin.request, f.payload({ requestId: "scoped-w05-denied-" + kind, ...input }));
      assert.equal(result.status, 403, result.text);
      assert.equal(f.inspectDb.prepare("SELECT creation_status FROM support_internal_create_requests WHERE request_id=?")
        .get("scoped-w05-denied-" + kind).creation_status, "UNCERTAIN");
      assert.equal(f.taskWrites().length, 0); assert.equal(f.assignmentWrites().length, 0);
      assert.deepEqual(decisions, [{ allowed: false, code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" }]);
    }, scopedNativeOptions(patch, decisions));
  }
});

test("native DEV W07 permits an explicit existing test Task and denies an unrelated Task in the same Project", async () => {
  const decisions = [];
  await withFixture(async f => {
    const admin = await f.login(ADMIN);
    const state = await f.service.getAssignmentState(admin.request, CLIENT_TASK);
    const result = await f.service.assignTask(admin.request, CLIENT_TASK, {
      requestId: "scoped-assignment-approved", action: "ASSIGN", assignee: STAFF, expectedVersion: state.version });
    assert.equal(result.verified, true); assert.equal(f.assignmentWrites().length, 1);
    // Existing INTERNAL classification and Project access are not test-record approval.
    f.todos.find(row => row.name === "TODO-TASK-STAFF").status = "Cancelled";
    f.tasks.find(row => row.name === OWN_TASK)._assign = "[]";
    const unrelated = await f.service.getAssignmentState(admin.request, OWN_TASK);
    const blocked = await f.route("/api/support/tasks/" + OWN_TASK + "/assignment", admin.request, {
      method: "POST", body: { requestId: "scoped-assignment-unrelated", action: "ASSIGN",
        assignee: STAFF, expectedVersion: unrelated.version } });
    assert.equal(blocked.status, 403, blocked.text);
    assert.equal(f.inspectDb.prepare("SELECT add_dispatched FROM support_assignment_commands WHERE request_id=?")
      .get("scoped-assignment-unrelated").add_dispatched, 1);
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.todos.filter(row => row.reference_name === OWN_TASK && row.status === "Open").length, 0);
    assert.deepEqual(decisions, [{ allowed: true, operation: "ASSIGN_ADD" },
      { allowed: false, code: "SUPPORT_DEV_NATIVE_SCOPE_DENIED" }]);
  }, { ...scopedNativeOptions({ existingTasks: [{ taskId: CLIENT_TASK, projectId: PROJECT, company: COMPANY }] }, decisions),
    assignment: true });
});


test("native DEV internal assignment uses complete projected ToDo identities for existing approved recipients", async () => {
  const options = scopedNativeOptions(), admit = options.assertNativeMutationAdmission;
  let observedRelated = false;
  options.assertNativeMutationAdmission = event => {
    if (event.provenance.operation === "ASSIGN_ADD") {
      assert.deepEqual(event.provenance.relatedUserIds, [OTHER]);
      observedRelated = true;
    }
    return admit(event);
  };
  await withFixture(async f => {
    const staff = await f.login(STAFF);
    f.controls.afterTaskPost = async task => {
      f.todos.push({ name: "TODO-AUTO-APPROVED", reference_type: "Task",
        reference_name: task.name, allocated_to: OTHER, status: "Open" });
    };
    const result = await create(f, staff.request, f.payload({ requestId: "scoped-existing-projected-todo" }));
    assert.equal(result.status, 201, result.text);
    assert.equal(outcome(result).assignment.status, "CONFIRMED");
    assert.equal(observedRelated, true);
    assert.equal(f.taskWrites().length, 1); assert.equal(f.assignmentWrites().length, 1);
  }, { ...options, projectToDoFields: true });
});

test("missing runtime admission denies internal native creation without fabricating success", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const result = await create(f, request, f.payload({ requestId: "missing-runtime-admission-001" }));
    assert.equal(outcome(result).creation.status, "UNCERTAIN");
    assert.equal(f.taskWrites().length, 0);
    assert.equal(f.assignmentWrites().length, 0);
    assert.equal(f.timesheets.length, 0);
  }, { assertNativeMutationAdmission: null });
});

test("an unverified native API principal cannot dispatch a portal assignment", async () => {
  await withFixture(async f => {
    const { request } = await f.login(ADMIN);
    const state = await f.service.getAssignmentState(request, CLIENT_TASK);
    const before = JSON.stringify(f.todos);
    f.controls.nativeApiPrincipal = "Guest";
    const result = await f.route("/api/support/tasks/" + CLIENT_TASK + "/assignment", request, {
      method: "POST", body: { requestId: "unverified-native-api-principal-001", action: "ASSIGN",
        assignee: STAFF, expectedVersion: state.version },
    });
    assert.equal(result.status, 503, result.text);
    assert.equal(f.assignmentWrites().length, 0);
    assert.equal(JSON.stringify(f.todos), before);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 0);
  }, { assignment: true });
});

function setNativeRevisionFixtures(f) {
  for (const doc of [...f.todos, ...f.tasks, ...f.projects]) {
    doc.creation = "2026-12-01 00:00:00.123456";
    doc.modified = "2026-12-01 00:00:00.123456";
  }
}
const manualRevisionBody = f => ({
  requestId: "manual-native-revision-intent", tasks: [{taskId:OWN_TASK,projectId:PROJECT,applicationId:f.app.id}],
  activity:"Development",description:"Verified recent manual work",minutes:2,endedAt:"2026-12-02T06:00:00Z",
});
test("reviewed native revisions enable manual time inside Support with exact Draft readback and idempotent report totals",async()=>{
  await withFixture(async f=>{
    setNativeRevisionFixtures(f);f.employees.splice(0);
    const staff=await f.login(STAFF);
    assert.equal((await f.service.getTimeState(staff.request)).multi.manualAvailable,true);
    const body=manualRevisionBody(f);
    const first=await f.route("/api/support/time/manual",staff.request,{method:"POST",body});
    assert.equal(first.status,200,first.text);assert.equal(first.value.verified,true);
    assert.equal(first.value.elapsedSeconds,120);assert.equal(first.value.saveState,"VERIFIED");
    assert.equal(f.timesheets.length,1);assert.equal(f.timesheets[0].user,STAFF);
    assert.equal(f.timesheets[0].employee,null);assert.equal(f.timesheets[0].docstatus,0);
    assert.ok(f.timesheets[0].time_logs.every(row=>row.is_billable===0&&row.billable_hours===0));
    const again=await f.route("/api/support/time/manual",staff.request,{method:"POST",body});
    assert.equal(again.status,200,again.text);assert.equal(again.value.timesheet,first.value.timesheet);
    assert.equal(f.timesheets.length,1);
    const report=await queryReport(f,staff.request);
    assert.equal(report.status,200,report.text);assert.equal(report.value.totals.seconds,120);
  },{nativeTimer:true,nativeRevisionHistory:true});
});

test("a native assignment change at the final POST boundary retains the same manual intent and sends no native write",async()=>{
  await withFixture(async f=>{
    setNativeRevisionFixtures(f);const staff=await f.login(STAFF),body=manualRevisionBody(f);
    let changed=false;
    f.controls.onGet=async url=>{
      if(changed||url.pathname!=="/api/resource/Task/"+OWN_TASK)return;
      const pending=f.timerStore.db.prepare("SELECT state FROM support_timer_saves WHERE state='DISPATCHED'").get();
      if(pending){changed=true;f.todos.find(row=>row.reference_name===OWN_TASK).status="Closed";}
    };
    const result=await f.route("/api/support/time/manual",staff.request,{method:"POST",body});
    assert.equal(result.status,409,result.text);assert.equal(changed,true);
    assert.equal(f.events.filter(row=>row.method==="POST"&&row.path==="/api/resource/Timesheet").length,0);
    const saved=f.timerStore.db.prepare("SELECT state,body_hash,body_json FROM support_timer_saves").get();
    assert.equal(saved.state,"PENDING");
    f.controls.onGet=null;f.todos.find(row=>row.reference_name===OWN_TASK).status="Open";
    const retry=await f.route("/api/support/time/manual",staff.request,{method:"POST",body});
    assert.equal(retry.status,200,retry.text);assert.equal(retry.value.verified,true);assert.equal(f.timesheets.length,1);
    assert.equal(f.timerStore.db.prepare("SELECT body_hash FROM support_timer_saves").get().body_hash,saved.body_hash);
  },{nativeTimer:true,nativeRevisionHistory:true});
});

test("manual native network uncertainty never becomes a retryable pre-dispatch revision failure",async()=>{
  await withFixture(async f=>{
    setNativeRevisionFixtures(f);const staff=await f.login(STAFF),body=manualRevisionBody(f);
    f.controls.timesheetMode="lost";
    const result=await f.route("/api/support/time/manual",staff.request,{method:"POST",body});
    assert.equal(result.status,200,result.text);assert.equal(result.value.saveState,"UNCERTAIN");
    assert.equal(f.timesheets.length,1);
    const retry=await f.route("/api/support/time/manual",staff.request,{method:"POST",body});
    assert.equal(retry.status,200,retry.text);assert.equal(retry.value.verified,true);
    assert.equal(f.events.filter(row=>row.method==="POST"&&row.path==="/api/resource/Timesheet").length,1);
  },{nativeTimer:true,nativeRevisionHistory:true});
});

test("known foreign native owners do not make own reports inspect inaccessible Projects, while unknown owners remain unresolved",async()=>{
  await withFixture(async f=>{
    const staff=await f.login(STAFF),privateProject="PROJECT-FOREIGN-PRIVATE";
    f.timesheets.push({name:"TS-FOREIGN-PRIVATE",user:OTHER,employee:null,company:OTHER_COMPANY,docstatus:0,
      time_logs:[{name:"FOREIGN-DETAIL",task:"FOREIGN-TASK",project:privateProject,activity_type:"Development",
        from_time:"2026-12-01 19:00:00",to_time:"2026-12-01 19:01:00",hours:1/60,is_billable:0,billable_hours:0}]});
    f.controls.onGet=async url=>{
      if(url.pathname==="/api/resource/Project/"+privateProject)throw Object.assign(Error("Private Project"),{status:403});
    };
    const known=await queryReport(f,staff.request);
    assert.equal(known.status,200,known.text);assert.equal(known.value.totals.seconds,0);
    assert.equal(f.events.filter(row=>row.path==="/api/resource/Project/"+privateProject).length,0);
    f.timesheets[0].user="";
    const unknown=await queryReport(f,staff.request);
    assert.equal(unknown.status,403,unknown.text);
  },{nativeTimer:true});
});

test("fresh partial task catalog can start one valid unmapped own task using only its sole eligible application",async()=>{
  await withFixture(async f=>{
    const staff=await f.login(STAFF),id="TASK-UNMAPPED-ELIGIBLE";
    f.tasks.push({name:id,project:PROJECT,subject:"Own unbound task",status:"Open",priority:"Medium",_assign:JSON.stringify([STAFF])});
    f.todos.push({name:"TODO-UNMAPPED",reference_type:"Task",reference_name:id,allocated_to:STAFF,status:"Open"});
    f.todos.push({name:"TODO-MISSING-LEGACY",reference_type:"Task",reference_name:"TASK-UNAVAILABLE",allocated_to:STAFF,status:"Open"});
    const catalog=await f.service.getTimeState(staff.request);
    assert.equal(catalog.catalog.status,"partial");
    const row=catalog.catalog.tasks.find(task=>task.id===id);
    assert.equal(row.canStart,true);assert.equal(row.application.id,f.app.id);
    assert.equal(f.applications.getPrimary(id),null,"Catalog GET must not create application mappings.");
    const started=await f.service.startTime(staff.request,{requestId:"partial-valid-start-0001",taskId:id,
      applicationId:f.app.id,activity:"Development",description:"Own current task first Start"});
    assert.equal(started.status,"running");assert.equal(f.applications.getPrimary(id).applicationId,f.app.id);
    const before=f.applications.getPrimary(id).revision;
    await assert.rejects(f.service.startTime(staff.request,{requestId:"partial-missing-start-0001",taskId:"TASK-UNAVAILABLE",
      applicationId:f.app.id,activity:"Development",description:"Unresolved must remain blocked"}),error=>[403,404,409,503].includes(error.status));
    assert.equal(f.applications.getPrimary(id).revision,before);
    f.advance(60);await f.service.timeAction(staff.request,started.id,"stop",{});
    assert.equal(f.timesheets.length,1);
  },{nativeTimer:true});
});

test("native Timesheet child joins group only parent identities and still reject duplicate grouped responses",async()=>{
  await withFixture(async f=>{
    const staff=await f.login(STAFF),correlation="[Support immutable intent: join-parent-fixture]";
    f.timesheets.push({name:"TS-JOIN-PARENT",user:STAFF,employee:f.employees.find(row=>row.user_id===STAFF).name,
      company:COMPANY,docstatus:0,time_logs:[0,1].map(index=>({
        name:"JOIN-DETAIL-"+index,task:OWN_TASK,project:PROJECT,activity_type:"Development",
        from_time:"2026-12-01 19:0"+index+":00",to_time:"2026-12-01 19:0"+(index+1)+":00",
        hours:1/60,is_billable:0,billable_hours:0,description:correlation,
      }))});
    let grouped=0,ordinary=0;
    f.controls.onGet=async url=>{
      if(url.pathname==="/api/resource/Timesheet" &&
          JSON.parse(url.searchParams.get("filters")||"[]").some(filter=>filter.length===4)) {
        assert.equal(url.searchParams.get("group_by"),"name");
        assert.equal(url.searchParams.get("distinct"),"1");grouped++;
      }else if(url.pathname.startsWith("/api/resource/")){
        assert.equal(url.searchParams.has("group_by"),false);ordinary++;
      }
    };
    const report=await queryReport(f,staff.request,{taskIds:[OWN_TASK],projectIds:[PROJECT]});
    assert.equal(report.status,200,report.text);assert.equal(report.value.complete,true);
    assert.equal(report.value.totals.seconds,120);
    const scope={erpSite:SITE,erpUser:STAFF,request:staff.request};
    const match=await f.nativeProviders.resolveSaveIntent(scope,{correlation});
    assert.deepEqual(match,{complete:true,matches:[{name:"TS-JOIN-PARENT"}]});
    assert.ok(grouped>=3);assert.ok(ordinary>0);
    f.controls.duplicateGroupedParents=true;
    const damaged=await queryReport(f,staff.request,{projectIds:[PROJECT]});
    assert.equal(damaged.status,503,damaged.text);
    await assert.rejects(f.nativeProviders.resolveSaveIntent(scope,{correlation}),
      /duplicate native identities/);
    assert.equal(f.events.filter(row=>row.method==="POST"&&row.path==="/api/resource/Timesheet").length,0);
  },{nativeTimer:true,nativeParentJoin:true});
});


async function realRouteTimerUi(f, principal = STAFF) {
  const auth = await f.login(principal), calls = [];
  let serial = 0;
  const controller = createSupportOperationsController({
    randomId: () => "route-ui-timer-request-" + (++serial),
    request: async (path, args = {}) => {
      const response = await f.route(path, auth.request, { method: args.method || "GET", body: args.payload });
      calls.push({ path, payload: args.payload, status: response.status, value: response.value });
      if (response.status >= 400) throw Object.assign(new Error(response.value.error), {
        status: response.status, timer: response.value.timer, manual: response.value.manual,
      });
      return response.value;
    },
  });
  assert.equal(controller.setIdentity(auth.identity, auth.identity.sessionToken), true);
  await controller.loadTime();
  return { ...auth, controller, calls };
}

test("real routes accept the browser independent payload, derive native Project, and reject project injection", async () => {
  await withFixture(async f => {
    const ui = await realRouteTimerUi(f);
    const input = { taskId: OWN_TASK, activity: "Development", description: "Independent browser route regression", projectId: OTHER_PROJECT };
    const started = await ui.controller.startIndependent(input);
    assert.ok(started, ui.controller.getState().error); assert.equal(started.mode, "INDEPENDENT");
    assert.equal(ui.calls.at(-1).status, 200);
    assert.deepEqual(Object.keys(ui.calls.at(-1).payload).sort(), ["activity", "applicationId", "description", "requestId", "taskId"]);
    const binding = f.timerStore.db.prepare("SELECT * FROM support_timer_bindings WHERE session_id=?").get(started.id);
    assert.equal(binding.project_id, PROJECT); assert.equal(binding.application_id, f.app.id);
    const injected = await f.route("/api/support/time/independent", ui.request, { method: "POST", body: {
      ...ui.calls.at(-1).payload, requestId: "project-injection-denied-request", projectId: OTHER_PROJECT,
    } });
    assert.equal(injected.status, 422); assert.equal(injected.value.timer, undefined);
    assert.equal(f.timerStore.actives(STAFF).length, 1); assert.equal(f.timesheets.length, 0);
    assert.equal(await ui.controller.startTime(input), null);
    assert.equal(ui.calls.at(-1).status, 409); assert.equal(ui.calls.at(-1).value.timer.outcome, "NOT_STARTED");
    assert.equal(ui.controller.getState().startCommand, null); assert.equal(ui.controller.getState().notice, "");
    assert.equal(f.timerStore.actives(STAFF)[0].id, started.id);
  }, { nativeTimer: true });
});

test("real shared active-clock rejection unlocks the draft while durable manual rejection retains its exact intake", async () => {
  await withFixture(async f => {
    setNativeRevisionFixtures(f); f.employees.splice(0);
    const auth = await f.login(STAFF);
    const created = await create(f, auth.request, f.payload({ requestId: "shared-route-second-task" }));
    assert.equal(created.value.creation.status, "CREATED", created.text);
    const ui = await realRouteTimerUi(f);
    const first = await ui.controller.startTime({ taskId: OWN_TASK, activity: "Development", description: "Existing native clock" });
    assert.ok(first, ui.controller.getState().error);
    const shared = await ui.controller.startShared({ tasks: [{ taskId: OWN_TASK }, { taskId: created.value.taskId }],
      activity: "Development", description: "Shared rejected before clock creation" });
    assert.equal(shared, null); assert.equal(ui.calls.at(-1).status, 409);
    assert.equal(ui.calls.at(-1).value.timer.mode, "SHARED"); assert.equal(ui.calls.at(-1).value.timer.outcome, "NOT_STARTED");
    assert.equal(ui.controller.getState().multiCommand, null);
    const manual = await ui.controller.saveManual({ tasks: [{ taskId: OWN_TASK }], activity: "Development",
      description: "Historical manual interval retained", minutes: 2, endedAt: "2026-12-02T06:00:00Z" });
    assert.equal(manual, null); assert.equal(ui.calls.at(-1).status, 409);
    assert.equal(ui.calls.at(-1).value.manual.persisted, true);
    const pending = ui.controller.getState().manualCommand;
    assert.ok(pending); assert.equal(pending.requestId, ui.calls.at(-1).payload.requestId);
    assert.equal(pending.receipt.saveState, "NOT_RECORDED");
    assert.equal(f.timerStore.actives(STAFF)[0].id, first.id); assert.equal(f.timesheets.length, 0);
    assert.equal(f.timerStore.db.prepare("SELECT COUNT(*) AS n FROM support_multi_time_bindings").get().n, 0);
    assert.equal(f.timerStore.db.prepare("SELECT COUNT(*) AS n FROM support_manual_intakes").get().n, 1);
  }, { nativeTimer: true, nativeRevisionHistory: true });
});

test("real Create and Start active-clock conflict retains one native Task and ToDo with explicit NOT_STARTED receipt", async () => {
  await withFixture(async f => {
    const { request } = await f.login(STAFF);
    const original = await f.service.startTime(request, { requestId: "internal-existing-clock-request", taskId: OWN_TASK,
      applicationId: f.app.id, activity: "Development", description: "Existing work must keep running" });
    const result = await create(f, request, f.payload({ start: true }));
    assert.equal(result.value.creation.status, "CREATED", result.text);
    assert.equal(result.value.assignment.status, "CONFIRMED"); assert.equal(result.value.timer.status, "PENDING");
    assert.equal(result.value.timer.outcome, "NOT_STARTED"); assert.equal(result.value.timer.verified, true);
    assert.equal(result.value.timer.id, undefined); assert.deepEqual(result.value.retryActions, ["start"]);
    assert.equal(f.taskWrites().length, 1); assert.equal(f.assignmentWrites().length, 1);
    assert.equal(f.timerStore.actives(STAFF).length, 1); assert.equal(f.timerStore.actives(STAFF)[0].id, original.id);
    assert.equal(f.timerStore.db.prepare("SELECT COUNT(*) AS n FROM support_timer_requests").get().n, 1);
    assert.equal(f.timesheets.length, 0);
  }, { nativeTimer: true });
});


test("W12 Admin help skips terminal assignment checks while preserving internal, ticket and historical task context",async()=>{
  let captured;
  await withFixture(async f=>{
    const admin=await f.login(ADMIN);
    f.tasks.find(row=>row.name===OWN_TASK).status="Completed";
    const add=(name,status,project=PROJECT)=>{
      f.tasks.push({name,subject:"Command catalog "+name,project,status,description:"Synthetic command eligibility",priority:"Low",modified:"2026-12-02 09:00:00",_assign:JSON.stringify([ADMIN])});
      f.todos.push({name:"TODO-"+name,reference_type:"Task",reference_name:name,allocated_to:ADMIN,status:"Open"});
      f.workItems.record({erpTaskId:name,origin:"INTERNAL",customerVisible:false},{actor:ADMIN,reason:"Synthetic command catalog"});
    };
    f.todos.push({name:"TODO-ADMIN-HISTORICAL",reference_type:"Task",reference_name:OWN_TASK,allocated_to:ADMIN,status:"Open"});
    add("TASK-COMMAND-OPEN","Open");add("TASK-COMMAND-REVIEW","Pending Review");
    add("TASK-COMMAND-CANCELLED","Cancelled");add("TASK-COMMAND-UNKNOWN","");
    add("TASK-COMMAND-INACTIVE","Open",OTHER_PROJECT);f.projects.find(row=>row.name===OTHER_PROJECT).is_active="No";
    f.inspectDb.prepare("INSERT INTO support_client_tickets (erp_site,ticket_id,request_id,erp_task_id,creator,customer,company,project_id,created_ms) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(SITE,"TICKET-COMMAND-CLIENT","client-command-fixture-request",CLIENT_TASK,CLIENT,CUSTOMER,COMPANY,PROJECT,1);
    const start=f.events.length;
    const result=await f.route("/api/support/commands/interpret",admin.request,{method:"POST",body:{
      requestId:"command-help-completed-catalog",channel:"text",text:"Explain My Tasks and reports. Do not change anything."}});
    assert.equal(result.status,200,result.text);assert.equal(result.value.state,"CLARIFY");
    assert.ok(captured.taskIds.includes(OWN_TASK),"Completed tasks remain readable historical context.");
    assert.ok(captured.taskIds.includes("TASK-COMMAND-INACTIVE"));
    assert.deepEqual([...captured.assignmentTaskIds].sort(),[CLIENT_TASK,"TASK-COMMAND-OPEN","TASK-COMMAND-REVIEW"].sort());
    assert.equal(captured.assignmentVersions,undefined,"No eager all-task native version scan is sent to the planner.");
    assert.equal(f.events.slice(start).some(e=>e.path==="/api/resource/Task/"+OWN_TASK),false,"Completed personal Task does not enter assignment authorization.");
    assert.equal(f.relayEvents.length,1);assert.equal(f.assignmentWrites().length,0);assert.equal(f.taskWrites().length,0);
    assert.equal(f.timerStore.actives(ADMIN).length,0);
  },{nativeTimer:true,assignment:true,relay:async(_scope,input)=>{
    captured=structuredClone(input.catalog);return{action:"CLARIFY",question:"Use DevPulse > My Tasks for assigned work and Time Reports for existing time."};
  }});
});

test("W12 Admin personal internal assignment binds selected native version without requiring a local Client ticket",async()=>{
  await withFixture(async f=>{
    const admin=await f.login(ADMIN);
    f.todos.push({name:"TODO-ADMIN-INTERNAL-COMMAND",reference_type:"Task",reference_name:OWN_TASK,allocated_to:ADMIN,status:"Open"});
    const planned=await f.route("/api/support/commands/interpret",admin.request,{method:"POST",body:{
      requestId:"command-internal-selected-version",channel:"text",text:"Reassign the internal task after review."}});
    assert.equal(planned.status,200,planned.text);assert.equal(planned.value.state,"PLANNED");
    assert.equal(planned.value.plan.taskId,OWN_TASK);assert.match(planned.value.plan.expectedVersion,/^[a-f0-9]{64}$/);
    assert.equal(planned.value.confirmationRequired,true);
    const state=await f.service.getAssignmentState(admin.request,OWN_TASK);
    assert.equal(planned.value.plan.expectedVersion,state.version);
    const unconfirmed=await f.route("/api/support/commands/execute",admin.request,{method:"POST",body:{
      requestId:planned.value.requestId,planHash:planned.value.planHash}});
    assert.equal(unconfirmed.status,409,unconfirmed.text);assert.equal(f.assignmentWrites().length,0);
    f.tasks.find(row=>row.name===OWN_TASK).status="Completed";
    const closed=await f.route("/api/support/commands/execute",admin.request,{method:"POST",body:{
      requestId:planned.value.requestId,planHash:planned.value.planHash,confirmed:true}});
    assert.ok([403,409].includes(closed.status),closed.text);assert.equal(f.assignmentWrites().length,0);
    assert.equal(f.taskWrites().length,0);assert.equal(f.timerStore.actives(ADMIN).length,0);
  },{nativeTimer:true,assignment:true,relay:async()=>({action:"REASSIGN",taskId:OWN_TASK,assignee:OTHER,reason:"Reviewed synthetic handover"})});
});

test("W12 unsupported Admin request receives a clarification even when assignment writes are unavailable",async()=>{
  await withFixture(async f=>{
    const admin=await f.login(ADMIN);f.todos.push({name:"TODO-ADMIN-NO-WRITES",reference_type:"Task",reference_name:OWN_TASK,allocated_to:ADMIN,status:"Open"});
    const result=await f.route("/api/support/commands/interpret",admin.request,{method:"POST",body:{
      requestId:"command-help-no-assignment-writes",channel:"text",text:"What can this portal help me with?"}});
    assert.equal(result.status,200,result.text);assert.equal(result.value.state,"CLARIFY");assert.equal(result.value.confirmationRequired,false);
    assert.equal(f.assignmentWrites().length,0);assert.equal(f.taskWrites().length,0);assert.equal(f.relayEvents.length,1);
  },{nativeTimer:true,relay:async(_scope,input)=>{
    assert.deepEqual(input.catalog.assignmentTaskIds,[]);return{action:"CLARIFY",question:"You can view assigned tasks, record your work and review your own reports. Which view do you need?"};
  }});
});

test("progressive My Tasks route returns the same fresh assignment scope without reading historical time and preserves old default", async () => {
  await withFixture(async f => {
    const {request}=await f.login(STAFF),before=f.events.length;
    const fast=await f.route("/api/support/my-tasks?include_time=0",request);
    assert.equal(fast.status,200);assert.equal(fast.value.ownTimeDeferred,true);
    assert.equal(fast.value.tasks.find(row=>row.id===OWN_TASK).ownTimeSeconds,null);
    assert.equal(f.events.slice(before).some(event=>event.method==="GET"&&event.path.startsWith("/api/resource/Timesheet")),false);
    const full=await f.route("/api/support/my-tasks",request);
    assert.equal(full.status,200);assert.equal(full.value.ownTimeDeferred,false);
    assert.equal(full.value.ownTimeScopeRevision,fast.value.ownTimeScopeRevision);
    assert.equal(full.value.tasks.find(row=>row.id===OWN_TASK).ownTimeStatus,"verified");
    const supplement=await f.route("/api/support/my-tasks?include_time=1",request);
    assert.equal(supplement.status,200);assert.equal(supplement.value.ownTimeScopeRevision,fast.value.ownTimeScopeRevision);
    assert.equal((await f.route("/api/support/my-tasks?include_time=invalid",request)).status,422);
    assert.equal((await f.route("/api/support/my-tasks?include_time=0&include_time=1",request)).status,422);
    assert.equal(f.taskWrites().length,0);assert.equal(f.assignmentWrites().length,0);
  });
});

test("ordinary Assignee fast overview is usable before a deliberately blocked native historical read", async () => {
  await withFixture(async f => {
    const {request}=await f.login(STAFF);
    const fast=await f.service.overview(request,{includeOwnTime:false});
    assert.equal(fast.accountKind,"Staff");assert.equal(fast.ownTimeDeferred,true);
    assert.equal(fast.catalog.tasks.some(row=>row.id===OWN_TASK),true);
    let release,entered;const gate=new Promise(done=>release=done),started=new Promise(done=>entered=done);
    f.controls.onGet=async url=>{if(url.pathname==="/api/resource/Timesheet"){entered();await gate;}};
    let settled=false;const full=f.service.overview(request).then(value=>{settled=true;return value;});
    await started;assert.equal(settled,false);
    assert.equal(fast.tasks.find(row=>row.id===OWN_TASK).ownTimeSeconds,null);
    release();const loaded=await full;
    assert.equal(loaded.ownTimeDeferred,false);assert.equal(loaded.ownTimeScopeRevision,fast.ownTimeScopeRevision);
    assert.equal(loaded.catalog.tasks.find(row=>row.id===OWN_TASK).ownTimeStatus,"verified");
  });
});

test("Client overview payload is unchanged by the Staff progressive option and Client cannot call personal totals", async () => {
  await withFixture(async f => {
    const {request}=await f.login(CLIENT);
    const before=f.events.length;
    const ordinary=await f.service.overview(request);
    const opted=await f.service.overview(request,{includeOwnTime:false});
    const normalize=value=>({...value,summary:{...value.summary,lastUpdated:null}});
    assert.deepEqual(normalize(opted),normalize(ordinary));
    assert.equal(Object.hasOwn(opted,"ownTimeDeferred"),false);assert.equal(Object.hasOwn(opted,"ownTimeScopeRevision"),false);
    assert.equal(f.events.slice(before).some(event=>event.method==="GET"&&event.path.startsWith("/api/resource/Timesheet")),false);
    assert.equal((await f.route("/api/support/my-tasks?include_time=0",request)).status,403);
    assert.equal((await f.route("/api/support/my-tasks?include_time=1",request)).status,403);
  });
});


test("WF01 integrated command validation uses native activities and never leaves a pre-dispatch timer request pending", async () => {
  let seenCatalog;
  await withFixture(async f => {
    const staff = await f.login(STAFF);
    for (const [index, text] of ["invalid-activity", "oversized-description"].entries()) {
      const requestId = "command-preflight-boundary-" + index;
      const interpreted = await f.route("/api/support/commands/interpret", staff.request, { method: "POST", body: {
        requestId, channel: "text", text,
      } });
      assert.equal(interpreted.status, 422, interpreted.text);
      const receipt = await f.route("/api/support/commands/requests/" + requestId, staff.request);
      assert.equal(receipt.status, 200, receipt.text); assert.equal(receipt.value.state, "UNCERTAIN");
      assert.equal(receipt.value.plan, null); assert.equal(receipt.value.planHash, null);
      assert.equal(receipt.value.result.erpSite, SITE); assert.equal(receipt.value.result.erpUser, STAFF);
      assert.equal(receipt.value.result.requestId, requestId); assert.equal(receipt.value.result.outcome, "NOT_EXECUTED");
      assert.equal(receipt.value.result.reasonCode, "PLAN_VALIDATION_FAILED");
      assert.equal(receipt.value.result.executionNotDispatched, true);
      const replay = await f.route("/api/support/commands/interpret", staff.request, { method: "POST", body: {
        requestId, channel: "text", text,
      } });
      assert.equal(replay.status, 200, replay.text); assert.deepEqual(replay.value, receipt.value);
    }
    assert.ok(seenCatalog.activityNames.includes("Development"));
    assert.equal(f.relayEvents.length, 2); assert.equal(f.timerStore.actives(STAFF).length, 0);
    assert.equal(f.timerStore.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 0);
    assert.equal(f.timerStore.db.prepare("SELECT COUNT(*) AS n FROM support_timer_requests").get().n, 0);
    assert.equal(f.timerStore.db.prepare("SELECT COUNT(*) AS n FROM support_timer_saves").get().n, 0);
    assert.equal(f.timesheets.length, 0); assert.equal(f.taskWrites().length, 0); assert.equal(f.assignmentWrites().length, 0);
  }, { nativeTimer: true, relay: async (_scope, input) => {
    seenCatalog = structuredClone(input.catalog);
    return { action: "START", taskId: OWN_TASK,
      activity: input.text === "invalid-activity" ? "Not in native catalog" : "Development",
      description: input.text === "oversized-description" ? "x".repeat(1001) : "Reviewed work" };
  } });
});

async function retainManualForReload(f, auth, body) {
  let changed = false;
  f.controls.onGet = async url => {
    if (changed || url.pathname !== "/api/resource/Task/" + OWN_TASK) return;
    if (f.timerStore.db.prepare("SELECT state FROM support_timer_saves WHERE state='DISPATCHED'").get()) {
      changed = true;
      f.todos.find(row => row.reference_name === OWN_TASK).status = "Closed";
    }
  };
  const first = await f.route("/api/support/time/manual", auth.request, { method: "POST", body });
  assert.equal(first.status, 409, first.text);
  assert.equal(changed, true);
  f.controls.onGet = null;
  f.todos.find(row => row.reference_name === OWN_TASK).status = "Open";
  const saved = f.timerStore.db.prepare("SELECT * FROM support_timer_saves").get();
  assert.equal(saved.state, "PENDING");
  assert.equal(f.timesheets.length, 0);
  return { ...saved };
}

test("fresh page controller recovers an owner-bound manual PENDING request through the real authenticated route", async () => {
  await withFixture(async f => {
    setNativeRevisionFixtures(f);
    const auth = await f.login(STAFF), body = { ...manualRevisionBody(f), minutes: 89 };
    const before = await retainManualForReload(f, auth, body);
    const binding = { ...f.timerStore.db.prepare("SELECT * FROM support_multi_time_bindings").get() };
    const ui = await realRouteTimerUi(f);
    const state = ui.controller.getState(), retained = state.time.multi.active.find(row => row.requestId === body.requestId);
    assert.equal(state.manualCommand, null);
    assert.equal(retained.canRetryOriginal, true);
    assert.equal(retained.saveState, "PENDING");
    assert.equal(retained.elapsedSeconds, 89 * 60);
    assert.equal(Object.hasOwn(retained, "body"), false);
    assert.equal(Object.hasOwn(retained, "payload_json"), false);
    assert.equal(f.timesheets.length, 0, "A new page/controller must not submit retained work.");
    const otherDraft = { tasks: [{ taskId: OWN_TASK }], activity: "Development",
      description: "A separate unsent draft", minutes: "5", endedAt: "2026-12-02T10:30" };
    ui.controller.setTimeDraft("MANUAL", otherDraft);
    const draft = ui.controller.getState().manualDraft;
    const result = await ui.controller.multiAction("MANUAL", body.requestId, "retry");
    assert.ok(result, ui.controller.getState().error);
    assert.equal(result.verified, true);
    assert.equal(result.id, before.session_id);
    assert.equal(result.requestId, body.requestId);
    assert.equal(result.elapsedSeconds, 89 * 60);
    assert.equal(result.canRetryOriginal, false);
    assert.deepEqual(ui.calls.at(-1).payload, {});
    assert.equal(ui.calls.at(-1).path, "/api/support/time/manual/" + body.requestId + "/retry");
    assert.deepEqual(ui.controller.getState().manualDraft, draft);
    assert.equal(ui.controller.getState().manualCommand, null);
    assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 1);
    const after = f.timerStore.db.prepare("SELECT * FROM support_timer_saves").get();
    assert.equal(after.body_hash, before.body_hash);
    assert.equal(after.body_json, before.body_json);
    assert.deepEqual({ ...f.timerStore.db.prepare("SELECT * FROM support_multi_time_bindings").get() }, binding);
    assert.equal(f.timesheets[0].user, STAFF);
    assert.equal(f.timesheets[0].docstatus, 0);
    assert.ok(f.timesheets[0].time_logs.every(line => line.is_billable === 0));
    const repeated = await f.route("/api/support/time/manual/" + body.requestId + "/retry",
      ui.request, { method: "POST", body: {}, realStream: true });
    assert.equal(repeated.status, 409, repeated.text);
    assert.equal(repeated.value.timer.canRetryOriginal, false);
    assert.equal(f.timesheets.length, 1);
    assert.equal((await queryReport(f, ui.request)).value.totals.seconds, 89 * 60);
  }, { nativeTimer: true, nativeRevisionHistory: true });
});

test("manual recovery route keeps normal authentication, exact ownership and empty-body admission", async () => {
  await withFixture(async f => {
    setNativeRevisionFixtures(f);
    const auth = await f.login(STAFF), body = manualRevisionBody(f);
    const before = await retainManualForReload(f, auth, body);
    const path = "/api/support/time/manual/" + body.requestId + "/retry";
    for (const [name, request, expected] of [
      ["signed out", {}, 401], ["client", (await f.login(CLIENT)).request, 403],
      ["other staff", (await f.login(OTHER)).request, 404], ["admin is not the owner", (await f.login(ADMIN)).request, 404],
    ]) {
      const result = await f.route(path, request, { method: "POST", body: {}, realStream: true });
      assert.equal(result.status, expected, name + ": " + result.text);
      assert.equal(result.value.timer, undefined, "Foreign callers cannot receive retained owner details.");
    }
    for (const injected of [{ erpUser: OTHER }, { requestId: "replacement-request" }, { minutes: 1 },
      { body: { doctype: "Timesheet" } }]) {
      const result = await f.route(path, auth.request, { method: "POST", body: injected, realStream: true });
      assert.equal(result.status, 422, result.text);
    }
    assert.equal((await f.route(path, auth.request)).status, 405);
    const shared = await f.route(path.replace("/manual/", "/shared/"), auth.request, { method: "POST", body: {} });
    assert.equal(shared.status, 422, shared.text);
    f.users[STAFF].enabled = 0;
    const revoked = await f.route(path, auth.request, { method: "POST", body: {} });
    assert.ok([401,403].includes(revoked.status), revoked.text);
    assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 0);
    assert.equal(f.timerStore.db.prepare("SELECT state FROM support_timer_saves").get().state, "PENDING");
    assert.equal(f.timerStore.db.prepare("SELECT body_hash FROM support_timer_saves").get().body_hash, before.body_hash);
  }, { nativeTimer: true, nativeRevisionHistory: true });
});

test("manual recovery refuses native uncertainty and reconciles the original receipt without replay", async () => {
  await withFixture(async f => {
    setNativeRevisionFixtures(f);
    const auth = await f.login(STAFF), body = manualRevisionBody(f);
    f.controls.timesheetMode = "lost";
    const first = await f.route("/api/support/time/manual", auth.request, { method: "POST", body });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.value.saveState, "UNCERTAIN");
    assert.equal(first.value.canRetryOriginal, false);
    const path = "/api/support/time/manual/" + body.requestId;
    const retry = await f.route(path + "/retry", auth.request, { method: "POST", body: {}, realStream: true });
    assert.equal(retry.status, 409, retry.text);
    assert.equal(retry.value.timer.canRetryOriginal, false);
    const fresh = await realRouteTimerUi(f);
    assert.equal(fresh.controller.getState().time.multi.active[0].canRetryOriginal, false);
    assert.equal(await fresh.controller.multiAction("MANUAL", body.requestId, "retry"), null);
    const reconciled = await fresh.controller.multiAction("MANUAL", body.requestId, "reconcile");
    assert.equal(reconciled.verified, true);
    assert.equal(reconciled.id, first.value.id);
    assert.equal(reconciled.requestId, body.requestId);
    assert.equal(f.events.filter(row => row.method === "POST" && row.path === "/api/resource/Timesheet").length, 1);
    assert.equal(f.timesheets.length, 1);
  }, { nativeTimer: true, nativeRevisionHistory: true });
});
