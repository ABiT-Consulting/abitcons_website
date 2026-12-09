import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { getDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { getDefaultResultOrder } from "node:dns";
import { Agent } from "undici";
import { createSupportErpTransport } from "../server/support-erp-transport.js";

const SITE = "https://erp-transport.fixture.test";
const signal = () => AbortSignal.timeout(1000);
const fakeDispatcher = () => ({ destroy(callback) { callback(); } });

test("ERP transport preserves exact URL, credentials, body and deadline without changing process network policy", async () => {
  const before = [getDefaultAutoSelectFamily(), getDefaultAutoSelectFamilyAttemptTimeout(), getDefaultResultOrder()];
  const calls = [], agents = [];
  const dispatcher = fakeDispatcher();
  const transport = createSupportErpTransport({ erpSite: SITE,
    dispatcherFactory: options => { agents.push(options); return dispatcher; },
    fetchImpl: async (url, options) => { calls.push({ url, options }); return new Response("{}"); },
  });
  const deadline = signal(), body = new URLSearchParams({ usr: "fixture", pwd: "fixture-only-password" });
  const headers = { "Content-Type": "application/x-www-form-urlencoded" };
  await transport.fetch(SITE + "/api/method/login", { method: "POST", redirect: "manual", signal: deadline, body, headers });
  await transport.fetch(new URL(SITE + "/api/method/ping"), { signal: deadline });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, SITE + "/api/method/login");
  assert.equal(calls[0].options.body, body);
  assert.equal(calls[0].options.headers, headers);
  assert.equal(calls[0].options.signal, deadline);
  assert.equal(calls[0].options.redirect, "manual");
  assert.equal(calls[1].url, SITE + "/api/method/ping");
  assert.equal(calls[1].options.redirect, "error");
  assert.equal(calls[0].options.dispatcher, dispatcher);
  assert.equal(calls[1].options.dispatcher, dispatcher);
  assert.equal(agents.length, 1);
  assert.equal(agents[0].connect.family, 4);
  assert.equal(agents[0].autoSelectFamily, false);
  assert.equal(agents[0].connectTimeout, 10_000);
  assert.equal(agents[0].connect.rejectUnauthorized, undefined);
  assert.equal(agents[0].connect.servername, undefined);
  assert.equal(agents[0].connect.lookup, undefined);
  assert.deepEqual([getDefaultAutoSelectFamily(), getDefaultAutoSelectFamilyAttemptTimeout(), getDefaultResultOrder()], before);
  transport.close();
});

test("ERP transport dispatches the validated URL snapshot even if the input can change during conversion", async () => {
  let conversions = 0;
  const input = { toString() { return ++conversions === 1 ? SITE + "/api/method/ping" : "https://foreign.fixture.test/api"; } };
  const calls = [];
  const transport = createSupportErpTransport({ erpSite: SITE, dispatcherFactory: fakeDispatcher,
    fetchImpl: async url => { calls.push(String(url)); return new Response("{}"); } });
  await transport.fetch(input, { signal: signal() });
  assert.equal(conversions, 1);
  assert.deepEqual(calls, [SITE + "/api/method/ping"]);
  transport.close();
});

test("ERP transport makes one dispatch on connection failure and never retries a password POST", async () => {
  let calls = 0;
  const failure = new TypeError("Synthetic network failure");
  const transport = createSupportErpTransport({ erpSite: SITE, dispatcherFactory: fakeDispatcher,
    fetchImpl: async () => { calls++; throw failure; } });
  await assert.rejects(transport.fetch(SITE + "/api/method/login",
    { method: "POST", body: "fixture-only", redirect: "manual", signal: signal() }), error => error === failure);
  assert.equal(calls, 1);
  transport.close();
});

test("ERP transport rejects destination changes, redirects, caller dispatchers and aborted requests before dispatch", async () => {
  let calls = 0, agents = 0;
  const transport = createSupportErpTransport({ erpSite: SITE,
    dispatcherFactory: () => { agents++; return fakeDispatcher(); },
    fetchImpl: async () => { calls++; return new Response("{}"); } });
  for (const [url, options] of [
    ["https://foreign.fixture.test/api", { signal: signal() }],
    ["http://erp-transport.fixture.test/api", { signal: signal() }],
    ["https://user:password@erp-transport.fixture.test/api", { signal: signal() }],
    [SITE + "/api", { signal: signal(), redirect: "follow" }],
    [SITE + "/api", { signal: signal(), dispatcher: {} }],
    [SITE + "/api", {}],
  ]) await assert.rejects(transport.fetch(url, options), { status: 503 });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(transport.fetch(SITE + "/api", { signal: controller.signal }), { name: "AbortError" });
  assert.equal(calls, 0); assert.equal(agents, 0);
  transport.close();
});

test("ERP transport closes once and cannot dispatch through a stale service", async () => {
  let destroyed = 0, calls = 0;
  const transport = createSupportErpTransport({ erpSite: SITE,
    dispatcherFactory: () => ({ destroy(callback) { destroyed++; callback(); } }),
    fetchImpl: async () => { calls++; return new Response("{}"); } });
  await transport.fetch(SITE + "/api", { signal: signal() });
  transport.close(); transport.close();
  await assert.rejects(transport.fetch(SITE + "/api", { signal: signal() }), { status: 503 });
  assert.equal(destroyed, 1); assert.equal(calls, 1);
});

async function networkFixture(t, handle) {
  const requests = [], dnsCalls = [], agents = [];
  const server = createServer((request, response) => {
    requests.push({ host: request.headers.host, path: request.url, method: request.method });
    handle(request, response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject); server.listen(0, "127.0.0.1", resolve);
  });
  const site = "http://erp-transport.fixture.test:" + server.address().port;
  const transport = createSupportErpTransport({ erpSite: site, dispatcherFactory: options => {
    const agent = new Agent({ ...options, connect: { ...options.connect, lookup(hostname, settings, callback) {
      dnsCalls.push({ hostname, family: settings.family, all: settings.all });
      if (hostname !== "erp-transport.fixture.test" || settings.family !== 4) {
        callback(new Error("Fixture refuses any unexpected DNS route.")); return;
      }
      callback(null, "127.0.0.1", 4);
    } } });
    agents.push(agent); return agent;
  } });
  t.after(async () => {
    transport.close();
    await Promise.all(agents.map(agent => agent.destroy()));
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return { transport, site, requests, dnsCalls };
}

test("real scoped ERP HTTP transport keeps the hostname while allowing a delayed response", { timeout: 3000 }, async t => {
  const f = await networkFixture(t, (_request, response) => {
    setTimeout(() => { if (!response.destroyed) response.end('{"message":"pong"}'); }, 400);
  });
  const response = await f.transport.fetch(f.site + "/api/method/ping", { signal: AbortSignal.timeout(2000) });
  assert.deepEqual(await response.json(), { message: "pong" });
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].host, new URL(f.site).host);
  assert.deepEqual(f.dnsCalls, [{ hostname: "erp-transport.fixture.test", family: 4, all: undefined }]);
});

test("real ERP HTTP transport retains the complete-request deadline while response headers are delayed", { timeout: 3000 }, async t => {
  const f = await networkFixture(t, () => {});
  await assert.rejects(f.transport.fetch(f.site + "/api/method/login",
    { method: "POST", redirect: "manual", body: "fixture-only", signal: AbortSignal.timeout(100) }),
    error => ["TimeoutError", "AbortError"].includes(error.name));
  assert.equal(f.requests.length, 1);
});

test("real ERP HTTP body stalls remain bounded by the caller's deadline", { timeout: 3000 }, async t => {
  const f = await networkFixture(t, (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" }); response.write('{"message":');
  });
  const response = await f.transport.fetch(f.site + "/api/method/ping", { signal: AbortSignal.timeout(100) });
  await assert.rejects(response.text(), error => ["TimeoutError", "AbortError"].includes(error.name));
  assert.equal(f.requests.length, 1);
});

test("real ERP HTTP redirects do not replay a POST or dispatch to another endpoint", { timeout: 3000 }, async t => {
  const f = await networkFixture(t, (_request, response) => {
    response.writeHead(307, { location: "/unexpected" }); response.end();
  });
  await assert.rejects(f.transport.fetch(f.site + "/api/method/login",
    { method: "POST", body: "fixture-only", signal: signal() }));
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].path, "/api/method/login");
});
