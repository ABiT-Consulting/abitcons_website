import { createHash, randomUUID } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";

const PRIORITIES = new Set(["Low", "Medium", "High", "Urgent"]);
const INPUT_KEYS = new Set([
  "requestId", "projectId", "applicationId", "subject", "details", "priority", "dueDate", "assignee", "start",
]);
const ERRORS = Object.freeze({
  create: "ERP Task creation was not confirmed. Do not create another Task; exact native request correlation or manual ERP review is required.",
  binding: "The Task ID is preserved. Private WorkItem and application binding was not verified; retry binding and assignment.",
  assignment: "The Task ID is preserved. Native assignment was not verified; retry assignment.",
  assignmentProof: "The creator's current native assignment was not verified. The Task ID is preserved and the timer was not started.",
  timerMissing: "The Task was created. A verified native timer adapter is not configured; Start remains pending.",
  timerUncertain: "Timer Start was not confirmed. The Task ID is preserved; reconcile the native timer before another Start.",
  timerNotStarted: "The Task was created and assigned. Its timer was not started because another timer is active. Finish the existing timer, then retry Start on this same Task or open My Tasks.",
  correlation: "No exact native request correlation was verified. Manual ERP review is required; automatic Task creation remains disabled.",
  taskConflict: "Conflicting native Task identity requires manual review. The first verified Task ID is preserved.",
  timerConflict: "Conflicting native timer identity requires manual review. The first verified timer ID is preserved.",
});
let transactionCounter = 0;
const failure = (message, status = 422) => Object.assign(new Error(message), { status });
const canonical = (value, label, max = 140) => {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) throw failure("Invalid " + label + ".");
  return value;
};
const requestKey = value => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{12,90}$/.test(value)) {
    throw failure("A stable request ID of 12–90 letters, digits, underscores or hyphens is required.");
  }
  return value;
};
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function transaction(db, action) {
  const name = "support_internal_create_" + (++transactionCounter);
  db.exec("SAVEPOINT " + name);
  try {
    const result = action();
    db.exec("RELEASE SAVEPOINT " + name);
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT " + name);
    db.exec("RELEASE SAVEPOINT " + name);
    throw error;
  }
}
function normalizeInput(input, creator) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !INPUT_KEYS.has(key))) throw failure("Unsupported internal Task fields.");
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  if (subject.length < 4 || subject.length > 180 || /[\u0000-\u001f\u007f]/.test(subject)) {
    throw failure("Task subject must contain 4–180 characters.");
  }
  const details = input.details === undefined ? "" : input.details;
  if (typeof details !== "string" || details.length > 10000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(details)) {
    throw failure("Task details must contain at most 10,000 characters.");
  }
  const priority = input.priority === undefined ? "Medium" : input.priority;
  if (!PRIORITIES.has(priority)) throw failure("Invalid Task priority.");
  const dueDate = input.dueDate === undefined ? null : input.dueDate;
  if (dueDate !== null && (typeof dueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
      !Number.isFinite(Date.parse(dueDate + "T00:00:00.000Z")) ||
      new Date(dueDate + "T00:00:00.000Z").toISOString().slice(0, 10) !== dueDate)) {
    throw failure("Due date must be an actual calendar date in YYYY-MM-DD format.");
  }
  const start = input.start === undefined ? false : input.start;
  if (typeof start !== "boolean") throw failure("Start must be true or false.");
  const assignee = canonical(input.assignee === undefined ? creator : input.assignee, "ERP assignee");
  if (start && assignee !== creator) throw failure("Create and Start requires assignment to the current creator.", 403);
  return Object.freeze({
    requestId: requestKey(input.requestId),
    projectId: canonical(input.projectId, "ERP Project ID"),
    applicationId: canonical(input.applicationId, "application ID"),
    subject, details, priority, dueDate, assignee, start,
  });
}

/**
 * Candidate SQLite orchestration only: no native ERP schema or timer ledger.
 * Providers own fresh native authorization and verified, idempotent binding /
 * assignment. Creation returns its Task ID before those later operations.
 */
export function createInternalTaskWorkflow({
  db, erpSite: configuredSite, providers, clock = Date.now, leaseMs = 120000,
}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (!db || !providers || ["validate", "createTask", "bindPrivateTask", "ensureAssignment"]
    .some(name => typeof providers[name] !== "function")) {
    throw failure("Verified validation, Task creation, private binding and assignment providers are required.", 503);
  }
  if (!Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > 900000 || typeof clock !== "function") {
    throw failure("Invalid internal Task workflow lease configuration.");
  }
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw failure("A valid server clock is required.", 503);
    return value;
  };
  transaction(db, () => {
    db.exec([
      "CREATE TABLE IF NOT EXISTS support_internal_create_schema (singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL);",
      "INSERT OR IGNORE INTO support_internal_create_schema(singleton,version) VALUES(1,1);",
    ].join("\n"));
    if (db.prepare("SELECT version FROM support_internal_create_schema WHERE singleton=1").get()?.version !== 1) {
      throw failure("Unsupported internal Task request schema; reviewed migration required.", 503);
    }
    db.exec([
      "CREATE TABLE IF NOT EXISTS support_internal_create_requests (",
      " erp_site TEXT NOT NULL, creator TEXT NOT NULL, request_id TEXT NOT NULL,",
      " payload_hash TEXT NOT NULL, payload_json TEXT NOT NULL, company TEXT NOT NULL, task_id TEXT,",
      " creation_status TEXT NOT NULL CHECK(creation_status IN ('PENDING','CREATING','CREATED','UNCERTAIN','CONFLICT')), creation_error TEXT,",
      " binding_status TEXT NOT NULL CHECK(binding_status IN ('PENDING','BOUND','FAILED')), binding_error TEXT,",
      " assignment_status TEXT NOT NULL CHECK(assignment_status IN ('PENDING','CONFIRMED','FAILED')), assignment_error TEXT,",
      " assignee TEXT NOT NULL, creator_assigned INTEGER NOT NULL DEFAULT 0 CHECK(creator_assigned IN (0,1)),",
      " timer_status TEXT NOT NULL CHECK(timer_status IN ('NOT_REQUESTED','PENDING','STARTING','STARTED','UNCERTAIN')), timer_error TEXT, timer_id TEXT,",
      " lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL CHECK(revision>0),",
      " created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,",
      " PRIMARY KEY(erp_site,creator,request_id),",
      " CHECK(creation_status!='CREATED' OR task_id IS NOT NULL),",
      " CHECK(binding_status!='BOUND' OR task_id IS NOT NULL),",
      " CHECK(assignment_status!='CONFIRMED' OR (task_id IS NOT NULL AND binding_status='BOUND')),",
      " CHECK(timer_status!='STARTED' OR (task_id IS NOT NULL AND timer_id IS NOT NULL))",
      ");",
      "CREATE TABLE IF NOT EXISTS support_internal_create_audit (",
      " id INTEGER PRIMARY KEY AUTOINCREMENT, erp_site TEXT NOT NULL, creator TEXT NOT NULL, request_id TEXT NOT NULL,",
      " event TEXT NOT NULL, task_id TEXT, details_json TEXT NOT NULL, created_ms INTEGER NOT NULL",
      ");",
      "CREATE INDEX IF NOT EXISTS idx_support_internal_create_audit",
      " ON support_internal_create_audit(erp_site,creator,request_id,id);",
      "CREATE TRIGGER IF NOT EXISTS support_internal_create_identity_immutable",
      " BEFORE UPDATE ON support_internal_create_requests",
      " WHEN OLD.erp_site!=NEW.erp_site OR OLD.creator!=NEW.creator OR OLD.request_id!=NEW.request_id",
      " OR OLD.payload_hash!=NEW.payload_hash OR OLD.payload_json!=NEW.payload_json OR OLD.company!=NEW.company",
      " OR OLD.assignee!=NEW.assignee OR (OLD.task_id IS NOT NULL AND OLD.task_id IS NOT NEW.task_id)",
      " OR (OLD.timer_id IS NOT NULL AND OLD.timer_id IS NOT NEW.timer_id)",
      " BEGIN SELECT RAISE(ABORT,'Internal Task request identity is immutable'); END;",
    ].join("\n"));
  });
  const currentUser = ctx => {
    if (!ctx?.erpUser) throw failure("An authenticated ERP user is required.", 401);
    const user = canonical(ctx.erpUser, "ERP user");
    if (ctx.erpSite !== undefined && normalizeErpSite(ctx.erpSite) !== erpSite) {
      throw failure("ERP session site does not match this request.", 403);
    }
    return user;
  };
  const read = (user, id) => db.prepare(
    "SELECT * FROM support_internal_create_requests WHERE erp_site=? AND creator=? AND request_id=?"
  ).get(erpSite, user, id) || null;
  const audit = (row, event, details = {}) => db.prepare(
    "INSERT INTO support_internal_create_audit(erp_site,creator,request_id,event,task_id,details_json,created_ms) VALUES(?,?,?,?,?,?,?)"
  ).run(erpSite, row.creator, row.request_id, event, row.task_id, JSON.stringify(details), now());
  const write = (row, patch, event, details = {}) => {
    const fields = { ...patch, revision: row.revision + 1, updated_ms: now() };
    const keys = Object.keys(fields);
    const result = db.prepare("UPDATE support_internal_create_requests SET " +
      keys.map(key => key + "=?").join(",") + " WHERE erp_site=? AND creator=? AND request_id=? AND revision=?")
      .run(...keys.map(key => fields[key]), erpSite, row.creator, row.request_id, row.revision);
    if (result.changes !== 1) throw failure("Request changed; refresh the existing request.", 409);
    const after = read(row.creator, row.request_id);
    audit(after, event, details);
    return after;
  };
  const active = row => Boolean(row?.lease_token && row.lease_until > now());
  // PENDING is retryable only while no native creation dispatch or identity was
  // ever recorded. Never reinterpret an older UNCERTAIN request as unsent.
  const undispatchedCreation = row => Boolean(row && row.creation_status === "PENDING" &&
    row.task_id === null && row.binding_status === "PENDING" && row.assignment_status === "PENDING" &&
    ["NOT_REQUESTED", "PENDING"].includes(row.timer_status) && row.timer_id === null &&
    !db.prepare("SELECT 1 FROM support_internal_create_audit WHERE erp_site=? AND creator=? AND request_id=? " +
      "AND event IN ('CREATE_DISPATCHED','TASK_ID_PERSISTED','TASK_ID_RECONCILED','TASK_ID_CONFLICT') LIMIT 1")
      .get(erpSite, row.creator, row.request_id));
  const recoverExpired = row => {
    if (!row?.lease_token || active(row)) return row;
    const patch = { lease_token: null, lease_until: 0 };
    if (row.creation_status === "CREATING" && !row.task_id) {
      Object.assign(patch, { creation_status: "UNCERTAIN", creation_error: ERRORS.create });
    }
    if (row.timer_status === "STARTING") {
      Object.assign(patch, { timer_status: "UNCERTAIN", timer_error: ERRORS.timerUncertain });
    }
    return write(row, patch, "LEASE_EXPIRED");
  };
  const receipt = row => {
    const stage = (status, error) => ({ status, ...(error ? { error } : {}) });
    const busy = active(row);
    const retryActions = [];
    if (!busy && undispatchedCreation(row)) retryActions.push("create");
    if (!busy && row.creation_status === "UNCERTAIN" && typeof providers.resolveCreatedTask === "function") {
      retryActions.push("reconcile");
    }
    if (!busy && row.creation_status === "CREATED" && row.task_id) {
      if (row.binding_status !== "BOUND" || row.assignment_status !== "CONFIRMED") retryActions.push("assignment");
      else if (typeof providers.startTimer === "function" && row.creator_assigned === 1 && row.timer_error !== ERRORS.timerConflict &&
        (row.timer_status === "PENDING" || (row.timer_status === "UNCERTAIN" && providers.startTimerSupportsIdempotency === true))) {
        retryActions.push("start");
      }
    }
    const creation = stage(row.creation_status, row.creation_error);
    const binding = stage(row.binding_status, row.binding_error);
    const assignment = {
      ...stage(row.assignment_status, row.assignment_error),
      assignee: row.assignee, creatorAssigned: row.creator_assigned === 1,
    };
    const timer = {
      ...stage(row.timer_status === "STARTING" ? "PENDING" : row.timer_status, row.timer_error),
      ...(row.timer_id ? { id: row.timer_id } : {}),
      ...(!busy && !row.timer_id && row.timer_status === "PENDING" && row.timer_error === ERRORS.timerNotStarted
        ? { outcome: "NOT_STARTED", verified: true } : {}),
    };
    const message = busy ? "The existing request is being processed; refresh this same request." :
      creation.error || binding.error || assignment.error || timer.error ||
      (undispatchedCreation(row) ? "Task creation has not been sent to ERP. Retry this same request when the service is available." :
      row.task_id ? "Task " + row.task_id + " is created; creation, assignment and timer outcomes are recorded separately."
        : "The request intent is recorded; ERP Task creation has not been confirmed.");
    return { requestId: row.request_id, taskId: row.task_id, creation, binding, assignment, timer, retryActions, message };
  };
  const attachReceipt = (error, user, id) => {
    const problem = error instanceof Error ? error : failure("Internal Task operation failed.", 503);
    const row = read(user, id);
    if (row && !problem.result && problem.status !== 401 && problem.status !== 403) problem.result = receipt(row);
    return problem;
  };
  async function validate(ctx, payload, row, stage) {
    const user = currentUser(ctx);
    if (row && row.creator !== user) throw failure("Task request not found.", 404);
    const result = await providers.validate(ctx, payload, {
      stage, erpSite, requestId: payload.requestId, taskId: row?.task_id || null, company: row?.company || null,
    });
    const company = canonical(result?.company, "verified ERP Company");
    if (row && row.company !== company) throw failure("The Project Company changed; the original request requires review.", 409);
    return company;
  }
  const claim = (user, id, payload, company, mode) => transaction(db, () => {
    let row = read(user, id);
    if (!row) {
      if (mode !== "execute") throw failure("Task request not found.", 404);
      const timestamp = now();
      db.prepare([
        "INSERT INTO support_internal_create_requests",
        "(erp_site,creator,request_id,payload_hash,payload_json,company,creation_status,binding_status,assignment_status,assignee,timer_status,revision,created_ms,updated_ms)",
        "VALUES(?,?,?,?,?,?,'PENDING','PENDING','PENDING',?,?,1,?,?)",
      ].join(" ")).run(erpSite, user, id, hash(payload), JSON.stringify(payload), company, payload.assignee,
        payload.start ? "PENDING" : "NOT_REQUESTED", timestamp, timestamp);
      row = read(user, id);
      audit(row, "INTENT_RECORDED", { payloadHash: row.payload_hash });
    }
    if (row.payload_hash !== hash(payload)) throw failure("This request ID is already bound to a different Task payload.", 409);
    if (row.company !== company) throw failure("The Project Company changed; the original request requires review.", 409);
    if (active(row)) throw failure("This request is already processing; refresh the same request.", 409);
    row = recoverExpired(row);
    // Replays report existing results. Only an intent which never entered the
    // native creation stage can proceed through execute again.
    if (mode === "execute" && row.creation_status !== "PENDING") return { row, token: null };
    const token = randomUUID();
    row = write(row, { lease_token: token, lease_until: now() + leaseMs }, "REQUEST_CLAIMED", { mode });
    return { row, token };
  });
  const owned = (user, id, token) => {
    const row = read(user, id);
    return Boolean(row && row.lease_token === token && active(row));
  };
  const change = (user, id, token, patch, event, details) => transaction(db, () => {
    const row = read(user, id);
    if (!row || row.lease_token !== token || !active(row)) throw failure("Request lease expired; refresh the existing request.", 409);
    return write(row, { ...patch, lease_until: now() + leaseMs }, event, details);
  });
  const release = (user, id, token) => {
    if (!token) return;
    transaction(db, () => {
      const row = read(user, id);
      if (row?.lease_token === token) {
        if (active(row)) write(row, { lease_token: null, lease_until: 0 }, "REQUEST_RELEASED");
        else recoverExpired(row);
      }
    });
  };
  async function authorizeStage(ctx, user, id, token, stage) {
    const row = read(user, id);
    await validate(ctx, Object.freeze(JSON.parse(row.payload_json)), row, stage);
    if (currentUser(ctx) !== user) throw failure("The current ERP user changed.", 403);
    change(user, id, token, {}, "STAGE_AUTHORIZED", { stage });
    return read(user, id);
  }
  const args = row => ({
    erpSite, company: row.company, requestId: row.request_id,
    taskId: row.task_id, payload: Object.freeze(JSON.parse(row.payload_json)),
  });
  // This monotonic receipt write deliberately accepts a late verified response
  // after lease loss. It records the real ID but never resumes side effects.
  const observeTask = (user, id, taskId, event) => transaction(db, () => {
    let row = read(user, id);
    if (row.task_id && row.task_id !== taskId) {
      return write(row, { creation_status: "CONFLICT", creation_error: ERRORS.taskConflict },
        "TASK_ID_CONFLICT", { preservedTaskId: row.task_id, observedTaskId: taskId });
    }
    if (row.creation_status === "CONFLICT") return row;
    return write(row, { task_id: taskId, creation_status: "CREATED", creation_error: null }, event);
  });
  const observeTimer = (user, id, timerId) => transaction(db, () => {
    const row = read(user, id);
    if (row.timer_id && row.timer_id !== timerId) {
      return write(row, { timer_status: "UNCERTAIN", timer_error: ERRORS.timerConflict },
        "TIMER_ID_CONFLICT", { preservedTimerId: row.timer_id, observedTimerId: timerId });
    }
    return write(row, { timer_id: timerId, timer_status: "STARTED", timer_error: null }, "TIMER_VERIFIED");
  });
  const propagateAuthority = error => {
    if (error?.status === 401 || error?.status === 403) throw error;
  };
  async function bindAndAssign(ctx, user, id, token) {
    let row = read(user, id);
    if (row.binding_status !== "BOUND") {
      row = await authorizeStage(ctx, user, id, token, "binding");
      try {
        const result = await providers.bindPrivateTask(ctx, args(row));
        if (result?.verified !== true) throw failure("Private binding did not return verified proof.", 502);
        if (!owned(user, id, token)) return false;
        row = change(user, id, token, { binding_status: "BOUND", binding_error: null }, "PRIVATE_BINDING_VERIFIED");
      } catch (error) {
        if (owned(user, id, token)) change(user, id, token, {
          binding_status: "FAILED", binding_error: ERRORS.binding,
        }, "PRIVATE_BINDING_FAILED");
        propagateAuthority(error);
        return false;
      }
    }
    if (row.assignment_status !== "CONFIRMED") {
      row = await authorizeStage(ctx, user, id, token, "assignment");
      try {
        const result = await providers.ensureAssignment(ctx, { ...args(row), verifyOnly: false });
        if (result?.verified !== true || result.assignee !== row.assignee ||
            typeof result.creatorAssigned !== "boolean" || (row.assignee === user && !result.creatorAssigned)) {
          throw failure("Native assignment did not return exact verified proof.", 502);
        }
        if (!owned(user, id, token)) return false;
        change(user, id, token, {
          assignment_status: "CONFIRMED", assignment_error: null, creator_assigned: result.creatorAssigned ? 1 : 0,
        }, "NATIVE_ASSIGNMENT_VERIFIED");
      } catch (error) {
        if (owned(user, id, token)) change(user, id, token, {
          assignment_status: "FAILED", assignment_error: ERRORS.assignment, creator_assigned: 0,
        }, "NATIVE_ASSIGNMENT_FAILED");
        propagateAuthority(error);
        return false;
      }
    }
    return true;
  }
  async function start(ctx, user, id, token) {
    let row = read(user, id);
    const payload = JSON.parse(row.payload_json);
    if (!payload.start || row.timer_status === "STARTED") return;
    if (row.binding_status !== "BOUND" || row.assignment_status !== "CONFIRMED") {
      throw failure("Private binding and native assignment must be verified before Start.", 409);
    }
    row = await authorizeStage(ctx, user, id, token, "start");
    if (row.timer_error === ERRORS.timerConflict) throw failure(ERRORS.timerConflict, 409);
    if (typeof providers.startTimer !== "function") {
      change(user, id, token, row.timer_status === "UNCERTAIN"
        ? { timer_error: ERRORS.timerUncertain }
        : { timer_status: "PENDING", timer_error: ERRORS.timerMissing }, "START_ADAPTER_PENDING");
      return;
    }
    if (row.timer_status === "UNCERTAIN" && providers.startTimerSupportsIdempotency !== true) {
      throw failure("Native timer confirmation is uncertain; an idempotent verified adapter is required before retry.", 409);
    }
    try {
      // Verification must never recreate a native assignment removed after the
      // original create. The service adapter must honor verifyOnly.
      const proof = await providers.ensureAssignment(ctx, { ...args(row), verifyOnly: true });
      if (proof?.verified !== true || proof.assignee !== row.assignee || row.assignee !== user || proof.creatorAssigned !== true) {
        throw failure("Current creator assignment is not verified.", 409);
      }
      if (!owned(user, id, token)) return;
    } catch (error) {
      if (owned(user, id, token)) change(user, id, token, {
        assignment_status: "FAILED", assignment_error: ERRORS.assignmentProof, creator_assigned: 0,
        timer_status: row.timer_status === "UNCERTAIN" ? "UNCERTAIN" : "PENDING",
        timer_error: row.timer_status === "UNCERTAIN" ? ERRORS.timerUncertain : ERRORS.assignmentProof,
      }, "START_ASSIGNMENT_DENIED");
      propagateAuthority(error);
      return;
    }
    // The proof above is a native read; revalidate authority after it before
    // performing the timer side effect.
    row = await authorizeStage(ctx, user, id, token, "start");
    const previouslyUncertain = row.timer_status === "UNCERTAIN";
    const timerRequestId = "support-internal-start:" + hash([erpSite, user, id]);
    change(user, id, token, { timer_status: "STARTING", timer_error: null }, "START_DISPATCHED");
    let result;
    try {
      result = await providers.startTimer(ctx, {
        ...args(row), idempotencyKey: timerRequestId,
      });
      if (result?.verified !== true || result.taskId !== row.task_id || result.erpUser !== user) {
        throw failure("Native timer did not return exact verified proof.", 502);
      }
      canonical(result.id, "native timer ID");
    } catch (error) {
      const proof = error?.timer;
      const notStarted = !previouslyUncertain && !row.timer_id && error?.status === 409 &&
        proof?.schemaVersion === 1 && proof.outcome === "NOT_STARTED" && proof.reason === "ACTIVE_TIMER_CONFLICT" &&
        proof.verified === true && proof.mode === "SINGLE" && !proof.id && !proof.status &&
        proof.erpSite === erpSite && proof.erpUser === user && proof.requestId === timerRequestId &&
        proof.taskId === row.task_id && proof.applicationId === payload.applicationId;
      if (owned(user, id, token)) change(user, id, token, notStarted
        ? { timer_status: "PENDING", timer_error: ERRORS.timerNotStarted }
        : { timer_status: "UNCERTAIN", timer_error: ERRORS.timerUncertain },
      notStarted ? "START_REJECTED_BEFORE_CREATION" : "START_UNCERTAIN");
      propagateAuthority(error);
      return;
    }
    observeTimer(user, id, result.id);
  }
  async function create(ctx, user, id, token) {
    let row = await authorizeStage(ctx, user, id, token, "create");
    if (!undispatchedCreation(row)) throw failure("Only an undispatched Task request may retry creation.", 409);
    // Read-only provider preparation must finish before the durable native
    // dispatch boundary. A failed ERP identity/project read leaves the original
    // intent PENDING, and the lease is checked again before any native write.
    const prepared = typeof providers.prepareTask === "function"
      ? await providers.prepareTask(ctx, args(row)) : undefined;
    row = change(user, id, token, { creation_status: "CREATING", creation_error: null }, "CREATE_DISPATCHED");
    let taskId;
    try {
      const result = await providers.createTask(ctx, { ...args(row), ...(prepared === undefined ? {} : { prepared }) });
      taskId = canonical(result?.taskId, "verified ERP Task ID");
    } catch (error) {
      if (owned(user, id, token)) change(user, id, token, {
        creation_status: "UNCERTAIN", creation_error: ERRORS.create,
      }, "CREATE_UNCERTAIN");
      propagateAuthority(error);
      return;
    }
    try {
      // Persist the ID before binding, assignment or Start can fail.
      row = observeTask(user, id, taskId, "TASK_ID_PERSISTED");
    } catch {
      const error = failure("ERP Task " + taskId + " was created but durable receipt storage failed. Preserve this ID and request ID for manual recovery; do not create again.", 503);
      error.result = { ...receipt(read(user, id)), taskId,
        creation: { status: "CREATED", error: error.message }, retryActions: [], message: error.message };
      throw error;
    }
    if (!owned(user, id, token) || row.creation_status !== "CREATED") return;
    if (await bindAndAssign(ctx, user, id, token)) await start(ctx, user, id, token);
  }
  async function reconcile(ctx, user, id, token) {
    let row = read(user, id);
    if (row.task_id || row.creation_status === "CONFLICT") return;
    if (row.creation_status !== "UNCERTAIN") throw failure("Task creation has not entered an uncertain state.", 409);
    if (typeof providers.resolveCreatedTask !== "function") {
      change(user, id, token, { creation_error: ERRORS.correlation }, "CORRELATION_ADAPTER_PENDING");
      return;
    }
    row = await authorizeStage(ctx, user, id, token, "reconcile");
    let result;
    try {
      result = await providers.resolveCreatedTask(ctx, args(row));
      if (result?.verified !== true || result.requestId !== id || result.erpUser !== user ||
          normalizeErpSite(result.erpSite) !== erpSite) throw failure("Exact request correlation was not verified.", 502);
      canonical(result.taskId, "verified ERP Task ID");
    } catch (error) {
      if (owned(user, id, token)) change(user, id, token, { creation_error: ERRORS.correlation }, "CORRELATION_UNVERIFIED");
      propagateAuthority(error);
      return;
    }
    row = observeTask(user, id, result.taskId, "TASK_ID_RECONCILED");
    if (owned(user, id, token) && row.creation_status === "CREATED") {
      // Reconciliation does not unexpectedly start time. The user can retry
      // Start explicitly after the recovered assignment is confirmed.
      await bindAndAssign(ctx, user, id, token);
    }
  }
  async function execute(ctx, input) {
    const user = currentUser(ctx);
    const payload = normalizeInput(input, user);
    const id = payload.requestId;
    let token = null;
    try {
      const before = read(user, id);
      const company = await validate(ctx, payload, before, "attempt");
      const claimed = claim(user, id, payload, company, "execute");
      token = claimed.token;
      if (token) await create(ctx, user, id, token);
    } catch (error) {
      release(user, id, token);
      token = null;
      throw attachReceipt(error, user, id);
    } finally {
      release(user, id, token);
    }
    return receipt(read(user, id));
  }
  async function retry(ctx, id, options = {}) {
    const user = currentUser(ctx);
    requestKey(id);
    if (!options || typeof options !== "object" || Array.isArray(options) ||
        Object.keys(options).some(key => key !== "action") ||
        !["create", "assignment", "start", "reconcile"].includes(options.action)) throw failure("Invalid Task retry action.");
    let token = null;
    try {
      const before = read(user, id);
      if (!before) throw failure("Task request not found.", 404);
      const payload = Object.freeze(JSON.parse(before.payload_json));
      const company = await validate(ctx, payload, before, "attempt");
      const claimed = claim(user, id, payload, company, options.action);
      token = claimed.token;
      if (options.action === "create") {
        if (!undispatchedCreation(claimed.row)) throw failure("Only an undispatched Task request may retry creation.", 409);
        await create(ctx, user, id, token);
      } else if (options.action === "reconcile") await reconcile(ctx, user, id, token);
      else {
        const row = read(user, id);
        if (row.creation_status !== "CREATED" || !row.task_id) throw failure("A verified Task ID is required for this retry.", 409);
        if (options.action === "assignment") await bindAndAssign(ctx, user, id, token);
        else {
          if (!payload.start) throw failure("This create-only request did not request timer Start.");
          await start(ctx, user, id, token);
        }
      }
    } catch (error) {
      release(user, id, token);
      token = null;
      throw attachReceipt(error, user, id);
    } finally {
      release(user, id, token);
    }
    return receipt(read(user, id));
  }
  async function status(ctx, id) {
    const user = currentUser(ctx);
    requestKey(id);
    try {
      const row = read(user, id);
      if (!row) throw failure("Task request not found.", 404);
      await validate(ctx, Object.freeze(JSON.parse(row.payload_json)), row, "status");
      return receipt(transaction(db, () => recoverExpired(read(user, id))));
    } catch (error) {
      throw attachReceipt(error, user, id);
    }
  }
  return Object.freeze({ erpSite, schemaVersion: 1, execute, retry, status });
}
