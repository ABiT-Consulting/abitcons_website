import { isSupportPublicNavigation, renderSupportPortalIndex } from "./support-http-boundary.js";
import { hostname } from "node:os";
import { reviewSupportTimerIntegration } from "./support-external-devpulse.js";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { verifySupportCandidate } from "../scripts/package-support-candidate.mjs";
import { assertSupportDevMutationProvenance } from "./support-dev-mutation-policy.js";

const fail = (message, code = "SUPPORT_PRODUCTION_RUNTIME_UNVERIFIED") => {
  throw Object.assign(new Error(message), { status: 503, code });
};
const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const revision = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const record = value => value && typeof value === "object" && !Array.isArray(value);
const unique = values => Array.isArray(values) && values.length > 0 && values.every(id) &&
  new Set(values).size === values.length;
const inside = (path, root) => path === root || path.startsWith(root + sep);
const loopback = address => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);
const allowedOperations = new Set(["INTERNAL_TASK_CREATE", "ASSIGN_ADD", "ASSIGN_REMOVE",
  "DRAFT_TIME_CREATE", "STAFF_REPLY_CREATE", "TASK_NOTIFY_CREATE", "TASK_STATUS_UPDATE",
  "CLIENT_TASK_CREATE", "CLIENT_REPLY_CREATE", "CLIENT_ATTACHMENT_UPLOAD"]);

function privatePath(path, directory = false) {
  if (process.platform !== "linux" || typeof process.getuid !== "function" ||
      !isAbsolute(path || "") || resolve(path) !== path || realpathSync(path) !== path)
    fail("The production backend requires its reviewed canonical Linux paths.");
  const s = lstatSync(path);
  if (s.isSymbolicLink() || s.uid !== process.getuid() ||
      (directory ? !s.isDirectory() || (s.mode & 0o777) !== 0o700 :
        !s.isFile() || s.nlink !== 1 || (s.mode & 0o077) !== 0))
    fail("Production configuration and state must be private and owned by the service account.");
  return s;
}
function privateJson(path) {
  if (privatePath(path).size > 65536) fail("The production configuration exceeds its reviewed bound.");
  return JSON.parse(readFileSync(path, "utf8"));
}
function canonicalSite(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash &&
      u.pathname === "/" && value === u.origin;
  } catch { return false; }
}
function validateScope(value) {
  if (!record(value) || !canonicalSite(value.erpSite) || !Array.isArray(value.approvedProjects) ||
      !value.approvedProjects.length || value.approvedProjects.length > 5000 ||
      !unique(value.allowedOperations) || value.allowedOperations.some(op => !allowedOperations.has(op)) ||
      value.clientScopeSha256 !== undefined && !digest(value.clientScopeSha256))
    fail("An explicit site, Project/Company and operation production scope is required.");
  const projects = new Map();
  for (const row of value.approvedProjects) {
    if (!record(row) || !id(row.projectId) || !id(row.company) || projects.has(row.projectId))
      fail("Production scope contains a missing or ambiguous Project/Company mapping.");
    projects.set(row.projectId, row.company);
  }
  if (value.allowedOperations.some(op => op.startsWith("CLIENT_")) && !digest(value.clientScopeSha256))
    fail("Production Client mutations require their own exact reviewed Client scope binding.");
  return projects;
}

/**
 * Explicit production admission is separate from READ_ONLY_PREVIEW/NATIVE_DEV.
 * This function is called only by the configured backend entrypoint. It never
 * installs a service, changes a proxy or grants release approval.
 *
 * The currently implemented backend host adapter is Linux + Node 24 + local
 * private SQLite application state. This does not describe or discover the
 * live ERP database/provider or the current website/IIS origin.
 */
export function readSupportProductionRuntime({ rootDir,
  path = process.env.SUPPORT_PRODUCTION_RUNTIME_CONFIG_FILE || "",
  devPath = process.env.SUPPORT_DEV_RUNTIME_CONFIG_FILE || "",
  verifyCandidate = verifySupportCandidate, now = Date.now } = {}) {
  if (!path) return null;
  if (devPath) fail("DEV and production runtime configurations cannot be active together.");
  const config = privateJson(path);
  if (config.version !== 1 || config.environment !== "PRODUCTION" ||
      config.applicationId !== "ai.abit.supportportal" || config.reviewed !== true ||
      !id(config.reviewId) || !id(config.reviewedBy) || !id(config.releaseId) ||
      !id(config.runtimeId) || !id(config.stateId) || !revision(config.sourceRevision) ||
      !digest(config.artifactDigest) || config.host?.platform !== "linux" ||
      config.host.hostname !== hostname() || !/^[A-Za-z0-9_@.:-]+\.service$/.test(config.host.serviceName || "") ||
      config.bindHost !== "127.0.0.1" || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 ||
      !canonicalSite(config.publicOrigin) || !Number.isFinite(Date.parse(config.expiresAt)) ||
      Date.parse(config.expiresAt) <= now())
    fail("The reviewed production source, actual host, HTTPS origin, loopback binding and authority expiry are required.");
  const approval = config.approval;
  if (!record(approval) || approval.releaseId !== config.releaseId ||
      approval.sourceRevision !== config.sourceRevision || approval.artifactDigest !== config.artifactDigest ||
      approval.hostname !== config.host.hostname || approval.publicOrigin !== config.publicOrigin ||
      !id(approval.approvedBy) || !Number.isFinite(Date.parse(approval.approvedAt)) ||
      Date.parse(approval.approvedAt) > now() || approval.rollbackVerified !== true ||
      !digest(approval.acceptanceEvidenceSha256) || !digest(approval.rollbackEvidenceSha256))
    fail("Production startup requires approval bound to the exact release, host, origin and accepted rollback evidence.");

  const projects = validateScope(config.nativeScope);
  const timerIntegration = reviewSupportTimerIntegration(config, { now });
  const sourceRoot = realpathSync(rootDir);
  const candidate = verifyCandidate(sourceRoot);
  if (candidate.verified !== true || candidate.sourceCommit !== config.sourceRevision ||
      candidate.contentDigest !== config.artifactDigest || !/^\d+$/.test(String(candidate.buildId || "")))
    fail("The full backend/frontend artifact differs from the reviewed production release.");
  const stateRoot = config.stateRoot;
  privatePath(stateRoot, true);
  if (inside(stateRoot, sourceRoot) || inside(sourceRoot, stateRoot) || inside(resolve(path), stateRoot) ||
      inside(resolve(path), sourceRoot))
    fail("Production configuration, immutable release and persistent state must have separate canonical paths.");
  for (const p of [config.applicationDbPath, config.sessionDbPath]) {
    if (!isAbsolute(p || "") || resolve(p) !== p || dirname(p) !== stateRoot || !/\.sqlite$/.test(p))
      fail("The two named application-state databases must be direct children of the reviewed private state directory.");
    if (existsSync(p)) privatePath(p);
  }
  if (config.applicationDbPath === config.sessionDbPath) fail("Application and ERP session stores must remain separate.");

  const markerPath = join(stateRoot, ".support-production-state.json");
  const marker = { version: 1, environment: "PRODUCTION", applicationId: config.applicationId,
    stateId: config.stateId, erpSite: config.nativeScope.erpSite, stateRoot,
    applicationDbPath: config.applicationDbPath, sessionDbPath: config.sessionDbPath };
  // Read-only preflight. The entrypoint initializes the marker only after its
  // effective ERP URL and private configuration references have been checked.
  const validateState = () => {
    privatePath(stateRoot, true);
    for (const database of [config.applicationDbPath, config.sessionDbPath])
      if (existsSync(database)) privatePath(database);
    if (existsSync(markerPath)) {
      if (JSON.stringify(privateJson(markerPath)) !== JSON.stringify(marker))
        fail("Existing production state belongs to a different reviewed runtime.");
      return true;
    }
    const files = readdirSync(stateRoot);
    if (files.length) {
      const review = config.existingStateReview;
      const accepted = new Map((review?.files || []).map(row => [row.path, row]));
      if (review?.reviewed !== true || !id(review.reviewId) || !id(review.reviewedBy) ||
          !digest(review.migrationEvidenceSha256) || accepted.size !== files.length ||
          files.some(name => {
            const p = join(stateRoot, name), entry = accepted.get(p), s = privatePath(p);
            return !entry || ![config.applicationDbPath, config.sessionDbPath].some(db =>
              p === db || ["-wal", "-shm", "-journal"].some(suffix => p === db + suffix)) ||
              String(s.dev) !== String(entry.device) || String(s.ino) !== String(entry.inode);
          }))
        fail("Existing production state requires the exact engine-specific migration review and file identities.");
    } else if (config.initializeEmptyState !== true) {
      fail("Empty production state must be explicitly authorized; existing business databases are never adopted implicitly.");
    }
    return false;
  };
  validateState();
  let initialized = false;
  const configSnapshot = JSON.stringify(config), markerSnapshot = JSON.stringify(marker);
  const runtimeIdentity = Object.freeze({ environment: "PRODUCTION", applicationId: config.applicationId,
    runtimeId: config.runtimeId, sourceRevision: config.sourceRevision });
  const publicIdentity = Object.freeze({ ...runtimeIdentity, mode: "PRODUCTION", releaseId: config.releaseId,
    buildId: String(candidate.buildId), timerMode: timerIntegration.mode,
    ownsTimerWriter: timerIntegration.ownsTimerWriter, nativeIntegrationAccepted: false, productionDeployed: false });
  const publicUrl = new URL(config.publicOrigin);
  const mutationOps = new Set(config.nativeScope.allowedOperations);
  const assertConfiguration = () => {
    if (JSON.stringify(privateJson(path)) !== configSnapshot || Date.parse(config.expiresAt) <= now())
      fail("Production runtime configuration changed or its reviewed authority expired.", "SUPPORT_PRODUCTION_ADMISSION_CLOSED");
  };
  const initializeState = () => {
    assertConfiguration();
    if (!validateState())
      writeFileSync(markerPath, JSON.stringify(marker), { flag: "wx", mode: 0o600 });
    initialized = true;
    return Object.freeze({ initialized: true, stateId: config.stateId, erpSite: config.nativeScope.erpSite });
  };
  const assertCurrent = () => {
    assertConfiguration();
    if (!initialized || JSON.stringify(privateJson(markerPath)) !== markerSnapshot)
      fail("Production state has not completed exact configuration preflight.", "SUPPORT_PRODUCTION_ADMISSION_CLOSED");
  };
  return Object.freeze({
    bindHost: config.bindHost, port: config.port, publicOrigin: config.publicOrigin, runtimeIdentity, publicIdentity,
    applicationDbPath: config.applicationDbPath, sessionDbPath: config.sessionDbPath,
    expiresAtMs: Date.parse(config.expiresAt), erpSite: config.nativeScope.erpSite,
    requiredOwnershipMode: timerIntegration.ownsTimerWriter ? "PRODUCTION_HANDOFF" : null,
    timerIntegration,
    configurationReferences: Object.freeze({ ...(config.configurationReferences || {}) }),
    assertCurrent, initializeState,
    renderIndex(html) { return renderSupportPortalIndex(html, config.publicOrigin); },
    assertNativeMutationAdmission({ stopping = false, ...event } = {}) {
      assertCurrent();
      if (stopping) fail("The production backend is quiescing.", "SUPPORT_PRODUCTION_ADMISSION_CLOSED");
      const proof = assertSupportDevMutationProvenance(event);
      if (proof.environment !== "PRODUCTION" || proof.applicationId !== runtimeIdentity.applicationId ||
          proof.runtimeId !== runtimeIdentity.runtimeId || proof.sourceRevision !== runtimeIdentity.sourceRevision ||
          proof.erpSite !== config.nativeScope.erpSite || !mutationOps.has(proof.operation) ||
          !id(proof.actorUserId) || !Array.isArray(proof.projectIds) || !proof.projectIds.length ||
          proof.projectIds.some(projectId => projects.get(projectId) !== proof.company))
        fail("Native mutation is outside this exact production runtime/site/project scope.", "SUPPORT_PRODUCTION_MUTATION_DENIED");
      if (proof.operation.startsWith("CLIENT_") && proof.scopeSha256 !== config.nativeScope.clientScopeSha256)
        fail("Client mutation scope does not match this production review.", "SUPPORT_PRODUCTION_MUTATION_DENIED");
      return Object.freeze({ verified: true, environment: "PRODUCTION", releaseId: config.releaseId, operation: proof.operation });
    },
    checkRequest(request, pathname) {
      try { assertCurrent(); } catch (error) {
        return { status: 503, code: error.code, error: "Production runtime requires configuration review." };
      }
      if (!loopback(request.socket?.remoteAddress))
        return { status: 403, code: "SUPPORT_PRODUCTION_PROXY_REQUIRED", error: "The reviewed local reverse proxy is required." };
      const host = String(request.headers?.host || "").toLowerCase();
      const forwardedHost = String(request.headers?.["x-forwarded-host"] || "").toLowerCase();
      const forwardedProto = String(request.headers?.["x-forwarded-proto"] || "").toLowerCase();
      const localHost = host === "127.0.0.1:" + config.port || host === "localhost:" + config.port;
      const health = request.method === "GET" && ["/api/health", "/api/support/health"].includes(pathname);
      if (health && localHost && !forwardedHost && !forwardedProto) return null;
      if ((forwardedHost || host) !== publicUrl.host || forwardedProto !== "https")
        return { status: 403, code: "SUPPORT_PRODUCTION_ORIGIN_DENIED", error: "The production host/proxy route does not match its reviewed origin." };
      const origin = request.headers?.origin;
      if (origin && origin !== config.publicOrigin)
        return { status: 403, code: "SUPPORT_PRODUCTION_ORIGIN_DENIED", error: "Cross-origin Support requests are not allowed." };
      const mutating = !["GET", "HEAD", "OPTIONS"].includes(request.method);
      // This existing route independently validates the provider signature over
      // raw bytes. Exempting browser Origin is not webhook authorization.
      const signedWebhook = pathname === "/api/support/messaging/whatsapp" && request.method === "POST";
      if (mutating && !signedWebhook && origin !== config.publicOrigin)
        return { status: 403, code: "SUPPORT_PRODUCTION_CSRF_DENIED", error: "A same-origin production request is required." };
      if (request.headers?.["sec-fetch-site"] === "cross-site" && !signedWebhook &&
          !isSupportPublicNavigation(request, pathname))
        return { status: 403, code: "SUPPORT_PRODUCTION_CSRF_DENIED", error: "Cross-site Support requests are not allowed." };
      return null;
    },
  });
}
