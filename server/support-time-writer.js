import { normalizeSupportTimeIdentityPolicy, matchesSupportTimesheetOwner } from "./support-time-identity.js";
import { verifiedSupportWriterOwnership, assertSupportLocalTimeMutation } from "./support-dev-ledger-ownership.js";
import { createHash } from "node:crypto";

export const MAX_SUPPORT_NATIVE_TIME_ROWS = 2048;

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const hash = value => createHash("sha256").update(value).digest("hex");
const num = value => typeof value === "number" || typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
const valid = value => typeof value === "string" && value && value === value.trim() && value.length <= 500 &&
  !/[\u0000-\u001f\u007f]/u.test(value);
const nativeDate = value => typeof value === "string" ? value.replace("T", " ").replace(/\.0+$/, "") : value;
let savepoint = 0;
const atomic = (db, callback) => {
  const id = "support_time_writer_" + (++savepoint);
  db.exec("SAVEPOINT " + id);
  try {
    const result = callback();
    if (result?.then) fail(500, "Native proof callbacks must be synchronous.");
    db.exec("RELEASE SAVEPOINT " + id);
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT " + id); db.exec("RELEASE SAVEPOINT " + id);
    throw error;
  }
};

/** Every intended native line, exact owner/company/application/interval, Draft and non-billable. */
export function verifySupportTimesheet(doc, intent, expectedId) {
  const body = intent?.body;
  if (!body || !doc || doc.name !== expectedId || num(doc.docstatus) !== 0 ||
      doc.company !== body.company || (doc.employee || null) !== (body.employee || null) ||
      !Array.isArray(doc.time_logs) || doc.time_logs.length !== body.time_logs.length) return false;
  const canonicalUser = Object.hasOwn(body, "user") ? body.user : intent.erpUser;
  if (Object.hasOwn(body, "user") && !valid(body.user)) return false;
  if (valid(canonicalUser)) {
    if (!matchesSupportTimesheetOwner(doc, { user: canonicalUser, company: body.company,
      employee: body.employee || null, identityPolicy: intent.nativeSchema?.identity || null,
      allowLegacyEmployee: !Object.hasOwn(body, "user") })) return false;
  } else if (doc.user || !valid(body.employee)) return false;
  if (doc.total_billable_hours != null && num(doc.total_billable_hours) !== 0) return false;
  const used = new Set();
  for (const wanted of body.time_logs) {
    const candidates = doc.time_logs.map((line, index) => ({ line, index })).filter(({ line, index }) =>
      !used.has(index) && line.task === wanted.task && line.project === wanted.project &&
      line.activity_type === wanted.activity_type && num(line.is_billable) === 0 &&
      nativeDate(line.from_time) === wanted.from_time && nativeDate(line.to_time) === wanted.to_time &&
      line.description === wanted.description && Number.isFinite(num(line.hours)) &&
      (Math.abs(num(line.hours) * 3600 - wanted.hours * 3600) <= 0.001 ||
       // Native Float serialization may retain six decimal hours even when the
       // reviewed display precision is lower. Accept only that exact quantized
       // value; keep the frozen seconds/UTC evidence and every identity check.
       num(line.hours) === Number(wanted.hours.toFixed(6)) ||
       Number.isInteger(intent.nativeSchema?.hoursPrecision) &&
       Math.abs(num(line.hours) - Number(wanted.hours.toFixed(intent.nativeSchema.hoursPrecision))) < 1e-10));
    if (candidates.length !== 1) return false;
    const match = candidates[0];
    if (match.line.billable_hours != null && num(match.line.billable_hours) !== 0) return false;
    for (const field of Object.keys(wanted).filter(key => key.startsWith("custom_"))) {
      if (match.line[field] !== wanted[field]) return false;
    }
    used.add(match.index);
  }
  return true;
}

/**
 * Sole native writer shared by single, independent, shared and manual timers.
 * It uses the existing authoritative store's SaveIntent table. Hooks update the
 * corresponding timer state synchronously in the SAME proof transaction.
 * This object is server-internal; never route its methods or body to a client.
 */
export function createSupportTimeIntentWriter({ db, erpSite, now = Date.now, providers } = {}) {
  if (!db || !valid(erpSite) || !["validate", "assertWriter", "createTimesheet", "readTimesheet", "readNativeTimeSchema"].every(
    name => typeof providers?.[name] === "function")) throw new Error("Native time writer providers are incomplete.");
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_timer_saves(
      session_id TEXT PRIMARY KEY,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,body_json TEXT NOT NULL,
      body_hash TEXT NOT NULL,correlation TEXT NOT NULL,seconds INTEGER NOT NULL CHECK(seconds>=0),
      state TEXT NOT NULL CHECK(state IN ('PENDING','DISPATCHED','UNCERTAIN','VERIFIED','ZERO_DURATION')),
      timesheet TEXT,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS support_timer_save_intent_immutable
      BEFORE UPDATE OF erp_site,erp_user,body_json,body_hash,correlation,seconds ON support_timer_saves
      BEGIN SELECT RAISE(ABORT,'Frozen SaveIntent is immutable'); END;
  `);
  const columns = db.prepare("PRAGMA table_info(support_timer_saves)").all().map(column => column.name);
  if (!columns.includes("native_schema_json")) db.exec("ALTER TABLE support_timer_saves ADD COLUMN native_schema_json TEXT");
  if (!columns.includes("segments_json")) db.exec("ALTER TABLE support_timer_saves ADD COLUMN segments_json TEXT");
  db.exec("CREATE TRIGGER IF NOT EXISTS support_timer_native_schema_immutable BEFORE UPDATE OF native_schema_json,segments_json ON support_timer_saves BEGIN SELECT RAISE(ABORT,'Frozen native time mapping is immutable'); END;");
  const schemaValue = proof => {
    if (proof?.erpSite !== erpSite || !valid(proof.timeZone) || !Number.isInteger(proof.hoursPrecision) ||
        proof.hoursPrecision < 0 || proof.hoursPrecision > 9 || !valid(proof.revision)) {
      fail(503, "The native time zone and precision mapping is not verified.");
    }
    try { new Intl.DateTimeFormat("sv-SE", { timeZone: proof.timeZone }).format(new Date(0)); }
    catch { fail(503, "The native time zone is invalid."); }
    const identity = normalizeSupportTimeIdentityPolicy(proof.identity);
    return { erpSite, timeZone: proof.timeZone, hoursPrecision: proof.hoursPrecision, revision: proof.revision,
      ...(identity ? { identity } : {}) };
  };
  const formatNative = (ms, schema) => new Intl.DateTimeFormat("sv-SE", { timeZone: schema.timeZone,
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23" }).format(new Date(ms)).replace("T", " ");
  const utcMarker = segment => "[Support UTC " + new Date(segment.fromMs).toISOString() + " / " + new Date(segment.toMs).toISOString() + "]";
  const scopeOf = scope => {
    if (scope?.erpSite !== erpSite || !valid(scope.erpUser)) fail(401, "A current site-bound timer identity is required.");
    return scope;
  };
  const row = (scope, id) => {
    scopeOf(scope);
    if (!valid(id)) fail(422, "Invalid native SaveIntent ID.");
    const value = db.prepare("SELECT * FROM support_timer_saves WHERE session_id=? AND erp_site=? AND erp_user=?")
      .get(id, erpSite, scope.erpUser);
    if (!value) fail(404, "Native time intent not found.");
    return value;
  };
  const result = value => ({ state: value.state, verified: value.state === "VERIFIED",
    timesheet: value.state === "VERIFIED" ? value.timesheet : null, seconds: value.seconds });
  const assertOwnership = async raw => {
    const scope = scopeOf(raw), fence = await providers.assertWriter(scope);
    if (!verifiedSupportWriterOwnership(fence) ||
        fence.erpSite !== erpSite || !valid(fence.ledgerId) || !valid(fence.writerId)) {
      fail(503, "The sole native time writer has not been verified.");
    }
    return fence;
  };
  const readSchema = async raw => {
    const scope = scopeOf(raw), proof = await providers.readNativeTimeSchema(scope);
    if (proof?.verified !== true || proof.reviewed !== true) fail(503, "The native time mapping has not been reviewed.");
    return schemaValue(proof);
  };
  const prepareIntent = (raw, input) => {
    const scope = scopeOf(raw);
    const nativeSchema = schemaValue(input?.nativeSchema);
    const employee = input?.employee == null ? null : input.employee;
    if (!valid(input?.company) || (employee === null ? nativeSchema.identity?.employeeRequired !== false : !valid(employee)) ||
        !valid(input.correlation) || !Array.isArray(input.rows)) {
      fail(422, "Invalid native time allocation.");
    }
    if (input.rows.length > MAX_SUPPORT_NATIVE_TIME_ROWS) {
      throw Object.assign(new Error("Too many recorded intervals for one native time save."),
        { status: 422, code: "NATIVE_INTERVAL_LIMIT_EXCEEDED" });
    }
    const segments = input.rows.map(row => ({ fromMs: row.fromMs, toMs: row.toMs }));
    const lines = input.rows.map((row, index) => {
      const segment = segments[index], seconds = (segment.toMs - segment.fromMs) / 1000;
      if (!Number.isSafeInteger(segment.fromMs) || !Number.isSafeInteger(segment.toMs) ||
          segment.fromMs % 1000 || segment.toMs % 1000 || !Number.isSafeInteger(seconds) || seconds <= 0) {
        fail(422, "Native time intervals require positive integer UTC seconds.");
      }
      const from = formatNative(segment.fromMs, nativeSchema), to = formatNative(segment.toMs, nativeSchema);
      return { task: row.taskId, project: row.projectId, activity_type: row.activity,
        from_time: from, to_time: to, hours: seconds / 3600, is_billable: 0, billable_hours: 0,
        description: row.description + "\n" + utcMarker(segment) };
    });
    return { nativeSchema, segments, correlation: input.correlation,
      seconds: segments.reduce((sum, row) => sum + (row.toMs - row.fromMs) / 1000, 0),
      body: { doctype: "Timesheet", docstatus: 0, company: input.company, user: scope.erpUser, employee, time_logs: lines } };
  };
  const checkIdentity = async (scope, stage, hooks, intent) => {
    const proof = await providers.validate(scope, { stage: "identity" });
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser) {
      fail(403, "Current timer identity could not be verified.");
    }
    if (hooks?.validate) return hooks.validate(scope, { stage, intent });
  };
  const callback = (hook, value) => {
    const output = hook?.(value);
    if (output?.then) fail(500, "Native proof callbacks must be synchronous.");
  };
  const record = (raw, input) => {
    const scope = scopeOf(raw);
    if (!input || !valid(input.sessionId) || !valid(input.correlation) ||
        !Number.isSafeInteger(input.seconds) || input.seconds < 0) fail(422, "Invalid frozen native time intent.");
    // An existing immutable identifier retains deterministic conflict semantics
    // before validating a different actor's proposed body. Never reveal its data.
    const owner = db.prepare("SELECT erp_site,erp_user FROM support_timer_saves WHERE session_id=?").get(input.sessionId);
    if (owner && (owner.erp_site !== erpSite || owner.erp_user !== scope.erpUser)) {
      fail(409, "This native SaveIntent ID already belongs to different immutable time.");
    }
    const body = input.body;
    const nativeSchema = schemaValue(input.nativeSchema);
    if (!body || body.doctype !== "Timesheet" || body.docstatus !== 0 || !valid(body.company) ||
        body.user !== scope.erpUser || (body.employee === null ? nativeSchema.identity?.employeeRequired !== false : !valid(body.employee)) ||
        !Array.isArray(body.time_logs) || body.time_logs.length > MAX_SUPPORT_NATIVE_TIME_ROWS) {
      fail(422, "Only a canonically attributed Draft Timesheet intent may be recorded.");
    }
    if (!Array.isArray(input.segments) || input.segments.length !== body.time_logs.length) fail(422, "Native UTC segment proof is required.");
    let seconds = 0;
    for (const [index, line] of body.time_logs.entries()) {
      const segment = input.segments[index];
      const duration = (segment?.toMs - segment?.fromMs) / 1000;
      if (!Number.isSafeInteger(segment?.fromMs) || !Number.isSafeInteger(segment?.toMs) ||
          segment.fromMs % 1000 || segment.toMs % 1000 ||
          line.from_time !== formatNative(segment.fromMs, nativeSchema) || line.to_time !== formatNative(segment.toMs, nativeSchema) ||
          !line.description?.split("\n").includes(utcMarker(segment))) fail(422, "Native time fields do not match the frozen UTC interval.");
      if (!valid(line.task) || !valid(line.project) || !valid(line.activity_type) ||
          typeof line.description !== "string" || !line.description.split("\n").includes(input.correlation) ||
          num(line.is_billable) !== 0 || num(line.billable_hours) !== 0 ||
          !Number.isSafeInteger(duration) || duration <= 0 || !Number.isFinite(num(line.hours)) ||
          Math.abs(num(line.hours) * 3600 - duration) > 0.000001) {
        fail(422, "Native time intent rows must preserve exact seconds, scope and non-billable attribution.");
      }
      seconds += duration;
    }
    if (seconds !== input.seconds || Boolean(seconds) !== Boolean(body.time_logs.length)) {
      fail(422, "Frozen time allocation does not conserve exact elapsed seconds.");
    }
    const bodyJson = JSON.stringify(body), bodyHash = hash(bodyJson);
    return atomic(db, () => {
      assertSupportLocalTimeMutation(providers, scope, { erpSite });
      const old = db.prepare("SELECT * FROM support_timer_saves WHERE session_id=?").get(input.sessionId);
      if (old) {
        if (old.erp_site !== erpSite || old.erp_user !== scope.erpUser || old.body_hash !== bodyHash ||
            old.correlation !== input.correlation || old.seconds !== input.seconds ||
            old.native_schema_json !== JSON.stringify(nativeSchema) || old.segments_json !== JSON.stringify(input.segments)) {
          fail(409, "This native SaveIntent ID already belongs to different immutable time.");
        }
        return result(old);
      }
      const stamp = now();
      db.prepare("INSERT INTO support_timer_saves(session_id,erp_site,erp_user,body_json,body_hash,correlation,seconds,state,timesheet,created_ms,updated_ms,native_schema_json,segments_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
        input.sessionId, erpSite, scope.erpUser, bodyJson, bodyHash, input.correlation, seconds,
        seconds ? "PENDING" : "ZERO_DURATION", null, stamp, stamp, JSON.stringify(nativeSchema), JSON.stringify(input.segments));
      return result(row(scope, input.sessionId));
    });
  };
  const pending = (scope, id, code, hooks) => atomic(db, () => {
    if (row(scope, id).state === "VERIFIED") return finishKnown(scope, id, hooks);
    db.prepare("UPDATE support_timer_saves SET state='UNCERTAIN',updated_ms=? WHERE session_id=? AND state<>'VERIFIED'")
      .run(now(), id);
    callback(hooks?.onPending, { sessionId: id, errorCode: code, seconds: row(scope, id).seconds });
    return { ...result(row(scope, id)), errorCode: code };
  });
  const finishKnown = (scope, id, hooks) => {
    const value = row(scope, id);
    callback(hooks?.onVerified, { sessionId: id, timesheet: value.timesheet, seconds: value.seconds });
    return result(value);
  };
  const confirm = (scope, id, name, doc, hooks) => {
    const intent = row(scope, id);
    if (!verifySupportTimesheet(doc, { body: JSON.parse(intent.body_json), erpUser: intent.erp_user,
      nativeSchema: intent.native_schema_json ? JSON.parse(intent.native_schema_json) : null }, name)) return null;
    return atomic(db, () => {
      const current = row(scope, id);
      if (current.state === "VERIFIED" && current.timesheet !== name) fail(409, "Native time proof conflicts with an already verified result.");
      db.prepare("UPDATE support_timer_saves SET state='VERIFIED',timesheet=?,updated_ms=? WHERE session_id=?")
        .run(name, now(), id);
      return finishKnown(scope, id, hooks);
    });
  };
  const reconcile = async (raw, id, hooks = {}) => {
    const scope = scopeOf(raw), intent = row(scope, id);
    await checkIdentity(scope, "reconcile", hooks, intent);
    if (intent.state === "VERIFIED") return atomic(db, () => finishKnown(scope, id, hooks));
    if (intent.state === "PENDING" || intent.state === "ZERO_DURATION") return result(intent);
    let ids = intent.timesheet ? [intent.timesheet] : [];
    if (!ids.length && typeof providers.resolveSaveIntent === "function") {
      let proof;
      try { proof = await providers.resolveSaveIntent(scope, {
        sessionId: id, correlation: intent.correlation, bodyHash: intent.body_hash }); }
      catch { return pending(scope, id, "NATIVE_RECONCILIATION_UNAVAILABLE", hooks); }
      if (proof?.complete !== true || !Array.isArray(proof.matches)) return pending(scope, id, "NATIVE_RECONCILIATION_INCOMPLETE", hooks);
      ids = [...new Set(proof.matches.map(x => x?.name).filter(valid))];
    }
    if (ids.length !== 1) return pending(scope, id, ids.length ? "AMBIGUOUS_NATIVE_TIME" : "NATIVE_TIME_NOT_FOUND", hooks);
    try {
      const doc = await providers.readTimesheet(scope, ids[0]);
      return confirm(scope, id, ids[0], doc, hooks) || pending(scope, id, "NATIVE_TIME_MISMATCH", hooks);
    } catch (error) {
      if (error.status === 401 || error.status === 403) throw error;
      return pending(scope, id, "NATIVE_READBACK_UNAVAILABLE", hooks);
    }
  };
  const send = async (raw, id, hooks = {}) => {
    const scope = scopeOf(raw), intent = row(scope, id);
    if (intent.state !== "PENDING") return reconcile(scope, id, hooks);
    // Pre-dispatch failures retain PENDING, so the exact frozen intent can
    // safely retry after the writer/mapping issue is resolved.
    await assertOwnership(scope);
    const freshSchema = await readSchema(scope);
    const body = JSON.parse(intent.body_json), frozenSchema = intent.native_schema_json ? JSON.parse(intent.native_schema_json) : null;
    // Historical Employee-only intents retain their original byte-for-byte body.
    // A newly verified identity policy may be additive; timezone/precision and
    // their revision must still match exactly. No new intent can omit user.
    const comparableSchema = { ...freshSchema };
    if (!Object.hasOwn(body, "user") && valid(body.employee) && !frozenSchema?.identity) delete comparableSchema.identity;
    if (!frozenSchema || JSON.stringify(comparableSchema) !== intent.native_schema_json ||
        Object.hasOwn(body, "user") && body.user !== scope.erpUser ||
        !Object.hasOwn(body, "user") && !valid(body.employee)) {
      fail(503, "The frozen native time mapping or canonical User changed; no native write was dispatched.");
    }
    const segments = intent.segments_json ? JSON.parse(intent.segments_json) : null;
    if (!segments || segments.length !== body.time_logs.length || body.time_logs.some((line, index) => {
      const nativeSeconds = (Date.parse(line.to_time.replace(" ", "T") + "Z") - Date.parse(line.from_time.replace(" ", "T") + "Z")) / 1000;
      return nativeSeconds !== (segments[index].toMs - segments[index].fromMs) / 1000;
    })) fail(409, "Frozen time crosses a native daylight-saving transition; exact native interval mapping needs review.");
    const validation = await checkIdentity(scope, "save", hooks, intent);
    if (validation?.beforeNativeDispatch !== undefined && typeof validation.beforeNativeDispatch !== "function") {
      fail(503, "The final native assignment validation callback is invalid.");
    }
    let dispatchCheckFailure = null;
    const beforeNativeDispatch = validation?.beforeNativeDispatch ? async () => {
      try { await validation.beforeNativeDispatch(); }
      catch (error) { dispatchCheckFailure = error; throw error; }
    } : undefined;
    const claimed = atomic(db, () => {
      assertSupportLocalTimeMutation(providers, scope, { erpSite });
      const changed = db.prepare("UPDATE support_timer_saves SET state='DISPATCHED',updated_ms=? WHERE session_id=? AND state='PENDING'")
        .run(now(), id);
      if (Number(changed.changes) === 1) callback(hooks.onDispatch, { sessionId: id, bodyHash: intent.body_hash });
      return Number(changed.changes) === 1;
    });
    if (!claimed) return reconcile(scope, id, hooks);
    try {
      const created = await providers.createTimesheet(scope, JSON.parse(intent.body_json), Object.freeze({
        sessionId: id, intentHash: intent.body_hash,
        legacyEmployeeIntent: !Object.hasOwn(body, "user") && !frozenSchema.identity && valid(body.employee),
        originalErpUser: intent.erp_user, originalEmployee: body.employee || null,
        ...(beforeNativeDispatch ? { beforeNativeDispatch } : {}),
      }));
      if (!valid(created?.name)) throw new Error("Native Timesheet identity was not returned.");
      db.prepare("UPDATE support_timer_saves SET timesheet=?,updated_ms=? WHERE session_id=? AND state<>'VERIFIED'")
        .run(created.name, now(), id);
      const doc = await providers.readTimesheet(scope, created.name);
      return confirm(scope, id, created.name, doc, hooks) || pending(scope, id, "NATIVE_TIME_MISMATCH", hooks);
    } catch (error) {
      // This exact trusted callback failed before the native adapter's POST.
      // Its frozen intent is retryable; a transport/response failure still
      // remains UNCERTAIN and can only reconcile, never post a second time.
      if (dispatchCheckFailure && error === dispatchCheckFailure) {
        atomic(db, () => db.prepare(
          "UPDATE support_timer_saves SET state='PENDING',updated_ms=? WHERE session_id=? AND state='DISPATCHED' AND timesheet IS NULL")
          .run(now(), id));
        throw error;
      }
      return pending(scope, id, "NATIVE_SAVE_UNCERTAIN", hooks);
    }
  };
  return Object.freeze({ record, send, reconcile, readSchema, prepareIntent, assertOwnership, usesStore: candidate => candidate?.db === db, get: (scope, id) => {
    const value = row(scope, id);
    return { ...result(value), sessionId: value.session_id, body: JSON.parse(value.body_json),
      bodyHash: value.body_hash, correlation: value.correlation,
      nativeSchema: value.native_schema_json ? JSON.parse(value.native_schema_json) : null,
      segments: value.segments_json ? JSON.parse(value.segments_json) : null };
  } });
}
