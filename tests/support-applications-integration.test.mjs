import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { createErpSupportService } from "../server/erp-support.js";
import { createSupportV2Routes } from "../server/support-v2-routes.js";
import { createWorkItemRegistry } from "../server/support-work-items.js";

const SITE = "https://application-erp.test";
const ADMIN = "admin@apps.test";
const STAFF = "assignee@apps.test";
const CLIENT = "client@apps.test";
const DISABLED = "disabled@apps.test";
const UNENROLLED = "unenrolled@apps.test";
const COMPANY = "Fixture Company A";
const OTHER_COMPANY = "Fixture Company B";
const PROJECT = "PROJECT-APP-A";
const OTHER_PROJECT = "PROJECT-APP-B";
const TASKS = { own: "TASK-APP-OWN", unassigned: "TASK-APP-UNASSIGNED", client: "TASK-APP-CLIENT", foreign: "TASK-APP-FOREIGN", legacy: "TASK-APP-LEGACY" };
const json = (status, value, headers = {}) => new Response(JSON.stringify(value), {
  status, headers: { "content-type": "application/json", ...headers },
});

async function withFixture(run) {
  const directory = mkdtempSync(join(tmpdir(), "support-applications-fixture-"));
  const dbPath = join(directory, "candidate.sqlite");
  const enrollmentPath = join(directory, "enrollments.json");
  const envKeys = ["ERPNEXT_SUPPORT_URL", "ERPNEXT_SUPPORT_API_KEY", "ERPNEXT_SUPPORT_API_SECRET",
    "SUPPORT_SESSION_DB", "SUPPORT_ENROLLMENTS_FILE", "SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE",
    "SUPPORT_SESSION_TTL_HOURS"];
  const oldEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  Object.assign(process.env, {
    ERPNEXT_SUPPORT_URL: SITE, ERPNEXT_SUPPORT_API_KEY: "fixture-key",
    ERPNEXT_SUPPORT_API_SECRET: "fixture-secret", SUPPORT_SESSION_DB: dbPath,
    SUPPORT_ENROLLMENTS_FILE: enrollmentPath, SUPPORT_SESSION_TTL_HOURS: "8",
  });
  delete process.env.SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE;
  const manifest = {
    version: 1, erpSite: SITE, reviewId: "fixture-staff-v1", reviewedBy: "reviewer@apps.test",
    principals: [STAFF, DISABLED].map(erpUser => ({ erpUser, accountKind: "Staff", enabled: true })),
  };
  writeFileSync(enrollmentPath, JSON.stringify(manifest));
  const user = (name, overrides = {}) => ({
    name, username: name.split("@")[0], full_name: name, email: name,
    enabled: 1, custom_support_portal_enabled: 1, custom_support_admin: 0,
    custom_support_customer: "", ...overrides,
  });
  const users = {
    [ADMIN]: user(ADMIN, { custom_support_admin: 1 }),
    [STAFF]: user(STAFF),
    [CLIENT]: user(CLIENT, { custom_support_customer: "Fixture Client Customer" }),
    [DISABLED]: user(DISABLED, { enabled: 0 }),
    [UNENROLLED]: user(UNENROLLED),
  };
  const companies = [
    { name: COMPANY, company_name: COMPANY, abbr: "FCA", is_group: 0, disabled: 0 },
    { name: OTHER_COMPANY, company_name: OTHER_COMPANY, abbr: "FCB", is_group: 0, disabled: 0 },
  ];
  const projects = [
    { name: PROJECT, project_name: "Application Project A", company: COMPANY,
      is_active: "Yes", status: "Open", custom_support_customer: "" },
    { name: OTHER_PROJECT, project_name: "Application Project B", company: OTHER_COMPANY,
      is_active: "Yes", status: "Open", custom_support_customer: "" },
    { name: "PROJECT-INACTIVE", project_name: "Inactive Project", company: COMPANY,
      is_active: "No", status: "Cancelled", custom_support_customer: "" },
  ];
  const tasks = Object.entries(TASKS).map(([kind, name]) => ({
    name, project: kind === "foreign" ? OTHER_PROJECT : PROJECT, subject: name,
    status: "Open", description: "Synthetic application fixture", _assign: "[]",
  }));
  const todos = [{ name: "TODO-APP-OWN", allocated_to: STAFF, reference_type: "Task",
    reference_name: TASKS.own, status: "Open" }];
  const events = [];
  const controls = { wrongUserRead: false, returnExtraRows: false, onGet: null };
  let service, inspectDb, registry;
  const matches = (row, filters) => filters.every(([field, operator, value]) =>
    operator === "=" ? row[field] === value : operator === "in" ? value.includes(row[field])
      : operator === "!=" ? row[field] !== value : true);
  const page = (rows, url) => rows.slice(Number(url.searchParams.get("limit_start") || 0),
    Number(url.searchParams.get("limit_start") || 0) + Number(url.searchParams.get("limit_page_length") || 500));
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const method = options.method || "GET";
    const filters = JSON.parse(url.searchParams.get("filters") || "[]");
    events.push({ method, path: url.pathname, origin: url.origin, filters });
    assert.equal(url.origin, SITE, "Every request must stay inside the synthetic fixture.");
    if (method === "GET") controls.onGet?.(url);
    if (url.pathname === "/api/method/login") {
      const form = new URLSearchParams(String(options.body));
      const principal = form.get("usr");
      if (!users[principal] || form.get("pwd") !== "fixture-password") return json(401, { message: "Denied" });
      return json(200, { message: "Logged In" }, {
        "set-cookie": "sid=fixture-" + encodeURIComponent(principal) + "; Path=/; HttpOnly",
      });
    }
    if (url.pathname === "/api/method/frappe.auth.get_logged_user") {
      const match = String(options.headers?.Cookie || "").match(/sid=fixture-([^;]+)/);
      return json(200, { message: match ? decodeURIComponent(match[1]) : "Guest" });
    }
    const resource = url.pathname.match(/^\/api\/resource\/([^/]+)(?:\/(.+))?$/);
    if (resource && method === "GET") {
      const type = decodeURIComponent(resource[1]);
      const id = resource[2] ? decodeURIComponent(resource[2]) : null;
      const collection = type === "User" ? Object.values(users)
        : type === "Company" ? companies : type === "Project" ? projects
          : type === "Task" ? tasks : type === "ToDo" ? todos : null;
      if (collection) {
        if (id) {
          const row = controls.wrongUserRead && type === "User" && id === STAFF
            ? users[ADMIN] : collection.find(row => row.name === id);
          return row ? json(200, { data: row }) : json(404, {});
        }
        return json(200, { data: page(controls.returnExtraRows ? collection : collection.filter(row => matches(row, filters)), url) });
      }
    }
    throw new Error("Unexpected write or unmocked route: " + method + " " + url.pathname);
  };
  try {
    service = createErpSupportService({ rootDir: directory });
    inspectDb = new DatabaseSync(dbPath);
    registry = createWorkItemRegistry({ db: inspectDb, erpSite: SITE });
    for (const [kind, erpTaskId] of Object.entries(TASKS)) {
      registry.record({ erpTaskId, origin: kind === "client" ? "CLIENT_TICKET"
        : kind === "legacy" ? "ERP_IMPORT" : "INTERNAL", customerVisible: kind === "client" },
      { actor: ADMIN, reason: "Synthetic application task fixture" });
    }
    const login = async principal => {
      const identity = await service.login(principal, "fixture-password");
      return { identity, request: { method: "GET", headers: { authorization: "Bearer " + identity.sessionToken } } };
    };
    const sendJson = (response, status, value) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const routes = createSupportV2Routes({ service, sendJson, readJsonBody: async request => request.fixtureBody ?? {} });
    const streamRoutes = createSupportV2Routes({ service, sendJson });
    const route = async (path, request, { method = "GET", body, rawBody, realStream = false, contentType = "application/json" } = {}) => {
      const response = {
        status: null, headers: {}, bytes: Buffer.alloc(0),
        writeHead(status, headers) { this.status = status; this.headers = headers; },
        end(value) { this.bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? "")); },
      };
      const activeRequest = realStream
        ? Object.assign(Readable.from([rawBody ?? JSON.stringify(body ?? {})]), request, {
          method, headers: { ...request?.headers, "content-type": contentType },
        })
        : { ...request, method, fixtureBody: body };
      const handled = await (realStream ? streamRoutes : routes)(activeRequest, response,
        new URL(path, "http://fixture-local.test"));
      return { ...response, handled, text: response.bytes.toString(),
        value: response.bytes.length ? JSON.parse(response.bytes.toString()) : null };
    };
    const snapshot = () => inspectDb.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'support_application%' OR name LIKE 'support_task_application%' OR name='support_work_item_applications') ORDER BY name"
    ).all().map(({ name }) => ({
      name, rows: inspectDb.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '" ORDER BY 1').all(),
    }));
    await run({ service, login, route, snapshot, users, companies, projects, events,
      controls, manifest, enrollmentPath, inspectDb, directory, tasks, todos, registry });
  } finally {
    service?.close();
    inspectDb?.close();
    globalThis.fetch = oldFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

async function prepared(f) {
  const { request } = await f.login(ADMIN);
  const result = await f.route("/api/support/applications", request);
  assert.equal(result.status, 200);
  assert.equal(result.handled, true);
  const category = result.value.categories[0].id;
  const body = {
    code: "APP_FIXTURE", name: "Fixture Application", category, owner: STAFF,
    company: COMPANY, projectIds: [PROJECT], reason: "Synthetic reviewed application setup",
  };
  return { request, result: result.value, body };
}
async function create(f, request, body) {
  const result = await f.route("/api/support/applications", request, { method: "POST", body });
  assert.equal(result.status, 201, result.text);
  assert.ok(result.value.application.id);
  return result.value.application;
}
async function deniedWithoutWrite(f, operation, expected = [403, 404, 422]) {
  const before = f.snapshot(), eventStart = f.events.length;
  const result = await operation();
  assert.ok(expected.includes(result.status), "Expected denial, received " + result.status + ": " + result.text);
  assert.deepEqual(f.snapshot(), before, "Denied request changed the application registry or its history.");
  assert.equal(f.events.slice(eventStart).some(event => event.method !== "GET"), false);
  return result;
}

test("Admin application menu returns current company/project/category options and eligible canonical owners", async () => {
  await withFixture(async f => {
    const { result } = await prepared(f);
    assert.equal(result.accountKind, "Staff");
    assert.equal(result.roles.includes("Admin"), true);
    assert.equal(result.categories.length, 8);
    assert.equal(new Set(result.categories.map(row => row.id)).size, 8);
    assert.deepEqual(result.companies.map(row => row.id).sort(), [COMPANY, OTHER_COMPANY].sort());
    assert.deepEqual(result.projects.map(row => row.id).sort(), [PROJECT, OTHER_PROJECT].sort());
    assert.deepEqual(result.owners.map(row => row.erpUser).sort(), [ADMIN, STAFF].sort());
    assert.equal(JSON.stringify(result).includes(DISABLED), false);
    assert.equal(JSON.stringify(result).includes(UNENROLLED), false);
  });
});

test("Admin create, list, update and archive workflow persists the same application identity", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    const created = await create(f, request, body);
    assert.equal(created.code, body.code);
    assert.equal(created.company, COMPANY);
    assert.equal(created.owner, STAFF);
    assert.equal(created.state, "ACTIVE");
    assert.deepEqual(created.projectIds, [PROJECT]);
    assert.equal(created.isSystem, false);
    assert.equal(created.revision, 1);
    let listing = await f.route("/api/support/applications", request);
    assert.deepEqual(listing.value.applications.find(row => row.id === created.id), created);
    const updated = await f.route("/api/support/applications/" + encodeURIComponent(created.id), request, {
      method: "PATCH", body: {
        name: "Revised Application", category: body.category, owner: ADMIN, state: "ARCHIVED",
        projectIds: [PROJECT], reason: "Synthetic archive review", expectedRevision: created.revision,
      },
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.value.application.id, created.id);
    assert.equal(updated.value.application.code, created.code);
    assert.equal(updated.value.application.company, created.company);
    assert.equal(updated.value.application.owner, ADMIN);
    assert.equal(updated.value.application.state, "ARCHIVED");
    assert.equal(updated.value.application.revision, 2);
    listing = await f.route("/api/support/applications", request);
    assert.deepEqual(listing.value.applications.find(row => row.id === created.id), updated.value.application);
  });
});

test("Client and ordinary Assignee cannot list, create or edit applications, even with forged Admin claims", async () => {
  await withFixture(async f => {
    const { request: admin, body } = await prepared(f);
    const app = await create(f, admin, body);
    for (const principal of [CLIENT, STAFF]) {
      const { request } = await f.login(principal);
      await deniedWithoutWrite(f, () => f.route("/api/support/applications", request), [403]);
      await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, {
        method: "POST", body: { ...body, code: "FORGED_ADMIN", roles: ["Admin"], isSupportAdmin: true },
      }), [403]);
      await deniedWithoutWrite(f, () => f.route("/api/support/applications/" + encodeURIComponent(app.id), request, {
        method: "PATCH", body: { name: "Unauthorized edit", expectedRevision: app.revision, reason: "Denied", roles: ["Admin"] },
      }), [403]);
    }
  });
});

test("revoked or disabled Admin is rejected before any application write with an existing session", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    const app = await create(f, request, body);
    f.users[ADMIN].custom_support_admin = 0;
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request), [403]);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, { method: "POST", body }), [403]);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications/" + encodeURIComponent(app.id), request, {
      method: "PATCH", body: { name: "Stale Admin edit", expectedRevision: app.revision, reason: "Denied" },
    }), [403]);
    f.users[ADMIN].custom_support_admin = 1;
    f.users[ADMIN].enabled = 0;
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, { method: "POST", body }), [403]);
  });
});

test("Admin permission revoked during asynchronous ERP option lookup is checked again before persistence", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    let revoked = false;
    f.controls.onGet = url => {
      if (!revoked && /\/api\/resource\/(Company|Project)(\/|$)/.test(url.pathname)) {
        revoked = true;
        f.users[ADMIN].custom_support_admin = 0;
      }
    };
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, { method: "POST", body }), [403]);
    assert.equal(revoked, true, "Mutation must validate current ERP company/project records.");
  });
});

test("application owner must be an exact current enabled Staff or Admin principal", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    for (const owner of [CLIENT, DISABLED, UNENROLLED, "assignee", "assignee@other.test"]) {
      await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, {
        method: "POST", body: { ...body, owner },
      }));
    }
    f.controls.wrongUserRead = true;
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, { method: "POST", body }));
  });
});

test("owner enrollment removal between opening the form and saving rejects the mutation", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    writeFileSync(f.enrollmentPath, JSON.stringify({ ...f.manifest, reviewId: "fixture-staff-revoked", principals: [] }));
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, { method: "POST", body }));
  });
});

test("company and project validation rejects inactive, foreign and missing current ERP records", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    f.controls.returnExtraRows = true;
    for (const patch of [
      { company: "Missing Company" }, { projectIds: [OTHER_PROJECT] },
      { projectIds: ["PROJECT-INACTIVE"] }, { projectIds: ["project-app-a"] },
      { projectIds: ["PROJECT-UNKNOWN"] },
    ]) {
      await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, {
        method: "POST", body: { ...body, ...patch },
      }));
    }
    f.projects.find(row => row.name === PROJECT).company = OTHER_COMPANY;
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, { method: "POST", body }));
    f.projects.find(row => row.name === PROJECT).company = COMPANY;
    f.companies.splice(f.companies.findIndex(row => row.name === COMPANY), 1);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, { method: "POST", body }));
  });
});

test("immutable fields, unsupported categories and browser role properties cannot change an application", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    for (const patch of [{ category: "Unknown platform" }, { roles: ["Admin"] }, { state: "ARCHIVED" }]) {
      await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, {
        method: "POST", body: { ...body, ...patch },
      }), [422]);
    }
    const app = await create(f, request, body);
    for (const patch of [{ code: "RENAMED" }, { company: OTHER_COMPANY }, { isSupportAdmin: true }]) {
      await deniedWithoutWrite(f, () => f.route("/api/support/applications/" + encodeURIComponent(app.id), request, {
        method: "PATCH", body: { ...patch, expectedRevision: app.revision, reason: "Denied immutable change" },
      }), [422]);
    }
  });
});

test("stale application revision returns conflict and preserves the accepted update and history", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    const app = await create(f, request, body);
    const path = "/api/support/applications/" + encodeURIComponent(app.id);
    const current = await f.route(path, request, { method: "PATCH", body: {
      name: "Accepted update", expectedRevision: app.revision, reason: "First reviewer update",
    } });
    assert.equal(current.status, 200, current.text);
    await deniedWithoutWrite(f, () => f.route(path, request, { method: "PATCH", body: {
      name: "Stale overwrite", expectedRevision: app.revision, reason: "Old form",
    } }), [409]);
    const listing = await f.route("/api/support/applications", request);
    assert.equal(listing.value.applications.find(row => row.id === app.id).name, "Accepted update");
  });
});

test("real JSON stream routes create/update correctly and malformed or oversized bodies never write", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    const created = await f.route("/api/support/applications", request, {
      method: "POST", body, realStream: true,
    });
    assert.equal(created.status, 201, created.text);
    const app = created.value.application;
    const path = "/api/support/applications/" + encodeURIComponent(app.id);
    const patched = await f.route(path, request, { method: "PATCH", realStream: true, body: {
      name: "Stream updated", expectedRevision: app.revision, reason: "Stream fixture update",
    } });
    assert.equal(patched.status, 200, patched.text);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, {
      method: "POST", realStream: true, rawBody: "{broken",
    }), [400]);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, {
      method: "POST", realStream: true, body, contentType: "text/plain",
    }), [415]);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, {
      method: "POST", realStream: true, rawBody: JSON.stringify({ text: "x".repeat(65537) }),
    }), [413]);
  });
});

test("unauthenticated and unsupported application API requests never mutate the registry", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", { headers: {} }), [401]);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", { headers: {} }, {
      method: "POST", body,
    }), [401]);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications", request, {
      method: "DELETE",
    }), [405]);
    await deniedWithoutWrite(f, () => f.route("/api/support/applications/%ZZ", request, {
      method: "PATCH", body: { expectedRevision: 1, reason: "Invalid path" },
    }), [400]);
  });
});

test("task application metadata is available only to authorized Staff and the current exact assignee", async () => {
  await withFixture(async f => {
    const { request: admin, body } = await prepared(f);
    const app = await create(f, admin, body);
    const { request: client } = await f.login(CLIENT);
    for (const task of [TASKS.client, TASKS.own]) {
      await deniedWithoutWrite(f, () => f.route("/api/support/tasks/" + task + "/application", client), [403]);
    }
    const { request: staff } = await f.login(STAFF);
    const own = await f.route("/api/support/tasks/" + TASKS.own + "/application", staff);
    assert.equal(own.status, 200, own.text);
    assert.equal(own.value.erpTaskId, TASKS.own);
    assert.equal(own.value.primary, null);
    assert.deepEqual(own.value.applications.map(row => row.id), [app.id]);
    await deniedWithoutWrite(f, () => f.route("/api/support/tasks/" + TASKS.unassigned + "/application", staff), [404]);
    await deniedWithoutWrite(f, () => f.route("/api/support/tasks/" + TASKS.own + "/application", staff, {
      method: "PATCH", body: { applicationId: app.id, expectedRevision: 0, reason: "Assignee cannot administer attribution" },
    }), [403]);
    f.todos[0].status = "Closed";
    await deniedWithoutWrite(f, () => f.route("/api/support/tasks/" + TASKS.own + "/application", staff), [404]);
  });
});

test("Admin task attribution uses authoritative WorkItem origin, ERP task/project/company and active application mapping", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    const app = await create(f, request, body);
    const path = "/api/support/tasks/" + TASKS.own + "/application";
    await deniedWithoutWrite(f, () => f.route(path, request, {
      method: "PATCH", body: { expectedRevision: 0, reason: "Internal work needs an application" },
    }), [422]);
    for (const spoof of [{ origin: "ERP_IMPORT" }, { company: OTHER_COMPANY }, { projectId: OTHER_PROJECT }]) {
      await deniedWithoutWrite(f, () => f.route(path, request, {
        method: "PATCH", body: { applicationId: app.id, expectedRevision: 0, reason: "Forged scope", ...spoof },
      }), [422]);
    }
    const assigned = await f.route(path, request, {
      method: "PATCH", body: { applicationId: app.id, expectedRevision: 0, reason: "Reviewed application attribution" },
    });
    assert.equal(assigned.status, 200, assigned.text);
    assert.equal(assigned.value.primary.applicationId, app.id);
    assert.equal(assigned.value.primary.erpTaskId, TASKS.own);
    assert.equal(assigned.value.primary.company, COMPANY);
    assert.equal(assigned.value.primary.projectId, PROJECT);
    assert.equal(assigned.value.primary.origin, "INTERNAL");
    assert.equal(assigned.value.primary.revision, 1);
    await deniedWithoutWrite(f, () => f.route("/api/support/tasks/" + TASKS.foreign + "/application", request, {
      method: "PATCH", body: { applicationId: app.id, expectedRevision: 0, reason: "Cross-company application denied" },
    }), [409]);
    const derived = await f.route("/api/support/tasks/" + TASKS.legacy + "/application", request, {
      method: "PATCH", body: { expectedRevision: 0, reason: "Unique application inferred for legacy work" },
    });
    assert.equal(derived.status, 200, derived.text);
    assert.equal(derived.value.primary.applicationId, app.id);
    assert.equal(derived.value.primary.origin, "ERP_IMPORT");
    const archived = await f.route("/api/support/applications/" + encodeURIComponent(app.id), request, {
      method: "PATCH", body: { state: "ARCHIVED", expectedRevision: app.revision, reason: "Application retired" },
    });
    assert.equal(archived.status, 200, archived.text);
    await deniedWithoutWrite(f, () => f.route("/api/support/tasks/" + TASKS.unassigned + "/application", request, {
      method: "PATCH", body: { applicationId: app.id, expectedRevision: 0, reason: "Archived mapping denied" },
    }), [409]);
    const after = await f.route(path, request);
    assert.equal(after.status, 200);
    assert.equal(after.value.primary.applicationId, app.id, "Archive preserves historical primary attribution.");
  });
});

test("stale task application revision cannot overwrite the current primary attribution", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    const first = await create(f, request, body);
    const second = await create(f, request, { ...body, code: "APP_SECOND", name: "Second application" });
    const path = "/api/support/tasks/" + TASKS.own + "/application";
    const one = await f.route(path, request, { method: "PATCH", body: {
      applicationId: first.id, expectedRevision: 0, reason: "First attribution",
    } });
    assert.equal(one.status, 200, one.text);
    const two = await f.route(path, request, { method: "PATCH", body: {
      applicationId: second.id, expectedRevision: one.value.primary.revision, reason: "Reviewed future attribution change",
    } });
    assert.equal(two.status, 200, two.text);
    await deniedWithoutWrite(f, () => f.route(path, request, { method: "PATCH", body: {
      applicationId: first.id, expectedRevision: one.value.primary.revision, reason: "Stale form overwrite",
    } }), [409]);
    const readback = await f.route(path, request);
    assert.equal(readback.value.primary.applicationId, second.id);
    assert.equal(readback.value.primary.revision, two.value.primary.revision);
  });
});

test("last task reread cannot bypass Admin revocation or change the authoritative primary project scope", async () => {
  await withFixture(async f => {
    const { request, body } = await prepared(f);
    const app = await create(f, request, body);
    const path = "/api/support/tasks/" + TASKS.own + "/application";
    let taskReads = 0;
    f.controls.onGet = url => {
      if (url.pathname === "/api/resource/Task/" + TASKS.own && ++taskReads === 2) {
        f.users[ADMIN].custom_support_admin = 0;
      }
    };
    await deniedWithoutWrite(f, () => f.route(path, request, {
      method: "PATCH", body: { applicationId: app.id, expectedRevision: 0, reason: "Late revocation fixture" },
    }), [403]);
    assert.equal(taskReads, 2);
    f.users[ADMIN].custom_support_admin = 1;
    taskReads = 0;
    f.controls.onGet = url => {
      if (url.pathname === "/api/resource/Task/" + TASKS.own && ++taskReads === 2) {
        f.tasks.find(row => row.name === TASKS.own).project = OTHER_PROJECT;
      }
    };
    await deniedWithoutWrite(f, () => f.route(path, request, {
      method: "PATCH", body: { applicationId: app.id, expectedRevision: 0, reason: "Late project change fixture" },
    }), [409]);
    assert.equal(taskReads, 2);
  });
});
