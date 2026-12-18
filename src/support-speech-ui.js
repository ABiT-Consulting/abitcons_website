import { supportWorkspaceAccess } from "./support-staff-ui.js";

const SEGMENT_MS = 18000, MAX_BYTES = 2 * 1024 * 1024, MAX_TEXT = 6000, MAX_PENDING = 3;
const formats = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
/**
 * Port of the inspected DevPulse segmented, two-tap fallback. No automatic planner call
 * occurs before Stop and all segments finish. Root owns authenticated raw requests.
 */
export function createSupportOfflineSpeechCapture({ request, browser = globalThis,
  onState = () => {}, onText = () => {}, onError = () => {}, clock = Date.now } = {}) {
  if (typeof request !== "function") throw new Error("Use the existing authenticated Support request adapter.");
  let identity = null, sessionKey = "", epoch = 0, active = null;
  const Recorder = browser.MediaRecorder, BlobType = browser.Blob || globalThis.Blob;
  const mime = () => {
    try { return typeof Recorder === "function" ? formats.find(type => Recorder.isTypeSupported(type)) || "" : ""; }
    catch { return ""; }
  };
  const authorized = () => supportWorkspaceAccess(identity).isStaff && identity.erpSite && identity.erpUser && sessionKey;
  const current = state => active === state && state.epoch === epoch && authorized() &&
    state.sessionKey === sessionKey && state.erpSite === identity.erpSite && state.erpUser === identity.erpUser;
  const release = state => {
    clearTimeout(state.segmentTimer);
    state.stream?.getTracks().forEach(track => { try { track.stop(); } catch {} });
  };
  const abort = () => {
    epoch++; const previous = active; active = null;
    if (previous) {
      previous.cancelled = true; previous.controller.abort(); release(previous); previous.transcripts.length = 0;
      try { if (previous.recorder?.state === "recording") previous.recorder.stop(); } catch {}
    }
    onState(false);
  };
  const setIdentity = (next, key = "") => {
    const allowed = supportWorkspaceAccess(next).isStaff && typeof key === "string" && key;
    if (!allowed || key !== sessionKey || next?.erpSite !== identity?.erpSite || next?.erpUser !== identity?.erpUser) abort();
    identity = allowed ? next : null; sessionKey = allowed ? key : "";
    return Boolean(authorized());
  };
  const sameResponse = (state, result) => result?.erpSite === state.erpSite && result.erpUser === state.erpUser;
  function fail(state, message) {
    if (!current(state)) return;
    abort(); onError(message);
  }
  async function finish(state) {
    if (state.finishing) return;
    state.finishing = true; release(state);
    try {
      await state.chain;
      if (!current(state)) return;
      if (state.failure) throw state.failure;
      const text = state.transcripts.join(" ").replace(/\s+/g, " ").trim();
      if (!text || text.length > MAX_TEXT) throw new Error("No usable complete command was captured. Type or shorten your command.");
      active = null; state.transcripts.length = 0; onState(false); onText(text, true);
    } catch (failure) { fail(state, failure?.message || "Speech processing failed. Use text."); }
  }
  function queue(state, blob) {
    if (!current(state) || blob.size < 128) return;
    if (blob.size > MAX_BYTES || state.pending >= MAX_PENDING) {
      fail(state, "Speech processing could not keep up. No partial command was submitted. Use text or retry."); return;
    }
    state.pending++;
    state.chain = state.chain.then(async () => {
      if (!current(state) || state.failure) return;
      const gap = clock() - state.lastUpload;
      if (state.lastUpload && gap < 650) await new Promise(resolve => setTimeout(resolve, 650 - gap));
      if (!current(state)) return;
      state.lastUpload = clock();
      const result = await request("/api/support/speech/transcribe", { method: "POST", body: blob,
        headers: { "Content-Type": blob.type, "X-Support-Language": state.language }, signal: state.controller.signal });
      if (!current(state)) return;
      if (!sameResponse(state, result) || result.commandExecuted !== false || result.transcriptPersisted !== false ||
          result.language !== state.language || typeof result.text !== "string")
        throw new Error("Speech response identity could not be verified.");
      state.transcripts.push(result.text.trim());
      if (state.transcripts.join(" ").length > MAX_TEXT) throw new Error("The spoken command is too long. Type a shorter command.");
    }).catch(failure => {
      state.failure = failure; fail(state, failure?.message || "Speech recognition failed. No partial command was submitted.");
    }).finally(() => { state.pending--; });
  }
  function beginSegment(state) {
    if (!current(state) || state.stopping) return;
    let bytes = 0, chunks = [];
    const recorder = new Recorder(state.stream, { mimeType: state.mime, audioBitsPerSecond: 32000 });
    state.recorder = recorder;
    recorder.ondataavailable = event => {
      if (!current(state) || !event.data?.size) return;
      bytes += event.data.size;
      if (bytes > MAX_BYTES) { chunks = []; fail(state, "Microphone audio exceeded 2 MB. No partial command was submitted."); return; }
      chunks.push(event.data);
    };
    recorder.onerror = () => fail(state, "Microphone recording failed. Check your device or use text.");
    recorder.onstop = () => {
      clearTimeout(state.segmentTimer);
      if (!current(state)) { chunks = []; return; }
      if (chunks.length) queue(state, new BlobType(chunks, { type: state.mime.split(";")[0] }));
      chunks = [];
      if (!current(state)) return;
      if (state.stopping) void finish(state);
      else {
        try { beginSegment(state); } catch { fail(state, "Microphone recording could not continue. Use text."); }
      }
    };
    recorder.start(500);
    state.segmentTimer = setTimeout(() => {
      if (current(state) && !state.stopping && recorder.state === "recording") recorder.stop();
    }, SEGMENT_MS);
  }
  async function toggle(language = "en-US") {
    if (active) {
      const state = active;
      if (!state.stream) { abort(); return; }
      if (state.stopping) return;
      state.stopping = true; clearTimeout(state.segmentTimer);
      try { if (state.recorder?.state === "recording") state.recorder.stop(); else void finish(state); }
      catch { fail(state, "Microphone recording could not stop. Use text."); }
      return;
    }
    if (!authorized()) { onError("Sign in to your current Staff workspace before speaking."); return; }
    if (!["en-US", "ur-PK"].includes(language)) { onError("Choose English or Urdu speech input."); return; }
    const type = mime();
    if (!type || !browser.navigator?.mediaDevices?.getUserMedia) {
      onError("Microphone recording is unavailable on this device. Use text or manual controls."); return;
    }
    const state = { epoch: ++epoch, erpSite: identity.erpSite, erpUser: identity.erpUser,
      sessionKey, language, mime: type, controller: new AbortController(), stream: null, recorder: null,
      chain: Promise.resolve(), transcripts: [], pending: 0, lastUpload: 0, stopping: false, finishing: false, failure: null };
    active = state;
    try {
      const readiness = await request("/api/support/speech", { method: "GET", signal: state.controller.signal });
      if (!current(state)) return;
      if (!sameResponse(state, readiness) || readiness.available !== true || !readiness.languages?.includes(language))
        throw new Error("Offline speech is unavailable. Use text or manual controls.");
      const stream = await browser.navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (!current(state)) { stream.getTracks().forEach(track => { try { track.stop(); } catch {} }); return; }
      state.stream = stream; beginSegment(state); onState(true);
    } catch (failure) {
      fail(state, failure?.name === "NotAllowedError" ? "Microphone permission was denied. Use text or allow it in device settings." :
        failure?.message || "Microphone recording could not start. Use text.");
    }
  }
  return Object.freeze({ toggle, abort, setIdentity,
    supported: Boolean(mime() && browser.navigator?.mediaDevices?.getUserMedia), segmentMs: SEGMENT_MS });
}
