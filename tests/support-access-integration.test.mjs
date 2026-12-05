import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createErpSupportService } from "../server/erp-support.js";
import { createWorkItemRegistry } from "../server/support-work-items.js";
import { createSupportV2Routes } from "../server/support-v2-routes.js";
import { supportWorkspaceAccess, renderSupportDevPulseNavigation, renderSupportMyTasks } from "../src/support-staff-ui.js";

const SITE = "https://support-access-erp.test";
const CLIENT = "client@fixture.test";
const STAFF = "assignee@fixture.test";
const ADMIN = "admin@fixture.test";
const COMPANY = "Fixture Customer A";
const ERP_COMPANY = "Fixture ERP Company";
const IDS = {
  visible: "TASK-VISIBLE-1", completed: "TASK-VISIBLE-2", internal: "TASK-INTERNAL",
  unknown: "TASK-UNKNOWN", other: "TASK-OTHER-CUSTOMER",
  staff: "TASK-STAFF", spoof: "TASK-SPOOF", admin: "TASK-ADMIN",
};
const jsonResponse = (status, data, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json", ...headers },
});
const statusIs = status => error => error.status === status;
const hidden = error => error.status === 404 && error.message === "Task not found.";

async function withFixture(run, config = {}) {
  const { enrollStaff = true, assigneeCheckbox = false } = config;
  const directory = mkdtempSync(join(tmpdir(), "support-access-fixture-"));
  const dbPath = join(directory, "candidate.sqlite");
  const enrollmentPath = join(directory, "enrollments.json");
  const envKeys = [
    "ERPNEXT_SUPPORT_URL", "ERPNEXT_SUPPORT_API_KEY", "ERPNEXT_SUPPORT_API_SECRET",
    "SUPPORT_SESSION_DB", "SUPPORT_ENROLLMENTS_FILE", "SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE",
    "SUPPORT_SESSION_TTL_HOURS",
  ];
  const oldEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  Object.assign(process.env, {
    ERPNEXT_SUPPORT_URL: SITE, ERPNEXT_SUPPORT_API_KEY: "fixture-key",
    ERPNEXT_SUPPORT_API_SECRET: "fixture-secret", SUPPORT_SESSION_DB: dbPath,
    SUPPORT_ENROLLMENTS_FILE: enrollmentPath, SUPPORT_SESSION_TTL_HOURS: "8",
  });
  delete process.env.SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE;
  const manifest = {
    version: 1, erpSite: SITE, reviewId: "fixture-enrollment-v1",
    reviewedBy: "reviewer@fixture.test",
    principals: enrollStaff ? [{ erpUser: STAFF, accountKind: "Staff", enabled: true }] : [],
    ...(assigneeCheckbox ? { assigneeCheckbox: { version: 1, state: "ACTIVE", fieldName: "custom_support_assignee",
      schemaEvidenceSha256: "a".repeat(64), backfillEvidenceSha256: "b".repeat(64) } } : {}),
  };
  writeFileSync(enrollmentPath, JSON.stringify(manifest));
  const users = {
    [CLIENT]: { name: CLIENT, username: "client", full_name: "Fixture Client", email: CLIENT,
      enabled: 1, custom_support_portal_enabled: 1, custom_support_admin: 0, custom_support_customer: COMPANY },
    [STAFF]: { name: STAFF, username: "worker", full_name: "Fixture Assignee", email: STAFF,
      enabled: 1, custom_support_portal_enabled: 1, custom_support_admin: 0, custom_support_customer: "" },
    [ADMIN]: { name: ADMIN, username: "admin", full_name: "Fixture Admin", email: ADMIN,
      enabled: 1, custom_support_portal_enabled: 1, custom_support_admin: 1, custom_support_customer: "" },
    "other@fixture.test": { name: "other@fixture.test", username: "worker-other", full_name: "Other Fixture",
      enabled: 1, custom_support_portal_enabled: 1, custom_support_customer: "Fixture Customer B" },
  };
  if (assigneeCheckbox) {
    Object.values(users).forEach(user => { user.custom_support_assignee = 0; });
    users[STAFF].custom_support_assignee = 1;
    users[STAFF].custom_support_portal_enabled = 0;
  }
  const projects = [
    { name: "PROJECT-A", project_name: "Client A Support", custom_support_customer: COMPANY,
      company: ERP_COMPANY, is_active: "Yes", status: "Open", percent_complete: 99 },
    { name: "PROJECT-B", project_name: "Other Client Project", custom_support_customer: "Fixture Customer B",
      company: ERP_COMPANY, is_active: "Yes", status: "Open", percent_complete: 75 },
    { name: "PROJECT-STAFF", project_name: "Internal Engineering", custom_support_customer: "",
      company: ERP_COMPANY, is_active: "Yes", status: "Open", percent_complete: 83 },
  ];
  const makeTask = (name, project, status, subject, assigned = []) => ({
    name, project, status, subject, description: subject + " details", priority: "Medium",
    modified: "2026-01-01T00:00:00Z", modified_by: ADMIN, _assign: JSON.stringify(assigned),
  });
  const tasks = [
    makeTask(IDS.visible, "PROJECT-A", "Open", "Visible support request", [STAFF]),
    makeTask(IDS.completed, "PROJECT-A", "Completed", "=SUM(1,2)", []),
    makeTask(IDS.internal, "PROJECT-A", "Completed", "Internal confidential planning", [ADMIN]),
    makeTask(IDS.unknown, "PROJECT-A", "Completed", "Unknown private import", []),
    makeTask(IDS.other, "PROJECT-B", "Open", "Other customer confidential request", []),
    makeTask(IDS.staff, "PROJECT-STAFF", "Working", "Exactly assigned engineering", []),
    makeTask(IDS.spoof, "PROJECT-STAFF", "Open", "Misleading assignment identity", [STAFF, "worker"]),
    makeTask(IDS.admin, "PROJECT-STAFF", "Working", "Administrator personal work", []),
  ];
  const todos = [
    { name: "TODO-STAFF", allocated_to: STAFF, reference_type: "Task", reference_name: IDS.staff, status: "Open" },
    { name: "TODO-SHORT-NAME", allocated_to: "worker", reference_type: "Task", reference_name: IDS.spoof, status: "Open" },
    { name: "TODO-CLOSED", allocated_to: STAFF, reference_type: "Task", reference_name: IDS.spoof, status: "Closed" },
    { name: "TODO-OTHER", allocated_to: "other@fixture.test", reference_type: "Task", reference_name: IDS.spoof, status: "Open" },
    { name: "TODO-ADMIN", allocated_to: ADMIN, reference_type: "Task", reference_name: IDS.admin, status: "Open" },
  ];
  const files = {
    "FILE-VISIBLE": { name: "FILE-VISIBLE", file_name: "approved.txt", file_size: 26, is_private: 1,
      attached_to_doctype: "Task", attached_to_name: IDS.visible, file_url: "/private/files/approved.txt" },
    "FILE-OTHER-TASK": { name: "FILE-OTHER-TASK", file_name: "internal-secret.txt", file_size: 21, is_private: 1,
      attached_to_doctype: "Task", attached_to_name: IDS.internal, file_url: "/private/files/internal-secret.txt" },
    "FILE-FOREIGN": { name: "FILE-FOREIGN", file_name: "foreign.txt", is_private: 1,
      attached_to_doctype: "Task", attached_to_name: IDS.visible, file_url: "https://foreign-file.test/secret" },
    "FILE-TRAVERSAL": { name: "FILE-TRAVERSAL", file_name: "escape.txt", is_private: 1,
      attached_to_doctype: "Task", attached_to_name: IDS.visible, file_url: "/private/files/%2e%2e/secret" },
  };
  const bytes = Buffer.from("private attachment fixture");
  const events = [];
  const controls = { userList: null, userDocument: null, activityPage: null, commentWrite: null };
  let createdCount = 0;
  let service;
  let seedDb;
  let registry;
  const matches = (row, filters) => filters.every(([field, operator, value]) =>
    operator === "=" ? row[field] === value : operator === "in" ? value.includes(row[field]) : true);
  const page = (rows, url) => rows.slice(Number(url.searchParams.get("limit_start") || 0),
    Number(url.searchParams.get("limit_start") || 0) + Number(url.searchParams.get("limit_page_length") || 500));
  const syntheticFetch = globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const method = options.method || "GET";
    const filters = JSON.parse(url.searchParams.get("filters") || "[]");
    const body = typeof options.body === "string" && options.headers?.["Content-Type"] === "application/json"
      ? JSON.parse(options.body) : null;
    events.push({ origin: url.origin, path: url.pathname, method, filters, body, headers: options.headers,
      redirect: options.redirect, start: Number(url.searchParams.get("limit_start") || 0),
      limit: Number(url.searchParams.get("limit_page_length") || 500),
      fieldnames: JSON.parse(url.searchParams.get("fieldname") || "[]") });
    assert.equal(url.origin, SITE, "The fixture never permits a real or foreign network request.");
    if (method === "POST" && url.pathname === "/api/resource/Comment" && controls.commentWrite)
      return controls.commentWrite({ url, options, body });
    if (url.pathname === "/api/method/login") {
      const form = new URLSearchParams(String(options.body));
      const principal = form.get("usr");
      if (!users[principal] || form.get("pwd") !== "fixture-password") return jsonResponse(401, { message: "Denied" });
      return jsonResponse(200, { message: "Logged In" }, {
        "set-cookie": "sid=fixture-" + encodeURIComponent(principal) + "; Path=/; HttpOnly",
      });
    }
    if (url.pathname === "/api/method/frappe.auth.get_logged_user") {
      const cookie = String(options.headers?.Cookie || "");
      const match = cookie.match(/sid=fixture-([^;]+)/);
      return jsonResponse(200, { message: match ? decodeURIComponent(match[1]) :
        options.headers?.Authorization === "token fixture-key:fixture-secret" ? ADMIN : "Guest" });
    }
    if (url.pathname === "/api/method/frappe.client.get_value") {
      assert.ok(options.headers?.Cookie, "the Administrator fallback uses only its own password-authenticated session");
      const selected = JSON.parse(url.searchParams.get("filters") || "{}");
      const fields = JSON.parse(url.searchParams.get("fieldname") || "[]");
      assert.deepEqual(selected, { name: "Administrator" });
      const document = users.Administrator;
      return jsonResponse(200, { message: Object.fromEntries(fields.filter(field =>
        Object.hasOwn(document, field)).map(field => [field, document[field]])) });
    }
    if (url.pathname.startsWith("/api/resource/User/")) {
      const principal = decodeURIComponent(url.pathname.slice("/api/resource/User/".length));
      const intercepted = await controls.userDocument?.({ principal, document: users[principal], url, options });
      if (intercepted !== undefined) return intercepted;
      return users[principal] ? jsonResponse(200, { data: users[principal] }) : jsonResponse(404, {});
    }
    if (url.pathname === "/api/resource/User") {
      const intercepted = await controls.userList?.({ filters, url });
      if (intercepted !== undefined) return intercepted;
      return jsonResponse(200, { data: page(Object.values(users).filter(row => matches(row, filters)), url) });
    }
    if (url.pathname === "/api/resource/Project") {
      return jsonResponse(200, { data: page(projects.filter(row => matches(row, filters)), url) });
    }
    if (url.pathname.startsWith("/api/resource/Project/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/resource/Project/".length));
      const project = projects.find(row => row.name === id);
      return project ? jsonResponse(200, { data: project }) : jsonResponse(404, {});
    }
    if (url.pathname === "/api/resource/Company/" + encodeURIComponent(ERP_COMPANY)) {
      return jsonResponse(200, { data: { name: ERP_COMPANY } });
    }
    if (url.pathname === "/api/resource/ToDo") {
      // Include irrelevant/misleading rows to require exact server-side post-validation.
      return jsonResponse(200, { data: page(todos, url) });
    }
    if (url.pathname === "/api/resource/Task" && method === "GET") {
      // Service must reject rows outside its current scope even if upstream returns extras.
      return jsonResponse(200, { data: page(tasks, url) });
    }
    if (url.pathname === "/api/resource/Task" && method === "POST") {
      const created = { ...makeTask("TASK-CREATED-" + (++createdCount), body.project, body.status, body.subject),
        description: body.description, priority: body.priority };
      tasks.push(created);
      return jsonResponse(200, { data: created });
    }
    if (url.pathname.startsWith("/api/resource/Task/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/resource/Task/".length));
      const task = tasks.find(row => row.name === id);
      return task ? jsonResponse(200, { data: task }) : jsonResponse(404, {});
    }
    if (["/api/resource/Comment", "/api/resource/Communication"].includes(url.pathname) && method === "GET") {
      const type = url.pathname.split("/").at(-1);
      const intercepted = await controls.activityPage?.({ type, url, filters });
      if (intercepted) return intercepted;
      return jsonResponse(200, { data: type === "Comment" ? [{ name: "COMMENT-1", comment_type: "Comment",
        content: "Existing authorized conversation", comment_by: "Fixture operator",
        creation: "2026-01-01T00:00:00Z", reference_doctype: "Task",
        reference_name: filters.find(filter => filter[0] === "reference_name")?.[2] }] : [] });
    }
    if (url.pathname === "/api/resource/Comment" && method === "POST") {
      return jsonResponse(200, { data: { name: "COMMENT-REPLY", ...body, creation: "2026-01-02T00:00:00Z" } });
    }
    if (url.pathname === "/api/resource/Notification%20Log" && method === "POST") {
      return jsonResponse(200, { data: { name: "NOTICE-1", ...body } });
    }
    if (url.pathname === "/api/resource/File") {
      return jsonResponse(200, { data: page([files["FILE-VISIBLE"], files["FILE-OTHER-TASK"]], url) });
    }
    if (url.pathname.startsWith("/api/resource/File/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/resource/File/".length));
      return files[id] ? jsonResponse(200, { data: files[id] }) : jsonResponse(404, {});
    }
    if (url.pathname === "/private/files/approved.txt") {
      return new Response(bytes, { status: 200, headers: { "content-type": "text/plain", "content-length": String(bytes.length) } });
    }
    if (url.pathname === "/private/files/intake-fixture.txt" && files["FILE-NEW"]) {
      return new Response(files["FILE-NEW"].syntheticBytes, { status: 200 });
    }
    if (url.pathname === "/api/method/upload_file") {
      const taskId = options.body.get("docname");
      assert.equal(options.body.get("is_private"), "1");
      assert.equal(registry.get(taskId)?.origin, "CLIENT_TICKET", "Origin must be recorded before upload.");
      const file = options.body.get("file");
      files["FILE-NEW"] = { name: "FILE-NEW", file_name: file.name, file_size: file.size, owner: ADMIN, is_private: 1,
        attached_to_doctype: "Task", attached_to_name: taskId, file_url: "/private/files/intake-fixture.txt",
        syntheticBytes: Buffer.from(await file.arrayBuffer()) };
      return jsonResponse(200, { message: { name: "FILE-NEW", attached_to_name: taskId } });
    }
    throw new Error("Unmocked fixture request: " + method + " " + url.pathname);
  };
  // Explicitly admit only intercepted fixture mutations. This does not supply
  // a runtime grant to the application or allow a request to reach real ERP.
  const assertSyntheticMutationAdmission = event => {
    assert.equal(process.env.ERPNEXT_SUPPORT_URL, SITE);
    assert.equal(new URL(SITE).hostname, "support-access-erp.test");
    assert.equal(globalThis.fetch, syntheticFetch);
    assert.equal(event.method, "POST");
    assert.ok(["/api/resource/Task", "/api/resource/Comment", "/api/resource/Notification%20Log",
      "/api/method/upload_file"].includes(event.path), "Only this fixture's intercepted writes are admitted.");
    if (event.path === "/api/resource/Task") {
      assert.ok(projects.some(project => project.name === event.body.project));
    } else if (event.path === "/api/resource/Comment") {
      assert.equal(event.body.reference_doctype, "Task");
      assert.ok(tasks.some(task => task.name === event.body.reference_name));
      assert.ok(Object.hasOwn(users, event.body.comment_email));
    } else if (event.path === "/api/resource/Notification%20Log") {
      assert.equal(event.body.document_type, "Task");
      assert.ok(tasks.some(task => task.name === event.body.document_name));
      assert.ok(Object.hasOwn(users, event.body.for_user));
      assert.ok(Object.hasOwn(users, event.body.from_user));
    } else {
      assert.equal(event.body.doctype, "Task");
      assert.equal(event.body.is_private, "1");
      assert.ok(tasks.some(task => task.name === event.body.docname));
    }
  };
  try {
    service = createErpSupportService({ rootDir: directory,
      assertNativeMutationAdmission: Object.hasOwn(config, "assertNativeMutationAdmission")
        ? config.assertNativeMutationAdmission : assertSyntheticMutationAdmission });
    seedDb = new DatabaseSync(dbPath);
    registry = createWorkItemRegistry({ db: seedDb, erpSite: SITE });
    registry.importReviewedLegacy([
      { erpTaskId: IDS.visible }, { erpTaskId: IDS.completed }, { erpTaskId: IDS.other },
    ], { reviewId: "fixture-client-baseline", reviewedBy: "reviewer@fixture.test" });
    registry.record({ erpTaskId: IDS.internal, origin: "INTERNAL" }, {
      actor: "operator@fixture.test", reason: "Synthetic Internal task fixture",
    });
    const login = async principal => {
      const identity = await service.login(principal, "fixture-password");
      return { identity, request: { method: "GET", headers: { authorization: "Bearer " + identity.sessionToken } } };
    };
    const routes = createSupportV2Routes({ service, sendJson(response, status, value) {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    } });
    const route = async (path, request) => {
      const response = {
        status: null, headers: {}, bytes: Buffer.alloc(0),
        writeHead(status, headers) { this.status = status; this.headers = headers; },
        end(value) { this.bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? "")); },
      };
      const handled = await routes(request, response, new URL(path, "http://fixture-local.test"));
      return { ...response, handled, text: response.bytes.toString() };
    };
    await run({ service, registry, seedDb, dbPath, directory, manifest, enrollmentPath, users, projects,
      tasks, todos, files, bytes, events, controls, login, route });
  } finally {
    service?.close();
    seedDb?.close();
    globalThis.fetch = oldFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

test("access writes remain closed without explicit runtime admission while Client reads still work", async () => {
  for (const assertNativeMutationAdmission of [null, undefined]) {
    await withFixture(async ({ service, login, events, tasks, registry }) => {
      const { request: client } = await login(CLIENT);
      const { request: admin } = await login(ADMIN);
      assert.equal((await service.getTask(client, IDS.visible)).task.id, IDS.visible);
      const initialCount = tasks.length;
      await assert.rejects(service.addTaskReply(client, IDS.visible, { message: "Unadmitted fixture reply" }),
        { status: 503, code: "SUPPORT_NATIVE_RUNTIME_REQUIRED" });
      const notification = await service.notifyTaskAssignees(admin, IDS.visible, { message: "Unadmitted fixture notice" });
      assert.deepEqual(notification, { success: false, notified: 0, failed: 1, recipients: [] });
      await assert.rejects(service.createTask(client, {
        requestId: "5a417d9c-bd70-43b8-b329-9b5fe3e25320", projectId: "PROJECT-A",
        subject: "Unadmitted fixture intake", message: "Must never reach the intercepted ERP write",
      }), error => error.status === 503 && error.intake?.state === "PENDING_SYNC" && error.intake?.taskId === null);
      assert.equal(tasks.length, initialCount);
      assert.equal(registry.get("TASK-CREATED-1"), null);
      assert.equal(events.some(event => event.method === "POST" && event.path !== "/api/method/login"), false);
    }, { assertNativeMutationAdmission });
  }
});

test("Client overview, counts, project progress, search and CSV include only reviewed visible tasks", async () => {
  await withFixture(async ({ service, login }) => {
    const { request, identity } = await login(CLIENT);
    assert.equal(identity.accountKind, "Client");
    const result = await service.overview(request);
    assert.deepEqual(result.tasks.map(task => task.id).sort(), [IDS.visible, IDS.completed].sort());
    assert.equal(result.summary.totalTasks, 2);
    assert.equal(result.summary.activeTasks, 1);
    assert.equal(result.summary.completedTasks, 1);
    assert.equal(result.summary.blockedItems, 0);
    assert.equal(result.tickets.length, 1);
    assert.equal(result.companies[0].totalTasks, 2);
    assert.equal(result.projects[0].totalTasks, 2);
    assert.equal(result.projects[0].progress, 50, "ERP's aggregate percent_complete includes private tasks.");
    assert.equal(result.projects[0].id, "PROJECT-A");
    assert.equal(result.tasks.every(task => task.isClientIntake === false), true);
    assert.deepEqual(await service.taskList(request, { query: "Internal confidential" }), { tasks: [], total: 0 });
    assert.equal((await service.taskList(request, { query: "Visible support" })).total, 1);
    const csv = await service.exportTasks(request);
    assert.match(csv.content, /TASK-VISIBLE-1/);
    assert.match(csv.content, /TASK-VISIBLE-2/);
    assert.match(csv.content, /'=SUM\(1,2\)/, "CSV formula-looking titles are neutralized.");
    for (const id of [IDS.internal, IDS.unknown, IDS.other]) assert.equal(csv.content.includes(id), false);
    assert.equal((await service.getTask(request, IDS.visible)).task.id, IDS.visible);
    assert.equal((await service.getTaskActivity(request, IDS.visible)).activity.length, 1);
    const reply = await service.addTaskReply(request, IDS.visible, { message: "Approved <fixture> reply" });
    assert.equal(reply.success, true);
    assert.match(reply.reply.content, /&lt;fixture&gt;/);
  });
});

test("Internal and unmapped direct task/activity/reply/file requests deny before task content or writes", async () => {
  await withFixture(async ({ service, login, events }) => {
    const { request } = await login(CLIENT);
    for (const taskId of [IDS.internal, IDS.unknown]) {
      for (const operation of [
        () => service.getTask(request, taskId),
        () => service.getTaskActivity(request, taskId),
        () => service.addTaskReply(request, taskId, { message: "Must not be written" }),
        () => service.getTaskAttachments(request, taskId),
        () => service.downloadAttachment(request, taskId, "FILE-OTHER-TASK"),
      ]) {
        const start = events.length;
        await assert.rejects(operation, hidden);
        const effect = events.slice(start);
        assert.equal(effect.some(event => event.method !== "GET"), false);
        assert.equal(effect.some(event => /\/api\/resource\/(Task|File|Comment|Communication)/.test(event.path)), false);
        assert.equal(effect.some(event => event.path.includes("/files/")), false);
      }
    }
  });
});

test("a visible mapping cannot expose another customer's direct activity, reply or attachments", async () => {
  await withFixture(async ({ service, login, events }) => {
    const { request } = await login(CLIENT);
    for (const operation of [
      () => service.getTask(request, IDS.other),
      () => service.getTaskActivity(request, IDS.other),
      () => service.addTaskReply(request, IDS.other, { message: "Must not cross customers" }),
      () => service.getTaskAttachments(request, IDS.other),
    ]) {
      const start = events.length;
      await assert.rejects(operation, hidden);
      assert.equal(events.slice(start).some(event => event.method === "POST"), false);
      assert.equal(events.slice(start).some(event => /\/api\/resource\/(File|Comment|Communication)/.test(event.path)), false);
    }
  });
});

test("Client attachment list and content proxy enforce task ownership, same origin and safe paths", async () => {
  await withFixture(async ({ service, login, events, bytes }) => {
    const { request } = await login(CLIENT);
    const list = await service.getTaskAttachments(request, IDS.visible);
    assert.deepEqual(list.attachments.map(file => file.id), ["FILE-VISIBLE"]);
    assert.equal(JSON.stringify(list).includes("internal-secret"), false);
    assert.equal(JSON.stringify(list).includes("/private/files/"), false);
    const file = await service.downloadAttachment(request, IDS.visible, "FILE-VISIBLE");
    assert.deepEqual(file.bytes, bytes);
    assert.equal(file.contentType, "application/octet-stream");
    assert.equal(file.fileName, "approved.txt");
    const fetch = events.find(event => event.path === "/private/files/approved.txt");
    assert.equal(fetch.redirect, "error");
    assert.equal(fetch.headers.Authorization, "token fixture-key:fixture-secret");
    for (const id of ["FILE-OTHER-TASK", "FILE-FOREIGN", "FILE-TRAVERSAL"]) {
      const start = events.length;
      await assert.rejects(() => service.downloadAttachment(request, IDS.visible, id), hidden);
      assert.equal(events.slice(start).some(event => event.path.includes("/files/") || event.origin !== SITE), false);
    }
  });
});

test("Assignee access uses exact native ToDo identity; username and _assign matches do not grant access", async () => {
  await withFixture(async ({ service, login, events }) => {
    const { request, identity } = await login(STAFF);
    assert.equal(identity.accountKind, "Staff");
    assert.equal(identity.roles.includes("Assignee"), true);
    assert.equal(identity.roles.includes("Admin"), false);
    const own = await service.myTasks(request);
    assert.deepEqual(own.tasks.map(task => task.id), [IDS.staff]);
    assert.equal(own.projects[0].title, "Internal Engineering");
    assert.deepEqual((await service.overview(request)).tasks.map(task => task.id), [IDS.staff]);
    const todoCall = events.find(event => event.path === "/api/resource/ToDo");
    assert.deepEqual(todoCall.filters[0], ["allocated_to", "=", STAFF]);
    assert.equal((await service.getTask(request, IDS.staff)).task.id, IDS.staff);
    const before = events.length;
    await assert.rejects(() => service.getTask(request, IDS.spoof), hidden);
    await assert.rejects(() => service.notifyTaskAssignees(request, IDS.staff, { message: "Not allowed" }), statusIs(403));
    assert.equal(events.slice(before).some(event => event.method === "POST"), false);
    assert.equal(events.slice(before).some(event => event.path === "/api/resource/Task/" + IDS.spoof), false);
    const { request: client } = await login(CLIENT);
    await assert.rejects(() => service.myTasks(client), statusIs(403));
  });
});

test("Admin inherits personal assigned work and loses Admin actions immediately after revocation", async () => {
  await withFixture(async ({ service, login, users, events }) => {
    const { request, identity } = await login(ADMIN);
    assert.equal(identity.roles.includes("Admin"), true);
    assert.equal(identity.roles.includes("Assignee"), true);
    assert.deepEqual((await service.myTasks(request)).tasks.map(task => task.id), [IDS.admin]);
    const notified = await service.notifyTaskAssignees(request, IDS.visible, { message: "Synthetic fixture instructions" });
    assert.equal(notified.success, true);
    assert.equal(notified.notified, 1);
    users[ADMIN].custom_support_admin = 0;
    const current = await service.requireSession(request);
    assert.equal(current.accountKind, "Staff");
    assert.equal(current.isSupportAdmin, false);
    assert.deepEqual(current.roles, ["Assignee"]);
    assert.deepEqual((await service.myTasks(request)).tasks.map(task => task.id), [IDS.admin]);
    const before = events.length;
    await assert.rejects(() => service.notifyTaskAssignees(request, IDS.visible, { message: "Stale Admin action" }), statusIs(403));
    assert.equal(events.slice(before).some(event => event.method === "POST"), false);
  });
});

test("disabled ERP user and removed reviewed Staff enrollment are revoked on the next request", async () => {
  await withFixture(async ({ service, login, users, events, manifest, enrollmentPath }) => {
    const { request: client } = await login(CLIENT);
    users[CLIENT].enabled = 0;
    let before = events.length;
    await assert.rejects(() => service.overview(client), statusIs(403));
    assert.equal(events.slice(before).some(event => event.path === "/api/resource/Task"), false);
    const { request: staff } = await login(STAFF);
    writeFileSync(enrollmentPath, JSON.stringify({ ...manifest, reviewId: "fixture-enrollment-v2", principals: [] }));
    before = events.length;
    await assert.rejects(() => service.myTasks(staff), statusIs(403));
    assert.equal(events.slice(before).some(event => event.path === "/api/resource/ToDo"), false);
  });
});

test("missing customer does not turn an unprovisioned ERP user into an Assignee", async () => {
  await withFixture(async ({ service }) => {
    await assert.rejects(() => service.login(STAFF, "fixture-password"), statusIs(403));
  }, { enrollStaff: false });
});

test("Client intake ignores role/origin claims, records visible Client origin, and preserves private uploads", async () => {
  await withFixture(async ({ service, registry, login, events }) => {
    const { request } = await login(CLIENT);
    const created = await service.createTask(request, {
      requestId: "5f43e192-b242-4331-b3fe-b6ef0dd6a3f5",
      subject: "New Client request", message: "Authorized fixture details", projectId: "PROJECT-A",
      origin: "INTERNAL", customerVisible: false, accountKind: "Staff", roles: ["Admin"],
      attachments: [{ fileName: "fixture.txt", contentType: "text/plain",
        contentBase64: Buffer.from("fixture attachment").toString("base64") }],
    });
    assert.equal(created.success, true);
    assert.equal(created.attachmentCount, 1);
    assert.deepEqual(created.attachmentErrors, []);
    const record = registry.get(created.task.id);
    assert.equal(record.origin, "CLIENT_TICKET");
    assert.equal(record.customerVisible, true);
    assert.ok(record.originatingSupportTicket, "Accepted W06 intake now has an actual durable local SupportTicket.");
    const write = events.find(event => event.path === "/api/resource/Task" && event.method === "POST");
    assert.equal(Object.hasOwn(write.body, "origin"), false);
    assert.equal(Object.hasOwn(write.body, "roles"), false);
    assert.equal(write.body.project, "PROJECT-A");
    assert.equal((await service.overview(request)).tasks.some(task => task.id === created.task.id && task.isClientIntake), true);
    const before = events.length;
    await assert.rejects(() => service.createTask(request, {
      requestId: "b6bf1c1f-f9e4-46d5-a553-e5d745a25f8c",
      subject: "Wrong customer", message: "Denied", projectId: "PROJECT-B",
    }), statusIs(403));
    assert.equal(events.slice(before).some(event => event.method === "POST"), false);
  });
});

test("read routes deliver private exports/files and preserve direct privacy denials", async () => {
  await withFixture(async ({ route, login, bytes }) => {
    const { request } = await login(CLIENT);
    const listing = await route("/api/support/tasks", request);
    assert.equal(listing.status, 200);
    assert.equal(JSON.parse(listing.text).total, 2);
    const filtered = await route("/api/support/tasks?q=Internal", request);
    assert.equal(JSON.parse(filtered.text).total, 0);
    const csv = await route("/api/support/tasks/export", request);
    assert.equal(csv.status, 200);
    assert.equal(csv.headers["cache-control"], "private, no-store");
    assert.equal(csv.headers["x-content-type-options"], "nosniff");
    assert.equal(csv.text.includes(IDS.internal), false);
    const file = await route("/api/support/tasks/" + IDS.visible + "/attachments/FILE-VISIBLE/content", request);
    assert.equal(file.status, 200);
    assert.deepEqual(file.bytes, bytes);
    assert.equal(file.headers["content-type"], "application/octet-stream");
    assert.equal(file.headers["content-security-policy"], "sandbox");
    assert.equal(file.headers["cache-control"], "private, no-store");
    assert.match(file.headers["content-disposition"], /approved.txt/);
    const denied = await route("/api/support/tasks/" + IDS.internal + "/attachments/FILE-OTHER-TASK/content", request);
    assert.equal(denied.status, 404);
    assert.deepEqual(JSON.parse(denied.text), { error: "Task not found." });
    const staff = await route("/api/support/my-tasks", request);
    assert.equal(staff.status, 403);
  });
});

test("unauthenticated, wrong-site and invalid route requests cannot reach ERP task data", async () => {
  await withFixture(async ({ service, route, login, seedDb, events }) => {
    const before = events.length;
    assert.equal((await route("/api/support/tasks", { method: "GET", headers: {} })).status, 401);
    assert.equal(events.length, before);
    const { request } = await login(CLIENT);
    const badMethod = await route("/api/support/tasks", { ...request, method: "POST" });
    assert.equal(badMethod.status, 405);
    assert.equal((await route("/api/support/tasks/%ZZ", request)).status, 400);
    seedDb.prepare("UPDATE erp_support_sessions SET erp_site=? WHERE erp_user=?").run("https://different-site.test", CLIENT);
    const afterLogin = events.length;
    await assert.rejects(() => service.overview(request), statusIs(401));
    assert.equal(events.length, afterLogin);
  });
});

test("checked Assignee login opens DevPulse and returns only exact native assigned tasks", async () => {
  await withFixture(async ({ service, login, events }) => {
    const { identity, request } = await login(STAFF);
    assert.deepEqual(identity.roles, ["Assignee"]);
    assert.equal(identity.clientCode, "STAFF");
    const access = supportWorkspaceAccess(identity);
    assert.equal(access.defaultTab, "dashboard");
    assert.equal(access.tabs.includes("task-reports"), true);
    assert.equal(access.canRecordTime, true);
    const navigation = renderSupportDevPulseNavigation({ access, expanded: true });
    assert.match(navigation, /data-support-devpulse-nav open/);
    assert.match(navigation, />DevPulse<\/span>/);
    const visibleTabs = [...navigation.matchAll(/<button\b([^>]*)>/g)].filter(([, attributes]) =>
      !/(?:^|\s)hidden(?:\s|$)/.test(attributes)).map(([, attributes]) =>
      attributes.match(/data-support-tab="([^"]+)"/)?.[1]);
    assert.deepEqual(visibleTabs, ["my-tasks", "internal-task", "time", "reports", "assistant", "install"]);
    const overview = await service.overview(request);
    assert.deepEqual(overview.tasks.map(task => task.id), [IDS.staff]);
    assert.deepEqual((await service.myTasks(request)).tasks.map(task => task.id), [IDS.staff]);
    const before = events.length;
    await assert.rejects(() => service.getTask(request, IDS.spoof), hidden);
    await assert.rejects(() => service.getAssignmentOptions(request), statusIs(403));
    assert.equal(events.slice(before).some(event => event.method !== "GET"), false);
  }, { assigneeCheckbox: true, enrollStaff: false });
});

test("Admin assignment and team-report choices include checkbox-only Assignees and exclude Clients", async () => {
  await withFixture(async ({ service, login, events }) => {
    const { request } = await login(ADMIN);
    const assigned = await service.getAssignmentOptions(request);
    assert.equal(assigned.complete, true);
    assert.deepEqual(assigned.assignees.map(user => user.erpUser).sort(), [ADMIN, STAFF].sort());
    const report = await service.getReportOptions(request);
    assert.deepEqual(report.users.map(user => user.erpUser).sort(), [ADMIN, STAFF].sort());
    assert.ok(events.some(event => event.path === "/api/resource/User" &&
      event.filters.some(filter => filter[0] === "custom_support_assignee" && filter[2] === 1)));
  }, { assigneeCheckbox: true, enrollStaff: false });
});

test("unchecked Assignee revokes an existing session before task or timer access", async () => {
  await withFixture(async ({ service, login, users, events }) => {
    const { request } = await login(STAFF);
    users[STAFF].custom_support_assignee = 0;
    const before = events.length;
    await assert.rejects(() => service.myTasks(request), statusIs(403));
    await assert.rejects(() => service.getTask(request, IDS.staff), statusIs(403));
    await assert.rejects(() => service.getTimeState(request), statusIs(403));
    assert.equal(events.slice(before).some(event =>
      event.path === "/api/resource/ToDo" || event.path.startsWith("/api/resource/Task")), false);
    assert.equal(events.slice(before).some(event => event.method !== "GET"), false);
    const { request: client } = await login(CLIENT);
    assert.equal((await service.getTask(client, IDS.visible)).task.id, IDS.visible);
  }, { assigneeCheckbox: true });
});

test("checkbox-only Assignee without assignments gets an empty My Tasks list", async () => {
  await withFixture(async ({ service, login, todos }) => {
    for (let i = todos.length - 1; i >= 0; i--) if (todos[i].allocated_to === STAFF) todos.splice(i, 1);
    const { request, identity } = await login(STAFF);
    const own = await service.myTasks(request);
    assert.deepEqual(own.tasks, []);
    assert.equal(own.summary.totalTasks, 0);
    const rendered = renderSupportMyTasks(own, { name: identity.name });
    assert.match(rendered, /No tasks are currently/);
    assert.doesNotMatch(rendered, /TASK-ADMIN|TASK-OTHER-CUSTOMER|TASK-SPOOF/);
  }, { assigneeCheckbox: true, enrollStaff: false });
});

test("an incomplete Assignee directory response never becomes a complete empty eligible list", async () => {
  await withFixture(async ({ service, login, controls }) => {
    const { request } = await login(ADMIN);
    for (const response of [
      jsonResponse(200, { data: null }),
      jsonResponse(200, { data: [{ name: STAFF, enabled: 1 }] }),
      jsonResponse(200, { data: [{ name: STAFF, enabled: 1, custom_support_assignee: 1 },
        { name: STAFF, enabled: 1, custom_support_assignee: 1 }] }),
    ]) {
      controls.userList = ({ filters }) => filters.some(filter => filter[0] === "custom_support_assignee")
        ? response.clone() : undefined;
      await assert.rejects(() => service.getAssignmentOptions(request), statusIs(503));
    }
    controls.userList = null;
    controls.userDocument = ({ principal, document }) => {
      if (principal !== STAFF) return undefined;
      const copy = { ...document }; delete copy.custom_support_assignee;
      return jsonResponse(200, { data: copy });
    };
    await assert.rejects(() => service.getAssignmentOptions(request), statusIs(503));
  }, { assigneeCheckbox: true, enrollStaff: false });
});

test("a policy change during the fresh User read cannot mix old mode with new enrollment", async () => {
  await withFixture(async ({ service, login, controls, manifest, enrollmentPath }) => {
    const { request } = await login(STAFF);
    controls.userDocument = ({ principal }) => {
      if (principal === STAFF) writeFileSync(enrollmentPath,
        JSON.stringify({ ...manifest, reviewId: "policy-changed-during-read" }));
      return undefined;
    };
    await assert.rejects(() => service.myTasks(request), statusIs(503));
  }, { assigneeCheckbox: true, enrollStaff: false });
});

test("active-mode built-in Administrator fallback includes the canonical unchecked Assignee field", async () => {
  await withFixture(async ({ service, login, users, controls, events }) => {
    users.Administrator = { ...users[ADMIN], name: "Administrator", username: "Administrator" };
    controls.userDocument = ({ principal }) => principal === "Administrator"
      ? jsonResponse(403, { message: "Synthetic direct User read denied" }) : undefined;
    const { identity, request } = await login("Administrator");
    assert.deepEqual(identity.roles, ["Admin", "Assignee"]);
    assert.deepEqual((await service.requireSession(request)).roles, ["Admin", "Assignee"]);
    const fallback = events.filter(event => event.path === "/api/method/frappe.client.get_value");
    assert.ok(fallback.length >= 2);
    assert.ok(fallback.every(event => event.fieldnames.includes("custom_support_assignee")));
  }, { assigneeCheckbox: true, enrollStaff: false });
});

test("legacy ERP Staff choices do not query the absent Assignee checkbox", async () => {
  await withFixture(async ({ service, login, controls, events }) => {
    controls.userList = ({ filters }) => {
      assert.equal(filters.some(filter => filter[0] === "custom_support_assignee"), false);
      return undefined;
    };
    const { request } = await login(ADMIN);
    assert.deepEqual((await service.getAssignmentOptions(request)).assignees.map(user => user.erpUser).sort(),
      [ADMIN, STAFF].sort());
    assert.equal(events.some(event => event.fieldnames.includes("custom_support_assignee")), false);
  });
});


test("conversation reads every Comment and Communication page, including replies beyond the former 500-row limits", async () => {
  await withFixture(async ({ service, login, controls, events }) => {
    const { request } = await login(CLIENT);
    const rows = Object.fromEntries(["Comment", "Communication"].map(type => [type,
      Array.from({ length: 501 }, (_, index) => ({ name: type + "-" + String(index).padStart(4, "0"),
        reference_doctype: "Task", reference_name: IDS.visible, content: type + " message " + index,
        comment_type: "Comment", communication_medium: "Email", sender: "sender@fixture.test",
        creation: new Date(Date.UTC(2026, 0, 1) + index * 2000 + (type === "Communication" ? 1000 : 0)).toISOString(),
        communication_date: new Date(Date.UTC(2026, 0, 1) + index * 2000 + 1000).toISOString() }))]));
    controls.activityPage = ({ type, url }) => {
      assert.equal(url.searchParams.get("order_by"), "name asc");
      const start = Number(url.searchParams.get("limit_start"));
      return jsonResponse(200, { data: rows[type].slice(start, start + 500) });
    };
    const result = await service.getTaskActivity(request, IDS.visible);
    assert.equal(result.activity.length, 1002);
    assert.equal(new Set(result.activity.map(item => item.id)).size, 1002);
    assert.equal(result.activity.at(-1).content, "Communication message 500");
    for (const type of ["Comment", "Communication"]) {
      assert.deepEqual(events.filter(event => event.path === "/api/resource/" + type).map(event => event.start), [0, 500]);
    }
    assert.ok(result.activity.every((item, index) => !index || Date.parse(item.date) >= Date.parse(result.activity[index - 1].date)));
  });
});

test("conversation rejects incomplete, repeated or foreign pages instead of returning a partial thread", async () => {
  for (const mode of ["malformed", "repeated", "foreign", "failed"]) {
    await withFixture(async ({ service, login, controls }) => {
      const { request } = await login(CLIENT);
      const rows = Array.from({ length: 500 }, (_, index) => ({ name: "COMMENT-" + index,
        reference_doctype: "Task", reference_name: IDS.visible, content: "Authorized history",
        creation: "2026-01-01T00:00:00Z" }));
      controls.activityPage = ({ type, url }) => {
        if (type === "Communication") return jsonResponse(200, { data: [] });
        const start = Number(url.searchParams.get("limit_start"));
        if (!start) return jsonResponse(200, { data: rows });
        if (mode === "failed") return jsonResponse(500, { message: "Synthetic later-page outage" });
        return jsonResponse(200, { data: mode === "malformed" ? {} : mode === "repeated" ? rows :
          [{ ...rows[0], name: "FOREIGN-COMMENT", reference_name: IDS.other }] });
      };
      await assert.rejects(service.getTaskActivity(request, IDS.visible), error => error.status >= 500);
    });
  }
});


test("native business errors expose fixed public text while preserving only private exact exception classification", async () => {
  await withFixture(async ({ service, login, controls }) => {
    const { request } = await login(CLIENT);
    const privateText = "SELECT password FROM tabUser /srv/private/token secret-fixture-value";
    for (const status of [400, 401, 403, 404, 409, 417, 429, 500, 503]) {
      controls.activityPage = ({ type }) => type === "Comment"
        ? jsonResponse(status, { message: privateText, exception: privateText, _server_messages: privateText,
          exc_type: "TimestampMismatchError", exc: privateText }) : jsonResponse(200, { data: [] });
      let captured;
      await assert.rejects(service.getTaskActivity(request, IDS.visible), error => {
        captured = error;
        assert.equal(error.status, status);
        assert.equal(error.upstreamExceptionType, "TimestampMismatchError");
        assert.equal(Object.getOwnPropertyDescriptor(error, "upstreamExceptionType").enumerable, false);
        assert.doesNotMatch(error.message + JSON.stringify(error), /SELECT|password|private|secret-fixture|TimestampMismatchError/);
        return true;
      });
      let publicResult;
      const boundary = createSupportV2Routes({ service: { enabled: true, myTasks: async () => { throw captured; } },
        sendJson: (_response, code, body) => { publicResult = { code, body }; } });
      await boundary({ method: "GET", headers: {} }, {}, new URL("https://support.fixture.test/api/support/my-tasks"));
      assert.equal(publicResult.code, status);
      assert.deepEqual(Object.keys(publicResult.body), ["error"]);
      assert.doesNotMatch(JSON.stringify(publicResult), /SELECT|password|private|secret-fixture|TimestampMismatchError/);
    }
  });
});

test("upstream exception classification is bounded canonical machine data, never the raw diagnostic", async () => {
  await withFixture(async ({ service, login, controls }) => {
    const { request } = await login(CLIENT);
    for (const type of ["TimestampMismatchError\n", "frappe.TimestampMismatchError", "bad type", "A".repeat(81),
      { message: "private" }, null]) {
      controls.activityPage = ({ type: doctype }) => doctype === "Comment"
        ? jsonResponse(417, { message: "secret-diagnostic", exc_type: type }) : jsonResponse(200, { data: [] });
      await assert.rejects(service.getTaskActivity(request, IDS.visible), error => {
        assert.equal(error.status, 417);
        assert.equal(Object.hasOwn(error, "upstreamExceptionType"), false);
        assert.doesNotMatch(error.message, /secret-diagnostic/);
        return true;
      });
    }
    controls.activityPage = ({ type }) => type === "Comment"
      ? new Response("<html>private upstream exception</html>", { status: 417 }) : jsonResponse(200, { data: [] });
    await assert.rejects(service.getTaskActivity(request, IDS.visible), error =>
      error.status === 417 && !error.message.includes("private") && !Object.hasOwn(error, "upstreamExceptionType"));
  });
});

test("a native reply validation error is sanitized and never automatically re-dispatched", async () => {
  await withFixture(async ({ service, login, controls, events }) => {
    const { request } = await login(CLIENT);
    controls.commentWrite = () => jsonResponse(417, { exc_type: "ValidationError",
      message: "private SQL credential fixture", exception: "private stack fixture" });
    await assert.rejects(service.addTaskReply(request, IDS.visible, { message: "Authorized synthetic reply" }), error => {
      assert.equal(error.status, 417);
      assert.equal(error.upstreamExceptionType, "ValidationError");
      assert.doesNotMatch(error.message, /private|SQL|credential|stack/);
      return true;
    });
    assert.equal(events.filter(event => event.method === "POST" && event.path === "/api/resource/Comment").length, 1);
  });
});
