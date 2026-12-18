import test from "node:test";
import assert from "node:assert/strict";
import {
  createSupportOpenClawWhatsAppTransport,
  validateSupportOpenClawWhatsAppSettings,
} from "../server/support-openclaw-whatsapp.js";

const SITE = "https://openclaw-support.test";
const ENDPOINT = "http://127.0.0.1:18789/tools/invoke";
const TOKEN = "synthetic-openclaw-private-gateway-token";
const ACCOUNT = "support-existing-account";
const AGENT = "abit-support";
const SESSION = "agent:abit-support:support-notifications";
const KEY = "ticket-created:synthetic-delivery:whatsapp";
const settings = extra => ({
  provider: "OPENCLAW_GATEWAY_HTTP", reviewed: true, accountVerified: true,
  agentId: AGENT, sessionKey: SESSION, supportRoutingReviewed: true,
  accountId: ACCOUNT, endpoint: ENDPOINT, gatewayTokenRef: "synthetic/support/openclaw-token",
  timeoutMs: 5000, ...extra,
});
const request = extra => ({
  application: "support", erpSite: SITE, accountId: ACCOUNT, channel: "whatsapp",
  recipient: "+923078111664", text: "New support ticket TASK-SYNTHETIC\nPriority: Normal",
  idempotencyKey: KEY, ...extra,
});
function receipt(extra = {}) {
  const details = {
    channel: "whatsapp", to: "+923078111664", via: "gateway", accountId: ACCOUNT,
    result: { runId: KEY, messageId: "SYNTHETIC-WHATSAPP-RECEIPT", channel: "whatsapp",
      toJid: "923078111664@s.whatsapp.net" },
    ...extra,
  };
  return { ok: true, result: { details, content: [{ type: "text", text: JSON.stringify(details) }] } };
}
function response(value = receipt(), options = {}) {
  return new Response(typeof value === "string" ? value : JSON.stringify(value), {
    status: 200, headers: { "content-type": "application/json" }, ...options,
  });
}
function fixture(options = {}) {
  const state = { credentials: [], calls: [], checks: 0 };
  const supplied = options.settings || settings();
  const transport = createSupportOpenClawWhatsAppTransport({
    settings: supplied, erpSite: SITE, environment: "DEV",
    resolveSecret: async reference => {
      state.credentials.push(reference);
      return options.resolveSecret ? options.resolveSecret(reference) : TOKEN;
    },
    checkConfiguration: () => { state.checks++; options.checkConfiguration?.(); },
    fetchImpl: async (url, init) => {
      state.calls.push({ url, init });
      return options.fetchImpl ? options.fetchImpl(url, init) : response(options.receipt || receipt());
    },
  });
  return { transport, state, supplied };
}
const isUncertain = error => error?.code === "SUPPORT_OPENCLAW_UNCERTAIN" &&
  error.outcome === "UNCERTAIN" && !String(error.message).includes(TOKEN) && error.cause === undefined;

test("OpenClaw constructor validates only structure and performs no credentials, network or checks", () => {
  const f = fixture();
  assert.equal(typeof f.transport.send, "function");
  assert.ok(Object.isFrozen(f.transport));
  assert.deepEqual(f.state, { credentials: [], calls: [], checks: 0 });
  assert.equal(validateSupportOpenClawWhatsAppSettings(settings()).provider, "OPENCLAW_GATEWAY_HTTP");
});

test("OpenClaw refuses every unreviewed, unverified or alternate endpoint before I/O", () => {
  const invalid = [
    { reviewed: false }, { accountVerified: false }, { provider: "OTHER_PROVIDER" },
    { accountId: "" }, { accountId: " account" }, { gatewayTokenRef: "" },
    { timeoutMs: 4999 }, { timeoutMs: 60001 }, { timeoutMs: 5000.1 },
    { endpoint: "http://localhost:18789/tools/invoke" },
    { endpoint: "http://127.0.0.1:18790/tools/invoke" },
    { endpoint: "http://127.0.0.1:18789/api/v1/chat/completions" },
    { endpoint: ENDPOINT + "/" }, { endpoint: ENDPOINT + "?redirect=https://other.test" },
    { endpoint: ENDPOINT + "#fragment" },
    { endpoint: "http://user:secret@127.0.0.1:18789/tools/invoke" },
    { endpoint: "https://other.test/tools/invoke" },
  ];
  for (const value of invalid) {
    assert.throws(() => fixture({ settings: settings(value) }),
      error => error.code === "SUPPORT_OPENCLAW_CONFIGURATION_INVALID");
  }
});

test("OpenClaw requires reviewed existing Support routing with an exact non-default session", () => {
  for (const extra of [
    { supportRoutingReviewed: undefined }, { supportRoutingReviewed: false },
    { agentId: undefined }, { agentId: "" }, { agentId: "ABIT-SUPPORT" },
    { agentId: "abit support" }, { sessionKey: undefined }, { sessionKey: "" },
    { sessionKey: "main" }, { sessionKey: "global" }, { sessionKey: "support-notifications" },
    { sessionKey: "agent:other-agent:support-notifications" },
    { sessionKey: "agent:abit-support:main" }, { sessionKey: "agent:abit-support:global" },
    { sessionKey: "agent:abit-support:main:thread" },
    { sessionKey: "agent:abit-support:global:thread" },
    { sessionKey: "agent:abit-support:" }, { sessionKey: "agent:abit-support:Session" },
  ]) {
    assert.throws(() => fixture({ settings: settings(extra) }),
      error => error.code === "SUPPORT_OPENCLAW_CONFIGURATION_INVALID");
  }
});

test("OpenClaw sends exactly once with canonical target, explicit account and both retained delivery keys", async () => {
  const f = fixture();
  const result = await f.transport.send(request());
  assert.deepEqual(f.state.credentials, ["synthetic/support/openclaw-token"]);
  assert.equal(f.state.calls.length, 1);
  const { url, init } = f.state.calls[0];
  assert.equal(url, ENDPOINT);
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.equal(init.credentials, "omit");
  assert.equal(init.headers.authorization, "Bearer " + TOKEN);
  assert.deepEqual(JSON.parse(init.body), {
    tool: "message", action: "send", idempotencyKey: KEY,
    agentId: AGENT, sessionKey: SESSION,
    args: { channel: "whatsapp", accountId: ACCOUNT, target: "+923078111664",
      message: request().text, idempotencyKey: KEY },
  });
  assert.equal(Object.hasOwn(JSON.parse(init.body), "dryRun"), false);
  assert.equal(Object.hasOwn(JSON.parse(init.body).args, "dryRun"), false);
  assert.deepEqual(result, { state: "ACCEPTED", accountId: ACCOUNT, channel: "whatsapp",
    recipient: "+923078111664", messageId: "SYNTHETIC-WHATSAPP-RECEIPT", idempotencyKey: KEY });
  assert.ok(Object.isFrozen(result));
  assert.equal(JSON.stringify(result).includes(TOKEN), false);
});

test("OpenClaw freezes reviewed account/reference even if caller later mutates supplied settings", async () => {
  const f = fixture();
  f.supplied.accountId = "different-account";
  f.supplied.endpoint = "https://different.test/send";
  f.supplied.gatewayTokenRef = "different-secret";
  f.supplied.agentId = "other-agent";
  f.supplied.sessionKey = "agent:other-agent:main";
  await f.transport.send(request());
  assert.equal(f.state.calls[0].url, ENDPOINT);
  assert.deepEqual(f.state.credentials, ["synthetic/support/openclaw-token"]);
  assert.equal(JSON.parse(f.state.calls[0].init.body).args.accountId, ACCOUNT);
  assert.equal(JSON.parse(f.state.calls[0].init.body).agentId, AGENT);
  assert.equal(JSON.parse(f.state.calls[0].init.body).sessionKey, SESSION);
});

test("OpenClaw rejects foreign scope, user-controlled HTTP options and malformed payloads before credential reads", async () => {
  const f = fixture();
  const invalid = [
    { application: "hafilat" }, { erpSite: "https://foreign.test" }, { accountId: "foreign" },
    { channel: "email" }, { recipient: "923078111664" }, { recipient: "+923078111664, +923001111111" },
    { recipient: "123@g.us" }, { text: "" }, { text: " \n" }, { text: "bad\u0000text" },
    { text: "x".repeat(3501) }, { text: "\ud800" },
    { idempotencyKey: "" }, { idempotencyKey: "new\nkey" }, { idempotencyKey: "x".repeat(201) },
    { endpoint: "http://other.test" }, { headers: { authorization: "injected" } },
    { dryRun: true }, { action: "broadcast" },
    { agentId: "other-agent" }, { sessionKey: "main" },
  ];
  for (const value of invalid) {
    await assert.rejects(f.transport.send(request(value)),
      error => error.code === "SUPPORT_OPENCLAW_REQUEST_INVALID");
  }
  assert.equal(f.state.calls.length, 0);
  assert.equal(f.state.credentials.length, 0);
});

test("OpenClaw preserves Urdu and line breaks in the server-prepared ticket text", async () => {
  const f = fixture();
  const text = "نیا سپورٹ ٹکٹ\nدرخواست کا جائزہ لیں۔";
  await f.transport.send(request({ text }));
  assert.equal(JSON.parse(f.state.calls[0].init.body).args.message, text);
});

test("OpenClaw refuses mismatched account, channel, destination and provider correlation", async () => {
  const variants = [
    { accountId: "other-account" }, { channel: "telegram" }, { to: "+923001111111" },
    { to: "923078111664" }, { via: "llm" },
    { result: { ...receipt().result.details.result, channel: "telegram" } },
    { result: { ...receipt().result.details.result, accountId: "other-account" } },
    { result: { ...receipt().result.details.result, runId: "other-delivery" } },
    { result: { ...receipt().result.details.result, toJid: "923001111111@s.whatsapp.net" } },
    { result: { ...receipt().result.details.result, chatId: "123@g.us" } },
  ];
  for (const extra of variants) {
    const f = fixture({ receipt: receipt(extra) });
    await assert.rejects(f.transport.send(request()), isUncertain);
    assert.equal(f.state.calls.length, 1);
  }
});

test("OpenClaw accepts the documented direct core receipt with sent status and one native ID", async () => {
  const f = fixture({ receipt: receipt({ via: "direct", deliveryStatus: "sent",
    result: { messageId: "SYNTHETIC-DIRECT-ID", channel: "whatsapp", toJid: "923078111664@s.whatsapp.net" } }) });
  assert.equal((await f.transport.send(request())).messageId, "SYNTHETIC-DIRECT-ID");
  assert.equal(f.state.calls.length, 1);
});

test("OpenClaw does not treat HTTP 200 or text-only tool output as provider acceptance", async () => {
  for (const value of [
    { ok: true }, { ok: true, result: { message: "Sent" } },
    { ok: true, result: { content: receipt().result.content } },
    receipt({ result: {} }), receipt({ accountId: undefined }),
    receipt({ result: { messageId: "" } }), receipt({ result: { messageId: TOKEN } }),
    receipt({ result: { messageId: ["first", "second"] } }),
  ]) {
    const f = fixture({ receipt: value });
    await assert.rejects(f.transport.send(request()), isUncertain);
    assert.equal(f.state.calls.length, 1);
  }
});

test("OpenClaw rejects ambiguous native IDs and contradictory mirrored account/destination evidence", async () => {
  const conflictingText = receipt();
  conflictingText.result.content[0].text = JSON.stringify({ ...conflictingText.result.details,
    result: { ...conflictingText.result.details.result, messageId: "DIFFERENT-ID" } });
  const conflictingAccount = receipt();
  conflictingAccount.result.content[0].text = JSON.stringify({ ...conflictingAccount.result.details,
    accountId: "other-account" });
  const conflictingTarget = receipt();
  conflictingTarget.result.content[0].text = JSON.stringify({ ...conflictingTarget.result.details,
    to: "+923001111111" });
  for (const value of [
    receipt({ messageId: "DIFFERENT-ID" }),
    receipt({ result: { ...receipt().result.details.result, messageIds: ["first", "second"] } }),
    receipt({ result: { ...receipt().result.details.result, providerMessageId: "DIFFERENT-ID" } }),
    conflictingText, conflictingAccount, conflictingTarget,
  ]) {
    const f = fixture({ receipt: value });
    await assert.rejects(f.transport.send(request()), isUncertain);
    assert.equal(f.state.calls.length, 1);
  }
});

test("OpenClaw holds queued, suppressed, dry-run, partial and failed outcomes without retry", async () => {
  for (const extra of [
    { status: "delivery_queued", delivered: false },
    { status: "suppressed", reason: "metadata_echo" }, { dryRun: true },
    { deliveryStatus: "partial_failed", sentBeforeError: true },
    { deliveryStatus: "failed" }, { deliveryStatus: "suppressed" },
    { error: "provider error " + TOKEN }, { ok: false },
    { messageDelivery: { status: "settled", partialDelivery: true } },
    { messageDelivery: { status: "queued", partialDelivery: false } },
  ]) {
    const f = fixture({ receipt: receipt(extra) });
    await assert.rejects(f.transport.send(request()), isUncertain);
    assert.equal(f.state.calls.length, 1);
  }
});

test("OpenClaw checks outer and tool-level errors even when a plausible native receipt is present", async () => {
  for (const value of [
    { ...receipt(), ok: false },
    { ...receipt(), error: { message: TOKEN } },
    { ...receipt(), result: { ...receipt().result, isError: true } },
  ]) {
    const f = fixture({ receipt: value });
    await assert.rejects(f.transport.send(request()), isUncertain);
    assert.equal(f.state.calls.length, 1);
  }
});

test("OpenClaw does not retry HTTP refusal, redirect, malformed JSON or wrong content type", async () => {
  const responders = [
    () => response({ error: TOKEN }, { status: 401 }),
    () => response({ error: TOKEN }, { status: 429 }),
    () => response({ error: TOKEN }, { status: 503 }),
    () => response("", { status: 302, headers: { location: "https://other.test" } }),
    () => response('{"incomplete":"' + TOKEN),
    () => response(receipt(), { headers: { "content-type": "text/html" } }),
  ];
  for (const responder of responders) {
    const f = fixture({ fetchImpl: responder });
    await assert.rejects(f.transport.send(request()), isUncertain);
    assert.equal(f.state.calls.length, 1);
  }
});

test("OpenClaw enforces advertised and streamed response bounds before retaining provider data", async () => {
  let cancelled = false;
  const tooLarge = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(65537)); },
    cancel() { cancelled = true; },
  });
  const f = fixture({ fetchImpl: () => new Response(tooLarge,
    { headers: { "content-type": "application/json" } }) });
  await assert.rejects(f.transport.send(request()), error => isUncertain(error) &&
    error.reason === "RESPONSE_BOUND_EXCEEDED");
  assert.equal(cancelled, true);
  assert.equal(f.state.calls.length, 1);
  const declared = fixture({ fetchImpl: () => response(receipt(),
    { headers: { "content-type": "application/json", "content-length": "9999999" } }) });
  await assert.rejects(declared.transport.send(request()), error => isUncertain(error) &&
    error.reason === "RESPONSE_BOUND_EXCEEDED");
  assert.equal(declared.state.calls.length, 1);
});

test("OpenClaw never exposes thrown credential values, provider response or HTTP options", async () => {
  const f = fixture({ fetchImpl: (_url, init) => { throw new Error(JSON.stringify(init)); } });
  await assert.rejects(f.transport.send(request()), error => isUncertain(error) &&
    !JSON.stringify(error).includes(TOKEN) && !error.message.includes(request().text));
  assert.equal(f.state.calls.length, 1);
  const missing = fixture({ resolveSecret: () => { throw new Error(TOKEN); } });
  await assert.rejects(missing.transport.send(request()), error =>
    error.code === "SUPPORT_OPENCLAW_CREDENTIAL_UNAVAILABLE" && !error.message.includes(TOKEN));
  assert.equal(missing.state.calls.length, 0);
});

test("OpenClaw rejects malformed bearer credentials before dispatch and does not send them in JSON", async () => {
  for (const token of ["", "short", TOKEN + "\n", "Bearer " + TOKEN, null, { token: TOKEN }]) {
    const f = fixture({ resolveSecret: () => token });
    await assert.rejects(f.transport.send(request()), error =>
      error.code === "SUPPORT_OPENCLAW_CREDENTIAL_UNAVAILABLE");
    assert.equal(f.state.calls.length, 0);
  }
  const f = fixture();
  await f.transport.send(request());
  assert.equal(f.state.calls[0].init.body.includes(TOKEN), false);
});

test("OpenClaw configuration invalidated during credential lookup prevents any dispatch", async () => {
  let current = true;
  const f = fixture({
    resolveSecret: () => { current = false; return TOKEN; },
    checkConfiguration: () => { if (!current) throw new Error("private configuration " + TOKEN); },
  });
  await assert.rejects(f.transport.send(request()), isUncertain);
  assert.equal(f.state.calls.length, 0);
});

test("OpenClaw lost response times out once, aborts its HTTP request and cannot silently retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture({ fetchImpl: (_url, init) => new Promise((_, reject) =>
    init.signal.addEventListener("abort", () => reject(new Error(TOKEN)), { once: true })) });
  const pending = f.transport.send(request());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(f.state.calls.length, 1);
  t.mock.timers.tick(5001);
  await assert.rejects(pending, error => isUncertain(error) && error.reason === "TIMEOUT");
  assert.equal(f.state.calls[0].init.signal.aborted, true);
  t.mock.timers.tick(600000);
  assert.equal(f.state.calls.length, 1);
});

test("OpenClaw a delayed credential result after deadline cannot start an HTTP send", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let release;
  const f = fixture({ resolveSecret: () => new Promise(resolve => { release = resolve; }) });
  const pending = f.transport.send(request());
  t.mock.timers.tick(5001);
  await assert.rejects(pending, error => isUncertain(error) && error.reason === "TIMEOUT");
  release(TOKEN);
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(f.state.calls.length, 0);
});

test("OpenClaw late native receipt cannot turn a timed-out attempt into accepted or trigger a retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let release;
  const f = fixture({ fetchImpl: () => new Promise(resolve => { release = resolve; }) });
  const pending = f.transport.send(request());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(f.state.calls.length, 1);
  t.mock.timers.tick(5001);
  await assert.rejects(pending, error => isUncertain(error) && error.reason === "TIMEOUT");
  release(response());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(600000);
  assert.equal(f.state.calls.length, 1);
});
