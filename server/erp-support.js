import { createSupportErpTransport } from "./support-erp-transport.js";
import { resolveExistingClientTaskByReadback } from "./support-client-create-readback.js";
import { supportActivityDateMetadata } from "./support-activity-time.js";
import { createSupportTaskStatusWorkflow, supportTaskStatusError, supportTaskStatusRevisionKey, SUPPORT_TASK_STATUS_ERRORS } from "./support-task-status.js";
import { mapSupportReads } from "./support-read-concurrency.js";
import { createSupportDevMutationProvenance, assertSupportDevMutationProvenance } from "./support-dev-mutation-policy.js";
import { createSupportSpeechService } from "./support-speech.js";
import { createSupportPlatformService } from "./support-platforms.js";
import { createSupportVoiceTextWorkflow } from "./support-report-intents.js";
import { createSupportOwnTimeReader } from "./support-own-time.js";
import { createSupportReportService } from "./support-report-service.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveSupportIdentity, requireCapability } from "./support-identity.js";
import { createWorkItemRegistry, normalizeErpSite, canClientAccessTask, assertClientTaskAccess,
  canEmitClientIntakeAlert } from "./support-work-items.js";
import { createSupportEnrollmentStore, loadReviewedVisibilityManifest } from "./support-enrollments.js";
import { createApplicationRegistry, APPLICATION_CATEGORIES } from "./support-applications.js";
import { createSupportAssignmentCatalog, supportAssignmentRowsActionable, supportAssignmentScopeRevision } from "./support-assignment-catalog.js";
import { createInternalTaskWorkflow } from "./support-internal-create.js";
import { createClientIntakeWorkflow } from "./support-client-intake.js";
import { parseNativeDateTime, formatNativeDateTime } from "./support-native-time.js";
import { normalizeSupportTimeIdentityPolicy, resolveSupportTimeIdentity, matchesSupportTimesheetOwner } from "./support-time-identity.js";
import { createSupportMessagingService } from "./support-messaging-service.js";
import { createSupportMessagingSettings } from "./support-messaging-settings.js";
import { createSupportMessagingWorker } from "./support-messaging-worker.js";
import { validSupportAssignmentContract, supportAssignmentProjectIds } from "./support-assignment-config.js";
import { prepareSupportNativeAssignmentRequest } from "./support-native-assignment.js";
import { createSupportClientDevScope } from "./support-client-dev-scope.js";
import { createSupportClientIntakeAdapter } from "./support-client-intake-adapter.js";
import { createDevPulseLegacyReadAdapter, isVerifiedDevPulseLegacyReadProof,
  readVerifiedDevPulseLegacyIntervals } from "./support-devpulse-legacy-read.js";
import { createAssignmentWorkflow } from "./support-assignment-workflow.js";
import { createTicketNotificationOutbox } from "./support-ticket-outbox.js";

const trim = (value) => String(value ?? "").trim();
const hashToken = (token) => createHash("sha256").update(token).digest("hex");
const priorityMap = { "0": "Low", "1": "Medium", "2": "High", "3": "Urgent" };

const readJson = async (response) => {
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok) {
    // Upstream diagnostics can contain SQL, paths, record names and credentials.
    // Keep only fixed public text and a private bounded machine classification.
    const error = new Error(response.status === 404 ? "The requested ERP record is unavailable." :
      response.status === 401 || response.status === 403 ? "ERPNext denied this request." :
      response.status === 429 ? "ERPNext is busy. Please try again shortly." :
      response.status >= 500 ? "ERPNext is temporarily unavailable. Please try again." :
      "ERPNext could not accept this request. Refresh the record and check the entered values.");
    error.status = response.status;
    if (typeof data?.exc_type === "string" && data.exc_type === data.exc_type.trim() &&
        /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(data.exc_type)) {
      Object.defineProperty(error, "upstreamExceptionType", { value: data.exc_type });
    }
    throw error;
  }
  return data;
};

export function createErpSupportService({ rootDir, internalTaskTimer = null,
  internalCreateEnabled = process.env.SUPPORT_INTERNAL_CREATE_ENABLED === "1",
  clientIntakeAdapter = null, clientIntakeConfiguration = null, clientScopeConfiguration = null,
  ticketNotifications = null, timerFactory = null,
  assignmentWritesEnabled = process.env.SUPPORT_ASSIGNMENT_WRITES_ENABLED === "1", assignmentContract = null,
  historicalAssignments = null, historicalAssignmentsFactory = null, assignmentOutcomesFactory = null,
  messagingTransport = null, messagingFactory = null, relayFactory = null,
  legacyTimeProvenanceConfiguration = null, assertNativeMutationAdmission = null, nativeMutationRuntimeIdentity = null,
  platformConfiguration = null, platformAssetRoot = null, platformDownloadsManifestFile = null, platformDownloadsRoot = null,
  runtimePublicOrigin = null, assignmentClock = Date.now,
  speechConfiguration = null, speechExecutor = undefined, speechReferenceVerifier = undefined }) {
  const baseUrl = trim(process.env.ERPNEXT_SUPPORT_URL || process.env.ERPNEXT_URL).replace(/\/$/, "");
  const apiKey = trim(process.env.ERPNEXT_SUPPORT_API_KEY || process.env.ERPNEXT_API_KEY);
  const apiSecret = trim(process.env.ERPNEXT_SUPPORT_API_SECRET || process.env.ERPNEXT_API_SECRET);

  if (!baseUrl || !apiKey || !apiSecret) {
    return { enabled: false };
  }

  if (assertNativeMutationAdmission !== null && typeof assertNativeMutationAdmission !== "function") {
    throw Object.assign(new Error("The DEV native mutation admission gate must be a synchronous server callback."),
      { status: 503, code: "SUPPORT_DEV_MUTATION_GATE_INVALID" });
  }
  if (nativeMutationRuntimeIdentity && typeof assertNativeMutationAdmission !== "function") {
    throw Object.assign(new Error("Native DEV requires its final mutation admission policy."),
      { status: 503, code: "SUPPORT_DEV_NATIVE_SCOPE_UNVERIFIED" });
  }
  const admitNativeMutation = (method, path, body = undefined, provenance = null) => {
    if (assertNativeMutationAdmission === null)
      throw Object.assign(new Error("Native business writes require an explicit reviewed Support runtime."),
        { status: 503, code: "SUPPORT_NATIVE_RUNTIME_REQUIRED" });
    const event = { method, path, body, provenance };
    if (nativeMutationRuntimeIdentity) assertSupportDevMutationProvenance(event);
    const result = assertNativeMutationAdmission(event);
    if (result && typeof result.then === "function") {
      // An asynchronous guard cannot authorize the immediate dispatch boundary.
      Promise.resolve(result).catch(() => {});
      throw Object.assign(new Error("The DEV native mutation admission gate must be synchronous."),
        { status: 503, code: "SUPPORT_DEV_MUTATION_GATE_INVALID" });
    }
  };

  const dbPath = resolve(rootDir, process.env.SUPPORT_SESSION_DB || "data/support-erp.sqlite");
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  // Durable intake may temporarily hold Client file payloads. Keep the existing
  // private candidate database owner-readable only; do not change its parent.
  chmodSync(dbPath, 0o600);
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_support_sessions (
      token_hash TEXT PRIMARY KEY,
      erp_user TEXT NOT NULL,
      login TEXT NOT NULL,
      full_name TEXT NOT NULL,
      customer TEXT NOT NULL,
      erp_site TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_erp_support_sessions_expiry
      ON erp_support_sessions(expires_at);
  `);
  const erpSite = normalizeErpSite(baseUrl);
  const nativeEnvironment = nativeMutationRuntimeIdentity?.environment || "DEV";
  const mintDevMutation = nativeMutationRuntimeIdentity ? createSupportDevMutationProvenance({
    db, erpSite, runtimeIdentity: nativeMutationRuntimeIdentity }) : null;
  let clientMutationScope = null;
  if (historicalAssignmentsFactory !== null) {
    if (typeof historicalAssignmentsFactory !== "function" || historicalAssignments !== null)
      throw Object.assign(new Error("Exactly one authoritative assignment history source is required."), { status: 503 });
    historicalAssignments = historicalAssignmentsFactory({ erpSite, nativeReaders: {
      listAssignments: async scope => ({ complete: true, rows: await strictOptionRows("ToDo",
        ["name", "reference_type", "reference_name", "allocated_to", "status", "creation", "modified"],
        [["reference_type", "=", "Task"], ["reference_name", "=", scope.taskId],
          ["allocated_to", "=", scope.erpUser], ["status", "=", "Open"]]) }),
      readAssignment: id => readNativeDocument("ToDo", id),
      readTask: id => readNativeDocument("Task", id),
      readProject: id => readNativeDocument("Project", id),
      readNativeTimeSchema: () => readInstalledNativeTimeSchema(),
    } });
  }
  const assignmentOutcomes = typeof assignmentOutcomesFactory === "function"
    ? assignmentOutcomesFactory({ erpSite }) : null;
  let messagingIntegration = null;
  if (messagingFactory !== null) {
    if (typeof messagingFactory !== "function" || messagingTransport !== null || ticketNotifications !== null)
      throw Object.assign(new Error("Exactly one configured Support messaging composition is required."), { status: 503 });
    messagingIntegration = messagingFactory({ db, erpSite, environment: nativeEnvironment, clock: assignmentClock });
    if (!messagingIntegration?.transport || !messagingIntegration?.ticketNotifications)
      throw Object.assign(new Error("Support messaging composition is incomplete."), { status: 503 });
    messagingTransport = messagingIntegration.transport;
    ticketNotifications = messagingIntegration.ticketNotifications;
  }
  if (!db.prepare("PRAGMA table_info(erp_support_sessions)").all().some(column => column.name === "erp_site")) {
    db.exec("ALTER TABLE erp_support_sessions ADD COLUMN erp_site TEXT NOT NULL DEFAULT ''");
  }
  const messagingSettings = createSupportMessagingSettings({ db, erpSite, clock: assignmentClock,
    authorizeAdmin: async request => ({ ...await currentApplicationAdmin(request), erpSite }),
    capabilities: () => messagingIntegration?.approvalCapabilities?.() || null,
  });
  let messagingWorker = null;
  const workItems = createWorkItemRegistry({ db, erpSite });
  const applications = createApplicationRegistry({ db, erpSite });
  const enrollments = createSupportEnrollmentStore({ db, erpSite,
    manifestPath: process.env.SUPPORT_ENROLLMENTS_FILE
      ? resolve(rootDir, process.env.SUPPORT_ENROLLMENTS_FILE) : "" });
  const visibilityReview = loadReviewedVisibilityManifest(process.env.SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE
    ? resolve(rootDir, process.env.SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE) : "", erpSite);
  if (visibilityReview) workItems.importReviewedLegacy(visibilityReview.records,
    { reviewId: visibilityReview.reviewId, reviewedBy: visibilityReview.reviewedBy });
  const identityPayload = session => ({
    erpUser: session.erpUser, erpSite, customer: session.customer, accountKind: session.accountKind,
    roles: session.roles, capabilities: session.capabilities, isSupportAdmin: session.isSupportAdmin,
  });
  const missingTask = () => Object.assign(new Error("Task not found."), { status: 404 });
  const insertSession = db.prepare(`
    INSERT INTO erp_support_sessions
      (token_hash, erp_user, login, full_name, customer, erp_site, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now', ?))
  `);
  const getSession = db.prepare(`
    SELECT erp_user, login, full_name, customer, erp_site, expires_at
    FROM erp_support_sessions
    WHERE token_hash = ? AND expires_at > CURRENT_TIMESTAMP
  `);
  const deleteExpired = db.prepare("DELETE FROM erp_support_sessions WHERE expires_at <= CURRENT_TIMESTAMP");
  const deleteSession = db.prepare("DELETE FROM erp_support_sessions WHERE token_hash = ? AND erp_site = ?");

  const adminHeaders = {
    Authorization: `token ${apiKey}:${apiSecret}`,
    Accept: "application/json",
  };

  const erpTransport = createSupportErpTransport({ erpSite });
  const fetchErp = erpTransport.fetch;

  // Retry only read-only ERP requests on short-lived upstream outages.
  // Login/password and task creation requests are never retried.
  const erpRequest = async (method, path, body = undefined, headers = {}, provenance = null, beforeDispatch = null) => {
    const options = {
      method,
      headers: {
        ...adminHeaders,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    };
    for (let attempt = 0; attempt < (method === "GET" ? 2 : 1); attempt++) {
      try {
        // Optional DEV-only final dispatch gate. Reads and exact native
        // readback may drain after shutdown; no new business mutation may start.
        if (!["GET", "HEAD", "OPTIONS"].includes(method)) admitNativeMutation(method, path, body, provenance);
        if (beforeDispatch !== null) {
          if (typeof beforeDispatch !== "function" || ["GET", "HEAD", "OPTIONS"].includes(method) || attempt !== 0)
            throw supportTaskStatusError("TASK_STATUS_PREPARATION_FAILED");
          const marker = beforeDispatch();
          if (marker?.then) {
            Promise.resolve(marker).catch(() => {});
            throw supportTaskStatusError("TASK_STATUS_PREPARATION_FAILED");
          }
        }
        const response = await fetchErp(baseUrl + path, {
          ...options,
          signal: AbortSignal.timeout(30000),
        });
        if (method === "GET" && attempt === 0 &&
            [502, 503, 504].includes(response.status)) {
          await new Promise(resolve => setTimeout(resolve, 250));
          continue;
        }
        return await readJson(response);
      } catch (error) {
        const transient = !error?.status || [502, 503, 504].includes(error.status);
        if (method !== "GET" || attempt !== 0 || !transient) {
          if (!error?.status) {
            const unavailable = new Error("ERPNext did not respond. Please try again.");
            unavailable.status = 503;
            throw unavailable;
          }
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    const unavailable = new Error("ERPNext could not complete the request.");
    unavailable.status = 503;
    throw unavailable;
  };
  const erpList = async (doctype, { fields = ["name"], filters = [], orderBy = "", limit = 500, start = 0 } = {}) => {
    const query = new URLSearchParams({
      fields: JSON.stringify(fields),
      filters: JSON.stringify(filters),
      limit_page_length: String(limit),
      limit_start: String(start),
    });
    if (orderBy) query.set("order_by", orderBy);
    const data = await erpRequest("GET", "/api/resource/" + encodeURIComponent(doctype) + "?" + query);
    return Array.isArray(data.data) ? data.data : [];
  };

  // Fetch all pages so the administrator does not silently miss older tasks.
  const erpListAll = async (doctype, options = {}) => {
    const results = [];
    const pageSize = 500;
    for (let start = 0; start < 20000; start += pageSize) {
      const page = await erpList(doctype, { ...options, limit: pageSize, start });
      results.push(...page);
      if (page.length < pageSize) return results;
    }
    throw new Error("Support result limit reached; narrow the ERP dataset.");
  };
  // Shared exact-personal catalog, adapted from the preserved DevPulse reader.
  // No stale assignment data is served by the Support boundary.
  const catalogPage = async (doctype, { fields, filters, orderBy, start, limit, distinct = false }) => {
    const query = new URLSearchParams({ fields: JSON.stringify(fields), filters: JSON.stringify(filters),
      order_by: orderBy || "name asc", limit_start: String(start), limit_page_length: String(limit) });
    if (distinct) {
      query.set("distinct", "1");
      // This installed REST API ignores distinct on child joins. Group only
      // native Timesheet parents by their primary key; strict paging below
      // still rejects duplicate identities or an incomplete response.
      if (doctype === "Timesheet" && Array.isArray(filters) && filters.some(filter =>
          Array.isArray(filter) && filter.length === 4 && filter[0] === "Timesheet Detail")) {
        query.set("group_by", "name");
      }
    }
    const response = await erpRequest("GET", "/api/resource/" + encodeURIComponent(doctype) + "?" + query);
    if (!Array.isArray(response.data)) {
      throw Object.assign(new Error("ERP returned an invalid assignment page."), { status: 503 });
    }
    return response.data;
  };
  const readNativeDocument = async (doctype, id) =>
    (await erpRequest("GET", "/api/resource/" + encodeURIComponent(doctype) + "/" + encodeURIComponent(id))).data;
  const legacyTimeRead = legacyTimeProvenanceConfiguration === null ? null : createDevPulseLegacyReadAdapter({
    configuration: legacyTimeProvenanceConfiguration,
    providers: {
      readTimesheet: id => readNativeDocument("Timesheet", id),
      readUser: id => readNativeDocument("User", id),
      readTask: id => readNativeDocument("Task", id),
      readProject: id => readNativeDocument("Project", id),
    },
  });
  if (legacyTimeRead && legacyTimeRead.erpSite !== erpSite) throw new Error("Reviewed legacy time source belongs to another ERP site.");
  // Request-local only: this is not an ERP/session cache. Both ownership coverage
  // passes still fetch native documents independently, and readers always release
  // their fresh private scope in finally, including denied or interrupted reads.
  const timeReadContexts = new WeakMap();
  const beginTimeReadContext = scope => timeReadContexts.set(scope, {
    coverageReads: 0, ready: false, disabled: false, bytes: 0, documents: new Map(), options: null,
  });
  const releaseTimeReadContext = scope => timeReadContexts.delete(scope);
  const freezeReadDocument = value => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      for (const item of Object.values(value)) freezeReadDocument(item);
      Object.freeze(value);
    }
    return value;
  };
  const rememberTimeReadDocument = (context, doc) => {
    if (!context || context.disabled) return;
    const { legacyOwnership, ...native } = doc;
    const size = Buffer.byteLength(JSON.stringify(native));
    // Large histories fall back to the existing fresh-read path, never a
    // truncated or falsely complete result. No limit affects native pagination.
    if (context.documents.size >= 2000 || context.bytes + size > 8 * 1024 * 1024) {
      context.disabled = true; context.documents.clear(); context.bytes = 0; return;
    }
    const copy = structuredClone(native);
    // Preserve the exact branded proof object: serialization cannot mint one.
    if (legacyOwnership !== undefined) copy.legacyOwnership = legacyOwnership;
    context.documents.set(doc.name, freezeReadDocument(copy)); context.bytes += size;
  };
  const reusableTimeReadDocument = (scope, id) => {
    const context = timeReadContexts.get(scope);
    return context?.ready && !context.disabled ? context.documents.get(id) || null : null;
  };
  const reusableLegacyReadDocument = (scope, options, id) => {
    const context = timeReadContexts.get(scope), bound = context?.options;
    const sameIds = (left, right) => Array.isArray(left) &&
      JSON.stringify([...left].sort()) === JSON.stringify(right);
    if (!bound || !Array.isArray(options.userIds) ||
        options.userIds.some(user => !bound.userIds.includes(user)) ||
        !sameIds(options.taskIds || [], bound.taskIds) ||
        !sameIds(options.projectIds || [], bound.projectIds) ||
        (options.fromNativeDate ?? null) !== bound.fromNativeDate ||
        (options.toNativeDate ?? null) !== bound.toNativeDate) return null;
    return reusableTimeReadDocument(scope, id);
  };
  const readTimeDocumentForReports = async id => {
    const doc = await readNativeDocument("Timesheet", id);
    if (!legacyTimeRead || doc?.user || doc?.employee) return doc;
    return await legacyTimeRead.read(id, doc) || doc;
  };
  const readPool = (items, operation) => mapSupportReads(items, operation);
  const readTimeDocumentsForReports = async (ids, scope) => {
    const exactIds = ids.map(id => exactIdentifier(id, "Timesheet ID"));
    const reused = exactIds.map(id => reusableTimeReadDocument(scope, id));
    const documents = await readPool(exactIds, (id, index) => reused[index] || readNativeDocument("Timesheet", id));
    if (!legacyTimeRead) return documents;
    const blank = documents.filter((doc, index) => !reused[index] && doc && !doc.user && !doc.employee);
    const verified = blank.length ? await legacyTimeRead.readMany(blank) : [];
    const proofs = new Map(verified.filter(Boolean).map(doc => [doc.name, doc]));
    return documents.map(doc => proofs.get(doc?.name) || doc);
  };
  let assignmentWorkflow = null;
  let taskStatusWorkflow = null;
  const assignmentCatalog = createSupportAssignmentCatalog({ erpSite, listPage: catalogPage,
    getWorkItem: id => workItems.get(id), getPrimary: id => applications.getPrimary(id),
    getApplication: id => applications.getApplication(id),
    resolveTimeApplication: scope => applications.resolveTimeApplication(scope), maxPages: 40,
    readOwnTime: scope => nativeOwnTime(scope) });
  const timerAvailable = () => internalTaskTimer?.available === true &&
    internalTaskTimer?.supportsIdempotency === true && typeof internalTaskTimer.start === "function";
  const externalTimeTracking = () => internalTaskTimer?.externalTimeTracking?.() || null;
  const personalCatalog = async (session, { includeOwnTime = false } = {}) => {
    const catalog = await assignmentCatalog.read(session, { fresh: true, allowStale: false, includeOwnTime });
    const available = timerAvailable();
    const tasks = catalog.tasks.map(task => {
      const mapping = workItems.get(task.id);
      const localTicket = mapping?.origin === "CLIENT_TICKET" && mapping.originatingSupportTicket;
      const approval = localTicket ? db.prepare(
        "SELECT approval_state FROM support_client_tickets WHERE erp_site=? AND ticket_id=? AND erp_task_id=?"
      ).get(erpSite, localTicket, task.id)?.approval_state : null;
      // A native Open Task / auto-assignment does not approve a new Client
      // intake. W07 owns the reviewed approval transition; unknown is blocked.
      const approvalBlocked = Boolean((localTicket && approval !== "APPROVED") || assignmentWorkflow?.isTaskPending(task.id));
      return { ...task, approvalState: approval || null,
        canStart: available && task.canStart && !approvalBlocked,
        unavailableReason: approvalBlocked ? "Client ticket approval is pending or unverified."
          : task.unavailableReason || (available ? "" : externalTimeTracking()
            ? "Continue time tracking in the existing DevPulse workspace." : "Time tracking is not available yet.") };
    });
    const revision = catalog.revision ? createHash("sha256").update(JSON.stringify([
      catalog.revision, tasks.map(task => [task.id, task.approvalState, task.canStart]),
    ])).digest("hex") : null;
    return { ...catalog, revision, tasks,
      assignmentScopeRevision: catalog.assignmentScopeRevision
        ? supportAssignmentScopeRevision({ ...catalog, tasks }, catalog.assignmentScopeRevision) : null };
  };

  // Frappe denies service-token access to its built-in Administrator User (403).
  // For that *exact* principal only, read the User record through the session
  // created by the successful ERPNext password login. Never grant a support
  // role from the login name alone: custom_support_admin must still be enabled.
  // Keep the ERP session cookie in process memory, bound to a hashed support
  // token. It is never returned to the browser or written to SQLite.
  const privilegedErpSessions = new Map();
  const fetchVerifiedUser = async (erpUser, verifiedCookie = "", assigneeCheckboxRequired = false) => {
    const resource = "/api/resource/User/" + encodeURIComponent(erpUser);
    try {
      return (await erpRequest("GET", resource)).data;
    } catch (error) {
      // This request used the server's bridge credential, not the caller's
      // Support bearer or password. Its rejection cannot expire that session.
      // Keep this classification at the exact trusted User-read boundary.
      if (error?.status === 401) {
        throw Object.assign(new Error("ERPNext account verification is temporarily unavailable. Please retry or contact your ERP administrator."), {
          status: 503, code: "SUPPORT_IDENTITY_VERIFICATION_UNAVAILABLE",
        });
      }
      if (erpUser !== "Administrator" && error?.status === 403) {
        const denied = new Error("ERPNext denied permission to verify this account's support access. Ask your ERP administrator to check the support bridge API user's User read permission.");
        denied.status = 403;
        throw denied;
      }
      if (erpUser !== "Administrator" || error?.status !== 403) throw error;
      if (!verifiedCookie) {
        const unauthorized = new Error("ERPNext Administrator session is no longer available. Sign in again.");
        unauthorized.status = 401;
        throw unauthorized;
      }
      let response;
      try {
        response = await fetchErp(baseUrl + resource, {
          headers: { Cookie: verifiedCookie, Accept: "application/json" },
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        const unavailable = new Error("Unable to validate the ERPNext Administrator session.");
        unavailable.status = 502;
        throw unavailable;
      }
      if (response.status === 403) {
        // Even an authenticated Administrator may be blocked from the User
        // resource. Ask Frappe's read-only permission-checked method for
        // the exact record and the actual Support Admin checkbox.
        const query = new URLSearchParams({
          doctype: "User",
          filters: JSON.stringify({ name: "Administrator" }),
          fieldname: JSON.stringify([
            "name", "enabled", "username", "full_name", "email",
            "custom_support_admin", "custom_support_portal_enabled",
            "custom_support_customer",
            ...(assigneeCheckboxRequired ? ["custom_support_assignee"] : []),
          ]),
        });
        try {
          const fallback = await fetchErp(
            baseUrl + "/api/method/frappe.client.get_value?" + query,
            {
              headers: { Cookie: verifiedCookie, Accept: "application/json" },
              signal: AbortSignal.timeout(15000),
            }
          );
          if (fallback.ok) {
            const result = await readJson(fallback);
            if (result.message?.name === "Administrator") return result.message;
          }
        } catch {
          // If the ERP permissions deny both checks, do not grant access.
        }
      }
      if (!response.ok) {
        const denied = new Error(response.status === 401 || response.status === 403
          ? "ERPNext did not allow reading the Administrator support role. Use a named ERPNext user whose Support Admin checkbox is enabled."
          : "ERPNext user permissions could not be verified.");
        denied.status = response.status === 401 ? 401 : response.status === 403 ? 403 : 502;
        throw denied;
      }
      const data = await readJson(response);
      return data.data;
    }
  };
  const validateMappedUser = async (erpUser, verifiedCookie = "") => {
    const policy = enrollments.policy();
    const doc = await fetchVerifiedUser(erpUser, verifiedCookie, policy.mode === "ERP_ASSIGNEE_CHECKBOX");
    // Enrollment and checkbox mode come from one current reviewed snapshot.
    // A policy change while ERP was being read requires a fresh request.
    const current = enrollments.context(erpUser, doc, { expectedPolicyRevision: policy.revision });
    return resolveSupportIdentity(doc, { expectedErpUser: erpUser, enrollment: current.enrollment,
      assigneeCheckboxRequired: current.policy.mode === "ERP_ASSIGNEE_CHECKBOX" });
  };

  // Frappe can accept the email ID while rejecting its short username.
  // Resolve only an exact, unique enabled User.username, using server-side
  // configured ERP credentials; never reveal that lookup to the browser.
  // Password authentication still happens exclusively at ERPNext.
  const resolveCanonicalLogin = async (input) => {
    const supplied = trim(input);
    if (!supplied || supplied.includes("@")) return supplied;
    if (supplied.toLowerCase() === "administrator") return "Administrator";
    try {
      const records = await erpList("User", {
        fields: ["name", "username", "enabled"],
        filters: [["username", "=", supplied]],
        limit: 2,
      });
      if (records.length === 1 &&
          Number(records[0].enabled) === 1 &&
          trim(records[0].username).toLowerCase() === supplied.toLowerCase()) {
        return trim(records[0].name);
      }
    } catch (error) {
      // Do not misreport an ERP outage as a wrong password, which could
      // otherwise cause repeated login attempts and Frappe rate limiting.
      if (!error?.status || error.status === 429 || error.status >= 500) {
        const unavailable = new Error("ERPNext username lookup is temporarily unavailable. Use your ERPNext email or retry later.");
        unavailable.status = 503;
        throw unavailable;
      }
      // When lookup is denied but native ERPNext username login is enabled,
      // leave the supplied username unchanged; ERPNext still checks password.
    }
    return supplied;
  };
  const login = async (loginValue, password) => {
    const login = trim(loginValue);
    if (!login || !password) {
      const error = new Error("Username and password are required.");
      error.status = 422;
      throw error;
    }

    const canonicalLogin = await resolveCanonicalLogin(login);
    const form = new URLSearchParams({ usr: canonicalLogin, pwd: String(password) });
    // Never automatically repeat the password POST. A temporary outage is
    // different from a rejected password or missing Support Admin checkbox.
    let response;
    try {
      response = await fetchErp(baseUrl + "/api/method/login", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: form,
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      const unavailable = new Error("ERPNext sign-in service did not respond. Your password could not be checked; please retry.");
      unavailable.status = 503;
      throw unavailable;
    }
    if (!response.ok) {
      // Keep authentication exclusively in ERPNext. Never allow a Support Admin
      // checkbox, display name or alias to bypass password verification.
      const invalidCredentials = response.status === 401 || response.status === 403;
      const error = new Error(invalidCredentials
        ? "ERPNext rejected these login credentials. Use your ERPNext username/email and account password. The Support Admin checkbox does not set a password. Select Forgot password to reset it."
        : response.status === 429
          ? "ERPNext has temporarily limited sign-in attempts. Please try again later."
          : "ERPNext sign-in is temporarily unavailable. Please try again later.");
      error.status = invalidCredentials ? 401 : response.status === 429 ? 429 : 502;
      throw error;
    }

    const setCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie") || ""];
    const cookie = setCookies
      .filter(Boolean)
      .map((item) => item.split(";")[0])
      .join("; ");

    if (!cookie) {
      const error = new Error("ERP login did not return a session.");
      error.status = 502;
      throw error;
    }

    let who;
    try {
      const whoResponse = await fetchErp(baseUrl + "/api/method/frappe.auth.get_logged_user", {
        headers: { Cookie: cookie, Accept: "application/json" },
        signal: AbortSignal.timeout(20000),
      });
      who = await readJson(whoResponse);
    } catch (error) {
      const unavailable = new Error(error?.status === 403
        ? "ERPNext accepted the sign-in request but would not verify its session. Please retry or contact your ERP administrator."
        : "ERPNext session verification could not be completed. Please retry.");
      unavailable.status = 503;
      throw unavailable;
    }    const erpUser = trim(who.message);
    if (!erpUser || erpUser === "Guest") {
      const error = new Error("ERP login could not resolve the user.");
      error.status = 401;
      throw error;
    }

    const mapped = await validateMappedUser(erpUser, cookie);
    deleteExpired.run();
    const token = randomBytes(32).toString("base64url");
    const ttlHours = Math.max(1, Math.min(Number(process.env.SUPPORT_SESSION_TTL_HOURS || 8), 24));
    insertSession.run(hashToken(token), mapped.erpUser, mapped.login, mapped.fullName, mapped.customer, erpSite, "+" + ttlHours + " hours");
    if (mapped.erpUser === "Administrator") {
      // Limit in-memory ERP session cookies to the verified support TTL.
      const now = Date.now();
      for (const [storedHash, info] of privilegedErpSessions) {
        if (info.expiresAt <= now) privilegedErpSessions.delete(storedHash);
      }
      privilegedErpSessions.set(hashToken(token), {
        cookie,
        expiresAt: now + ttlHours * 3600000,
      });
    }

    return {
      sessionToken: token,
      login: mapped.login,
      name: mapped.fullName,
      email: mapped.email,
      company: { name: mapped.isSupportAdmin ? "ABiT Support Admin" : mapped.accountKind === "Staff" ? "ABiT Support Team" : mapped.customer,
        code: mapped.isSupportAdmin ? "ADMIN" : mapped.accountKind === "Staff" ? "STAFF" : mapped.customer },
      ...identityPayload(mapped),
      clientCode: mapped.isSupportAdmin ? "ADMIN" : mapped.accountKind === "Staff" ? "STAFF" : mapped.customer,
      supportUrl: "#support-portal/" + encodeURIComponent(mapped.isSupportAdmin ? "ADMIN" : mapped.accountKind === "Staff" ? "STAFF" : mapped.customer),
    };
  };

  const sessionHashFromRequest = (request) => {
    const header = typeof request?.headers?.authorization === "string" ? request.headers.authorization : "";
    const token = header.match(/^Bearer\s+(\S+)$/i)?.[1];
    return token ? hashToken(token) : "";
  };
  const expiredSessionError = () => Object.assign(
    new Error("Your support session has expired. Please sign in again."), { status: 401 });

  const logout = async (request) => {
    const storedHash = sessionHashFromRequest(request);
    if (!storedHash) throw Object.assign(new Error("A Support session is required to sign out."), {
      status: 401, code: "SUPPORT_SESSION_REQUIRED",
    });
    // Revoke only the presented Support credential, even if its native role was
    // removed or ERPNext is unavailable. Keep retries opaque and idempotent.
    deleteSession.run(storedHash, erpSite);
    privilegedErpSessions.delete(storedHash);
    return { loggedOut: true };
  };

  const requireSession = async (request) => {
    const storedHash = sessionHashFromRequest(request);
    if (!storedHash) throw expiredSessionError();
    deleteExpired.run();
    const session = getSession.get(storedHash);
    if (!session || session.erp_site !== erpSite) throw expiredSessionError();

    const privilegedEntry = session.erp_user === "Administrator" && storedHash
      ? privilegedErpSessions.get(storedHash)
      : null;
    if (privilegedEntry && privilegedEntry.expiresAt <= Date.now()) {
      privilegedErpSessions.delete(storedHash);
    }
    const privilegedCookie = privilegedEntry && privilegedEntry.expiresAt > Date.now()
      ? privilegedEntry.cookie
      : "";
    const current = await validateMappedUser(session.erp_user, privilegedCookie);
    // Native identity verification awaits I/O. A logout or expiry during that
    // lookup must not admit the now-revoked request when verification returns.
    const activeSession = getSession.get(storedHash);
    if (!activeSession || activeSession.erp_site !== erpSite ||
        activeSession.erp_user !== session.erp_user || activeSession.customer !== session.customer) {
      throw expiredSessionError();
    }
    const staffMembershipUnchanged = current.accountKind === "Staff" &&
      ["__SUPPORT_ADMIN__", "__SUPPORT_STAFF__"].includes(session.customer);
    if (current.customer !== session.customer && !staffMembershipUnchanged) {
      const error = new Error("Your ERP support mapping has changed. Please sign in again.");
      error.status = 401;
      throw error;
    }
    return { ...session, ...current };
  };

  const getProjects = async (customer) =>
    erpListAll("Project", {
      fields: ["name", "project_name", "status", "percent_complete", "modified", "custom_support_customer"],
      filters: [["custom_support_customer", "=", customer], ["is_active", "=", "Yes"]],
      orderBy: "modified desc",
      limit: 200,
    });

  // Only companies with at least one active ERP user enabled for support
  // are visible in the ABiT Support Admin workspace.
  const getSupportedCustomers = async () => {
    const users = await erpListAll("User", {
      fields: ["name", "enabled", "custom_support_portal_enabled", "custom_support_customer"],
      filters: [["enabled", "=", 1], ["custom_support_portal_enabled", "=", 1]],
    });
    return [...new Set(users.map((user) => trim(user.custom_support_customer)).filter(Boolean))];
  };

  const getAccessibleProjects = async (session, allowedCustomers = null) => {
    if (!session.isSupportAdmin) return getProjects(session.customer);
    const customers = allowedCustomers || await getSupportedCustomers();
    const projects = [];
    for (let i = 0; i < customers.length; i += 5) {
      const batch = await Promise.all(customers.slice(i, i + 5).map(getProjects));
      projects.push(...batch.flat());
    }
    return projects;
  };
  const getTasks = async (projectNames) => {
    if (!projectNames.length) return [];
    return erpListAll("Task", {
      fields: ["name", "subject", "status", "description", "project", "priority", "exp_end_date", "modified", "modified_by", "_assign"],
      filters: [["project", "in", projectNames]],
      orderBy: "modified desc",
      limit: 1000,
    });
  };

  const escapeHtml = (value) =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const assignedTaskIds = async session => {
    requireCapability(session, "staff:tasks:read");
    const assignments = await erpListAll("ToDo", {
      fields: ["name", "reference_type", "reference_name", "allocated_to", "status"],
      filters: [["allocated_to", "=", session.erpUser], ["reference_type", "=", "Task"], ["status", "=", "Open"]],
      orderBy: "name asc",
    });
    return new Set(assignments.filter(row => row.allocated_to === session.erpUser &&
      row.reference_type === "Task" && row.status === "Open" && trim(row.reference_name))
      .map(row => row.reference_name));
  };

  const getAccessibleTask = async (session, taskId) => {
    const requestedTask = trim(taskId);
    if (!requestedTask) throw missingTask();
    const mapping = workItems.get(requestedTask);
    if (session.accountKind === "Client" && !mapping?.customerVisible) throw missingTask();
    if (session.accountKind === "Staff" && !session.isSupportAdmin &&
        !(await assignedTaskIds(session)).has(requestedTask)) throw missingTask();

    let task;
    try {
      task = (await erpRequest("GET", "/api/resource/Task/" + encodeURIComponent(requestedTask))).data;
    } catch (error) {
      if (error.status >= 500) throw Object.assign(new Error("Task service is unavailable."), { status: 503 });
      throw missingTask();
    }
    if (!task || task.name !== requestedTask) throw missingTask();
    if (session.accountKind === "Client") {
      const projects = await getAccessibleProjects(session);
      const project = projects.find(item => item.name === task.project);
      assertClientTaskAccess(mapping, { erpSite, customer: session.customer,
        projectCustomer: project?.custom_support_customer });
    } else if (session.isSupportAdmin && !mapping) {
      const projects = await getAccessibleProjects(session);
      if (!projects.some(item => item.name === task.project) &&
          !(await assignedTaskIds(session)).has(requestedTask)) throw missingTask();
    }
    return task;
  };

  const getTaskActivity = async (request, taskId) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);

    const [comments, communications, activitySettings] = await Promise.all([
      strictOptionRows("Comment", [
          "name",
          "comment_type",
          "content",
          "comment_email",
          "comment_by",
          "owner",
          "creation",
          "modified",
          "reference_doctype",
          "reference_name",
        ], [
          ["reference_doctype", "=", "Task"],
          ["reference_name", "=", task.name],
        ]),
      strictOptionRows("Communication", [
          "name",
          "communication_type",
          "communication_medium",
          "sent_or_received",
          "subject",
          "content",
          "sender",
          "recipients",
          "cc",
          "communication_date",
          "creation",
          "owner",
          "reference_doctype",
          "reference_name",
        ], [
          ["reference_doctype", "=", "Task"],
          ["reference_name", "=", task.name],
        ]),
      session.accountKind === "Client" ? null :
        erpRequest("GET", "/api/resource/System%20Settings/System%20Settings").then(result => result.data).catch(() => null),
    ]);

    if ([...comments, ...communications].some(row =>
        row.reference_doctype !== "Task" || row.reference_name !== task.name)) {
      throw applicationError("The complete Task activity scope could not be verified.", 503);
    }
    const activity = [
      ...comments.map((comment) => {
        const content = comment.content || "";
        const looksLikeEmailUpdate = /\bemail\b|gmail|sent direct follow-up|email chase/i.test(content);
        return {
          id: comment.name,
          type: looksLikeEmailUpdate ? "email-log" : "activity",
          activityType: looksLikeEmailUpdate ? "Email update" : (comment.comment_type || "Comment"),
          direction: "",
          subject: "",
          content,
          author: comment.comment_by || comment.comment_email || comment.owner || "ABiT Team",
          sender: comment.comment_email || comment.owner || "",
          recipients: "",
          date: comment.creation || comment.modified,
        };
      }),
      ...communications.map((communication) => ({
        id: communication.name,
        type: "email",
        activityType: communication.communication_medium || communication.communication_type || "Email",
        direction: communication.sent_or_received || "",
        subject: communication.subject || "",
        content: communication.content || "",
        author: communication.sender || communication.owner || "ABiT Team",
        sender: communication.sender || "",
        recipients: communication.recipients || "",
        cc: communication.cc || "",
        date: communication.communication_date || communication.creation,
      })),
    ]
      .filter((item) => item.date)
      .map(item => session.accountKind === "Client" ? item :
        { ...item, ...supportActivityDateMetadata(item.date, activitySettings?.time_zone) })
      .sort((a, b) => new Date(a.dateIso || a.date) - new Date(b.dateIso || b.date));

    return {
      task: {
        id: task.name,
        title: task.subject || task.name,
        project: task.project || "",
        status: task.status || "Open",
        expectedDueDate: task.exp_end_date || null,
        updatedAt: task.modified || null,
      },
      activity,
    };
  };

  const addTaskReply = async (request, taskId, body) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);
    requireCapability(session, session.accountKind === "Client" ? "client:task:reply" : "staff:tasks:read");
    const message = trim(body?.message ?? body?.content).slice(0, 8000);

    if (!message) {
      const error = new Error("Reply message is required.");
      error.status = 422;
      throw error;
    }

    const safeContent = "<p>" + escapeHtml(message).replace(/\n/g, "<br>") + "</p>";
    const commentBody = {
      comment_type: "Comment", reference_doctype: "Task", reference_name: task.name,
      content: safeContent, comment_email: session.erpUser || session.erp_user,
      comment_by: session.fullName || session.full_name || session.login,
    };
    let provenance = null;
    if (nativeMutationRuntimeIdentity) {
      const project = await readNativeDocument("Project", task.project);
      if (project?.name !== task.project || !project.company) throw applicationError("Reply Project scope is unavailable.", 503);
      const current = await requireSession(request);
      if (current.erpUser !== session.erpUser || current.accountKind !== session.accountKind) {
        throw applicationError("Reply identity changed.", 403);
      }
      const currentTask = await getAccessibleTask(current, task.name);
      if (currentTask.project !== project.name) throw applicationError("Reply Task changed Project.", 409);
      if (current.accountKind === "Client") {
        if (!clientMutationScope) throw applicationError("Client reply scope is not configured for this runtime.", 503);
        provenance = await clientMutationScope.mint({ operation: "CLIENT_REPLY_CREATE", request,
          actorUserId: current.erpUser, customer: current.customer, company: project.company,
          projectId: project.name, taskId: task.name, body: commentBody });
      } else {
        requireCapability(current, "staff:tasks:read");
        provenance = mintDevMutation({ operation: "STAFF_REPLY_CREATE", actorUserId: current.erpUser,
          company: project.company, projectIds: [project.name],
          taskRefs: [{ taskId: task.name, projectId: project.name }], targetUserIds: [current.erpUser], body: commentBody });
      }
    }
    const comment = (await erpRequest("POST", "/api/resource/Comment", commentBody, {}, provenance)).data;

    return {
      success: true,
      reply: {
        id: comment.name,
        type: "activity",
        activityType: "Comment",
        direction: "",
        subject: "",
        content: comment.content || safeContent,
        author: session.fullName || session.full_name || session.login,
        sender: session.email || session.erpUser || session.erp_user,
        recipients: "",
        date: comment.creation || new Date().toISOString(),
      },
    };
  };

  const notifyTaskAssignees = async (request, taskId, body) => {
    const session = await requireSession(request);
    requireCapability(session, "admin:task:notify");
    const task = await getAccessibleTask(session, taskId);
    const message = trim(body?.message).slice(0, 4000);
    if (!message) {
      const error = new Error("Instructions are required.");
      error.status = 422;
      throw error;
    }
    let assigned = [];
    try {
      assigned = JSON.parse(task._assign || "[]");
    } catch {
      assigned = [];
    }
    const recipients = [...new Set(Array.isArray(assigned) ? assigned.filter((x) => typeof x === "string" && x.trim()).map(trim) : [])].slice(0, 20);
    if (!recipients.length) {
      const error = new Error("Assign an ERPNext user to this task before notifying the team.");
      error.status = 422;
      throw error;
    }
    const subject = "Support task #" + task.name + ": " + (task.subject || "Task update");
    const content = "<p>" + escapeHtml(message).replace(/\n/g, "<br>") + "</p>";
    const notifications = [];
    const failures = [];
    for (const recipient of recipients) {
      try {
        const notificationBody = { type: "Alert", for_user: recipient, subject, email_content: content,
          document_type: "Task", document_name: task.name, from_user: session.erpUser };
        let provenance = null;
        if (nativeMutationRuntimeIdentity) {
          const current = await requireSession(request);
          requireCapability(current, "admin:task:notify");
          if (current.erpUser !== session.erpUser) throw applicationError("Notification actor changed.", 403);
          const currentTask = await getAccessibleTask(current, task.name);
          const project = await readNativeDocument("Project", currentTask.project);
          if (project?.name !== currentTask.project || !project.company ||
              !(await nativeAssignmentProof(currentTask.name, recipient))) {
            throw applicationError("The current native notification recipient could not be verified.", 409);
          }
          provenance = mintDevMutation({ operation: "TASK_NOTIFY_CREATE", actorUserId: current.erpUser,
            company: project.company, projectIds: [project.name],
            taskRefs: [{ taskId: currentTask.name, projectId: project.name }], targetUserIds: [recipient],
            body: notificationBody });
        }
        await erpRequest("POST", "/api/resource/Notification%20Log", notificationBody, {}, provenance);
        notifications.push(recipient);
      } catch {
        failures.push(recipient);
      }
    }
    if (notifications.length) {
      await addTaskReply(request, task.name, { message: "Support Admin instructions sent to " + notifications.join(", ") + ":\n" + message });
    }
    return { success: failures.length === 0, notified: notifications.length, failed: failures.length, recipients: notifications };
  };
  // Legacy display labels only; native Open ToDo readback grants assignment.
  const parseTaskAssignees = (raw) => {
    try {
      const list = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
      return Array.isArray(list) ? [...new Set(list.filter((x) => typeof x === "string" && x.trim()).map(trim))] : [];
    } catch { return []; }
  };
  const getTaskAssigneeNames = async (tasks) => {
    const ids = [...new Set(tasks.flatMap((task) => parseTaskAssignees(task._assign)))];
    const names = new Map();
    if (ids.length) {
      try {
        const users = await erpListAll("User", {
          fields: ["name", "full_name", "username"],
          filters: [["name", "in", ids]],
        });
        users.forEach((u) => names.set(u.name, trim(u.full_name) || trim(u.username) || u.name));
      } catch {
        // ERP user lookup may be permission-restricted; retain actual user IDs.
      }
    }
    return names;
  };
  const overview = async (request, options = {}) => {
    const session = await requireSession(request);
    if (session.accountKind === "Staff" && !session.isSupportAdmin) return buildMyTasksOverview(session, request, options);
    const supportedCustomers = session.isSupportAdmin ? await getSupportedCustomers() : [session.customer];
    const projects = await getAccessibleProjects(session, supportedCustomers);
    const projectByName = new Map(projects.map((project) => [project.name, project]));
    const projectNames = projects.map((p) => p.name);
    const availableTasks = await getTasks(projectNames);
    const mappings = workItems.getMany(availableTasks.map(task => task.name));
    const tasks = session.accountKind === "Client" ? availableTasks.filter(task =>
      canClientAccessTask(mappings.get(task.name), { erpSite, customer: session.customer,
        projectCustomer: projectByName.get(task.project)?.custom_support_customer })) : availableTasks;
    const taskAssigneeNames = await getTaskAssigneeNames(tasks);

    const taskCards = tasks.map((task) => ({
      id: task.name,
      erpTaskId: task.name,
      title: task.subject || task.name,
      stage: task.status || "Open",
      project: task.project || "",
      company: projectByName.get(task.project)?.custom_support_customer || session.customer,
      deadline: task.exp_end_date || null,
      remainingHours: 0,
      updatedAt: task.modified,
      description: task.description || "",
      priority: task.priority || "Medium",
      assignedUsers: parseTaskAssignees(task._assign),
      assignedTo: parseTaskAssignees(task._assign).map((id) => taskAssigneeNames.get(id) || id).join(", ") || "Unassigned",
      completedBy: /completed|closed/i.test(task.status || "") ? task.modified_by || "" : "",
      syncStatus: "ERPNext",
      origin: mappings.get(task.name)?.origin || "ERP_IMPORT",
      isClientIntake: canEmitClientIntakeAlert(mappings.get(task.name)),
    }));

    const openTasks = taskCards.filter((task) => !/completed|closed|cancelled/i.test(task.stage));
    const projectCards = projects.map((project) => {
      const related = taskCards.filter((task) => task.project === project.name);
      const active = related.filter((task) => !/completed|closed|cancelled/i.test(task.stage)).length;
      return {
        id: project.name,
        title: project.project_name || project.name,
        company: project.custom_support_customer || session.customer,
        stage: project.status || "Open",
        owner: "ABiT Team",
        openTasks: active,
        totalTasks: related.length,
        inProgressTasks: related.filter((task) => /progress|pending|working/i.test(task.stage)).length,
        completedTasks: related.filter((task) => /completed|closed/i.test(task.stage)).length,
        blockedTasks: related.filter((task) => /blocked|hold/i.test(task.stage)).length,
        progress: session.accountKind === "Client"
          ? related.length ? Math.round(related.filter(task => /completed|closed/i.test(task.stage)).length * 100 / related.length) : 0
          : Number(project.percent_complete || 0),
        erpProjectId: project.name,
      };
    });

    const tickets = openTasks.map((task) => ({
      id: task.id,
      title: task.title,
      stage: task.stage,
      state: task.stage,
      priority: task.priority,
      project: task.project,
      company: task.company,
      owner: task.assignedTo,
      updatedAt: task.updatedAt,
    }));

    const companies = supportedCustomers.map((name) => {
      const companyProjects = projectCards.filter((project) => project.company === name);
      const companyTasks = taskCards.filter((task) => task.company === name);
      return {
        name,
        projectCount: companyProjects.length,
        totalTasks: companyTasks.length,
        openTasks: companyTasks.filter((task) => /open|planned/i.test(task.stage)).length,
        inProgressTasks: companyTasks.filter((task) => /progress|pending|working/i.test(task.stage)).length,
        completedTasks: companyTasks.filter((task) => /completed|closed/i.test(task.stage)).length,
        blockedTasks: companyTasks.filter((task) => /blocked|hold/i.test(task.stage)).length,
        projects: companyProjects,
      };
    });
    return {
      summary: {
        openTickets: tickets.length,
        activeProjects: projects.length,
        activeTasks: openTasks.length,
        blockedItems: taskCards.filter((task) => /blocked|hold/i.test(task.stage)).length,
        totalTasks: taskCards.length,
        completedTasks: taskCards.filter((task) => /completed|closed/i.test(task.stage)).length,
        lastUpdated: new Date().toISOString(),
      },
      ...identityPayload(session),
      companies,
      tickets,
      projects: projectCards,
      tasks: taskCards,
      clientCode: session.isSupportAdmin ? "ADMIN" : session.customer,
      companyName: session.isSupportAdmin ? "ABiT Support Admin" : session.customer,
      login: session.login,
    };
  };

  const uploadAttachment = async (erpTaskId, attachment, mutationContext = null) => {
    const name = trim(attachment?.fileName);
    const contentBase64 = trim(attachment?.contentBase64);
    if (!name || !contentBase64) throw new Error("Attachment is missing a file name or content.");
    const bytes = Buffer.from(contentBase64, "base64");
    if (!bytes.length) throw new Error("Attachment is empty.");
    if (bytes.length > 10 * 1024 * 1024) throw new Error("Attachment exceeds the 10 MB limit.");

    const form = new FormData();
    form.append("doctype", "Task");
    form.append("docname", erpTaskId);
    form.append("is_private", "1");
    form.append("file", new Blob([bytes], { type: trim(attachment.contentType) || "application/octet-stream" }), name);

    const descriptor = { doctype: "Task", docname: erpTaskId, is_private: "1", fileName: name,
      contentType: trim(attachment.contentType) || "application/octet-stream", size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex") };
    let provenance = null;
    if (nativeMutationRuntimeIdentity) {
      if (!clientMutationScope || !mutationContext) {
        throw applicationError("The exact Client upload scope is not configured for this runtime.", 503);
      }
      provenance = await clientMutationScope.mint({ ...mutationContext,
        operation: "CLIENT_ATTACHMENT_UPLOAD", taskId: erpTaskId, body: descriptor });
    }
    // The descriptor is computed from the same bytes, name and MIME type in form.
    admitNativeMutation("POST", "/api/method/upload_file", descriptor, provenance);
    const response = await fetchErp(baseUrl + "/api/method/upload_file", {
      method: "POST",
      headers: { ...adminHeaders },
      body: form, signal: AbortSignal.timeout(30000),
    });
    const uploaded = await readJson(response);
    return uploaded.message;
  };

  const createTask = async (request, body) => {
    const ctx = await clientIntakeContext(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw applicationError("A support request is required.");
    }
    // Existing clients cannot choose origin, role, visibility or tenant. Only
    // the unchanged form fields and its hidden durable request ID enter intake.
    const allowed = ["requestId", "subject", "message", "details", "priority", "projectId", "project", "attachments"];
    const input = Object.fromEntries(allowed.filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]]));
    // Previously loaded Client bundles omit the hidden ID. Allocate it once at
    // this boundary; supplied IDs (including null/malformed) retain validation.
    if (!Object.hasOwn(body, "requestId")) input.requestId = randomUUID();
    return clientIntake.execute(ctx, input);
  };

  const buildMyTasksOverview = async (session, request, { includeOwnTime = true } = {}) => {
    if (typeof includeOwnTime !== "boolean") throw Object.assign(new Error("Invalid assigned-task time option."), { status: 422 });
    const catalog = await personalCatalog(session, { includeOwnTime });
    const current = await requireSession(request);
    requireCapability(current, "staff:tasks:read");
    if (current.erpUser !== session.erpUser || current.isSupportAdmin !== session.isSupportAdmin) {
      throw Object.assign(new Error("Support permissions changed. Refresh your workspace."), {
        status: 409, code: "SUPPORT_ROLE_CHANGED" });
    }
    const taskCards = catalog.tasks.map(task => ({
      ...task, stage: task.status || "Unknown", project: task.projectName || task.projectId,
      applicationId: task.application?.id || null, applicationName: task.application?.name || null,
      deadline: task.dueDate, assignedUsers: [session.erpUser],
      assignedTo: session.fullName || session.erpUser, isClientIntake: false, syncStatus: "ERPNext",
    }));
    const projects = catalog.projects.map(project => {
      const related = taskCards.filter(task => task.projectId === project.id);
      const completed = related.filter(task => /completed|closed/i.test(task.stage)).length;
      return { ...project, title: project.name, erpProjectId: project.id, stage: project.status || "Unknown",
        totalTasks: related.length, openTasks: related.filter(task => !/completed|closed|cancelled/i.test(task.stage)).length,
        inProgressTasks: related.filter(task => /progress|pending|working/i.test(task.stage)).length,
        completedTasks: completed, blockedTasks: related.filter(task => /blocked|hold/i.test(task.stage)).length,
        progress: related.length ? Math.round(completed * 100 / related.length) : 0 };
    });
    const active = taskCards.filter(task => !/completed|closed|cancelled/i.test(task.stage));
    return { ...identityPayload(current), tasks: taskCards, projects, catalog, tickets: [], companies: [],
      ownTimeScopeRevision: catalog.assignmentScopeRevision,
      ownTimeDeferred: !includeOwnTime && supportAssignmentRowsActionable(catalog) && taskCards.length > 0,
      ...(externalTimeTracking() ? { externalTimeTracking: externalTimeTracking() } : {}),
      login: current.login, clientCode: current.isSupportAdmin ? "ADMIN" : "STAFF",
      companyName: current.isSupportAdmin ? "ABiT Support Admin" : "ABiT Support Team",
      summary: { totalTasks: catalog.status === "error" ? null : taskCards.length,
        activeTasks: catalog.status === "error" ? null : active.length,
        openTickets: 0, activeProjects: projects.length,
        completedTasks: catalog.status === "error" ? null : taskCards.filter(task => /completed|closed/i.test(task.stage)).length,
        blockedItems: catalog.status === "error" ? null : taskCards.filter(task => /blocked|hold/i.test(task.stage)).length,
        lastUpdated: catalog.verifiedAt ? new Date(catalog.verifiedAt).toISOString() : null } };
  };
  const myTasks = async (request, options = {}) => buildMyTasksOverview(await requireSession(request), request, options);
  const getTask = async (request, taskId) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);
    return { task: { id: task.name, title: task.subject || task.name, stage: task.status,
      project: task.project, description: task.description || "", priority: task.priority,
      deadline: task.exp_end_date || null } };
  };
  const taskList = async (request, { query = "" } = {}) => {
    const result = await overview(request);
    const search = trim(query).toLowerCase();
    const tasks = search ? result.tasks.filter(task =>
      [task.id, task.title, task.project].some(value => String(value || "").toLowerCase().includes(search))) : result.tasks;
    return { tasks, total: tasks.length };
  };
  const exportTasks = async (request, options = {}) => {
    const { tasks } = await taskList(request, options);
    const cell = value => {
      let text = String(value ?? "");
      if (/^[=+@\-\t\r\n]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    return { fileName: "support-tasks.csv", contentType: "text/csv; charset=utf-8",
      content: [["Task", "Title", "Status", "Project"], ...tasks.map(task =>
        [task.id, task.title, task.stage, task.project])].map(row => row.map(cell).join(",")).join("\r\n") + "\r\n" };
  };
  const getTaskAttachments = async (request, taskId) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);
    const rows = await erpListAll("File", { fields: ["name", "file_name", "file_size", "is_private", "attached_to_doctype", "attached_to_name"],
      filters: [["attached_to_doctype", "=", "Task"], ["attached_to_name", "=", task.name]], orderBy: "name asc" });
    return { attachments: rows.filter(file => file.attached_to_doctype === "Task" && file.attached_to_name === task.name)
      .map(file => ({ id: file.name, fileName: file.file_name || "attachment", size: Number(file.file_size || 0),
        downloadUrl: "/api/support/tasks/" + encodeURIComponent(task.name) + "/attachments/" + encodeURIComponent(file.name) + "/content" })) };
  };
  const downloadAttachment = async (request, taskId, fileId) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);
    let file;
    try { file = (await erpRequest("GET", "/api/resource/File/" + encodeURIComponent(trim(fileId)))).data; }
    catch (error) { if (error.status >= 500) throw Object.assign(new Error("Attachment service is unavailable."), { status: 503 }); throw missingTask(); }
    if (!file || file.name !== trim(fileId) || file.attached_to_doctype !== "Task" || file.attached_to_name !== task.name) throw missingTask();
    const path = String(file.file_url || "");
    if (!/^\/(?:private\/)?files\//.test(path) || /[?#\\\u0000-\u001f]/.test(path) ||
        /(?:^|\/)\.\.(?:\/|$)/.test(path) || /%2e|%2f|%5c/i.test(path)) throw missingTask();
    const url = new URL(baseUrl + path);
    if (url.origin !== new URL(baseUrl).origin) throw missingTask();
    const response = await fetchErp(url, { headers: adminHeaders, redirect: "error", signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw missingTask();
    const limit = 10 * 1024 * 1024;
    if (Number(response.headers.get("content-length") || 0) > limit) {
      await response.body?.cancel(); throw Object.assign(new Error("Attachment exceeds the supported size."), { status: 413 });
    }
    const chunks = []; let size = 0;
    if (response.body) for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw Object.assign(new Error("Attachment exceeds the supported size."), { status: 413 });
      chunks.push(chunk);
    }
    return { fileName: String(file.file_name || "attachment").replace(/[\r\n]/g, ""),
      contentType: "application/octet-stream", bytes: Buffer.concat(chunks) };
  };


  // Application governance is a Staff/Admin feature. Its native Company scope is
  // never inferred from the Client customer's display label.
  const applicationError = (message, status = 422) => Object.assign(new Error(message), { status });
  const exactIdentifier = (value, label) => {
    if (typeof value !== "string" || !value || value !== value.trim() ||
        value.length > 140 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw applicationError("Invalid " + label + ".");
    }
    return value;
  };
  const applicationBody = (body, allowed) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw applicationError("An application request is required.");
    if (Object.keys(body).some(key => !allowed.includes(key))) throw applicationError("Unsupported application request field.");
    return body;
  };
  const currentApplicationAdmin = async request => {
    const session = await requireSession(request);
    requireCapability(session, "admin:manage");
    return session;
  };
  const verifiedApplicationOwner = async (owner, request) => {
    exactIdentifier(owner, "application owner");
    // Reuse only this request's verified identity for its exact owner. The
    // built-in Administrator requires its own existing ERP session boundary.
    const actor = request ? await requireSession(request) : null;
    try {
      if (owner === "Administrator" && actor?.erpUser !== owner) {
        throw applicationError("This application owner cannot be verified by the current account.");
      }
      const identity = actor?.erpUser === owner ? actor : await validateMappedUser(owner);
      requireCapability(identity, "staff:tasks:read");
      return identity;
    } catch (error) {
      if (error.code === "SUPPORT_ACCESS_DENIED" || error.status === 404 || error.status === 422) {
        throw applicationError("Application owner must be an enabled enrolled Assignee or Admin.");
      }
      throw applicationError("The application owner could not be verified with ERP.", 503);
    }
  };
  const verifyApplicationCompany = async company => {
    exactIdentifier(company, "ERP Company");
    let doc;
    try { doc = (await erpRequest("GET", "/api/resource/Company/" + encodeURIComponent(company))).data; }
    catch (error) {
      if (error.status === 404) throw applicationError("ERP Company is unavailable.");
      throw applicationError("ERP Company could not be verified.", 503);
    }
    if (!doc || doc.name !== company) throw applicationError("ERP Company could not be verified.", 503);
    return doc;
  };
  const verifyApplicationProjects = async (company, projectIds) => {
    if (!Array.isArray(projectIds) || projectIds.length < 1 || projectIds.length > 200 ||
        new Set(projectIds).size !== projectIds.length) {
      throw applicationError("Choose between one and 200 unique projects.");
    }
    projectIds.forEach(id => exactIdentifier(id, "ERP Project"));
    await verifyApplicationCompany(company);
    const verified = [];
    for (let offset = 0; offset < projectIds.length; offset += 5) {
      const batch = await Promise.all(projectIds.slice(offset, offset + 5).map(async id => {
        let doc;
        try { doc = (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(id))).data; }
        catch (error) {
          if (error.status === 404) throw applicationError("An ERP Project is unavailable.");
          throw applicationError("ERP Project mappings could not be verified.", 503);
        }
        if (!doc || doc.name !== id) throw applicationError("ERP Project mappings could not be verified.", 503);
        if (doc.company !== company || doc.is_active !== "Yes") {
          throw applicationError("Every application project must be active and belong to its ERP Company.");
        }
        return doc;
      }));
      verified.push(...batch);
    }
    return verified;
  };
  const applicationOwners = async request => {
    const actor = request ? await requireSession(request) : null;
    // Read only the supported candidate cohorts, then independently resolve
    // each fresh identity. A reviewed rollout permits the optional third query;
    // legacy ERP schemas never receive an unknown-field filter.
    const policy = enrollments.policy();
    const candidates = async field => {
      const rows = await strictOptionRows("User", ["name", "enabled", field],
        [["enabled", "=", 1], [field, "=", 1]]);
      if (rows.some(user => ![1, true, "1"].includes(user.enabled) ||
          ![1, true, "1"].includes(user[field]))) {
        throw applicationError("The eligible Staff directory returned an unverified User projection.", 503);
      }
      return rows;
    };
    const [supportUsers, adminUsers, assigneeUsers] = await Promise.all([
      candidates("custom_support_portal_enabled"),
      candidates("custom_support_admin"),
      policy.mode === "ERP_ASSIGNEE_CHECKBOX" ? candidates("custom_support_assignee") : Promise.resolve([]),
    ]);
    const ids = [...new Set([...supportUsers, ...adminUsers, ...assigneeUsers].map(user => user.name))].sort();
    const owners = [];
    for (let offset = 0; offset < ids.length; offset += 5) {
      const batch = await Promise.all(ids.slice(offset, offset + 5).map(async id => {
        exactIdentifier(id, "ERP user");
        try {
          if (id === "Administrator" && actor?.erpUser !== id) return null;
          const identity = actor?.erpUser === id ? actor : await validateMappedUser(id);
          requireCapability(identity, "staff:tasks:read");
          return { erpUser: identity.erpUser, fullName: identity.fullName };
        } catch (error) {
          if (error.code === "SUPPORT_ACCESS_DENIED") return null;
          throw applicationError("The eligible application-owner list could not be verified.", 503);
        }
      }));
      owners.push(...batch.filter(Boolean));
    }
    if (enrollments.policy().revision !== policy.revision) {
      throw applicationError("The eligible Staff policy changed. Refresh before continuing.", 503);
    }
    return owners;
  };
  const listApplications = async request => {
    await currentApplicationAdmin(request);
    const [companyRows, projectRows, owners] = await Promise.all([
      erpListAll("Company", { fields: ["name", "company_name"], orderBy: "name asc" }),
      erpListAll("Project", { fields: ["name", "project_name", "company", "is_active"],
        filters: [["is_active", "=", "Yes"]], orderBy: "name asc" }),
      applicationOwners(request),
    ]);
    const companyMap = new Map();
    for (const row of companyRows) {
      exactIdentifier(row.name, "ERP Company");
      companyMap.set(row.name, { id: row.name, name: row.company_name || row.name });
    }
    const projectMap = new Map();
    for (const row of projectRows) {
      if (row.is_active !== "Yes" || !companyMap.has(row.company)) continue;
      exactIdentifier(row.name, "ERP Project");
      projectMap.set(row.name, { id: row.name, name: row.project_name || row.name, company: row.company });
    }
    const session = await currentApplicationAdmin(request);
    const labels = { WEB: "Web", WINDOWS_EXE: "Windows EXE", ANDROID_APK: "Android APK",
      MACOS: "macOS", IOS: "iOS", PWA: "PWA", INTEGRATION: "Integration", OTHER: "Other" };
    return { ...identityPayload(session),
      applications: applications.listApplications({ includeArchived: true, includeSystem: true }),
      categories: APPLICATION_CATEGORIES.map(id => ({ id, name: labels[id] || id })),
      companies: [...companyMap.values()], projects: [...projectMap.values()], owners };
  };
  const createApplication = async (request, rawBody) => {
    await currentApplicationAdmin(request);
    const body = applicationBody(rawBody, ["code", "name", "category", "owner", "company", "projectIds", "reason"]);
    await verifyApplicationProjects(body.company, body.projectIds);
    await verifiedApplicationOwner(body.owner, request);
    // Recheck after native reads, immediately before the atomic local mutation.
    const session = await currentApplicationAdmin(request);
    const { reason, ...record } = body;
    return { application: applications.createApplication(record, { actor: session.erpUser, reason }) };
  };
  const updateApplication = async (request, id, rawBody) => {
    await currentApplicationAdmin(request);
    exactIdentifier(id, "application ID");
    const body = applicationBody(rawBody, ["name", "category", "owner", "state", "projectIds", "reason", "expectedRevision"]);
    const current = applications.getApplication(id);
    if (!current || current.isSystem) throw applicationError("Application not found.", 404);
    await verifyApplicationProjects(current.company, body.projectIds === undefined ? current.projectIds : body.projectIds);
    await verifiedApplicationOwner(body.owner === undefined ? current.owner : body.owner, request);
    const session = await currentApplicationAdmin(request);
    const { reason, expectedRevision, ...patch } = body;
    return { application: applications.updateApplication(id, patch, { actor: session.erpUser, reason, expectedRevision }) };
  };
  const taskApplicationScope = async (session, taskId) => {
    const task = await getAccessibleTask(session, taskId);
    exactIdentifier(task.project, "ERP Project");
    let project;
    try { project = (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(task.project))).data; }
    catch { throw applicationError("The task's ERP Project and Company could not be verified.", 503); }
    if (!project || project.name !== task.project || typeof project.company !== "string" || !project.company) {
      throw applicationError("The task's ERP Project and Company could not be verified.", 503);
    }
    await verifyApplicationProjects(project.company, [task.project]);
    return { erpTaskId: task.name, origin: workItems.get(task.name)?.origin || "ERP_IMPORT",
      company: project.company, projectId: task.project };
  };
  const getTaskApplication = async (request, taskId) => {
    const session = await requireSession(request);
    requireCapability(session, "staff:tasks:read");
    const scope = await taskApplicationScope(session, taskId);
    const current = await requireSession(request);
    requireCapability(current, "staff:tasks:read");
    const currentTask = await getAccessibleTask(current, taskId);
    if (currentTask.project !== scope.projectId) throw applicationError("Task project changed. Refresh before continuing.", 409);
    const authorized = await requireSession(request);
    requireCapability(authorized, "staff:tasks:read");
    if (authorized.isSupportAdmin !== current.isSupportAdmin) {
      throw applicationError("Support permissions changed. Refresh before continuing.", 409);
    }
    return { ...identityPayload(authorized), erpTaskId: scope.erpTaskId,
      primary: applications.getPrimary(scope.erpTaskId),
      applications: applications.listApplications({ company: scope.company, projectId: scope.projectId }) };
  };
  const updateTaskApplication = async (request, taskId, rawBody) => {
    const session = await currentApplicationAdmin(request);
    const body = applicationBody(rawBody, ["applicationId", "expectedRevision", "reason"]);
    const scope = await taskApplicationScope(session, taskId);
    const current = await currentApplicationAdmin(request);
    const currentTask = await getAccessibleTask(current, taskId);
    if (currentTask.project !== scope.projectId) throw applicationError("Task project changed. Refresh before continuing.", 409);
    const authorized = await currentApplicationAdmin(request);
    return { primary: applications.assignPrimary({ ...scope,
      ...(body.applicationId === undefined ? {} : { applicationId: body.applicationId }) },
      { actor: authorized.erpUser, reason: body.reason, expectedRevision: body.expectedRevision }) };
  };


  const readAssignmentApiPrincipal = async () => {
    const loggedIn = await erpRequest("GET", "/api/method/frappe.auth.get_logged_user");
    const erpUser = exactIdentifier(loggedIn?.message, "authenticated ERP API principal");
    const user = await readNativeDocument("User", erpUser);
    if (user?.name !== erpUser || ![true, 1, "1"].includes(user.enabled)) {
      throw applicationError("The enabled native API principal could not be verified.", 503);
    }
    return { verified: true, enabled: true, erpSite, erpUser };
  };
  const assignmentRowsForTask = taskId => strictOptionRows("ToDo",
    ["name", "reference_type", "reference_name", "allocated_to", "status"],
    [["reference_type", "=", "Task"], ["reference_name", "=", taskId], ["status", "=", "Open"]]);

  // Native writes stay opt-in for a reviewed target; no second time writer.
  const internalWritesEnabled = () => internalCreateEnabled === true && validSupportAssignmentContract(assignmentContract, erpSite, Date.now(), nativeEnvironment);
  const requireInternalWriteScope = payload => {
    if (!internalWritesEnabled() || !supportAssignmentProjectIds(assignmentContract).includes(payload.projectId)) {
      throw applicationError("Internal creation requires a reviewed Project and native assignment/notification contract.", 503);
    }
  };
  const internalSession = async request => {
    const session = await requireSession(request);
    requireCapability(session, "staff:task:create");
    return session;
  };
  const internalIdentity = async ctx => {
    const session = await internalSession(ctx.request);
    if (session.erpUser !== ctx.erpUser) throw applicationError("Support identity changed.", 403);
    return session;
  };
  const strictOptionRows = async (doctype, fields, filters, { distinct = false } = {}) => {
    const values = [], seen = new Set();
    for (let start = 0; start < 20000; start += 500) {
      const rows = await catalogPage(doctype, { fields, filters, orderBy: "name asc", start, limit: 500, distinct });
      let added = 0;
      for (const row of rows) {
        exactIdentifier(row.name, "ERP record");
        if (seen.has(row.name)) throw applicationError("ERP option pages contain duplicate native identities.", 503);
        seen.add(row.name); values.push(row); added++;
      }
      if (rows.length > 500 || (start > 0 && rows.length && !added)) {
        throw applicationError("ERP option pages could not be verified.", 503);
      }
      if (rows.length < 500) return values;
    }
    throw applicationError("ERP option paging safety limit reached; no complete list was verified.", 503);
  };

  const statusId = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
  const authorizeTaskStatus = async request => {
    const actor = await requireSession(request);
    requireCapability(actor, "staff:task:status");
    return actor;
  };
  const statusContext = async request => {
    const actor = await authorizeTaskStatus(request);
    return { erpSite, erpUser: actor.erpUser, request };
  };
  const statusActor = async ctx => {
    if (ctx?.erpSite !== erpSite || !ctx.request || !statusId(ctx.erpUser))
      throw Object.assign(new Error("A current status identity is required."), { status: 403 });
    const actor = await authorizeTaskStatus(ctx.request);
    if (actor.erpUser !== ctx.erpUser) throw Object.assign(new Error("Status identity changed."), { status: 403 });
    return { ...actor, erpSite };
  };
  const statusBoolean = value => {
    if ([undefined, null, "", false, 0, "0"].includes(value)) return false;
    if ([true, 1, "1"].includes(value)) return true;
    throw supportTaskStatusError("TASK_STATUS_OPTIONS_UNAVAILABLE");
  };
  const statusTaskScope = async (ctx, taskId, { receipt = null, admin = false } = {}) => {
    if (!statusId(taskId)) throw supportTaskStatusError("TASK_STATUS_INPUT_INVALID");
    const actor = await statusActor(ctx);
    if (receipt && (receipt.erpSite !== erpSite || receipt.taskId !== taskId ||
        receipt.erpUser !== actor.erpUser && (!admin || !actor.isSupportAdmin)))
      throw supportTaskStatusError("TASK_STATUS_REQUEST_NOT_FOUND");
    let task, project;
    try {
      // Only an immutable admitted receipt permits exact native readback after
      // its own completion closed the original actor's ToDo. This grants no
      // general Task detail access and can never dispatch another mutation.
      task = receipt && receipt.erpUser === actor.erpUser
        ? await readNativeDocument("Task", taskId) : await getAccessibleTask(actor, taskId);
      if (!task || task.name !== taskId || !statusId(task.project))
        throw supportTaskStatusError(receipt ? "TASK_STATUS_SCOPE_CHANGED" : "TASK_STATUS_ACCESS_DENIED");
      project = await readNativeDocument("Project", task.project);
    } catch (error) {
      if (error?.code?.startsWith("TASK_STATUS_")) throw error;
      if (!receipt && error?.status === 404) throw supportTaskStatusError("TASK_STATUS_ACCESS_DENIED");
      throw supportTaskStatusError("TASK_STATUS_RECEIPT_UNAVAILABLE");
    }
    if (!project || project.name !== task.project || !statusId(project.company))
      throw supportTaskStatusError("TASK_STATUS_SCOPE_CHANGED");
    if (receipt && (task.project !== receipt.projectId || project.company !== receipt.company))
      throw supportTaskStatusError("TASK_STATUS_SCOPE_CHANGED");
    if (!statusId(task.status) || !supportTaskStatusRevisionKey(task.modified))
      throw supportTaskStatusError("TASK_STATUS_RECEIPT_UNAVAILABLE");
    await statusActor(ctx);
    return { erpSite, erpUser: actor.erpUser, taskId, projectId: project.name, company: project.company,
      status: task.status, modified: task.modified, isTemplate: statusBoolean(task.is_template) };
  };
  const readInstalledTaskStatus = async () => {
    let document, custom, setters;
    try {
      [document, custom, setters] = await Promise.all([
        readNativeDocument("DocType", "Task"),
        strictOptionRows("Custom Field", ["name", "dt", "fieldname", "fieldtype", "options", "read_only", "read_only_depends_on"],
          [["dt", "=", "Task"], ["fieldname", "=", "status"]]),
        strictOptionRows("Property Setter", ["name", "doc_type", "field_name", "property", "value"],
          [["doc_type", "=", "Task"], ["field_name", "=", "status"],
            ["property", "in", ["fieldtype", "options", "read_only", "read_only_depends_on"]]]),
      ]);
    } catch { throw supportTaskStatusError("TASK_STATUS_OPTIONS_UNAVAILABLE"); }
    if (document?.name !== "Task" || !Array.isArray(document.fields) ||
        custom.some(row => row.dt !== "Task" || row.fieldname !== "status"))
      throw supportTaskStatusError("TASK_STATUS_OPTIONS_UNAVAILABLE");
    const fields = [...document.fields.filter(field => field.fieldname === "status"), ...custom];
    if (fields.length !== 1) throw supportTaskStatusError("TASK_STATUS_OPTIONS_UNAVAILABLE");
    const effective = Object.fromEntries(["fieldtype", "options", "read_only", "read_only_depends_on"]
      .map(key => [key, fields[0][key] ?? null]));
    const seen = new Set();
    for (const setter of setters) {
      if (setter.doc_type !== "Task" || setter.field_name !== "status" ||
          !Object.hasOwn(effective, setter.property) || seen.has(setter.property))
        throw supportTaskStatusError("TASK_STATUS_OPTIONS_UNAVAILABLE");
      seen.add(setter.property); effective[setter.property] = setter.value;
    }
    if (effective.fieldtype !== "Select" || typeof effective.options !== "string" ||
        effective.options.length > 18000 || effective.read_only_depends_on)
      throw supportTaskStatusError("TASK_STATUS_OPTIONS_UNAVAILABLE");
    // Frappe compares a trimmed value against the literal newline-separated
    // Select choices. Never invent normalized choices from malformed metadata.
    const options = effective.options.split("\n").filter(value => value !== "");
    if (!options.length || options.length > 100 || options.some(value => !statusId(value)) ||
        new Set(options).size !== options.length)
      throw supportTaskStatusError("TASK_STATUS_OPTIONS_UNAVAILABLE");
    return { options, readOnly: statusBoolean(effective.read_only),
      schemaRevision: "native-task-status-v1:" + createHash("sha256").update(JSON.stringify(effective)).digest("hex") };
  };
  const statusAssignments = async taskId => {
    const rows = await strictOptionRows("ToDo", ["name", "reference_type", "reference_name", "allocated_to", "status"],
      [["reference_type", "=", "Task"], ["reference_name", "=", taskId], ["status", "=", "Open"]]);
    if (rows.some(row => !statusId(row.name) || row.reference_type !== "Task" || row.reference_name !== taskId ||
        row.status !== "Open" || !statusId(row.allocated_to)))
      throw supportTaskStatusError("TASK_STATUS_SCOPE_CHANGED");
    return rows;
  };
  const statusClosesAssignments = status => status === "Completed" || status === "Cancelled";
  const assertStatusTimeIdle = (ctx, scope) => {
    if (internalTaskTimer?.available !== true || internalTaskTimer.supportsTaskStatusInterlock !== true ||
        typeof internalTaskTimer.assertTaskStatusIdle !== "function")
      throw supportTaskStatusError("TASK_STATUS_TIME_UNVERIFIABLE");
    try {
      const proof = internalTaskTimer.assertTaskStatusIdle({ erpSite, erpUser: ctx.erpUser },
        { taskId: scope.taskId, projectId: scope.projectId, company: scope.company });
      if (proof?.then) { Promise.resolve(proof).catch(() => {}); throw supportTaskStatusError("TASK_STATUS_TIME_UNVERIFIABLE"); }
      if (proof?.verified !== true || proof.complete !== true || proof.erpSite !== erpSite ||
          proof.taskId !== scope.taskId || proof.projectId !== scope.projectId || proof.company !== scope.company ||
          proof.noUnresolvedTime !== true || !statusId(proof.ledgerId) || !statusId(proof.writerId))
        throw supportTaskStatusError("TASK_STATUS_TIME_UNVERIFIABLE");
      return proof;
    } catch (error) {
      throw supportTaskStatusError(error?.code === "TASK_STATUS_TIME_PENDING" || error?.code === "TASK_STATUS_TIME_ACTIVE"
        ? "TASK_STATUS_TIME_ACTIVE" : "TASK_STATUS_TIME_UNVERIFIABLE");
    }
  };
  const statusChoice = (scope, metadata, status) => {
    if (!metadata.options.includes(status) || metadata.readOnly) throw supportTaskStatusError("TASK_STATUS_OPTION_UNAVAILABLE");
    if (scope.isTemplate && status !== "Template" || !scope.isTemplate && status === "Template")
      throw supportTaskStatusError("TASK_STATUS_TEMPLATE_POLICY");
  };
  const statusProvenance = (ctx, scope, intent, requestId, assignments, principal = null) => {
    if (!mintDevMutation) throw supportTaskStatusError("TASK_STATUS_NOT_ENABLED");
    const body = { status: intent.status, modified: intent.expectedModified };
    const path = "/api/resource/Task/" + encodeURIComponent(scope.taskId);
    const provenance = mintDevMutation({ operation: "TASK_STATUS_UPDATE", actorUserId: ctx.erpUser,
      company: scope.company, projectIds: [scope.projectId], taskRefs: [{ taskId: scope.taskId, projectId: scope.projectId }],
      targetUserIds: [ctx.erpUser], relatedUserIds: [...new Set(assignments.map(row => row.allocated_to))],
      requestId, method: "PUT", path, statusIntent: { ...intent }, nativePrincipalUserId: principal?.erpUser || null, body });
    return { body, path, provenance };
  };
  const statusAdmission = prepared => {
    try { admitNativeMutation("PUT", prepared.path, prepared.body, prepared.provenance); }
    catch { throw supportTaskStatusError("TASK_STATUS_NOT_ENABLED"); }
  };
  const prepareStatusChange = async (ctx, op) => {
    const scope = await statusTaskScope(ctx, op.taskId);
    if (scope.projectId !== op.projectId || scope.company !== op.company)
      throw supportTaskStatusError("TASK_STATUS_SCOPE_CHANGED");
    if (scope.status !== op.intent.expectedStatus || scope.modified !== op.intent.expectedModified)
      throw supportTaskStatusError("TASK_STATUS_VERSION_CONFLICT");
    const metadata = await readInstalledTaskStatus();
    statusChoice(scope, metadata, op.intent.status);
    if (statusClosesAssignments(op.intent.status)) assertStatusTimeIdle(ctx, scope);
    const assignments = await statusAssignments(op.taskId);
    const actor = await statusActor(ctx);
    if (!actor.isSupportAdmin && !assignments.some(row => row.allocated_to === actor.erpUser))
      throw supportTaskStatusError("TASK_STATUS_ACCESS_DENIED");
    const prepared = statusProvenance(ctx, scope, op.intent, op.requestId, assignments);
    statusAdmission(prepared);
    return { scope, metadata, assignments };
  };
  const getTaskStatusOptions = async (request, taskId) => {
    const ctx = await statusContext(request);
    // General Task authorization precedes any Admin orphan reconciliation.
    await statusTaskScope(ctx, taskId);
    const blocker = await taskStatusWorkflow.reconcileTaskBlocker(ctx, taskId);
    const scope = await statusTaskScope(ctx, taskId), metadata = await readInstalledTaskStatus();
    const unavailableOptions = [];
    for (const status of metadata.options) {
      try {
        statusChoice(scope, metadata, status);
        if (statusClosesAssignments(status)) assertStatusTimeIdle(ctx, scope);
      } catch (error) {
        const code = Object.hasOwn(SUPPORT_TASK_STATUS_ERRORS, error?.code) ? error.code : "TASK_STATUS_OPTIONS_UNAVAILABLE";
        unavailableOptions.push({ status, code, reason: SUPPORT_TASK_STATUS_ERRORS[code].message });
      }
    }
    let code = blocker?.code || null;
    if (!code) {
      const target = metadata.options.find(status => status !== scope.status &&
        !unavailableOptions.some(item => item.status === status));
      if (!target) code = unavailableOptions[0]?.code || "TASK_STATUS_OPTION_UNAVAILABLE";
      else {
        try {
          const assignments = await statusAssignments(taskId);
          const prepared = statusProvenance(ctx, scope, { status: target, expectedStatus: scope.status,
            expectedModified: scope.modified }, "00000000-0000-4000-8000-000000000001", assignments);
          statusAdmission(prepared);
        } catch { code = "TASK_STATUS_NOT_ENABLED"; }
      }
    }
    const actor = await statusActor(ctx);
    const fresh = await statusTaskScope(ctx, taskId);
    if (fresh.projectId !== scope.projectId || fresh.company !== scope.company ||
        fresh.status !== scope.status || fresh.modified !== scope.modified)
      throw supportTaskStatusError("TASK_STATUS_VERSION_CONFLICT");
    return { erpSite, erpUser: actor.erpUser, task: { taskId, projectId: scope.projectId, company: scope.company,
      status: scope.status, modified: scope.modified }, options: metadata.options, schemaRevision: metadata.schemaRevision,
      canChange: code === null, unavailableOptions, ...(code ? { code, reason: SUPPORT_TASK_STATUS_ERRORS[code].message } : {}),
      ...(blocker?.blockingRequestId ? { blockingRequestId: blocker.blockingRequestId } : {}) };
  };
  const changeTaskStatus = async (request, taskId, body) => taskStatusWorkflow.change(await statusContext(request), taskId, body);
  const getTaskStatusRequest = async (request, requestId) => taskStatusWorkflow.get(await statusContext(request), requestId);
  const listTaskStatusRequests = async (request, options) => taskStatusWorkflow.list(await statusContext(request), options);

  const readInstalledNativeTimeSchema = async () => {
    // Independent metadata reads share no mutable state; preserve the complete
    // beginning/end schema verification while avoiding six network round trips.
    const names = ["user", "employee", "company"];
    const [settingsResult, detailResult, setters, parentResult, custom, identitySetters] = await Promise.all([
      erpRequest("GET", "/api/resource/System%20Settings/System%20Settings"),
      erpRequest("GET", "/api/resource/DocType/Timesheet%20Detail"),
      strictOptionRows("Property Setter", ["name", "doc_type", "field_name", "property", "value"],
        [["doc_type", "=", "Timesheet Detail"], ["field_name", "=", "hours"], ["property", "=", "precision"]]),
      erpRequest("GET", "/api/resource/DocType/Timesheet"),
      strictOptionRows("Custom Field", ["name", "dt", "fieldname", "fieldtype", "options", "reqd",
        "mandatory_depends_on", "read_only", "fetch_from", "default", "hidden"],
        [["dt", "=", "Timesheet"], ["fieldname", "in", names]]),
      strictOptionRows("Property Setter", ["name", "doc_type", "field_name", "property", "value", "property_type"],
        [["doc_type", "=", "Timesheet"], ["field_name", "in", names]]),
    ]);
    const settings = settingsResult.data, detail = detailResult.data, parent = parentResult.data;
    const hours = detail?.fields?.find(field => field.fieldname === "hours");
    const from = detail?.fields?.find(field => field.fieldname === "from_time");
    const to = detail?.fields?.find(field => field.fieldname === "to_time");
    if (!settings?.time_zone || hours?.fieldtype !== "Float" || from?.fieldtype !== "Datetime" || to?.fieldtype !== "Datetime") {
      throw applicationError("Installed native time schema could not be verified.", 503);
    }
    if (setters.length > 1) throw applicationError("Native time precision is ambiguous.", 503);
    const raw = setters[0]?.value || hours.precision || settings.float_precision;
    if (typeof raw !== "string" && typeof raw !== "number") throw applicationError("Native hour precision is unavailable.", 503);
    const hoursPrecision = Number(raw);
    if (!Number.isInteger(hoursPrecision) || hoursPrecision < 0 || hoursPrecision > 9) throw applicationError("Native hour precision is invalid.", 503);
    try { new Intl.DateTimeFormat("en", { timeZone: settings.time_zone }).format(new Date()); }
    catch { throw applicationError("Native ERP timezone is invalid.", 503); }

    if (parent?.name !== "Timesheet" || !Array.isArray(parent.fields)) {
      throw applicationError("Native Timesheet identity metadata is unavailable.", 503);
    }
    const effective = {};
    for (const name of names) {
      const candidates = [...parent.fields.filter(field => field.fieldname === name), ...custom.filter(field => field.fieldname === name)];
      if (candidates.length !== 1) throw applicationError("Native Timesheet identity fields are missing or ambiguous.", 503);
      const field = candidates[0];
      effective[name] = Object.fromEntries(["fieldname", "fieldtype", "options", "reqd", "mandatory_depends_on", "read_only",
        "fetch_from", "default", "hidden"].map(key => [key, field[key] ?? null]));
    }
    const applied = new Set();
    for (const setter of identitySetters) {
      if (setter.doc_type !== "Timesheet" || !names.includes(setter.field_name) || typeof setter.property !== "string") {
        throw applicationError("Native identity property scope could not be verified.", 503);
      }
      const key = setter.field_name + ":" + setter.property;
      if (applied.has(key)) throw applicationError("Native identity property overrides are ambiguous.", 503);
      applied.add(key);
      effective[setter.field_name][setter.property] = setter.value;
    }
    const bool = (value, label) => {
      if ([null, undefined, "", 0, "0", false].includes(value)) return false;
      if ([1, "1", true].includes(value)) return true;
      throw applicationError("Native " + label + " metadata is invalid.", 503);
    };
    if (effective.user.fieldtype !== "Link" || effective.user.options !== "User" ||
        effective.employee.fieldtype !== "Link" || effective.employee.options !== "Employee" ||
        effective.company.fieldtype !== "Link" || effective.company.options !== "Company" ||
        effective.employee.mandatory_depends_on || effective.user.fetch_from || effective.user.default) {
      throw applicationError("Installed native User/Employee ownership behavior needs review.", 503);
    }
    const identity = normalizeSupportTimeIdentityPolicy({ version: 1,
      revision: "native-time-identity-v1:" + createHash("sha256").update(JSON.stringify({
        fields: effective, propertySetters: identitySetters, customFields: custom })).digest("hex"),
      doctype: "Timesheet", userField: "user", userFieldType: effective.user.fieldtype, userOptions: effective.user.options,
      userReadOnly: bool(effective.user.read_only, "User read-only"), employeeField: "employee",
      employeeFieldType: effective.employee.fieldtype, employeeOptions: effective.employee.options,
      employeeRequired: bool(effective.employee.reqd, "Employee required"), companyField: "company",
      companyFieldType: effective.company.fieldtype, companyOptions: effective.company.options });
    return { verified: true, reviewed: true, erpSite, timeZone: settings.time_zone, hoursPrecision, identity,
      // Preserve the pre-existing time-format revision used by frozen SaveIntents.
      // Effective identity metadata has a separate immutable revision above.
      revision: "native-time-v1:" + createHash("sha256").update(JSON.stringify([erpSite, settings.time_zone,
        hoursPrecision, hours.fieldtype, from.fieldtype, to.fieldtype])).digest("hex") };
  };
  const exactNativeEmployees = async erpUser => {
    const employees = await strictOptionRows("Employee", ["name", "user_id", "company", "status"], [["user_id", "=", erpUser]]);
    if (employees.some(row => row.user_id !== erpUser || typeof row.company !== "string" || !row.company)) {
      throw applicationError("Native Employee ownership lookup is incomplete or inconsistent.", 503);
    }
    return employees;
  };
  const authorizeOwnTime = async scope => {
    const current = await validateMappedUser(scope.erpUser);
    requireCapability(current, "staff:tasks:read");
    const [employees, nativeSchema] = await Promise.all([
      exactNativeEmployees(current.erpUser), readInstalledNativeTimeSchema(),
    ]);
    const fresh = await validateMappedUser(scope.erpUser);
    requireCapability(fresh, "staff:tasks:read");
    return { verified: true, complete: true, erpSite, erpUser: current.erpUser, employees, nativeSchema };
  };
  const nativeOwnTime = createSupportOwnTimeReader({ erpSite, providers: {
    authorize: authorizeOwnTime,
    beginReadContext: beginTimeReadContext,
    releaseReadContext: releaseTimeReadContext,
    legacyReadEnabled: legacyTimeRead !== null,
    readOwnershipCoverage: (scope, options) => nativeOwnershipCoverage(scope, options),
    listTimesheetsPage: async (scope, options) => {
      if (options.legacyUser !== undefined) {
        if (!legacyTimeRead || options.legacyUser !== scope.erpUser || scope.erpSite !== erpSite ||
            options.user !== undefined || options.employee !== undefined) {
          throw applicationError("Exact authorized original-ledger own-time scope is required.", 403);
        }
        const actor = await validateMappedUser(scope.erpUser);
        requireCapability(actor, "staff:tasks:read");
        const query = { ...options, userIds: [actor.erpUser], taskIds: options.taskIds || scope.taskIds };
        return legacyTimeRead.list(query, { readVerifiedDocument: id => reusableLegacyReadDocument(scope, query, id) });
      }
      const byUser = typeof options.user === "string", byEmployee = typeof options.employee === "string";
      if (byUser === byEmployee || byUser && options.user !== scope.erpUser) {
        throw applicationError("Exact native own-time query scope is required.", 403);
      }
      return { rows: await catalogPage("Timesheet", { fields: ["name", "user", "employee", "company", "docstatus"],
        filters: [[byUser ? "user" : "employee", "=", byUser ? options.user : options.employee], ["docstatus", "in", options.docstatuses]],
        orderBy: options.orderBy, start: options.offset, limit: options.limit }) };
    },
    readTimesheet: async (_scope, id) => readTimeDocumentForReports(id),
    readTimesheets: async (scope, ids) => readTimeDocumentsForReports(ids, scope),
  } });
  const internalProjectRows = async (session, catalog) => {
    if (!session.isSupportAdmin) return supportAssignmentRowsActionable(catalog)
      ? catalog.projects.filter(project => project.canCreate).map(project => ({
        id: project.id, name: project.name, company: project.company })) : [];
    const rows = await strictOptionRows("Project",
      ["name", "project_name", "company", "status", "is_active"], [["is_active", "=", "Yes"]]);
    return rows.filter(project => project.is_active === "Yes" &&
      typeof project.company === "string" && project.company &&
      !/^(completed|closed|cancelled|canceled|hold|on hold|on-hold)$/i.test(project.status || ""))
      .map(project => ({ id: project.name, name: project.project_name || project.name, company: project.company }));
  };
  const getInternalTaskOptions = async request => {
    const session = await internalSession(request);
    const catalog = await personalCatalog(session);
    const projects = await internalProjectRows(session, catalog);
    const scopedApplications = applications.listApplications().filter(application =>
      projects.some(project => project.company === application.company &&
        application.projectIds.includes(project.id)));
    const allowedProjectIds = new Set(scopedApplications.flatMap(application => application.projectIds));
    const assignees = session.isSupportAdmin ? await applicationOwners(request)
      : [{ erpUser: session.erpUser, fullName: session.fullName }];
    const current = await internalSession(request);
    if (current.erpUser !== session.erpUser || current.isSupportAdmin !== session.isSupportAdmin) {
      throw applicationError("Support permissions changed. Refresh before continuing.", 409);
    }
    const availableProjects = projects.filter(project => allowedProjectIds.has(project.id) &&
      (!internalWritesEnabled() || supportAssignmentProjectIds(assignmentContract).includes(project.id)));
    const creationAvailable = internalWritesEnabled() && availableProjects.length > 0 && assignees.length > 0;
    return { ...identityPayload(current), catalog, projects: availableProjects,
      applications: scopedApplications, assignees, creationAvailable,
      unavailableReason: !internalWritesEnabled()
        ? "Internal task creation is currently unavailable. Contact your Support Admin."
        : !availableProjects.length ? "An active application in an allowed ERP project is required."
        : !assignees.length ? "No eligible Assignee could be verified." : "",
      timerAvailable: timerAvailable(),
      ...(externalTimeTracking() ? { externalTimeTracking: externalTimeTracking() } : {}),
      timerUnavailableReason: timerAvailable() ? "" : externalTimeTracking()
        ? "Create the task here, then select the same ERP task in DevPulse to record time."
        : "Time tracking is not available yet. You can create the task without starting a timer." };
  };
  const checkedInternalApplication = (payload, company) => {
    const selected = applications.getApplication(payload.applicationId);
    if (!selected || selected.isSystem || selected.state !== "ACTIVE" ||
        !selected.projectIds.includes(payload.projectId) ||
        (company !== undefined && selected.company !== company)) {
      throw applicationError("Select an active application mapped to this ERP Project.", 409);
    }
    return selected;
  };
  const validateInternalTarget = async (ctx, payload, stage) => {
    const session = await internalIdentity(ctx);
    if (stage.stage !== "status") requireInternalWriteScope(payload);
    if (payload.assignee !== session.erpUser) requireCapability(session, "admin:manage");
    if (stage.stage === "status") {
      const existing = applications.getApplication(payload.applicationId);
      if (!existing) throw applicationError("Recorded application requires review.", 409);
      return { company: existing.company };
    }
    const selected = checkedInternalApplication(payload);
    const [project] = await verifyApplicationProjects(selected.company, [payload.projectId]);
    if (/^(completed|closed|cancelled|canceled|hold|on hold|on-hold)$/i.test(project.status || "")) {
      throw applicationError("New internal work is unavailable in this project's current state.", 409);
    }
    if (!session.isSupportAdmin) {
      const catalog = await personalCatalog(session);
      if (!supportAssignmentRowsActionable(catalog) ||
          !catalog.projects.some(row => row.id === payload.projectId && row.canCreate)) {
        throw applicationError("This ERP Project is not currently assigned to your user.", 403);
      }
    }
    if (stage.taskId) {
      const task = (await erpRequest("GET", "/api/resource/Task/" + encodeURIComponent(stage.taskId))).data;
      if (!task || task.name !== stage.taskId || task.project !== payload.projectId ||
          task.subject !== payload.subject) {
        throw applicationError("The created Task requires scope reconciliation before continuing.", 409);
      }
      if (stage.stage !== "status" && /^(completed|closed|cancelled|canceled|hold|on hold|on-hold|pending review)$/i.test(task.status || "")) {
        throw applicationError("The created Task is not currently eligible for this action.", 409);
      }
    }
    await verifiedApplicationOwner(payload.assignee, ctx.request);
    const current = await internalIdentity(ctx);
    if (payload.assignee !== current.erpUser) requireCapability(current, "admin:manage");
    checkedInternalApplication(payload, selected.company);
    return { company: selected.company };
  };
  db.exec("CREATE TABLE IF NOT EXISTS support_internal_assignment_attempts (erp_site TEXT NOT NULL, erp_user TEXT NOT NULL, request_id TEXT NOT NULL, erp_task_id TEXT NOT NULL, assignee TEXT NOT NULL, guarded_at TEXT NOT NULL, dispatched INTEGER NOT NULL CHECK(dispatched IN (0,1)), confirmed_at TEXT, PRIMARY KEY(erp_site,erp_user,request_id))");
  const nativeAssignmentProof = async (taskId, assignee) => {
    const rows = await strictOptionRows("ToDo",
      ["name", "reference_type", "reference_name", "allocated_to", "status"],
      [["reference_type", "=", "Task"], ["reference_name", "=", taskId],
        ["allocated_to", "=", assignee], ["status", "=", "Open"]]);
    return rows.some(row => row.reference_type === "Task" && row.reference_name === taskId &&
      row.allocated_to === assignee && row.status === "Open");
  };

  const authorizeTime = async request => {
    const current = await requireSession(request);
    requireCapability(current, "staff:time:record");
    return current;
  };
  const timeIdentity = async scope => {
    if (scope.erpSite !== erpSite || !scope.request) throw applicationError("Timer identity is unavailable.", 403);
    const current = await authorizeTime(scope.request);
    if (current.erpUser !== scope.erpUser) throw applicationError("Timer identity changed.", 403);
    return current;
  };
  const requireRecordedAssignmentBoundary = async (current, taskId, original, cutoff, sessionId = null) => {
    const denied = () => Object.assign(applicationError(
      "The original native assignment is no longer current. Reviewed assignment history or the recorded timer cutoff is required; elapsed time was retained.", 409),
      { code: "HISTORICAL_ASSIGNMENT_BOUNDARY_REQUIRED" });
    if (!original?.name || original.reference_type !== "Task" || original.reference_name !== taskId ||
        original.allocated_to !== current.erpUser || original.status !== "Open") throw denied();
    const rows = await strictOptionRows("ToDo", ["name", "reference_type", "reference_name", "allocated_to", "status"],
      [["reference_type", "=", "Task"], ["reference_name", "=", taskId], ["allocated_to", "=", current.erpUser], ["status", "=", "Open"]]);
    if (rows.length === 1 && rows[0].name === original.name && rows[0].reference_type === "Task" &&
        rows[0].reference_name === taskId && rows[0].allocated_to === current.erpUser && rows[0].status === "Open") return;
    if (cutoff?.verified === true && cutoff.complete === true && cutoff.erpSite === erpSite &&
        cutoff.erpUser === current.erpUser && cutoff.taskId === taskId &&
        typeof cutoff.sessionId === "string" && cutoff.sessionId && (!sessionId || cutoff.sessionId === sessionId) &&
        typeof cutoff.receiptId === "string" && cutoff.receiptId && typeof cutoff.ledgerId === "string" && cutoff.ledgerId &&
        typeof cutoff.requestId === "string" && cutoff.requestId && Array.isArray(cutoff.nativeToDoIds) &&
        cutoff.nativeToDoIds.includes(original.name) && Number.isSafeInteger(cutoff.boundaryMs) &&
        Number.isSafeInteger(cutoff.intervalEndMs) && cutoff.intervalEndMs <= cutoff.boundaryMs) return;
    throw denied();
  };
  const validateTime = async (scope, options) => {
    const current = await timeIdentity(scope);
    const base = { verified: true, erpSite, erpUser: current.erpUser };
    if (!["start", "resume", "save", "manual", "reconcile"].includes(options.stage) ||
        (options.stage === "reconcile" && !options.taskId)) return base;
    const taskId = options.taskId || options.binding?.task_id;
    const taskStatusGuard = ["start", "resume", "manual"].includes(options.stage)
      ? taskStatusWorkflow.captureTimeGuard(taskId) : null;
    const task = (await erpRequest("GET", "/api/resource/Task/" + encodeURIComponent(exactIdentifier(taskId, "ERP Task ID")))).data;
    if (!task || task.name !== taskId) throw applicationError("The timed Task could not be verified.", 503);
    const project = (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(task.project))).data;
    if (!project || project.name !== task.project || !project.company) throw applicationError("The timed Project and Company could not be verified.", 503);
    const employees = await exactNativeEmployees(current.erpUser);
    if (employees.length > 1 || employees.some(row => row.status !== "Active" || row.company !== project.company)) {
      throw applicationError("Existing Employee mapping must be active, unique and match this exact Project Company.", 422);
    }
    const nativeSchema = await readInstalledNativeTimeSchema();
    const employee = employees[0] || null;
    const ownerProof = { ...base, company: project.company, employee,
      employeeLookup: { verified: true, complete: true, matches: employees } };
    const timeOwner = resolveSupportTimeIdentity(scope, ownerProof, nativeSchema);
    if (options.stage === "save" && options.binding) {
      const b = options.binding;
      if (!b || b.erp_user !== current.erpUser || b.erp_site !== erpSite || b.task_id !== task.name ||
          b.project_id !== task.project || b.company !== project.company || (b.employee || null) !== timeOwner.employee) {
        throw applicationError("Frozen timer attribution requires reconciliation; elapsed time was retained.", 409);
      }
      let originalAssignment = null;
      try { originalAssignment = JSON.parse(b.assignment_json); } catch { /* Missing immutable proof fails closed below. */ }
      await requireRecordedAssignmentBoundary(current, taskId, originalAssignment, options.assignmentCutoff, b.session_id);
      await timeIdentity(scope);
      return { ...ownerProof, projectId: task.project };
    }
    if (["save", "reconcile", "manual"].includes(options.stage)) {
      const app = applications.getApplication(options.applicationId);
      if (!app || app.isSystem || app.company !== project.company || task.project !== options.projectId) {
        throw applicationError("Historical Task, Project and application attribution requires review.", 409);
      }
      if (options.stage === "save") {
        await requireRecordedAssignmentBoundary(current, taskId, options.originalAssignment, options.assignmentCutoff, options.sessionId);
      }
      let history = null;
      if (options.stage === "manual") {
        if (historicalAssignments?.reviewed !== true || typeof historicalAssignments.read !== "function") {
          throw applicationError("Verified historical assignment evidence is required for manual time.", 409);
        }
        history = await historicalAssignments.read({ erpSite, erpUser: current.erpUser, taskId,
          projectId: task.project, company: project.company, fromMs: options.fromMs, toMs: options.toMs });
      }
      await timeIdentity(scope);
      if (options.stage === "manual" && (!applications.getPrimary(taskId) || history?.mode === "NATIVE_REVISION")) {
        applications.ensureTimeApplication({ erpTaskId: taskId, origin: workItems.get(taskId)?.origin || "ERP_IMPORT",
          company: project.company, projectId: task.project }, {
          actor: current.erpUser, reason: "Verified manual time selected this Task's sole eligible application",
          expectedApplicationId: options.applicationId,
        });
        assignmentCatalog.invalidate();
      }
      return { ...ownerProof, taskId, projectId: task.project, ...(taskStatusGuard ? { taskStatusGuard } : {}),
        application: { applicationId: app.id, name: app.name, code: app.code, category: app.category, revision: app.revision },
        ...(history ? { historicalAssignment: history } : {}) };
    }
    if (project.is_active !== "Yes" || /^(completed|closed|cancelled|canceled|hold|on hold|on-hold)$/i.test(project.status || "") ||
        /^(completed|closed|cancelled|canceled|hold|on hold|on-hold|pending review)$/i.test(task.status || "")) {
      throw applicationError("This Task or Project is not eligible to start time.", 409);
    }
    const workItem = workItems.get(taskId);
    const ticketId = workItem?.origin === "CLIENT_TICKET" && workItem.originatingSupportTicket;
    const ticket = ticketId ? db.prepare("SELECT approval_state FROM support_client_tickets WHERE erp_site=? AND ticket_id=? AND erp_task_id=?")
      .get(erpSite, ticketId, taskId) : null;
    if ((ticketId && ticket?.approval_state !== "APPROVED") || assignmentWorkflow?.isTaskPending(taskId)) {
      throw applicationError("Approval or reassignment is pending; this Task cannot start time.", 409);
    }
    const rows = await strictOptionRows("ToDo", ["name", "reference_type", "reference_name", "allocated_to", "status"],
      [["reference_type", "=", "Task"], ["reference_name", "=", taskId], ["allocated_to", "=", current.erpUser], ["status", "=", "Open"]]);
    const own = rows.filter(row => row.reference_type === "Task" && row.reference_name === taskId && row.allocated_to === current.erpUser && row.status === "Open");
    if (own.length !== 1) throw applicationError("Exactly one current native assignment is required to start this Task.", 403);
    const applicationScope = { erpTaskId: taskId, origin: workItem?.origin || "ERP_IMPORT",
      company: project.company, projectId: task.project };
    const primary = applications.getPrimary(taskId) ||
      (options.stage === "start" ? applications.resolveTimeApplication(applicationScope) : null);
    const app = primary ? applications.getApplication(primary.applicationId) : null;
    if (!app || app.isSystem || app.state !== "ACTIVE" || app.company !== project.company ||
        !app.projectIds.includes(task.project) || app.id !== options.applicationId || task.project !== options.projectId) {
      throw applicationError("An active primary application matching this Task's Company and Project is required.", 409);
    }
    await timeIdentity(scope);
    if (options.stage === "start") {
      applications.ensureTimeApplication(applicationScope, {
        actor: current.erpUser, reason: "Verified Start selected this Task's sole eligible application",
        expectedApplicationId: options.applicationId,
      });
      assignmentCatalog.invalidate();
    }
    return { ...ownerProof, taskId, projectId: task.project, approved: true,
      taskStatus: task.status, assignment: own[0], taskStatusGuard,
      application: { applicationId: app.id, name: app.name, code: app.code, category: app.category, revision: app.revision } };
  };
  const nativeOwnershipCoverage = async (scope, supplied, { includeOriginalUtc = false } = {}) => {
    const list = (value, label) => {
      if (!Array.isArray(value) || value.length > 10000) throw applicationError("Invalid ownership coverage " + label + ".", 422);
      const values = value.map(item => exactIdentifier(item, label));
      if (new Set(values).size !== values.length) throw applicationError("Duplicate ownership coverage identities.", 422);
      return [...values].sort();
    };
    const options = { userIds: list(supplied?.userIds, "User"), taskIds: list(supplied?.taskIds, "Task"),
      projectIds: list(supplied?.projectIds, "Project"), fromNativeDate: supplied?.fromNativeDate ?? null,
      toNativeDate: supplied?.toNativeDate ?? null };
    const readContext = timeReadContexts.get(scope);
    const initialReadContext = readContext && ++readContext.coverageReads === 1 && !includeOriginalUtc
      ? readContext : null;
    if (initialReadContext) initialReadContext.options = structuredClone(options);
    if (scope.erpSite !== erpSite || !options.userIds.length ||
        (options.fromNativeDate === null) !== (options.toNativeDate === null) ||
        options.fromNativeDate !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(options.fromNativeDate) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(options.toNativeDate) || options.toNativeDate < options.fromNativeDate)) {
      throw applicationError("Exact bounded native time ownership scope is required.", 422);
    }
    const authorize = async () => {
      if (scope.request) {
        const auth = await reportAuthorization(scope, { scope: options.userIds.some(id => id !== scope.erpUser) ? "TEAM" : "OWN" });
        if (options.userIds.some(id => !auth.allowedUsers.includes(id))) throw applicationError("Native time ownership is outside the authorized User scope.", 403);
      } else {
        const actor = await validateMappedUser(scope.erpUser);
        requireCapability(actor, "staff:tasks:read");
        if (options.userIds.length !== 1 || options.userIds[0] !== actor.erpUser) throw applicationError("Own-time ownership scope changed.", 403);
      }
    };
    await authorize();
    const coverageScope = { taskIds: options.taskIds, projectIds: options.projectIds,
      fromNativeDate: options.fromNativeDate, toNativeDate: options.toNativeDate };
    // An empty personal task list is an exact empty scope. Reports must provide
    // dates; never turn an uninspected global legacy corpus into a complete zero.
    if (!scope.request && !options.taskIds.length && !options.projectIds.length && options.fromNativeDate === null) {
      return { verified: true, complete: true, erpSite, userIds: options.userIds, unattributedCount: 0,
        revision: "ownership-empty:" + createHash("sha256").update(JSON.stringify(coverageScope)).digest("hex"), scope: coverageScope };
    }
    if (!options.taskIds.length && !options.projectIds.length && options.fromNativeDate === null) {
      throw Object.assign(applicationError("Native time ownership requires a bounded task, project or date scope.", 503), { code: "TIME_OWNERSHIP_INCOMPLETE" });
    }
    const fields = ["name", "user", "employee", "company", "docstatus"];
    const grouping = options.taskIds.length ? { field: "task", values: options.taskIds }
      : options.projectIds.length ? { field: "project", values: options.projectIds } : null;
    const parents = new Map(), parentIdentity = row => JSON.stringify([row.name, row.user || null, row.employee || null, row.company, Number(row.docstatus)]);
    const collect = async filters => {
      const rows = await strictOptionRows("Timesheet", fields, filters, { distinct: true });
      for (const row of rows) {
        if (![0, 1].includes(Number(row.docstatus))) throw applicationError("Native ownership parent query returned an invalid lifecycle.", 503);
        if (parents.has(row.name) && parentIdentity(parents.get(row.name)) !== parentIdentity(row)) {
          throw applicationError("Native ownership parent identity changed between scope pages.", 503);
        }
        parents.set(row.name, row);
      }
    };
    if (grouping) {
      for (let offset = 0; offset < grouping.values.length; offset += 40) {
        await collect([["docstatus", "in", [0, 1]], ["Timesheet Detail", grouping.field, "in", grouping.values.slice(offset, offset + 40)]]);
      }
    } else {
      // No direct child-resource read is assumed: installed permissions may deny
      // Timesheet Detail. Read the permission-checked parent list and full parents.
      // Do not use a date predicate here that could hide legacy rows with missing
      // endpoints. The bounded period is checked against every full native row.
      await collect([["docstatus", "in", [0, 1]]]);
    }
    const linkedEmployees = new Map(), projects = new Map(), unresolved = new Set(), observations = [];
    const documents = legacyTimeRead ? await readPool([...parents.values()], row => readNativeDocument("Timesheet", row.name)) : null;
    const documentMap = new Map(documents?.filter(Boolean).map(doc => [doc.name, doc]) || []);
    if (legacyTimeRead) {
      const relevant = doc => !doc.user && !doc.employee && Array.isArray(doc.time_logs) && doc.time_logs.some(row =>
        (!options.taskIds.length || options.taskIds.includes(row.task)) &&
        (!options.projectIds.length || options.projectIds.includes(row.project)) &&
        (includeOriginalUtc || options.fromNativeDate === null || typeof row.from_time !== "string" || typeof row.to_time !== "string" ||
          row.from_time <= options.toNativeDate + " 23:59:59.999999" && row.to_time >= options.fromNativeDate + " 00:00:00"));
      const proven = await legacyTimeRead.readMany(documents.filter(doc => doc && relevant(doc)));
      for (const doc of proven) if (doc) documentMap.set(doc.name, doc);
    }
    const originalUtcCoverage = includeOriginalUtc ? [...documentMap.values()]
      .filter(doc => doc.legacyOwnership && options.userIds.includes(doc.legacyOwnership.user))
      .map(doc => [doc.name, doc.legacyOwnership.sourceId, doc.legacyOwnership.revision])
      .sort((a,b) => a[0].localeCompare(b[0])) : [];
    for (const metadata of parents.values()) {
      const doc = documents ? documentMap.get(metadata.name) : await readNativeDocument("Timesheet", metadata.name);
      if (!doc || parentIdentity(doc) !== parentIdentity(metadata) || !Array.isArray(doc.time_logs)) {
        throw applicationError("Native time ownership parent changed during the read.", 503);
      }
      const nativeUser = doc.user == null || doc.user === "" ? null : exactIdentifier(doc.user, "native Timesheet User");
      const employeeId = doc.employee == null || doc.employee === "" ? null : exactIdentifier(doc.employee, "native Timesheet Employee");
      let owner = nativeUser, employee = null, identityUnresolved = false;
      if (employeeId) {
        if (!linkedEmployees.has(employeeId)) {
          try { linkedEmployees.set(employeeId, (await erpRequest("GET", "/api/resource/Employee/" + encodeURIComponent(employeeId))).data); }
          catch (error) { if (error.status === 404) linkedEmployees.set(employeeId, null); else throw error; }
        }
        employee = linkedEmployees.get(employeeId);
        if (!employee || employee.name !== employeeId || !employee.user_id || employee.company !== doc.company ||
            nativeUser && employee.user_id !== nativeUser) identityUnresolved = true;
        else owner = exactIdentifier(employee.user_id, "native linked User");
      }
      if (!nativeUser && !employeeId && isVerifiedDevPulseLegacyReadProof(doc.legacyOwnership, doc,
        { erpSite, users: [doc.legacyOwnership?.user] })) owner = doc.legacyOwnership.user;
      if (!owner || typeof doc.company !== "string" || !doc.company) identityUnresolved = true;
      // A fully resolved foreign owner is outside this exact report/overlap
      // scope. Do not inspect its inaccessible Project or infer its time.
      // Blank/conflicting identity remains unresolved and must still be checked.
      if (!identityUnresolved && !options.userIds.includes(owner)) {
        observations.push(["excluded-owner:" + doc.name, owner, employeeId, doc.company,
          Number(doc.docstatus), doc.modified || null, "KNOWN_FOREIGN_OWNER"]);
        continue;
      }
      const childIds = new Set();
      let scopedRows = 0;
      for (const row of doc.time_logs) {
        const detailId = exactIdentifier(row.name, "native time detail");
        if (childIds.has(detailId)) throw applicationError("Duplicate native ownership detail identity.", 503);
        childIds.add(detailId);
        if (options.projectIds.length && !options.projectIds.includes(row.project)) continue;
        if (options.taskIds.length && !options.taskIds.includes(row.task)) continue;
        const nativeDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value);
        const malformedInterval = !nativeDate(row.from_time) || !nativeDate(row.to_time) || row.to_time <= row.from_time;
        if (!malformedInterval && options.fromNativeDate !== null &&
            (row.from_time > options.toNativeDate + " 23:59:59.999999" || row.to_time < options.fromNativeDate + " 00:00:00")) continue;
        scopedRows++;
        // The native parent Company must agree with the actual timed Project.
        // A User field alone does not supply a Company or historical attribution.
        let project = null;
        if (row.project) {
          if (!projects.has(row.project)) {
            try { projects.set(row.project, (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(exactIdentifier(row.project, "native timed Project")))).data); }
            catch (error) { if (error.status === 404) projects.set(row.project, null); else throw error; }
          }
          project = projects.get(row.project);
        }
        if (identityUnresolved || malformedInterval || !project || project.name !== row.project || project.company !== doc.company ||
            row.hours == null || row.hours === "" || !Number.isFinite(Number(row.hours)) || Number(row.hours) < 0) unresolved.add(doc.name);
        observations.push([detailId, doc.name, row.task || null, row.project || null, row.from_time || null, row.to_time || null,
          Number(row.hours), nativeUser, employeeId, doc.company || null, Number(doc.docstatus), doc.modified || null,
          employee?.user_id || null, employee?.company || null, project?.company || null, unresolved.has(doc.name),
          doc.legacyOwnership?.revision || null, doc.legacyOwnership?.sourceId || null, owner]);
      }
      if (grouping && !scopedRows && doc.time_logs.length === 0) throw applicationError("Native scoped Timesheet has no verifiable details.", 503);
      if (scopedRows && !unresolved.has(doc.name)) rememberTimeReadDocument(initialReadContext, doc);
    }
    await authorize();
    if (initialReadContext && unresolved.size === 0 && !initialReadContext.disabled) initialReadContext.ready = true;
    return { verified: true, complete: unresolved.size === 0, erpSite, userIds: options.userIds,
      unattributedCount: unresolved.size, revision: "native-ownership-v1:" + createHash("sha256")
        .update(JSON.stringify({ scope: coverageScope, observations: observations.sort((a, b) => a[0].localeCompare(b[0])),
          originalUtcCoverage })).digest("hex"),
      scope: coverageScope };
  };
  const nativeTimeProviders = {
      validate: validateTime,
      captureTaskStatusGuard: taskId => taskStatusWorkflow.captureTimeGuard(taskId),
      assertTaskStatusGuard: (taskId, guard) => taskStatusWorkflow.assertTimeGuard(taskId, guard),
      authorizeAssignmentFreeze: async (ctx, boundary) => {
        const actor = await assignmentActor(ctx);
        if (boundary.erpSite !== erpSite || boundary.actor !== actor.erpUser ||
            !Array.isArray(boundary.toDoIds) || !boundary.toDoIds.length ||
            new Set(boundary.toDoIds).size !== boundary.toDoIds.length) {
          throw applicationError("The reassignment timer boundary could not be verified.", 409);
        }
        const taskId = exactIdentifier(boundary.taskId, "ERP Task ID");
        const previousAssignee = exactIdentifier(boundary.previousAssignee, "previous assignee");
        const task = await getAccessibleTask(actor, taskId);
        if (!assignmentNativeReady() || !supportAssignmentProjectIds(assignmentContract).includes(task.project)) {
          throw applicationError("The timer cutoff is outside the reviewed DEV assignment scope.", 503);
        }
        const native = await readNativeAssignments(ctx, { taskId, stage: "freeze-time" });
        const toDoIds = native.assignments.filter(row => row.allocated_to === previousAssignee).map(row => row.name).sort();
        if (boundary.replay !== true && JSON.stringify(toDoIds) !== JSON.stringify([...boundary.toDoIds].sort())) {
          throw applicationError("Native assignment changed before its timer cutoff; audit reconciliation is required.", 409);
        }
        const fresh = await assignmentActor(ctx);
        return { verified: true, complete: true, erpSite, erpUser: fresh.erpUser, isAdmin: true,
          taskId, projectId: task.project, previousAssignee, toDoIds: boundary.replay === true ? [...boundary.toDoIds] : toDoIds };
      },
      authorizeReport: (scope, filters) => reportAuthorization(scope, {
        scope: filters.userIds.some(user => user !== scope.erpUser) ? "TEAM" : "OWN", userIds: filters.userIds }),
      readNativeTimeSchema: async scope => {
        await timeIdentity(scope);
        const schema = await readInstalledNativeTimeSchema();
        await timeIdentity(scope);
        return schema;
      },
      listActivities: async scope => {
        await timeIdentity(scope);
        const activities = await strictOptionRows("Activity Type", ["name"], []);
        await timeIdentity(scope);
        return { complete: true, activities: activities.map(row => ({ name: row.name })) };
      },
      createTimesheet: async (scope, body, immutableIntent = null) => {
        const current = await timeIdentity(scope);
        if (body.docstatus !== 0 || body.doctype !== "Timesheet" || !Array.isArray(body.time_logs) || !body.time_logs.length ||
            body.time_logs.some(row => row.is_billable !== 0 || row.billable_hours !== 0)) {
          throw applicationError("Only Draft non-billable time may be written.", 422);
        }
        const legacy = (body.user == null || body.user === "") && immutableIntent?.legacyEmployeeIntent === true &&
          immutableIntent.originalErpUser === current.erpUser && immutableIntent.originalEmployee === body.employee &&
          typeof body.employee === "string" && body.employee && typeof immutableIntent.sessionId === "string" && immutableIntent.sessionId &&
          immutableIntent.intentHash === createHash("sha256").update(JSON.stringify(body)).digest("hex");
        if (body.user !== current.erpUser && !legacy) throw applicationError("Native Timesheet User must match the authenticated canonical User.", 403);
        const company = exactIdentifier(body.company, "native Timesheet Company"), employees = await exactNativeEmployees(current.erpUser);
        if (employees.length > 1 || employees.some(row => row.company !== company || row.status !== "Active")) {
          throw applicationError("Native Timesheet Employee must be unique, active and in the exact Company.", 422);
        }
        const employee = employees[0] || null, nativeSchema = await readInstalledNativeTimeSchema();
        const identity = resolveSupportTimeIdentity(scope, { verified: true, erpSite, erpUser: current.erpUser,
          company, employee, employeeLookup: { verified: true, complete: true, matches: employees } }, nativeSchema);
        if ((body.employee || null) !== identity.employee || legacy && !identity.employee) {
          throw applicationError("Frozen native Timesheet Employee attribution changed.", 409);
        }
        const checked = new Set();
        for (const line of body.time_logs) {
          const key = JSON.stringify([line.task, line.project]);
          if (checked.has(key)) continue;
          checked.add(key);
          const task = (await erpRequest("GET", "/api/resource/Task/" + encodeURIComponent(exactIdentifier(line.task, "timed Task")))).data;
          const project = (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(exactIdentifier(line.project, "timed Project")))).data;
          if (!task || task.name !== line.task || task.project !== line.project || !project || project.name !== line.project || project.company !== company) {
            throw applicationError("Native time Task, Project and Company changed before dispatch.", 409);
          }
        }
        await timeIdentity(scope);
        // ERPNext v16.16.0 Timesheet.validate does not rewrite user; installed
        // hooks may still differ. The sole writer must verify exact native User,
        // Company, Employee and every row after POST before acknowledging success.
        // Isolated DEV expiry/shutdown may occur during the awaited native
        // validation above. Recheck its real owner/admission immediately before
        // dispatch; this trusted callback never comes from the HTTP request body.
        // A trusted server-only proof is re-read after all awaited native
        // mapping checks, directly before the actual Timesheet POST.
        if (immutableIntent?.beforeNativeDispatch !== undefined) {
          if (typeof immutableIntent.beforeNativeDispatch !== "function") {
            throw applicationError("The final manual assignment revision proof is invalid.", 503);
          }
          await immutableIntent.beforeNativeDispatch();
        }
        if (immutableIntent?.assertDispatch !== undefined) {
          if (typeof immutableIntent.assertDispatch !== "function") throw applicationError("Native dispatch admission proof is invalid.", 503);
          immutableIntent.assertDispatch();
        }
        const provenance = mintDevMutation?.({ operation: "DRAFT_TIME_CREATE", actorUserId: current.erpUser,
          company, projectIds: [...new Set(body.time_logs.map(line => line.project))],
          taskRefs: [...new Map(body.time_logs.map(line => [line.task, { taskId: line.task, projectId: line.project }])).values()],
          targetUserIds: [current.erpUser], body }) || null;
        return (await erpRequest("POST", "/api/resource/Timesheet", body, {}, provenance)).data;
      },
      readTimesheet: async (scope, id) => {
        await timeIdentity(scope);
        const doc = (await erpRequest("GET", "/api/resource/Timesheet/" + encodeURIComponent(exactIdentifier(id, "Timesheet ID")))).data;
        await timeIdentity(scope);
        return doc;
      },
      historicalAssignmentsAvailable: historicalAssignments?.reviewed === true && typeof historicalAssignments.read === "function",
      ...(typeof historicalAssignments?.revalidate === "function" ? {
        revalidateManualAssignments: async (scope, proofs) => {
          await timeIdentity(scope);
          if (!Array.isArray(proofs) || !proofs.length) throw applicationError("Manual assignment proofs are missing.", 409);
          for (const proof of proofs) await historicalAssignments.revalidate(proof.assignment);
        },
      } : {}),
      readOverlaps: async (scope, interval) => {
        const current = await timeIdentity(scope), employees = await exactNativeEmployees(current.erpUser);
        if (employees.length > 1) throw applicationError("Native User-to-Employee overlap ownership is ambiguous.", 503);
        const schema = await readInstalledNativeTimeSchema();
        const coverage = await nativeOwnershipCoverage(scope, { userIds: [current.erpUser], taskIds: [], projectIds: [],
          fromNativeDate: formatNativeDateTime(interval.fromMs, schema.timeZone).slice(0, 10),
          toNativeDate: formatNativeDateTime(interval.toMs - 1, schema.timeZone).slice(0, 10) }, { includeOriginalUtc: true });
        if (!coverage.complete || coverage.unattributedCount !== 0) throw Object.assign(applicationError(
          "Legacy native time ownership in this interval requires reconciliation before overlap verification.", 503), { code: "TIME_OWNERSHIP_INCOMPLETE" });
        const queries = [["user", current.erpUser], ...employees.map(row => ["employee", row.name])], sheets = new Map();
        const identityOf = row => JSON.stringify([row.name, row.user || null, row.employee || null, row.company, Number(row.docstatus)]);
        for (const [field, value] of queries) {
          const rows = await strictOptionRows("Timesheet", ["name", "user", "employee", "company", "docstatus"],
            [[field, "=", value], ["docstatus", "in", [0, 1]]]);
          for (const row of rows) {
            if (row[field] !== value || ![0, 1].includes(Number(row.docstatus))) throw applicationError("Native overlap query escaped its ownership scope.", 503);
            if (sheets.has(row.name) && identityOf(sheets.get(row.name)) !== identityOf(row)) throw applicationError("Native overlap ownership changed between query paths.", 503);
            sheets.set(row.name, row);
          }
        }
        if (legacyTimeRead) {
          let finished = false, total = null; const seen = new Set();
          for (let offset = 0; offset < 20000; offset += 500) {
            const page = await legacyTimeRead.list({ userIds: [current.erpUser], taskIds: [], projectIds: [],
              // The source formats Dubai wall time while the installed ERP may
              // interpret native fields in another zone. Read the complete exact
              // original-user set, then intersect both proven UTC interpretations.
              fromNativeDate: null, toNativeDate: null,
              docstatuses: [0, 1], offset, limit: 500 });
            if (total !== null && total !== page.total) throw applicationError("Original-ledger overlap candidate coverage changed.", 503);
            total = page.total;
            for (const row of page.rows) {
              if (seen.has(row.name) || !isVerifiedDevPulseLegacyReadProof(row.legacyOwnership, row, { erpSite, users: [current.erpUser] }) ||
                  sheets.has(row.name) && identityOf(sheets.get(row.name)) !== identityOf(row)) {
                throw applicationError("Original-ledger overlap ownership conflicts with the native result.", 503);
              }
              seen.add(row.name);
              if (!sheets.has(row.name)) sheets.set(row.name, row);
            }
            if (page.rows.length < 500) { finished = true; break; }
          }
          if (!finished || seen.size !== total) throw applicationError("Original-ledger overlap pagination is incomplete.", 503);
        }
        const intervals = [];
        for (const row of sheets.values()) {
          const employee = row.employee ? employees.find(item => item.name === row.employee) : null;
          const legacy = isVerifiedDevPulseLegacyReadProof(row.legacyOwnership, row, { erpSite, users: [current.erpUser] });
          if (!legacy && (row.employee && !employee || employee && row.company !== employee.company ||
              !matchesSupportTimesheetOwner(row, { user: current.erpUser, company: row.company, employee: employee?.name || null,
                identityPolicy: schema.identity, allowLegacyEmployee: Boolean(employee) }))) {
            throw applicationError("Native overlap User, Employee or Company conflicts with canonical ownership.", 503);
          }
          const doc = legacy ? await readTimeDocumentForReports(row.name) : await readNativeDocument("Timesheet", row.name);
          const validOwner = legacy ? isVerifiedDevPulseLegacyReadProof(doc?.legacyOwnership, doc, { erpSite, users: [current.erpUser] }) &&
            doc.legacyOwnership.revision === row.legacyOwnership.revision :
            matchesSupportTimesheetOwner(doc, { user: current.erpUser, company: row.company, employee: employee?.name || null,
              identityPolicy: schema.identity, allowLegacyEmployee: Boolean(employee) });
          if (!doc || identityOf(doc) !== identityOf(row) || !Array.isArray(doc.time_logs) || !validOwner) {
            throw applicationError("Native overlap document could not be verified.", 503);
          }
          const details = new Set(), windows = new Set();
          const original = legacy ? readVerifiedDevPulseLegacyIntervals(doc.legacyOwnership, doc,
            { erpSite, users: [current.erpUser] }) : null;
          const chronologyDiverges = original && original.sourceTimeZone !== schema.timeZone;
          for (const [index, line] of doc.time_logs.entries()) {
            if (line.name && details.has(line.name)) throw applicationError("Duplicate native overlap details.", 503);
            if (line.name) details.add(line.name);
            const fromMs = parseNativeDateTime(line.from_time, schema.timeZone), toMs = parseNativeDateTime(line.to_time, schema.timeZone);
            if (toMs <= fromMs) throw applicationError("Native overlap interval requires review.", 503);
            windows.add(JSON.stringify([line.name, fromMs, toMs]));
            if (fromMs < interval.toMs && toMs > interval.fromMs) intervals.push({ id: row.name + ":" + (line.name || index),
              fromMs, toMs, docstatus: Number(doc.docstatus),
              ...(legacy ? { chronology: "CURRENT_NATIVE_TIMEZONE", sourceTimeZone: original.sourceTimeZone,
                nativeTimeZone: schema.timeZone, chronologyReviewRequired: Boolean(chronologyDiverges) } : {}) });
          }
          for (const source of original?.intervals || []) {
            if (windows.has(JSON.stringify([source.nativeDetailId, source.fromMs, source.toMs]))) continue;
            if (source.fromMs < interval.toMs && source.toMs > interval.fromMs) intervals.push({
              id: row.name + ":" + source.nativeDetailId + ":original-utc",
              fromMs: source.fromMs, toMs: source.toMs, docstatus: Number(doc.docstatus),
              chronology: "ORIGINAL_DEVPULSE_UTC", sourceTimeZone: original.sourceTimeZone,
              nativeTimeZone: schema.timeZone, chronologyReviewRequired: true,
            });
          }
        }
        const freshCoverage = await nativeOwnershipCoverage(scope, { userIds: [current.erpUser], ...coverage.scope }, { includeOriginalUtc: true });
        if (!freshCoverage.complete || freshCoverage.revision !== coverage.revision) throw applicationError("Native overlap ownership changed during the read.", 503);
        await timeIdentity(scope);
        return { complete: true, erpSite, erpUser: current.erpUser, intervals,
          chronologyReviewRequired: intervals.some(row => row.chronologyReviewRequired === true) };
      },
      resolveSaveIntent: async (scope, intent) => {
        await timeIdentity(scope);
        // The installed principal can read permission-checked Timesheet parents;
        // it need not have direct child-DocType access. Correlation only locates
        // candidates. The sole writer still verifies exact User/Employee/Company
        // and the entire immutable native body before acknowledging success.
        const rows = await strictOptionRows("Timesheet", ["name", "user", "employee", "company", "docstatus"],
          [["Timesheet Detail", "description", "like", "%" + intent.correlation + "%"]], { distinct: true });
        const ids = [];
        for (const row of rows) {
          const doc = (await erpRequest("GET", "/api/resource/Timesheet/" + encodeURIComponent(row.name))).data;
          if (!doc || doc.name !== row.name || !Array.isArray(doc.time_logs)) throw applicationError("Native correlation readback is incomplete.", 503);
          if (doc.time_logs.some(line => typeof line.description === "string" && line.description.split("\n").includes(intent.correlation))) ids.push(row.name);
        }
        await timeIdentity(scope);
        return { complete: true, matches: ids.map(name => ({ name })) };
      },
  };
  if (typeof timerFactory === "function" && !internalTaskTimer) {
    internalTaskTimer = timerFactory({ erpSite, providers: nativeTimeProviders });
  }

  taskStatusWorkflow = createSupportTaskStatusWorkflow({ db, erpSite, clock: assignmentClock, providers: {
    authorizeActor: statusActor,
    authorizeTask: (ctx, taskId) => statusTaskScope(ctx, taskId),
    prepareChange: prepareStatusChange,
    dispatchChange: async (ctx, op, { beforeDispatch }) => {
      await prepareStatusChange(ctx, op);
      const principal = await readAssignmentApiPrincipal();
      // Refresh Task/version/actor after metadata and principal I/O, then read
      // the exact current ToDo set last. Native Task.modified guards ordinary
      // native saves; this does not claim a transaction across external writers.
      const scope = await statusTaskScope(ctx, op.taskId);
      if (scope.projectId !== op.projectId || scope.company !== op.company)
        throw supportTaskStatusError("TASK_STATUS_SCOPE_CHANGED");
      if (scope.status !== op.intent.expectedStatus || scope.modified !== op.intent.expectedModified)
        throw supportTaskStatusError("TASK_STATUS_VERSION_CONFLICT");
      const actor = await statusActor(ctx);
      const sessionHash = sessionHashFromRequest(ctx.request), sessionBefore = getSession.get(sessionHash);
      if (!sessionBefore || sessionBefore.erp_site !== erpSite || sessionBefore.erp_user !== actor.erpUser)
        throw expiredSessionError();
      const assignments = await statusAssignments(op.taskId);
      if (!actor.isSupportAdmin && !assignments.some(row => row.allocated_to === actor.erpUser))
        throw supportTaskStatusError("TASK_STATUS_ACCESS_DENIED");
      if (statusClosesAssignments(op.intent.status)) assertStatusTimeIdle(ctx, scope);
      const prepared = statusProvenance(ctx, scope, op.intent, op.requestId, assignments, principal);
      const guardedDispatch = () => {
        const active = getSession.get(sessionHash);
        if (!active || active.erp_site !== erpSite || active.erp_user !== actor.erpUser ||
            active.customer !== sessionBefore.customer) throw expiredSessionError();
        beforeDispatch();
      };
      const native = (await erpRequest("PUT", prepared.path, prepared.body, {}, prepared.provenance, guardedDispatch)).data;
      return native?.name === op.taskId ? { erpSite, taskId: native.name, projectId: native.project,
        company: scope.company, status: native.status, modified: native.modified } : null;
    },
    readReceiptTask: (ctx, op, { admin }) => statusTaskScope(ctx, op.taskId, { receipt: op, admin }),
    getTaskAccess: async (ctx, op) => {
      try {
        const scope = await statusTaskScope(ctx, op.taskId);
        return scope.projectId === op.projectId && scope.company === op.company ? "ALLOWED" : "DENIED";
      } catch (error) {
        return ["TASK_STATUS_ACCESS_DENIED", "TASK_STATUS_SCOPE_CHANGED"].includes(error?.code) ? "DENIED" : "UNKNOWN";
      }
    },
    onSettled: () => assignmentCatalog.invalidate(),
  } });

  const timeContext = async request => {
    const current = await authorizeTime(request);
    return { erpSite, erpUser: current.erpUser, request };
  };
  const getTimeState = async request => {
    const ctx = await timeContext(request);
    const current = await authorizeTime(request);
    if (!timerAvailable()) return { ...identityPayload(current), available: false, complete: false,
      active: [], history: [], activities: [], catalog: await personalCatalog(current),
      ...(externalTimeTracking() ? { externalTimeTracking: externalTimeTracking() } : {}),
      unavailableReason: externalTimeTracking() ? "EXTERNAL_DEVPULSE_EXISTING" : "AUTHORITATIVE_TIMER_NOT_CONFIGURED" };
    const [catalog, state, activities, multi] = await Promise.all([
      personalCatalog(current), internalTaskTimer.status(ctx), internalTaskTimer.listActivities(ctx),
      internalTaskTimer.multiTime ? internalTaskTimer.multiTime.status(ctx) :
        { available: false, complete: false, active: [], history: [], manualAvailable: false },
    ]);
    const fresh = await authorizeTime(request);
    if (fresh.erpUser !== current.erpUser) throw applicationError("Timer identity changed.", 403);
    return { ...identityPayload(fresh), ...state, activities: activities.activities, catalog, multi };
  };
  const reportAuthorization = async (scope, filters) => {
    const current = await timeIdentity(scope);
    if (filters.scope === "TEAM") requireCapability(current, "admin:manage");
    const users = filters.scope === "TEAM" ? (await applicationOwners(scope.request)).map(row => row.erpUser) : [current.erpUser];
    if (!users.includes(current.erpUser)) users.push(current.erpUser);
    const fresh = await timeIdentity(scope);
    // A former Admin can remain a valid Assignee while this native catalog loads.
    // Verify the requested Team capability on the final identity before disclosure.
    if (filters.scope === "TEAM") requireCapability(fresh, "admin:manage");
    return { verified: true, erpSite, erpUser: fresh.erpUser, isAdmin: fresh.isSupportAdmin, allowedUsers: users };
  };
  const reportService = createSupportReportService({ erpSite, providers: {
    authorize: reportAuthorization,
    beginReadContext: beginTimeReadContext,
    releaseReadContext: releaseTimeReadContext,
    legacyReadEnabled: legacyTimeRead !== null,
    readNativeTimeSchema: nativeTimeProviders.readNativeTimeSchema,
    readOwnershipCoverage: nativeOwnershipCoverage,
    listEmployees: async (scope, { userIds }) => {
      await timeIdentity(scope);
      const employees = [];
      for (let offset = 0; offset < userIds.length; offset += 40) {
        employees.push(...await strictOptionRows("Employee", ["name", "user_id", "company", "status"],
          [["user_id", "in", userIds.slice(offset, offset + 40)]]));
      }
      await timeIdentity(scope);
      return { complete: true, employees };
    },
    listTimesheetsPage: async (scope, options) => {
      await timeIdentity(scope);
      if (options.legacyUserIds !== undefined) {
        if (!legacyTimeRead || !Array.isArray(options.legacyUserIds) || !options.legacyUserIds.length ||
            options.userIds !== undefined || options.employeeIds !== undefined) {
          throw applicationError("Exact authorized original-ledger report scope is required.", 403);
        }
        const auth = await reportAuthorization(scope, {
          scope: options.legacyUserIds.some(id => id !== scope.erpUser) ? "TEAM" : "OWN",
        });
        if (options.legacyUserIds.some(id => !auth.allowedUsers.includes(id))) throw applicationError("Legacy time is outside the authorized User scope.", 403);
        const query = { ...options, userIds: options.legacyUserIds };
        return legacyTimeRead.list(query, { readVerifiedDocument: id => reusableLegacyReadDocument(scope, query, id) });
      }
      const byUser = Array.isArray(options.userIds), byEmployee = Array.isArray(options.employeeIds);
      if (byUser === byEmployee || !(byUser ? options.userIds : options.employeeIds).length) {
        throw applicationError("Exact native report ownership query is required.", 403);
      }
      const rows = await catalogPage("Timesheet", { fields: ["name", "user", "employee", "company", "docstatus"],
        filters: [[byUser ? "user" : "employee", "in", byUser ? options.userIds : options.employeeIds], ["docstatus", "in", options.docstatuses]],
        orderBy: options.orderBy, start: options.offset, limit: options.limit });
      return { rows };
    },
    readTimesheet: async (scope, id) => {
      await timeIdentity(scope);
      const doc = await readTimeDocumentForReports(exactIdentifier(id, "Timesheet ID"));
      await timeIdentity(scope);
      return doc;
    },
    readTimesheets: async (scope, ids) => {
      await timeIdentity(scope);
      const documents = await readTimeDocumentsForReports(ids, scope);
      await timeIdentity(scope);
      return documents;
    },
    readPending: async (scope, filters) => {
      await timeIdentity(scope);
      if (typeof internalTaskTimer?.reportLedger?.readPending !== "function") {
        throw applicationError("The authoritative pending time ledger is not configured for reporting.", 503);
      }
      return internalTaskTimer.reportLedger.readPending(scope, filters);
    },
    resolveAttribution: async (scope, record) => {
      // The report reader checks current identity before reading and again
      // before disclosure. This local ledger lookup must not repeat the same
      // remote User request for every time-log line.
      if (typeof internalTaskTimer?.reportLedger?.resolveAttribution !== "function") return null;
      return internalTaskTimer.reportLedger.resolveAttribution(scope, record);
    },
  } });
  const getReportOptions = async request => {
    const current = await authorizeTime(request);
    const users = current.isSupportAdmin ? await applicationOwners(request) : [{ erpUser: current.erpUser, fullName: current.fullName }];
    const fresh = await authorizeTime(request);
    if (fresh.erpUser !== current.erpUser || fresh.isSupportAdmin !== current.isSupportAdmin) throw applicationError("Report permissions changed.", 403);
    const available = typeof internalTaskTimer?.reportLedger?.readPending === "function";
    return { ...identityPayload(fresh), available, users, categories: APPLICATION_CATEGORIES,
      scopes: current.isSupportAdmin ? ["OWN", "TEAM"] : ["OWN"],
      ...(externalTimeTracking() ? { externalTimeTracking: externalTimeTracking() } : {}),
      unavailableReason: available ? "" : "AUTHORITATIVE_PENDING_LEDGER_NOT_CONFIGURED" };
  };
  const queryTimeReport = async (request, body) => reportService.query(await timeContext(request), body);
  const exportTimeReport = async (request, body) => reportService.exportReport(await timeContext(request), body);
  const startTime = async (request, rawBody) => {
    const ctx = await timeContext(request);
    const body = applicationBody(rawBody, ["requestId", "taskId", "applicationId", "activity", "description"]);
    if (!timerAvailable()) throw applicationError("The authoritative timer writer is not configured.", 503);
    const task = await getAccessibleTask(await authorizeTime(request), exactIdentifier(body.taskId, "ERP Task ID"));
    return internalTaskTimer.start({ ...ctx, ...body, projectId: task.project, idempotencyKey: body.requestId });
  };
  const timeAction = async (request, id, action, rawBody = {}) => {
    const ctx = await timeContext(request);
    applicationBody(rawBody, []);
    if (!timerAvailable() || !["pause", "resume", "stop", "reconcile"].includes(action)) {
      throw applicationError("This timer action is unavailable.", 503);
    }
    return internalTaskTimer[action](ctx, exactIdentifier(id, "timer ID"));
  };

  const multiTimeCommand = async (request, mode, rawBody) => {
    const ctx = await timeContext(request), multi = internalTaskTimer?.multiTime;
    if (!timerAvailable() || !multi?.available) throw applicationError("Shared and manual time are not configured.", 503);
    if (mode === "independent") {
      const body = applicationBody(rawBody, ["requestId", "taskId", "applicationId", "activity", "description"]);
      const task = await getAccessibleTask(await authorizeTime(request), exactIdentifier(body.taskId, "ERP Task ID"));
      return multi.startIndependent(ctx, { ...body, projectId: task.project });
    }
    if (!["shared", "manual"].includes(mode)) throw applicationError("Invalid time mode.");
    const body = applicationBody(rawBody, ["requestId", "tasks", "activity", "description", ...(mode === "manual" ? ["minutes", "endedAt"] : [])]);
    return mode === "shared" ? multi.startShared(ctx, body) : multi.manual(ctx, body);
  };
  const multiTimeAction = async (request, mode, id, action, rawBody = {}) => {
    const ctx = await timeContext(request), multi = internalTaskTimer?.multiTime;
    applicationBody(rawBody, []);
    if (!timerAvailable() || !multi?.available) throw applicationError("Shared and manual time are not configured.", 503);
    if (mode === "manual" && action === "reconcile") return multi.reconcileManual(ctx, exactIdentifier(id, "manual request ID"));
    if (mode === "manual" && action === "retry") return multi.retryManual(ctx, exactIdentifier(id, "manual request ID"));
    if (mode !== "shared" || !["pause", "resume", "stop", "reconcile"].includes(action)) throw applicationError("Invalid time action.");
    const methods = { pause: "pauseShared", resume: "resumeShared", stop: "stopShared", reconcile: "reconcileShared" };
    return multi[methods[action]](ctx, exactIdentifier(id, "shared timer ID"));
  };

  const verifyNativeDevInternalScope = async (ctx, payload, company, taskId = null) => {
    if (!mintDevMutation) return [];
    if (taskId) {
      const task = (await erpRequest("GET", "/api/resource/Task/" + encodeURIComponent(taskId))).data;
      if (task?.name !== taskId || task.project !== payload.projectId) {
        throw applicationError("The native DEV Task changed its reviewed Project.", 409);
      }
    }
    const project = (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(payload.projectId))).data;
    if (project?.name !== payload.projectId || project.company !== company || project.is_active !== "Yes") {
      throw applicationError("The native DEV Project/Company pair changed.", 409);
    }
    const related = taskId ? await strictOptionRows("ToDo",
      ["name", "reference_type", "reference_name", "allocated_to", "status"],
      [["reference_type", "=", "Task"], ["reference_name", "=", taskId], ["status", "=", "Open"]]) : [];
    if (related.some(row => row.reference_type !== "Task" || row.reference_name !== taskId ||
        row.status !== "Open" || typeof row.allocated_to !== "string" || !row.allocated_to ||
        row.allocated_to !== row.allocated_to.trim())) {
      throw applicationError("The native DEV assignment scope could not be verified.", 503);
    }
    const current = await internalIdentity(ctx);
    if (payload.assignee !== current.erpUser) requireCapability(current, "admin:manage");
    checkedInternalApplication(payload, company);
    requireInternalWriteScope(payload);
    return [...new Set(related.map(row => row.allocated_to))];
  };
  const ensureInternalAssignment = async (ctx, { taskId, payload, requestId, company, verifyOnly = false }) => {
    const current = await internalIdentity(ctx);
    if (payload.assignee !== current.erpUser) requireCapability(current, "admin:manage");
    const assignee = payload.assignee;
    if (verifyOnly) {
      if (assignee !== ctx.erpUser || !(await nativeAssignmentProof(taskId, ctx.erpUser))) {
        throw applicationError("The creator is not currently assigned to this Task.", 403);
      }
      return { verified: true, assignee, creatorAssigned: true };
    }
    if (!(await nativeAssignmentProof(taskId, assignee))) {
      const previous = db.prepare("SELECT * FROM support_internal_assignment_attempts WHERE erp_site=? AND erp_user=? AND request_id=?").get(erpSite, ctx.erpUser, requestId);
      if (previous && (previous.erp_task_id !== taskId || previous.assignee !== assignee)) {
        throw applicationError("The assignment request requires reconciliation.", 409);
      }
      if (!previous) {
        await verifiedApplicationOwner(assignee, ctx.request);
        const authorized = await internalIdentity(ctx);
        if (assignee !== authorized.erpUser) requireCapability(authorized, "admin:manage");
        checkedInternalApplication(payload, company);
        requireInternalWriteScope(payload);
        const relatedUserIds = mintDevMutation ? await verifyNativeDevInternalScope(ctx, payload, company, taskId) : [];
        const nativePrincipal = await readAssignmentApiPrincipal();
        const currentAssignments = await assignmentRowsForTask(taskId);
        const freshActor = await internalIdentity(ctx);
        if (freshActor.erpUser !== authorized.erpUser) throw applicationError("Assignment actor changed.", 403);
        requireInternalWriteScope(payload);
        const prepared = prepareSupportNativeAssignmentRequest({
          contract: assignmentContract, erpSite, environment: nativeEnvironment, operation: "ASSIGN_ADD",
          actorUserId: freshActor.erpUser, projectId: payload.projectId, taskId, assigneeUserId: assignee,
          nativePrincipal, nativeReadback: { verified: true, complete: true, erpSite, taskId, assignments: currentAssignments },
          expectedNativeAssignments: currentAssignments, description: "Internal Support assignment",
        });
        const body = prepared.body;
        const provenance = mintDevMutation?.({ operation: "ASSIGN_ADD", actorUserId: freshActor.erpUser,
          company, projectIds: [payload.projectId], taskRefs: [{ taskId, projectId: payload.projectId }],
          targetUserIds: [assignee], relatedUserIds: [...new Set(currentAssignments.map(row => row.allocated_to))],
          requestId, method: prepared.method, path: prepared.path,
          nativePrincipalUserId: nativePrincipal.erpUser, body }) || null;
        db.prepare("INSERT INTO support_internal_assignment_attempts (erp_site,erp_user,request_id,erp_task_id,assignee,guarded_at,dispatched) VALUES(?,?,?,?,?,?,1)").run(erpSite, ctx.erpUser, requestId, taskId, assignee, new Date().toISOString());
        try {
          await erpRequest(prepared.method, prepared.path, body, {}, provenance);
        } catch { /* Exact native readback alone determines success. */ }
      }
      if (!(await nativeAssignmentProof(taskId, assignee))) {
        throw applicationError("Assignment is pending native readback; do not recreate the Task.", 503);
      }
    }
    // A native auto-assignment is also a completed assignment operation. Record
    // its guard so a later revoked ToDo can never be silently re-created.
    const confirmedAt = new Date().toISOString();
    db.prepare("INSERT OR IGNORE INTO support_internal_assignment_attempts (erp_site,erp_user,request_id,erp_task_id,assignee,guarded_at,dispatched,confirmed_at) VALUES(?,?,?,?,?,?,0,?)")
      .run(erpSite, ctx.erpUser, requestId, taskId, assignee, confirmedAt, confirmedAt);
    db.prepare("UPDATE support_internal_assignment_attempts SET confirmed_at=? WHERE erp_site=? AND erp_user=? AND request_id=?")
      .run(confirmedAt, erpSite, ctx.erpUser, requestId);
    assignmentCatalog.invalidate();
    return { verified: true, assignee,
      creatorAssigned: assignee === ctx.erpUser && await nativeAssignmentProof(taskId, ctx.erpUser) };
  };
  const internalTasks = createInternalTaskWorkflow({ db, erpSite, providers: {
    validate: validateInternalTarget,
    prepareTask: async (ctx, { payload, company }) => {
      await verifiedApplicationOwner(payload.assignee, ctx.request);
      const current = await internalIdentity(ctx);
      if (payload.assignee !== current.erpUser) requireCapability(current, "admin:manage");
      checkedInternalApplication(payload, company);
      requireInternalWriteScope(payload);
      if (mintDevMutation) await verifyNativeDevInternalScope(ctx, payload, company);
      const body = { subject: payload.subject, description: payload.details, project: payload.projectId,
        status: "Open", priority: payload.priority,
        ...(payload.dueDate ? { exp_end_date: payload.dueDate } : {}) };
      const provenance = mintDevMutation?.({ operation: "INTERNAL_TASK_CREATE", actorUserId: current.erpUser,
        company, projectIds: [payload.projectId], taskRefs: [], targetUserIds: [payload.assignee],
        requestId: payload.requestId, body }) || null;
      return { body, provenance };
    },
    createTask: async (_ctx, { prepared }) => {
      // All awaited identity/project preparation completed before the workflow's
      // CREATE_DISPATCHED marker. Native admission and POST remain unchanged.
      const data = (await erpRequest("POST", "/api/resource/Task", prepared.body, {}, prepared.provenance)).data;
      // Persist this ID before any subsequent binding or assignment await.
      return { taskId: exactIdentifier(data?.name, "created ERP Task ID") };
    },
    bindPrivateTask: async (ctx, { taskId, payload, company }) => {
      workItems.record({ erpTaskId: taskId, origin: "INTERNAL", customerVisible: false },
        { actor: ctx.erpUser, reason: "Durable internal creation; exclude Client views and intake alerts" });
      const before = applications.getPrimary(taskId);
      if (before && before.applicationId !== payload.applicationId) {
        throw applicationError("Primary application changed; review before continuing.", 409);
      }
      applications.assignPrimary({ erpTaskId: taskId, origin: "INTERNAL", company,
        projectId: payload.projectId, applicationId: payload.applicationId },
        { actor: ctx.erpUser, reason: "Bind required application to the new Internal Task",
          expectedRevision: before?.revision ?? 0 });
      assignmentCatalog.invalidate();
      return { verified: true };
    },
    ensureAssignment: ensureInternalAssignment,
    startTimerSupportsIdempotency: timerAvailable(),
    ...(timerAvailable() ? { startTimer: async (ctx, value) => {
      const current = await internalIdentity(ctx);
      if (value.payload.assignee !== current.erpUser) {
        throw applicationError("A creator can start only their own assigned Task.", 403);
      }
      checkedInternalApplication(value.payload, value.company);
      return internalTaskTimer.start({ erpSite, erpUser: current.erpUser,
        requestId: value.requestId, idempotencyKey: value.idempotencyKey, taskId: value.taskId,
        projectId: value.payload.projectId, applicationId: value.payload.applicationId,
        company: value.company, description: value.payload.subject, request: ctx.request });
    } } : {}),
    // W01 found no native correlation field. Lost create stays UNCERTAIN.
  } });
  const internalContext = async request => {
    const session = await internalSession(request);
    return { erpUser: session.erpUser, erpSite, request };
  };
  const createInternalTask = async (request, rawBody) => {
    const ctx = await internalContext(request);
    const body = applicationBody(rawBody, ["requestId", "projectId", "applicationId", "subject", "details",
      "priority", "dueDate", "assignee", "start"]);
    return internalTasks.execute(ctx, { ...body, assignee: body.assignee ?? ctx.erpUser });
  };
  const getInternalTaskRequest = async (request, requestId) =>
    internalTasks.status(await internalContext(request), requestId);
  const retryInternalTask = async (request, requestId, rawBody) => {
    const body = applicationBody(rawBody, ["action"]);
    return internalTasks.retry(await internalContext(request), requestId, { action: body.action });
  };


  // W06 uses this candidate's existing session database. This is not evidence
  // of the installed backend engine and does not perform a native migration.
  const authorizeClientIntake = async request => {
    const current = await requireSession(request);
    requireCapability(current, "client:task:create");
    if (current.accountKind !== "Client") throw applicationError("Client intake is not available for this account.", 403);
    return current;
  };
  const clientIntakeContext = async request => {
    const current = await authorizeClientIntake(request);
    return { erpUser: current.erpUser, erpSite, customer: current.customer, request };
  };
  const validateClientIntake = async (ctx, value) => {
    const current = await authorizeClientIntake(ctx.request);
    if (current.erpUser !== ctx.erpUser || current.customer !== ctx.customer ||
        (value.customer && current.customer !== value.customer)) {
      throw applicationError("Support identity changed. Sign in with the original Client account.", 403);
    }
    if (value.stage === "status" && value.company && value.projectId) {
      return { customer: current.customer, company: value.company,
        projectId: value.projectId, projectTitle: value.projectTitle || value.projectId };
    }
    const projects = await getAccessibleProjects(current);
    const requested = value.projectId || value.payload?.projectId || "";
    const selected = requested ? projects.find(project => project.name === requested &&
      project.custom_support_customer === current.customer && project.is_active !== "No") :
      projects.find(project => project.custom_support_customer === current.customer && project.is_active !== "No");
    if (!selected) throw applicationError("No ERP project is assigned to this support customer.", 403);
    const project = (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(selected.name))).data;
    if (!project || project.name !== selected.name || project.is_active !== "Yes" ||
        project.custom_support_customer !== current.customer ||
        (value.company && project.company !== value.company)) {
      throw applicationError("The support project scope could not be verified.", 403);
    }
    exactIdentifier(project.company, "ERP Company");
    const company = (await erpRequest("GET", "/api/resource/Company/" + encodeURIComponent(project.company))).data;
    if (!company || company.name !== project.company) throw applicationError("ERP Company could not be verified.", 503);
    const fresh = await authorizeClientIntake(ctx.request);
    if (fresh.erpUser !== current.erpUser || fresh.customer !== current.customer) {
      throw applicationError("Support identity changed.", 403);
    }
    return { customer: fresh.customer, company: project.company,
      projectId: project.name, projectTitle: project.project_name || project.name };
  };

  const authorizeClientNativeMutation = async value => {
    const actorUserId = value.actorUserId || value.creator;
    const current = await requireSession(value.request);
    if (current.accountKind !== "Client" || current.erpUser !== actorUserId || current.customer !== value.customer) {
      throw applicationError("The native Client scope does not match the authenticated account.", 403);
    }
    requireCapability(current, value.operation === "CLIENT_REPLY_CREATE" ? "client:task:reply" : "client:task:create");
    const projectId = value.projectId || value.task?.project;
    const available = await getAccessibleProjects(current);
    if (!available.some(project => project.name === projectId && project.custom_support_customer === current.customer)) {
      throw applicationError("The Client Project is not accessible.", 403);
    }
    const project = await readNativeDocument("Project", projectId);
    if (project?.name !== projectId || project.company !== value.company ||
        project.custom_support_customer !== current.customer || project.is_active !== "Yes") {
      throw applicationError("The native Client Project/Company/Customer binding changed.", 403);
    }
    if (value.taskId) {
      const task = await getAccessibleTask(current, value.taskId);
      if (task.project !== projectId) throw applicationError("The Client Task changed Project.", 409);
    }
    const fresh = await requireSession(value.request);
    if (fresh.erpUser !== current.erpUser || fresh.accountKind !== "Client" || fresh.customer !== current.customer) {
      throw applicationError("Client identity changed before native dispatch.", 403);
    }
    return { ...identityPayload(fresh), projectId, company: project.company };
  };
  if ((clientScopeConfiguration || clientIntakeConfiguration) && !nativeMutationRuntimeIdentity) {
    throw applicationError("Client mutation configuration requires an explicit reviewed native runtime.", 503);
  }
  clientMutationScope = createSupportClientDevScope(clientScopeConfiguration, { db, erpSite,
    runtimeIdentity: nativeMutationRuntimeIdentity, authorizeClient: authorizeClientNativeMutation,
    expectedEnvironment: nativeEnvironment, correlationField: clientIntakeConfiguration?.fieldName || null });
  let managedNativeIntakeAdapter = false;
  if (clientIntakeConfiguration) {
    if (clientIntakeAdapter || !clientMutationScope) {
      throw applicationError("A single scoped Client intake adapter is required for the native runtime.", 503);
    }
    clientIntakeAdapter = createSupportClientIntakeAdapter({ configuration: clientIntakeConfiguration,
      erpSite, expectedEnvironment: nativeEnvironment, read: path => erpRequest("GET", path),
      authorize: authorizeClientNativeMutation,
      dispatch: async ({ method, path, body, scope }) => {
        const provenance = await clientMutationScope.mint({ operation: "CLIENT_TASK_CREATE",
          request: scope.request, actorUserId: scope.creator, customer: scope.customer, company: scope.company,
          projectId: scope.projectId, requestId: scope.requestId, body });
        return erpRequest(method, path, body, {}, provenance);
      } });
    managedNativeIntakeAdapter = true;
  }

  const notificationAdminFields = ["name", "enabled", "username", "full_name", "email",
    "custom_support_portal_enabled", "custom_support_admin", "custom_support_customer"];
  const activeNotificationAdmins = async () => {
    // Read the entire authoritative enabled-Admin roster. A transport cannot
    // replace it with a configured static recipient list or another account's
    // authenticated session. Native list permission is independently required.
    const rows = await strictOptionRows("User", notificationAdminFields,
      [["enabled", "=", 1], ["custom_support_admin", "=", 1]]);
    const admins = [];
    for (const row of rows) {
      try {
        // Read the same complete current identity used by request authorization;
        // a partial list projection must not hide a conflicting account kind.
        const identity = await validateMappedUser(row.name);
        if (identity.isSupportAdmin) admins.push({ erpUser: identity.erpUser, active: true, isAdmin: true });
      } catch (error) {
        if (error.code !== "SUPPORT_ACCESS_DENIED") throw error;
      }
    }
    return { complete: true, admins };
  };
  const ticketOutbox = createTicketNotificationOutbox({ db, erpSite, environment: nativeEnvironment,
    dispatchPolicy: () => messagingIntegration?.workerConfiguration()?.dispatchPolicy,
    providers: {
    dispatchEnabled: ticketNotifications?.dispatchEnabled === true,
    listAdmins: activeNotificationAdmins,
    verifyAdmin: async ({ erpUser }) => {
      try {
        const identity = await validateMappedUser(erpUser);
        return { verified: true, erpUser, active: identity.isSupportAdmin, isAdmin: identity.isSupportAdmin };
      } catch (error) {
        if (error.code !== "SUPPORT_ACCESS_DENIED" && error.status !== 404) throw error;
        return { verified: true, erpUser, active: false, isAdmin: false };
      }
    },
    ...(typeof ticketNotifications?.templates === "function" ? { templates: value => ticketNotifications.templates(value) } : {}),
    ...(typeof ticketNotifications?.prepare === "function" ? { prepare: value => ticketNotifications.prepare(value) } : {}),
    ...(typeof ticketNotifications?.send === "function" ? { send: value => ticketNotifications.send(value) } : {}),
    ...(typeof ticketNotifications?.reconcile === "function" ? { reconcile: value => ticketNotifications.reconcile(value) } : {}),
    ...(typeof ticketNotifications?.supportsIdempotency === "function"
      ? { supportsIdempotency: channel => ticketNotifications.supportsIdempotency(channel) } : {}),
  } });
  const nativeIntakeCorrelation = clientIntakeAdapter?.supportsNativeCorrelation === true &&
    typeof clientIntakeAdapter.createTask === "function" && typeof clientIntakeAdapter.resolveCreatedTask === "function";
  const intakeAttachmentScope = async (ctx, value) => {
    await validateClientIntake(ctx, { ...value, stage: "attachment" });
    const ticket = db.prepare("SELECT * FROM support_client_tickets WHERE erp_site=? AND request_id=?")
      .get(erpSite, value.requestId);
    const intent = db.prepare("SELECT * FROM support_client_intake_files WHERE erp_site=? AND request_id=? AND file_index=?")
      .get(erpSite, value.requestId, value.index);
    if (!ticket || ticket.creator !== ctx.erpUser || ticket.creator !== value.creator ||
        ticket.customer !== value.customer || ticket.company !== value.company ||
        ticket.project_id !== value.projectId || ticket.erp_task_id !== value.taskId ||
        !intent || intent.content_hash !== value.hash || intent.file_name !== value.file?.fileName ||
        intent.byte_size !== value.file?.size || intent.content_type !== value.file?.contentType) {
      throw applicationError("The original Client attachment scope could not be verified.", 403);
    }
    const actor = await requireSession(ctx.request);
    const task = await getAccessibleTask(actor, value.taskId), mapping = workItems.get(value.taskId);
    if (actor.erpUser !== ticket.creator || actor.accountKind !== "Client" || actor.customer !== ticket.customer ||
        task.project !== ticket.project_id || mapping?.origin !== "CLIENT_TICKET" ||
        mapping.originatingSupportTicket !== ticket.ticket_id || mapping.customerVisible !== true) {
      throw applicationError("The accepted Client Task attachment scope changed.", 403);
    }
    return intent;
  };
  const attachmentApiPrincipal = async () => {
    // Native File.owner is the authenticated bridge principal, not the Client.
    // The accepted ticket separately binds the exact original Client creator.
    const current = await erpRequest("GET", "/api/method/frappe.auth.get_logged_user");
    const principal = exactIdentifier(current?.message, "native attachment principal");
    if (principal === "Guest") throw applicationError("The native attachment principal is unavailable.", 503);
    return principal;
  };
  const attachmentMatchesIntent = (file, value, owner) => Boolean(file &&
    file.attached_to_doctype === "Task" && file.attached_to_name === value.taskId &&
    Number(file.is_private) === 1 && /^\/private\/files\//.test(String(file.file_url || "")) &&
    file.file_name === value.file.fileName && Number(file.file_size) === value.file.size && file.owner === owner);
  const verifyIntakeAttachment = async (ctx, value, fileId, owner) => {
    let file;
    try { file = await readNativeDocument("File", exactIdentifier(fileId, "native File ID")); }
    catch (error) { if (error.status === 404) return null; throw error; }
    if (file?.name !== fileId || !attachmentMatchesIntent(file, value, owner)) return null;
    const content = await downloadAttachment(ctx.request, value.taskId, fileId);
    if (content.bytes.length !== value.file.size ||
        createHash("sha256").update(content.bytes).digest("hex") !== value.hash) return null;
    const fresh = await readNativeDocument("File", fileId);
    if (fresh?.name !== fileId || !attachmentMatchesIntent(fresh, value, owner) || fresh.file_url !== file.file_url) return null;
    return { verified: true, fileId, taskId: value.taskId, hash: value.hash,
      requestId: value.requestId, index: value.index, creator: value.creator,
      customer: value.customer, erpSite };
  };
  const resolveIntakeAttachment = async (ctx, value) => {
    const intent = await intakeAttachmentScope(ctx, value);
    const owner = await attachmentApiPrincipal();
    const candidates = intent.file_id ? [{ name: intent.file_id }] : await strictOptionRows("File",
      ["name", "file_name", "file_size", "is_private", "attached_to_doctype", "attached_to_name", "file_url", "owner"],
      [["attached_to_doctype", "=", "Task"], ["attached_to_name", "=", value.taskId],
        ["file_name", "=", value.file.fileName], ["is_private", "=", 1]]);
    const matches = [];
    for (const file of candidates) {
      if (!intent.file_id && !attachmentMatchesIntent(file, value, owner)) continue;
      const bound = db.prepare("SELECT 1 AS bound FROM support_client_intake_files WHERE erp_site=? AND file_id=? " +
        "AND NOT(request_id=? AND file_index=?) LIMIT 1").get(erpSite, file.name, value.requestId, value.index);
      if (bound) continue;
      const proof = await verifyIntakeAttachment(ctx, value, file.name, owner);
      if (proof) matches.push(proof);
      if (matches.length > 1) break;
    }
    if (matches.length !== 1) throw applicationError("One exact private attachment receipt could not be verified.", 503);
    await intakeAttachmentScope(ctx, value);
    return matches[0];
  };
  const clientIntake = createClientIntakeWorkflow({ db, erpSite, providers: {
    validate: validateClientIntake,
    createTask: async (ctx, value) => {
      await validateClientIntake(ctx, { ...value, stage: "create" });
      const task = { subject: value.payload.subject, description: value.payload.message,
        project: value.projectId, status: "Open", priority: value.payload.priority };
      if (nativeIntakeCorrelation) {
        if (nativeMutationRuntimeIdentity && !managedNativeIntakeAdapter) {
          throw applicationError("The native intake adapter must use this runtime's final scoped dispatch boundary.", 503);
        }
        return clientIntakeAdapter.createTask({ request: ctx.request, erpSite, creator: ctx.erpUser,
          customer: value.customer, company: value.company, projectId: value.projectId,
          requestId: value.requestId, task });
      }
      let provenance = null;
      if (nativeMutationRuntimeIdentity) {
        if (!clientMutationScope) throw applicationError("The Client creation scope is not configured.", 503);
        provenance = await clientMutationScope.mint({ operation: "CLIENT_TASK_CREATE", request: ctx.request,
          actorUserId: ctx.erpUser, customer: value.customer, company: value.company,
          projectId: value.projectId, requestId: value.requestId, body: task });
      }
      const created = (await erpRequest("POST", "/api/resource/Task", task, {}, provenance)).data;
      return { taskId: exactIdentifier(created?.name, "created ERP Task ID") };
    },
    verifyTask: async (ctx, value) => {
      await validateClientIntake(ctx, { ...value, stage: "verify" });
      if (managedNativeIntakeAdapter) {
        await clientIntakeAdapter.verifyCreatedTask({ request: ctx.request, erpSite, creator: ctx.erpUser,
          customer: value.customer, company: value.company, projectId: value.projectId, requestId: value.requestId,
          task: { subject: value.payload.subject, description: value.payload.message,
            project: value.projectId, status: "Open", priority: value.payload.priority } }, value.taskId);
      }
      const task = (await erpRequest("GET", "/api/resource/Task/" + encodeURIComponent(value.taskId))).data;
      if (!task || task.name !== value.taskId || task.project !== value.projectId ||
          task.subject !== value.payload.subject || task.description !== value.payload.message ||
          task.priority !== value.payload.priority || !task.status) {
        throw applicationError("The created ERP Task could not be verified against its intake.", 503);
      }
      return { verified: true, taskId: task.name, subject: task.subject, status: task.status,
        projectId: task.project, modified: task.modified || "" };
    },
    commitTicket: (ctx, value) => {
      // The intake factory surrounds this callback and accepted SupportTicket
      // with one synchronous savepoint. Every registry and event shares db.
      workItems.record({ erpTaskId: value.taskId, origin: "CLIENT_TICKET", customerVisible: true,
        originatingSupportTicket: value.ticketId },
        { actor: ctx.erpUser, reason: "Verified durable Client intake accepted" });
      const primary = applications.getPrimary(value.taskId);
      applications.assignPrimary({ erpTaskId: value.taskId, origin: "CLIENT_TICKET",
        company: value.company, projectId: value.projectId,
        ...(primary ? { applicationId: primary.applicationId } : {}) },
        { actor: ctx.erpUser, reason: "Bind Client intake application without changing its form",
          expectedRevision: primary?.revision ?? 0 });
      const event = ticketOutbox.enqueueTicketCreated({ ticketId: value.ticketId,
        requestId: value.requestId, taskId: value.taskId, origin: "CLIENT_TICKET",
        customer: value.customer, company: value.company, projectId: value.projectId,
        subject: value.payload.subject, priority: value.payload.priority, actor: ctx.erpUser });
      return { verified: true, eventId: event.eventId };
    },
    uploadAttachment: async (ctx, value) => {
      await intakeAttachmentScope(ctx, value);
      const file = await uploadAttachment(value.taskId, value.file, { request: ctx.request,
        actorUserId: ctx.erpUser, customer: value.customer, company: value.company,
        projectId: value.projectId, requestId: value.requestId, fileIndex: value.index });
      const fileId = exactIdentifier(file?.name, "uploaded File ID");
      value.recordFileId(fileId);
      const proof = await verifyIntakeAttachment(ctx, value, fileId, await attachmentApiPrincipal());
      if (!proof) throw applicationError("The uploaded private File could not be verified against its exact intent.", 503);
      await intakeAttachmentScope(ctx, value);
      return proof;
    },
    resolveAttachment: resolveIntakeAttachment,
    ...(nativeIntakeCorrelation ? { resolveCreatedTask: async (ctx, value) => {
      await validateClientIntake(ctx, { ...value, stage: "reconcile" });
      return clientIntakeAdapter.resolveCreatedTask({ request: ctx.request, erpSite, creator: ctx.erpUser,
        customer: value.customer, company: value.company, projectId: value.projectId,
        requestId: value.requestId });
    } } : nativeMutationRuntimeIdentity?.environment === "PRODUCTION" && clientMutationScope
      ? { resolveCreatedTask: async (ctx, value) => {
          // This recovery is read-only and available only for the current reviewed
          // production Client mutation scope; it cannot issue a second native POST.
          await validateClientIntake(ctx, { ...value, stage: "reconcile" });
          return resolveExistingClientTaskByReadback({ value, erpSite,
            read: path => erpRequest("GET", path) });
        } }
      : {}),
  } });
  const getClientIntake = async (request, requestId) =>
    clientIntake.status(await clientIntakeContext(request), requestId);
  const getClientIntakeExceptions = async (request, options = {}) => {
    const current = await currentApplicationAdmin(request);
    return { ...identityPayload(current), ...clientIntake.listExceptions(options) };
  };
  // No process/timer is started here. A single reviewed worker may use this
  // trusted server method after native transport/producer cutover acceptance.
  const processTicketNotifications = options => ticketOutbox.processPending(options);
  const recordTicketNotificationReceipt = (deliveryId, proof) => ticketOutbox.recordReceipt(deliveryId, proof);


  // All channels enter the same durable command; the browser never supplies an
  // actor, authority flag, native ToDo proof, or notification success.
  const assignmentNativeReady = () => assignmentWritesEnabled === true && validSupportAssignmentContract(assignmentContract, erpSite, Date.now(), nativeEnvironment);
  const authorizeAssignment = currentApplicationAdmin;
  const assignmentContext = async request => {
    const actor = await authorizeAssignment(request);
    return { erpUser: actor.erpUser, erpSite, request };
  };
  const trustedMessageContexts = new WeakSet();
  // These contexts are private to outbound alert version reads. They are never
  // returned to a browser, transport, command parser or assignment dispatcher.
  const trustedNotificationReadContexts = new WeakSet();
  const assignmentActor = async ctx => {
    if (ctx.erpSite !== erpSite || (!ctx.request && !trustedMessageContexts.has(ctx) &&
        !trustedNotificationReadContexts.has(ctx))) throw applicationError("Assignment identity is unavailable.", 403);
    const actor = ctx.request ? await authorizeAssignment(ctx.request) : await validateMappedUser(ctx.erpUser);
    requireCapability(actor, "admin:manage");
    if (!ctx.request && !trustedNotificationReadContexts.has(ctx)) await verifyMessageBinding(ctx.messageBinding);
    if (actor.erpUser !== ctx.erpUser) throw applicationError("Assignment identity changed.", 403);
    return actor;
  };
  const authorizeAssignmentScope = async (ctx, scope) => {
    const actor = await assignmentActor(ctx);
    const taskId = exactIdentifier(scope.taskId, "ERP Task ID");
    const task = await getAccessibleTask(actor, taskId);
    if (/^(completed|closed|cancelled|canceled|hold|on hold|on-hold)$/i.test(task.status || "")) {
      throw applicationError("This Task cannot be assigned in its current state.", 409);
    }
    const project = (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(task.project))).data;
    if (!project || project.name !== task.project || !project.company || project.is_active !== "Yes" ||
        /^(completed|closed|cancelled|canceled|hold|on hold|on-hold)$/i.test(project.status || "")) {
      throw applicationError("The Task's active ERP Project and Company could not be verified.", 409);
    }
    if (["command", "claim", "claim-commit", "add", "remove"].includes(scope.stage) && scope.assignee &&
        (!assignmentNativeReady() || !supportAssignmentProjectIds(assignmentContract).includes(task.project))) {
      throw applicationError("Native assignment requires a reviewed Project and native assignment/notification contract.", 503);
    }
    if (scope.assignee) await verifiedApplicationOwner(scope.assignee, ctx.request);
    const fresh = await assignmentActor(ctx);
    return { verified: true, erpUser: fresh.erpUser, isAdmin: true,
      assignee: scope.assignee || null, eligible: true, taskTitle: trim(task.subject),
      ...(mintDevMutation ? { nativeScope: { actorUserId: fresh.erpUser, taskId: task.name,
        projectId: project.name, company: project.company } } : {}) };
  };
  const readNativeAssignments = async (ctx, scope) => {
    const authority = await authorizeAssignmentScope(ctx, scope);
    const assignments = await strictOptionRows("ToDo",
      ["name", "reference_type", "reference_name", "allocated_to", "status"],
      [["reference_type", "=", "Task"], ["reference_name", "=", scope.taskId], ["status", "=", "Open"]]);
    return { verified: true, complete: true, erpSite, taskId: scope.taskId, assignments, taskTitle: authority.taskTitle,
      ...(authority.nativeScope ? { nativeScope: authority.nativeScope } : {}) };
  };
  const unchangedNativeAssignments = async (ctx, scope) => {
    const fresh = await readNativeAssignments(ctx, scope);
    const signature = rows => JSON.stringify(rows.map(row => [row.name, row.reference_type,
      row.reference_name, row.allocated_to, row.status]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    if (!Array.isArray(scope.expectedNativeAssignments) ||
        signature(fresh.assignments) !== signature(scope.expectedNativeAssignments)) {
      throw applicationError("Native assignment changed before dispatch; reconcile this command.", 409);
    }
    return fresh;
  };
  assignmentWorkflow = createAssignmentWorkflow({ db, erpSite, clock: assignmentClock, providers: {
    authorize: authorizeAssignmentScope, readAssignments: readNativeAssignments,
    ...(assignmentOutcomes?.reviewed === true && typeof assignmentOutcomes.read === "function" ? {
      assignmentOutcomesReviewed: true, readAssignmentOutcome: (ctx, scope) => assignmentOutcomes.read(ctx, scope),
    } : {}),
    freezeAssignmentTime: async (ctx, boundary) => {
      await assignmentActor(ctx);
      if (!timerAvailable() || typeof internalTaskTimer.freezeAssignment !== "function") {
        throw applicationError("Reassignment requires the reviewed authoritative timer ledger cutoff adapter.", 503);
      }
      const proof = await internalTaskTimer.freezeAssignment(ctx, boundary);
      await assignmentActor(ctx);
      return proof;
    },
    addAssignment: async (ctx, scope) => {
      if (!assignmentNativeReady()) throw applicationError("Native assignment is not enabled for this DEV target.", 503);
      const nativePrincipal = await readAssignmentApiPrincipal();
      const fresh = await unchangedNativeAssignments(ctx, scope);
      const task = await getAccessibleTask(await assignmentActor(ctx), scope.taskId);
      const prepared = prepareSupportNativeAssignmentRequest({
        contract: assignmentContract, erpSite, environment: nativeEnvironment, operation: "ASSIGN_ADD",
        actorUserId: ctx.erpUser, projectId: task.project, taskId: scope.taskId, assigneeUserId: scope.assignee,
        nativePrincipal, nativeReadback: fresh, expectedNativeAssignments: scope.expectedNativeAssignments,
      });
      const body = prepared.body;
      const provenance = mintDevMutation?.({ operation: "ASSIGN_ADD",
        actorUserId: fresh.nativeScope.actorUserId, company: fresh.nativeScope.company,
        projectIds: [fresh.nativeScope.projectId], taskRefs: [{ taskId: scope.taskId, projectId: fresh.nativeScope.projectId }],
        targetUserIds: [scope.assignee], relatedUserIds: [...new Set(fresh.assignments.map(row => row.allocated_to))],
        method: prepared.method, path: prepared.path, nativePrincipalUserId: nativePrincipal.erpUser, body }) || null;
      return erpRequest(prepared.method, prepared.path, body, {}, provenance);
    },
    removeAssignment: async (ctx, scope) => {
      if (!assignmentNativeReady()) throw applicationError("Native assignment is not enabled for this DEV target.", 503);
      const nativePrincipal = await readAssignmentApiPrincipal();
      const exactToDoId = scope.toDoIds?.length === 1 ? exactIdentifier(scope.toDoIds[0], "exact ToDo ID") : null;
      if (!exactToDoId) throw applicationError("An exact previous native ToDo is required for cancellation.", 409);
      const exactToDo = await readNativeDocument("ToDo", exactToDoId);
      const fresh = await unchangedNativeAssignments(ctx, scope);
      const task = await getAccessibleTask(await assignmentActor(ctx), scope.taskId);
      const prepared = prepareSupportNativeAssignmentRequest({
        contract: assignmentContract, erpSite, environment: nativeEnvironment, operation: "ASSIGN_REMOVE",
        actorUserId: ctx.erpUser, projectId: task.project, taskId: scope.taskId, assigneeUserId: scope.assignee,
        previousAssigneeUserId: scope.previousAssignee, toDoIds: scope.toDoIds, exactToDo,
        nativePrincipal, nativeReadback: fresh, expectedNativeAssignments: scope.expectedNativeAssignments,
      });
      const body = prepared.body;
      const provenance = mintDevMutation?.({ operation: "ASSIGN_REMOVE",
        actorUserId: fresh.nativeScope.actorUserId, company: fresh.nativeScope.company,
        projectIds: [fresh.nativeScope.projectId], taskRefs: [{ taskId: scope.taskId, projectId: fresh.nativeScope.projectId }],
        targetUserIds: [scope.previousAssignee], relatedUserIds: [...new Set([
          scope.assignee, ...fresh.assignments.map(row => row.allocated_to)])],
        method: prepared.method, path: prepared.path, assignmentId: prepared.matchedToDoId,
        nativePrincipalUserId: nativePrincipal.erpUser, body }) || null;
      return erpRequest(prepared.method, prepared.path, body, {}, provenance);
    },
  } });
  if (messagingIntegration) messagingIntegration.attachWorkflowHooks({
    isChannelEnabled: channel => messagingSettings.isChannelEnabled(channel),
    isWorkerEnabled: () => messagingSettings.isWorkerEnabled(),
    listEligibleStaff: async scope => {
      if (scope.application !== "support" || scope.erpSite !== erpSite)
        throw applicationError("Notification directory scope is invalid.", 403);
      const owners = await applicationOwners(null), staff = [];
      for (let offset = 0; offset < owners.length; offset += 5) {
        const batch = await Promise.all(owners.slice(offset, offset + 5).map(async owner => {
          try {
            const identity = await validateMappedUser(exactIdentifier(owner.erpUser, "notification Staff user"));
            requireCapability(identity, "staff:tasks:read");
            return { erpUser: identity.erpUser, active: true, isAdmin: identity.isSupportAdmin === true,
              isAssignee: true, accountKind: "Staff" };
          } catch (error) {
            if (error.code === "SUPPORT_ACCESS_DENIED") return null;
            throw applicationError("The current notification Staff directory is unavailable.", 503);
          }
        }));
        staff.push(...batch.filter(Boolean));
      }
      return { application: "support", erpSite, verified: true, complete: true, staff };
    },
    readUser: async scope => {
      if (scope.erpSite !== erpSite) throw applicationError("Notification User scope is invalid.", 403);
      const erpUser = exactIdentifier(scope.erpUser, "notification ERP User");
      // Keep native contacts inside the transport boundary. Frontend application
      // and assignee directory responses retain their existing non-contact fields.
      const rows = await erpList("User", { fields: ["name", "enabled", "mobile_no", "email"],
        filters: [["name", "=", erpUser]], limit: 2 });
      if (rows.length !== 1 || rows[0].name !== erpUser)
        throw applicationError("The exact native notification User could not be verified.", 409);
      const user = rows[0];
      return { name: user.name, enabled: user.enabled, mobile_no: user.mobile_no, email: user.email };
    },
    prepareTicketAlert: async scope => {
      if (scope.erpSite !== erpSite || scope.application !== "support" ||
          !["whatsapp", "email"].includes(scope.channel))
        throw applicationError("Outbound ticket alert scope is invalid.", 403);
      const actor = await validateMappedUser(exactIdentifier(scope.erpUser, "alert Admin"));
      requireCapability(actor, "admin:manage");
      const taskId = exactIdentifier(scope.payload?.taskId, "alert Task ID");
      const ticket = db.prepare("SELECT * FROM support_client_tickets WHERE erp_site=? AND ticket_id=?")
        .get(erpSite, scope.payload?.ticketId);
      if (!ticket || ticket.erp_task_id !== taskId || ticket.customer !== scope.payload.customer ||
          ticket.company !== scope.payload.company || ticket.project_id !== scope.payload.projectId)
        throw applicationError("The outbound alert does not match its accepted Client ticket.", 409);
      const ctx = Object.freeze({ erpSite, erpUser: actor.erpUser });
      trustedNotificationReadContexts.add(ctx);
      const current = await assignmentWorkflow.status(ctx, taskId);
      const fresh = await validateMappedUser(actor.erpUser);
      requireCapability(fresh, "admin:manage");
      if (current.taskId !== taskId || !/^[a-f0-9]{64}$/.test(current.version || ""))
        throw applicationError("The current native assignment version is unavailable.", 503);
      return { verified: true, erpSite, erpUser: actor.erpUser, taskId,
        expectedVersion: current.version, expiresMs: assignmentClock() + 24 * 60 * 60 * 1000 };
    },
  });
  const getAssignmentState = async (request, taskId) =>
    assignmentWorkflow.status(await assignmentContext(request), exactIdentifier(taskId, "ERP Task ID"));
  const getAssignmentRequest = async (request, requestId) =>
    assignmentWorkflow.commandStatus(await assignmentContext(request), requestId);
  const assignTask = async (request, taskId, rawBody) => {
    const ctx = await assignmentContext(request);
    if (!assignmentNativeReady()) throw applicationError("Native assignment is not enabled for this DEV target.", 503);
    const body = applicationBody(rawBody, ["requestId", "assignee", "action", "expectedVersion", "reason"]);
    if (externalTimeTracking()) {
      const before = await assignmentWorkflow.status(ctx, exactIdentifier(taskId, "ERP Task ID"));
      if (body.action === "REASSIGN" || before.nativeAssignments.some(row => row.assignee !== body.assignee))
        throw applicationError("Reassignment remains unavailable while the existing DevPulse timer boundary cannot be verified. Initial assignment is available for unassigned tasks.", 503);
    }
    const result = await assignmentWorkflow.execute(ctx, { ...body,
      taskId: exactIdentifier(taskId, "ERP Task ID"), channel: "PORTAL" });
    if (result?.verified === true && result.state === "VERIFIED") assignmentCatalog.invalidate();
    return result;
  };
  const getAssignmentOptions = async request => {
    const actor = await authorizeAssignment(request);
    const assignees = await applicationOwners(request);
    const rows = db.prepare("SELECT ticket_id,erp_task_id,approval_state FROM support_client_tickets WHERE erp_site=? ORDER BY created_ms,ticket_id").all(erpSite);
    const tasks = [];
    for (const row of rows) {
      const task = await getAccessibleTask(actor, row.erp_task_id);
      tasks.push({ id: task.name, title: task.subject || task.name, projectId: task.project,
        status: task.status, ticketId: row.ticket_id, approvalState: row.approval_state });
    }
    const current = await authorizeAssignment(request);
    if (current.erpUser !== actor.erpUser) throw applicationError("Support identity changed.", 403);
    return { ...identityPayload(current), tasks, assignees, complete: true,
      writesAvailable: assignmentNativeReady(),
      reassignmentAvailable: timerAvailable() && typeof internalTaskTimer.freezeAssignment === "function",
      ...(externalTimeTracking() ? { reassignmentUnavailableReason:
        "Existing DevPulse timers continue unchanged. Reassignment requires a verified timer handoff." } : {}) };
  };

  // A channel can supply a principal only through a server-owned context after
  // cryptographic transport verification and current contact/Admin readback.
  const verifyMessageBinding = async scope => {
    if (messagingTransport?.reviewed !== true || typeof messagingTransport.verifySenderBinding !== "function") {
      throw applicationError("Current authorized messaging contact references are unavailable.", 503);
    }
    const proof = await messagingTransport.verifySenderBinding(scope);
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser ||
        proof.channel !== scope.channel || proof.accountId !== scope.accountId ||
        proof.senderHash !== scope.senderHash || proof.current !== true) {
      throw applicationError("The sender no longer matches the authorized current contact reference.", 403);
    }
    return proof;
  };
  const messageAdmin = async scope => {
    await verifyMessageBinding(scope);
    const user = await validateMappedUser(exactIdentifier(scope.erpUser, "message ERP user"));
    requireCapability(user, "admin:manage");
    return { verified: true, erpSite, erpUser: user.erpUser, active: true, isAdmin: true };
  };
  const verifyAssignmentNotificationEvent = async scope => {
    if (!scope || scope.erpSite !== erpSite || !["W07_ASSIGNMENT", "INTERNAL_CREATE"].includes(scope.source))
      throw applicationError("The notification event source is invalid.", 403);
    const taskId = exactIdentifier(scope.taskId, "notification Task ID");
    const assignee = exactIdentifier(scope.assignee, "notification assignee");
    const eventId = exactIdentifier(scope.eventId, "notification event ID");
    if (scope.source === "W07_ASSIGNMENT") {
      const event = db.prepare("SELECT * FROM support_assignment_events WHERE erp_site=? AND event_id=?").get(erpSite, eventId);
      if (!event || event.task_id !== taskId || event.assignee !== assignee || event.actor !== scope.actor ||
          event.request_id !== scope.requestId || event.native_todo_id !== scope.nativeToDoId)
        throw applicationError("The notification does not match its durable verified assignment event.", 409);
      const actor = await validateMappedUser(event.actor);
      requireCapability(actor, "admin:manage");
      const ctx = Object.freeze({ erpSite, erpUser: actor.erpUser });
      trustedNotificationReadContexts.add(ctx);
      const current = await assignmentWorkflow.status(ctx, taskId);
      const nativeMatch = current.nativeAssignments?.length === 1 &&
        current.nativeAssignments[0].id === event.native_todo_id &&
        current.nativeAssignments[0].assignee === assignee;
      return { verified: true, erpSite, eventId, taskId, assignee, nativeToDoId: event.native_todo_id,
        version: current.version, current: current.state === "VERIFIED" && current.eventId === eventId &&
          current.assignee === assignee && nativeMatch };
    }
    const creator = exactIdentifier(scope.creator || scope.actor, "internal task creator");
    const requestId = exactIdentifier(scope.requestId, "internal task request ID");
    const row = db.prepare("SELECT * FROM support_internal_create_requests WHERE erp_site=? AND creator=? AND request_id=?")
      .get(erpSite, creator, requestId);
    const expectedEvent = "internal-assignment:" + createHash("sha256")
      .update(JSON.stringify([erpSite, creator, requestId, taskId, assignee])).digest("hex");
    if (!row || expectedEvent !== eventId || row.task_id !== taskId || row.assignee !== assignee ||
        row.creation_status !== "CREATED" || row.binding_status !== "BOUND" || row.assignment_status !== "CONFIRMED")
      throw applicationError("The notification does not match its committed internal assignment.", 409);
    const recipient = await validateMappedUser(assignee);
    requireCapability(recipient, "staff:tasks:read");
    const task = await getAccessibleTask(recipient, taskId);
    const payload = JSON.parse(row.payload_json);
    const project = await readNativeDocument("Project", task.project);
    if (task.project !== payload.projectId || project.name !== task.project || project.company !== row.company ||
        workItems.get(taskId)?.origin !== "INTERNAL")
      throw applicationError("Internal assignment notification scope changed.", 409);
    const assignments = await assignmentRowsForTask(taskId);
    const matching = assignments.filter(item => item.allocated_to === assignee);
    if (matching.length > 1) throw applicationError("Native internal assignment is ambiguous.", 409);
    const fresh = await validateMappedUser(assignee);
    requireCapability(fresh, "staff:tasks:read");
    const nativeToDoId = matching[0]?.name || scope.nativeToDoId || null;
    const current = matching.length === 1 && !/^(completed|closed|cancelled|canceled)$/i.test(task.status || "");
    return { verified: true, erpSite, eventId, taskId, assignee, nativeToDoId,
      version: createHash("sha256").update(JSON.stringify({ eventId, taskId, assignee,
        nativeToDoId, status: task.status, assignments })).digest("hex"), current };
  };
  const messaging = createSupportMessagingService({ db, erpSite, assignment: assignmentWorkflow,
    transport: messagingTransport || {}, onAssignmentVerified: () => assignmentCatalog.invalidate(),
    identity: {
      verifyAdmin: messageAdmin,
      verifyAssignmentEvent: verifyAssignmentNotificationEvent,
      resolveSender: async scope => {
        if (messagingTransport?.reviewed !== true || typeof messagingTransport.resolveSender !== "function") {
          throw applicationError("Authorized messaging sender references are unavailable.", 503);
        }
        const proof = await messagingTransport.resolveSender(scope);
        if (proof?.verified !== true || proof.erpSite !== erpSite || proof.channel !== scope.channel ||
            proof.accountId !== scope.accountId || proof.senderId !== scope.senderId) {
          throw applicationError("Exact message sender mapping is unavailable.", 403);
        }
        const user = await validateMappedUser(exactIdentifier(proof.erpUser, "message ERP user"));
        requireCapability(user, "admin:manage");
        return proof;
      },
      createContext: async scope => {
        const binding = { ...scope, channel: scope.channel.toLowerCase() };
        await messageAdmin(binding);
        const ctx = Object.freeze({ erpSite, erpUser: scope.erpUser, messageBinding: Object.freeze(binding) });
        trustedMessageContexts.add(ctx);
        return ctx;
      },
      resolveAssignee: async (ctx, query) => {
        await assignmentActor(ctx);
        await getAccessibleTask(await assignmentActor(ctx), exactIdentifier(query.taskId, "message Task ID"));
        const people = await applicationOwners(null);
        const text = String(query.query || "").trim().toLocaleLowerCase("en");
        const candidates = people.filter(person => query.exact ? person.erpUser === query.query :
          person.erpUser.toLocaleLowerCase("en") === text || person.fullName.toLocaleLowerCase("en") === text ||
          person.fullName.toLocaleLowerCase("en").split(/\s+/)[0] === text);
        await assignmentActor(ctx);
        return { complete: true, candidates: candidates.map(person => ({ erpUser: person.erpUser,
          label: person.fullName || person.erpUser, enabled: true, enrolled: true })) };
      },
      verifyRecipient: async scope => {
        const user = await validateMappedUser(exactIdentifier(scope.erpUser, "recipient ERP user"));
        requireCapability(user, scope.kind === "ACK" ? "admin:manage" : "staff:tasks:read");
        return { verified: true, erpSite, erpUser: user.erpUser, active: true,
          isAdmin: user.isSupportAdmin, isAssignee: user.capabilities.includes("staff:tasks:read") };
      },
    } });
  const getMessagingState = async request => {
    const actor = await authorizeAssignment(request);
    return { ...identityPayload(actor), ...messaging.configuration(),
      ...(messagingIntegration ? { transport: messagingIntegration.configuration() } : {}) };
  };

  const supportRelay = typeof relayFactory === "function" ? relayFactory({ erpSite }) : null;
  const commandIdentity = async scope => {
    const current = await timeIdentity(scope);
    return { verified: true, erpSite, erpUser: current.erpUser, isStaff: true, isAdmin: current.isSupportAdmin };
  };
  const commandCatalog = async scope => {
    const current = await timeIdentity(scope), catalog = await personalCatalog(current);
    if (!supportAssignmentRowsActionable(catalog)) throw applicationError("The current command catalog could not be verified.", 503);
    const internal = await getInternalTaskOptions(scope.request);
    const timer = timerAvailable() ? await internalTaskTimer.status(scope) : { active: [], history: [] };
    const activityCatalog = timerAvailable() ? await internalTaskTimer.listActivities(scope) : { activities: [] };
    const multi = internalTaskTimer?.multiTime ? await internalTaskTimer.multiTime.status(scope) : { active: [], history: [], manualAvailable: false };
    const assignment = current.isSupportAdmin ? await getAssignmentOptions(scope.request) : { tasks: [], assignees: [] };
    const readableTasks = catalog.tasks.filter(row => row.available);
    const taskIds = [...new Set([...readableTasks.map(row => row.id), ...assignment.tasks.map(row => row.id)])];
    if (taskIds.length > 200) throw applicationError("The voice command catalog is too large; use the manual filtered task controls.", 503);
    // Readable/historical tasks are not necessarily assignable. A completed
    // personal task must not prevent unrelated help, reports or timer commands.
    // Only current active projects and nonterminal rows are advertised for
    // assignment; the selected task is re-authorized before its version is bound.
    const terminal = value => /^(completed|closed|resolved|done|cancelled|canceled|hold|on hold|on-hold|held)$/i.test(value || "");
    const reviewedProjects = new Set(supportAssignmentProjectIds(assignmentContract));
    const assignmentRows = current.isSupportAdmin && assignment.writesAvailable
      ? [...new Map([...readableTasks, ...assignment.tasks].filter(row =>
        row.available !== false && typeof row.status === "string" && row.status.trim() &&
        !terminal(row.status) && reviewedProjects.has(row.projectId)).map(row => [row.id, row])).values()] : [];
    const projectStates = new Map(catalog.projects.map(project => [project.id, project]));
    const missingProjects = [...new Set(assignmentRows.map(row => row.projectId))].filter(id => !projectStates.has(id));
    for (const [id, project] of await readPool(missingProjects, async id => {
      try {
        const value = await readNativeDocument("Project", id);
        if (!value || value.name !== id) throw applicationError("Assignment Project identity could not be verified.", 503);
        return [id, { id, company: value.company, status: value.status, isActive: value.is_active === "Yes" }];
      } catch (error) {
        // A project unavailable in the read scope is never advertised for an
        // assignment. Other current readable/historical tasks remain usable.
        if ([403, 404].includes(error.status)) return [id, null];
        throw error;
      }
    })) projectStates.set(id, project);
    const assignmentTaskIds = assignmentRows.filter(row => {
      const project = projectStates.get(row.projectId);
      return project?.isActive === true && typeof project.company === "string" && project.company.trim() &&
        typeof project.status === "string" && project.status.trim() && !terminal(project.status);
    }).map(row => row.id);
    const fresh = await timeIdentity(scope);
    if (fresh.isSupportAdmin !== current.isSupportAdmin) throw applicationError("Command permissions changed.", 403);
    return { complete: true, erpSite, erpUser: current.erpUser, taskIds, assignmentTaskIds,
      activityNames: activityCatalog.activities.map(activity => activity.name),
      startableTaskIds: catalog.tasks.filter(row => row.canStart).map(row => row.id),
      manualTaskIds: multi.manualAvailable ? readableTasks.map(row => row.id) : [],
      projectIds: internal.creationAvailable ? internal.projects.map(row => row.id) : [],
      applicationIds: internal.creationAvailable ? internal.applications.map(row => row.id) : [],
      timerIds: [...new Set([...timer.active, ...timer.history, ...multi.active, ...multi.history].map(row => row.id))],
      assigneeIds: assignment.assignees.map(row => row.erpUser),
      reportUserIds: current.isSupportAdmin ? (await applicationOwners(scope.request)).map(row => row.erpUser) : [current.erpUser],
      tasks: readableTasks.map(row => ({ id: row.id, title: row.title, projectId: row.projectId, application: row.application })),
      assignees: assignment.assignees };
  };
  const commandManual = async (scope, command, reconcileOnly = false) => {
    await timeIdentity(scope);
    const plan = command.input, id = command.requestId;
    const wrap = value => ({ ...value, erpSite, erpUser: scope.erpUser });
    if (plan.action === "REPORT") return queryTimeReport(scope.request, plan.filters);
    if (["ASSIGN", "REASSIGN"].includes(plan.action)) {
      return wrap(reconcileOnly ? await getAssignmentRequest(scope.request, id) : await assignTask(scope.request, plan.taskId,
        { requestId: id, action: plan.action, assignee: plan.assignee, expectedVersion: plan.expectedVersion,
          ...(plan.reason ? { reason: plan.reason } : {}) }));
    }
    if (plan.action === "INTERNAL_CREATE") {
      const value = reconcileOnly ? await getInternalTaskRequest(scope.request, id) : await createInternalTask(scope.request,
        { requestId: id, projectId: plan.projectId, applicationId: plan.applicationId,
          subject: plan.subject, details: plan.details || plan.subject, start: plan.start, priority: "Medium" });
      const result = value.result || value;
      return wrap({ ...value, verified: result.creation?.status === "CREATED" && result.binding?.status === "BOUND" &&
        result.assignment?.status === "CONFIRMED" && (!plan.start || result.timer?.status === "STARTED") });
    }
    const state = timerAvailable() ? await internalTaskTimer.status(scope) : { active: [], history: [] };
    const multi = internalTaskTimer?.multiTime ? await internalTaskTimer.multiTime.status(scope) : { active: [], history: [] };
    if (["PAUSE", "RESUME", "STOP"].includes(plan.action)) {
      const shared = [...multi.active, ...multi.history].find(row => row.id === plan.timerId && row.mode === "SHARED");
      if (reconcileOnly) {
        const existing = shared || [...state.active, ...state.history].find(row => row.id === plan.timerId);
        if (plan.action === "STOP") return wrap(shared ? await multiTimeAction(scope.request, "shared", plan.timerId, "reconcile")
          : await timeAction(scope.request, plan.timerId, "reconcile"));
        return wrap({ ...existing, verified: Boolean(existing && (plan.action === "PAUSE" ? existing.status === "paused" : existing.status === "running")) });
      }
      return wrap(shared ? await multiTimeAction(scope.request, "shared", plan.timerId, plan.action.toLowerCase())
        : await timeAction(scope.request, plan.timerId, plan.action.toLowerCase()));
    }
    if (reconcileOnly) {
      if (plan.action === "MANUAL_TIME") return wrap(await multiTimeAction(scope.request, "manual", id, "reconcile"));
      const existing = ["START", "INDEPENDENT_START"].includes(plan.action)
        ? await internalTaskTimer?.requestStatus?.(scope, id)
        : await internalTaskTimer?.multiTime?.requestStatus?.(scope, id);
      return wrap(existing || { verified: false, state: "PENDING", requestId: id });
    }
    const catalog = await personalCatalog(await timeIdentity(scope));
    const task = taskId => {
      const row = catalog.tasks.find(value => value.id === taskId);
      if (!row?.application?.id) throw applicationError("A current primary application is required.", 409);
      return { taskId, projectId: row.projectId, applicationId: row.application.id };
    };
    if (["START", "INDEPENDENT_START"].includes(plan.action)) {
      const selected = task(plan.taskId), input = { requestId: id, taskId: selected.taskId, applicationId: selected.applicationId,
        activity: plan.activity, description: plan.description };
      return wrap(plan.action === "START" ? await startTime(scope.request, input) : await multiTimeCommand(scope.request, "independent", input));
    }
    if (["SHARED_START", "MANUAL_TIME"].includes(plan.action)) {
      const input = { requestId: id, tasks: plan.taskIds.map((value, index) => ({ ...task(value), weight: plan.weights?.[index] || 1 })),
        activity: plan.activity, description: plan.description,
        ...(plan.action === "MANUAL_TIME" ? { minutes: plan.minutes, endedAt: plan.endedAt } : {}) };
      return wrap(await multiTimeCommand(scope.request, plan.action === "MANUAL_TIME" ? "manual" : "shared", input));
    }
    throw applicationError("This command requires the manual controls.", 422);
  };
  const commandWorkflow = supportRelay?.available ? createSupportVoiceTextWorkflow({ db, erpSite, providers: {
    projectId: supportRelay.projectId, authorize: commandIdentity, catalog: commandCatalog,
    plan: (scope, input) => supportRelay.plan(scope, input), supportsIdempotency: true,
    readAssignmentVersion: async (scope, taskId) => {
      const value = await getAssignmentState(scope.request, taskId);
      return { verified: true, erpSite, erpUser: scope.erpUser, taskId: value.taskId, version: value.version };
    },
    executeManual: (scope, command) => commandManual(scope, command),
    reconcileManual: (scope, command) => commandManual(scope, command, true),
  } }) : null;
  const getCommandOptions = async request => ({ ...identityPayload(await authorizeTime(request)),
    available: Boolean(commandWorkflow), manualFallback: true, languages: ["en-US", "ur-PK"],
    ...(externalTimeTracking() ? { externalTimeTracking: externalTimeTracking() } : {}),
    unavailableReason: commandWorkflow ? "" : "REVIEWED_EXISTING_SUPPORT_RELAY_NOT_CONFIGURED" });
  const requireCommandWorkflow = () => {
    if (!commandWorkflow) throw applicationError("The reviewed existing Support relay is not configured. Use manual controls.", 503);
    return commandWorkflow;
  };
  const interpretCommand = async (request, rawBody) => requireCommandWorkflow().interpret(await timeContext(request),
    applicationBody(rawBody, ["requestId", "channel", "text"]));
  const executeCommand = async (request, rawBody) => requireCommandWorkflow().execute(await timeContext(request),
    applicationBody(rawBody, ["requestId", "planHash", "confirmed"]));
  const getCommandStatus = async (request, requestId) => requireCommandWorkflow().status(await timeContext(request), requestId);

  const speech = createSupportSpeechService({ erpSite, configuration: speechConfiguration,
    expectedEnvironment: nativeEnvironment,
    executor: speechExecutor, referenceVerifier: speechReferenceVerifier,
    authorizeStaff: async request => {
      const current = await requireSession(request);
      requireCapability(current, "staff:tasks:read");
      return { ...current, erpSite };
    } });
  const platforms = createSupportPlatformService({ rootDir, erpSite, configuration: platformConfiguration,
    expectedEnvironment: nativeEnvironment, expectedOrigin: runtimePublicOrigin,
    applicationId: nativeMutationRuntimeIdentity?.applicationId || null,
    assetRoot: platformAssetRoot, downloadManifestFile: platformDownloadsManifestFile, downloadRoot: platformDownloadsRoot,
    authorizeStaff: async request => {
      const current = await requireSession(request);
      requireCapability(current, "staff:tasks:read");
      return { ...current, erpSite };
    } });

  const service = {
    enabled: true, erpSite, platforms, speech, messagingSettings,
    login, logout,
    authorizeTaskStatus, getTaskStatusOptions, changeTaskStatus, getTaskStatusRequest, listTaskStatusRequests,
    taskStatusReadiness: () => taskStatusWorkflow.readiness(),
    overview,
    createTask, authorizeClientIntake, getClientIntake, getClientIntakeExceptions, processTicketNotifications, recordTicketNotificationReceipt,
    getTaskActivity,
    addTaskReply,
    notifyTaskAssignees,
    requireSession,
    myTasks, getTask, taskList, exportTasks, getTaskAttachments, downloadAttachment,
    listApplications, createApplication, updateApplication, getTaskApplication, updateTaskApplication,
    getInternalTaskOptions, createInternalTask, getInternalTaskRequest, retryInternalTask,
    authorizeAssignment, getAssignmentOptions, getAssignmentState, getAssignmentRequest, assignTask,
    authorizeTime, getTimeState, startTime, timeAction, multiTimeCommand, multiTimeAction,
    getReportOptions, queryTimeReport, exportTimeReport,
    getCommandOptions, interpretCommand, executeCommand, getCommandStatus,
    getMessagingState, messagingReadiness: messaging.configuration, receiveWhatsApp: messaging.receiveWhatsApp,
    processSupportAssignmentNotifications: messaging.processAssignmentEvents,
    receiveSupportRelayWhatsApp: messaging.receiveRelayWhatsApp,
    receiveTrustedEmail: messaging.receiveEmail, runSupportEmailInbox: messaging.runInbox,
    bindTicketCreatedMessageReceipt: messaging.registerTicketCreatedReceipt,
    processSupportReplies: messaging.processReplies, processSupportMessageDeliveries: messaging.processDeliveries,
    createMessagingWorker: ({ beginWork, endWork } = {}) => {
      if (!messagingIntegration) return null;
      if (!messagingWorker) messagingWorker = createSupportMessagingWorker({
        db, erpSite, environment: nativeEnvironment, messaging: messagingIntegration, service,
        configuration: messagingIntegration.workerConfiguration,
        beginWork, endWork, clock: assignmentClock,
      });
      return messagingWorker;
    },
    quiesceRuntime: (reason, deadlineMs) => {
      messagingWorker?.stop();
      return typeof internalTaskTimer?.quiesce === "function"
        ? internalTaskTimer.quiesce({ reason, ...(deadlineMs === undefined ? {} : { deadlineMs }) })
        : { verified: false, available: false, code: "DEV_TIMER_NOT_CONFIGURED", nativeWrites: 0 };
    },
    close: () => {
      erpTransport.close();
      messagingWorker?.stop();
      reportService.clear(); internalTaskTimer?.close?.(); messagingIntegration?.close?.(); db.close();
    },
    // Official ERPNext reset page manages email links and password security.
    recoveryUrl: baseUrl + "/login#forgot",
    recoveryMessage: "Reset your ERPNext password on the official ERPNext page. Use the email address on your ERPNext User record, then return here to sign in.",
  };
  return service;
}
