import { createHash, randomUUID } from "node:crypto";

export const SUPPORT_TASK_STATUS_PREPARATION_MS = 180000;
export const SUPPORT_TASK_STATUS_PENDING_STATES = Object.freeze(["PREPARING", "DISPATCHING", "PENDING"]);
export const SUPPORT_TASK_STATUS_TERMINAL_STATES = Object.freeze(["VERIFIED", "NOT_EXECUTED", "CONFLICT", "REJECTED", "SUPERSEDED"]);
export const SUPPORT_TASK_STATUS_ERRORS = Object.freeze(Object.fromEntries([
  ["INPUT_INVALID", 422, "Provide a valid status request, current status and exact native version."],
  ["ACCESS_DENIED", 404, "Task not found or no longer accessible."],
  ["REQUEST_NOT_FOUND", 404, "Status request not found."],
  ["REQUEST_REUSED", 409, "This request ID is already bound to a different status change."],
  ["SCOPE_CHANGED", 409, "The Task's Project or Company changed. Review its current scope."],
  ["VERSION_CONFLICT", 409, "The Task changed. Refresh its status before saving another change."],
  ["OPTIONS_UNAVAILABLE", 503, "The installed ERP status options could not be verified."],
  ["OPTION_UNAVAILABLE", 422, "Choose an available status from the current ERP options."],
  ["TEMPLATE_POLICY", 422, "This status is incompatible with the Task's native template setting."],
  ["NOT_ENABLED", 503, "Status changes are not enabled in this reviewed runtime."],
  ["TIME_ACTIVE", 409, "Resolve the Task's active or unsaved time before completing or cancelling it."],
  ["TIME_UNVERIFIABLE", 503, "The authoritative Task time state could not be verified."],
  ["TASK_BUSY", 409, "A status request for this Task still requires verification."],
  ["PREPARATION_EXPIRED", 409, "Status preparation expired before dispatch. Refresh before a new explicit save."],
  ["PREPARATION_FAILED", 503, "The status request could not be prepared. No update was dispatched."],
  ["REVIEW_REQUIRED", 409, "This Task's status request requires scoped native review."],
  ["RECEIPT_UNAVAILABLE", 503, "The durable status receipt could not be verified."],
  ["NATIVE_REJECTED", 422, "ERP rejected the requested status change. Review the current status and requirements."],
  ["AWAITING_READBACK", 202, "The status request requires native readback. No repeat update will be sent."],
  ["VERIFIED", 200, "The requested status was verified."],
  ["SUPERSEDED", 200, "ERP now reports a different status. Review the current status before another explicit save."],
].map(([name, status, message]) => ["TASK_STATUS_" + name, Object.freeze({ status, message })])));

export function supportTaskStatusPublicError(error) {
  const known = Object.hasOwn(SUPPORT_TASK_STATUS_ERRORS, error?.code) ? SUPPORT_TASK_STATUS_ERRORS[error.code] : null;
  return known && error.status === known.status
    ? { status: known.status, code: error.code, error: known.message } : null;
}
export function supportTaskStatusError(code) {
  const known = Object.hasOwn(SUPPORT_TASK_STATUS_ERRORS, code) ? SUPPORT_TASK_STATUS_ERRORS[code] : SUPPORT_TASK_STATUS_ERRORS.TASK_STATUS_RECEIPT_UNAVAILABLE;
  return Object.assign(new Error(known.message), { code: Object.hasOwn(SUPPORT_TASK_STATUS_ERRORS, code)
    ? code : "TASK_STATUS_RECEIPT_UNAVAILABLE", status: known.status });
}
const fail = code => { throw supportTaskStatusError(code); };
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const exactKeys = (value, keys) => record(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pending = state => SUPPORT_TASK_STATUS_PENDING_STATES.includes(state);
const terminal = state => SUPPORT_TASK_STATUS_TERMINAL_STATES.includes(state);
const revisionPattern = /^(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]) (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,6}))?$/;

/** Preserve the exact native value in the PUT; normalize only equality of fractional zero padding. */
export function supportTaskStatusRevisionKey(value) {
  if (typeof value !== "string") return null;
  const match = value.match(revisionPattern);
  if (!match || match[0] !== value) return null;
  const [year, month, day] = match[1].slice(0, 10).split("-").map(Number);
  const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && day <= days[month - 1] ? match[1] + "." + (match[2] || "").padEnd(6, "0") : null;
}
export function parseSupportTaskStatusInput(taskId, body) {
  if (!exact(taskId) || !exactKeys(body, ["requestId", "status", "expectedStatus", "expectedModified"]) ||
      !uuid(body.requestId) || !exact(body.status) || !exact(body.expectedStatus) ||
      !supportTaskStatusRevisionKey(body.expectedModified) || body.status === body.expectedStatus)
    fail("TASK_STATUS_INPUT_INVALID");
  return Object.freeze({ requestId: body.requestId, taskId, intent: Object.freeze({
    status: body.status, expectedStatus: body.expectedStatus, expectedModified: body.expectedModified,
  }) });
}
const iso = value => new Date(value).toISOString();
const transaction = (db, callback) => {
  const name = "task_status_" + randomUUID().replaceAll("-", "");
  db.exec("SAVEPOINT " + name);
  try { const result = callback(); db.exec("RELEASE " + name); return result; }
  catch (error) { db.exec("ROLLBACK TO " + name); db.exec("RELEASE " + name); throw error; }
};

export const SUPPORT_TASK_STATUS_SCHEMA_SQL = [
    "CREATE TABLE IF NOT EXISTS support_task_status_requests(",
    " erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,request_id TEXT NOT NULL,",
    " task_id TEXT NOT NULL,project_id TEXT NOT NULL,company TEXT NOT NULL,payload_json TEXT NOT NULL,payload_hash TEXT NOT NULL,",
    " state TEXT NOT NULL CHECK(state IN ('PREPARING','DISPATCHING','PENDING','VERIFIED','NOT_EXECUTED','CONFLICT','REJECTED','SUPERSEDED')),",
    " created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,lease_until INTEGER NOT NULL,preparation_token TEXT NOT NULL,",
    " dispatched_ms INTEGER,error_code TEXT,native_response_json TEXT,result_json TEXT,evidence TEXT,attribution TEXT,",
    " PRIMARY KEY(erp_site,erp_user,request_id),",
    " CHECK((state IN ('PREPARING','NOT_EXECUTED') AND dispatched_ms IS NULL) OR",
    " (state IN ('DISPATCHING','PENDING','VERIFIED','REJECTED','SUPERSEDED') AND dispatched_ms IS NOT NULL) OR state='CONFLICT'));",
    "CREATE INDEX IF NOT EXISTS idx_support_task_status_actor ON support_task_status_requests(erp_site,erp_user,created_ms DESC,request_id DESC);",
    "CREATE INDEX IF NOT EXISTS idx_support_task_status_task ON support_task_status_requests(erp_site,task_id,state);",
    "CREATE TABLE IF NOT EXISTS support_task_status_tasks(",
    " erp_site TEXT NOT NULL,task_id TEXT NOT NULL,generation INTEGER NOT NULL CHECK(generation>=0),",
    " active_actor TEXT,active_request TEXT,PRIMARY KEY(erp_site,task_id),",
    " CHECK((active_actor IS NULL AND active_request IS NULL) OR (active_actor IS NOT NULL AND active_request IS NOT NULL)));",
    "CREATE TABLE IF NOT EXISTS support_task_status_audit(",
    " id INTEGER PRIMARY KEY AUTOINCREMENT,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,request_id TEXT NOT NULL,",
    " task_id TEXT NOT NULL,event TEXT NOT NULL,reconciliation_actor TEXT NOT NULL,detail_json TEXT,created_ms INTEGER NOT NULL);",
    "CREATE TRIGGER IF NOT EXISTS support_task_status_identity_immutable BEFORE UPDATE ON support_task_status_requests",
    " WHEN OLD.erp_site!=NEW.erp_site OR OLD.erp_user!=NEW.erp_user OR OLD.request_id!=NEW.request_id OR OLD.task_id!=NEW.task_id",
    " OR OLD.project_id!=NEW.project_id OR OLD.company!=NEW.company OR OLD.payload_json!=NEW.payload_json OR OLD.payload_hash!=NEW.payload_hash",
    " OR OLD.created_ms!=NEW.created_ms OR OLD.lease_until!=NEW.lease_until OR OLD.preparation_token!=NEW.preparation_token",
    " OR (OLD.dispatched_ms IS NOT NULL AND OLD.dispatched_ms IS NOT NEW.dispatched_ms)",
    " OR (OLD.native_response_json IS NOT NULL AND OLD.native_response_json IS NOT NEW.native_response_json)",
    " BEGIN SELECT RAISE(ABORT,'Status request identity and native acknowledgement are immutable'); END;",
    "CREATE TRIGGER IF NOT EXISTS support_task_status_terminal_immutable BEFORE UPDATE ON support_task_status_requests",
    " WHEN OLD.state IN ('VERIFIED','NOT_EXECUTED','CONFLICT','REJECTED','SUPERSEDED')",
    " BEGIN SELECT RAISE(ABORT,'Settled status receipt is immutable'); END;",
    "CREATE TRIGGER IF NOT EXISTS support_task_status_transition BEFORE UPDATE OF state ON support_task_status_requests",
    " WHEN NOT(NEW.state=OLD.state OR (OLD.state='PREPARING' AND NEW.state IN ('DISPATCHING','NOT_EXECUTED','CONFLICT'))",
    " OR (OLD.state IN ('DISPATCHING','PENDING') AND NEW.state IN ('PENDING','VERIFIED','CONFLICT','REJECTED','SUPERSEDED')))",
    " BEGIN SELECT RAISE(ABORT,'Invalid status receipt transition'); END;",
    "CREATE TRIGGER IF NOT EXISTS support_task_status_generation_guard BEFORE UPDATE ON support_task_status_tasks",
    " WHEN OLD.erp_site!=NEW.erp_site OR OLD.task_id!=NEW.task_id OR NEW.generation!=OLD.generation+1",
    " BEGIN SELECT RAISE(ABORT,'Status fence generation must advance exactly once'); END;",
    "CREATE TRIGGER IF NOT EXISTS support_task_status_request_retained BEFORE DELETE ON support_task_status_requests",
    " BEGIN SELECT RAISE(ABORT,'Status requests must be retained'); END;",
    "CREATE TRIGGER IF NOT EXISTS support_task_status_generation_retained BEFORE DELETE ON support_task_status_tasks",
    " BEGIN SELECT RAISE(ABORT,'Status generations must be retained'); END;",
    "CREATE TRIGGER IF NOT EXISTS support_task_status_audit_immutable BEFORE UPDATE ON support_task_status_audit",
    " BEGIN SELECT RAISE(ABORT,'Status audit is immutable'); END;",
    "CREATE TRIGGER IF NOT EXISTS support_task_status_audit_retained BEFORE DELETE ON support_task_status_audit",
    " BEGIN SELECT RAISE(ABORT,'Status audit must be retained'); END;",
  ].join("\n");

export function initializeSupportTaskStatusSchema(db) {
  db.exec(SUPPORT_TASK_STATUS_SCHEMA_SQL);
}

export function createSupportTaskStatusWorkflow({ db, erpSite, providers = {}, clock = Date.now,
  preparationLeaseMs = SUPPORT_TASK_STATUS_PREPARATION_MS } = {}) {
  if (!db?.prepare || !exact(erpSite) || !Number.isSafeInteger(preparationLeaseMs) ||
      preparationLeaseMs < 1 || preparationLeaseMs > 300000) fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
  initializeSupportTaskStatusSchema(db);
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0 || value > 8640000000000000 - preparationLeaseMs)
      fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    return value;
  };
  const row = (actor, requestId) => db.prepare("SELECT * FROM support_task_status_requests WHERE erp_site=? AND erp_user=? AND request_id=?")
    .get(erpSite, actor, requestId) || null;
  const taskRow = taskId => {
    const found = db.prepare("SELECT * FROM support_task_status_tasks WHERE erp_site=? AND task_id=?").get(erpSite, taskId);
    if (found && (!Number.isSafeInteger(found.generation) || found.generation < 0 ||
        (found.active_actor === null) !== (found.active_request === null))) fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    const result = found || { erp_site: erpSite, task_id: taskId, generation: 0, active_actor: null, active_request: null };
    const requests = db.prepare("SELECT * FROM support_task_status_requests WHERE erp_site=? AND task_id=? " +
      "AND state IN ('PREPARING','DISPATCHING','PENDING') LIMIT 2").all(erpSite, taskId);
    if (requests.length > 1 || requests.length === 0 && result.active_request !== null ||
        requests.length === 1 && (result.active_request !== requests[0].request_id ||
          result.active_actor !== requests[0].erp_user)) fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    if (requests.length) operation(requests[0]);
    return result;
  };
  const operation = value => {
    if (!value || value.erp_site !== erpSite || !exact(value.erp_user) || !uuid(value.request_id) ||
        !exact(value.task_id) || !exact(value.project_id) || !exact(value.company) ||
        !pending(value.state) && !terminal(value.state) ||
        value.error_code !== null && !Object.hasOwn(SUPPORT_TASK_STATUS_ERRORS, value.error_code))
      fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    let intent;
    try { intent = JSON.parse(value.payload_json); } catch { fail("TASK_STATUS_RECEIPT_UNAVAILABLE"); }
    if (!exactKeys(intent, ["status", "expectedStatus", "expectedModified"]) ||
        !exact(intent.status) || !exact(intent.expectedStatus) || intent.status === intent.expectedStatus ||
        !supportTaskStatusRevisionKey(intent.expectedModified)) fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    const result = { erpSite, erpUser: value.erp_user, requestId: value.request_id, taskId: value.task_id,
      projectId: value.project_id, company: value.company, intent: Object.freeze(intent) };
    if (hash(result) !== value.payload_hash) fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    return Object.freeze({ ...result, intentHash: value.payload_hash });
  };
  const identity = async ctx => {
    if (ctx?.erpSite !== erpSite || !exact(ctx.erpUser) || typeof providers.authorizeActor !== "function")
      throw Object.assign(new Error("Current status identity is required."), { status: 403 });
    const actor = await providers.authorizeActor(ctx);
    if (actor?.erpSite !== erpSite || actor.erpUser !== ctx.erpUser || typeof actor.isSupportAdmin !== "boolean")
      throw Object.assign(new Error("Current status identity is required."), { status: 403 });
    return actor;
  };
  const audit = (value, event, actor, detail = null) => db.prepare(
    "INSERT INTO support_task_status_audit(erp_site,erp_user,request_id,task_id,event,reconciliation_actor,detail_json,created_ms) VALUES(?,?,?,?,?,?,?,?)")
    .run(erpSite, value.erp_user, value.request_id, value.task_id, event, actor, detail ? JSON.stringify(detail) : null, now());
  const scopeMatches = (value, observed) => record(observed) && observed.erpSite === erpSite &&
    observed.taskId === value.task_id && observed.projectId === value.project_id && observed.company === value.company &&
    exact(observed.status) && Boolean(supportTaskStatusRevisionKey(observed.modified));
  const releaseFence = value => {
    const current = taskRow(value.task_id);
    if (current.active_actor !== value.erp_user || current.active_request !== value.request_id ||
        current.generation >= Number.MAX_SAFE_INTEGER) fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    db.prepare("UPDATE support_task_status_tasks SET generation=generation+1,active_actor=NULL,active_request=NULL WHERE erp_site=? AND task_id=?")
      .run(erpSite, value.task_id);
  };
  const settle = (value, state, code, actor, { result = null, evidence = null, attribution = "NONE" } = {}) =>
    transaction(db, () => {
      const current = row(value.erp_user, value.request_id);
      operation(current);
      if (terminal(current.state)) return current;
      if (!terminal(state) || state === "NOT_EXECUTED" && current.dispatched_ms !== null ||
          ["VERIFIED", "REJECTED", "SUPERSEDED"].includes(state) && current.dispatched_ms === null)
        fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
      releaseFence(current);
      db.prepare("UPDATE support_task_status_requests SET state=?,error_code=?,result_json=?,evidence=?,attribution=?,updated_ms=? " +
        "WHERE erp_site=? AND erp_user=? AND request_id=? AND state=?")
        .run(state, code, result ? JSON.stringify(result) : null, evidence, attribution, now(),
          erpSite, current.erp_user, current.request_id, current.state);
      audit(current, state, actor, { code, evidence, attribution });
      return row(current.erp_user, current.request_id);
    });
  const expire = (value, actor) => {
    if (value.state === "PREPARING" && value.lease_until <= now())
      return settle(value, "NOT_EXECUTED", "TASK_STATUS_PREPARATION_EXPIRED", actor, { evidence: "LOCAL_PREFLIGHT" });
    return value;
  };
  const markPending = (value, actor) => transaction(db, () => {
    const current = row(value.erp_user, value.request_id);
    operation(current);
    if (current.state === "DISPATCHING") {
      db.prepare("UPDATE support_task_status_requests SET state='PENDING',error_code='TASK_STATUS_AWAITING_READBACK',updated_ms=? " +
        "WHERE erp_site=? AND erp_user=? AND request_id=? AND state='DISPATCHING'")
        .run(now(), erpSite, current.erp_user, current.request_id);
      audit(current, "PENDING", actor);
    }
    return row(current.erp_user, current.request_id);
  });
  const markDispatched = (value, token) => transaction(db, () => {
    const current = row(value.erp_user, value.request_id), task = taskRow(value.task_id);
    operation(current);
    if (current.state !== "PREPARING" || current.preparation_token !== token || current.lease_until <= now() ||
        task.active_actor !== current.erp_user || task.active_request !== current.request_id)
      fail("TASK_STATUS_PREPARATION_EXPIRED");
    const at = now();
    db.prepare("UPDATE support_task_status_requests SET state='DISPATCHING',dispatched_ms=?,updated_ms=? " +
      "WHERE erp_site=? AND erp_user=? AND request_id=? AND state='PREPARING'")
      .run(at, at, erpSite, current.erp_user, current.request_id);
    audit(current, "DISPATCHING", current.erp_user);
  });
  const changedRevision = (value, observed) =>
    supportTaskStatusRevisionKey(observed.modified) !== supportTaskStatusRevisionKey(operation(value).intent.expectedModified);
  const resultOf = observed => ({ status: observed.status, modified: observed.modified, observedAt: iso(now()) });
  const acknowledge = (value, observed) => transaction(db, () => {
    const current = row(value.erp_user, value.request_id);
    if (!pending(current.state) || current.dispatched_ms === null || current.native_response_json !== null ||
        !scopeMatches(current, observed) || !changedRevision(current, observed)) return;
    db.prepare("UPDATE support_task_status_requests SET native_response_json=?,updated_ms=? WHERE erp_site=? AND erp_user=? AND request_id=? " +
      "AND state IN ('DISPATCHING','PENDING') AND native_response_json IS NULL")
      .run(JSON.stringify({ ...observed, observedAt: iso(now()) }), now(), erpSite, current.erp_user, current.request_id);
    audit(current, "NATIVE_RESPONSE", current.erp_user, { status: observed.status, modified: observed.modified });
  });
  const reconcile = async (ctx, value, { admin = false } = {}) => {
    const actor = await identity(ctx);
    if (value.erp_user !== actor.erpUser && (!admin || !actor.isSupportAdmin))
      fail("TASK_STATUS_REQUEST_NOT_FOUND");
    value = expire(row(value.erp_user, value.request_id), actor.erpUser);
    if (terminal(value.state) || value.state === "PREPARING") return value;
    const intent = operation(value);
    let observed;
    try {
      observed = await providers.readReceiptTask(ctx, intent, { admin });
      await identity(ctx);
    } catch {
      // An unavailable read never proves failure and never dispatches a retry.
      return markPending(value, actor.erpUser);
    }
    if (!scopeMatches(value, observed)) return markPending(value, actor.erpUser);
    const current = row(value.erp_user, value.request_id);
    if (terminal(current.state)) return current;
    let ack = null;
    try { ack = current.native_response_json ? JSON.parse(current.native_response_json) : null; }
    catch { fail("TASK_STATUS_RECEIPT_UNAVAILABLE"); }
    if (ack && scopeMatches(current, ack) && changedRevision(current, ack) && ack.status === intent.intent.status) {
      return settle(current, "VERIFIED", "TASK_STATUS_VERIFIED", actor.erpUser, {
        result: { status: ack.status, modified: ack.modified, observedAt: ack.observedAt },
        evidence: "NATIVE_RESPONSE", attribution: "THIS_REQUEST",
      });
    }
    if (!changedRevision(current, observed)) return markPending(current, actor.erpUser);
    if (observed.status === intent.intent.status) return settle(current, "VERIFIED", "TASK_STATUS_VERIFIED", actor.erpUser, {
      result: resultOf(observed), evidence: "NATIVE_READBACK", attribution: "DESIRED_STATE_OBSERVED",
    });
    return settle(current, "SUPERSEDED", "TASK_STATUS_SUPERSEDED", actor.erpUser, {
      result: resultOf(observed), evidence: "NATIVE_READBACK", attribution: "UNKNOWN",
    });
  };
  const dto = (value, taskAccess = "UNKNOWN") => {
    const intent = operation(value);
    let result = null;
    try { result = value.result_json ? JSON.parse(value.result_json) : null; }
    catch { fail("TASK_STATUS_RECEIPT_UNAVAILABLE"); }
    if (result && (!exactKeys(result, ["status", "modified", "observedAt"]) || !exact(result.status) ||
        !supportTaskStatusRevisionKey(result.modified) || typeof result.observedAt !== "string" ||
        !Number.isFinite(Date.parse(result.observedAt)))) fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    return { version: 1, ...intent, state: value.state,
      code: value.error_code || "TASK_STATUS_AWAITING_READBACK", result,
      evidence: value.evidence || null, attribution: value.attribution || "UNKNOWN",
      dispatchedAt: value.dispatched_ms === null ? null : iso(value.dispatched_ms),
      createdAt: iso(value.created_ms), updatedAt: iso(value.updated_ms), taskAccess };
  };
  const present = async (ctx, value) => {
    const actor = await identity(ctx);
    if (value.erp_user !== actor.erpUser) fail("TASK_STATUS_REQUEST_NOT_FOUND");
    let access = "UNKNOWN";
    try { const result = await providers.getTaskAccess(ctx, operation(value)); if (["ALLOWED", "DENIED", "UNKNOWN"].includes(result)) access = result; }
    catch { /* A status receipt is not a grant to open the Task. */ }
    await identity(ctx);
    return dto(row(value.erp_user, value.request_id), access);
  };
  const publicResult = receipt => {
    const definition = Object.hasOwn(SUPPORT_TASK_STATUS_ERRORS, receipt.code) ? SUPPORT_TASK_STATUS_ERRORS[receipt.code] : null;
    const httpStatus = pending(receipt.state) ? 202 : ["VERIFIED", "SUPERSEDED"].includes(receipt.state) ? 200 :
      receipt.state === "REJECTED" ? 422 : receipt.state === "CONFLICT" ? 409 : definition?.status || 503;
    return { httpStatus, receipt, ...(httpStatus >= 400 ? {
      code: receipt.code, error: definition?.message || SUPPORT_TASK_STATUS_ERRORS.TASK_STATUS_PREPARATION_FAILED.message,
    } : httpStatus === 202 ? { code: "TASK_STATUS_AWAITING_READBACK" } : {}) };
  };
  const notifySettled = value => {
    try { providers.onSettled?.(operation(value)); }
    catch { fail("TASK_STATUS_RECEIPT_UNAVAILABLE"); }
  };
  const get = async (ctx, requestId) => {
    const actor = await identity(ctx);
    if (!uuid(requestId)) fail("TASK_STATUS_INPUT_INVALID");
    const current = row(actor.erpUser, requestId);
    if (!current) fail("TASK_STATUS_REQUEST_NOT_FOUND");
    operation(current);
    const next = await reconcile(ctx, current);
    if (pending(current.state) && terminal(next.state)) notifySettled(next);
    return { receipt: await present(ctx, next) };
  };
  const change = async (ctx, taskId, body) => {
    const actor = await identity(ctx);
    const previous = uuid(body?.requestId) ? row(actor.erpUser, body.requestId) : null;
    let input;
    try { input = parseSupportTaskStatusInput(taskId, body); }
    catch (error) {
      // A malformed reuse must never claim that the earlier stored operation
      // was unsent. The exact original UUID remains the recovery reference.
      if (previous) fail("TASK_STATUS_REQUEST_REUSED");
      throw error;
    }
    if (previous) {
      const saved = operation(previous);
      if (saved.taskId !== taskId || JSON.stringify(saved.intent) !== JSON.stringify(input.intent))
        fail("TASK_STATUS_REQUEST_REUSED");
      return publicResult((await get(ctx, input.requestId)).receipt);
    }
    let scope;
    try { scope = await providers.authorizeTask(ctx, taskId); await identity(ctx); }
    catch (error) {
      // Another concurrent copy may have admitted this UUID while the initial
      // native scope lookup was awaiting. Its receipt overrides a late 404.
      const existing = row(actor.erpUser, input.requestId);
      if (existing) {
        const saved = operation(existing);
        if (saved.taskId !== taskId || JSON.stringify(saved.intent) !== JSON.stringify(input.intent))
          fail("TASK_STATUS_REQUEST_REUSED");
        return publicResult((await get(ctx, input.requestId)).receipt);
      }
      throw error;
    }
    if (scope?.erpSite !== erpSite || scope.erpUser !== actor.erpUser || scope.taskId !== taskId ||
        !exact(scope.projectId) || !exact(scope.company) || !exact(scope.status) || !supportTaskStatusRevisionKey(scope.modified))
      fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    const token = randomUUID();
    let created = false;
    let current = transaction(db, () => {
      const existing = row(actor.erpUser, input.requestId);
      if (existing) {
        const saved = operation(existing);
        if (saved.taskId !== taskId || JSON.stringify(saved.intent) !== JSON.stringify(input.intent))
          fail("TASK_STATUS_REQUEST_REUSED");
        return existing;
      }
      const fence = taskRow(taskId);
      if (fence.active_request !== null || db.prepare("SELECT 1 FROM support_task_status_requests WHERE erp_site=? AND task_id=? " +
          "AND state IN ('PREPARING','DISPATCHING','PENDING') LIMIT 1").get(erpSite, taskId))
        fail("TASK_STATUS_TASK_BUSY");
      if (fence.generation >= Number.MAX_SAFE_INTEGER - 1) fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
      const at = now(), binding = { erpSite, erpUser: actor.erpUser, requestId: input.requestId, taskId,
        projectId: scope.projectId, company: scope.company, intent: input.intent };
      db.prepare("INSERT INTO support_task_status_requests(erp_site,erp_user,request_id,task_id,project_id,company,payload_json,payload_hash," +
        "state,created_ms,updated_ms,lease_until,preparation_token) VALUES(?,?,?,?,?,?,?,?, 'PREPARING',?,?,?,?)")
        .run(erpSite, actor.erpUser, input.requestId, taskId, scope.projectId, scope.company,
          JSON.stringify(input.intent), hash(binding), at, at, at + preparationLeaseMs, token);
      db.prepare("INSERT INTO support_task_status_tasks(erp_site,task_id,generation,active_actor,active_request) VALUES(?,?,1,?,?) " +
        "ON CONFLICT(erp_site,task_id) DO UPDATE SET generation=generation+1,active_actor=excluded.active_actor,active_request=excluded.active_request")
        .run(erpSite, taskId, actor.erpUser, input.requestId);
      const result = row(actor.erpUser, input.requestId); audit(result, "PREPARING", actor.erpUser);
      created = true; return result;
    });
    if (!created) return publicResult((await get(ctx, input.requestId)).receipt);
    try {
      if (scope.status !== input.intent.expectedStatus || scope.modified !== input.intent.expectedModified)
        fail("TASK_STATUS_VERSION_CONFLICT");
      await providers.prepareChange(ctx, operation(current));
      const prepared = row(actor.erpUser, input.requestId);
      if (prepared.state !== "PREPARING" || prepared.preparation_token !== token || prepared.lease_until <= now())
        fail("TASK_STATUS_PREPARATION_EXPIRED");
      const observed = await providers.dispatchChange(ctx, operation(prepared), {
        beforeDispatch: () => markDispatched(prepared, token),
      });
      const dispatched = row(actor.erpUser, input.requestId);
      if (dispatched.dispatched_ms === null) fail("TASK_STATUS_PREPARATION_FAILED");
      acknowledge(dispatched, observed);
      current = await reconcile(ctx, row(actor.erpUser, input.requestId));
    } catch (error) {
      current = row(actor.erpUser, input.requestId);
      if (!terminal(current.state)) {
        if (current.dispatched_ms === null) {
          const known = supportTaskStatusPublicError(error);
          const code = known?.code || "TASK_STATUS_PREPARATION_FAILED";
          current = settle(current, code === "TASK_STATUS_VERSION_CONFLICT" ? "CONFLICT" : "NOT_EXECUTED",
            code, actor.erpUser, { evidence: "LOCAL_PREFLIGHT" });
        } else if (error?.status === 417 && error.upstreamExceptionType === "TimestampMismatchError") {
          current = settle(current, "CONFLICT", "TASK_STATUS_VERSION_CONFLICT", actor.erpUser,
            { evidence: "NATIVE_REJECTION" });
        } else if ((error?.status === 417 && ["ValidationError", "MandatoryError", "LinkValidationError", "WorkflowTransitionError"].includes(error.upstreamExceptionType)) ||
            error?.status === 403 && error.upstreamExceptionType === "PermissionError" ||
            error?.status === 404 && error.upstreamExceptionType === "DoesNotExistError") {
          current = settle(current, "REJECTED", "TASK_STATUS_NATIVE_REJECTED", actor.erpUser,
            { evidence: "NATIVE_REJECTION" });
        } else current = await reconcile(ctx, markPending(current, actor.erpUser));
      }
    }
    if (terminal(current.state)) notifySettled(current);
    try { return publicResult(await present(ctx, current)); }
    catch (error) {
      if (["TASK_STATUS_INPUT_INVALID", "TASK_STATUS_ACCESS_DENIED", "TASK_STATUS_TASK_BUSY"].includes(error?.code))
        fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
      throw error;
    }
  };
  const list = async (ctx, { limit = 50, cursor = null } = {}) => {
    const actor = await identity(ctx);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("TASK_STATUS_INPUT_INVALID");
    let before = null;
    if (cursor !== null && cursor !== undefined && cursor !== "") {
      try {
        if (typeof cursor !== "string" || cursor.length > 256 || !/^[A-Za-z0-9_-]+$/.test(cursor) ||
            Buffer.from(cursor, "base64url").toString("base64url") !== cursor) throw Error();
        before = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        if (!Array.isArray(before) || before.length !== 2 || !Number.isSafeInteger(before[0]) ||
            before[0] < 0 || !uuid(before[1])) throw Error();
      } catch { fail("TASK_STATUS_INPUT_INVALID"); }
    }
    const rows = db.prepare("SELECT * FROM support_task_status_requests WHERE erp_site=? AND erp_user=?" +
      (before ? " AND (created_ms<? OR (created_ms=? AND request_id<?))" : "") +
      " ORDER BY created_ms DESC,request_id DESC LIMIT ?")
      .all(erpSite, actor.erpUser, ...(before ? [before[0], before[0], before[1]] : []), limit + 1);
    const count = db.prepare("SELECT count(*) AS n FROM support_task_status_requests WHERE erp_site=? AND erp_user=? " +
      "AND state IN ('PREPARING','DISPATCHING','PENDING')").get(erpSite, actor.erpUser).n;
    const page = rows.slice(0, limit), last = page.at(-1);
    await identity(ctx);
    return { erpSite, erpUser: actor.erpUser, requests: page.map(value => dto(value)), pendingCount: count,
      nextCursor: rows.length > limit ? Buffer.from(JSON.stringify([last.created_ms, last.request_id])).toString("base64url") : null };
  };
  const reconcileTaskBlocker = async (ctx, taskId) => {
    const actor = await identity(ctx), fence = taskRow(taskId);
    if (fence.active_request === null) return null;
    const current = row(fence.active_actor, fence.active_request);
    operation(current);
    if (current.task_id !== taskId || !pending(current.state)) fail("TASK_STATUS_RECEIPT_UNAVAILABLE");
    if (actor.erpUser === current.erp_user || actor.isSupportAdmin) {
      const next = await reconcile(ctx, current, { admin: actor.erpUser !== current.erp_user });
      if (terminal(next.state)) notifySettled(next);
    }
    const fresh = taskRow(taskId);
    return fresh.active_request === null ? null : { code: "TASK_STATUS_TASK_BUSY",
      blockingRequestId: fresh.active_actor === actor.erpUser ? fresh.active_request : null };
  };
  const captureTimeGuard = taskId => {
    if (!exact(taskId)) fail("TASK_STATUS_INPUT_INVALID");
    const current = taskRow(taskId);
    if (current.active_request !== null) fail("TASK_STATUS_TASK_BUSY");
    return Object.freeze({ taskId, generation: current.generation });
  };
  const assertTimeGuard = (taskId, guard) => {
    if (!exactKeys(guard, ["taskId", "generation"]) || guard.taskId !== taskId ||
        !Number.isSafeInteger(guard.generation) || guard.generation < 0) fail("TASK_STATUS_REVIEW_REQUIRED");
    const current = captureTimeGuard(taskId);
    if (current.generation !== guard.generation) fail("TASK_STATUS_REVIEW_REQUIRED");
  };
  const readiness = () => {
    const pendingRequests = db.prepare("SELECT count(*) AS n FROM support_task_status_requests WHERE erp_site=? " +
      "AND state IN ('PREPARING','DISPATCHING','PENDING')").get(erpSite).n;
    const activeFences = db.prepare("SELECT count(*) AS n FROM support_task_status_tasks WHERE erp_site=? AND active_request IS NOT NULL").get(erpSite).n;
    const invalid = db.prepare("SELECT count(*) AS n FROM support_task_status_tasks t LEFT JOIN support_task_status_requests r " +
      "ON r.erp_site=t.erp_site AND r.erp_user=t.active_actor AND r.request_id=t.active_request " +
      "WHERE t.erp_site=? AND t.active_request IS NOT NULL AND (r.request_id IS NULL OR r.task_id!=t.task_id " +
      "OR r.state NOT IN ('PREPARING','DISPATCHING','PENDING'))").get(erpSite).n;
    const complete = invalid === 0 && pendingRequests === activeFences;
    return { verified: complete, complete, zeroWork: complete && pendingRequests === 0 && activeFences === 0,
      pendingRequests, activeFences };
  };
  return Object.freeze({ change, get, list, reconcileTaskBlocker, captureTimeGuard, assertTimeGuard, readiness,
    isTaskBlocked: taskId => taskRow(taskId).active_request !== null });
}
