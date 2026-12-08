import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createErpSupportService } from "../server/erp-support.js";
import { createSupportV2Routes, supportWorkspaceErrorFields } from "../server/support-v2-routes.js";

const SITE = "https://erp-session-contract.test";
const USER = "admin@session-fixture.test";
const UNAVAILABLE = "SUPPORT_IDENTITY_VERIFICATION_UNAVAILABLE";
const response = (status, body, signedIn = false) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json",
    ...(signedIn ? { "set-cookie": "sid=synthetic-session-contract; Path=/; HttpOnly" } : {}) },
});

async function withSessionFixture(run, { user = USER } = {}) {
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
  const state = { passwordStatus: 200, passwordError: null, sessionError: null,
    identityStatus: 200, enabled: 1, supportAdmin: 1, identityRead: null };
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, SITE, "This fixture must never reach another ERP site.");
    const method = options.method || "GET";
    calls.push({ path: url.pathname, method });
    if (url.pathname === "/api/method/login") {
      assert.equal(method, "POST");
      const form = new URLSearchParams(String(options.body));
      assert.equal(form.get("usr"), user);
      assert.equal(form.get("pwd"), "fixture-password");
      assert.equal(options.redirect, "manual");
      assert.ok(options.signal instanceof AbortSignal);
      if (state.passwordError) throw state.passwordError;
      return state.passwordStatus === 200
        ? response(200, { message: "Logged In" }, true)
        : response(state.passwordStatus, { message: "Synthetic password rejected" });
    }
    if (url.pathname === "/api/method/frappe.auth.get_logged_user") {
      assert.equal(method, "GET");
      assert.equal(options.headers.Cookie, "sid=synthetic-session-contract");
      if (state.sessionError) throw state.sessionError;
      return response(200, { message: user });
    }
    if (url.pathname === "/api/resource/User/" + encodeURIComponent(user)) {
      assert.equal(method, "GET");
      if (user === "Administrator") {
        if (options.headers.Authorization) {
          assert.equal(options.headers.Authorization, "token fixture-key:fixture-secret");
          assert.equal(options.headers.Cookie, undefined);
          return response(403, { message: "Synthetic built-in User read restriction" });
        }
        assert.equal(options.headers.Cookie, "sid=synthetic-session-contract");
      } else {
        assert.equal(options.headers.Authorization, "token fixture-key:fixture-secret");
        assert.equal(options.headers.Cookie, undefined, "Named principals must not use another user's ERP session.");
      }
      await state.identityRead?.();
      if (state.identityStatus !== 200)
        return response(state.identityStatus, { message: "Synthetic upstream private diagnostic" });
      return response(200, { data: { name: user, email: user === "Administrator" ? USER : user, username: "admin",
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
      const identity = await service.login(user, "fixture-password");
      return { identity, request: { method: "GET", headers: { authorization: "Bearer " + identity.sessionToken } } };
    };
    const restart = () => {
      service.close();
      service = createErpSupportService({ rootDir: directory });
      return service;
    };
    await run({ service, db, calls, state, login, restart });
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

test("password transport errors and deadlines return 503 after one POST without creating a Support session", async t => {
  for (const failure of [
    new TypeError("Synthetic fetch failure with private transport details"),
    new DOMException("Synthetic complete-request deadline", "TimeoutError"),
  ]) await t.test(failure.name, async () => {
    await withSessionFixture(async ({ service, state, calls, db }) => {
      state.passwordError = failure;
      await assert.rejects(service.login(USER, "fixture-password"), error => {
        assert.equal(error.status, 503);
        assert.match(error.message, /password could not be checked/i);
        assert.doesNotMatch(error.message, /private transport|fixture-password|fixture-secret/);
        return true;
      });
      assert.deepEqual(calls, [{ path: "/api/method/login", method: "POST" }]);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM erp_support_sessions").get().n, 0);
    });
  });
});

test("session verification transport failure never repeats the accepted password or creates a Support session", async () => {
  await withSessionFixture(async ({ service, state, calls, db }) => {
    state.sessionError = new DOMException("Synthetic session deadline", "TimeoutError");
    await assert.rejects(service.login(USER, "fixture-password"), { status: 503 });
    assert.deepEqual(calls, [
      { path: "/api/method/login", method: "POST" },
      { path: "/api/method/frappe.auth.get_logged_user", method: "GET" },
    ]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM erp_support_sessions").get().n, 0);
  });
});

test("ERP transport retains password, session and identity deadlines", async t => {
  const deadlines = [], originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", value => { deadlines.push(value); return originalTimeout(value); });
  await withSessionFixture(async ({ login }) => { await login(); });
  assert.deepEqual(deadlines, [20_000, 20_000, 30_000]);
});

test("temporary identity transport failure retains the established Support session and only retries its read", async () => {
  await withSessionFixture(async ({ service, state, calls, db, login }) => {
    const { request } = await login(), before = calls.length;
    state.identityRead = () => { throw new TypeError("Synthetic unreachable network"); };
    await assert.rejects(service.requireSession(request), { status: 503 });
    assert.equal(calls.length - before, 2);
    assert.ok(calls.slice(before).every(call => call.method === "GET" && call.path.startsWith("/api/resource/User/")));
    assert.equal(calls.filter(call => call.path === "/api/method/login").length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM erp_support_sessions").get().n, 1);
    state.identityRead = null;
    assert.equal((await service.requireSession(request)).erpUser, USER);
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


test("logout revokes the presented Support token and preserves other sessions for the same user", async () => {
  await withSessionFixture(async ({ service, db, calls, login }) => {
    const first = await login(), second = await login();
    assert.equal((await service.requireSession(first.request)).erpUser, USER);
    const beforeLogout = calls.length;
    assert.deepEqual(await service.logout(first.request), { loggedOut: true });
    await assert.rejects(service.requireSession(first.request), { status: 401 });
    assert.equal(calls.length, beforeLogout, "Revocation and rejected replay must not call ERPNext.");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM erp_support_sessions").get().n, 1);
    assert.equal((await service.requireSession(second.request)).erpUser, USER);
  });
});

test("logout is idempotent for expired, revoked and unknown nonempty Bearer credentials", async () => {
  await withSessionFixture(async ({ service, db, calls, login }) => {
    const { request } = await login();
    db.prepare("UPDATE erp_support_sessions SET expires_at = ?").run("2000-01-01 00:00:00");
    const beforeLogout = calls.length;
    for (const input of [request, request, { headers: { authorization: "Bearer unknown-fixture" } }]) {
      assert.deepEqual(await service.logout(input), { loggedOut: true });
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM erp_support_sessions").get().n, 0);
    assert.equal(calls.length, beforeLogout);
  });
});

test("logout rejects missing or malformed authorization without ERP reads or deleting a session", async () => {
  await withSessionFixture(async ({ service, db, calls, login }) => {
    await login();
    const beforeLogout = calls.length;
    for (const request of [undefined, {}, { headers: {} }, ...["", "Basic fixture", "Bearer", "Bearer   ",
      "Bearer fixture extra", "Bearer fixture ", ["Bearer fixture"]].map(authorization => ({ headers: { authorization } }))]) {
      await assert.rejects(service.logout(request), { status: 401, code: "SUPPORT_SESSION_REQUIRED" });
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM erp_support_sessions").get().n, 1);
    assert.equal(calls.length, beforeLogout);
  });
});

test("logout does not depend on native identity availability or continuing Support access", async () => {
  await withSessionFixture(async ({ service, db, calls, state, login }) => {
    const unavailable = await login(), disabled = await login();
    const beforeLogout = calls.length;
    state.identityStatus = 401;
    assert.deepEqual(await service.logout(unavailable.request), { loggedOut: true });
    state.identityStatus = 200;
    state.enabled = 0;
    state.supportAdmin = 0;
    assert.deepEqual(await service.logout(disabled.request), { loggedOut: true });
    await assert.rejects(service.requireSession(unavailable.request), { status: 401 });
    await assert.rejects(service.requireSession(disabled.request), { status: 401 });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM erp_support_sessions").get().n, 0);
    assert.equal(calls.length, beforeLogout);
  });
});

test("logout cannot delete a session belonging to another ERP site", async () => {
  await withSessionFixture(async ({ service, db, calls, login }) => {
    const { identity, request } = await login();
    const hash = createHash("sha256").update(identity.sessionToken).digest("hex");
    const foreignSite = "https://another-session-contract.test";
    db.prepare("UPDATE erp_support_sessions SET erp_site = ? WHERE token_hash = ?").run(foreignSite, hash);
    const beforeLogout = calls.length;
    assert.deepEqual(await service.logout(request), { loggedOut: true });
    assert.equal(db.prepare("SELECT erp_site FROM erp_support_sessions WHERE token_hash = ?").get(hash).erp_site, foreignSite);
    await assert.rejects(service.requireSession(request), { status: 401 });
    assert.equal(calls.length, beforeLogout);
  });
});

test("revocation persists after the Support service restarts", async () => {
  await withSessionFixture(async ({ service, login, restart }) => {
    const revoked = await login(), retained = await login();
    await service.logout(revoked.request);
    const restarted = restart();
    await assert.rejects(restarted.requireSession(revoked.request), { status: 401 });
    assert.equal((await restarted.requireSession(retained.request)).erpUser, USER);
  });
});

test("logout during an awaited native role lookup prevents the in-flight request from being admitted", async () => {
  await withSessionFixture(async ({ service, state, login }) => {
    const { request } = await login();
    let enterLookup, releaseLookup;
    const entered = new Promise(resolve => { enterLookup = resolve; });
    const paused = new Promise(resolve => { releaseLookup = resolve; });
    state.identityRead = async () => { enterLookup(); await paused; };
    const rejected = assert.rejects(service.requireSession(request), { status: 401 });
    try {
      await entered;
      assert.deepEqual(await service.logout(request), { loggedOut: true });
    } finally {
      releaseLookup();
    }
    await rejected;
  });
});

test("logout discards the built-in Administrator's in-memory ERP cookie as well as its Support row", async () => {
  await withSessionFixture(async ({ service, db, calls, login }) => {
    const { identity, request } = await login();
    assert.equal((await service.requireSession(request)).erpUser, "Administrator");
    const hash = createHash("sha256").update(identity.sessionToken).digest("hex");
    const row = db.prepare("SELECT * FROM erp_support_sessions WHERE token_hash = ?").get(hash);
    await service.logout(request);
    assert.equal(db.prepare("SELECT token_hash FROM erp_support_sessions WHERE token_hash = ?").get(hash), undefined);
    // Restore only the synthetic database row to observe whether the private
    // cookie survived revocation. No test accessor exposes the in-memory cookie.
    db.prepare(`INSERT INTO erp_support_sessions
      (token_hash, erp_user, login, full_name, customer, erp_site, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(row.token_hash, row.erp_user, row.login,
        row.full_name, row.customer, row.erp_site, row.expires_at, row.created_at);
    const beforeRefresh = calls.length;
    await assert.rejects(service.requireSession(request), {
      status: 401, message: "ERPNext Administrator session is no longer available. Sign in again.",
    });
    assert.equal(calls.length - beforeRefresh, 1, "The deleted native cookie must not be used for a fallback request.");
  }, { user: "Administrator" });
});
