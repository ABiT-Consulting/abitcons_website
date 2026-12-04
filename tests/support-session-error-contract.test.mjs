import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createErpSupportService } from "../server/erp-support.js";
import { createSupportV2Routes, supportWorkspaceErrorFields } from "../server/support-v2-routes.js";

const SITE = "https://erp-session-contract.test";
const USER = "admin@session-fixture.test";
const UNAVAILABLE = "SUPPORT_IDENTITY_VERIFICATION_UNAVAILABLE";
const response = (status, body, signedIn = false) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json",
    ...(signedIn ? { "set-cookie": "sid=synthetic-session-contract; Path=/; HttpOnly" } : {}) },
});

async function withSessionFixture(run) {
  const directory = mkdtempSync(join(tmpdir(), "support-session-contract-"));
  const database = join(directory, "session-contract.sqlite");
  const environment = {
    ERPNEXT_SUPPORT_URL: SITE, ERPNEXT_SUPPORT_API_KEY: "fixture-key",
    ERPNEXT_SUPPORT_API_SECRET: "fixture-secret", SUPPORT_SESSION_DB: database,
    SUPPORT_ENROLLMENTS_FILE: "", SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE: "",
    SUPPORT_SESSION_TTL_HOURS: "8",
  };
  const originalEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  Object.assign(process.env, environment);
  const state = { passwordStatus: 200, identityStatus: 200, enabled: 1, supportAdmin: 1 };
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, SITE, "This fixture must never reach another ERP site.");
    const method = options.method || "GET";
    calls.push({ path: url.pathname, method });
    if (url.pathname === "/api/method/login") {
      assert.equal(method, "POST");
      const form = new URLSearchParams(String(options.body));
      assert.equal(form.get("usr"), USER);
      assert.equal(form.get("pwd"), "fixture-password");
      return state.passwordStatus === 200
        ? response(200, { message: "Logged In" }, true)
        : response(state.passwordStatus, { message: "Synthetic password rejected" });
    }
    if (url.pathname === "/api/method/frappe.auth.get_logged_user") {
      assert.equal(method, "GET");
      assert.equal(options.headers.Cookie, "sid=synthetic-session-contract");
      return response(200, { message: USER });
    }
    if (url.pathname === "/api/resource/User/" + encodeURIComponent(USER)) {
      assert.equal(method, "GET");
      assert.equal(options.headers.Authorization, "token fixture-key:fixture-secret");
      assert.equal(options.headers.Cookie, undefined, "Named principals must not use another user's ERP session.");
      if (state.identityStatus !== 200)
        return response(state.identityStatus, { message: "Synthetic upstream private diagnostic" });
      return response(200, { data: { name: USER, email: USER, username: "admin",
        full_name: "Fixture Admin", enabled: state.enabled,
        custom_support_admin: state.supportAdmin, custom_support_portal_enabled: 0 } });
    }
    throw new Error("Unexpected synthetic ERP route: " + url.pathname);
  };
  let service, db;
  try {
    service = createErpSupportService({ rootDir: directory });
    db = new DatabaseSync(database);
    const login = async () => {
      const identity = await service.login(USER, "fixture-password");
      return { identity, request: { method: "GET", headers: { authorization: "Bearer " + identity.sessionToken } } };
    };
    await run({ service, db, calls, state, login });
  } finally {
    service?.close();
    db?.close();
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

test("service-token identity rejection during sign-in is unavailable and creates no Support session", async () => {
  await withSessionFixture(async ({ service, state, db, calls }) => {
    state.identityStatus = 401;
    await assert.rejects(service.login(USER, "fixture-password"), error => {
      assert.equal(error.status, 503);
      assert.equal(error.code, UNAVAILABLE);
      assert.doesNotMatch(error.message, /private diagnostic|fixture-secret/);
      return true;
    });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM erp_support_sessions").get().n, 0);
    assert.equal(calls.filter(call => call.path === "/api/method/login").length, 1);
    assert.equal(calls.filter(call => call.path.startsWith("/api/resource/User/")).length, 1);
  });
});

test("service-token failure during refresh preserves the existing Support session for verified recovery", async () => {
  await withSessionFixture(async ({ service, state, db, calls, login }) => {
    const { request } = await login();
    state.identityStatus = 401;
    const before = calls.length;
    await assert.rejects(service.requireSession(request), { status: 503, code: UNAVAILABLE });
    assert.equal(calls.length - before, 1, "Rejected service credentials must not be retried as a password or cookie.");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM erp_support_sessions").get().n, 1);
    state.identityStatus = 200;
    const recovered = await service.requireSession(request);
    assert.equal(recovered.erpUser, USER);
    assert.equal(recovered.isSupportAdmin, true);
    assert.equal(calls.filter(call => call.path === "/api/method/login").length, 1);
  });
});

test("missing, unknown and expired local Support sessions retain 401 without ERP reads", async () => {
  await withSessionFixture(async ({ service, db, calls, login }) => {
    await assert.rejects(service.requireSession({ headers: {} }), { status: 401 });
    await assert.rejects(service.requireSession({ headers: { authorization: "Bearer unknown-fixture" } }), { status: 401 });
    assert.equal(calls.length, 0);
    const { request } = await login();
    db.prepare("UPDATE erp_support_sessions SET expires_at = ? WHERE erp_user = ?").run("2000-01-01 00:00:00", USER);
    const before = calls.length;
    await assert.rejects(service.requireSession(request), error => error.status === 401 && error.code !== UNAVAILABLE);
    assert.equal(calls.length, before);
  });
});

test("disabled or revoked native Support roles retain 403 instead of temporary-unavailable classification", async () => {
  await withSessionFixture(async ({ service, state, login }) => {
    const { request } = await login();
    state.enabled = 0;
    await assert.rejects(service.requireSession(request), error => error.status === 403 && error.code !== UNAVAILABLE);
    state.enabled = 1;
    state.supportAdmin = 0;
    await assert.rejects(service.requireSession(request), error => error.status === 403 && error.code !== UNAVAILABLE);
    state.supportAdmin = 1;
    state.identityStatus = 403;
    await assert.rejects(service.requireSession(request), error => error.status === 403 && error.code !== UNAVAILABLE);
  });
});

test("native password rejection retains 401 and is never automatically retried", async () => {
  await withSessionFixture(async ({ service, state, calls }) => {
    state.passwordStatus = 401;
    await assert.rejects(service.login(USER, "fixture-password"), error => error.status === 401 && error.code !== UNAVAILABLE);
    assert.deepEqual(calls, [{ path: "/api/method/login", method: "POST" }]);
  });
});

test("workspace error fields expose only the two exact code/status pairs", () => {
  assert.deepEqual(supportWorkspaceErrorFields({ code: "SUPPORT_ROLE_CHANGED", status: 409 }),
    { code: "SUPPORT_ROLE_CHANGED" });
  assert.deepEqual(supportWorkspaceErrorFields({ code: UNAVAILABLE, status: 503 }), { code: UNAVAILABLE });
  for (const error of [null, {}, { code: "PRIVATE_UPSTREAM_CODE", status: 503 },
    { code: "SUPPORT_ROLE_CHANGED", status: 500 }, { code: UNAVAILABLE, status: 401 },
    { code: "constructor", status: 503 }, { code: "SUPPORT_ROLE_CHANGED\n", status: 409 }]) {
    assert.deepEqual(supportWorkspaceErrorFields(error), {});
  }
});

async function routeFailure(error) {
  let result;
  const route = createSupportV2Routes({
    service: { enabled: true, myTasks: async () => { throw error; } },
    sendJson: (_response, status, body) => { result = { status, body }; },
  });
  const handled = await route({ method: "GET", headers: {} }, {}, new URL("/api/support/my-tasks", "https://support-fixture.test"));
  assert.equal(handled, true);
  return result;
}

test("personal-task route preserves role-change code for bounded frontend recovery", async () => {
  const result = await routeFailure(Object.assign(new Error("Permissions changed."), {
    status: 409, code: "SUPPORT_ROLE_CHANGED", diagnostic: "private metadata",
  }));
  assert.deepEqual(result, { status: 409, body: { error: "Permissions changed.", code: "SUPPORT_ROLE_CHANGED" } });
});

test("personal-task route retains 503 and a safe classification without upstream diagnostic details", async () => {
  const result = await routeFailure(Object.assign(new Error("Synthetic upstream private diagnostic"), {
    status: 503, code: UNAVAILABLE, diagnostic: "private metadata",
  }));
  assert.deepEqual(result, { status: 503, body: { error: "Support service is temporarily unavailable.", code: UNAVAILABLE } });
});

test("personal-task route does not expose unknown or mismatched server error codes", async () => {
  for (const [code, status] of [["PRIVATE_UPSTREAM_CODE", 503], ["SUPPORT_ROLE_CHANGED", 403], [UNAVAILABLE, 401]]) {
    const result = await routeFailure(Object.assign(new Error("Scoped error."), { code, status }));
    assert.equal(result.status, status);
    assert.equal(Object.hasOwn(result.body, "code"), false);
  }
});
