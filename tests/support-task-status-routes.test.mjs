import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { once } from "node:events";
import { createSupportTaskStatusRoutes } from "../server/support-task-status-routes.js";
import { createSupportV2Routes } from "../server/support-v2-routes.js";

const TASK = "TASK/Urdu-اردو", ID = "a83662d1-a98d-4974-8450-c6b03b9e2934";
const PATH = "/api/support/tasks/" + encodeURIComponent(TASK) + "/status";
const intent = { requestId: ID, status: "Working", expectedStatus: "Open", expectedModified: "2026-12-05 12:10:04.123456" };
const receipt = { version: 1, requestId: ID, taskId: TASK, erpSite: "https://native.fixture.test",
  erpUser: "worker@fixture.test", intent, intentHash: "a".repeat(64), state: "VERIFIED",
  attribution: "THIS_REQUEST", taskAccess: "ALLOWED" };
function fixture(patch = {}, { bodyReader = true, integrated = false } = {}) {
  const calls = [];
  const service = { enabled: true,
    authorizeTaskStatus: async request => { calls.push(["authorize", request.actor]); },
    getTaskStatusOptions: async (_request, taskId) => { calls.push(["options", taskId]); return { task: { taskId }, options: ["Open", "Working"] }; },
    changeTaskStatus: async (_request, taskId, body) => { calls.push(["change", taskId, body]); return { httpStatus: 200, receipt }; },
    getTaskStatusRequest: async (_request, id) => { calls.push(["receipt", id]); return { receipt }; },
    listTaskStatusRequests: async (_request, options) => { calls.push(["list", options]); return { requests: [receipt], nextCursor: "next-opaque" }; },
    ...patch };
  const options = { service, sendJson(response, status, body) { response.status = status; response.body = body; },
    ...(bodyReader ? { readJsonBody: async request => { calls.push(["body"]); return request.fixtureBody; } } : {}) };
  const routes = integrated ? createSupportV2Routes(options) : createSupportTaskStatusRoutes(options);
  async function call(path = PATH, method = "GET", request = {}) {
    const response = {};
    const handled = await routes({ method, actor: "Assignee", ...request }, response, new URL(path, "https://support.fixture.test"));
    return { handled, ...response };
  }
  return { calls, service, routes, call };
}
test("Task status routes deny Guest and Client before consuming mutation bytes or decoding a Task", async () => {
  for (const status of [401, 403]) {
    const f = fixture({ authorizeTaskStatus: async () => { throw Object.assign(Error("private identity diagnostic"), { status }); } });
    const result = await f.call("/api/support/tasks/%E0%A4%A/status", "POST", { fixtureBody: intent });
    assert.equal(result.status, status); assert.deepEqual(f.calls, []);
    assert.doesNotMatch(JSON.stringify(result.body), /private identity/);
  }
});
test("Task status routes preserve an opaque Task ID and use the authorized service for every verb", async () => {
  const f = fixture({}, { integrated: true });
  assert.equal((await f.call()).status, 200);
  assert.deepEqual(f.calls, [["authorize", "Assignee"], ["options", TASK]]);
  f.calls.length = 0;
  assert.deepEqual((await f.call(PATH, "POST", { fixtureBody: intent })).body, { receipt });
  assert.deepEqual(f.calls, [["authorize", "Assignee"], ["body"], ["change", TASK, intent]]);
  f.calls.length = 0;
  assert.deepEqual((await f.call("/api/support/task-status/requests/" + ID)).body, { receipt });
  assert.deepEqual(f.calls, [["authorize", "Assignee"], ["receipt", ID]]);
  assert.equal((await f.call("/unrelated")).handled, false);
});
test("Task status methods and service readiness never fall through to a generic Task handler", async () => {
  const f = fixture({}, { integrated: true });
  for (const [path, method] of [[PATH, "DELETE"], [PATH, "PATCH"],
    ["/api/support/task-status/requests", "POST"], ["/api/support/task-status/requests/" + ID, "PUT"]]) {
    const result = await f.call(path, method); assert.equal(result.handled, true); assert.equal(result.status, 405);
  }
  assert.deepEqual(f.calls, []);
  assert.equal((await fixture({ enabled: false }).call()).status, 503);
  assert.equal((await fixture({ authorizeTaskStatus: undefined }).call()).status, 503);
  assert.equal((await f.call("/api/support/tasks/%E0%A4%A/status")).status, 400);
});
test("Own receipt pagination is bounded, explicit and cannot imply a truncated collection is complete", async () => {
  const f = fixture();
  const path = "/api/support/task-status/requests";
  assert.equal((await f.call(path)).body.nextCursor, "next-opaque");
  assert.deepEqual(f.calls.at(-1), ["list", { limit: 50, cursor: null }]);
  await f.call(path + "?limit=100&cursor=opaque%3Aafter");
  assert.deepEqual(f.calls.at(-1), ["list", { limit: 100, cursor: "opaque:after" }]);
  for (const query of ["limit=0", "limit=101", "limit=-1", "limit=1.5", "limit=01",
    "limit=1&limit=2", "cursor=a&cursor=b", "actor=other", "cursor=a%20b", "cursor=" + "x".repeat(1025)]) {
    const before = f.calls.filter(row => row[0] === "list").length;
    const result = await f.call(path + "?" + query);
    assert.equal(result.status, 422, query);
    assert.equal(result.body.code, "TASK_STATUS_INPUT_INVALID");
    assert.equal(f.calls.filter(row => row[0] === "list").length, before);
  }
});
test("Pending and native terminal receipts retain their business state without unsafe HTTP retries", async () => {
  const cases = [
    { httpStatus: 202, code: "TASK_STATUS_AWAITING_READBACK", state: "PENDING" },
    { httpStatus: 200, state: "SUPERSEDED" },
    { httpStatus: 409, code: "TASK_STATUS_VERSION_CONFLICT", state: "CONFLICT" },
    { httpStatus: 422, code: "TASK_STATUS_NATIVE_REJECTED", state: "REJECTED" },
    { httpStatus: 503, code: "TASK_STATUS_PREPARATION_FAILED", state: "NOT_EXECUTED" },
  ];
  for (const value of cases) {
    const actual = { ...receipt, state: value.state };
    const f = fixture({ changeTaskStatus: async () => ({ ...value, receipt: actual, error: "Private ERP traceback" }),
      getTaskStatusRequest: async () => ({ receipt: actual }) });
    const result = await f.call(PATH, "POST", { fixtureBody: intent });
    assert.equal(result.status, value.httpStatus); assert.deepEqual(result.body.receipt, actual);
    assert.doesNotMatch(JSON.stringify(result.body), /Private ERP traceback/);
    const read = await f.call("/api/support/task-status/requests/" + ID);
    assert.equal(read.status, 200); assert.deepEqual(read.body.receipt, actual);
  }
});
test("Status errors expose only trusted code/status pairs and keep Task denial separate from session denial", async () => {
  const cases = [
    [{ status: 404, code: "TASK_STATUS_ACCESS_DENIED" }, 404, "TASK_STATUS_ACCESS_DENIED"],
    [{ status: 409, code: "TASK_STATUS_ACCESS_DENIED" }, 503, undefined],
    [{ status: 409, code: "SUPPORT_ROLE_CHANGED" }, 409, "SUPPORT_ROLE_CHANGED"],
    [{ status: 503, code: "SUPPORT_IDENTITY_VERIFICATION_UNAVAILABLE" }, 503, "SUPPORT_IDENTITY_VERIFICATION_UNAVAILABLE"],
    [{ status: 500, code: "SQLITE_PRIVATE" }, 503, undefined],
    [{ status: 422, code: "UNKNOWN_NATIVE" }, 503, undefined],
    [{ status: 400, code: "SUPPORT_REQUEST_BODY_INTERRUPTED" }, 400, undefined],
  ];
  for (const [error, status, code] of cases) {
    const f = fixture({ getTaskStatusOptions: async () => {
      throw Object.assign(Error("private SQL, ERP traceback, token"), error, { receipt: { secret: true } });
    } });
    const result = await f.call();
    assert.equal(result.status, status); assert.equal(result.body.code, code);
    assert.doesNotMatch(JSON.stringify(result.body), /private|SQL|traceback|token|secret/);
  }
  for (const value of [null, { httpStatus: 200, receipt: {} }, { httpStatus: 418, receipt },
    { httpStatus: 422, receipt, code: "UNKNOWN_NATIVE" }]) {
    const f = fixture({ changeTaskStatus: async () => value });
    assert.equal((await f.call(PATH, "POST", { fixtureBody: intent })).status, 503);
  }
});
test("Actual HTTP status boundary preserves split UTF-8, returns complete 413/400/415 and remains healthy", async t => {
  const calls = [];
  const service = { enabled: true, authorizeTaskStatus: async () => {},
    changeTaskStatus: async (_request, taskId, body) => { calls.push({ taskId, body }); return { httpStatus: 200, receipt }; } };
  const routes = createSupportTaskStatusRoutes({ service, sendJson(response, status, value) {
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(value));
  } });
  const server = createServer((request, response) => routes(request, response,
    new URL(request.url, "http://127.0.0.1")).catch(() => { response.writeHead(500); response.end(); }));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); });
  const send = (chunks, contentType = "application/json") => new Promise((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port: server.address().port, path: PATH, method: "POST",
      headers: { "content-type": contentType } }, response => {
      const parts = []; response.on("data", chunk => parts.push(chunk)); response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(parts).toString("utf8")) }));
    });
    request.on("error", reject); for (const chunk of chunks) request.write(chunk); request.end();
  });
  const value = { ...intent, status: "اردو 😀" }, bytes = Buffer.from(JSON.stringify(value));
  assert.equal((await send([...bytes].map(byte => Buffer.from([byte])))).status, 200);
  assert.deepEqual(calls[0], { taskId: TASK, body: value });
  assert.equal((await send([Buffer.from(JSON.stringify({ value: "😀".repeat(3000) }))])).status, 413);
  assert.equal((await send([Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0xff, 0x7d])])).status, 400);
  assert.equal((await send([Buffer.from("{}")], "text/plain")).status, 415);
  assert.equal((await send([Buffer.from(JSON.stringify(intent))])).status, 200);
  assert.equal(calls.length, 2, "Rejected bodies never reach the mutation service");
});
