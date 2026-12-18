import { resolveSupportTimeIdentity, allowNullableSupportEmployee } from "./support-time-identity.js";
import { verifiedSupportWriterOwnership, assertSupportLocalTimeMutation } from "./support-dev-ledger-ownership.js";
import { createHash } from "node:crypto";
import { TimeSessionService } from "./vendor/devpulse/time-session-service.mjs";
import { createSupportTimeIntentWriter, MAX_SUPPORT_NATIVE_TIME_ROWS } from "./support-time-writer.js";
export { verifySupportTimesheet } from "./support-time-writer.js";

// Adapt the existing DevPulse state machine, not a second timesheet ledger.
// This module never opens a database, changes DevPulse, or starts a worker.
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
// Use only after exact request lookup and before any clock/intent is created.
// This is a rejection of this attempt, not permission to discard a prior unknown
// response. Consumers must preserve uncertainty from any earlier dispatch.
export function supportTimerStartConflict(scope, input, mode, message) {
  return Object.assign(new Error(message), { status: 409, timer: {
    schemaVersion: 1, outcome: "NOT_STARTED", reason: "ACTIVE_TIMER_CONFLICT", verified: true,
    erpSite: scope.erpSite, erpUser: scope.erpUser, requestId: input.requestId, mode,
    ...(mode === "SHARED" ? { tasks: input.tasks.map(task => ({ ...task })) }
      : { taskId: input.taskId, applicationId: input.applicationId }),
  } });
}
const sha = value => createHash("sha256").update(value).digest("hex");
const exact = (value, label, max = 180) => {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) {
    fail(422, "Invalid " + label + ".");
  }
  return value;
};
const utcSecond = value => Math.floor(value / 1000) * 1000;
const parseJson = value => value ? JSON.parse(value) : null;
export function createSupportDevPulseTimer({ erpSite, store = null, providers = {}, writerConfigured = false,
  ledgerId = null, writerId = "support-v2" } = {}) {
  erpSite = exact(erpSite, "ERP site", 500).replace(/\/$/, "");
  const necessary = ["validate", "assertWriter", "listActivities", "createTimesheet", "readTimesheet", "readNativeTimeSchema"];
  const available = Boolean(writerConfigured && store?.db && ledgerId && necessary.every(key => typeof providers[key] === "function"));
  const unavailable = () => fail(503, "The authoritative DevPulse timer writer is not configured for this DEV environment.");
  if (!available) return Object.freeze({
    available: false, supportsIdempotency: false, supportsIndependent: false, start: unavailable, pause: unavailable, resume: unavailable,
    stop: unavailable, reconcile: unavailable, requestStatus: unavailable, listActivities: unavailable, freezeAssignment: unavailable,
    supportsTaskStatusInterlock: false, assertTaskStatusIdle: unavailable,
    status: async () => ({ available: false, complete: false, active: [], history: [],
      unavailableReason: "AUTHORITATIVE_TIMER_NOT_CONFIGURED" }),
  });
  exact(ledgerId, "ledger identity"); exact(writerId, "writer identity");
  const db = store.db;
  const assertLocalMutation = scope => assertSupportLocalTimeMutation(providers, scope, { erpSite, ledgerId, writerId });
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_devpulse_ledger_identity(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), erp_site TEXT NOT NULL, ledger_id TEXT NOT NULL,
      writer_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS support_timer_requests(
      erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,request_id TEXT NOT NULL,payload_hash TEXT NOT NULL,
      session_id TEXT NOT NULL,created_ms INTEGER NOT NULL,
      PRIMARY KEY(erp_site,erp_user,request_id),UNIQUE(session_id));
    CREATE TABLE IF NOT EXISTS support_timer_bindings(
      session_id TEXT PRIMARY KEY,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,company TEXT NOT NULL,
      task_id TEXT NOT NULL,project_id TEXT NOT NULL,application_id TEXT NOT NULL,application_json TEXT NOT NULL,
      employee TEXT,activity TEXT NOT NULL,description TEXT NOT NULL,
      assignment_json TEXT NOT NULL,created_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS support_timer_saves(
      session_id TEXT PRIMARY KEY,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,body_json TEXT NOT NULL,
      body_hash TEXT NOT NULL,correlation TEXT NOT NULL,seconds INTEGER NOT NULL CHECK(seconds>=0),
      state TEXT NOT NULL CHECK(state IN ('PENDING','DISPATCHED','UNCERTAIN','VERIFIED','ZERO_DURATION')),
      timesheet TEXT,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS support_timer_assignment_fences(
      erp_site TEXT NOT NULL,request_id TEXT NOT NULL,task_id TEXT NOT NULL,previous_assignee TEXT NOT NULL,
      payload_hash TEXT NOT NULL,payload_json TEXT NOT NULL,receipt_json TEXT NOT NULL,created_ms INTEGER NOT NULL,
      PRIMARY KEY(erp_site,request_id));
    CREATE TRIGGER IF NOT EXISTS support_timer_assignment_fence_immutable
      BEFORE UPDATE ON support_timer_assignment_fences BEGIN SELECT RAISE(ABORT,'Assignment fence is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS support_timer_assignment_fence_no_delete
      BEFORE DELETE ON support_timer_assignment_fences BEGIN SELECT RAISE(ABORT,'Assignment fence evidence must be preserved'); END;
    CREATE TABLE IF NOT EXISTS support_timer_audit(
      id INTEGER PRIMARY KEY AUTOINCREMENT,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,
      session_id TEXT,event TEXT NOT NULL,detail TEXT,created_ms INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS support_timer_binding_immutable
      BEFORE UPDATE ON support_timer_bindings BEGIN SELECT RAISE(ABORT,'Timer attribution is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS support_timer_request_immutable
      BEFORE UPDATE ON support_timer_requests BEGIN SELECT RAISE(ABORT,'Timer request is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS support_timer_save_intent_immutable
      BEFORE UPDATE OF erp_site,erp_user,body_json,body_hash,correlation,seconds ON support_timer_saves
      BEGIN SELECT RAISE(ABORT,'Frozen SaveIntent is immutable'); END;
  `);
  if (!db.prepare("PRAGMA table_info(support_timer_bindings)").all().some(column => column.name === "mode")) {
    db.exec("ALTER TABLE support_timer_bindings ADD COLUMN mode TEXT NOT NULL DEFAULT 'SINGLE' CHECK(mode IN ('SINGLE','INDEPENDENT'))");
  }
  if (!db.prepare("PRAGMA table_info(support_timer_bindings)").all().some(column => column.name === "native_schema_json")) {
    db.exec("ALTER TABLE support_timer_bindings ADD COLUMN native_schema_json TEXT");
  }
  if (!db.prepare("PRAGMA table_info(support_timer_bindings)").all().some(column => column.name === "identity_json")) {
    db.exec("ALTER TABLE support_timer_bindings ADD COLUMN identity_json TEXT");
  }
  allowNullableSupportEmployee(db, "support_timer_bindings");
  db.prepare("INSERT OR IGNORE INTO support_devpulse_ledger_identity VALUES(1,?,?,?)").run(erpSite, ledgerId, writerId);
  const identity = db.prepare("SELECT * FROM support_devpulse_ledger_identity WHERE singleton=1").get();
  if (identity.erp_site !== erpSite || identity.ledger_id !== ledgerId || identity.writer_id !== writerId) {
    fail(503, "Timer ledger identity does not match the configured site and sole writer.");
  }
  const now = () => utcSecond(store.now());
  const scopeOf = value => {
    if (!value || value.erpSite !== erpSite) fail(401, "A current site-bound staff identity is required.");
    exact(value.erpUser, "ERP user", 180);
    return value;
  };
  const audit = (scope, id, event, detail = null) => db.prepare(
    "INSERT INTO support_timer_audit(erp_site,erp_user,session_id,event,detail,created_ms) VALUES(?,?,?,?,?,?)"
  ).run(erpSite, scope.erpUser, id || null, event, detail, now());
  const binding = (scope, id) => {
    exact(id, "timer ID");
    const value = db.prepare("SELECT * FROM support_timer_bindings WHERE session_id=? AND erp_site=? AND erp_user=?")
      .get(id, erpSite, scope.erpUser);
    if (!value || !store.get(id, scope.erpUser)) fail(404, "Timer not found.");
    return value;
  };
  const saved = id => db.prepare("SELECT * FROM support_timer_saves WHERE session_id=?").get(id) || null;

  const statusGuardConfigured = typeof providers.captureTaskStatusGuard === "function" ||
    typeof providers.assertTaskStatusGuard === "function";
  const statusGuardAvailable = typeof providers.captureTaskStatusGuard === "function" &&
    typeof providers.assertTaskStatusGuard === "function";
  const supportsTaskStatusInterlock = statusGuardAvailable && typeof providers.assertLocalWriter === "function";
  const statusTimeFailure = (code, message, status = 409) => {
    throw Object.assign(new Error(message), { status, code });
  };
  const checkedStatusGuard = (taskId, guard) => {
    if (guard?.then) Promise.resolve(guard).catch(() => {});
    if (!guard || guard.then || guard.taskId !== taskId ||
        !Number.isSafeInteger(guard.generation) || guard.generation < 0) {
      statusTimeFailure("TASK_STATUS_TIME_GUARD_REQUIRED",
        "The Task changed while time was being prepared. Refresh its status and try again.");
    }
    return guard;
  };
  // These callbacks are private server seams. Browser input is never a guard.
  const captureTaskStatusGuard = (raw, taskId) => {
    scopeOf(raw); exact(taskId, "Task");
    if (!statusGuardConfigured) return null;
    if (!statusGuardAvailable) statusTimeFailure("TASK_STATUS_TIME_INTERLOCK_UNAVAILABLE",
      "Task status and time coordination are unavailable.", 503);
    return checkedStatusGuard(taskId, providers.captureTaskStatusGuard(taskId));
  };
  const assertTaskStatusGuard = (raw, taskId, guard) => {
    scopeOf(raw); exact(taskId, "Task");
    if (!statusGuardConfigured) return;
    if (!statusGuardAvailable) statusTimeFailure("TASK_STATUS_TIME_INTERLOCK_UNAVAILABLE",
      "Task status and time coordination are unavailable.", 503);
    const result = providers.assertTaskStatusGuard(taskId, checkedStatusGuard(taskId, guard));
    if (result?.then) {
      Promise.resolve(result).catch(() => {});
      statusTimeFailure("TASK_STATUS_TIME_INTERLOCK_UNAVAILABLE",
        "Task status verification is unavailable. Refresh before recording time.", 503);
    }
  };
  const assertTaskStatusIdle = (raw, supplied) => {
    const scope = scopeOf(raw), taskId = exact(supplied?.taskId, "Task");
    const projectId = exact(supplied?.projectId, "Project"), company = exact(supplied?.company, "Company");
    if (!supportsTaskStatusInterlock) statusTimeFailure("TASK_STATUS_TIME_INTERLOCK_UNAVAILABLE",
      "The authoritative time writer cannot verify this Task is ready to close.", 503);
    assertLocalMutation(scope);
    const unknown = () => statusTimeFailure("TASK_STATUS_TIME_UNVERIFIED",
      "Recorded time requires review before this Task can close.", 503);
    const busy = () => statusTimeFailure("TASK_STATUS_TIME_PENDING",
      "Finish or reconcile recorded time for this Task before closing it.");
    const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
    const boundedJson = column => "CASE WHEN length(" + column + ")<=65536 THEN " + column + " ELSE NULL END";
    let inspected = 0;
    const selection = (encoded, field) => {
      if (++inspected > 10000 || typeof encoded !== "string") unknown();
      let value;
      try { value = JSON.parse(encoded); } catch { unknown(); }
      const tasks = field === "taskId" && !Array.isArray(value) ? value?.tasks : value;
      if (!Array.isArray(tasks) || !tasks.length || tasks.length > 8 ||
          tasks.some(task => !task || typeof task[field] !== "string" || !task[field] ||
            task[field] !== task[field].trim() || task[field].length > 180 ||
            /[\u0000-\u001f\u007f]/u.test(task[field])) ||
          new Set(tasks.map(task => task[field])).size !== tasks.length) unknown();
      return tasks.some(task => task[field] === taskId);
    };
    // Scan every owner; a personal UI snapshot is not an inactivity proof.
    // Keep selected JSON bounded and streaming, and never return another user's rows.
    try {
      for (const row of db.prepare("SELECT s.user,s.task,s.project,s.status,b.erp_site,b.erp_user,b.task_id," +
          "b.project_id,b.company,b.mode FROM sessions s LEFT JOIN support_timer_bindings b ON b.session_id=s.id " +
          "WHERE s.status IS NULL OR s.status NOT IN ('completed','discarded')").iterate()) {
        if (++inspected > 10000 || row.erp_site !== erpSite || row.erp_user !== row.user ||
            !["running", "paused", "syncing", "needs_review"].includes(row.status) ||
            !["SINGLE", "INDEPENDENT"].includes(row.mode) || row.task_id !== row.task || row.project_id !== row.project ||
            [row.erp_user, row.task_id, row.project_id, row.company].some(value =>
              typeof value !== "string" || !value || value !== value.trim() || value.length > 180 ||
              /[\u0000-\u001f\u007f]/u.test(value))) unknown();
        if (row.task_id === taskId) busy();
      }
      const matchedMulti = (row, mode) => {
        if (row.erp_site !== erpSite || row.erp_user !== row.user || row.mode !== mode ||
            typeof row.company !== "string" || !row.company || row.company !== row.company.trim() ||
            row.company.length > 180 || /[\u0000-\u001f\u007f]/u.test(row.company)) unknown();
        const rawMatch = selection(row.tasks_json, "task"), boundMatch = selection(row.bound_tasks_json, "taskId");
        const rawTasks = JSON.parse(row.tasks_json), boundTasks = JSON.parse(row.bound_tasks_json);
        if (rawTasks.length !== boundTasks.length || rawTasks.some(raw => boundTasks.filter(bound =>
            bound.taskId === raw.task && bound.projectId === raw.project &&
            typeof bound.projectId === "string" && bound.projectId &&
            bound.projectId === bound.projectId.trim() && bound.projectId.length <= 180).length !== 1)) unknown();
        return rawMatch || boundMatch;
      };
      if (has("shared_sessions")) {
        for (const row of db.prepare("SELECT s.user,s.status,b.erp_site,b.erp_user,b.mode,b.company," +
            boundedJson("s.tasks_json") + " AS tasks_json," + boundedJson("b.tasks_json") +
            " AS bound_tasks_json FROM shared_sessions s LEFT JOIN support_multi_time_bindings b ON b.session_id=s.id " +
            "WHERE s.status IS NULL OR s.status NOT IN ('completed','discarded')").iterate()) {
          if (!["running", "paused", "syncing", "needs_review"].includes(row.status)) unknown();
          if (matchedMulti(row, "SHARED")) busy();
        }
      }
      if (has("shared_manual_requests")) {
        for (const row of db.prepare("SELECT s.user,s.status,b.erp_site,b.erp_user,b.mode,b.company," +
            boundedJson("s.tasks_json") + " AS tasks_json," + boundedJson("b.tasks_json") +
            " AS bound_tasks_json FROM shared_manual_requests s LEFT JOIN support_multi_time_bindings b " +
            "ON b.erp_site=? AND b.erp_user=s.user AND b.request_id=s.request_key AND b.mode='MANUAL' " +
            "WHERE s.status IS NULL OR s.status NOT IN ('completed','discarded')").iterate(erpSite)) {
          if (!["pending", "syncing", "needs_review"].includes(row.status)) unknown();
          if (matchedMulti(row, "MANUAL")) busy();
        }
      }
      const multiExists = has("support_multi_time_bindings");
      for (const intent of db.prepare("SELECT session_id,erp_site,erp_user FROM support_timer_saves " +
          "WHERE state IS NULL OR state NOT IN ('VERIFIED','ZERO_DURATION')").iterate()) {
        if (++inspected > 10000 || intent.erp_site !== erpSite) unknown();
        const single = db.prepare("SELECT task_id,project_id,company,mode,erp_site,erp_user FROM support_timer_bindings WHERE session_id=?")
          .get(intent.session_id);
        const multi = multiExists ? db.prepare("SELECT erp_site,erp_user," + boundedJson("tasks_json") +
          " AS tasks_json FROM support_multi_time_bindings WHERE session_id=?").get(intent.session_id) : null;
        if (Boolean(single) === Boolean(multi)) unknown();
        const binding = single || multi;
        if (binding.erp_site !== erpSite || binding.erp_user !== intent.erp_user) unknown();
        if (single && (!["SINGLE", "INDEPENDENT"].includes(single.mode) ||
            [single.task_id, single.project_id, single.company].some(value => typeof value !== "string" ||
              !value || value !== value.trim() || value.length > 180 || /[\u0000-\u001f\u007f]/u.test(value)))) unknown();
        if (single ? single.task_id === taskId : selection(multi.tasks_json, "taskId")) busy();
      }
      if (has("support_manual_intakes")) {
        for (const row of db.prepare("SELECT erp_site," + boundedJson("payload_json") +
            " AS payload_json FROM support_manual_intakes WHERE state IS NULL OR state!='RECORDED'").iterate()) {
          if (row.erp_site !== erpSite) unknown();
          if (selection(row.payload_json, "taskId")) busy();
        }
      }
    } catch (error) {
      if (["TASK_STATUS_TIME_PENDING", "TASK_STATUS_TIME_UNVERIFIED"].includes(error?.code)) throw error;
      unknown();
    }
    // No awaits occur between ownership validation, this complete scan and return.
    return Object.freeze({ verified: true, complete: true, erpSite, taskId, projectId, company,
      ledgerId, writerId, noUnresolvedTime: true });
  };

  const assertWriter = async scope => {
    const result = await providers.assertWriter(scope);
    if (!verifiedSupportWriterOwnership(result) ||
        result.erpSite !== erpSite || result.ledgerId !== ledgerId || result.writerId !== writerId) {
      fail(503, "Exclusive ownership of the authoritative timer writer is not verified.");
    }
    return result;
  };
  const validate = async (scope, stage, values = {}) => {
    const result = await providers.validate(scope, { stage, ...values });
    if (result?.verified !== true || result.erpSite !== erpSite || result.erpUser !== scope.erpUser) {
      fail(403, "Current staff identity and timer authorization could not be verified.");
    }
    if (stage === "start" || stage === "resume") {
      const assignment = result.assignment;
      if (result.approved !== true || result.taskId !== values.taskId || result.projectId !== values.projectId ||
          !assignment?.name || assignment.reference_type !== "Task" || assignment.reference_name !== values.taskId ||
          assignment.allocated_to !== scope.erpUser || assignment.status !== "Open" ||
          ["pending review", "completed", "cancelled", "on hold"].includes(String(result.taskStatus || "").toLowerCase())) {
        fail(403, "Only an approved unfinished Task with your verified open native assignment can start or resume.");
      }
      if (!result.application?.applicationId || result.application.applicationId !== values.applicationId ||
          !result.application.name || !result.application.category || !result.company) {
        fail(422, "A verified application and company mapping is required.");
      }
      const nativeSchema = values.nativeSchema || parseJson(values.binding?.native_schema_json);
      return { ...result, timeIdentity: resolveSupportTimeIdentity(scope, result, nativeSchema) };
    }
    return result;
  };
  const nativeWriter = createSupportTimeIntentWriter({ db, erpSite, now,
    providers: { ...providers, assertWriter } });
  // Trusted server seam: the authenticated Admin remains the actor. The
  // previous assignee is immutable command data, never a fabricated login.
  const assignmentFences = (owner, taskId = null) => db.prepare(
    "SELECT * FROM support_timer_assignment_fences WHERE erp_site=? AND previous_assignee=?" +
      (taskId ? " AND task_id=?" : "") + " ORDER BY created_ms,request_id")
    .all(erpSite, owner, ...(taskId ? [taskId] : []));
  const assertAssignmentEligibility = (raw, taskId, assignment, taskStatusGuard) => {
    const scope = scopeOf(raw);
    exact(taskId, "Task");
    assertTaskStatusGuard(scope, taskId, taskStatusGuard);
    if (!assignment?.name) fail(403, "A current native ToDo is required.");
    for (const fence of assignmentFences(scope.erpUser, taskId)) {
      if (parseJson(fence.payload_json).toDoIds.includes(assignment.name)) {
        fail(409, "This native assignment was frozen for a reviewed handoff. A genuinely new eligible assignment is required.");
      }
    }
  };
  const assertAssignmentSaveAllowed = (raw, id) => {
    const scope = scopeOf(raw);
    for (const fence of assignmentFences(scope.erpUser)) {
      if (parseJson(fence.receipt_json).issues.some(issue => issue.sessionId === id)) {
        fail(409, "Captured time crosses an uncertain assignment boundary. Preserve the immutable intent and obtain native-audit review.");
      }
    }
  };
  const assignmentBoundaryFor = (owner, id) => {
    const fences = assignmentFences(owner);
    for (let index = fences.length - 1; index >= 0; index--) {
      const receipt = parseJson(fences[index].receipt_json);
      if (receipt.frozenSessionIds.includes(id)) return {
        requestId: receipt.requestId, taskId: receipt.taskId, boundaryMs: receipt.boundaryMs,
        receiptId: receipt.receiptId, verified: receipt.verified, requiresReview: !receipt.verified };
    }
    return null;
  };
  const assertAssignmentResumeAllowed = (raw, id) => {
    const scope = scopeOf(raw);
    if (assignmentBoundaryFor(scope.erpUser, id)) {
      fail(409, "This interval ended at an assignment handoff. Stop its retained time, then start a new session on a new eligible native assignment.");
    }
    assertAssignmentSaveAllowed(scope, id);
  };
  const assignmentCutoffFor = (raw, sessionId, taskId, originalAssignment) => {
    const scope = scopeOf(raw), intent = saved(sessionId);
    if (!intent || intent.erp_site !== erpSite || intent.erp_user !== scope.erpUser || !originalAssignment?.name) return null;
    const segments = parseJson(intent.segments_json);
    if (!Array.isArray(segments) || !segments.length ||
        segments.some(segment => !Number.isSafeInteger(segment.fromMs) || !Number.isSafeInteger(segment.toMs) ||
          segment.toMs < segment.fromMs)) return null;
    const intervalEndMs = Math.max(...segments.map(segment => segment.toMs));
    for (const fence of assignmentFences(scope.erpUser, taskId).reverse()) {
      const receipt = parseJson(fence.receipt_json), payload = parseJson(fence.payload_json);
      if (receipt.verified && receipt.complete && !receipt.issues.length &&
          [...receipt.frozenSessionIds, ...receipt.settledSessionIds].includes(sessionId) &&
          payload.toDoIds.includes(originalAssignment.name) && intervalEndMs <= receipt.boundaryMs) {
        return { verified: true, complete: true, erpSite, erpUser: scope.erpUser, taskId, sessionId,
          requestId: receipt.requestId, receiptId: receipt.receiptId, ledgerId,
          boundaryMs: receipt.boundaryMs, nativeToDoIds: payload.toDoIds, intervalEndMs };
      }
    }
    return null;
  };
  const freezeAssignment = async (raw, supplied) => {
    const scope = scopeOf(raw);
    if (typeof providers.authorizeAssignmentFreeze !== "function") fail(503, "Fresh Admin timer-boundary authorization is unavailable.");
    if (!supplied || supplied.erpSite !== erpSite || supplied.actor !== scope.erpUser ||
        supplied.boundaryBasis !== "AUTHORIZED_PRE_REMOVE" ||
        !Number.isSafeInteger(supplied.boundaryMs) || supplied.boundaryMs < 0 ||
        supplied.boundaryMs % 1000 || supplied.boundaryMs > now() ||
        !Array.isArray(supplied.toDoIds) || !supplied.toDoIds.length ||
        new Set(supplied.toDoIds).size !== supplied.toDoIds.length) fail(422, "An exact authorized server time boundary is required.");
    const payload = { erpSite, actor: scope.erpUser, requestId: exact(supplied.requestId, "assignment request"),
      taskId: exact(supplied.taskId, "Task"), previousAssignee: exact(supplied.previousAssignee, "previous assignee"),
      toDoIds: supplied.toDoIds.map(value => exact(value, "native ToDo")).sort(),
      boundaryMs: supplied.boundaryMs, boundaryBasis: "AUTHORIZED_PRE_REMOVE" };
    const payloadHash = sha(JSON.stringify(payload));
    const prior = () => db.prepare("SELECT * FROM support_timer_assignment_fences WHERE erp_site=? AND request_id=?")
      .get(erpSite, payload.requestId) || null;
    let existing = prior();
    if (existing && existing.payload_hash !== payloadHash) fail(409, "The assignment boundary has different immutable details.");
    const authorization = await providers.authorizeAssignmentFreeze(scope, { ...payload, replay: Boolean(existing) });
    if (authorization?.verified !== true || authorization.complete !== true || authorization.erpSite !== erpSite ||
        authorization.erpUser !== scope.erpUser || authorization.isAdmin !== true || authorization.taskId !== payload.taskId ||
        authorization.previousAssignee !== payload.previousAssignee || !Array.isArray(authorization.toDoIds) ||
        JSON.stringify([...authorization.toDoIds].sort()) !== JSON.stringify(payload.toDoIds)) {
      fail(403, "Fresh Admin authority and exact original assignment scope were not verified.");
    }
    await assertWriter(scope);
    return store.transaction(() => {
      assertLocalMutation(scope);
      existing = prior();
      if (existing) {
        if (existing.payload_hash !== payloadHash) fail(409, "Concurrent assignment boundary conflict.");
        return parseJson(existing.receipt_json);
      }
      const frozenSessionIds = [], settledSessionIds = [], issues = [], observations = [];
      const knownTable = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
      const inspect = (row, kind, known) => {
        const table = kind === "SHARED" ? "shared_sessions" : "sessions";
        const segmentTable = kind === "SHARED" ? "shared_segments" : "segments";
        const segments = db.prepare("SELECT from_ms,to_ms FROM " + segmentTable + " WHERE session_id=? ORDER BY id").all(row.id);
        const active = ["running", "paused"].includes(row.status);
        const future = segments.some(segment => segment.to_ms > payload.boundaryMs);
        const intent = saved(row.id);
        if (!active && !future && (row.ended_ms ?? 0) < payload.boundaryMs &&
            (!intent || ["VERIFIED", "ZERO_DURATION"].includes(intent.state))) return;
        let conflict = !known ? "UNREVIEWED_LEGACY_TIMER" : null;
        if (future || row.status === "running" && row.active_since_ms > payload.boundaryMs) {
          conflict = intent ? "IMMUTABLE_SAVE_AFTER_BOUNDARY" : "CAPTURED_TIME_AFTER_BOUNDARY";
        }
        if (intent && parseJson(intent.segments_json)?.some(segment => segment.toMs > payload.boundaryMs)) {
          conflict = "IMMUTABLE_SAVE_AFTER_BOUNDARY";
        }
        // Legacy rows are preserved verbatim. Their historical ownership and
        // attribution need reviewed migration before this module can claim them.
        if (!known) {
          issues.push({ sessionId: row.id, kind, code: "UNREVIEWED_LEGACY_TIMER" });
          return;
        }
        if (active && !intent) {
          // A later handoff of another Shared member records its own receipt
          // without moving the first end of this already-frozen interval.
          const priorSharedEnd = kind === "SHARED" && row.status === "paused" &&
            row.error_code === "ASSIGNMENT_BOUNDARY_FROZEN" && Number.isSafeInteger(row.ended_ms) ?
            row.ended_ms : payload.boundaryMs;
          const cutoff = conflict ? now() : Math.min(payload.boundaryMs, priorSharedEnd);
          let add = 0;
          if (row.status === "running") {
            if (!Number.isSafeInteger(row.active_since_ms) || row.active_since_ms % 1000 ||
                row.active_since_ms > cutoff || row.elapsed_ms % 1000) {
              issues.push({ sessionId: row.id, kind, code: "UNREVIEWED_SEGMENT_CLOCK" });
              return;
            }
            add = cutoff - row.active_since_ms;
            db.prepare("INSERT INTO " + segmentTable + "(session_id,from_ms,to_ms) VALUES(?,?,?)")
              .run(row.id, row.active_since_ms, cutoff);
          }
          db.prepare("UPDATE " + table + " SET status='paused',active_since_ms=NULL,elapsed_ms=elapsed_ms+?," +
            "ended_ms=?,error_code=?,updated_ms=? WHERE id=? AND user=?")
            .run(add, cutoff, conflict ? "ASSIGNMENT_BOUNDARY_REVIEW_REQUIRED" : "ASSIGNMENT_BOUNDARY_FROZEN",
              now(), row.id, payload.previousAssignee);
          frozenSessionIds.push(row.id);
          observations.push({ sessionId: row.id, kind, originalStatus: row.status,
            originalElapsedMs: row.elapsed_ms, activeSinceMs: row.active_since_ms,
            boundaryMs: payload.boundaryMs, observedAtMs: now(),
            unverifiedAfterBoundaryMs: row.status === "running" ? Math.max(0, now() - payload.boundaryMs) : 0 });
        } else {
          settledSessionIds.push(row.id);
          if (active && intent) conflict = "IMMUTABLE_SAVE_ACTIVE_STATE_CONFLICT";
        }
        if (conflict) issues.push({ sessionId: row.id, kind, code: conflict });
      };
      const singles = db.prepare("SELECT * FROM sessions WHERE user=? AND task=? ORDER BY started_ms,id")
        .all(payload.previousAssignee, payload.taskId);
      for (const row of singles) {
        const b = db.prepare("SELECT * FROM support_timer_bindings WHERE session_id=? AND erp_site=? AND erp_user=?")
          .get(row.id, erpSite, payload.previousAssignee);
        inspect(row, b?.mode || "SINGLE", Boolean(b));
      }
      // An unbound active session cannot be silently excluded simply because its
      // task identity does not match a candidate Support mapping.
      const legacy = db.prepare("SELECT s.id FROM sessions s LEFT JOIN support_timer_bindings b ON b.session_id=s.id " +
        "AND b.erp_site=? AND b.erp_user=s.user WHERE s.user=? AND b.session_id IS NULL " +
        "AND s.status IN ('running','paused','syncing','needs_review')").all(erpSite, payload.previousAssignee);
      for (const row of legacy) if (!issues.some(issue => issue.sessionId === row.id)) {
        issues.push({ sessionId: row.id, kind: "LEGACY", code: "UNREVIEWED_LEGACY_TIMER" });
      }
      if (knownTable("shared_sessions")) {
        const groups = db.prepare("SELECT * FROM shared_sessions WHERE user=? ORDER BY started_ms,id").all(payload.previousAssignee);
        for (const row of groups) {
          const tasks = parseJson(row.tasks_json);
          if (!Array.isArray(tasks)) fail(409, "Existing shared selection requires reviewed migration.");
          const b = knownTable("support_multi_time_bindings") ? db.prepare(
            "SELECT * FROM support_multi_time_bindings WHERE session_id=? AND erp_site=? AND erp_user=? AND mode='SHARED'")
            .get(row.id, erpSite, payload.previousAssignee) : null;
          if (!b && ["running", "paused", "syncing", "needs_review"].includes(row.status)) {
            issues.push({ sessionId: row.id, kind: "SHARED", code: "UNREVIEWED_LEGACY_TIMER" }); continue;
          }
          if (!tasks.some(task => task.task === payload.taskId)) continue;
          inspect(row, "SHARED", Boolean(b && parseJson(b.tasks_json)?.some(task => task.taskId === payload.taskId)));
        }
      }
      frozenSessionIds.sort(); settledSessionIds.sort();
      const receipt = { verified: issues.length === 0, complete: true, erpSite,
        requestId: payload.requestId, taskId: payload.taskId, previousAssignee: payload.previousAssignee,
        boundaryMs: payload.boundaryMs, boundaryBasis: payload.boundaryBasis, ledgerId, writerId,
        receiptId: "assignment-time:" + sha(JSON.stringify([ledgerId, payloadHash])),
        frozenSessionIds, settledSessionIds, issues, observations, nativeWrites: 0 };
      db.prepare("INSERT INTO support_timer_assignment_fences VALUES(?,?,?,?,?,?,?,?)")
        .run(erpSite, payload.requestId, payload.taskId, payload.previousAssignee,
          payloadHash, JSON.stringify(payload), JSON.stringify(receipt), now());
      audit(scope, null, receipt.verified ? "ASSIGNMENT_TIME_FROZEN" : "ASSIGNMENT_TIME_REVIEW_REQUIRED",
        JSON.stringify({ requestId: payload.requestId, previousAssignee: payload.previousAssignee,
          boundaryMs: payload.boundaryMs, receiptId: receipt.receiptId, frozenSessionIds, issues }));
      return receipt;
    });
  };
  const dto = (scope, row) => {
    const b = binding(scope, row.id);
    const state = saved(row.id);
    const raw = store.present(row);
    return { verified: raw.status === "completed" ? state?.state === "VERIFIED" : ["running", "paused", "discarded"].includes(raw.status),
      id: raw.id, requestId: db.prepare("SELECT request_id FROM support_timer_requests WHERE erp_site=? AND erp_user=? AND session_id=?").get(erpSite, scope.erpUser, raw.id)?.request_id || null,
      taskId: b.task_id, projectId: b.project_id, erpUser: scope.erpUser, erpSite,
      applicationId: b.application_id, application: parseJson(b.application_json), company: b.company,
      activity: b.activity, mode: b.mode, status: raw.status, elapsedSeconds: state?.seconds ?? raw.elapsedSeconds,
      startedAt: raw.startedAt, endedAt: raw.endedAt, serverNow: raw.serverNow,
      timesheet: state?.state === "VERIFIED" ? state.timesheet : null,
      saveState: state?.state || "NOT_REQUESTED", errorCode: raw.errorCode,
      assignmentBoundary: assignmentBoundaryFor(scope.erpUser, row.id) };
  };
  const facade = () => {
    const value = Object.create(store);
    value.now = now;
    return value;
  };
  const engine = target => new TimeSessionService({ store: target, list: providers.list || (async () => []),
    get: providers.get || (async () => null), erp: () => fail(503, "Use the verified Support writer."),
    projectTasks: async () => ({ tasks: [] }), allAssignments: async () => [] });
  const listActivities = async raw => {
    const scope = scopeOf(raw);
    await validate(scope, "activities");
    const result = await providers.listActivities(scope);
    if (result?.complete !== true || !Array.isArray(result.activities)) fail(503, "ERP activity catalog is incomplete.");
    const names = result.activities.map(item => exact(item?.name, "activity"));
    if (new Set(names).size !== names.length) fail(503, "ERP activity catalog is inconsistent.");
    return { complete: true, activities: names.map(name => ({ name })) };
  };
  const canonical = raw => {
    const requestId = exact(raw.idempotencyKey || raw.requestId, "timer request ID", 200);
    if (requestId.length < 10 || !/^[A-Za-z0-9:_./-]+$/.test(requestId)) fail(422, "Invalid timer request ID.");
    const description = String(raw.description || "Work on assigned task").trim();
    if (!description || description.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(description)) {
      fail(422, "Use a timer description of 1–1000 characters.");
    }
    const mode = raw.mode || "SINGLE";
    if (!["SINGLE", "INDEPENDENT"].includes(mode)) fail(422, "Choose Single or Independent timer mode.");
    return { requestId, mode, taskId: exact(raw.taskId, "Task"), projectId: exact(raw.projectId, "Project"),
      applicationId: exact(raw.applicationId, "application"), activity: raw.activity ? exact(raw.activity, "activity") : null,
      description };
  };
  const start = async raw => {
    const scope = scopeOf(raw), input = canonical(raw);
    const requestHash = sha(JSON.stringify(input));
    const legacyInput = { ...input }; delete legacyInput.mode;
    const legacyHash = input.mode === "SINGLE" ? sha(JSON.stringify(legacyInput)) : null;
    const requestMatches = previous => previous.payload_hash === requestHash ||
      legacyHash && previous.payload_hash === legacyHash &&
      db.prepare("SELECT mode FROM support_timer_bindings WHERE session_id=? AND erp_site=? AND erp_user=?")
        .get(previous.session_id, erpSite, scope.erpUser)?.mode === "SINGLE";
    await validate(scope, "identity");
    const previous = db.prepare("SELECT * FROM support_timer_requests WHERE erp_site=? AND erp_user=? AND request_id=?")
      .get(erpSite, scope.erpUser, input.requestId);
    if (previous) {
      if (!requestMatches(previous)) fail(409, "This timer request was already used with different details.");
      return dto(scope, store.get(previous.session_id, scope.erpUser));
    }
    const activities = await listActivities(scope);
    const activity = input.activity || activities.activities.find(x => x.name === "Development")?.name || activities.activities[0]?.name;
    if (!activity || !activities.activities.some(x => x.name === activity)) fail(422, "Choose an existing ERP activity.");
    const nativeSchema = await nativeWriter.readSchema(scope);
    await assertWriter(scope);
    const proof = await validate(scope, "start", { ...input, activity, nativeSchema });
    const app = { applicationId: proof.application.applicationId, name: proof.application.name,
      code: proof.application.code || null, category: proof.application.category, revision: proof.application.revision ?? null };
    const currentStore = facade();
    currentStore.transaction = callback => store.transaction(() => {
      assertLocalMutation(scope);
      const existing = db.prepare("SELECT * FROM support_timer_requests WHERE erp_site=? AND erp_user=? AND request_id=?")
        .get(erpSite, scope.erpUser, input.requestId);
      if (existing) {
        if (!requestMatches(existing)) fail(409, "This timer request was already used with different details.");
        return { conflict: false, session: store.present(store.get(existing.session_id, scope.erpUser)) };
      }
      assertAssignmentEligibility(scope, input.taskId, proof.assignment, proof.taskStatusGuard);
      const active = store.actives(scope.erpUser);
      if (input.mode === "SINGLE" && active.length) throw supportTimerStartConflict(scope, input, input.mode,
        "Finish the existing timer before starting a single timer.");
      if (input.mode === "INDEPENDENT" && (active.length >= 8 || active.some(row => {
        const known = db.prepare("SELECT mode FROM support_timer_bindings WHERE session_id=? AND erp_site=? AND erp_user=?")
          .get(row.id, erpSite, scope.erpUser);
        return !known || known.mode !== "INDEPENDENT";
      }))) throw supportTimerStartConflict(scope, input, input.mode,
        "Independent mode permits up to eight clocks and cannot mix with Single or legacy timers.");
      const sharedExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shared_sessions'").get();
      if (sharedExists && db.prepare("SELECT 1 FROM shared_sessions WHERE user=? AND status IN ('running','paused','syncing','needs_review') LIMIT 1")
        .get(scope.erpUser)) throw supportTimerStartConflict(scope, input, input.mode,
          "Finish the shared timer before starting an individual timer.");
      const result = callback();
      if (result.conflict) fail(409, "An unsettled timer already exists.");
      db.prepare("INSERT INTO support_timer_bindings(session_id,erp_site,erp_user,company,task_id,project_id,application_id,application_json,employee,activity,description,assignment_json,created_ms,mode,native_schema_json,identity_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
        result.session.id, erpSite, scope.erpUser, proof.company, input.taskId, input.projectId, input.applicationId,
        JSON.stringify(app), proof.timeIdentity.employee, activity, input.description, JSON.stringify(proof.assignment), now(), input.mode,
        JSON.stringify(nativeSchema), JSON.stringify(proof.timeIdentity));
      db.prepare("INSERT INTO support_timer_requests VALUES(?,?,?,?,?,?)").run(
        erpSite, scope.erpUser, input.requestId, requestHash, result.session.id, now());
      audit(scope, result.session.id, "STARTED", requestHash);
      return result;
    });
    const result = currentStore.start({ user: scope.erpUser, task: input.taskId, project: input.projectId,
      activity, description: input.description });
    return dto(scope, store.get(result.session.id, scope.erpUser));
  };
  const pause = async (raw, id) => {
    const scope = scopeOf(raw), b = binding(scope, id);
    await assertWriter(scope); await validate(scope, "pause", { binding: b });
    const row = store.get(id, scope.erpUser);
    if (row.status === "paused") return dto(scope, row);
    const target = facade();
    target.transaction = callback => store.transaction(() => { assertLocalMutation(scope); return callback(); });
    engine(target).pause({ user: scope.erpUser }, id);
    audit(scope, id, "PAUSED");
    return dto(scope, store.get(id, scope.erpUser));
  };
  const resume = async (raw, id) => {
    const scope = scopeOf(raw), b = binding(scope, id);
    await assertWriter(scope);
    const frozenSchema = parseJson(b.native_schema_json), freshSchema = await nativeWriter.readSchema(scope);
    if (frozenSchema?.identity && JSON.stringify(frozenSchema) !== JSON.stringify(freshSchema)) {
      fail(409, "The frozen native identity policy changed; retained time requires review.");
    }
    const proof = await validate(scope, "resume", { binding: b, taskId: b.task_id, projectId: b.project_id,
      applicationId: b.application_id, activity: b.activity });
    if (proof.timeIdentity.company !== b.company || proof.timeIdentity.employee !== b.employee ||
        b.identity_json && JSON.stringify(proof.timeIdentity) !== b.identity_json) {
      fail(409, "The timer's frozen User, Company or Employee mapping changed.");
    }
    const row = store.get(id, scope.erpUser);
    if (row.status === "running") return dto(scope, row);
    const lastSegment = store.segments(id).at(-1);
    if (lastSegment && now() < lastSegment.to_ms) fail(409, "Server clock moved behind the saved timer segment; reconciliation is required.");
    const target = facade();
    target.transaction = callback => store.transaction(() => {
      assertLocalMutation(scope);
      assertAssignmentResumeAllowed(scope, id);
      assertAssignmentEligibility(scope, b.task_id, proof.assignment, proof.taskStatusGuard);
      if (store.segments(id).filter(segment => segment.to_ms > segment.from_ms).length >= MAX_SUPPORT_NATIVE_TIME_ROWS) {
        throw Object.assign(new Error("This timer has reached the recorded-interval limit. Stop and save it before continuing work."),
          { status: 409, code: "NATIVE_INTERVAL_LIMIT_REACHED" });
      }
      const result = callback();
      db.prepare("UPDATE sessions SET ended_ms=NULL,error_code=NULL WHERE id=? AND user=? AND status='running'")
        .run(id, scope.erpUser);
      return result;
    });
    engine(target).resume({ user: scope.erpUser }, id);
    audit(scope, id, "RESUMED");
    return dto(scope, store.get(id, scope.erpUser));
  };
  const makeIntent = (scope, b, segments) => {
    if (segments.some((x, index) => x.from_ms % 1000 || x.to_ms % 1000 || x.to_ms < x.from_ms ||
        index > 0 && x.from_ms < segments[index - 1].to_ms)) {
      fail(409, "An unquantized legacy timer needs reviewed migration before Support can write it.");
    }
    const correlation = "[SupportTimer v2 " + sha(erpSite).slice(0, 16) + ":" + b.session_id + "]";
    const app = parseJson(b.application_json);
    const nativeSchema = parseJson(b.native_schema_json);
    if (!nativeSchema) fail(503, "This timer predates the reviewed native time mapping; migration review is required.");
    const rows = segments.filter(x => x.to_ms > x.from_ms).map(segment => {
      const seconds = (segment.to_ms - segment.from_ms) / 1000;
      const attribution = { erpSite, erpUser: scope.erpUser, applicationId: b.application_id,
        applicationCode: app.code, applicationName: app.name, category: app.category, seconds };
      return { activity: b.activity, fromMs: segment.from_ms, toMs: segment.to_ms,
        projectId: b.project_id, taskId: b.task_id,
        description: b.description + "\n" + correlation + "\n[Support attribution " + JSON.stringify(attribution) + "]" };
    });
    return nativeWriter.prepareIntent(scope, { nativeSchema, company: b.company, employee: b.employee, rows, correlation });
  };
  const freeze = (scope, b) => {
    const currentStore = facade();
    const row = store.get(b.session_id, scope.erpUser);
    if (row?.status === "paused" && row.error_code === "ASSIGNMENT_BOUNDARY_FROZEN" && row.ended_ms !== null) {
      currentStore.now = () => row.ended_ms;
    }
    currentStore.transaction = callback => store.transaction(() => {
      assertLocalMutation(scope);
      const previous = saved(b.session_id);
      if (previous) return { existing: true };
      const result = callback();
      if (result.missing || result.invalid) fail(409, "Only a running or paused timer can be stopped.");
      let intent;
      try { intent = makeIntent(scope, b, result.segments); }
      catch (error) {
        // Pure preparation has not recorded or dispatched a native intent. Commit
        // the stopped clock and every original interval so time cannot keep growing.
        const code = error?.code === "NATIVE_INTERVAL_LIMIT_EXCEEDED"
          ? "NATIVE_INTERVAL_LIMIT_EXCEEDED" : "NATIVE_INTERVAL_REVIEW_REQUIRED";
        db.prepare("UPDATE sessions SET status='needs_review',error_code=?,updated_ms=? WHERE id=? AND user=? AND status='syncing'")
          .run(code, now(), b.session_id, scope.erpUser);
        audit(scope, b.session_id, "NATIVE_INTENT_NOT_PREPARED", code);
        return result;
      }
      // Ownership, database and immutable-intent failures must still roll back;
      // they are not proof that pure preparation safely retained the stop.
      nativeWriter.record(scope, { sessionId: b.session_id, ...intent });
      audit(scope, b.session_id, "SAVE_INTENT_FROZEN", sha(JSON.stringify(intent.body)));
      return result;
    });
    currentStore.beginStop(b.session_id, scope.erpUser);
  };
  const writerHooks = (scope, b) => ({
    validate: async (_scope, { stage }) => validate(scope, stage, { binding: b,
      assignmentCutoff: assignmentCutoffFor(scope, b.session_id, b.task_id, parseJson(b.assignment_json)) }),
    onDispatch: ({ bodyHash }) => audit(scope, b.session_id, "NATIVE_SAVE_DISPATCHED", bodyHash),
    onPending: ({ errorCode }) => {
      db.prepare("UPDATE sessions SET status='needs_review',error_code=?,updated_ms=? WHERE id=? AND user=? AND status IN ('syncing','needs_review')")
        .run(errorCode, now(), b.session_id, scope.erpUser);
      audit(scope, b.session_id, "NATIVE_CONFIRMATION_PENDING", errorCode);
    },
    onVerified: ({ timesheet }) => {
      const row = store.get(b.session_id, scope.erpUser);
      if (row.status === "completed") {
        if (row.timesheet !== timesheet) fail(409, "Timer reconciliation conflicts with the existing verified result.");
        return;
      }
      if (!["syncing", "needs_review"].includes(row.status)) fail(409, "Timer is not awaiting native confirmation.");
      db.prepare("UPDATE sessions SET status='completed',timesheet=?,error_code=NULL,updated_ms=? WHERE id=? AND user=?")
        .run(timesheet, now(), b.session_id, scope.erpUser);
      audit(scope, b.session_id, "NATIVE_DRAFT_VERIFIED", timesheet);
    },
  });
  const reconcile = async (raw, id) => {
    const scope = scopeOf(raw), b = binding(scope, id);
    await validate(scope, "reconcile", { binding: b });
    if (saved(id)) await nativeWriter.reconcile(scope, id, writerHooks(scope, b));
    return dto(scope, store.get(id, scope.erpUser));
  };
  const stop = async (raw, id) => {
    const scope = scopeOf(raw), b = binding(scope, id);
    await validate(scope, "stop", { binding: b });
    assertAssignmentSaveAllowed(scope, id);
    const row = store.get(id, scope.erpUser);
    if (["completed", "discarded"].includes(row.status)) return dto(scope, row);
    if (!saved(id)) {
      if (row.status === "needs_review" && row.active_since_ms === null && row.ended_ms !== null &&
          ["NATIVE_INTERVAL_LIMIT_EXCEEDED", "NATIVE_INTERVAL_REVIEW_REQUIRED"].includes(row.error_code)) return dto(scope, row);
      freeze(scope, b);
    }
    const intent = saved(id);
    if (!intent) return dto(scope, store.get(id, scope.erpUser));
    if (intent.state === "ZERO_DURATION") {
      if (store.get(id, scope.erpUser).status === "syncing") store.discardEmpty(id, scope.erpUser);
      return dto(scope, store.get(id, scope.erpUser));
    }
    try { await nativeWriter.send(scope, id, writerHooks(scope, b)); }
    catch (error) {
      if (saved(id)?.state === "PENDING") audit(scope, id, "SAVE_BLOCKED_BEFORE_DISPATCH", "WRITER_OR_MAPPING_UNVERIFIED");
      if (error.code === "HISTORICAL_ASSIGNMENT_BOUNDARY_REQUIRED" && saved(id)?.state === "PENDING") {
        db.prepare("UPDATE sessions SET status='needs_review',error_code=?,updated_ms=? WHERE id=? AND user=? AND status!='completed'")
          .run(error.code, now(), id, scope.erpUser);
      }
      error.timer = dto(scope, store.get(id, scope.erpUser));
      throw error;
    }
    return dto(scope, store.get(id, scope.erpUser));
  };
  const requestStatus = async (raw, requestId) => {
    const scope = scopeOf(raw);
    await validate(scope, "status");
    const row = db.prepare("SELECT session_id FROM support_timer_requests WHERE erp_site=? AND erp_user=? AND request_id=?")
      .get(erpSite, scope.erpUser, exact(requestId, "timer request ID", 200));
    return row ? dto(scope, store.get(row.session_id, scope.erpUser)) : null;
  };
  const status = async raw => {
    const scope = scopeOf(raw);
    await validate(scope, "status");
    const own = row => Boolean(db.prepare("SELECT 1 FROM support_timer_bindings WHERE session_id=? AND erp_site=? AND erp_user=?")
      .get(row.id, erpSite, scope.erpUser));
    const legacy = store.actives(scope.erpUser).filter(row => !own(row));
    return { available: true, complete: true,
      active: store.actives(scope.erpUser).filter(own).map(row => dto(scope, row)),
      history: store.recent(scope.erpUser, 50).filter(own).map(row => dto(scope, row)),
      existingLedgerConflict: legacy.length > 0 };
  };
  return Object.freeze({ available: true, supportsIdempotency: true, supportsIndependent: true, nativeWriter,
    start, pause, resume, stop, reconcile, requestStatus, status, listActivities,
    freezeAssignment, assertAssignmentEligibility, assertAssignmentSaveAllowed,
    supportsTaskStatusInterlock, captureTaskStatusGuard, assertTaskStatusGuard, assertTaskStatusIdle,
    assignmentBoundaryFor, assignmentCutoffFor, assertAssignmentResumeAllowed, assignmentBoundaryNow: now });
}
