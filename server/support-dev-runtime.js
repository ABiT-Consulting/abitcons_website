import { createSupportDevMutationPolicy } from "./support-dev-mutation-policy.js";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { verifySupportCandidate } from "../scripts/package-support-candidate.mjs";

const fail = message => { throw Object.assign(new Error(message), { status: 503, code: "SUPPORT_DEV_RUNTIME_UNVERIFIED" }); };
const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const owned = (path, directory = false) => {
  const s = lstatSync(path);
  if (s.isSymbolicLink() || realpathSync(path) !== resolve(path) ||
      typeof process.getuid !== "function" || s.uid !== process.getuid() ||
      (directory ? !s.isDirectory() || (s.mode & 0o777) !== 0o700 : !s.isFile() || s.nlink !== 1 || (s.mode & 0o077) !== 0))
    fail("Support DEV state and configuration must be private, owned paths without symbolic links.");
  return s;
};
const readPrivate = path => {
  if (!isAbsolute(path || "") || owned(path).size > 32768) fail("A bounded private DEV configuration is required.");
  return JSON.parse(readFileSync(path, "utf8"));
};

/** Opt-in loopback DEV entrypoint. An absent reference preserves existing hosting behavior. */
export function readSupportDevRuntime({ rootDir, path = process.env.SUPPORT_DEV_RUNTIME_CONFIG_FILE || "",
  verifyCandidate = verifySupportCandidate, now = Date.now } = {}) {
  if (!path) return null;
  const config = readPrivate(path);
  if (config.version !== 1 || config.environment !== "DEV" || config.applicationId !== "ai.abit.supportportal.dev" ||
      config.reviewed !== true || !id(config.reviewId) || !id(config.reviewedBy) || !id(config.runtimeId) ||
      !/^[a-f0-9]{40}$/.test(config.sourceRevision || "") || config.bindHost !== "127.0.0.1" ||
      !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 ||
      !["READ_ONLY_PREVIEW", "NATIVE_DEV"].includes(config.mode) ||
      !Number.isFinite(Date.parse(config.expiresAt)) || Date.parse(config.expiresAt) <= now())
    fail("The exact reviewed DEV source, loopback address, mode and expiry are required.");
  const releaseRoot = realpathSync(rootDir), stateRoot = config.stateRoot;
  if (!isAbsolute(stateRoot || "") || resolve(stateRoot) !== stateRoot ||
      stateRoot === releaseRoot || stateRoot.startsWith(releaseRoot + sep) ||
      resolve(path) === stateRoot || resolve(path).startsWith(stateRoot + sep))
    fail("DEV state must be outside the sealed release and configuration directory.");
  owned(stateRoot, true);
  const candidate = verifyCandidate(releaseRoot);
  if (candidate.verified !== true || candidate.sourceCommit !== config.sourceRevision ||
      !/^\d+$/.test(String(candidate.buildId || "")))
    fail("Installed candidate and reviewed DEV runtime source differ.");
  const runtimeIdentity = Object.freeze({ environment: "DEV", applicationId: config.applicationId,
    runtimeId: config.runtimeId, sourceRevision: candidate.sourceCommit });
  if (config.mode === "NATIVE_DEV" && Date.parse(config.nativeScope?.expiresAt) !== Date.parse(config.expiresAt))
    fail("Native DEV record scope and runtime must have the same reviewed expiry.");
  const nativePolicy = config.mode === "NATIVE_DEV"
    ? createSupportDevMutationPolicy(config.nativeScope, { runtimeIdentity, now }) : null;
  const markerPath = join(stateRoot, ".support-dev-runtime.json");
  const marker = { version: 1, environment: "DEV", applicationId: config.applicationId,
    runtimeId: config.runtimeId, stateRoot, applicationDb: "portal.sqlite", sessionDb: "sessions.sqlite" };
  const allowed = new Set([".support-dev-runtime.json", ...["portal.sqlite", "sessions.sqlite"]
    .flatMap(name => [name, name + "-wal", name + "-shm", name + "-journal"])]);
  const files = readdirSync(stateRoot);
  if (files.some(name => !allowed.has(name))) fail("The DEV state directory contains unrelated files.");
  for (const name of files) owned(join(stateRoot, name));
  if (existsSync(markerPath)) {
    const previous = readPrivate(markerPath);
    if (JSON.stringify(previous) !== JSON.stringify(marker)) fail("Existing state belongs to another DEV runtime.");
  } else {
    if (files.length) fail("Existing unowned state cannot be adopted into this DEV runtime.");
    writeFileSync(markerPath, JSON.stringify(marker), { flag: "wx", mode: 0o600 });
  }
  const publicIdentity = Object.freeze({ ...runtimeIdentity, buildId: String(candidate.buildId),
    mode: config.mode, loopbackOnly: true, nativeIntegrationAccepted: false, productionDeployed: false });
  return Object.freeze({ bindHost: config.bindHost, port: config.port, runtimeIdentity, publicIdentity,
    applicationDbPath: join(stateRoot, marker.applicationDb), sessionDbPath: join(stateRoot, marker.sessionDb),
    expiresAtMs: Date.parse(config.expiresAt),
    renderIndex(html) {
      if (typeof html !== "string" || !html.includes("</head>") || html.includes('name="abit-support-dev-runtime"'))
        fail("The sealed DEV HTML entry is invalid or already marked.");
      return html.replace("</head>", '<meta name="abit-support-dev-runtime" content="verified-loopback">\n</head>');
    },
    assertNativeMutationAdmission({ stopping = false, ...event } = {}) {
      const code = Date.parse(config.expiresAt) <= now() ? "SUPPORT_DEV_RUNTIME_EXPIRED" :
        stopping ? "SUPPORT_DEV_RUNTIME_STOPPING" :
        config.mode === "READ_ONLY_PREVIEW" ? "SUPPORT_DEV_PREVIEW_READ_ONLY" : null;
      if (code) throw Object.assign(new Error("This DEV runtime cannot dispatch a native mutation."), { status: 503, code });
      nativePolicy.assertMutation(event);
    },
    checkRequest(request, pathname) {
      if (Date.parse(config.expiresAt) <= now()) return { status: 503, code: "SUPPORT_DEV_RUNTIME_EXPIRED",
        error: "The reviewed DEV runtime has expired." };
      const origins = new Set(["http://127.0.0.1:" + config.port, "http://localhost:" + config.port]);
      const host = String(request.headers?.host || "").toLowerCase();
      if (!origins.has("http://" + host) || request.headers?.origin && !origins.has(request.headers.origin))
        return { status: 403, code: "SUPPORT_DEV_LOOPBACK_ONLY", error: "This DEV runtime accepts its reviewed local origin only." };
      if (config.mode === "READ_ONLY_PREVIEW" && !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
          !(request.method === "POST" && ["/api/signin", "/api/support/logout"].includes(pathname)))
        return { status: 503, code: "SUPPORT_DEV_PREVIEW_READ_ONLY",
          error: "DEV preview is read-only until native workflow scope and notification behavior are verified." };
      return null;
    },
  });
}
