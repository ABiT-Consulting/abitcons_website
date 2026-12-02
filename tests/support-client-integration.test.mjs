import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createErpSupportService } from "../server/erp-support.js";
import { createWorkItemRegistry } from "../server/support-work-items.js";
import { createApplicationRegistry } from "../server/support-applications.js";
import { createSupportV2Routes } from "../server/support-v2-routes.js";

const SITE = "https://client-intake-erp.test";
const CLIENT = "client@intake.test", OTHER = "other@intake.test";
const ADMIN = "admin@intake.test", STAFF = "assignee@intake.test";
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
  const tasks = [], files = [], events = [], sends = [], todos = [];
  const controls = { taskMode: "success", mismatch: false, uploadMode: "success", afterTaskWrite: null,
    onGet: null, missingWhatsapp: false, beforePrepare: null };
  let sequence = 0, uploads = 0, service, inspectDb, workItems, applications, routes;
  const matches = (row, filters) => filters.every(([field, op, value]) => op === "=" ? row[field] === value :
    op === "in" ? value.includes(row[field]) : op === "!=" ? row[field] !== value : false);
  globalThis.fetch = async (input, options = {}) => {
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
      return json(200, { message: match ? decodeURIComponent(match[1]) : "Guest" });
    }
    if (url.pathname === "/api/resource/Task" && method === "POST") {
      const task = { ...body, name: "INTAKE-TASK-" + (++sequence), modified: "2026-12-02T10:00:00Z", _assign: "[]" };
      tasks.push(task);
      await controls.afterTaskWrite?.(task);
      if (controls.taskMode === "lost") throw new Error("Synthetic lost create response");
      return json(200, { data: task });
    }
    if (url.pathname === "/api/method/upload_file" && method === "POST") {
      uploads++;
      assert.equal(options.body.get("doctype"), "Task");
      assert.equal(options.body.get("is_private"), "1");
      const taskId = options.body.get("docname"), blob = options.body.get("file");
      assert.equal(workItems.get(taskId)?.origin, "CLIENT_TICKET", "Verified visible mapping must precede upload.");
      const file = { name: "INTAKE-FILE-" + uploads, file_name: blob.name,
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
        type === "ToDo" ? todos : ["Comment", "Communication"].includes(type) ? [] : null;
      if (rows) {
        if (id) {
          let row = rows.find(row => row.name === id);
          if (type === "Task" && controls.mismatch && row) row = { ...row, project: OTHER_PROJECT };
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
        idempotencyKey: scope.idempotencyKey, status: "ACCEPTED", providerId: "synthetic-" + sends.length };
    },
    supportsIdempotency: () => true,
  } : null;
  const openService = () => {
    service = createErpSupportService({ rootDir: root, ticketNotifications: transport,
      ...(config.timer ? { internalTaskTimer: { available: true, supportsIdempotency: true,
        start: async () => { throw new Error("This eligibility test must never start a timer."); } } } : {}) });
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
      const response = {};
      const handled = await routes(request, response, new URL(path, "http://fixture.test"));
      return { handled, ...response };
    };
    const login = principal => service.login(principal, "fixture-password");
    const payload = extra => ({ requestId: randomUUID(), subject: "Client intake fixture",
      message: "Exact Client request details", priority: "2", projectId: PROJECT, attachments: [], ...extra });
    await run({ root, dbPath, users, projects, tasks, files, events, sends, todos, controls, workItems, applications, application,
      route, login, payload, get service() { return service; },
      restart() { service.close(); openService(); }, get uploadCount() { return uploads; },
      taskWrites: () => events.filter(event => event.method === "POST" && event.path === "/api/resource/Task"),
      addAdmin(name) { users[name] = user(name, { custom_support_admin: 1 }); },
    });
  } finally {
    service?.close(); inspectDb?.close(); globalThis.fetch = previousFetch;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}
const post = (f, identity, payload) => f.route("POST", "/api/support/tickets", identity, payload);
const status = (f, identity, id) => f.route("GET", "/api/support/ticket-intake/" + id, identity);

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

test("uncertain attachment acknowledgement reports a file exception and never recreates Task or upload", async () => {
  await withFixture(async f => {
    const client = await f.login(CLIENT); f.controls.uploadMode = "lost";
    const payload = f.payload({ attachments: [{ fileName: "uncertain.txt", contentType: "text/plain",
      contentBase64: Buffer.from("Uncertain upload fixture").toString("base64") }] });
    const result = await post(f, client, payload);
    assert.equal(result.status, 201); assert.equal(result.value.attachmentCount, 0);
    assert.equal(result.value.attachmentErrors.length, 1);
    f.controls.uploadMode = "success"; f.restart();
    assert.equal((await post(f, client, payload)).value.attachmentErrors.length, 1);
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
