import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSupportTimeIntentWriter, verifySupportTimesheet, MAX_SUPPORT_NATIVE_TIME_ROWS } from "../server/support-time-writer.js";
const SITE = "https://erp.fixture.test", USER = "engineer@example.test";
const CTX = { erpSite: SITE, erpUser: USER };
const SCHEMA = { erpSite: SITE, timeZone: "America/Adak", hoursPrecision: 3, revision: "fixture-adak3" };
function fixture(t) {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  db.exec("CREATE TABLE fixture_shared_state(id TEXT PRIMARY KEY,status TEXT,timesheet TEXT)");
  db.prepare("INSERT INTO fixture_shared_state VALUES(?,?,NULL)").run("shared-fixture-session", "syncing");
  let posted = 0, body = null;
  const providers = {
    validate: async scope => ({ verified: true, erpSite: SITE, erpUser: scope.erpUser }),
    assertWriter: async () => ({ verified: true, exclusive: true, previousWriterFenced: true,
      erpSite: SITE, ledgerId: "same-ledger", writerId: "same-writer" }),
    readNativeTimeSchema: async () => ({ ...SCHEMA, verified: true, reviewed: true }),
    createTimesheet: async (_scope, value) => { posted++; body = structuredClone(value); return { name: "TS-NATIVE" }; },
    readTimesheet: async () => ({ ...structuredClone(body), name: "TS-NATIVE" }),
  };
  const writer = createSupportTimeIntentWriter({ db, erpSite: SITE, providers, now: () => Date.UTC(2026,11,2,5) });
  const input = writer.prepareIntent(CTX, { nativeSchema: SCHEMA, company: "C", employee: "EMP",
    correlation: "[Support shared fixture]", rows: [{ taskId: "TASK", projectId: "PROJECT", activity: "Development",
      fromMs: Date.UTC(2026,11,2,5), toMs: Date.UTC(2026,11,2,5,1,1),
      description: "Exact immutable allocation\n[Support shared fixture]" }] });
  const record = () => writer.record(CTX, { sessionId: "shared-fixture-session", ...input });
  return { db, writer, providers, input, record, posted: () => posted };
}
test("common timer writer accepts only the same authoritative DB instance", t => {
  const f = fixture(t);
  assert.equal(f.writer.usesStore({ db: f.db }), true);
  const other = new DatabaseSync(":memory:"); t.after(() => other.close());
  assert.equal(f.writer.usesStore({ db: other }), false);
});
test("common timer writer freezes schema and UTC evidence atomically with shared state", t => {
  const f = fixture(t);
  f.db.exec("BEGIN IMMEDIATE"); f.record(); f.db.exec("COMMIT");
  const saved = f.writer.get(CTX, "shared-fixture-session");
  assert.equal(saved.state, "PENDING"); assert.equal(saved.seconds, 61);
  assert.deepEqual(saved.nativeSchema, SCHEMA);
  assert.equal(saved.body.time_logs[0].from_time, "2026-12-01 19:00:00");
  assert.throws(() => f.db.exec("UPDATE support_timer_saves SET native_schema_json='{}'"), /immutable/);
  assert.throws(() => f.db.exec("UPDATE support_timer_saves SET segments_json='[]'"), /immutable/);
});
test("common timer writer commits exact native proof and shared callback in one transaction", async t => {
  const f = fixture(t); f.record();
  let hooks = 0;
  const result = await f.writer.send(CTX, "shared-fixture-session", { onVerified: ({ timesheet }) => {
    hooks++;
    f.db.prepare("UPDATE fixture_shared_state SET status='completed',timesheet=? WHERE id=?").run(timesheet, "shared-fixture-session");
  } });
  assert.equal(result.verified, true); assert.equal(result.seconds, 61); assert.equal(hooks, 1);
  assert.equal(f.db.prepare("SELECT status FROM fixture_shared_state").get().status, "completed");
  assert.equal(f.posted(), 1);
});
test("common timer writer callback failure cannot commit false native/local success", async t => {
  const f = fixture(t); f.record();
  const result = await f.writer.send(CTX, "shared-fixture-session", {
    onVerified: () => { f.db.exec("UPDATE fixture_shared_state SET status='completed'"); throw new Error("Synthetic local failure"); },
    onPending: () => f.db.exec("UPDATE fixture_shared_state SET status='needs_review'"),
  });
  assert.equal(result.verified, false);
  assert.equal(f.db.prepare("SELECT status FROM fixture_shared_state").get().status, "needs_review");
  assert.notEqual(f.writer.get(CTX, "shared-fixture-session").state, "VERIFIED");
  assert.equal(f.posted(), 1);
  const reconciled = await f.writer.reconcile(CTX, "shared-fixture-session", {
    onVerified: ({ timesheet }) => f.db.prepare("UPDATE fixture_shared_state SET status='completed',timesheet=?").run(timesheet),
  });
  assert.equal(reconciled.verified, true); assert.equal(f.posted(), 1);
});
test("common timer writer rejects forged billing, UTC and request correlation before any POST", t => {
  const f = fixture(t);
  for (const mutate of [
    input => { input.body.time_logs[0].is_billable = 1; },
    input => { input.segments[0].toMs += 1000; },
    input => { input.correlation = "different-marker"; },
    input => { input.seconds += 1; },
    input => { input.body.time_logs[0].from_time = "2026-12-02 09:00:00"; },
  ]) {
    const input = structuredClone(f.input); mutate(input);
    assert.throws(() => f.writer.record(CTX, { sessionId: "shared-fixture-session", ...input }), { status: 422 });
  }
  assert.equal(f.posted(), 0);
});
test("common timer writer scope and exact intent remain immutable across channels/modes", t => {
  const f = fixture(t); f.record(); assert.equal(f.record().state, "PENDING");
  assert.throws(() => f.writer.get({ ...CTX, erpUser: "other@example.test" }, "shared-fixture-session"), { status: 404 });
  assert.throws(() => f.writer.record({ ...CTX, erpUser: "other@example.test" }, { sessionId: "shared-fixture-session", ...f.input }), { status: 409 });
  assert.throws(() => f.writer.record({ ...CTX, erpUser: "other@example.test" }, { sessionId: "new-foreign-session", ...f.input }), { status: 422 });
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM support_timer_saves").get().count, 1);
  assert.deepEqual(f.writer.get(CTX, "shared-fixture-session").body, f.input.body);
  assert.equal(f.posted(), 0);
});
test("common timer writer requires a current fence and reviewed schema before dispatch", async t => {
  const f = fixture(t); f.record();
  f.providers.assertWriter = async () => ({ verified: false });
  await assert.rejects(() => f.writer.send(CTX, "shared-fixture-session"), { status: 503 });
  assert.equal(f.writer.get(CTX, "shared-fixture-session").state, "PENDING");
  assert.equal(f.posted(), 0);
});


function precisionAllocation(f, seconds = [1546]) {
  let cursor = Date.UTC(2026, 11, 4, 11, 42);
  return f.writer.prepareIntent(CTX, {
    nativeSchema: SCHEMA, company: "C", employee: "EMP", correlation: "[Support six-decimal fixture]",
    rows: seconds.map((duration, index) => {
      const fromMs = cursor; cursor += duration * 1000;
      return { taskId: "TASK-" + index, projectId: "PROJECT", activity: "Testing",
        fromMs, toMs: cursor, description: "Immutable allocation\n[Support six-decimal fixture]" };
    }),
  });
}
function serializedNativeDocument(intent) {
  const doc = { ...structuredClone(intent.body), name: "TS-NATIVE" };
  doc.time_logs.forEach(line => { line.hours = Number(line.hours.toFixed(6)); });
  doc.total_hours = doc.time_logs.reduce((sum, line) => sum + line.hours, 0);
  doc.total_billable_hours = 0;
  return doc;
}
test("common writer accepts the observed1546-second six-decimal native value without changing frozen intent", t => {
  const f = fixture(t), intent = precisionAllocation(f), before = JSON.stringify(intent);
  const doc = serializedNativeDocument(intent);
  assert.equal(intent.nativeSchema.hoursPrecision, 3);
  assert.equal(intent.body.time_logs[0].hours, 1546 / 3600);
  assert.equal(doc.time_logs[0].hours, 0.429444);
  assert.ok(Math.abs(doc.time_logs[0].hours * 3600 - 1546) > 0.001,
    "This fixture reproduces the real mismatch beyond the old1ms threshold.");
  assert.equal(verifySupportTimesheet(doc, intent, "TS-NATIVE"), true);
  assert.equal(JSON.stringify(intent), before);
  assert.equal(doc.time_logs[0].hours, 0.429444);
  assert.equal(f.posted(), 0);
});
test("common writer preserves exact-hour and declared-precision native acceptance", t => {
  const f = fixture(t), intent = precisionAllocation(f);
  const exact = { ...structuredClone(intent.body), name: "TS-NATIVE" };
  assert.equal(verifySupportTimesheet(exact, intent, "TS-NATIVE"), true);
  const declared = structuredClone(exact);
  declared.time_logs[0].hours = Number(intent.body.time_logs[0].hours.toFixed(3));
  assert.equal(verifySupportTimesheet(declared, intent, "TS-NATIVE"), true);
  const text = serializedNativeDocument(intent); text.time_logs[0].hours = "0.429444";
  assert.equal(verifySupportTimesheet(text, intent, "TS-NATIVE"), true);
});
test("common writer verifies six-decimal fractional hours across exact integer-second intervals", t => {
  const f = fixture(t);
  for (const seconds of [1, 2, 7, 59, 61, 1546, 3599, 3601, 43201]) {
    const intent = precisionAllocation(f, [seconds]), doc = serializedNativeDocument(intent);
    assert.equal(verifySupportTimesheet(doc, intent, "TS-NATIVE"), true, "Seconds: " + seconds);
    assert.equal(intent.seconds, seconds);
    assert.equal(intent.body.time_logs[0].hours, seconds / 3600);
    assert.equal(doc.time_logs[0].from_time, intent.body.time_logs[0].from_time);
    assert.equal(doc.time_logs[0].to_time, intent.body.time_logs[0].to_time);
  }
});
test("common writer rejects neighboring quantization values, near misses and one-second wrong durations", t => {
  const f = fixture(t), intent = precisionAllocation(f);
  for (const hours of [
    0.429443999, 0.4294440001, 0.429443, 0.429445,
    (1546 - 1) / 3600, (1546 + 1) / 3600,
    Number(((1546 - 1) / 3600).toFixed(6)), Number(((1546 + 1) / 3600).toFixed(6)),
    "", " ", "NaN", NaN, Infinity, -0.429444,
  ]) {
    const doc = serializedNativeDocument(intent); doc.time_logs[0].hours = hours;
    assert.equal(verifySupportTimesheet(doc, intent, "TS-NATIVE"), false, "Wrong hours: " + String(hours));
  }
});
test("six-decimal hours do not relax native identity, interval, description, line-count or billing checks", t => {
  const f = fixture(t), intent = precisionAllocation(f);
  const changes = [
    ["Timesheet identity", doc => { doc.name = "TS-FOREIGN"; }],
    ["owner", doc => { doc.user = "other@example.test"; }],
    ["company", doc => { doc.company = "Foreign"; }],
    ["employee", doc => { doc.employee = "EMP-FOREIGN"; }],
    ["Draft status", doc => { doc.docstatus = 1; }],
    ["task", doc => { doc.time_logs[0].task = "TASK-FOREIGN"; }],
    ["project", doc => { doc.time_logs[0].project = "PROJECT-FOREIGN"; }],
    ["activity", doc => { doc.time_logs[0].activity_type = "Other activity"; }],
    ["from date", doc => { doc.time_logs[0].from_time = "2026-12-04 01:42:01"; }],
    ["to date", doc => { doc.time_logs[0].to_time = "2026-12-04 02:07:47"; }],
    ["description", doc => { doc.time_logs[0].description += " changed"; }],
    ["UTC attribution", doc => { doc.time_logs[0].description = doc.time_logs[0].description.replace("11:42:00.000Z", "11:42:01.000Z"); }],
    ["billable flag", doc => { doc.time_logs[0].is_billable = 1; }],
    ["billable hours", doc => { doc.time_logs[0].billable_hours = 0.001; }],
    ["total billable hours", doc => { doc.total_billable_hours = 0.001; }],
    ["missing line", doc => { doc.time_logs = []; }],
    ["extra line", doc => { doc.time_logs.push(structuredClone(doc.time_logs[0])); }],
  ];
  for (const [label, change] of changes) {
    const doc = serializedNativeDocument(intent); change(doc);
    assert.equal(verifySupportTimesheet(doc, intent, "TS-NATIVE"), false, label);
  }
});
for (const [kind, seconds] of [
  ["single", [1546]], ["independent", [7]], ["shared", [1546, 7]], ["manual", [7, 1546]],
]) test("common writer verifies six-decimal " + kind + " allocations through the same native readback", async t => {
  const f = fixture(t), input = precisionAllocation(f, seconds), frozen = JSON.stringify(input);
  f.writer.record(CTX, { sessionId: "shared-fixture-session", ...input });
  f.providers.readTimesheet = async () => serializedNativeDocument(input);
  const value = await f.writer.send(CTX, "shared-fixture-session");
  assert.equal(value.verified, true); assert.equal(value.state, "VERIFIED");
  assert.equal(value.seconds, seconds.reduce((sum, duration) => sum + duration, 0));
  assert.equal(value.timesheet, "TS-NATIVE"); assert.equal(f.posted(), 1);
  const stored = f.writer.get(CTX, "shared-fixture-session");
  assert.deepEqual(stored.body, input.body); assert.deepEqual(stored.nativeSchema, input.nativeSchema);
  assert.deepEqual(stored.segments, input.segments);
  assert.equal(JSON.stringify(input), frozen);
});
test("six-decimal uncertain native save reconciles read-only without reposting or rewriting immutable time", async t => {
  const f = fixture(t), input = precisionAllocation(f);
  f.writer.record(CTX, { sessionId: "shared-fixture-session", ...input });
  // Synthetic fixture only: reproduce the persisted state left by the old
  // verifier after one native document was created. No live database is used.
  f.db.prepare("UPDATE support_timer_saves SET state='UNCERTAIN',timesheet=? WHERE session_id=?")
    .run("TS-NATIVE", "shared-fixture-session");
  const immutable = () => f.db.prepare(
    "SELECT body_json,body_hash,seconds,native_schema_json,segments_json,correlation FROM support_timer_saves WHERE session_id=?"
  ).get("shared-fixture-session");
  const before = immutable();
  let reads = 0;
  f.providers.readTimesheet = async (_scope, name) => {
    reads++; assert.equal(name, "TS-NATIVE"); return serializedNativeDocument(input);
  };
  const value = await f.writer.reconcile(CTX, "shared-fixture-session");
  assert.equal(value.verified, true); assert.equal(value.timesheet, "TS-NATIVE");
  assert.equal(value.seconds, 1546); assert.equal(reads, 1); assert.equal(f.posted(), 0);
  assert.deepEqual(immutable(), before);
  assert.equal((await f.writer.reconcile(CTX, "shared-fixture-session")).verified, true);
  assert.equal(reads, 1); assert.equal(f.posted(), 0);
});

test("native interval limit is rejected during pure preparation and remains enforced when recording a supplied body", t => {
  const f = fixture(t);
  const invalidRows = Array.from({ length: MAX_SUPPORT_NATIVE_TIME_ROWS + 1 }, () => ({}));
  assert.throws(() => f.writer.prepareIntent(CTX, { nativeSchema: SCHEMA, company: "C", employee: "EMP",
    correlation: "[Support oversized fixture]", rows: invalidRows }),
    { status: 422, code: "NATIVE_INTERVAL_LIMIT_EXCEEDED" });
  const supplied = structuredClone(f.input);
  supplied.body.time_logs = Array.from({ length: MAX_SUPPORT_NATIVE_TIME_ROWS + 1 }, () => supplied.body.time_logs[0]);
  supplied.segments = Array.from({ length: MAX_SUPPORT_NATIVE_TIME_ROWS + 1 }, () => supplied.segments[0]);
  supplied.seconds *= MAX_SUPPORT_NATIVE_TIME_ROWS + 1;
  assert.throws(() => f.writer.record(CTX, { sessionId: "oversized-supplied-intent", ...supplied }), { status: 422 });
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM support_timer_saves").get().n, 0);
  assert.equal(f.posted(), 0);
});
