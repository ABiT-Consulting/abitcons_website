import { createHash } from "node:crypto";
import { TimeSessionService } from "./vendor/devpulse/time-session-service.mjs";
import { createSupportTimeIntentWriter } from "./support-time-writer.js";
export { verifySupportTimesheet } from "./support-time-writer.js";

// Adapt the existing DevPulse state machine, not a second timesheet ledger.
// This module never opens a database, changes DevPulse, or starts a worker.
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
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
    stop: unavailable, reconcile: unavailable, requestStatus: unavailable, listActivities: unavailable,
    status: async () => ({ available: false, complete: false, active: [], history: [],
      unavailableReason: "AUTHORITATIVE_TIMER_NOT_CONFIGURED" }),
  });
  exact(ledgerId, "ledger identity"); exact(writerId, "writer identity");
  const db = store.db;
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
      employee TEXT NOT NULL,activity TEXT NOT NULL,description TEXT NOT NULL,
      assignment_json TEXT NOT NULL,created_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS support_timer_saves(
      session_id TEXT PRIMARY KEY,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,body_json TEXT NOT NULL,
      body_hash TEXT NOT NULL,correlation TEXT NOT NULL,seconds INTEGER NOT NULL CHECK(seconds>=0),
      state TEXT NOT NULL CHECK(state IN ('PENDING','DISPATCHED','UNCERTAIN','VERIFIED','ZERO_DURATION')),
      timesheet TEXT,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL);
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
  const assertWriter = async scope => {
    const result = await providers.assertWriter(scope);
    if (result?.verified !== true || result.exclusive !== true || result.previousWriterFenced !== true ||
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
      if (!result.employee?.name || result.employee.user_id !== scope.erpUser || result.employee.company !== result.company) {
        fail(422, "Link exactly one authorized Employee and ERP Company before starting this timer.");
      }
      if (!result.application?.applicationId || result.application.applicationId !== values.applicationId ||
          !result.application.name || !result.application.category || !result.company) {
        fail(422, "A verified application and company mapping is required.");
      }
    }
    return result;
  };
  const nativeWriter = createSupportTimeIntentWriter({ db, erpSite, now,
    providers: { ...providers, assertWriter } });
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
      saveState: state?.state || "NOT_REQUESTED", errorCode: raw.errorCode };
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
    const proof = await validate(scope, "start", { ...input, activity });
    const app = { applicationId: proof.application.applicationId, name: proof.application.name,
      code: proof.application.code || null, category: proof.application.category, revision: proof.application.revision ?? null };
    const currentStore = facade();
    currentStore.transaction = callback => store.transaction(() => {
      const existing = db.prepare("SELECT * FROM support_timer_requests WHERE erp_site=? AND erp_user=? AND request_id=?")
        .get(erpSite, scope.erpUser, input.requestId);
      if (existing) {
        if (!requestMatches(existing)) fail(409, "This timer request was already used with different details.");
        return { conflict: false, session: store.present(store.get(existing.session_id, scope.erpUser)) };
      }
      const active = store.actives(scope.erpUser);
      if (input.mode === "SINGLE" && active.length) fail(409, "Finish the existing timer before starting a single timer.");
      if (input.mode === "INDEPENDENT" && (active.length >= 8 || active.some(row => {
        const known = db.prepare("SELECT mode FROM support_timer_bindings WHERE session_id=? AND erp_site=? AND erp_user=?")
          .get(row.id, erpSite, scope.erpUser);
        return !known || known.mode !== "INDEPENDENT";
      }))) fail(409, "Independent mode permits up to eight clocks and cannot mix with Single or legacy timers.");
      const sharedExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shared_sessions'").get();
      if (sharedExists && db.prepare("SELECT 1 FROM shared_sessions WHERE user=? AND status IN ('running','paused','syncing','needs_review') LIMIT 1")
        .get(scope.erpUser)) fail(409, "Finish the shared timer before starting a single timer.");
      const result = callback();
      if (result.conflict) fail(409, "An unsettled timer already exists.");
      db.prepare("INSERT INTO support_timer_bindings(session_id,erp_site,erp_user,company,task_id,project_id,application_id,application_json,employee,activity,description,assignment_json,created_ms,mode,native_schema_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
        result.session.id, erpSite, scope.erpUser, proof.company, input.taskId, input.projectId, input.applicationId,
        JSON.stringify(app), proof.employee.name, activity, input.description, JSON.stringify(proof.assignment), now(), input.mode, JSON.stringify(nativeSchema));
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
    engine(facade()).pause({ user: scope.erpUser }, id);
    audit(scope, id, "PAUSED");
    return dto(scope, store.get(id, scope.erpUser));
  };
  const resume = async (raw, id) => {
    const scope = scopeOf(raw), b = binding(scope, id);
    await assertWriter(scope);
    const proof = await validate(scope, "resume", { binding: b, taskId: b.task_id, projectId: b.project_id,
      applicationId: b.application_id, activity: b.activity });
    if (proof.company !== b.company || proof.employee.name !== b.employee) fail(409, "The timer's company or Employee mapping changed.");
    const row = store.get(id, scope.erpUser);
    if (row.status === "running") return dto(scope, row);
    const lastSegment = store.segments(id).at(-1);
    if (lastSegment && now() < lastSegment.to_ms) fail(409, "Server clock moved behind the saved timer segment; reconciliation is required.");
    engine(facade()).resume({ user: scope.erpUser }, id);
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
    currentStore.transaction = callback => store.transaction(() => {
      const previous = saved(b.session_id);
      if (previous) return { existing: true };
      const result = callback();
      if (result.missing || result.invalid) fail(409, "Only a running or paused timer can be stopped.");
      const intent = makeIntent(scope, b, result.segments);
      nativeWriter.record(scope, { sessionId: b.session_id, ...intent });
      audit(scope, b.session_id, "SAVE_INTENT_FROZEN", sha(JSON.stringify(intent.body)));
      return result;
    });
    currentStore.beginStop(b.session_id, scope.erpUser);
  };
  const writerHooks = (scope, b) => ({
    validate: async (_scope, { stage }) => validate(scope, stage, { binding: b }),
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
    if (["completed", "discarded"].includes(store.get(id, scope.erpUser).status)) return dto(scope, store.get(id, scope.erpUser));
    if (!saved(id)) freeze(scope, b);
    const intent = saved(id);
    if (intent.state === "ZERO_DURATION") {
      if (store.get(id, scope.erpUser).status === "syncing") store.discardEmpty(id, scope.erpUser);
      return dto(scope, store.get(id, scope.erpUser));
    }
    try { await nativeWriter.send(scope, id, writerHooks(scope, b)); }
    catch (error) {
      if (saved(id)?.state === "PENDING") audit(scope, id, "SAVE_BLOCKED_BEFORE_DISPATCH", "WRITER_OR_MAPPING_UNVERIFIED");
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
    start, pause, resume, stop, reconcile, requestStatus, status, listActivities });
}
