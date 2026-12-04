import test from "node:test";
import assert from "node:assert/strict";
import { createSupportSessionGate } from "../src/support-session-gate.js";
import { withSupportPersonalReadDeadline, requestSupportApiResponse } from "../src/support-api-request.js";
import { loadSupportWorkspaceOverview, loadSupportPersonalCatalog, loadVerifiedSupportWorkspace,
  renderSupportMyTasks, supportMyTaskCatalog } from "../src/support-staff-ui.js";

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const fixture = (initial = "") => {
  let token = initial;
  const gate = createSupportSessionGate({ readToken: () => token });
  return { gate, setToken: value => { token = value; }, readToken: () => token };
};

test("duplicate submit cannot start a second credential POST", () => {
  const { gate } = fixture();
  const first = gate.beginSignIn();
  assert.ok(first.isCurrent()); assert.equal(gate.beginSignIn(), null);
  assert.equal(gate.finishSignIn(first), true);
  assert.ok(gate.beginSignIn());
});

test("sign-in publication survives its synchronous auth-change event", () => {
  const f = fixture(), attempt = f.gate.beginSignIn();
  assert.equal(f.gate.commitSignIn(attempt, "A", () => {
    f.setToken("A"); assert.equal(f.gate.observeToken(), false);
  }), true);
  assert.equal(attempt.isCurrent(), true);
  assert.equal(f.gate.finishSignIn(attempt), true);
});

test("logout makes late sign-in success, failure and finally obsolete", () => {
  const f = fixture(), old = f.gate.beginSignIn(); let published = 0;
  f.gate.reset("");
  const fresh = f.gate.beginSignIn();
  assert.equal(old.signal.aborted, true); assert.equal(old.isCurrent(), false);
  assert.equal(f.gate.commitSignIn(old, "OLD", () => published++), false);
  assert.equal(f.gate.finishSignIn(old), false);
  assert.equal(published, 0); assert.equal(fresh.isCurrent(), true);
});

test("unobserved storage change also blocks obsolete sign-in finally", () => {
  const f = fixture(), old = f.gate.beginSignIn();
  f.setToken("NEW");
  assert.equal(old.isCurrent(), false);
  assert.equal(f.gate.finishSignIn(old), false);
  assert.equal(f.gate.commitSignIn(old, "OLD", () => assert.fail("stale publish")), false);
});

test("same-token workspace reads coalesce and carry captured token and signal", async () => {
  const f = fixture("A"), wait = deferred(); let calls = 0, context;
  const first = f.gate.runWorkspace("A", async value => { calls++; context = value; await wait.promise; return "ready"; });
  const second = f.gate.runWorkspace("A", () => assert.fail("duplicate loader"));
  assert.equal(first, second); await Promise.resolve();
  assert.equal(context.token, "A"); assert.equal(context.signal.aborted, false);
  wait.resolve(); assert.equal(await first, "ready"); assert.equal(calls, 1);
});

test("new token starts immediately while old unresolved request cannot publish", async () => {
  const f = fixture("A"), oldWait = deferred(), writes = []; let oldContext;
  const old = f.gate.runWorkspace("A", async context => {
    oldContext = context; await oldWait.promise; if (context.isCurrent()) writes.push("A");
  });
  await Promise.resolve(); f.setToken("B");
  await f.gate.runWorkspace("B", context => { assert.equal(context.token, "B"); writes.push("B"); });
  assert.equal(oldContext.signal.aborted, true);
  oldWait.resolve(); await old; assert.deepEqual(writes, ["B"]);
});

test("same-token forced retry invalidates late catch and finally by work identity", async () => {
  const f = fixture("A"), oldWait = deferred(), nextWait = deferred(); let stale;
  const old = f.gate.runWorkspace("A", async context => {
    try { await oldWait.promise; } catch { stale = !context.isCurrent(); }
  });
  await Promise.resolve();
  const fresh = f.gate.runWorkspace("A", () => nextWait.promise, { replace: true });
  await Promise.resolve(); oldWait.reject(new Error("old failure")); await old;
  assert.equal(stale, true); assert.equal(f.gate.workspacePending(), true);
  nextWait.resolve(); await fresh; assert.equal(f.gate.workspacePending(), false);
});

test("queued A to B to A storage events cannot revive an old generation", async () => {
  const f = fixture("A"), wait = deferred(); let context;
  const old = f.gate.runWorkspace("A", async value => { context = value; await wait.promise; });
  await Promise.resolve(); f.setToken("B"); f.setToken("A"); f.gate.observeToken({ force: true });
  assert.equal(context.isCurrent(), false); assert.equal(context.signal.aborted, true);
  await f.gate.runWorkspace("A", value => assert.equal(value.isCurrent(), true));
  wait.resolve(); await old;
});

test("personal background hold coalesces refresh without delaying verified shell", async () => {
  const f = fixture("A"), background = deferred(); let calls = 0;
  const first = f.gate.runWorkspace("A", context => {
    calls++; context.hold(background.promise); return "overview-ready";
  });
  assert.equal(await first, "overview-ready"); assert.equal(f.gate.workspacePending(), true);
  assert.equal(f.gate.runWorkspace("A", () => assert.fail("duplicate background")), first);
  background.resolve(); await background.promise; await Promise.resolve();
  assert.equal(f.gate.workspacePending(), false); assert.equal(calls, 1);
});

test("old background completion does not settle a replacement request", async () => {
  const f = fixture("A"), background = deferred(), next = deferred();
  await f.gate.runWorkspace("A", context => { context.hold(background.promise); return "ready"; });
  const fresh = f.gate.runWorkspace("A", () => next.promise, { replace: true });
  background.resolve(); await background.promise; await Promise.resolve();
  assert.equal(f.gate.workspacePending(), true);
  next.resolve(); await fresh; assert.equal(f.gate.workspacePending(), false);
});

const site = "https://auth-fixture.example.test";
const staff = { erpSite: site, erpUser: "staff@example.test", accountKind: "Staff",
  roles: ["Assignee"], capabilities: ["staff:tasks:read", "staff:time:record"] };
const admin = { ...staff, roles: ["Admin", "Assignee"],
  capabilities: [...staff.capabilities, "admin:manage"] };
const scoped = (identity = staff, fields = {}) => ({ ...identity, tasks: [], catalog: {
  schemaVersion: "support-personal-catalog-v1", erpSite: identity.erpSite, erpUser: identity.erpUser,
  status: "complete", complete: true, freshness: "fresh", readOnly: false,
  revision: "r1", verifiedAt: "2026-12-04T00:00:00Z", tasks: [], errors: [], ...fields,
} });

test("Admin overview is usable before a pending personal catalog resolves", async () => {
  const wait = deferred(), paths = [];
  const request = async path => { paths.push(path); return path.endsWith("my-tasks") ? wait.promise : admin; };
  const overview = await loadSupportWorkspaceOverview(request);
  assert.equal(overview.access.isAdmin, true); assert.equal(overview.myTasksLoading, true);
  assert.deepEqual(paths, ["/api/support/overview"]);
  const personal = loadSupportPersonalCatalog(request, overview);
  assert.deepEqual(paths, ["/api/support/overview", "/api/support/my-tasks"]);
  wait.resolve(scoped(admin)); assert.equal((await personal).myTasksLoading, false);
});

test("Assignee exact scoped complete, partial and unavailable catalogs are reused once", async () => {
  for (const fields of [{}, { status: "partial", complete: false }, {
    status: "error", complete: false, freshness: "unavailable", readOnly: true,
    revision: null, verifiedAt: null, errors: ["Native ERP is temporarily unavailable."],
  }]) {
    const input = scoped(staff, fields), paths = [];
    const result = await loadVerifiedSupportWorkspace(async path => { paths.push(path); return input; });
    assert.deepEqual(paths, ["/api/support/overview"]); assert.equal(result.myTasks, input);
    assert.equal(result.myTasksLoading, false); assert.equal(supportMyTaskCatalog(result.myTasks), input.catalog);
    if (fields.status === "error") assert.match(renderSupportMyTasks(input, staff), /Native ERP is temporarily unavailable/);
  }
});

test("Assignee catalog without exact site, User or version proof uses separate request", async () => {
  for (const mismatch of [{ erpSite: "https://other.example.test" }, { erpUser: "other@example.test" },
    { schemaVersion: "unsupported" }]) {
    const input = scoped(staff, mismatch);
    const result = await loadSupportWorkspaceOverview(async () => input);
    assert.equal(result.myTasks, null); assert.equal(result.myTasksLoading, true);
  }
});

test("personal identity changes fail closed before catalog can update a verified workspace", async () => {
  const current = await loadSupportWorkspaceOverview(async () => admin);
  for (const changed of [
    scoped({ ...admin, erpUser: "other@example.test" }),
    scoped({ ...admin, erpSite: "https://other.example.test" }),
    scoped(staff),
    scoped(admin, { erpUser: "other@example.test" }),
  ]) await assert.rejects(loadSupportPersonalCatalog(async () => changed, current),
    { status: 409, code: "SUPPORT_ROLE_CHANGED" });
});

test("temporary personal error keeps verified identity and an honest unavailable result", async () => {
  const current = await loadSupportWorkspaceOverview(async () => admin);
  const result = await loadSupportPersonalCatalog(async () => {
    throw Object.assign(new Error("Temporary ERP failure"), { status: 503 });
  }, current);
  assert.equal(result.overview, admin); assert.equal(result.myTasksLoading, false);
  assert.equal(result.myTasks, null); assert.equal(result.myTasksError, "Temporary ERP failure");
});

test("aborted personal request propagates cancellation, not an empty task result", async () => {
  const current = await loadSupportWorkspaceOverview(async () => admin);
  await assert.rejects(loadSupportPersonalCatalog(async () => { throw new DOMException("Superseded", "AbortError"); }, current),
    { name: "AbortError" });
});

test("personal loading state contains no false empty list or task actions", () => {
  const html = renderSupportMyTasks(null, admin, "", {}, true);
  assert.match(html, /data-support-personal-loading/);
  assert.match(html, /Loading your assigned tasks/);
  assert.doesNotMatch(html, /No tasks are currently|0 assigned|data-staff-open-task|data-staff-track-time/);
});

const personalDeadlineClock = () => {
  let sequence = 0;
  const pending = new Map();
  return { pending, schedule(callback, delay) {
    assert.equal(delay, 15000); const id = ++sequence; pending.set(id, callback); return id;
  }, cancel(id) { pending.delete(id); }, expire() {
    assert.equal(pending.size, 1); [...pending.values()][0]();
  } };
};

test("personal deadline clears loading once and permits a fresh same-session retry without late catalog overwrite", async () => {
  const f = fixture("A"), clock = personalDeadlineClock(), oldBody = deferred(), firstRead = deferred();
  const workspace = await loadSupportWorkspaceOverview(async () => admin);
  const publications = [], signals = []; let background, calls = 0;
  const run = () => f.gate.runWorkspace("A", context => {
    const request = path => withSupportPersonalReadDeadline(path, {
      method: "GET", signal: context.signal, headers: { Authorization: "Bearer " + context.token },
    }, async options => {
      const response = await requestSupportApiResponse(path, options, { fetcher: async (url, actual) => {
        calls++; signals.push(actual.signal); assert.equal(actual.headers.Authorization, "Bearer A");
        if (calls === 1) return { status: 200, text: () => { firstRead.resolve(); return oldBody.promise; } };
        return new Response(JSON.stringify(scoped(admin, { revision: "fresh-retry-r2" })));
      } });
      return JSON.parse(await response.text());
    }, clock);
    background = loadSupportPersonalCatalog(request, workspace).then(result => {
      if (context.isCurrent()) publications.push(result);
      return result;
    });
    context.hold(background); return "verified-shell";
  });
  assert.equal(await run(), "verified-shell"); await firstRead.promise;
  assert.equal(f.gate.workspacePending(), true); clock.expire(); await background; await Promise.resolve();
  assert.equal(publications.length, 1); assert.equal(publications[0].myTasksLoading, false);
  assert.match(publications[0].myTasksError, /took too long.*Select Refresh/);
  assert.equal(publications[0].overview, admin); assert.equal(publications[0].myTasks, null);
  assert.equal(f.readToken(), "A"); assert.equal(f.gate.workspacePending(), false);
  const html = renderSupportMyTasks(null, admin, publications[0].myTasksError, {}, false);
  assert.match(html, /data-staff-refresh/); assert.doesNotMatch(html, /data-support-personal-loading|No tasks are currently/);
  assert.equal(await run(), "verified-shell"); await background; await Promise.resolve();
  assert.equal(publications.length, 2); assert.equal(publications[1].myTasks.catalog.revision, "fresh-retry-r2");
  assert.equal(publications[1].myTasksLoading, false); assert.equal(publications[1].myTasksError, "");
  assert.notEqual(signals[0], signals[1]); assert.equal(signals[0].aborted, true);
  oldBody.resolve(JSON.stringify(scoped(admin, { revision: "late-old-r1" })));
  await oldBody.promise; await Promise.resolve(); await Promise.resolve();
  assert.equal(publications.length, 2); assert.equal(publications[1].myTasks.catalog.revision, "fresh-retry-r2");
  assert.equal(calls, 2); assert.equal(f.readToken(), "A"); assert.equal(f.gate.workspacePending(), false);
});

test("a new session cancels the pending personal deadline without publishing an old error or result", async () => {
  const f = fixture("A"), clock = personalDeadlineClock(), started = deferred(), obsolete = deferred();
  const workspace = await loadSupportWorkspaceOverview(async () => admin), publications = [];
  let oldBackground;
  await f.gate.runWorkspace("A", context => {
    oldBackground = loadSupportPersonalCatalog(path => withSupportPersonalReadDeadline(path,
      { method: "GET", signal: context.signal }, () => { started.resolve(); return obsolete.promise; }, clock), workspace)
      .then(result => { if (context.isCurrent()) publications.push(result); })
      .catch(error => { assert.equal(error.name, "AbortError"); assert.equal(context.isCurrent(), false); });
    context.hold(oldBackground); return "verified-old-shell";
  });
  await started.promise; f.setToken("B");
  await f.gate.runWorkspace("B", context => { assert.equal(context.token, "B"); publications.push("current-B"); });
  await oldBackground; assert.equal(clock.pending.size, 0);
  obsolete.resolve(scoped(admin, { revision: "late-A" })); await obsolete.promise; await Promise.resolve();
  assert.deepEqual(publications, ["current-B"]); assert.equal(f.readToken(), "B");
  assert.equal(f.gate.workspacePending(), false);
});
