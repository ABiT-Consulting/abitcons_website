import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, lstatSync, statSync, readdirSync, realpathSync, accessSync, constants } from "node:fs";
import { isAbsolute, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeErpSite } from "./support-work-items.js";
import { requireCapability } from "./support-identity.js";
import { readSpeechAudio, transcribeSpeech } from "./vendor/devpulse/speech-transcription.mjs";

export const SUPPORT_SPEECH_REFERENCE = Object.freeze({
  pythonPath: "/srv/abit-dev-linux/abit-ai/venv/bin/python",
  scriptPath: "/srv/abit-dev-linux/abit-devpulse/scripts/transcribe-speech.py",
  scriptSha256: "646fc4d2d30d810b7a51e46593c9527dbffc9d8970fe4f82f518d516f1d43163",
  modelSnapshotsPath: "/srv/abit-dev-linux/abit-ai/data/cache/whisper/models/models--Systran--faster-whisper-base/snapshots",
});
const languages = ["en-US", "ur-PK"];
const fail = (message, status) => Object.assign(new Error(message), { status });
const vendorScript = resolve(dirname(fileURLToPath(import.meta.url)), "vendor/devpulse/scripts/transcribe-speech.py");
const keys = new Set(["schemaVersion", "environment", "reviewed", "reviewId", "expiresAt", ...Object.keys(SUPPORT_SPEECH_REFERENCE)]);
function validateConfiguration(input, expectedEnvironment = "DEV") {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !keys.has(key)) ||
      input.schemaVersion !== 1 || !["DEV", "PRODUCTION"].includes(expectedEnvironment) ||
      input.environment !== expectedEnvironment || input.reviewed !== true ||
      typeof input.reviewId !== "string" || !/^[A-Za-z0-9._:-]{3,140}$/.test(input.reviewId) ||
      typeof input.expiresAt !== "string" || !Number.isFinite(Date.parse(input.expiresAt)) ||
      Date.parse(input.expiresAt) <= Date.now() ||
      Object.entries(SUPPORT_SPEECH_REFERENCE).some(([key, expected]) => input[key] !== expected))
    throw fail("The reviewed offline Support speech reference is unavailable.", 503);
  return input;
}
export function readSupportSpeechConfiguration(path = process.env.SUPPORT_SPEECH_CONFIG_FILE || "",
  { expectedEnvironment = "DEV" } = {}) {
  if (!path) return null;
  try {
    if (!isAbsolute(path)) return null;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || (stat.mode & 0o077) !== 0 ||
        (typeof process.getuid === "function" && stat.uid !== process.getuid()) || realpathSync(path) !== path) return null;
    const value = JSON.parse(readFileSync(path, "utf8")); validateConfiguration(value, expectedEnvironment); return value;
  } catch { return null; }
}
export async function verifyExistingSpeechReference(configuration, { expectedEnvironment = "DEV" } = {}) {
  try {
    validateConfiguration(configuration, expectedEnvironment);
    accessSync(configuration.pythonPath, constants.X_OK);
    if (!statSync(configuration.pythonPath).isFile() || !lstatSync(configuration.scriptPath).isFile() ||
        lstatSync(configuration.scriptPath).isSymbolicLink() ||
        createHash("sha256").update(readFileSync(configuration.scriptPath)).digest("hex") !== configuration.scriptSha256) return false;
    const snapshots = readdirSync(configuration.modelSnapshotsPath, { withFileTypes: true });
    if (snapshots.length !== 1 || !snapshots[0].isDirectory() || snapshots[0].isSymbolicLink()) return false;
    const snapshot = resolve(configuration.modelSnapshotsPath, snapshots[0].name);
    if (!statSync(resolve(snapshot, "model.bin")).isFile() || !statSync(resolve(snapshot, "config.json")).isFile()) return false;
    return true;
  } catch { return false; }
}
const audioSignatureMatches = (audio, mime) => mime === "audio/webm" ? audio.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) :
  mime === "audio/ogg" ? audio.subarray(0, 4).toString("ascii") === "OggS" :
  mime === "audio/mp4" ? audio.subarray(4, 8).toString("ascii") === "ftyp" : false;

/** Reuses the unmodified DevPulse bounds, burst/concurrency controls and transient worker protocol. */
export function createSupportSpeechService({ erpSite: configuredSite, configuration = null, authorizeStaff,
  executor = spawn, referenceVerifier = verifyExistingSpeechReference, expectedEnvironment = "DEV" } = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (typeof authorizeStaff !== "function" || typeof executor !== "function" || typeof referenceVerifier !== "function")
    throw fail("Current Staff authorization and the existing speech executor are required.", 503);
  let configured = null;
  try { configured = Object.freeze({ ...validateConfiguration(configuration, expectedEnvironment) }); } catch {}
  async function actor(request) {
    const identity = await authorizeStaff(request); requireCapability(identity, "staff:tasks:read");
    if (identity?.erpSite !== erpSite || identity.accountKind !== "Staff" || !identity.erpUser ||
        !Array.isArray(identity.roles) || !identity.roles.includes("Assignee") || identity.roles.includes("Client"))
      throw fail("Current Support Staff authorization is required.", 403);
    return identity;
  }
  async function ready() {
    if (!configured) return false;
    try { validateConfiguration(configured, expectedEnvironment); return (await referenceVerifier(configured, { expectedEnvironment })) === true; }
    catch { return false; }
  }
  async function state(request) {
    const original = await actor(request);
    const available = await ready();
    const current = await actor(request);
    if (current.erpUser !== original.erpUser) throw fail("The Support session changed during speech readiness.", 403);
    return Object.freeze({ erpSite, erpUser: current.erpUser, available, reason: available ? null : "REVIEWED_OFFLINE_SPEECH_REFERENCE_REQUIRED",
      languages: Object.freeze([...languages]), maximumBytes: 2 * 1024 * 1024, segmentMs: 18000,
      transcriptPersisted: false, rawAudioPersisted: false, commandExecuted: false });
  }
  async function transcribe(request, { language = "en-US", signal } = {}) {
    const original = await actor(request);
    if (!languages.includes(language)) throw fail("Choose English or Urdu speech input.", 400);
    if (!(await ready())) throw fail("Offline speech is unavailable. Type your command or use the manual controls.", 503);
    if (signal?.aborted) throw fail("Speech capture was cancelled.", 499);
    const mime = String(request.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (!["audio/webm", "audio/ogg", "audio/mp4"].includes(mime)) throw fail("Use WebM, Ogg or MP4 microphone audio.", 415);
    if (request.headers?.["content-encoding"] && request.headers["content-encoding"] !== "identity")
      throw fail("Encoded microphone bodies are not supported.", 415);
    const length = request.headers?.["content-length"];
    if (length != null && (!/^\d+$/.test(String(length)) || Number(length) > 2 * 1024 * 1024))
      throw fail("Audio segment exceeds the configured bound.", 413);
    const audio = await readSpeechAudio(request);
    let child = null;
    const cancel = () => { try { child?.kill("SIGKILL"); } catch {} };
    try {
      if (!audioSignatureMatches(audio, mime)) throw fail("Audio content does not match its microphone format.", 415);
      // A slow upload cannot outlive the reviewed configuration or change the worker reference.
      if (!(await ready())) throw fail("The reviewed speech reference expired or changed during capture.", 503);
      const before = await actor(request);
      if (before.erpUser !== original.erpUser || signal?.aborted) throw fail("The Support session changed during speech capture.", 403);
      signal?.addEventListener("abort", cancel, { once: true });
      const result = await transcribeSpeech({ user: erpSite + "|" + original.erpUser }, audio, language,
        (python, args, options) => {
          if (python !== SUPPORT_SPEECH_REFERENCE.pythonPath || args[0] !== vendorScript || args[1] !== language ||
              args.length !== 2 || signal?.aborted) throw fail("Speech worker scope changed.", 503);
          // Preserve the pinned worker protocol while selecting only the reviewed existing script.
          // ERP, relay, SMTP and other application credentials are never inherited by the worker.
          child = executor(configured.pythonPath, [configured.scriptPath, language], {
            stdio: ["pipe", "pipe", "pipe"], shell: false,
            env: { PATH: process.env.PATH || "/usr/bin:/bin", LANG: "C.UTF-8",
              HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", PYTHONDONTWRITEBYTECODE: "1" },
          });
          return child;
        });
      if (signal?.aborted) throw fail("Speech capture was cancelled.", 499);
      const current = await actor(request);
      if (current.erpUser !== original.erpUser) throw fail("The Support session changed during speech recognition.", 403);
      if (typeof result.text !== "string" || !result.text.trim() || result.text.length > 6000)
        throw fail("No usable command was recognized. Type or shorten the command.", 422);
      return Object.freeze({ erpSite, erpUser: current.erpUser, text: result.text.trim(), language, commandExecuted: false, transcriptPersisted: false });
    } finally {
      signal?.removeEventListener("abort", cancel);
      audio.fill(0); child = null;
    }
  }
  return Object.freeze({ state, transcribe });
}

export function createSupportSpeechRoutes({ service, sendJson } = {}) {
  if (!service || typeof service.state !== "function" || typeof service.transcribe !== "function" ||
      typeof sendJson !== "function") throw fail("Support speech service is unavailable.", 503);
  return async (request, response, url) => {
    if (!["/api/support/speech", "/api/support/speech/transcribe"].includes(url.pathname)) return false;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const closed = () => { if (!response.writableEnded) abort(); };
    request.on?.("aborted", abort); response.on?.("close", closed);
    response.setHeader?.("Cache-Control", "no-store");
    try {
      if (url.pathname === "/api/support/speech" && request.method === "GET")
        sendJson(response, 200, await service.state(request));
      else if (url.pathname === "/api/support/speech/transcribe" && request.method === "POST")
        sendJson(response, 200, await service.transcribe(request, {
          language: request.headers?.["x-support-language"] || "en-US", signal: controller.signal }));
      else throw fail("Method not allowed.", 405);
    } catch (failure) {
      sendJson(response, failure.status || 503, { success: false,
        error: failure.status ? failure.message : "Speech recognition is unavailable. Use text." });
    } finally { request.off?.("aborted", abort); response.off?.("close", closed); }
    return true;
  };
}
