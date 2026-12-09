import { assertSupportLocalTimeMutation } from "./support-dev-ledger-ownership.js";
import { supportTimerStartConflict } from "./support-devpulse-timer.js";
import { resolveSupportTimeIdentity, allowNullableSupportEmployee } from "./support-time-identity.js";
import { createHash } from "node:crypto";
import { SharedTimeService, allocateSharedTime } from "./vendor/devpulse/shared-time.mjs";

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const sha = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const copy = value => JSON.parse(JSON.stringify(value));
const canonical = (value, label, max = 180) => {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) fail(422, "Invalid " + label + ".");
  return value;
};
const requestKey = value => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{12,128}$/.test(value)) fail(422, "A stable 12–128 character time request ID is required.");
  return value;
};
const activeStates = ["running", "paused", "syncing", "needs_review"];
const second = value => Math.floor(value / 1000) * 1000;
const overlaps = (a, b, fromMs, toMs) => a < toMs && b > fromMs;
const parse = value => value ? JSON.parse(value) : null;

/** Reuses the existing DevPulse shared clock and allocation, and the very same
 * W10 SaveIntent/native writer. No database, transport or alternate writer is opened here.
 */
export function createSupportMultiTime({ erpSite, store, timer, providers = {} } = {}) {
  canonical(erpSite, "ERP site", 500);
  const writer = timer?.nativeWriter;
  const unavailable = () => fail(503, "Shared and manual time require the verified authoritative DevPulse store and common writer.");
  const available = Boolean(timer?.available && store?.db && writer &&
    ["record", "send", "reconcile", "get", "readSchema", "prepareIntent", "assertOwnership"].every(key => typeof writer[key] === "function") &&
    typeof writer.usesStore === "function" && writer.usesStore(store) &&
    typeof providers.validate === "function");
  if (!available) return Object.freeze({
    available: false, startShared: unavailable, pauseShared: unavailable, resumeShared: unavailable,
    stopShared: unavailable, reconcileShared: unavailable, manual: unavailable, retryManual: unavailable, reconcileManual: unavailable,
    startIndependent: unavailable, status: async () => ({ available: false, active: [], history: [], complete: false }),
  });
  const db = store.db;
  const assertLocalMutation = scope => assertSupportLocalTimeMutation(providers, scope, { erpSite });
  const now = () => {
    const value = store.now();
    if (!Number.isSafeInteger(value) || value < 0) fail(503, "A valid authoritative server clock is required.");
    return second(value);
  };
  const facade = () => {
    const target = Object.create(store);
    target.now = now;
    return target;
  };
  const engine = target => new SharedTimeService({
    store: target, timer: { actives: ctx => store.actives(ctx.user) },
    list: async () => fail(503, "Use verified Support task providers."),
    get: async () => fail(503, "Use verified Support task providers."),
    erp: () => fail(503, "Only the common W10 SaveIntent writer can write time."),
  });
  const shared = engine(facade());
  db.exec([
    "CREATE TABLE IF NOT EXISTS support_multi_time_bindings(",
    " session_id TEXT PRIMARY KEY,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,request_id TEXT NOT NULL,",
    " mode TEXT NOT NULL CHECK(mode IN ('SHARED','MANUAL')),payload_hash TEXT NOT NULL,payload_json TEXT NOT NULL,",
    " company TEXT NOT NULL,employee TEXT,activity TEXT NOT NULL,description TEXT NOT NULL,",
    " tasks_json TEXT NOT NULL,proof_json TEXT NOT NULL,native_schema_json TEXT NOT NULL,from_ms INTEGER,to_ms INTEGER,created_ms INTEGER NOT NULL,",
    " UNIQUE(erp_site,erp_user,request_id)",
    ");",
    "CREATE TABLE IF NOT EXISTS support_manual_intakes(",
    " erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,request_id TEXT NOT NULL,payload_hash TEXT NOT NULL,payload_json TEXT NOT NULL,",
    " state TEXT NOT NULL CHECK(state IN ('PENDING_VALIDATION','BLOCKED','RECORDED')),error_code TEXT,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,",
    " PRIMARY KEY(erp_site,erp_user,request_id)",
    ");",
    "CREATE TRIGGER IF NOT EXISTS support_manual_intake_immutable BEFORE UPDATE ON support_manual_intakes",
    " WHEN OLD.erp_site!=NEW.erp_site OR OLD.erp_user!=NEW.erp_user OR OLD.request_id!=NEW.request_id OR OLD.payload_hash!=NEW.payload_hash OR OLD.payload_json!=NEW.payload_json",
    " BEGIN SELECT RAISE(ABORT,'Manual intake identity is immutable'); END;",
    "CREATE TRIGGER IF NOT EXISTS support_multi_binding_immutable BEFORE UPDATE ON support_multi_time_bindings",
    " BEGIN SELECT RAISE(ABORT,'Frozen multi-task attribution is immutable'); END;",
    "CREATE TRIGGER IF NOT EXISTS support_multi_shared_selection_immutable BEFORE UPDATE ON shared_sessions",
    " WHEN EXISTS(SELECT 1 FROM support_multi_time_bindings WHERE session_id=OLD.id)",
    " AND (OLD.id!=NEW.id OR OLD.user!=NEW.user OR OLD.tasks_json!=NEW.tasks_json OR OLD.activity!=NEW.activity",
    " OR OLD.description!=NEW.description OR OLD.started_ms!=NEW.started_ms)",
    " BEGIN SELECT RAISE(ABORT,'Running shared selection and attribution are frozen'); END;",
  ].join("\n"));
  if (!db.prepare("PRAGMA table_info(support_multi_time_bindings)").all().some(column => column.name === "identity_json")) {
    db.exec("ALTER TABLE support_multi_time_bindings ADD COLUMN identity_json TEXT");
  }
  allowNullableSupportEmployee(db, "support_multi_time_bindings");
  const scopeOf = raw => {
    if (!raw || raw.erpSite !== erpSite) fail(401, "A current site-bound staff identity is required.");
    canonical(raw.erpUser, "ERP user");
    return raw;
  };
  const findRequest = (scope, id) => db.prepare(
    "SELECT * FROM support_multi_time_bindings WHERE erp_site=? AND erp_user=? AND request_id=?")
    .get(erpSite, scope.erpUser, id) || null;
  const manualIntake = (scope, requestId) => db.prepare(
    "SELECT * FROM support_manual_intakes WHERE erp_site=? AND erp_user=? AND request_id=?")
    .get(erpSite, scope.erpUser, requestId) || null;
  const queuedManual = (scope, row) => {
    const input = parse(row.payload_json);
    return { id: "manual-intake:" + sha([erpSite, scope.erpUser, row.request_id]), requestId: row.request_id,
      mode: "MANUAL", erpSite, erpUser: scope.erpUser, tasks: input.tasks, company: null,
      activity: input.activity, description: input.description, status: "needs_review", verified: false,
      elapsedSeconds: input.minutes * 60, startedAt: new Date(input.fromMs).toISOString(), endedAt: input.endedAt,
      allocation: null, timesheet: null, saveState: "NOT_RECORDED", errorCode: row.error_code || "MANUAL_VALIDATION_PENDING",
      reported: true, validated: false, serverNow: new Date(now()).toISOString() };
  };
  const binding = (scope, id, mode) => {
    canonical(id, "time ID", 200);
    const row = db.prepare("SELECT * FROM support_multi_time_bindings WHERE session_id=? AND erp_site=? AND erp_user=?")
      .get(id, erpSite, scope.erpUser);
    if (!row || (mode && row.mode !== mode)) fail(404, "Time record not found.");
    return row;
  };
  const assignmentProof = (proof, scope, task, stage, interval) => {
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser ||
        proof.taskId !== task.taskId || proof.projectId !== task.projectId) {
      fail(403, "Exact current task scope was not verified.");
    }
    if (proof.application?.applicationId !== task.applicationId || !proof.application.name || !proof.application.category) {
      fail(422, "Exact application attribution was not verified.");
    }
    if (["start", "resume"].includes(stage)) {
      const native = proof.assignment;
      if (proof.approved !== true || !native?.name || native.reference_type !== "Task" ||
          native.reference_name !== task.taskId || native.allocated_to !== scope.erpUser || native.status !== "Open" ||
          ["pending review", "completed", "cancelled", "on hold"].includes(String(proof.taskStatus || "").toLowerCase())) {
        fail(403, "Every selected task needs an approved current native assignment.");
      }
    }
    if (stage === "manual") {
      const history = proof.historicalAssignment;
      if (history?.verified !== true || history.complete !== true || history.taskId !== task.taskId ||
          history.erpUser !== scope.erpUser || !Array.isArray(history.intervals) ||
          !history.intervals.some(item => item?.sourceId && Number.isSafeInteger(item.fromMs) &&
            item.fromMs <= interval.fromMs && (item.toMs === null ||
              Number.isSafeInteger(item.toMs) && item.toMs >= interval.toMs))) {
        throw Object.assign(new Error("Complete native historical assignment must cover the entire manual interval."),
          { status: 409, code: "HISTORICAL_ASSIGNMENT_UNVERIFIED" });
      }
    }
    return proof;
  };
  const authorize = async (scope, stage, values = {}) => {
    const actor = scope.erpUser;
    const proof = await providers.validate(scope, { stage, ...values });
    if (scope.erpUser !== actor || scope.erpSite !== erpSite ||
        proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== actor) {
      fail(403, "Current staff identity and time authorization were not verified.");
    }
    return proof;
  };
  const normalize = (raw, manual = false) => {
    const allowed = new Set(["requestId", "tasks", "activity", "description", ...(manual ? ["minutes", "endedAt"] : [])]);
    if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
        Object.keys(raw).some(key => !allowed.has(key))) fail(422, "Unsupported multi-task time fields.");
    if (!Array.isArray(raw.tasks) || raw.tasks.length < (manual ? 1 : 2) || raw.tasks.length > 8) {
      fail(422, manual ? "Select 1–8 unique tasks for manual time." : "Select 2–8 unique tasks for shared time.");
    }
    const ids = new Set();
    const tasks = raw.tasks.map(item => {
      if (!item || Object.keys(item).some(key => !["taskId", "projectId", "applicationId", "weight"].includes(key))) {
        fail(422, "Unsupported task selection fields.");
      }
      const taskId = canonical(item.taskId, "Task");
      if (ids.has(taskId)) fail(422, "Each selected Task must be unique.");
      ids.add(taskId);
      const weight = item.weight === undefined ? 1 : item.weight;
      if (!Number.isInteger(weight) || weight < 1 || weight > 100) fail(422, "Effort weights must be integers from 1 to 100.");
      return { taskId, projectId: canonical(item.projectId, "Project"),
        applicationId: canonical(item.applicationId, "application"), weight };
    });
    const description = canonical(raw.description, "work description", manual ? 500 : 1000);
    if (manual && description.length < 5) fail(422, "Manual work needs a description of 5–500 characters.");
    const result = { requestId: requestKey(raw.requestId), tasks, activity: canonical(raw.activity, "activity"), description };
    if (manual) {
      if (!Number.isInteger(raw.minutes) || raw.minutes < 1 || raw.minutes > 720) fail(422, "Report 1–720 total minutes.");
      if (typeof raw.endedAt !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/.test(raw.endedAt)) {
        fail(422, "Manual work end time must include an explicit UTC offset.");
      }
      const parsed = Date.parse(raw.endedAt);
      if (!Number.isFinite(parsed)) fail(422, "Invalid manual work end time.");
      const toMs = second(parsed), fromMs = toMs - raw.minutes * 60000;
      if (toMs > now() || fromMs < now() - 31 * 86400000) fail(422, "Manual work must fall entirely within the prior 31 days.");
      Object.assign(result, { minutes: raw.minutes, endedAt: new Date(toMs).toISOString(), fromMs, toMs });
    }
    return result;
  };
  const validateSelection = async (scope, input, stage, frozen = null) => {
    const nativeSchema = frozen ? parse(frozen.native_schema_json) : await writer.readSchema(scope);
    if (frozen?.identity_json && JSON.stringify(nativeSchema) !== JSON.stringify(await writer.readSchema(scope))) {
      fail(409, "The frozen native identity policy changed; retained time requires review.");
    }
    const proofs = [], identities = [];
    for (const task of input.tasks) {
      const originalAssignment = frozen?.mode === "SHARED" ?
        parse(frozen.proof_json).find(value => value.taskId === task.taskId)?.assignment || null : null;
      const proof = await authorize(scope, stage, { ...task, activity: input.activity,
        description: input.description, ...(input.fromMs !== undefined ? { fromMs: input.fromMs, toMs: input.toMs } : {}),
        ...(frozen?.mode === "SHARED" ? { originalAssignment, sessionId: frozen.session_id,
          assignmentCutoff: timer.assignmentCutoffFor(scope, frozen.session_id, task.taskId, originalAssignment) } : {}) });
      assignmentProof(proof, scope, task, stage, input);
      identities.push(resolveSupportTimeIdentity(scope, proof, nativeSchema));
      proofs.push(proof);
    }
    if (new Set(identities.map(value => value.company)).size !== 1 ||
        new Set(identities.map(value => value.employee)).size !== 1) {
      fail(422, "All selected tasks must have one exact User, Company and consistent optional Employee.");
    }
    const identity = identities[0], company = identity.company, employee = identity.employee;
    if (frozen && (frozen.company !== company || frozen.employee !== employee ||
        frozen.identity_json && frozen.identity_json !== JSON.stringify(identity))) {
      fail(409, "The frozen User, Company or Employee mapping changed; retained time requires review.");
    }
    const activities = await timer.listActivities(scope);
    if (activities.complete !== true || !activities.activities.some(item => item.name === input.activity)) {
      fail(422, "Choose an existing ERP activity.");
    }
    return {
      company, employee, identity, nativeSchema, tasks: input.tasks.map((task, index) => ({
        ...task, application: {
          applicationId: proofs[index].application.applicationId,
          name: proofs[index].application.name, code: proofs[index].application.code || null,
          category: proofs[index].application.category, revision: proofs[index].application.revision ?? null,
        },
      })),
      proof: proofs.map((proof, index) => ({ taskId: input.tasks[index].taskId,
        assignment: stage === "manual" ? proof.historicalAssignment : proof.assignment || null,
        taskStatusGuard: proof.taskStatusGuard })),
    };
  };
  const insertBinding = (scope, sessionId, mode, input, details) => db.prepare(
    "INSERT INTO support_multi_time_bindings(session_id,erp_site,erp_user,request_id,mode,payload_hash,payload_json,company,employee,activity,description,tasks_json,proof_json,native_schema_json,from_ms,to_ms,created_ms,identity_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
      sessionId, erpSite, scope.erpUser, input.requestId, mode, sha(input), JSON.stringify(input),
      details.company, details.employee, input.activity, input.description,
      JSON.stringify(details.tasks),
      // Retain assignment history only; a status guard belongs to this fresh
      // validation and final synchronous commit, never a later stored proof.
      JSON.stringify(details.proof.map(({ taskId, assignment }) => ({ taskId, assignment }))),
      JSON.stringify(details.nativeSchema), input.fromMs ?? null, input.toMs ?? null, now(), JSON.stringify(details.identity));
  const taskSelection = b => parse(b.tasks_json).map(item => ({ task: item.taskId, project: item.projectId, weight: item.weight }));
  const save = (scope, id) => {
    try { return writer.get(scope, id); }
    catch (error) { if (error.status === 404) return null; throw error; }
  };
  const manualRetryable = (intent, row) => intent?.state === "PENDING" &&
    ["pending", "needs_review"].includes(row?.status) && !row.timesheet;
  const dto = (scope, b) => {
    const intent = save(scope, b.session_id);
    let raw;
    if (b.mode === "SHARED") {
      const row = shared.row(b.session_id, scope.erpUser);
      if (!row) fail(404, "Shared timer not found.");
      raw = shared.present(row);
    } else {
      const row = db.prepare("SELECT * FROM shared_manual_requests WHERE user=? AND request_key=?").get(scope.erpUser, b.request_id);
      if (!row) fail(404, "Manual time request not found.");
      raw = { id: b.session_id, status: row.status, timesheet: row.timesheet,
        elapsedSeconds: (b.to_ms - b.from_ms) / 1000, startedAt: new Date(b.from_ms).toISOString(),
        endedAt: new Date(b.to_ms).toISOString(), errorCode: null };
    }
    const verified = raw.status === "completed" && intent?.state === "VERIFIED" && Boolean(intent.timesheet);
    let allocation = raw.allocation || null;
    if (b.mode === "MANUAL" && intent?.body?.time_logs && Array.isArray(intent.segments)) {
      const totals = new Map();
      intent.body.time_logs.forEach((line, index) => {
        const segment = intent.segments[index];
        if (segment) totals.set(line.task, (totals.get(line.task) || 0) + (segment.toMs - segment.fromMs) / 1000);
      });
      allocation = parse(b.tasks_json).map(task => ({ task: task.taskId, project: task.projectId, seconds: totals.get(task.taskId) || 0 }));
    }
    return {
      id: b.session_id, requestId: b.request_id, mode: b.mode, erpSite, erpUser: scope.erpUser,
      tasks: parse(b.tasks_json), company: b.company, activity: b.activity, description: b.description,
      status: raw.status === "pending" ? "syncing" : raw.status, elapsedSeconds: intent?.seconds ?? raw.elapsedSeconds,
      startedAt: raw.startedAt, endedAt: raw.endedAt,
      allocation, timesheet: verified ? intent.timesheet : null,
      verified: verified || ["running", "paused", "discarded"].includes(raw.status),
      saveState: intent?.state || (raw.status === "discarded" ? "ZERO_DURATION" : "NOT_REQUESTED"),
      errorCode: intent?.errorCode || raw.errorCode || null, serverNow: new Date(now()).toISOString(),
      assignmentBoundary: timer.assignmentBoundaryFor?.(scope.erpUser, b.session_id) || null,
      ...(b.mode === "MANUAL" ? { canRetryOriginal: manualRetryable(intent, raw) } : {}),
    };
  };
  const bodyFor = (scope, b, segments) => {
    if (segments.some((row, index) => !Number.isSafeInteger(row.from_ms) || !Number.isSafeInteger(row.to_ms) ||
      row.from_ms % 1000 || row.to_ms % 1000 || row.to_ms < row.from_ms ||
      index > 0 && row.from_ms < segments[index - 1].to_ms)) {
      fail(409, "Legacy non-integer or overlapping segments require reviewed migration.");
    }
    const allocation = allocateSharedTime(segments, taskSelection(b));
    const correlation = "[SupportTimer v2 " + createHash("sha256").update(erpSite).digest("hex").slice(0, 16) + ":" + b.session_id + "]";
    const tasks = new Map(parse(b.tasks_json).map(item => [item.taskId, item]));
    const rows = allocation.lines.map(line => {
      const task = tasks.get(line.task);
      // Pinned allocator renders its virtual slices in Dubai. Convert that
      // explicit internal representation back to UTC; the common writer alone
      // serializes the installed ERP timezone and hours precision.
      const fromMs = Date.parse(line.from_time.replace(" ", "T") + "+04:00");
      const toMs = Date.parse(line.to_time.replace(" ", "T") + "+04:00");
      return {
        fromMs, toMs, taskId: line.task, projectId: line.project, activity: b.activity,
        application: task.application,
        description: (b.mode === "MANUAL" ? "USER-REPORTED MISSED TIMER" : "SHARED ELAPSED TIMER") +
          " — proportional allocation, not sequential real task execution. " + b.description + "\n" + correlation +
          "\n[Support attribution " + JSON.stringify({ erpSite, erpUser: scope.erpUser,
            applicationId: task.applicationId, applicationCode: task.application.code,
            applicationName: task.application.name, category: task.application.category,
            seconds: line.seconds, mode: b.mode, allocation: "proportional_virtual_slices" }) + "]",
      };
    });
    const intent = writer.prepareIntent(scope, { nativeSchema: parse(b.native_schema_json),
      company: b.company, employee: b.employee, correlation, rows });
    if (intent.seconds !== allocation.totalSeconds) fail(409, "Native allocation changed exact elapsed seconds.");
    return { ...intent, allocation: allocation.taskSeconds };
  };
  const callbacks = (scope, b) => ({
    validate: async (current, { stage }) => {
      scopeOf(current);
      await authorize(current, "identity");
      const input = parse(b.payload_json);
      const details = await validateSelection(current, input, stage === "save" ? (b.mode === "MANUAL" ? "manual" : "save") : "reconcile", b);
      if (b.mode === "MANUAL" && stage === "save") {
        checkLocalOverlap(current, input.fromMs, input.toMs, input.requestId);
        await checkNativeOverlap(current, input);
        if (typeof providers.revalidateManualAssignments === "function") {
          return { beforeNativeDispatch: () => providers.revalidateManualAssignments(current, details.proof) };
        }
      }
    },
    onVerified: result => {
      const timesheet = canonical(result.timesheet, "verified Timesheet");
      if (b.mode === "SHARED") {
        const row = shared.row(b.session_id, scope.erpUser);
        if (!row || row.status === "completed" && row.timesheet !== timesheet) fail(409, "Shared time receipt conflicts with existing evidence.");
        if (!["syncing", "needs_review", "completed"].includes(row.status)) fail(409, "Shared time is not awaiting native proof.");
        db.prepare("UPDATE shared_sessions SET status='completed',timesheet=?,error_code=NULL,updated_ms=? WHERE id=? AND user=?")
          .run(timesheet, now(), b.session_id, scope.erpUser);
      } else {
        const row = db.prepare("SELECT status,timesheet FROM shared_manual_requests WHERE user=? AND request_key=?")
          .get(scope.erpUser, b.request_id);
        if (!row || row.status === "completed" && row.timesheet !== timesheet) fail(409, "Manual time receipt conflicts with existing evidence.");
        db.prepare("UPDATE shared_manual_requests SET status='completed',timesheet=?,updated_ms=? WHERE user=? AND request_key=?")
          .run(timesheet, now(), scope.erpUser, b.request_id);
      }
    },
    onPending: result => {
      if (b.mode === "SHARED") db.prepare(
        "UPDATE shared_sessions SET status='needs_review',error_code=?,updated_ms=? WHERE id=? AND user=? AND status!='completed'")
        .run(result.errorCode || "ERP_UNVERIFIED", now(), b.session_id, scope.erpUser);
      else db.prepare("UPDATE shared_manual_requests SET status='needs_review',updated_ms=? WHERE user=? AND request_key=? AND status!='completed'")
        .run(now(), scope.erpUser, b.request_id);
    },
  });
  const sendFrozen = async (scope, b) => {
    try { return await writer.send(scope, b.session_id, callbacks(scope, b)); }
    catch (error) {
      if (error?.code === "HISTORICAL_ASSIGNMENT_BOUNDARY_REQUIRED" && save(scope, b.session_id)?.state === "PENDING") {
        callbacks(scope, b).onPending({ errorCode: error.code });
      }
      if (error && ![401, 403].includes(error.status)) error.timer = dto(scope, b);
      throw error;
    }
  };
  const startShared = async (raw, supplied) => {
    const scope = scopeOf(raw), input = normalize(supplied);
    await authorize(scope, "identity");
    let existing = findRequest(scope, input.requestId);
    if (existing) {
      if (existing.mode !== "SHARED" || existing.payload_hash !== sha(input)) fail(409, "This time request has different frozen details.");
      return dto(scope, existing);
    }
    await writer.assertOwnership(scope);
    if (manualIntake(scope, input.requestId)) fail(409, "This request ID already belongs to a manual time intake.");
    const details = await validateSelection(scope, input, "start");
    const rejectActive = () => {
      if (store.actives(scope.erpUser).length || shared.activeRow(scope.erpUser)) {
        throw supportTimerStartConflict(scope, input, "SHARED",
          "Finish or reconcile the existing timer before starting a shared timer.");
      }
    };
    // Check again after asynchronous validation. The matching request always
    // wins over an active-clock conflict, including a concurrent same-ID Start.
    const concurrent = store.transaction(() => {
      assertLocalMutation(scope);
      const found = findRequest(scope, input.requestId);
      if (found) {
        if (found.mode !== "SHARED" || found.payload_hash !== sha(input)) fail(409, "This time request has different frozen details.");
        return found;
      }
      rejectActive();
      return null;
    });
    if (concurrent) return dto(scope, concurrent);
    const target = facade(), current = engine(target);
    current.validate = async () => ({
      tasks: input.tasks.map(task => ({ task: task.taskId, project: task.projectId, weight: task.weight })),
      activity: input.activity, company: details.company, employee: details.employee,
    });
    target.transaction = callback => store.transaction(() => {
      assertLocalMutation(scope);
      existing = findRequest(scope, input.requestId);
      if (existing) {
        if (existing.mode !== "SHARED" || existing.payload_hash !== sha(input)) fail(409, "This time request has different frozen details.");
        return current.row(existing.session_id, scope.erpUser);
      }
      for (const proof of details.proof) timer.assertAssignmentEligibility(scope, proof.taskId, proof.assignment, proof.taskStatusGuard);
      rejectActive();
      const result = callback();
      insertBinding(scope, result.id, "SHARED", input, details);
      return result;
    });
    const result = await current.start({ user: scope.erpUser }, {
      tasks: input.tasks.map(task => ({ task: task.taskId, project: task.projectId, weight: task.weight })),
      activity: input.activity, description: input.description,
    });
    return dto(scope, binding(scope, result.id, "SHARED"));
  };
  const pauseShared = async (raw, id) => {
    const scope = scopeOf(raw), b = binding(scope, id, "SHARED");
    await authorize(scope, "pause");
    await writer.assertOwnership(scope);
    if (shared.row(id, scope.erpUser).status === "paused") return dto(scope, b);
    const target = facade();
    target.transaction = callback => store.transaction(() => { assertLocalMutation(scope); return callback(); });
    engine(target).pause({ user: scope.erpUser }, id);
    return dto(scope, b);
  };
  const resumeShared = async (raw, id) => {
    const scope = scopeOf(raw), b = binding(scope, id, "SHARED");
    await writer.assertOwnership(scope);
    const details = await validateSelection(scope, parse(b.payload_json), "resume", b);
    const row = shared.row(id, scope.erpUser);
    if (row.status === "running") return dto(scope, b);
    const last = shared.segments(id).at(-1);
    if (last && now() < last.to_ms) fail(409, "Server clock moved behind the last segment; review retained evidence.");
    const target = facade();
    target.transaction = callback => store.transaction(() => {
      assertLocalMutation(scope);
      timer.assertAssignmentResumeAllowed(scope, id);
      for (const proof of details.proof) timer.assertAssignmentEligibility(scope, proof.taskId, proof.assignment, proof.taskStatusGuard);
      const result = callback();
      db.prepare("UPDATE shared_sessions SET ended_ms=NULL,error_code=NULL WHERE id=? AND user=? AND status='running'")
        .run(id, scope.erpUser);
      return result;
    });
    engine(target).resume({ user: scope.erpUser }, id);
    return dto(scope, b);
  };
  const freezeShared = (scope, b) => {
    const target = facade();
    const frozen = shared.row(b.session_id, scope.erpUser);
    if (frozen?.status === "paused" && frozen.error_code === "ASSIGNMENT_BOUNDARY_FROZEN" && frozen.ended_ms !== null) {
      target.now = () => frozen.ended_ms;
    }
    const current = engine(target);
    target.transaction = callback => store.transaction(() => {
      assertLocalMutation(scope);
      if (save(scope, b.session_id)) return current.row(b.session_id, scope.erpUser);
      const row = callback(), segments = current.segments(b.session_id);
      const seconds = segments.reduce((total, segment) => total + (segment.to_ms - segment.from_ms) / 1000, 0);
      if (!seconds) {
        db.prepare("UPDATE shared_sessions SET status='discarded',error_code='ZERO_DURATION',updated_ms=? WHERE id=?")
          .run(now(), b.session_id);
        return current.row(b.session_id, scope.erpUser);
      }
      let intent;
      try {
        intent = bodyFor(scope, b, segments);
        writer.record(scope, { sessionId: b.session_id, ...intent });
        db.prepare("UPDATE shared_sessions SET allocation_json=? WHERE id=?").run(JSON.stringify(intent.allocation), b.session_id);
      } catch (error) {
        // Stop freezes the real clock even when no safe native representation
        // exists. Never keep accruing time or discard the original segments.
        db.prepare("UPDATE shared_sessions SET status='needs_review',error_code=?,updated_ms=? WHERE id=?")
          .run(error.status ? "NATIVE_INTERVAL_REVIEW_REQUIRED" : "ALLOCATION_TOO_SHORT", now(), b.session_id);
        return current.row(b.session_id, scope.erpUser);
      }
      return row;
    });
    current.beginStop({ user: scope.erpUser }, b.session_id);
  };
  const stopShared = async (raw, id) => {
    const scope = scopeOf(raw), b = binding(scope, id, "SHARED");
    await authorize(scope, "stop");
    timer.assertAssignmentSaveAllowed(scope, id);
    let row = shared.row(id, scope.erpUser);
    if (["completed", "discarded"].includes(row.status)) return dto(scope, b);
    if (!save(scope, id) && ["running", "paused"].includes(row.status)) {
      await writer.assertOwnership(scope);
      freezeShared(scope, b);
    }
    if (!save(scope, id)) return dto(scope, b);
    await sendFrozen(scope, b);
    return dto(scope, b);
  };
  const reconcileShared = async (raw, id) => {
    const scope = scopeOf(raw), b = binding(scope, id, "SHARED");
    await authorize(scope, "reconcile");
    if (save(scope, id)) await writer.reconcile(scope, id, callbacks(scope, b));
    return dto(scope, b);
  };
  const checkLocalOverlap = (scope, fromMs, toMs, requestId) => {
    if (store.actives(scope.erpUser).length || shared.activeRow(scope.erpUser)) {
      fail(409, "Finish or reconcile active timers before adding manual time.");
    }
    const singles = db.prepare(
      "SELECT 1 FROM segments g JOIN sessions s ON s.id=g.session_id WHERE s.user=? AND s.status!='discarded' AND g.from_ms<? AND g.to_ms>? LIMIT 1")
      .get(scope.erpUser, toMs, fromMs);
    const singleLegacy = db.prepare(
      "SELECT 1 FROM sessions s WHERE s.user=? AND s.status!='discarded' AND s.started_ms<? AND COALESCE(s.ended_ms,?)>? " +
      "AND NOT EXISTS(SELECT 1 FROM segments g WHERE g.session_id=s.id) LIMIT 1")
      .get(scope.erpUser, toMs, now(), fromMs);
    const groups = db.prepare(
      "SELECT 1 FROM shared_segments g JOIN shared_sessions s ON s.id=g.session_id WHERE s.user=? AND s.status!='discarded' AND g.from_ms<? AND g.to_ms>? LIMIT 1")
      .get(scope.erpUser, toMs, fromMs);
    const manuals = db.prepare(
      "SELECT 1 FROM shared_manual_requests WHERE user=? AND request_key<>? AND status!='discarded' AND started_ms<? AND ended_ms>? LIMIT 1")
      .get(scope.erpUser, requestId, toMs, fromMs);
    if (singles || singleLegacy || groups || manuals) fail(409, "Manual work overlaps an existing local timer or manual intent.");
  };
  const checkNativeOverlap = async (scope, input) => {
    if (typeof providers.readOverlaps !== "function") fail(503, "Complete native ERP overlap inspection is required for manual time.");
    const proof = await providers.readOverlaps(scope, { fromMs: input.fromMs, toMs: input.toMs });
    if (proof?.complete !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser || !Array.isArray(proof.intervals)) {
      fail(503, "Native ERP overlap inspection is incomplete.");
    }
    for (const interval of proof.intervals) {
      if (!interval?.id || !Number.isSafeInteger(interval.fromMs) || !Number.isSafeInteger(interval.toMs) ||
          interval.toMs <= interval.fromMs || ![0, 1].includes(interval.docstatus)) {
        fail(503, "Native ERP overlap evidence is invalid.");
      }
      if (overlaps(interval.fromMs, interval.toMs, input.fromMs, input.toMs)) {
        fail(409, "Manual work overlaps existing ERP time, including ERP-only entries.");
      }
    }
  };
  const manual = async (raw, supplied) => {
    const scope = scopeOf(raw), input = normalize(supplied, true);
    await authorize(scope, "identity");
    let existing = findRequest(scope, input.requestId);
    if (existing) {
      if (existing.mode !== "MANUAL" || existing.payload_hash !== sha(input)) fail(409, "This manual request has different frozen details.");
      if (save(scope, existing.session_id)?.state === "PENDING") {
        await sendFrozen(scope, existing);
      } else if (save(scope, existing.session_id)) await writer.reconcile(scope, existing.session_id, callbacks(scope, existing));
      return dto(scope, existing);
    }
    // Capture before registration, not after native validation: a new intake
    // must not appear behind a status operation's all-owner idle scan.
    const intakeGuards = input.tasks.map(task => ({
      taskId: task.taskId, guard: timer.captureTaskStatusGuard(scope, task.taskId),
    }));
    store.transaction(() => {
      assertLocalMutation(scope);
      for (const item of intakeGuards) timer.assertTaskStatusGuard(scope, item.taskId, item.guard);
      const queued = manualIntake(scope, input.requestId);
      if (queued && queued.payload_hash !== sha(input)) fail(409, "This manual request has different frozen details.");
      if (!queued) db.prepare("INSERT INTO support_manual_intakes VALUES(?,?,?,?,?,'PENDING_VALIDATION',NULL,?,?)")
        .run(erpSite, scope.erpUser, input.requestId, sha(input), JSON.stringify(input), now(), now());
    });
    try {
    await writer.assertOwnership(scope);
    const details = await validateSelection(scope, input, "manual");
    checkLocalOverlap(scope, input.fromMs, input.toMs, input.requestId);
    await checkNativeOverlap(scope, input);
    await authorize(scope, "identity");
    const sessionId = "manual:" + sha([erpSite, scope.erpUser, input.requestId]);
    store.transaction(() => {
      assertLocalMutation(scope);
      existing = findRequest(scope, input.requestId);
      if (existing) {
        if (existing.mode !== "MANUAL" || existing.payload_hash !== sha(input)) fail(409, "This manual request has different frozen details.");
        return;
      }
      checkLocalOverlap(scope, input.fromMs, input.toMs, input.requestId);
      for (const proof of details.proof) timer.assertTaskStatusGuard(scope, proof.taskId, proof.taskStatusGuard);
      insertBinding(scope, sessionId, "MANUAL", input, details);
      db.prepare("INSERT INTO shared_manual_requests(user,request_key,payload_hash,status,updated_ms,tasks_json,started_ms,ended_ms) " +
        "VALUES(?,?,?,'pending',?,?,?,?)").run(scope.erpUser, input.requestId, sha(input), now(),
          JSON.stringify(input.tasks.map(task => ({ task: task.taskId, project: task.projectId, weight: task.weight }))),
          input.fromMs, input.toMs);
      const b = binding(scope, sessionId, "MANUAL"), intent = bodyFor(scope, b, [{ from_ms: input.fromMs, to_ms: input.toMs }]);
      writer.record(scope, { sessionId, ...intent });
      db.prepare("UPDATE support_manual_intakes SET state='RECORDED',error_code=NULL,updated_ms=? WHERE erp_site=? AND erp_user=? AND request_id=?")
        .run(now(), erpSite, scope.erpUser, input.requestId);
    });
    const b = findRequest(scope, input.requestId);
    await sendFrozen(scope, b);
    return dto(scope, b);
    } catch (error) {
      const queued = manualIntake(scope, input.requestId);
      if (queued && !findRequest(scope, input.requestId)) {
        db.prepare("UPDATE support_manual_intakes SET state='BLOCKED',error_code=?,updated_ms=? WHERE erp_site=? AND erp_user=? AND request_id=?")
          .run(error.code || "MANUAL_VALIDATION_PENDING", now(), erpSite, scope.erpUser, input.requestId);
        if (![401,403].includes(error.status)) error.manual = {
          requestId: input.requestId, state: "PENDING_VALIDATION", persisted: true,
          errorCode: error.code || "MANUAL_VALIDATION_PENDING", result: queuedManual(scope, manualIntake(scope, input.requestId)),
        };
      }
      throw error;
    }
  };
  const retryManual = async (raw, requestId) => {
    const scope = scopeOf(raw);
    await authorize(scope, "identity");
    const b = findRequest(scope, requestKey(requestId));
    if (!b || b.mode !== "MANUAL") fail(404, "Manual time request not found.");
    const retained = dto(scope, b);
    if (retained.canRetryOriginal !== true) {
      throw Object.assign(new Error("Only an undispatched original manual request can retry. Verify the retained ERP result."),
        { status: 409, timer: retained });
    }
    // Recover only the server's immutable command. Reapply the normal interval
    // bounds and payload check; no new intake, ID, allocation or native body.
    const { fromMs, toMs, ...original } = parse(b.payload_json);
    if (original.requestId !== b.request_id || sha(normalize(original, true)) !== b.payload_hash) {
      fail(409, "The retained manual request no longer matches its frozen details.");
    }
    await sendFrozen(scope, b);
    return dto(scope, b);
  };
  const reconcileManual = async (raw, requestId) => {
    const scope = scopeOf(raw);
    await authorize(scope, "identity");
    const b = findRequest(scope, requestKey(requestId));
    if (!b || b.mode !== "MANUAL") {
      const queued = manualIntake(scope, requestId);
      if (queued && !b) return queuedManual(scope, queued);
      fail(404, "Manual time request not found.");
    }
    if (save(scope, b.session_id)) await writer.reconcile(scope, b.session_id, callbacks(scope, b));
    return dto(scope, b);
  };
  const startIndependent = async (raw, input) => {
    const scope = scopeOf(raw);
    if (!timer.supportsIndependent) fail(503, "Independent clocks are not configured on the authoritative writer.");
    const allowed = new Set(["requestId", "taskId", "projectId", "applicationId", "activity", "description"]);
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !allowed.has(key))) {
      fail(422, "Unsupported independent timer fields.");
    }
    return timer.start({ ...input, ...scope, mode: "INDEPENDENT" });
  };
  const requestStatus = async (raw, requestId) => {
    const scope = scopeOf(raw);
    await authorize(scope, "identity");
    canonical(requestId, "time request ID", 200);
    const existing = findRequest(scope, requestId);
    if (existing) return dto(scope, existing);
    const queued = manualIntake(scope, requestId);
    return queued ? queuedManual(scope, queued) : null;
  };
  const status = async raw => {
    const scope = scopeOf(raw);
    await authorize(scope, "identity");
    const bindings = db.prepare(
      "SELECT * FROM support_multi_time_bindings WHERE erp_site=? AND erp_user=? ORDER BY created_ms DESC,session_id DESC LIMIT 100")
      .all(erpSite, scope.erpUser);
    const values = bindings.map(b => dto(scope, b));
    const unresolved = db.prepare("SELECT * FROM support_manual_intakes i WHERE i.erp_site=? AND i.erp_user=? AND " +
      "NOT EXISTS(SELECT 1 FROM support_multi_time_bindings b WHERE b.erp_site=i.erp_site AND b.erp_user=i.erp_user AND b.request_id=i.request_id) " +
      "ORDER BY i.created_ms DESC LIMIT 100").all(erpSite, scope.erpUser);
    values.push(...unresolved.map(row => queuedManual(scope, row)));
    const known = new Set(bindings.map(b => b.session_id));
    const legacyShared = shared.activeRow(scope.erpUser);
    return {
      available: true, complete: true, erpSite, erpUser: scope.erpUser, serverNow: new Date(now()).toISOString(),
      active: values.filter(row => activeStates.includes(row.status)),
      history: values.filter(row => !activeStates.includes(row.status)), historyLimit: 100,
      existingLedgerConflict: Boolean(legacyShared && !known.has(legacyShared.id)),
      manualAvailable: typeof providers.readOverlaps === "function" && providers.historicalAssignmentsAvailable === true,
      manualUnavailableReason: providers.historicalAssignmentsAvailable !== true ? "HISTORICAL_ASSIGNMENT_SOURCE_UNVERIFIED"
        : typeof providers.readOverlaps !== "function" ? "NATIVE_OVERLAP_SOURCE_UNVERIFIED" : null,
    };
  };
  return Object.freeze({ available: true, startShared, pauseShared, resumeShared, stopShared,
    reconcileShared, manual, retryManual, reconcileManual, startIndependent, requestStatus, status,
    freezeAssignment: (scope, boundary) => timer.freezeAssignment(scope, boundary) });
}
