import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { normalizeSupportTimeIdentityPolicy, resolveSupportTimeIdentity, matchesSupportTimesheetOwner,
  allowNullableSupportEmployee } from "../server/support-time-identity.js";
import { TimeSessionStore } from "../server/vendor/devpulse/time-session-store.mjs";
import { createSupportDevPulseTimer } from "../server/support-devpulse-timer.js";
import { createSupportMultiTime } from "../server/support-multi-time.js";

const SITE = "https://identity.fixture.test", USER = "canonical@fixture.test", COMPANY = "Fixture Company";
const CTX = { erpSite: SITE, erpUser: USER }, START = Date.UTC(2026, 11, 2, 12);
const POLICY = { version: 1, revision: "effective-timesheet-metadata-v1", doctype: "Timesheet",
  userField: "user", userFieldType: "Link", userOptions: "User", userReadOnly: true,
  employeeField: "employee", employeeFieldType: "Link", employeeOptions: "Employee", employeeRequired: false,
  companyField: "company", companyFieldType: "Link", companyOptions: "Company" };
const SCHEMA = { erpSite: SITE, timeZone: "Asia/Dubai", hoursPrecision: 3,
  revision: "timezone-precision-v1", identity: POLICY };
const PROOF = { verified: true, erpSite: SITE, erpUser: USER, company: COMPANY, employee: null,
  employeeLookup: { verified: true, complete: true, matches: [] } };
const EMPLOYEE = { name: "EMP-EXACT", user_id: USER, company: COMPANY };
const task = id => ({ taskId: "TASK-" + id, projectId: "PROJECT-DEV", applicationId: "APP-DEV" });

test("optional Employee requires exact effective metadata and complete zero-match native evidence", () => {
  assert.equal(normalizeSupportTimeIdentityPolicy(POLICY).employeeRequired, false);
  const identity = resolveSupportTimeIdentity(CTX, PROOF, SCHEMA);
  assert.deepEqual(identity, { version: 1, mode: "USER", erpSite: SITE, user: USER, company: COMPANY,
    employee: null, policyRevision: POLICY.revision });
  assert.equal(Object.isFrozen(identity), true);
  assert.throws(() => resolveSupportTimeIdentity(CTX, PROOF, { ...SCHEMA, identity: undefined }), { status: 422 });
  assert.throws(() => resolveSupportTimeIdentity(CTX, PROOF, { ...SCHEMA, erpSite: "https://foreign.test" }), { status: 503 });
  assert.throws(() => resolveSupportTimeIdentity(CTX, PROOF, { ...SCHEMA, identity: { ...POLICY, employeeRequired: true } }), { status: 422 });
});
test("incomplete, ambiguous, malformed, foreign and inconsistent Employee lookups fail closed", () => {
  const edits = [
    proof => { proof.employeeLookup.complete = false; },
    proof => { proof.employeeLookup.verified = false; },
    proof => { proof.employeeLookup.matches = [null]; },
    proof => { proof.employeeLookup.matches = [EMPLOYEE, { ...EMPLOYEE, name: "EMP-OTHER" }]; proof.employee = EMPLOYEE; },
    proof => { proof.employee = { ...EMPLOYEE, company: "Other Company" }; proof.employeeLookup.matches = [proof.employee]; },
    proof => { proof.employee = { ...EMPLOYEE, user_id: "foreign@fixture.test" }; proof.employeeLookup.matches = [proof.employee]; },
    proof => { proof.employee = EMPLOYEE; },
  ];
  for (const edit of edits) {
    const proof = structuredClone(PROOF); edit(proof);
    assert.throws(() => resolveSupportTimeIdentity(CTX, proof, SCHEMA), { status: 422 });
  }
  const linked = resolveSupportTimeIdentity(CTX, { ...PROOF, employee: EMPLOYEE,
    employeeLookup: { verified: true, complete: true, matches: [EMPLOYEE] } }, SCHEMA);
  assert.equal(linked.employee, "EMP-EXACT");
});
test("native user readback is exact and historical Employee fallback is explicit", () => {
  const options = { user: USER, company: COMPANY, employee: null, identityPolicy: POLICY };
  assert.equal(matchesSupportTimesheetOwner({ user: USER, company: COMPANY, employee: "" }, options), true);
  for (const user of [undefined, "", "foreign@fixture.test"]) {
    assert.equal(matchesSupportTimesheetOwner({ user, company: COMPANY, employee: null }, options), false);
  }
  assert.equal(matchesSupportTimesheetOwner({ user: USER, company: COMPANY }, { ...options, identityPolicy: null }), false);
  const legacy = { ...options, employee: EMPLOYEE.name, allowLegacyEmployee: true };
  assert.equal(matchesSupportTimesheetOwner({ employee: EMPLOYEE.name, company: COMPANY }, legacy), true);
  assert.equal(matchesSupportTimesheetOwner({ user: "foreign@fixture.test", employee: EMPLOYEE.name, company: COMPANY }, legacy), false);
  assert.equal(matchesSupportTimesheetOwner({ user: USER, employee: "EMP-OTHER", company: COMPANY }, legacy), false);
});
test("installed identity policy rejects unsupported field mappings", () => {
  for (const edit of [
    value => { value.userField = "owner"; },
    value => { value.userOptions = "Employee"; },
    value => { value.employeeRequired = "false"; },
    value => { value.revision = ""; },
    value => { value.companyOptions = "Customer"; },
  ]) {
    const policy = structuredClone(POLICY); edit(policy);
    assert.throws(() => normalizeSupportTimeIdentityPolicy(policy), { status: 503 });
  }
});
test("Employee-null migration preserves legacy rows, all columns, indexes and immutable triggers", t => {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  db.exec(`
    CREATE TABLE support_timer_bindings(session_id TEXT PRIMARY KEY, employee TEXT NOT NULL, identity_json TEXT, extra TEXT);
    CREATE INDEX binding_extra ON support_timer_bindings(extra);
    CREATE TRIGGER binding_frozen BEFORE UPDATE ON support_timer_bindings BEGIN SELECT RAISE(ABORT,'immutable original'); END;
    INSERT INTO support_timer_bindings VALUES('old','EMP-EXACT',NULL,'preserve this value');
  `);
  const before = db.prepare("SELECT * FROM support_timer_bindings").all();
  allowNullableSupportEmployee(db, "support_timer_bindings");
  assert.deepEqual(db.prepare("SELECT * FROM support_timer_bindings").all(), before);
  assert.equal(db.prepare("PRAGMA table_info(support_timer_bindings)").all().find(x => x.name === "employee").notnull, 0);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='binding_extra'").get());
  assert.throws(() => db.exec("UPDATE support_timer_bindings SET extra='changed'"), /immutable original/);
  db.prepare("INSERT INTO support_timer_bindings VALUES(?,?,?,?)").run("new", null, JSON.stringify({ user: USER }), "new explicit absence");
  assert.equal(db.prepare("SELECT employee FROM support_timer_bindings WHERE session_id='new'").get().employee, null);
  allowNullableSupportEmployee(db, "support_timer_bindings");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM support_timer_bindings").get().count, 2);
});
test("shared binding migration restores external shared-session protection in the same transaction", t => {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  db.exec(`
    CREATE TABLE support_multi_time_bindings(session_id TEXT PRIMARY KEY,employee TEXT NOT NULL);
    CREATE TABLE shared_sessions(id TEXT PRIMARY KEY,value TEXT);
    CREATE TRIGGER shared_selection_frozen BEFORE UPDATE ON shared_sessions
      WHEN EXISTS(SELECT 1 FROM support_multi_time_bindings WHERE session_id=OLD.id)
      BEGIN SELECT RAISE(ABORT,'selection frozen'); END;
    INSERT INTO support_multi_time_bindings VALUES('old','EMP-EXACT');
    INSERT INTO shared_sessions VALUES('old','preserve');
  `);
  allowNullableSupportEmployee(db, "support_multi_time_bindings");
  assert.throws(() => db.exec("UPDATE shared_sessions SET value='changed'"), /selection frozen/);
  assert.equal(db.prepare("SELECT value FROM shared_sessions").get().value, "preserve");
  assert.equal(db.prepare("SELECT employee FROM support_multi_time_bindings").get().employee, "EMP-EXACT");
});
test("unreviewed external binding relationships are retained without migration", t => {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  db.exec("CREATE TABLE support_timer_bindings(session_id TEXT PRIMARY KEY,employee TEXT NOT NULL); CREATE VIEW dependency AS SELECT * FROM support_timer_bindings;");
  assert.throws(() => allowNullableSupportEmployee(db, "support_timer_bindings"), { status: 503 });
  assert.equal(db.prepare("PRAGMA table_info(support_timer_bindings)").all().find(x => x.name === "employee").notnull, 1);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='dependency'").get());
});

function fixture(t, options = {}) {
  const state = { now: START, employees: [], posted: [], docs: new Map(), schema: structuredClone(SCHEMA),
    company: COMPANY, historical: true, mismatchUser: false, linked: false, ...options };
  const store = new TimeSessionStore(":memory:", { now: () => state.now });
  t.after(() => store.db.close());
  const providers = {
    historicalAssignmentsAvailable: true,
    validate: async (scope, input) => {
      const employees = state.linked ? [EMPLOYEE] : state.employees;
      return { verified: true, erpSite: SITE, erpUser: scope.erpUser, company: state.company,
        approved: true, taskId: input.taskId, projectId: input.projectId, taskStatus: "Working",
        assignment: { name: "TODO-" + input.taskId, reference_type: "Task", reference_name: input.taskId,
          allocated_to: scope.erpUser, status: "Open" },
        application: { applicationId: input.applicationId, name: "Fixture app", category: "WEB" },
        employee: employees.length === 1 ? employees[0] : null,
        employeeLookup: { verified: true, complete: true, matches: structuredClone(employees) },
        historicalAssignment: state.historical ? { verified: true, complete: true, taskId: input.taskId,
          erpUser: scope.erpUser, intervals: [{ sourceId: "NATIVE-HISTORY", fromMs: START - 86400000, toMs: null }] } : null };
    },
    assertWriter: async () => ({ verified: true, exclusive: true, previousWriterFenced: true,
      erpSite: SITE, ledgerId: "identity-fixture", writerId: "support-v2" }),
    readNativeTimeSchema: async () => ({ ...structuredClone(state.schema), verified: true, reviewed: true }),
    listActivities: async () => ({ complete: true, activities: [{ name: "Development" }] }),
    createTimesheet: async (_scope, body, evidence) => {
      state.posted.push({ body: structuredClone(body), evidence });
      const name = "TS-" + state.posted.length; state.docs.set(name, { name, ...structuredClone(body) }); return { name };
    },
    readTimesheet: async (_scope, name) => {
      const doc = structuredClone(state.docs.get(name));
      if (state.mismatchUser) doc.user = "foreign@fixture.test";
      return doc;
    },
    readOverlaps: async scope => ({ complete: true, erpSite: SITE, erpUser: scope.erpUser, intervals: [] }),
  };
  const timer = createSupportDevPulseTimer({ erpSite: SITE, store, providers,
    writerConfigured: true, ledgerId: "identity-fixture" });
  const multi = createSupportMultiTime({ erpSite: SITE, store, timer, providers });
  return { store, state, providers, timer, multi };
}
const singleInput = { ...CTX, ...task(1), requestId: "identity-single-001", activity: "Development", description: "Synthetic identity workflow" };

test("Employee-free single timer freezes SQL NULL and canonical user then verifies exactly one native Draft", async t => {
  const f = fixture(t), start = await f.timer.start(singleInput);
  const binding = f.store.db.prepare("SELECT * FROM support_timer_bindings WHERE session_id=?").get(start.id);
  assert.equal(binding.employee, null); assert.equal(JSON.parse(binding.identity_json).user, USER);
  f.state.now += 61000;
  const stopped = await f.timer.stop(CTX, start.id);
  assert.equal(stopped.verified, true); assert.equal(stopped.saveState, "VERIFIED");
  const posted = f.state.posted[0];
  assert.equal(posted.body.user, USER); assert.equal(posted.body.employee, null);
  assert.equal(posted.body.company, COMPANY); assert.equal(posted.body.docstatus, 0);
  assert.equal(posted.body.time_logs[0].is_billable, 0);
  assert.equal(posted.evidence.legacyEmployeeIntent, false);
  await f.timer.stop(CTX, start.id);
  assert.equal(f.state.posted.length, 1);
});
test("wrong native user leaves measured seconds unverified and never reposts", async t => {
  const f = fixture(t), start = await f.timer.start(singleInput);
  f.state.now += 62000; f.state.mismatchUser = true;
  const stopped = await f.timer.stop(CTX, start.id);
  assert.equal(stopped.verified, false); assert.equal(stopped.status, "needs_review");
  assert.equal(stopped.elapsedSeconds, 62); assert.equal(f.state.posted.length, 1);
  const frozen = f.store.db.prepare("SELECT body_json FROM support_timer_saves WHERE session_id=?").get(start.id).body_json;
  await f.timer.stop(CTX, start.id); assert.equal(f.state.posted.length, 1);
  f.state.mismatchUser = false;
  assert.equal((await f.timer.reconcile(CTX, start.id)).verified, true);
  assert.equal(f.store.db.prepare("SELECT body_json FROM support_timer_saves WHERE session_id=?").get(start.id).body_json, frozen);
});
test("a linked Employee remains exact enrichment and mapping changes cannot resume frozen work", async t => {
  const f = fixture(t, { linked: true }), start = await f.timer.start(singleInput);
  assert.equal(f.store.db.prepare("SELECT employee FROM support_timer_bindings").get().employee, EMPLOYEE.name);
  f.state.now += 10000; await f.timer.pause(CTX, start.id);
  f.state.linked = false;
  await assert.rejects(() => f.timer.resume(CTX, start.id), { status: 409 });
  assert.equal(f.state.posted.length, 0);
});
test("Employee-free shared and manual time use the same canonical native writer", async t => {
  const f = fixture(t), input = { requestId: "identity-shared-001", tasks: [task(1), task(2)],
    activity: "Development", description: "Synthetic shared identity workflow" };
  const shared = await f.multi.startShared(CTX, input);
  f.state.now += 120000;
  const saved = await f.multi.stopShared(CTX, shared.id);
  assert.equal(saved.verified, true); assert.equal(f.state.posted.length, 1);
  assert.equal(f.state.posted[0].body.user, USER); assert.equal(f.state.posted[0].body.employee, null);
  assert.equal(f.state.posted[0].body.time_logs.length, 2);
  const manual = await f.multi.manual(CTX, { requestId: "identity-manual-001", tasks: [task(1)],
    activity: "Development", description: "Synthetic historical manual identity", minutes: 5,
    endedAt: new Date(START - 60000).toISOString() });
  assert.equal(manual.verified, true); assert.equal(f.state.posted.length, 2);
  assert.equal(f.state.posted[1].body.user, USER); assert.equal(f.state.posted[1].body.employee, null);
});
test("manual time still requires authoritative assignment history with optional Employee", async t => {
  const f = fixture(t, { historical: false });
  await assert.rejects(() => f.multi.manual(CTX, { requestId: "identity-history-001", tasks: [task(1)],
    activity: "Development", description: "Synthetic history must exist", minutes: 5,
    endedAt: new Date(START - 60000).toISOString() }), { status: 409 });
  assert.equal(f.state.posted.length, 0);
});
test("new SaveIntents cannot omit or forge canonical user or invent optional Employee policy", t => {
  const f = fixture(t), writer = f.timer.nativeWriter;
  const input = writer.prepareIntent(CTX, { nativeSchema: SCHEMA, company: COMPANY, employee: null,
    correlation: "[Synthetic identity intent]", rows: [{ ...task(1), activity: "Development",
      fromMs: START, toMs: START + 60000, description: "Synthetic time\n[Synthetic identity intent]" }] });
  for (const mutate of [
    value => { delete value.body.user; },
    value => { value.body.user = "foreign@fixture.test"; },
    value => { delete value.nativeSchema.identity; },
    value => { value.nativeSchema.identity.employeeRequired = true; },
    value => { value.body.employee = ""; },
  ]) {
    const candidate = structuredClone(input); mutate(candidate);
    assert.throws(() => writer.record(CTX, { sessionId: "identity-intent", ...candidate }), { status: 422 });
  }
});
test("legacy frozen Employee-only SaveIntent dispatch remains unchanged and conflicting native user fails", async t => {
  const f = fixture(t, { linked: true }), writer = f.timer.nativeWriter;
  const legacySchema = { ...SCHEMA }; delete legacySchema.identity;
  const prepared = writer.prepareIntent(CTX, { nativeSchema: legacySchema, company: COMPANY, employee: EMPLOYEE.name,
    correlation: "[Synthetic legacy intent]", rows: [{ ...task(1), activity: "Development",
      fromMs: START, toMs: START + 60000, description: "Legacy exact time\n[Synthetic legacy intent]" }] });
  delete prepared.body.user;
  const bodyJson = JSON.stringify(prepared.body), bodyHash = createHash("sha256").update(bodyJson).digest("hex");
  f.store.db.prepare("INSERT INTO support_timer_saves(session_id,erp_site,erp_user,body_json,body_hash,correlation,seconds,state,timesheet,created_ms,updated_ms,native_schema_json,segments_json) VALUES(?,?,?,?,?,?,?,'PENDING',NULL,?,?,?,?)")
    .run("legacy-native-intent", SITE, USER, bodyJson, bodyHash, prepared.correlation, 60,
      START, START, JSON.stringify(legacySchema), JSON.stringify(prepared.segments));
  f.state.mismatchUser = true;
  const uncertain = await writer.send(CTX, "legacy-native-intent");
  assert.equal(uncertain.verified, false); assert.equal(f.state.posted.length, 1);
  assert.equal(f.state.posted[0].evidence.legacyEmployeeIntent, true);
  assert.equal(f.state.posted[0].evidence.originalErpUser, USER);
  assert.equal(JSON.stringify(f.state.posted[0].body), bodyJson);
  f.state.mismatchUser = false;
  const reconciled = await writer.reconcile(CTX, "legacy-native-intent");
  assert.equal(reconciled.verified, true); assert.equal(f.state.posted.length, 1);
  assert.equal(f.store.db.prepare("SELECT body_json FROM support_timer_saves WHERE session_id='legacy-native-intent'").get().body_json, bodyJson);
});

test("Employee-free independent clocks preserve distinct canonical native User intents", async t => {
  const f = fixture(t);
  const first = await f.timer.start({ ...singleInput, mode: "INDEPENDENT", requestId: "identity-independent-1" });
  const second = await f.timer.start({ ...singleInput, ...task(2), mode: "INDEPENDENT", requestId: "identity-independent-2" });
  f.state.now += 60000;
  assert.equal((await f.timer.stop(CTX, first.id)).verified, true);
  f.state.now += 60000;
  assert.equal((await f.timer.stop(CTX, second.id)).verified, true);
  assert.equal(f.state.posted.length, 2);
  assert.ok(f.state.posted.every(value => value.body.user === USER && value.body.employee === null));
  assert.notEqual(f.state.posted[0].evidence.sessionId, f.state.posted[1].evidence.sessionId);
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS total FROM support_timer_bindings WHERE mode='INDEPENDENT' AND employee IS NULL").get().total, 2);
});
