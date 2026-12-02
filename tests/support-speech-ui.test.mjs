import test from "node:test";
import assert from "node:assert/strict";
import { createSupportOfflineSpeechCapture } from "../src/support-speech-ui.js";
const SITE = "https://speech-ui.fixture.test";
const STAFF = { erpSite: SITE, erpUser: "staff@speech-ui.test", accountKind: "Staff",
  roles: ["Assignee"], capabilities: ["staff:tasks:read"] };
const CLIENT = { erpSite: SITE, erpUser: "client@speech-ui.test", accountKind: "Client",
  roles: ["Client"], capabilities: ["client:portal"] };
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(t) {
  const calls = [], texts = [], errors = [], states = [], recorders = [];
  const state = { available: true, permissionError: null, permissionWait: null, uploadWait: null,
    mediaCalls: 0, stoppedTracks: 0, wrongUser: false, now: 10000, words: ["Complete voice command"] };
  const stream = { getTracks: () => [{ stop: () => { state.stoppedTracks++; } }] };
  class Recorder {
    static isTypeSupported(value) { return value === "audio/webm"; }
    constructor() { this.state = "inactive"; recorders.push(this); }
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; queueMicrotask(() => this.onstop?.()); }
    emit(size = 128) { this.ondataavailable?.({ data: new Blob([new Uint8Array(size)], { type: "audio/webm" }) }); }
  }
  const browser = { MediaRecorder: Recorder, Blob, navigator: { mediaDevices: { getUserMedia: async () => {
    state.mediaCalls++; if (state.permissionError) throw state.permissionError;
    if (state.permissionWait) await state.permissionWait; return stream;
  } } } };
  const capture = createSupportOfflineSpeechCapture({ browser, clock: () => state.now,
    request: async (path, options) => {
      calls.push({ path, options });
      if (path === "/api/support/speech") return { erpSite: SITE, erpUser: STAFF.erpUser,
        available: state.available, languages: ["en-US", "ur-PK"] };
      if (state.uploadWait) await state.uploadWait;
      return { erpSite: SITE, erpUser: state.wrongUser ? CLIENT.erpUser : STAFF.erpUser,
        language: options.headers["X-Support-Language"], text: state.words.shift() || "Next segment",
        commandExecuted: false, transcriptPersisted: false };
    }, onState: value => states.push(value), onText: (...args) => texts.push(args), onError: value => errors.push(value) });
  capture.setIdentity(STAFF, "synthetic-session-1"); t.after(() => capture.abort());
  return { capture, calls, texts, errors, states, state, recorders };
}
test("two taps deliver one complete transcript to the existing planner contract and never submit while recording", async t => {
  const f = fixture(t); await f.capture.toggle("ur-PK");
  assert.equal(f.capture.segmentMs, 18000); assert.equal(f.state.mediaCalls, 1); assert.equal(f.recorders.length, 1);
  f.recorders[0].emit();
  assert.equal(f.calls.filter(row => row.path.endsWith("/transcribe")).length, 0); assert.equal(f.texts.length, 0);
  await f.capture.toggle("ur-PK"); await tick();
  assert.deepEqual(f.texts, [["Complete voice command", true]]); assert.equal(f.errors.length, 0);
  assert.equal(f.calls.at(-1).options.headers["X-Support-Language"], "ur-PK");
  assert.ok(f.state.stoppedTracks > 0); assert.equal(f.states.at(-1), false);
});
test("automatic 18-second segment rollover never submits a partial command", async t => {
  const f = fixture(t); f.state.words = ["First part", "final part"];
  await f.capture.toggle(); f.recorders[0].emit(); f.recorders[0].stop(); await tick();
  assert.equal(f.recorders.length, 2); assert.equal(f.texts.length, 0);
  f.state.now += 1000; f.recorders[1].emit(); await f.capture.toggle(); await tick();
  assert.deepEqual(f.texts, [["First part final part", true]]);
  assert.equal(f.calls.filter(row => row.path.endsWith("/transcribe")).length, 2);
});
test("Client and unavailable offline configuration do not open a microphone", async t => {
  const f = fixture(t); f.capture.setIdentity(CLIENT, "client-session");
  await f.capture.toggle(); assert.equal(f.state.mediaCalls, 0); assert.equal(f.calls.length, 0);
  f.capture.setIdentity(STAFF, "staff-session"); f.state.available = false;
  await f.capture.toggle(); assert.equal(f.state.mediaCalls, 0); assert.equal(f.texts.length, 0);
});
test("permission denial leaves text/manual controls available without transcription", async t => {
  const f = fixture(t); f.state.permissionError = Object.assign(new Error("denied"), { name: "NotAllowedError" });
  await f.capture.toggle(); assert.equal(f.texts.length, 0); assert.match(f.errors.at(-1), /permission was denied/i);
  assert.equal(f.calls.filter(row => row.path.endsWith("/transcribe")).length, 0);
});
test("identity change while microphone permission is pending closes stale tracks", async t => {
  const f = fixture(t); let release;
  f.state.permissionWait = new Promise(resolve => { release = resolve; });
  const starting = f.capture.toggle(); await tick();
  f.capture.setIdentity({ ...STAFF, erpUser: "other@speech-ui.test" }, "second-session");
  release(); await starting;
  assert.equal(f.recorders.length, 0); assert.ok(f.state.stoppedTracks > 0); assert.equal(f.texts.length, 0);
});
test("logout while a transcript is pending aborts requests and suppresses stale text", async t => {
  const f = fixture(t); let release;
  f.state.uploadWait = new Promise(resolve => { release = resolve; });
  await f.capture.toggle(); f.recorders[0].emit(); await f.capture.toggle(); await tick();
  const request = f.calls.find(row => row.path.endsWith("/transcribe"));
  f.capture.setIdentity(null, ""); assert.equal(request.options.signal.aborted, true);
  release(); await tick();
  assert.equal(f.texts.length, 0);
});
test("mismatched authenticated transcription identity fails closed", async t => {
  const f = fixture(t); f.state.wrongUser = true;
  await f.capture.toggle(); f.recorders[0].emit(); await f.capture.toggle(); await tick();
  assert.equal(f.texts.length, 0); assert.match(f.errors.at(-1), /identity/);
});
test("oversized raw audio is discarded without a partial planner request", async t => {
  const f = fixture(t); await f.capture.toggle(); f.recorders[0].emit(2 * 1024 * 1024 + 1); await tick();
  assert.equal(f.texts.length, 0); assert.match(f.errors.at(-1), /2 MB/);
  assert.equal(f.calls.filter(row => row.path.endsWith("/transcribe")).length, 0);
});
test("bounded pending segments stop capture and discard incomplete transcript when worker cannot keep up", async t => {
  const f = fixture(t); let release;
  f.state.uploadWait = new Promise(resolve => { release = resolve; });
  await f.capture.toggle();
  for (let i = 0; i < 4; i++) {
    const recorder = f.recorders.at(-1); recorder.emit(); recorder.stop(); await tick();
  }
  assert.equal(f.texts.length, 0); assert.match(f.errors.at(-1), /could not keep up/);
  release(); await tick(); assert.equal(f.texts.length, 0);
});
