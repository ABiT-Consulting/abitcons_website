import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { randomUUID, createHash, createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createErpSupportService } from "../server/erp-support.js";
import { createConfiguredSupportMessaging } from "../server/support-messaging-config.js";
import { createWorkItemRegistry } from "../server/support-work-items.js";
import { createApplicationRegistry } from "../server/support-applications.js";
import { createSupportV2Routes } from "../server/support-v2-routes.js";
import { createSupportDevPulseTimer } from "../server/support-devpulse-timer.js";
import { TimeSessionStore } from "../server/vendor/devpulse/time-session-store.mjs";

const SITE = "https://client-intake-erp.test";
const CLIENT = "client@intake.test", OTHER = "other@intake.test";
const ADMIN = "admin@intake.test", STAFF = "assignee@intake.test";
const API_PRINCIPAL = ADMIN, API_AUTHORIZATION = "token synthetic-key:synthetic-secret";
const MESSAGE_SENDER = "971500000009", MESSAGE_SECRET = "synthetic-intake-message-hmac";
const MESSAGE_TOKEN = "ExactPerRecipientToken".repeat(3);
const MESSAGE_WA = { reviewed: true, application: "support", accountId: "intake-support-meta",
  wabaId: "intake-support-waba", phoneNumberId: "intake-support-phone", webhookSecretRef: "synthetic/intake/hmac" };
const MESSAGE_EMAIL = { reviewed: true, application: "support", accountId: "intake-support-email",
  inboxId: "intake-support-replies", folder: "Support Replies", consumerId: "support-intake-tests",
  ingressRef: "synthetic/intake/trusted-email", replyDomain: "replies.intake.test", replyLocalPart: "support-reply" };
const messageHash = value => createHash("sha256").update(value).digest("hex");
const CUSTOMER = "Intake Customer", FOREIGN = "Foreign Intake Customer";
const COMPANY = "Intake ERP Company", PROJECT = "INTAKE-PROJECT", OTHER_PROJECT = "FOREIGN-PROJECT";
const json = (status, value, headers = {}) => new Response(JSON.stringify(value), {
  status, headers: { "content-type": "application/json", ...headers },
});
async function withFixture(run, config = {}) {
  const root = mkdtempSync(join(tmpdir(), "support-client-integration-"));
  const dbPath = join(root, "candidate.sqlite"), enrollment = join(root, "enrollment.json");
  const keys = ["ERPNEXT_SUPPORT_URL", "ERPNEXT_SUPPORT_API_KEY", "ERPNEXT_SUPPORT_API_SECRET",
    "SUPPORT_SESSION_DB", "SUPPORT_ENROLLMENTS_FILE", "SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE",
    "SUPPORT_SESSION_TTL_HOURS", "SUPPORT_INTERNAL_CREATE_ENABLED"];
  const previousEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const previousFetch = globalThis.fetch;
  Object.assign(process.env, { ERPNEXT_SUPPORT_URL: SITE, ERPNEXT_SUPPORT_API_KEY: "synthetic-key",
    ERPNEXT_SUPPORT_API_SECRET: "synthetic-secret", SUPPORT_SESSION_DB: dbPath,
    SUPPORT_ENROLLMENTS_FILE: enrollment, SUPPORT_SESSION_TTL_HOURS: "8" });
  delete process.env.SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE;
  delete process.env.SUPPORT_INTERNAL_CREATE_ENABLED;
  writeFileSync(enrollment, JSON.stringify({ version: 1, erpSite: SITE, reviewId: "intake-fixture",
    reviewedBy: ADMIN, principals: [{ erpUser: STAFF, accountKind: "Staff", enabled: true }] }));
  const user = (name, extra = {}) => ({ name, username: name.split("@")[0], full_name: name, email: name,
    enabled: 1, custom_support_portal_enabled: 1, custom_support_admin: 0, custom_support_customer: "", ...extra });
  const users = { [CLIENT]: user(CLIENT, { custom_support_customer: CUSTOMER }),
    [OTHER]: user(OTHER, { custom_support_customer: FOREIGN }),
    [ADMIN]: user(ADMIN, { custom_support_admin: 1 }), [STAFF]: user(STAFF) };
  const projects = [
    { name: PROJECT, project_name: "Client Support Project", company: COMPANY, is_active: "Yes", status: "Open", custom_support_customer: CUSTOMER },
    { name: OTHER_PROJECT, project_name: "Other Support Project", company: COMPANY, is_active: "Yes", status: "Open", custom_support_customer: FOREIGN },
  ];
  const tasks = [], files = [], events = [], sends = [], todos = [], timesheets = [], messageSends = [], messageBindings = [];
  const employees = [STAFF, ADMIN].map((user_id, index) => ({ name: "INTAKE-EMPLOYEE-" + index,
    user_id, company: COMPANY, status: "Active" }));
  let timerStore, timeMs = Date.UTC(2026, 11, 2, 7, 0, 0);
  const controls = { taskMode: "success", mismatch: false, uploadMode: "success", afterTaskWrite: null,
    onGet: null, missingWhatsapp: false, beforePrepare: null, timesheetMismatch: false,
    messageSenderBound: true, messageBeforePrepare: null, messageAfterResolve: null };
  let sequence = 0, uploads = 0, service, inspectDb, workItems, applications, routes;
  const matches = (row, filters) => filters.every(filter => {
    if (filter.length === 4) {
      const [doctype,field,op,value] = filter;
      return doctype === "Timesheet Detail" && Array.isArray(row.time_logs) && row.time_logs.some(line => matches(line, [[field,op,value]]));
    }
    const [field,op,value] = filter;
    return op === "=" ? row[field] === value : op === "in" ? value.includes(row[field]) :
      op === "!=" ? row[field] !== value : op === "like" ? true : false;
  });
  const syntheticFetch = globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input)), method = options.method || "GET";
    assert.equal(url.origin, SITE, "Every native call stays inside the synthetic ERP fixture.");
    const filters = JSON.parse(url.searchParams.get("filters") || "[]");
    const body = typeof options.body === "string" && options.headers?.["Content-Type"] === "application/json"
      ? JSON.parse(options.body) : null;
    events.push({ path: url.pathname, method, body, filters, start: Number(url.searchParams.get("limit_start") || 0) });
    if (method === "GET") await controls.onGet?.(url);
    if (url.pathname === "/api/method/login") {
      const form = new URLSearchParams(String(options.body)), login = form.get("usr");
      if (!users[login] || form.get("pwd") !== "fixture-password") return json(401, {});
      return json(200, { message: "Logged In" }, { "set-cookie": "sid=fixture-" + encodeURIComponent(login) + "; HttpOnly" });
    }
    if (url.pathname === "/api/method/frappe.auth.get_logged_user") {
      const match = String(options.headers?.Cookie || "").match(/sid=fixture-([^;]+)/);
      const principal = match ? decodeURIComponent(match[1]) :
        options.headers?.Authorization === API_AUTHORIZATION ? API_PRINCIPAL : "Guest";
      return json(200, { message: principal });
    }
    if (url.pathname === "/api/resource/Task" && method === "POST") {
      const task = { ...body, name: "INTAKE-TASK-" + (++sequence), modified: "2026-12-02T10:00:00Z", _assign: "[]" };
      tasks.push(task);
      await controls.afterTaskWrite?.(task);
      if (controls.taskMode === "lost") throw new Error("Synthetic lost create response");
      return json(200, { data: task });
    }
    if (config.workflow && method === "POST" && url.pathname === "/api/method/frappe.desk.form.assign_to.add") {
      assert.equal(body.args.doctype, "Task");
      assert.equal(body.args.notify, 0);
      assert.equal(body.args.assign_to.length, 1);
      assert.equal(options.headers?.Authorization, API_AUTHORIZATION);
      const row = { name: "INTAKE-ASSIGNMENT-" + events.length, reference_type: "Task",
        reference_name: body.args.name, allocated_to: body.args.assign_to[0], assigned_by: API_PRINCIPAL, status: "Open" };
      todos.push(row);
      return json(200, { message: [row] });
    }
    if (config.workflow && method === "POST" && url.pathname === "/api/resource/Timesheet") {
      assert.equal(body.docstatus, 0); assert.equal(body.company, COMPANY);
      assert.ok(body.time_logs.every(row => row.is_billable === 0 && row.billable_hours === 0));
      const name = "INTAKE-TIMESHEET-" + (timesheets.length + 1);
      const doc = { ...body, name, total_billable_hours: 0,
        time_logs: body.time_logs.map((line,index) => ({ ...line, name: name + "-DETAIL-" + index })) };
      timesheets.push(doc);
      return json(200, { data: doc });
    }
    if (url.pathname === "/api/method/upload_file" && method === "POST") {
      uploads++;
      assert.equal(options.body.get("doctype"), "Task");
      assert.equal(options.body.get("is_private"), "1");
      const taskId = options.body.get("docname"), blob = options.body.get("file");
      assert.equal(workItems.get(taskId)?.origin, "CLIENT_TICKET", "Verified visible mapping must precede upload.");
      const file = { name: "INTAKE-FILE-" + uploads, file_name: blob.name, file_size: blob.size, owner: API_PRINCIPAL,
        attached_to_doctype: "Task", attached_to_name: taskId, is_private: 1,
        file_url: "/private/files/intake-" + uploads + ".bin", bytes: Buffer.from(await blob.arrayBuffer()) };
      files.push(file);
      if (controls.uploadMode === "lost") throw new Error("Synthetic lost upload acknowledgement");
      return json(200, { message: { name: file.name } });
    }
    if (url.pathname.startsWith("/private/files/")) {
      const file = files.find(row => row.file_url === url.pathname);
      return file ? new Response(file.bytes, { status: 200 }) : json(404, {});
    }
    const resource = url.pathname.match(/^\/api\/resource\/([^/]+)(?:\/(.+))?$/);
    if (resource && method === "GET") {
      const type = decodeURIComponent(resource[1]), id = resource[2] ? decodeURIComponent(resource[2]) : null;
      const rows = type === "User" ? Object.values(users) : type === "Project" ? projects :
        type === "Company" ? [{ name: COMPANY }] : type === "Task" ? tasks : type === "File" ? files :
        type === "ToDo" ? todos : type === "Employee" ? employees : type === "Activity Type" ? [{ name: "Support" }] :
        type === "System Settings" ? [{ name: "System Settings", time_zone: "America/Adak", float_precision: "3" }] :
        type === "DocType" ? [{ name: "Timesheet Detail", fields: [{ fieldname: "hours", fieldtype: "Float" },
          { fieldname: "from_time", fieldtype: "Datetime" }, { fieldname: "to_time", fieldtype: "Datetime" }] },
          { name: "Timesheet", fields: [{ fieldname: "user", fieldtype: "Link", options: "User", reqd: 0, read_only: 1 },
            { fieldname: "employee", fieldtype: "Link", options: "Employee", reqd: 0, read_only: 0 },
            { fieldname: "company", fieldtype: "Link", options: "Company", reqd: 0, read_only: 0 }] }] :
        ["Property Setter", "Custom Field"].includes(type) ? [] : type === "Timesheet" ? timesheets :
        type === "Timesheet Detail" ? timesheets.flatMap(doc => doc.time_logs.map((row, index) => ({ ...row,
          name: row.name || doc.name + "-DETAIL-" + index, parent: doc.name, parenttype: "Timesheet" }))) :
        ["Comment", "Communication"].includes(type) ? [] : null;
      if (rows) {
        if (id) {
          let row = rows.find(row => row.name === id);
          if (type === "Task" && controls.mismatch && row) row = { ...row, project: OTHER_PROJECT };
          if (type === "Timesheet" && controls.timesheetMismatch && row) row = { ...row,
            time_logs: row.time_logs.map(line => ({ ...line, task: "WRONG-NATIVE-TASK" })) };
          if (!row) return json(404, {});
          const { bytes, ...safe } = row;
          return json(200, { data: safe });
        }
        const start = Number(url.searchParams.get("limit_start") || 0);
        const size = Number(url.searchParams.get("limit_page_length") || 500);
        return json(200, { data: rows.filter(row => matches(row, filters)).slice(start, start + size) });
      }
    }
    throw new Error("Unexpected synthetic request: " + method + " " + url.pathname);
  };
  const transport = config.notifications ? {
    dispatchEnabled: true,
    templates: async () => ({ reviewed: true, whatsapp: "support-ticket-v1", email: "support-ticket-v1" }),
    prepare: async scope => {
      await controls.beforePrepare?.(scope);
      return { verified: true, erpUser: scope.erpUser, channel: scope.channel, templateVersion: scope.templateVersion,
        ready: !(controls.missingWhatsapp && scope.channel === "whatsapp"),
        ...(controls.missingWhatsapp && scope.channel === "whatsapp" ? { reasonCode: "MISSING_CONTACT" } : {}) };
    },
    send: async scope => {
      sends.push(scope);
      return { verified: true, erpUser: scope.erpUser, channel: scope.channel,
        idempotencyKey: scope.idempotencyKey, status: "ACCEPTED", providerId: config.messaging && scope.channel === "email"
          ? "<intake-ticket-" + sends.length + "@messaging.intake.test>" : "synthetic-" + sends.length };
    },
    supportsIdempotency: () => true,
  } : null;
  const messagingTransport = config.messaging ? {
    reviewed: true, dispatchEnabled: true, whatsapp: MESSAGE_WA, email: MESSAGE_EMAIL,
    resolveSecret: async scope => {
      assert.equal(scope.reference, MESSAGE_WA.webhookSecretRef);
      return MESSAGE_SECRET;
    },
    resolveSender: async scope => {
      const matchesSender = scope.erpSite === SITE &&
        (scope.channel === "whatsapp" ? scope.accountId === MESSAGE_WA.accountId && scope.senderId === MESSAGE_SENDER :
          scope.channel === "email" && scope.accountId === MESSAGE_EMAIL.accountId && scope.senderId === ADMIN);
      await controls.messageAfterResolve?.(scope);
      return { verified: matchesSender, ...scope, erpUser: ADMIN };
    },
    verifySenderBinding: async scope => {
      messageBindings.push({ ...scope });
      const channel = scope.channel;
      const sender = channel === "whatsapp" ? MESSAGE_SENDER : ADMIN;
      const account = channel === "whatsapp" ? MESSAGE_WA.accountId : MESSAGE_EMAIL.accountId;
      const current = controls.messageSenderBound && ["whatsapp", "email"].includes(channel) &&
        scope.erpSite === SITE && scope.erpUser === ADMIN && scope.accountId === account &&
        scope.senderHash === messageHash(JSON.stringify(sender));
      return { ...scope, verified: current, current };
    },
    verifyEmailIngress: async scope => ({
      verified: scope.transportContext?.fixtureTrustedIngress === true,
      ...MESSAGE_EMAIL, erpSite: SITE, bodySha256: messageHash(scope.rawMessage),
      senderAuthenticated: scope.transportContext?.fixtureTrustedIngress === true,
      authenticatedSender: ADMIN, message: JSON.parse(scope.rawMessage.toString("utf8")),
    }),
    prepareDelivery: async scope => {
      await controls.messageBeforePrepare?.(scope);
      return { verified: true, erpSite: SITE, erpUser: scope.erpUser, channel: scope.channel, ready: true };
    },
    sendDelivery: async scope => {
      const taskId = scope.payload.taskId || scope.payload.result?.taskId;
      if (scope.payload.state === "VERIFIED") assert.ok(todos.some(row =>
        row.reference_name === taskId && row.allocated_to === STAFF && row.status === "Open"),
      "A current exact native ToDo must exist before any verified ACK or assignee message.");
      messageSends.push({ ...scope, nativeEventCountAtSend: events.length });
      return { verified: true, erpSite: SITE, deliveryId: scope.deliveryId, erpUser: scope.erpUser, channel: scope.channel,
        idempotencyKey: scope.idempotencyKey, providerId: "intake-confirmation-" + scope.deliveryId, status: "DELIVERED" };
    },
    reconcileDelivery: async () => undefined,
  } : null;
  // Synthetic admission is local to this intercepted .test fixture. The real
  // service still denies business writes when no reviewed callback is supplied.
  const assertSyntheticMutationAdmission = event => {
    assert.equal(process.env.ERPNEXT_SUPPORT_URL, SITE);
    assert.ok(new URL(SITE).hostname.endsWith(".test"));
    assert.equal(globalThis.fetch, syntheticFetch);
    assert.equal(event.method, "POST");
    assert.ok(["/api/resource/Task", "/api/resource/Timesheet", "/api/method/upload_file",
      "/api/method/frappe.desk.form.assign_to.add"].includes(event.path),
    "Only this fixture's synthetic business operations may be admitted.");
  };
  const openService = () => {
    const options = { rootDir: root, ticketNotifications: transport, messagingTransport,
      ...(config.messagingFactory ? { messagingFactory: config.messagingFactory } : {}),
      assertNativeMutationAdmission: Object.hasOwn(config, "assertNativeMutationAdmission")
        ? config.assertNativeMutationAdmission : assertSyntheticMutationAdmission,
      ...(config.timer ? { internalTaskTimer: { available: true, supportsIdempotency: true,
        start: async () => { throw new Error("This eligibility test must never start a timer."); } } } : {}) };
    if (config.workflow) {
      timerStore ||= new TimeSessionStore(join(root, "existing-devpulse-fixture.sqlite"), { now: () => timeMs });
      options.assignmentWritesEnabled = true;
      options.assignmentContract = { version: 1, environment: "DEV", verified: true, erpSite: SITE,
        nativeNotificationsSuppressed: true, assignmentApi: "frappe.desk.form.assign_to",
        reviewId: "intake-workflow-synthetic-contract", reviewedBy: "fixture-only",
        expiresAt: "2099-01-01T00:00:00Z", approvedDevProjectIds: [PROJECT] };
      options.timerFactory = ({ erpSite, providers }) => createSupportDevPulseTimer({ erpSite, store: timerStore,
        ledgerId: "isolated-client-workflow-ledger", writerId: "synthetic-only", writerConfigured: true,
        providers: { ...providers, assertWriter: async () => ({ verified: true, erpSite,
          ledgerId: "isolated-client-workflow-ledger", writerId: "synthetic-only", exclusive: true, previousWriterFenced: true }) } });
    }
    service = createErpSupportService(options);
    routes = createSupportV2Routes({ service, sendJson(response, status, value) {
      response.status = status; response.value = value;
    } });
  };
  try {
    openService();
    inspectDb = new DatabaseSync(dbPath);
    workItems = createWorkItemRegistry({ db: inspectDb, erpSite: SITE });
    applications = createApplicationRegistry({ db: inspectDb, erpSite: SITE });
    const application = applications.createApplication({ code: "CLIENT_APP", name: "Client App", category: "WEB",
      owner: ADMIN, company: COMPANY, projectIds: [PROJECT] }, { actor: ADMIN, reason: "Synthetic intake application" });
    const route = async (method, path, identity = null, payload = null, extra = {}) => {
      const raw = extra.raw === undefined ? (payload === null ? "" : JSON.stringify(payload)) : extra.raw;
      const request = Readable.from(raw ? [Buffer.from(raw)] : []);
      request.method = method;
      request.headers = { "content-type": "application/json",
        ...(identity ? { authorization: "Bearer " + identity.sessionToken } : {}), ...extra.headers };
      const response = { writeHead(code, headers) { this.status = code; this.headers = headers; },
        end(content) { this.content = content; } };
      const handled = await routes(request, response, new URL(path, "http://fixture.test"));
      return { handled, ...response };
    };
    const login = principal => service.login(principal, "fixture-password");
    const payload = extra => ({ requestId: randomUUID(), subject: "Client intake fixture",
      message: "Exact Client request details", priority: "2", projectId: PROJECT, attachments: [], ...extra });
    await run({ root, dbPath, users, projects, tasks, files, events, sends, todos, controls, workItems, applications, application,
      route, login, payload, timesheets, employees, inspectDb, messageSends, messageBindings,
      get timerStore() { return timerStore; },
      get service() { return service; }, advance(seconds) { timeMs += seconds * 1000; },
      request(identity) { return { headers: { authorization: "Bearer " + identity.sessionToken } }; },
      assignmentWrites: () => events.filter(event => event.method === "POST" && event.path === "/api/method/frappe.desk.form.assign_to.add"),
      timeWrites: () => events.filter(event => event.method === "POST" && event.path === "/api/resource/Timesheet"),
      restart() { service.close(); openService(); }, get uploadCount() { return uploads; },
      taskWrites: () => events.filter(event => event.method === "POST" && event.path === "/api/resource/Task"),
      addAdmin(name) { users[name] = user(name, { custom_support_admin: 1 }); },
    });
  } finally {
    service?.close(); inspectDb?.close(); timerStore?.db.close(); globalThis.fetch = previousFetch;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}
const post = (f, identity, payload) => f.route("POST", "/api/support/tickets", identity, payload);
const status = (f, identity, id) => f.route("GET", "/api/support/ticket-intake/" + id, identity);

test("Client Task writes without a native mutation admission callback remain denied before dispatch", async () => {
  for (const assertNativeMutationAdmission of [null, undefined]) {
    await withFixture(async f => {
      const client = await f.login(CLIENT);
      assert.equal(client.erpUser, CLIENT, "Cookie authentication remains the Client identity.");
      const result = await post(f, client, f.payload());
      assert.equal(result.status, 503, JSON.stringify(result.value));
      assert.notEqual(result.value.success, true);
      assert.equal(f.taskWrites().length, 0);
      assert.equal(f.tasks.length, 0);
      assert.equal(f.uploadCount, 0);
      assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_work_items").get().n, 0);
      assert.equal(f.events.some(event => event.method === "POST" && event.path !== "/api/method/login"), false);
    }, { assertNativeMutationAdmission });
  }
});

test("Client route preserves verified 201 shape, application attribution and exact same-request replay", async () => {
  await withFixture(async f => {
    const identity = await f.login(CLIENT), payload = f.payload();
    assert.equal(identity.erpSite, SITE); assert.equal(identity.customer, CUSTOMER);
    const first = await post(f, identity, payload);
    assert.equal(first.status, 201, JSON.stringify(first.value));
    assert.equal(first.value.success, true);
    assert.equal(first.value.task.id, first.value.task.erpTaskId);
    assert.equal(first.value.intake.requestId, payload.requestId);
    const mapping = f.workItems.get(first.value.task.id);
    assert.equal(mapping.origin, "CLIENT_TICKET"); assert.equal(mapping.customerVisible, true);
    assert.ok(mapping.originatingSupportTicket);
    assert.equal(f.applications.getPrimary(first.value.task.id).applicationId, f.application.id);
    assert.equal((await post(f, identity, payload)).value.task.id, first.value.task.id);
    const recovered = await status(f, identity, payload.requestId);
    assert.equal(recovered.value.state, "COMPLETE");
    assert.equal(recovered.value.result.task.id, first.value.task.id);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(statSync(f.dbPath).mode & 0o777, 0o600);
  });
});

test("cached original Client payload without requestId preserves ticket and private attachment creation", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT);
    // Exact fields emitted by retained index-text-ceaacc0f65e4.js; no new controller.
    const legacy = { subject: "Cached Client ticket", priority: "1", projectId: PROJECT,
      message: "Unchanged Client form details", attachments: [{ fileName: "legacy.txt",
        contentType: "text/plain", contentBase64: Buffer.from("Private legacy evidence").toString("base64") }] };
    assert.equal(Object.hasOwn(legacy, "requestId"), false);
    const created = await post(f, client, legacy);
    assert.equal(created.status, 201, JSON.stringify(created.value));
    assert.equal(created.value.success, true);
    assert.match(created.value.intake.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(created.value.attachmentCount, 1);
    assert.deepEqual(created.value.attachmentErrors, []);
    assert.equal(f.files[0].is_private, 1);
    assert.equal(f.workItems.get(created.value.task.id).origin, "CLIENT_TICKET");
    assert.equal(f.workItems.get(created.value.task.id).customerVisible, true);
    assert.equal(f.inspectDb.prepare("SELECT creator FROM support_client_intakes WHERE request_id=?")
      .get(created.value.intake.requestId).creator, CLIENT);
    // The allocated ID is durable and ordinary same-ID recovery stays idempotent.
    const replay = await post(f, client, { ...legacy, requestId: created.value.intake.requestId });
    assert.equal(replay.value.task.id, created.value.task.id);
    assert.equal(f.taskWrites().length, 1); assert.equal(f.uploadCount, 1);
    // A distinct legacy submission with equal content is not silently collapsed.
    const another = await post(f, client, legacy);
    assert.equal(another.status, 201, JSON.stringify(another.value));
    assert.notEqual(another.value.intake.requestId, created.value.intake.requestId);
    assert.notEqual(another.value.task.id, created.value.task.id);
    assert.equal(f.taskWrites().length, 2); assert.equal(f.uploadCount, 2);
    assert.equal(Object.hasOwn(legacy, "requestId"), false);
  });
});

test("explicit invalid or null Client request IDs are rejected instead of replaced for compatibility", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT);
    for (const requestId of [null, "", "not-a-uuid", 0, false]) {
      const rejected = await post(f, client, f.payload({ requestId }));
      assert.equal(rejected.status, 422, JSON.stringify(rejected.value));
      assert.match(rejected.value.error, /canonical request UUID/);
    }
    await assert.rejects(() => f.service.createTask(f.request(client), f.payload({ requestId: undefined })),
      { status: 422 });
    assert.equal(f.taskWrites().length, 0); assert.equal(f.uploadCount, 0);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_client_intakes").get().n, 0);
  });
});

test("Client timeout and restart retain the same uncertain intent without a second native Task", async () => {
  await withFixture(async f => {
    const identity = await f.login(CLIENT), payload = f.payload(); f.controls.taskMode = "lost";
    const first = await post(f, identity, payload);
    assert.equal(first.status, 503); assert.equal(first.value.intake.requestId, payload.requestId);
    assert.equal(first.value.intake.state, "PENDING_SYNC"); assert.equal(f.tasks.length, 1);
    f.restart();
    assert.equal((await post(f, identity, payload)).status, 503);
    assert.equal((await status(f, identity, payload.requestId)).value.state, "PENDING_SYNC");
    assert.equal(f.taskWrites().length, 1); assert.equal(f.workItems.get(f.tasks[0].name), null);
    const admin = await f.login(ADMIN);
    const exceptions = await f.route("GET", "/api/support/admin/ticket-intake", admin);
    assert.equal(exceptions.status, 200);
    assert.ok(exceptions.value.records.some(row => row.requestId === payload.requestId));
    assert.equal(JSON.stringify(exceptions.value).includes(payload.message), false);
  });
});

test("verified native Task ID survives mismatched readback and retry completes without another create", async () => {
  await withFixture(async f => {
    const identity = await f.login(CLIENT), payload = f.payload(); f.controls.mismatch = true;
    const pending = await post(f, identity, payload);
    assert.equal(pending.status, 503); assert.equal(pending.value.intake.taskId, f.tasks[0].name);
    assert.equal(f.workItems.get(f.tasks[0].name), null);
    f.controls.mismatch = false;
    const completed = await post(f, identity, payload);
    assert.equal(completed.status, 201, JSON.stringify(completed.value));
    assert.equal(completed.value.task.id, f.tasks[0].name); assert.equal(f.taskWrites().length, 1);
  });
});

test("cross-Client UUID replay and changed payload cannot create or disclose a second intake", async () => {
  await withFixture(async f => {
    const owner = await f.login(CLIENT), other = await f.login(OTHER), payload = f.payload();
    assert.equal((await post(f, owner, payload)).status, 201);
    assert.equal((await post(f, owner, { ...payload, message: "Changed intent" })).status, 409);
    const denied = await post(f, other, { ...payload, projectId: OTHER_PROJECT });
    assert.equal(denied.status, 403); assert.equal(denied.value.intake, undefined);
    const read = await status(f, other, payload.requestId);
    assert.equal(read.status, 403); assert.equal(read.value.intake, undefined);
    assert.equal(f.taskWrites().length, 1);
  });
});

test("fresh role/customer authorization denies forged scope and Staff intake before native writes", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), staff = await f.login(STAFF), admin = await f.login(ADMIN);
    assert.equal((await post(f, null, f.payload())).status, 401);
    assert.equal((await post(f, staff, f.payload())).status, 403);
    assert.equal((await post(f, admin, f.payload())).status, 403);
    assert.equal((await post(f, client, f.payload({ projectId: OTHER_PROJECT, customer: FOREIGN }))).status, 403);
    assert.equal(f.taskWrites().length, 0);
    const good = await post(f, client, f.payload({ origin: "INTERNAL", customerVisible: false, roles: ["Admin"] }));
    assert.equal(good.status, 201);
    assert.equal(f.workItems.get(good.value.task.id).origin, "CLIENT_TICKET");
    assert.equal(f.taskWrites()[0].body.origin, undefined);
  });
});

test("Client revocation after native create preserves ID without exposing success or binding", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), payload = f.payload();
    f.controls.afterTaskWrite = () => { f.users[CLIENT].enabled = 0; };
    const denied = await post(f, client, payload);
    assert.equal(denied.status, 403); assert.equal(denied.value.intake, undefined);
    assert.equal(f.taskWrites().length, 1); assert.equal(f.workItems.get(f.tasks[0].name), null);
    f.users[CLIENT].enabled = 1; f.controls.afterTaskWrite = null;
    assert.equal((await post(f, client, payload)).status, 201);
    assert.equal(f.taskWrites().length, 1);
  });
});

test("private attachment bytes are read back and same-request retries never upload a second file", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT);
    const payload = f.payload({ attachments: [{ fileName: "evidence.txt", contentType: "text/plain",
      contentBase64: Buffer.from("Exact private evidence").toString("base64") }] });
    const result = await post(f, client, payload);
    assert.equal(result.status, 201, JSON.stringify(result.value));
    assert.equal(result.value.attachmentCount, 1); assert.deepEqual(result.value.attachmentErrors, []);
    assert.equal(f.uploadCount, 1);
    assert.ok(f.events.some(event => event.path === f.files[0].file_url));
    f.restart();
    const replay = await post(f, client, payload);
    assert.equal(replay.status, 201); assert.equal(replay.value.attachmentCount, 1);
    assert.equal(f.uploadCount, 1); assert.equal(f.taskWrites().length, 1);
  });
});

test("lost attachment acknowledgement recovers after restart through status GET without another Task or upload", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT); f.controls.uploadMode = "lost";
    const payload = f.payload({ attachments: [{ fileName: "uncertain.txt", contentType: "text/plain",
      contentBase64: Buffer.from("Uncertain upload fixture").toString("base64") }] });
    const result = await post(f, client, payload);
    assert.equal(result.status, 201); assert.equal(result.value.attachmentCount, 0);
    assert.equal(result.value.attachmentErrors.length, 1);
    assert.equal(result.value.intake.attachmentRecoveryAvailable, true);
    f.controls.uploadMode = "success"; f.restart();
    const before = f.events.length;
    const recovered = await status(f, client, payload.requestId);
    assert.equal(recovered.status, 200);
    assert.equal(recovered.value.state, "COMPLETE");
    assert.equal(recovered.value.retryable, false, "Completed Task status can still reconcile its separate attachment receipts.");
    assert.equal(recovered.value.attachmentRecoveryAvailable, false);
    assert.equal(recovered.value.result.attachmentCount, 1);
    assert.deepEqual(recovered.value.result.attachmentErrors, []);
    assert.equal(recovered.value.result.task.id, result.value.task.id);
    assert.ok(f.events.slice(before).every(event => event.method === "GET"));
    assert.equal((await post(f, client, payload)).value.attachmentCount, 1);
    assert.equal(f.uploadCount, 1); assert.equal(f.taskWrites().length, 1);
  });
});

test("existing per-file UI limit works above the former 1 MB route body limit", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT);
    const payload = f.payload({ attachments: [{ fileName: "large-fixture.bin", contentType: "application/octet-stream",
      contentBase64: Buffer.alloc(1024 * 1024 + 1, 7).toString("base64") }] });
    const result = await post(f, client, payload);
    assert.equal(result.status, 201, JSON.stringify(result.value));
    assert.equal(result.value.attachmentCount, 1);
    assert.equal(f.files[0].bytes.length, 1024 * 1024 + 1);
  });
});

test("intake routes reject malformed, oversized and wrong-method bodies without native mutation", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT);
    assert.equal((await f.route("POST", "/api/support/tickets", client, null, { raw: "{" })).status, 400);
    assert.equal((await f.route("POST", "/api/support/tickets", client, f.payload(),
      { headers: { "content-type": "text/plain" } })).status, 415);
    assert.equal((await f.route("POST", "/api/support/tickets", client, f.payload(),
      { headers: { "content-length": String(71 * 1024 * 1024) } })).status, 413);
    assert.equal((await f.route("GET", "/api/support/tickets", client)).status, 405);
    assert.equal((await f.route("POST", "/api/support/ticket-intake/" + randomUUID(), client, {})).status, 405);
    assert.equal((await f.route("GET", "/api/support/admin/ticket-intake", client)).status, 403);
    assert.equal(f.taskWrites().length, 0);
  });
});

test("completed Client receipt remains readable after project archival but not after customer remapping", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), payload = f.payload();
    assert.equal((await post(f, client, payload)).status, 201);
    f.projects[0].is_active = "No";
    const recovered = await status(f, client, payload.requestId);
    assert.equal(recovered.status, 200); assert.equal(recovered.value.state, "COMPLETE");
    f.users[CLIENT].custom_support_customer = FOREIGN;
    const denied = await status(f, client, payload.requestId);
    assert.equal(denied.status, 401, "The previous customer session requires a fresh sign-in.");
    assert.equal(denied.value.intake, undefined);
    const remapped = await f.login(CLIENT);
    const crossCustomer = await status(f, remapped, payload.requestId);
    assert.equal(crossCustomer.status, 403, "Fresh authentication cannot recover another customer's receipt.");
    assert.equal(crossCustomer.value.intake, undefined);
    assert.equal(f.taskWrites().length, 1);
  });
});

test("notification dispatch stays off by default and ticket success is independent of transport availability", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), payload = f.payload();
    assert.equal((await post(f, client, payload)).status, 201);
    await f.service.processTicketNotifications({ limit: 10 });
    assert.equal(f.sends.length, 0);
    assert.equal(f.events.some(event => /Notification|Communication/.test(event.path) && event.method === "POST"), false);
    assert.equal((await status(f, client, payload.requestId)).value.state, "COMPLETE");
  });
});

test("all current authorized Admins across native pages receive one synthetic delivery per channel", async () => {
  await withFixture(async f => {
    for (let i = 0; i < 501; i++) f.addAdmin("admin" + String(i).padStart(4, "0") + "@intake.test");
    f.users["disabled@intake.test"] = { ...f.users[ADMIN], name: "disabled@intake.test", enabled: 0 };
    const client = await f.login(CLIENT), payload = f.payload();
    assert.equal((await post(f, client, payload)).status, 201);
    await f.service.processTicketNotifications({ limit: 10 });
    const keys = new Set(f.sends.map(row => row.erpUser + ":" + row.channel));
    assert.equal(keys.size, 502 * 2); assert.equal(f.sends.length, keys.size);
    assert.equal(f.sends.some(row => [CLIENT, OTHER, STAFF, "disabled@intake.test"].includes(row.erpUser)), false);
    assert.ok(f.events.some(event => event.path === "/api/resource/User" && event.start === 500));
    await f.service.processTicketNotifications({ limit: 10 });
    assert.equal(f.sends.length, 502 * 2);
  }, { notifications: true });
});

test("WhatsApp exception cannot suppress the independent email channel", async () => {
  await withFixture(async f => {
    f.controls.missingWhatsapp = true;
    const client = await f.login(CLIENT);
    assert.equal((await post(f, client, f.payload())).status, 201);
    await f.service.processTicketNotifications({ limit: 10 });
    assert.deepEqual(f.sends.map(row => row.channel), ["email"]);
    assert.equal(f.sends[0].erpUser, ADMIN);
  }, { notifications: true });
});


test("native auto-assignment does not make a Pending Review Client intake Start-eligible", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), staff = await f.login(STAFF);
    const result = await post(f, client, f.payload());
    assert.equal(result.status, 201);
    f.todos.push({ name: "AUTO-ASSIGNED-CLIENT", reference_type: "Task", reference_name: result.value.task.id,
      allocated_to: STAFF, status: "Open" });
    f.tasks.push({ ...f.tasks[0], name: "READY-INTERNAL" });
    f.workItems.record({ erpTaskId: "READY-INTERNAL", origin: "INTERNAL" },
      { actor: ADMIN, reason: "Synthetic approved internal control" });
    f.applications.assignPrimary({ erpTaskId: "READY-INTERNAL", origin: "INTERNAL", company: COMPANY,
      projectId: PROJECT, applicationId: f.application.id },
      { actor: ADMIN, reason: "Synthetic eligible application", expectedRevision: 0 });
    f.todos.push({ name: "ASSIGNED-INTERNAL", reference_type: "Task", reference_name: "READY-INTERNAL",
      allocated_to: STAFF, status: "Open" });
    const overview = await f.route("GET", "/api/support/my-tasks", staff);
    assert.equal(overview.status, 200);
    const pending = overview.value.catalog.tasks.find(task => task.id === result.value.task.id);
    assert.equal(pending.status, "Open"); assert.equal(pending.approvalState, "PENDING_REVIEW");
    assert.equal(pending.canStart, false); assert.match(pending.unavailableReason, /approval/i);
    assert.equal(overview.value.catalog.tasks.find(task => task.id === "READY-INTERNAL").canStart, true);
  }, { timer: true });
});


test("W06 Client intake to W07 approval and W10 native time preserves Client detail, conversation and private attachment routes", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), admin = await f.login(ADMIN), staff = await f.login(STAFF), foreign = await f.login(OTHER);
    const payload = f.payload({ attachments: [{ fileName: "workflow-evidence.txt", contentType: "text/plain",
      contentBase64: Buffer.from("Client evidence remains unchanged").toString("base64") }] });
    const intake = await post(f, client, payload);
    assert.equal(intake.status, 201, JSON.stringify(intake.value));
    const taskId = intake.value.task.id;
    const detailBefore = await f.route("GET", "/api/support/tasks/" + taskId, client);
    const filesBefore = await f.route("GET", "/api/support/tasks/" + taskId + "/attachments", client);
    const conversationBefore = await f.service.getTaskActivity(f.request(client), taskId);
    const state = await f.route("GET", "/api/support/tasks/" + taskId + "/assignment", admin);
    assert.equal(state.status, 200); assert.equal(state.value.approved, false);
    const command = { requestId: randomUUID(), action: "ASSIGN", assignee: STAFF, expectedVersion: state.value.version };
    const approved = await f.route("POST", "/api/support/tasks/" + taskId + "/assignment", admin, command);
    assert.equal(approved.status, 200, JSON.stringify(approved.value));
    assert.equal(approved.value.verified, true); assert.equal(approved.value.state, "VERIFIED");
    assert.equal(approved.value.taskId, taskId);
    assert.ok(f.todos.some(row => row.name === approved.value.nativeToDoId && row.reference_name === taskId &&
      row.allocated_to === STAFF && row.status === "Open"));
    assert.equal(f.inspectDb.prepare("SELECT approval_state FROM support_client_tickets WHERE erp_task_id=?").get(taskId).approval_state, "APPROVED");
    const replay = await f.route("POST", "/api/support/tasks/" + taskId + "/assignment", admin,
      { ...command, requestId: randomUUID() });
    assert.equal(replay.status, 200); assert.equal(replay.value.eventId, approved.value.eventId);
    const catalog = await f.route("GET", "/api/support/time", staff);
    assert.equal(catalog.status, 200); assert.equal(catalog.value.available, true);
    assert.equal(catalog.value.catalog.tasks.find(task => task.id === taskId).canStart, true);
    const startBody = { requestId: randomUUID(), taskId, applicationId: f.application.id,
      activity: "Support", description: "Resolve the Client ticket using verified DEV flow" };
    const started = await f.route("POST", "/api/support/time", staff, startBody);
    assert.equal(started.status, 200, JSON.stringify(started.value)); assert.equal(started.value.status, "running");
    assert.equal(started.value.verified, true);
    assert.equal((await f.route("POST", "/api/support/time", staff, startBody)).value.id, started.value.id);
    f.advance(3600);
    const stopped = await f.route("POST", "/api/support/time/" + started.value.id + "/stop", staff, {});
    assert.equal(stopped.status, 200, JSON.stringify(stopped.value)); assert.equal(stopped.value.status, "completed");
    assert.equal(stopped.value.verified, true); assert.equal(stopped.value.saveState, "VERIFIED");
    assert.equal(stopped.value.elapsedSeconds, 3600);
    const native = f.timesheets[0];
    assert.equal(native.name, stopped.value.timesheet); assert.equal(native.docstatus, 0); assert.equal(native.company, COMPANY);
    assert.equal(native.employee, f.employees.find(row => row.user_id === STAFF).name);
    assert.equal(native.time_logs.length, 1);
    assert.equal(native.time_logs[0].task, taskId); assert.equal(native.time_logs[0].project, PROJECT);
    assert.equal(native.time_logs[0].activity_type, "Support"); assert.equal(native.time_logs[0].hours, 1);
    assert.equal(native.time_logs[0].is_billable, 0); assert.equal(native.time_logs[0].billable_hours, 0);
    assert.equal(native.time_logs[0].from_time, "2026-12-01 21:00:00");
    assert.equal(native.time_logs[0].to_time, "2026-12-01 22:00:00");
    assert.ok(f.events.some(event => event.method === "GET" && event.path === "/api/resource/Timesheet/" + native.name));
    assert.equal((await f.route("POST", "/api/support/time/" + started.value.id + "/stop", staff, {})).value.timesheet, native.name);
    assert.equal((await post(f, client, payload)).value.task.id, taskId);
    assert.equal(f.taskWrites().length, 1); assert.equal(f.assignmentWrites().length, 1); assert.equal(f.timeWrites().length, 1);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 1);
    assert.deepEqual((await f.route("GET", "/api/support/tasks/" + taskId, client)).value, detailBefore.value);
    assert.deepEqual((await f.route("GET", "/api/support/tasks/" + taskId + "/attachments", client)).value, filesBefore.value);
    assert.deepEqual(await f.service.getTaskActivity(f.request(client), taskId), conversationBefore);
    const downloaded = await f.route("GET", filesBefore.value.attachments[0].downloadUrl, client);
    assert.equal(downloaded.status, 200); assert.equal(Buffer.from(downloaded.content).toString(), "Client evidence remains unchanged");
    const list = await f.route("GET", "/api/support/tasks", client);
    assert.equal(list.status, 200); assert.equal(list.value.total, 1); assert.equal(list.value.tasks[0].id, taskId);
    const exported = await f.route("GET", "/api/support/tasks/export", client);
    assert.equal(exported.status, 200); assert.ok(exported.content.includes(taskId));
    assert.equal((await f.route("GET", "/api/support/tasks/" + taskId, foreign)).status, 404);
    assert.equal((await f.route("GET", filesBefore.value.attachments[0].downloadUrl, foreign)).status, 404);
    assert.equal((await f.route("GET", "/api/support/time", client)).status, 403);
    assert.equal((await f.route("POST", "/api/support/tasks/" + taskId + "/assignment", client, command)).status, 403);
    assert.equal((await f.route("POST", "/api/support/tasks/" + taskId + "/assignment", staff, command)).status, 403);
    assert.equal(f.sends.length, 0);
  }, { workflow: true });
});

test("W06 pending approval blocks a real timer despite native auto-assignment; W07 reuses it and mismatched ERP time remains unverified", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), admin = await f.login(ADMIN), staff = await f.login(STAFF);
    const intake = await post(f, client, f.payload());
    assert.equal(intake.status, 201);
    const taskId = intake.value.task.id;
    f.todos.push({ name: "INTAKE-NATIVE-AUTOASSIGN", reference_type: "Task", reference_name: taskId,
      allocated_to: STAFF, status: "Open" });
    const startBody = { requestId: randomUUID(), taskId, applicationId: f.application.id,
      activity: "Support", description: "Native proof must cover the full Client workflow" };
    const pending = await f.route("POST", "/api/support/time", staff, startBody);
    assert.equal(pending.status, 409, JSON.stringify(pending.value)); assert.match(pending.value.error, /approval/i);
    assert.equal(f.timerStore.actives(STAFF).length, 0); assert.equal(f.timeWrites().length, 0);
    const state = await f.route("GET", "/api/support/tasks/" + taskId + "/assignment", admin);
    const approved = await f.route("POST", "/api/support/tasks/" + taskId + "/assignment", admin,
      { requestId: randomUUID(), action: "ASSIGN", assignee: STAFF, expectedVersion: state.value.version });
    assert.equal(approved.status, 200, JSON.stringify(approved.value)); assert.equal(approved.value.nativeToDoId, "INTAKE-NATIVE-AUTOASSIGN");
    assert.equal(f.assignmentWrites().length, 0);
    const started = await f.route("POST", "/api/support/time", staff, startBody);
    assert.equal(started.status, 200, JSON.stringify(started.value));
    f.advance(60); f.controls.timesheetMismatch = true;
    const unverified = await f.route("POST", "/api/support/time/" + started.value.id + "/stop", staff, {});
    assert.equal(unverified.status, 200, JSON.stringify(unverified.value));
    assert.equal(unverified.value.status, "needs_review"); assert.equal(unverified.value.verified, false);
    assert.notEqual(unverified.value.saveState, "VERIFIED"); assert.equal(unverified.value.elapsedSeconds, 60);
    assert.equal(f.timeWrites().length, 1);
    const stillUnverified = await f.route("POST", "/api/support/time/" + started.value.id + "/stop", staff, {});
    assert.equal(stillUnverified.value.verified, false); assert.equal(f.timeWrites().length, 1);
    f.controls.timesheetMismatch = false;
    const reconciled = await f.route("POST", "/api/support/time/" + started.value.id + "/reconcile", staff, {});
    assert.equal(reconciled.status, 200, JSON.stringify(reconciled.value)); assert.equal(reconciled.value.verified, true);
    assert.equal(reconciled.value.saveState, "VERIFIED"); assert.equal(reconciled.value.elapsedSeconds, 60);
    assert.equal(f.timeWrites().length, 1); assert.equal(f.taskWrites().length, 1); assert.equal(f.assignmentWrites().length, 0);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 1);
  }, { workflow: true });
});


async function bindClientMessageAlerts(f, taskId, admin) {
  await f.service.processTicketNotifications({ limit: 10 });
  const current = await f.service.getAssignmentState(f.request(admin), taskId);
  const deliveries = f.inspectDb.prepare(
    "SELECT d.delivery_id,d.provider_id,d.channel,d.status FROM support_ticket_notification_deliveries d " +
    "JOIN support_ticket_notification_events e ON e.erp_site=d.erp_site AND e.event_id=d.event_id " +
    "WHERE d.erp_site=? AND e.task_id=? AND d.erp_user=?").all(SITE, taskId, ADMIN);
  assert.equal(deliveries.length, 2);
  for (const row of deliveries) {
    assert.equal(row.status, "ACCEPTED");
    await f.service.bindTicketCreatedMessageReceipt({
      deliveryId: row.delivery_id, providerMessageId: row.provider_id,
      senderId: row.channel === "whatsapp" ? MESSAGE_SENDER : ADMIN,
      expectedVersion: current.version, expiresMs: Date.now() + 60000,
      ...(row.channel === "email" ? { replyToken: MESSAGE_TOKEN } : {}),
    });
  }
  const waInput = (messageId = "intake-reply-whatsapp", extra = {}) => {
    const rawBody = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [{
      id: MESSAGE_WA.wabaId, changes: [{ field: "messages", value: {
        metadata: { phone_number_id: MESSAGE_WA.phoneNumberId },
        messages: [{ id: messageId, from: MESSAGE_SENDER, type: "text",
          text: { body: "assign to " + STAFF },
          context: { id: deliveries.find(row => row.channel === "whatsapp").provider_id }, ...extra }],
      } }],
    }] }));
    return { rawBody, signature: "sha256=" + createHmac("sha256", MESSAGE_SECRET).update(rawBody).digest("hex") };
  };
  const emailInput = (messageId = "<intake-reply@messaging.intake.test>", extra = {}) => ({
    rawMessage: Buffer.from(JSON.stringify({ messageId, from: ADMIN,
      envelopeTo: "support-reply+" + MESSAGE_TOKEN + "@" + MESSAGE_EMAIL.replyDomain,
      inReplyTo: deliveries.find(row => row.channel === "email").provider_id,
      references: [deliveries.find(row => row.channel === "email").provider_id],
      textBody: "assign to " + STAFF + "\n\n> assign to " + ADMIN, subject: "Re: Support",
      headers: { "Auto-Submitted": "no" }, ...extra })),
    transportContext: { fixtureTrustedIngress: true },
  });
  return { waInput, emailInput, deliveries };
}

test("root ERP composition connects accepted Client alert to signed WhatsApp native ToDo proof and threaded ACK without Client changes", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), admin = await f.login(ADMIN), staff = await f.login(STAFF);
    const intake = await post(f, client, f.payload());
    assert.equal(intake.status, 201);
    const taskId = intake.value.task.id;
    const before = await f.route("GET", "/api/support/tasks/" + taskId, client);
    const alerts = await bindClientMessageAlerts(f, taskId, admin);
    assert.equal(f.todos.length, 0); assert.equal(f.messageSends.length, 0);
    const signed = alerts.waInput();
    await assert.rejects(f.service.receiveWhatsApp({ ...signed, signature: "sha256=" + "0".repeat(64) }),
      error => error.status === 401);
    assert.equal(f.assignmentWrites().length, 0);
    const received = await f.service.receiveWhatsApp(signed);
    const reply = received.results[0];
    assert.equal(reply.state, "VERIFIED", JSON.stringify(reply));
    assert.equal(reply.result.taskId, taskId); assert.equal(reply.result.assignee, STAFF);
    assert.ok(f.todos.some(row => row.name === reply.result.nativeToDoId && row.reference_name === taskId &&
      row.allocated_to === STAFF && row.status === "Open"));
    assert.equal(f.inspectDb.prepare("SELECT approval_state FROM support_client_tickets WHERE erp_task_id=?")
      .get(taskId).approval_state, "APPROVED");
    assert.equal(f.messageSends.length, 0, "Receiving a reply cannot report an unperformed ACK send.");
    const readsBeforeDispatch = f.events.filter(row => row.path === "/api/resource/ToDo" && row.method === "GET").length;
    const sent = await f.service.processSupportMessageDeliveries();
    assert.equal(sent.results.every(row => row.status === "DELIVERED"), true, JSON.stringify(sent));
    assert.equal(f.messageSends.length, 3);
    assert.ok(f.events.filter(row => row.path === "/api/resource/ToDo" && row.method === "GET").length > readsBeforeDispatch);
    const ack = f.messageSends.find(row => row.kind === "ACK");
    assert.equal(ack.payload.inReplyTo, "intake-reply-whatsapp"); assert.equal(ack.payload.result.nativeToDoId, reply.result.nativeToDoId);
    const repeated = (await f.service.receiveWhatsApp(signed)).results[0];
    assert.equal(repeated.result.eventId, reply.result.eventId);
    await f.service.processSupportMessageDeliveries();
    assert.equal(f.messageSends.length, 3); assert.equal(f.assignmentWrites().length, 1); assert.equal(f.taskWrites().length, 1);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 1);
    assert.ok(f.messageBindings.length > 0);
    assert.ok(f.messageBindings.every(scope => scope.erpUser === ADMIN && scope.erpSite === SITE &&
      ["whatsapp", "email"].includes(scope.channel) && scope.senderHash ===
        messageHash(JSON.stringify(scope.channel === "whatsapp" ? MESSAGE_SENDER : ADMIN))));
    assert.deepEqual((await f.route("GET", "/api/support/tasks/" + taskId, client)).value, before.value);
    assert.equal((await f.route("GET", "/api/support/tasks", client)).value.total, 1);
    const time = await f.route("GET", "/api/support/time", staff);
    assert.equal(time.value.catalog.tasks.find(row => row.id === taskId).canStart, true);
    assert.equal((await f.route("POST", "/api/support/tasks/" + taskId + "/assignment", client,
      { requestId: randomUUID(), action: "ASSIGN", assignee: STAFF, expectedVersion: reply.result.version,
        actor: ADMIN, authenticated: true })).status, 403);
  }, { workflow: true, notifications: true, messaging: true });
});

test("root messaging identity rechecks exact contact binding and current Admin across awaited transport work", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), admin = await f.login(ADMIN);
    const intake = await post(f, client, f.payload()); const taskId = intake.value.task.id;
    const alerts = await bindClientMessageAlerts(f, taskId, admin);
    f.controls.messageSenderBound = false;
    await assert.rejects(f.service.receiveWhatsApp(alerts.waInput("intake-contact-revoked")),
      error => error.status === 403);
    assert.equal(f.assignmentWrites().length, 0);
    f.controls.messageSenderBound = true;
    f.controls.messageAfterResolve = async () => { f.users[ADMIN].custom_support_admin = 0; };
    await assert.rejects(f.service.receiveWhatsApp(alerts.waInput("intake-admin-revoked")),
      error => error.status === 403);
    assert.equal(f.assignmentWrites().length, 0);
    f.controls.messageAfterResolve = null; f.users[ADMIN].custom_support_admin = 1;
    const reply = (await f.service.receiveWhatsApp(alerts.waInput("intake-native-approved"))).results[0];
    assert.equal(reply.state, "VERIFIED", JSON.stringify(reply)); assert.equal(f.assignmentWrites().length, 1);
    f.controls.messageBeforePrepare = async () => { f.users[ADMIN].custom_support_admin = 0; };
    const delivery = await f.service.processSupportMessageDeliveries();
    assert.equal(f.messageSends.length, 0, "A revoked author cannot cause an old verified ACK to be sent.");
    assert.ok(delivery.results.every(row => row.status !== "DELIVERED"));
    assert.equal(f.assignmentWrites().length, 1);
    assert.equal((await f.route("GET", "/api/support/tasks/" + taskId, client)).status, 200);
    assert.equal((await f.route("GET", "/api/support/tasks", client)).value.total, 1);
  }, { workflow: true, notifications: true, messaging: true });
});

test("root trusted email and signed WhatsApp share one native assignment and independent correlated confirmations", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), admin = await f.login(ADMIN);
    const intake = await post(f, client, f.payload()); const taskId = intake.value.task.id;
    const alerts = await bindClientMessageAlerts(f, taskId, admin);
    const email = alerts.emailInput();
    await assert.rejects(f.service.receiveTrustedEmail({ ...email, transportContext: { authenticated: true, actor: ADMIN } }),
      error => error.status === 401);
    assert.equal(f.assignmentWrites().length, 0);
    const mailReply = await f.service.receiveTrustedEmail(email);
    assert.equal(mailReply.state, "VERIFIED", JSON.stringify(mailReply));
    assert.equal(mailReply.result.assignee, STAFF, "Only the newest authored line controls the assignment.");
    const waReply = (await f.service.receiveWhatsApp(alerts.waInput("intake-cross-channel"))).results[0];
    assert.equal(waReply.state, "VERIFIED", JSON.stringify(waReply));
    assert.equal(waReply.result.eventId, mailReply.result.eventId);
    assert.equal(f.assignmentWrites().length, 1); assert.equal(f.taskWrites().length, 1);
    assert.equal(f.inspectDb.prepare("SELECT COUNT(*) AS n FROM support_assignment_events").get().n, 1);
    const deliveries = await f.service.processSupportMessageDeliveries();
    assert.equal(deliveries.results.every(row => row.status === "DELIVERED"), true, JSON.stringify(deliveries));
    assert.equal(f.messageSends.length, 4);
    assert.equal(f.messageSends.filter(row => row.kind === "ASSIGNEE").length, 2);
    const mailAck = f.messageSends.find(row => row.kind === "ACK" && row.channel === "email");
    assert.equal(mailAck.payload.inReplyTo, "<intake-reply@messaging.intake.test>");
    const waAck = f.messageSends.find(row => row.kind === "ACK" && row.channel === "whatsapp");
    assert.equal(waAck.payload.inReplyTo, "intake-cross-channel");
    f.restart();
    assert.equal((await f.service.receiveTrustedEmail(email)).result.eventId, mailReply.result.eventId);
    await f.service.processSupportMessageDeliveries();
    assert.equal(f.messageSends.length, 4); assert.equal(f.assignmentWrites().length, 1);
    assert.equal((await f.route("GET", "/api/support/tasks", client)).value.total, 1);
  }, { workflow: true, notifications: true, messaging: true });
});


test("actual Client intake route composes the native ERP contact directory, durable outbox and local WhatsApp adapter exactly once", async t => {
  const root = mkdtempSync(join(tmpdir(), "support-native-alert-composition-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = Date.now(), secondAdmin = "second-admin@intake.test";
  const accountId = "synthetic-existing-whatsapp-account", endpoint = "http://127.0.0.1:18789/tools/invoke";
  const templatesRef = join(root, "templates.json"), requests = [];
  const document = extra => ({ version: 1, application: "support", erpSite: SITE, environment: "DEV",
    reviewed: true, reviewId: "synthetic-native-intake-alert-review", reviewedBy: ADMIN,
    expiresAt: new Date(now + 3600000).toISOString(), ...extra });
  writeFileSync(templatesRef, JSON.stringify(document({ templates: {
    TICKET_CREATED: { whatsapp: { version: "native-client-alert-v1",
      textBody: "New ticket {{payload.ticketId}}: {{payload.subject}}\nERP task {{payload.taskId}}" } },
  } })), { mode: 0o600 });
  const configuration = document({
    recipientSource: { provider: "ERP_USER_DIRECTORY", reviewed: true, erpSite: SITE },
    templatesRef, secretRefs: { "gateway-token": { path: join(root, "gateway-token") } },
    whatsapp: { provider: "OPENCLAW_GATEWAY_HTTP", reviewed: true, accountVerified: true,
      supportRoutingReviewed: true, agentId: "abit-support", sessionKey: "agent:abit-support:support-notifications",
      accountId, endpoint, gatewayTokenRef: "gateway-token", timeoutMs: 5000 },
    dispatchEnabled: true, dispatchApproval: { reviewed: true, reviewId: "synthetic-recipients",
      expiresAt: new Date(now + 3600000).toISOString(), approvedRecipientUserIds: [ADMIN, secondAdmin] },
    worker: { enabled: false, dispatchPolicy: { version: 1, application: "support", erpSite: SITE,
      environment: "DEV", reviewed: true, reviewId: "prospective-only", notBeforeMs: now,
      allowedKinds: ["TICKET_CREATED"], channels: ["whatsapp"] } },
  });
  const messagingFactory = options => createConfiguredSupportMessaging({ ...options, configuration, bindings: {
    resolveSecret: async scope => {
      assert.equal(scope.reference, "gateway-token");
      return "synthetic-native-client-gateway-secret";
    },
    fetch: async (url, init) => {
      assert.equal(url, endpoint);
      const body = JSON.parse(init.body);
      requests.push(body);
      const details = { channel: "whatsapp", accountId, to: body.args.target, via: "gateway",
        result: { runId: body.idempotencyKey, messageId: "native-alert-" + requests.length,
          channel: "whatsapp", toJid: body.args.target.slice(1) + "@s.whatsapp.net" } };
      return json(200, { ok: true, result: { details, content: [{ type: "text", text: JSON.stringify(details) }] } });
    },
  } });
  await withFixture(async f => {
    f.users[ADMIN].mobile_no = "+923000000201";
    f.addAdmin(secondAdmin); f.users[secondAdmin].mobile_no = "+923000000202";
    const admin = await f.login(ADMIN), client = await f.login(CLIENT);
    const current = await f.service.messagingSettings.get(f.request(admin));
    await f.service.messagingSettings.update(f.request(admin), {
      expectedRevision: current.revision, whatsappEnabled: true, emailEnabled: false, workerEnabled: false,
    });
    const payload = f.payload();
    assert.equal((await post(f, client, payload)).status, 201);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.inspectDb.prepare("SELECT count(*) AS n FROM support_ticket_notification_events").get().n, 1);
    assert.equal(requests.length, 0, "The Client commit queues durable intent without sending inside its transaction.");
    const processed = await f.service.processTicketNotifications({ limit: 20, channels: ["whatsapp"] });
    assert.equal(processed.processed, 1);
    assert.equal(processed.events[0].channels.whatsapp.ACCEPTED, 2);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map(request => request.args.target).sort(), ["+923000000201", "+923000000202"]);
    assert.ok(requests.every(request => request.tool === "message" && request.action === "send" &&
      request.agentId === "abit-support" && request.sessionKey === "agent:abit-support:support-notifications" &&
      request.args.accountId === accountId && request.args.message.includes(f.tasks[0].name)));
    assert.equal(new Set(requests.map(request => request.idempotencyKey)).size, 2);
    assert.equal((await post(f, client, payload)).status, 201);
    await f.service.processTicketNotifications({ limit: 20, channels: ["whatsapp"] });
    assert.equal(requests.length, 2);
    assert.equal(f.taskWrites().length, 1);
    assert.equal(f.assignmentWrites().length, 0);
    assert.equal(f.inspectDb.prepare("SELECT count(*) AS n FROM support_transport_intents WHERE state='ACCEPTED'").get().n, 2);
    assert.equal(f.inspectDb.prepare("SELECT count(*) AS n FROM support_transport_intents WHERE channel='email'").get().n, 0);
  }, { messagingFactory });
});


test("ambiguous upload recovery rejects nonmatching, duplicate or already-bound native File evidence", async () => {
  for (const mode of ["name", "size", "hash", "owner", "public", "task", "duplicate", "bound", "unsafe-url"]) {
    await withFixture(async f => {
      const client = await f.login(CLIENT);
      const payload = f.payload({ attachments: [{ fileName: "recovery.txt", contentType: "text/plain",
        contentBase64: Buffer.from("Exact recovery bytes").toString("base64") }] });
      f.controls.uploadMode = "lost";
      const first = await post(f, client, payload);
      assert.equal(first.value.attachmentCount, 0, mode);
      const file = f.files[0];
      if (mode === "name") file.file_name = "different.txt";
      if (mode === "size") file.file_size++;
      if (mode === "hash") file.bytes = Buffer.alloc(file.bytes.length, 120);
      if (mode === "owner") file.owner = OTHER;
      if (mode === "public") file.is_private = 0;
      if (mode === "task") file.attached_to_name = "ANOTHER-TASK";
      if (mode === "unsafe-url") file.file_url = "/private/files/%2e%2e/unrelated";
      if (mode === "duplicate") f.files.push({ ...file, name: "SECOND-EXACT-FILE", file_url: "/private/files/second-exact.txt" });
      if (mode === "bound") {
        // Model a durable receipt already owned by another intake. Recovery
        // must not claim its File ID for this request's otherwise identical data.
        f.inspectDb.prepare(`INSERT INTO support_client_intake_files
          (erp_site,request_id,file_index,file_name,content_type,byte_size,content_hash,content_base64,state,file_id,updated_ms)
          SELECT erp_site,?,file_index,file_name,content_type,byte_size,content_hash,content_base64,'VERIFIED',?,updated_ms
          FROM support_client_intake_files WHERE erp_site=? AND request_id=?`).run(randomUUID(), file.name, SITE, payload.requestId);
      }
      f.restart();
      const before = f.events.length;
      const receipt = await status(f, client, payload.requestId);
      assert.equal(receipt.status, 200, mode);
      assert.equal(receipt.value.result.attachmentCount, 0, mode);
      assert.equal(receipt.value.result.attachmentErrors.length, 1, mode);
      assert.equal(f.inspectDb.prepare("SELECT state FROM support_client_intake_files WHERE erp_site=? AND request_id=? AND file_index=0")
        .get(SITE, payload.requestId).state, "UNCERTAIN", mode);
      assert.ok(f.events.slice(before).every(event => event.method === "GET"), mode);
      assert.equal((await post(f, client, payload)).value.attachmentCount, 0, mode);
      assert.equal(f.uploadCount, 1, mode);
      assert.equal(f.taskWrites().length, 1, mode);
    });
  }
});

test("an observed native File ID survives readback failure and is preferred during exact recovery", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT);
    const payload = f.payload({ attachments: [{ fileName: "known-id.txt", contentType: "text/plain",
      contentBase64: Buffer.from("Known acknowledgement bytes").toString("base64") }] });
    f.controls.onGet = url => {
      if (url.pathname.startsWith("/api/resource/File/")) throw new Error("Synthetic File readback unavailable");
    };
    const first = await post(f, client, payload);
    assert.equal(first.value.attachmentCount, 0);
    const intent = f.inspectDb.prepare("SELECT state,file_id FROM support_client_intake_files WHERE erp_site=? AND request_id=?")
      .get(SITE, payload.requestId);
    assert.equal(intent.state, "UNCERTAIN");
    assert.equal(intent.file_id, f.files[0].name);
    f.controls.onGet = null;
    f.files.push({ ...f.files[0], name: "OTHER-IDENTICAL-FILE", file_url: "/private/files/other-identical.txt" });
    f.restart();
    const before = f.events.length;
    const recovered = await status(f, client, payload.requestId);
    assert.equal(recovered.value.result.attachmentCount, 1);
    assert.deepEqual(recovered.value.result.attachmentErrors, []);
    assert.equal(f.events.slice(before).some(event => event.path === "/api/resource/File"), false,
      "A preserved native acknowledgement must not be replaced by a filename search.");
    assert.equal(f.uploadCount, 1);
    assert.equal(f.taskWrites().length, 1);
  });
});

test("attachment recovery rechecks the original creator and current Project/Customer scope before native File reads", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT), other = await f.login(OTHER);
    const payload = f.payload({ attachments: [{ fileName: "private.txt", contentType: "text/plain",
      contentBase64: Buffer.from("Private original creator bytes").toString("base64") }] });
    f.controls.uploadMode = "lost";
    await post(f, client, payload);
    let before = f.events.length;
    assert.equal((await status(f, other, payload.requestId)).status, 403);
    assert.equal(f.events.slice(before).some(event => /\/File(?:\/|$)|\/files\//.test(event.path)), false);
    f.projects.find(project => project.name === PROJECT).custom_support_customer = FOREIGN;
    before = f.events.length;
    assert.equal((await status(f, client, payload.requestId)).status, 403);
    assert.equal(f.events.slice(before).some(event => /\/File(?:\/|$)|\/files\//.test(event.path)), false);
    assert.equal(f.inspectDb.prepare("SELECT lease_token FROM support_client_intakes WHERE erp_site=? AND request_id=?")
      .get(SITE, payload.requestId).lease_token, null);
    assert.equal(f.uploadCount, 1); assert.equal(f.taskWrites().length, 1);
  });
});
