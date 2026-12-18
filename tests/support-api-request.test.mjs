import test from "node:test";
import assert from "node:assert/strict";
import { requestSupportApiResponse, withSupportPersonalReadDeadline, SUPPORT_PERSONAL_READ_TIMEOUT_MS, SUPPORT_PERSONAL_TOTALS_TIMEOUT_MS, supportApiFallbackRouteKey, supportWorkspaceRefreshFeedback, canReplaceSupportActionAlert } from "../src/support-api-request.js";

test("read-only workspace fetch recovers one interrupted connection without changing URL or identity", async () => {
  const calls = [], waits = [], options = { method: "GET", headers: { Authorization: "Bearer synthetic-only" } };
  const result = await requestSupportApiResponse("/api/support/overview", options, {
    wait: async value => waits.push(value), fetcher: async (url, actual) => {
      calls.push({ url, actual });
      if (calls.length === 1) throw new TypeError("synthetic network interruption");
      return new Response('{"ok":true}', { headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(result.status, 200); assert.equal(calls.length, 2); assert.deepEqual(waits, [350]);
  assert.ok(calls.every(call => call.url === "/api/support/overview" && call.actual === options));
});

test("transport retry is bounded and never replays writes, sign-in, denied access or deliberate abort", async () => {
  for (const [method, path] of [["POST", "/api/support/time"], ["POST", "/api/signin"], ["PATCH", "/api/support/applications/APP-1"]]) {
    let calls = 0;
    await assert.rejects(requestSupportApiResponse(path, { method }, { wait: async () => assert.fail("mutation retry"),
      fetcher: async () => { calls++; throw new TypeError("synthetic interruption"); } }),
      error => error.attempts === 1 && error.retryable === false &&
        (path === "/api/signin" ? /try signing in again/.test(error.message) : /Check the request status/.test(error.message)));
    assert.equal(calls, 1);
  }
  for (const status of [401, 403, 409, 429]) {
    let calls = 0;
    const response = await requestSupportApiResponse("/api/support/overview", { method: "GET" }, {
      wait: async () => assert.fail("access/rate-limit retry"), fetcher: async () => { calls++; return new Response("{}", { status }); },
    });
    assert.equal(response.status, status); assert.equal(calls, 1);
  }
  const aborted = Object.assign(new Error("Owner cancelled"), { name: "AbortError" });
  await assert.rejects(requestSupportApiResponse("/api/support/time", { method: "GET" }, {
    wait: async () => assert.fail("abort retry"), fetcher: async () => { throw aborted; },
  }), error => error === aborted);
  let attempts = 0;
  const busy = await requestSupportApiResponse("/api/support/overview", { method: "GET" }, {
    wait: async () => {}, fetcher: async () => { attempts++; return new Response("{}", { status: 503 }); },
  });
  assert.equal(attempts, 2); assert.equal(busy.status, 503);
});

test("persistent refresh failure remains visible with stale-data context and safe endpoint diagnostics", async () => {
  let attempts = 0, retained;
  try {
    await requestSupportApiResponse("/api/support/overview?ignored=private", { method: "GET" }, {
      wait: async () => {}, fetcher: async () => { attempts++; throw new TypeError("private transport implementation"); },
    });
  } catch (error) { retained = error; }
  assert.equal(attempts, 2); assert.equal(retained.code, "SUPPORT_CONNECTION_INTERRUPTED");
  assert.equal(retained.requestPath, "/api/support/overview");
  assert.doesNotMatch(retained.message, /start the backend|private transport/i);
  const feedback = supportWorkspaceRefreshFeedback(retained, "03 Dec, 18:15");
  assert.match(feedback.message, /last loaded data.*03 Dec, 18:15/);
  assert.match(feedback.message, /out of date.*retry/i);
  assert.match(feedback.diagnostic, /GET \/api\/support\/overview.*2 attempts/);
  assert.equal(supportWorkspaceRefreshFeedback({ status: 403 }), null);
});

test("successful background refresh clears its own failure without erasing an uncertain user action", () => {
  assert.equal(canReplaceSupportActionAlert({ silent: true, currentSource: "workspace", currentIsError: true }), true);
  assert.equal(canReplaceSupportActionAlert({ silent: true, currentSource: "action", currentIsError: true }), false);
  assert.equal(canReplaceSupportActionAlert({ silent: false, currentSource: "action", currentIsError: true }), true);
});

test("a report-query connection failure offers safe retry without claiming an uncertain business write", async () => {
  let calls=0;
  await assert.rejects(requestSupportApiResponse("/api/support/time-reports/query",{method:"POST"},{
    wait:async()=>assert.fail("no automatic report replay"),
    fetcher:async()=>{calls++;throw new TypeError("network");},
  }), error=>error.retryable===true&&/records were not changed/.test(error.message)&&!/request status/.test(error.message));
  assert.equal(calls,1);
});

const deferredRead = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const readDeadlineClock = () => {
  let next = 0;
  const pending = new Map(), delays = [];
  return { pending, delays,
    schedule(callback, delay) { const id = ++next; pending.set(id, callback); delays.push(delay); return id; },
    cancel(id) { pending.delete(id); },
    expire() { assert.equal(pending.size, 1); [...pending.values()][0](); },
  };
};

test("personal read deadline settles a hung fetch once without aborting the session or replaying the GET", async () => {
  const clock = readDeadlineClock(), started = deferredRead(), never = deferredRead();
  const caller = new AbortController(), headers = { Authorization: "Bearer synthetic-only" };
  let calls = 0, transportSignal;
  const pending = withSupportPersonalReadDeadline("/api/support/my-tasks?private=not-in-error", {
    method: "GET", headers, signal: caller.signal,
  }, options => requestSupportApiResponse("/api/support/my-tasks", options, {
    wait: async () => assert.fail("no automatic deadline retry"),
    fetcher: async (url, actual) => {
      calls++; transportSignal = actual.signal;
      assert.equal(actual.headers, headers); started.resolve(); return never.promise;
    },
  }), clock);
  await started.promise;
  const rejected = assert.rejects(pending, error => error.code === "SUPPORT_READ_TIMEOUT" &&
    error.requestPath === "/api/support/my-tasks" && error.retryable === true &&
    error.deadlineMs === 15000 && error.name !== "AbortError" && error.status === undefined &&
    /Select Refresh/.test(error.message) && !/private|Bearer/.test(error.message));
  clock.expire(); await rejected;
  assert.equal(calls, 1); assert.equal(caller.signal.aborted, false);
  assert.equal(transportSignal.aborted, true); assert.equal(clock.pending.size, 0);
  assert.deepEqual(clock.delays, [SUPPORT_PERSONAL_READ_TIMEOUT_MS]);
  never.resolve(new Response("{}")); await never.promise; await Promise.resolve();
  assert.equal(calls, 1);
});

test("personal read deadline includes response body parsing rather than ending at HTTP headers", async () => {
  const clock = readDeadlineClock(), parsing = deferredRead(), body = deferredRead();
  const pending = withSupportPersonalReadDeadline("/api/support/my-tasks", { method: "GET" }, async options => {
    const response = await requestSupportApiResponse("/api/support/my-tasks", options, {
      fetcher: async () => ({ status: 200, text: () => { parsing.resolve(); return body.promise; } }),
    });
    return JSON.parse(await response.text());
  }, clock);
  await parsing.promise;
  const rejected = assert.rejects(pending, { code: "SUPPORT_READ_TIMEOUT" });
  clock.expire(); await rejected;
  body.resolve('{"revision":"late-old-catalog"}'); await body.promise; await Promise.resolve();
  assert.equal(clock.pending.size, 0);
});

test("one personal read deadline covers retry backoff and prevents a cancelled second attempt", async () => {
  const clock = readDeadlineClock(), enteredWait = deferredRead(), backoff = deferredRead();
  let calls = 0;
  const pending = withSupportPersonalReadDeadline("/api/support/my-tasks", {}, options =>
    requestSupportApiResponse("/api/support/my-tasks", options, {
      fetcher: async () => { calls++; throw new TypeError("interrupted first read"); },
      wait: async milliseconds => { assert.equal(milliseconds, 350); enteredWait.resolve(); await backoff.promise; },
    }), clock);
  await enteredWait.promise;
  const rejected = assert.rejects(pending, { code: "SUPPORT_READ_TIMEOUT" });
  clock.expire(); await rejected; backoff.resolve(); await backoff.promise; await Promise.resolve();
  assert.equal(calls, 1); assert.deepEqual(clock.delays, [15000]);
});

test("read deadline never wraps authentication, report POSTs or business mutations", async () => {
  for (const [method, path] of [
    ["GET", "/api/support/tasks/TASK-CLIENT"],
    ["POST", "/api/signin"], ["POST", "/api/support/time"],
    ["POST", "/api/support/time-reports/query"], ["PATCH", "/api/support/my-tasks"],
  ]) {
    const options = { method }, result = {};
    const actual = await withSupportPersonalReadDeadline(path, options, async original => {
      assert.equal(original, options); return result;
    }, { schedule: () => assert.fail("unrelated deadline"), cancel: () => assert.fail("unrelated cleanup") });
    assert.equal(actual, result);
  }
});

test("personal success removes its timer and caller listener before a later session cancellation", async () => {
  const clock = readDeadlineClock(), caller = new AbortController(); let child;
  const result = await withSupportPersonalReadDeadline("/api/support/my-tasks", { signal: caller.signal }, async options => {
    child = options.signal; return { revision: "complete-current" };
  }, clock);
  assert.deepEqual(result, { revision: "complete-current" }); assert.equal(clock.pending.size, 0);
  caller.abort(); assert.equal(child.aborted, false);
});

test("caller cancellation remains cancellation and cannot publish a personal timeout or start a stale read", async () => {
  const clock = readDeadlineClock(), caller = new AbortController(), started = deferredRead(), never = deferredRead();
  const reason = new DOMException("Session changed", "AbortError"); let child;
  const pending = withSupportPersonalReadDeadline("/api/support/my-tasks", { signal: caller.signal }, options => {
    child = options.signal; started.resolve(); return never.promise;
  }, clock);
  await started.promise;
  const rejected = assert.rejects(pending, error => error === reason);
  caller.abort(reason); await rejected;
  assert.equal(child.aborted, true); assert.equal(child.reason, reason); assert.equal(clock.pending.size, 0);
  await assert.rejects(withSupportPersonalReadDeadline("/api/support/my-tasks", { signal: caller.signal },
    () => assert.fail("already-cancelled read"), clock), error => error === reason);
  never.resolve({ revision: "obsolete" }); await never.promise; await Promise.resolve();
});

test("personal deadline feedback is a local read limit, never an invented HTTP rejection or logout", () => {
  const feedback = supportWorkspaceRefreshFeedback({ code: "SUPPORT_READ_TIMEOUT", requestMethod: "GET",
    requestPath: "/api/support/my-tasks", deadlineMs: 15000 }, "04 Dec, 15:30");
  assert.match(feedback.message, /last loaded data.*04 Dec, 15:30/);
  assert.match(feedback.diagnostic, /SUPPORT_READ_TIMEOUT.*GET.*my-tasks.*15000 ms read limit/);
  assert.doesNotMatch(feedback.diagnostic, /HTTP|Bearer/);
});

test("a real personal authorization denial wins before the deadline and keeps its exact status", async () => {
  for (const status of [401, 403, 409]) {
    const clock = readDeadlineClock(), caller = new AbortController();
    const denied = Object.assign(new Error("Current access rejected"), { status });
    await assert.rejects(withSupportPersonalReadDeadline("/api/support/my-tasks", { signal: caller.signal },
      async () => { throw denied; }, clock), error => error === denied && error.code === undefined);
    assert.equal(clock.pending.size, 0); assert.equal(caller.signal.aborted, false);
  }
});

test("only explicit full personal totals receive the bounded 45-second proof budget", async () => {
  for(const [path,milliseconds] of [["/api/support/my-tasks?include_time=1",45000],
    ["/api/support/my-tasks?include_time=0",15000],["/api/support/my-tasks",15000],
    ["/api/support/my-tasks?include_time=1&unexpected=1",15000]]){
    const clock=readDeadlineClock(),never=deferredRead(),caller=new AbortController();
    const pending=withSupportPersonalReadDeadline(path,{signal:caller.signal},()=>never.promise,clock);
    const rejected=assert.rejects(pending,error=>error.code==="SUPPORT_READ_TIMEOUT"&&error.deadlineMs===milliseconds);
    clock.expire();await rejected;assert.deepEqual(clock.delays,[milliseconds]);assert.equal(caller.signal.aborted,false);
    never.resolve({});
  }
  assert.equal(SUPPORT_PERSONAL_TOTALS_TIMEOUT_MS,45000);
});

test("PHP overview fallback normalizes only the documented GET time option", () => {
  assert.equal(supportApiFallbackRouteKey("/api/support/overview?include_time=0"),"/api/support/overview");
  assert.equal(supportApiFallbackRouteKey("/api/support/overview?include_time=1","GET"),"/api/support/overview");
  for(const path of ["/api/support/overview?unknown=0","/api/support/overview?include_time=0&extra=1",
    "/api/support/overview?include_time=0&include_time=0","/api/support/my-tasks?include_time=0"]){
    assert.equal(supportApiFallbackRouteKey(path),path);
  }
  const path="/api/support/overview?include_time=0";
  assert.equal(supportApiFallbackRouteKey(path,"POST"),path);
});

test("background workspace synchronization preserves visible action progress and success",()=>{
  assert.equal(canReplaceSupportActionAlert({silent:true,currentSource:"action",currentIsError:false}),false);
  assert.equal(canReplaceSupportActionAlert({silent:true,currentSource:"workspace",currentIsError:false}),true);
  assert.equal(canReplaceSupportActionAlert({silent:false,currentSource:"action",currentIsError:false}),true);
});

 test("initial dashboard deadline retains session and rejects a hung overview", async () => {
  const clock = readDeadlineClock(), caller = new AbortController(), started = deferredRead();
  let child;
  const pending = withSupportPersonalReadDeadline("/api/support/overview?include_time=0", {signal: caller.signal}, options => { child = options.signal; started.resolve(); return new Promise(() => {}); }, clock);
  await started.promise;
  const rejected = assert.rejects(pending, {code: "SUPPORT_READ_TIMEOUT", requestPath: "/api/support/overview", deadlineMs: 30000});
  clock.expire(); await rejected;
  assert.equal(child.aborted, true); assert.equal(caller.signal.aborted, false);
});
