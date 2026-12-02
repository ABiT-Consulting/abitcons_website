import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSupportTimeIntentWriter } from "../server/support-time-writer.js";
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
