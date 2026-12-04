import test from "node:test";
import assert from "node:assert/strict";
import { requestSupportApiResponse, supportWorkspaceRefreshFeedback, canReplaceSupportActionAlert } from "../src/support-api-request.js";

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
