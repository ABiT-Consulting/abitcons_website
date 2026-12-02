import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SUPPORT_SPEECH_REFERENCE, readSupportSpeechConfiguration, createSupportSpeechService,
  createSupportSpeechRoutes } from "../server/support-speech.js";

const SITE = "https://speech-erp.fixture.test";
const config = extra => ({ schemaVersion: 1, environment: "DEV", reviewed: true,
  reviewId: "synthetic-speech-dev", expiresAt: "2099-01-01T00:00:00Z", ...SUPPORT_SPEECH_REFERENCE, ...extra });
const user = () => ({ erpSite: SITE, erpUser: randomUUID() + "@speech.test", accountKind: "Staff",
  roles: ["Assignee"], capabilities: ["staff:tasks:read"] });
const client = { erpSite: SITE, erpUser: "client@speech.test", accountKind: "Client",
  roles: ["Client"], capabilities: ["client:portal"] };
function audio() { const value = Buffer.alloc(128); Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(value); return value; }
function request(bytes = audio(), extra = {}) {
  const req = Readable.from([bytes]); req.headers = { "content-type": "audio/webm", ...extra }; req.method = "POST"; return req;
}
function fixture(t, options = {}) {
  let current = user(), authorizationCalls = 0;
  const calls = [], children = [], controls = { hold: false, text: "Assign task to the current assignee",
    afterInput: null, reference: null, invalidJson: false };
  const executor = (python, args, settings) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.kill = () => { queueMicrotask(() => child.emit("close", null)); return true; };
    child.complete = () => queueMicrotask(() => {
      child.stdout.emit("data", Buffer.from(controls.invalidJson ? "invalid" : JSON.stringify({ text: controls.text })));
      child.emit("close", 0);
    });
    child.stdin.end = bytes => {
      calls.push({ python, args, settings, audioBytes: bytes.length });
      controls.afterInput?.(child);
      if (!controls.hold) child.complete();
    };
    children.push(child); return child;
  };
  const service = createSupportSpeechService({ erpSite: SITE,
    configuration: options.disabled ? null : config(), executor,
    authorizeStaff: async () => { authorizationCalls++; return current; },
    referenceVerifier: async () => { await controls.reference?.(); return options.referenceUnavailable !== true; } });
  t.after(() => children.forEach(child => child.removeAllListeners()));
  return { service, controls, calls, children, identity: () => current,
    setIdentity(value) { current = value; }, authorizationCalls: () => authorizationCalls };
}

test("offline speech configuration is private, expiring, exact-reference only and retains raw schema", async t => {
  const dir = mkdtempSync(join(tmpdir(), "support-speech-config-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "speech.json"); writeFileSync(path, JSON.stringify(config()), { mode: 0o600 });
  assert.deepEqual(readSupportSpeechConfiguration(path), config());
  assert.equal(readSupportSpeechConfiguration(""), null); assert.equal(readSupportSpeechConfiguration("relative.json"), null);
  chmodSync(path, 0o640); assert.equal(readSupportSpeechConfiguration(path), null); chmodSync(path, 0o600);
  const link = join(dir, "link.json"); symlinkSync(path, link); assert.equal(readSupportSpeechConfiguration(link), null);
  for (const bad of [{ reviewed: false }, { expiresAt: "2020-01-01T00:00:00Z" }, { environment: "PRODUCTION" },
    { scriptPath: "/tmp/arbitrary-command.py" }, { pythonPath: "/bin/sh" }, { scriptSha256: "0".repeat(64) },
    { modelSnapshotsPath: "/tmp/download-model" }, { credential: "must-not-be-accepted" }]) {
    writeFileSync(path, JSON.stringify(config(bad))); assert.equal(readSupportSpeechConfiguration(path), null);
  }
});

test("speech worker is the exact pinned existing DevPulse component", () => {
  const bytes = readFileSync(new URL("../server/vendor/devpulse/speech-transcription.mjs", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "d76366e193368ab9d5626897ec6795f3a1e97c771032fd2c26cc5be63a2835ad");
});

test("absent reviewed reference disables speech without enabling Client capture or spawning a worker", async t => {
  const f = fixture(t, { disabled: true });
  const state = await f.service.state({});
  assert.equal(state.available, false); assert.equal(state.erpSite, SITE); assert.equal(state.erpUser, f.identity().erpUser);
  assert.equal(state.commandExecuted, false);
  await assert.rejects(f.service.transcribe(request()), error => error.status === 503);
  f.setIdentity(client); await assert.rejects(f.service.state({}), error => error.status === 403);
  assert.equal(f.calls.length, 0);
});

test("offline speech reuses the exact worker, sanitizes environment, verifies identity and never executes a command", async t => {
  const f = fixture(t); f.controls.text = "کامران کو یہ کام دے دیں";
  const result = await f.service.transcribe(request(), { language: "ur-PK" });
  assert.equal(result.text, f.controls.text); assert.equal(result.language, "ur-PK");
  assert.equal(result.erpSite, SITE); assert.equal(result.erpUser, f.identity().erpUser);
  assert.equal(result.commandExecuted, false); assert.equal(result.transcriptPersisted, false);
  const call = f.calls[0];
  assert.equal(call.python, SUPPORT_SPEECH_REFERENCE.pythonPath);
  assert.deepEqual(call.args, [SUPPORT_SPEECH_REFERENCE.scriptPath, "ur-PK"]);
  assert.equal(call.settings.shell, false);
  assert.equal(call.settings.env.HF_HUB_OFFLINE, "1"); assert.equal(call.settings.env.TRANSFORMERS_OFFLINE, "1");
  assert.equal(call.settings.env.PYTHONDONTWRITEBYTECODE, "1");
  assert.equal(call.settings.env.ERPNEXT_SUPPORT_API_SECRET, undefined);
  assert.equal(call.settings.env.SUPPORT_RELAY_TOKEN, undefined);
  assert.ok(f.authorizationCalls() >= 3); assert.equal(f.calls.length, 1);
});

test("speech rejects MIME, signature, size, encoding and language violations before worker execution", async t => {
  const f = fixture(t);
  for (const [req, options, status] of [
    [request(audio(), { "content-type": "application/json" }), {}, 415],
    [request(Buffer.alloc(128)), {}, 415],
    [request(Buffer.alloc(127)), {}, 400],
    [request(audio(), { "content-length": "2097153" }), {}, 413],
    [request(audio(), { "content-encoding": "gzip" }), {}, 415],
    [request(), { language: "../../python" }, 400],
  ]) await assert.rejects(f.service.transcribe(req, options), error => error.status === status);
  assert.equal(f.calls.length, 0);
});

test("fresh role and identity changes during transcription discard the result", async t => {
  const f = fixture(t);
  f.controls.afterInput = () => f.setIdentity(client);
  await assert.rejects(f.service.transcribe(request()), error => error.status === 403);
  assert.equal(f.calls.length, 1);
  const changed = fixture(t);
  changed.controls.afterInput = () => changed.setIdentity(user());
  await assert.rejects(changed.service.transcribe(request()), error => error.status === 403);
});

test("readiness rechecks actor identity after reference lookup", async t => {
  const f = fixture(t); f.controls.reference = () => f.setIdentity(user());
  await assert.rejects(f.service.state({}), error => error.status === 403);
});

test("DevPulse per-user burst guard remains active and cannot repeat a worker immediately", async t => {
  const f = fixture(t);
  await f.service.transcribe(request());
  await assert.rejects(f.service.transcribe(request()), error => error.status === 429);
  assert.equal(f.calls.length, 1);
});

test("DevPulse global concurrency cap and cancellation are preserved with mocked executors", async t => {
  const first = fixture(t), second = fixture(t), third = fixture(t);
  first.controls.hold = true; second.controls.hold = true;
  let entered = 0, ready; const started = new Promise(resolve => { ready = resolve; });
  const mark = () => { if (++entered === 2) ready(); };
  first.controls.afterInput = mark; second.controls.afterInput = mark;
  const controller = new AbortController();
  const one = first.service.transcribe(request(), { signal: controller.signal });
  const oneRejected = assert.rejects(one, error => [499, 503].includes(error.status));
  const two = second.service.transcribe(request());
  await started;
  await assert.rejects(third.service.transcribe(request()), error => error.status === 429);
  assert.equal(third.calls.length, 0);
  controller.abort(); second.children[0].complete();
  await oneRejected; assert.equal((await two).commandExecuted, false);
});

test("invalid worker output and overlong transcript fail without a usable command receipt", async t => {
  const malformed = fixture(t); malformed.controls.invalidJson = true;
  await assert.rejects(malformed.service.transcribe(request()), error => error.status === 502);
  const long = fixture(t); long.controls.text = "x".repeat(6001);
  await assert.rejects(long.service.transcribe(request()), error => error.status === 422);
});

test("speech route uses current Staff identity, raw bounded input and no-store response", async t => {
  const f = fixture(t);
  const route = createSupportSpeechRoutes({ service: f.service, sendJson(response, status, value) {
    response.status = status; response.value = value; response.writableEnded = true;
  } });
  const req = request(); req.headers["x-support-language"] = "en-US";
  const response = new EventEmitter(); response.headers = {};
  response.setHeader = (key, value) => { response.headers[key] = value; };
  assert.equal(await route(req, response, new URL("/api/support/speech/transcribe", SITE)), true);
  assert.equal(response.status, 200); assert.equal(response.headers["Cache-Control"], "no-store");
  assert.equal(response.value.erpUser, f.identity().erpUser);
  assert.equal(response.value.commandExecuted, false);
  assert.equal(await route(request(), {}, new URL("/api/support/elsewhere", SITE)), false);
});
