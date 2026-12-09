import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { configuredDevPulseFactory } from "../server/support-devpulse-config.js";
import { createSupportDevLifecycle } from "../server/support-dev-lifecycle.js";

const SITE = "https://lifecycle.fixture.test", COMPANY = "Lifecycle Fixture", PROJECT = "PROJECT-DEV";
const USERS = ["alpha@fixture.test", "beta@fixture.test", "gamma@fixture.test"];
const NOW = Date.UTC(2026, 11, 2, 12), SOURCE = "c".repeat(40);
const scope = user => ({ erpSite: SITE, erpUser: user });
const selection = label => ({ taskId: "TASK-" + label, projectId: PROJECT, applicationId: "APP-DEV" });
const deferred = () => { let resolve; const promise = new Promise(ok => { resolve = ok; }); return { promise, resolve }; };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "support-lifecycle-")), storageRoot = join(root, "ledger");
  mkdirSync(storageRoot, { mode: 0o700 });
  const configPath = join(root, "config.json"), state = { now: NOW, posted: [], docs: new Map() }, handles = [];
  const config = { version: 1, environment: "DEV", ownershipMode: "ISOLATED_DEV", erpSite: SITE,
    ledgerId: "lifecycle-ledger", writerId: "lifecycle-writer", ledgerPath: join(storageRoot, "timelog.sqlite"),
    approvedDevProjectIds: [PROJECT], approvedDevUserIds: USERS, approvedDevCompanyIds: [COMPANY],
    nativeTimeSchema: { timeZone: "Asia/Dubai", hoursPrecision: 3, revision: "fixture-time-schema" },
    isolatedDev: { version: 1, reviewed: true, reviewId: "synthetic-lifecycle-review", reviewedBy: "fixture-owner",
      expiresAt: new Date(NOW + 3600000).toISOString(), storageRoot, applicationId: "fixture-app",
      runtimeId: "fixture-runtime", sourceRevision: SOURCE, createIfMissing: true } };
  const runtimeIdentity = { environment: "DEV", applicationId: "fixture-app", runtimeId: "fixture-runtime", sourceRevision: SOURCE };
  const writeConfig = () => writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  writeConfig();
  const providers = {
    historicalAssignmentsAvailable: true,
    validate: async (ctx, input) => {
      if (state.onValidate) await state.onValidate(ctx, input);
      return { verified: true, erpSite: SITE, erpUser: ctx.erpUser, company: COMPANY, approved: true,
        taskId: input.taskId, projectId: input.projectId, taskStatus: "Working",
        assignment: { name: "TODO-" + input.taskId, reference_type: "Task", reference_name: input.taskId,
          allocated_to: ctx.erpUser, status: "Open" },
        employee: { name: "EMP-" + USERS.indexOf(ctx.erpUser), user_id: ctx.erpUser, company: COMPANY },
        application: { applicationId: input.applicationId, name: "Fixture app", category: "WEB" },
        historicalAssignment: { verified: true, complete: true, taskId: input.taskId, erpUser: ctx.erpUser,
          intervals: [{ sourceId: "NATIVE-FIXTURE-HISTORY", fromMs: NOW - 86400000, toMs: null }] } };
    },
    readNativeTimeSchema: async () => ({ verified: true, reviewed: true, erpSite: SITE, ...config.nativeTimeSchema }),
    listActivities: async () => ({ complete: true, activities: [{ name: "Development" }] }),
    readOverlaps: async ctx => {
      if (state.onOverlaps) await state.onOverlaps();
      return { complete: true, erpSite: SITE, erpUser: ctx.erpUser, intervals: [] };
    },
    createTimesheet: async (_ctx, body, evidence) => {
      if (state.onBeforeDispatch) await state.onBeforeDispatch();
      evidence?.assertDispatch?.();
      state.posted.push(structuredClone(body));
      const name = "TS-" + state.posted.length;
      if (state.onPost) await state.onPost();
      state.docs.set(name, { ...structuredClone(body), name }); return { name };
    },
    readTimesheet: async (_ctx, id) => structuredClone(state.docs.get(id)),
  };
  const open = () => {
    const timer = configuredDevPulseFactory(configPath, { now: () => state.now, runtimeIdentity,
      requiredOwnershipMode: "ISOLATED_DEV" })({ erpSite: SITE, providers });
    assert.equal(timer.available, true, timer.configurationFailureCode);
    handles.push(timer); return timer;
  };
  const read = (sql, ...args) => {
    const db = new DatabaseSync(config.ledgerPath, { readOnly: true });
    try { return db.prepare(sql).all(...args); } finally { db.close(); }
  };
  const timer = open();
  t.after(() => {
    state.now = Math.max(state.now, NOW + 120000);
    for (const handle of handles.reverse()) handle.close();
    rmSync(root, { recursive: true, force: true });
  });
  const start = (user, label, mode = "SINGLE") => timer.start({ ...scope(user), ...selection(label), mode,
    requestId: "lifecycle-start-" + label, activity: "Development", description: "Synthetic lifecycle time" });
  const shared = user => timer.multiTime.startShared(scope(user), { requestId: "lifecycle-shared-start",
    tasks: [selection("SHARED-A"), selection("SHARED-B")], activity: "Development", description: "Synthetic shared clocks" });
  return { state, config, writeConfig, timer, start, shared, read, open };
}
function holdValidation(f, stage) {
  const entered = deferred(), release = deferred();
  f.state.onValidate = async (_ctx, input) => { if (input.stage === stage) { entered.resolve(); await release.promise; } };
  return { entered: entered.promise, release: () => { f.state.onValidate = null; release.resolve(); } };
}

test("isolated shutdown atomically pauses single independent and shared clocks at one observed server cutoff", async t => {
  const f = fixture(t);
  const a = await f.start(USERS[0], "I1", "INDEPENDENT"), b = await f.start(USERS[0], "I2", "INDEPENDENT");
  const c = await f.start(USERS[1], "SINGLE"), d = await f.shared(USERS[2]);
  const bindings = JSON.stringify(f.read("SELECT * FROM support_timer_bindings ORDER BY session_id"));
  const sharedBinding = JSON.stringify(f.read("SELECT * FROM support_multi_time_bindings ORDER BY session_id"));
  f.state.now += 12500;
  const result = f.timer.quiesce({ reason: "SHUTDOWN" });
  assert.equal(result.verified, true, result.errorCode); assert.equal(result.cutoffMs, NOW + 12000);
  assert.deepEqual([...result.pausedSingleIds].sort(), [a.id, b.id, c.id].sort());
  assert.deepEqual(result.pausedSharedIds, [d.id]); assert.equal(result.nativeWrites, 0);
  assert.ok(f.read("SELECT status,active_since_ms,elapsed_ms FROM sessions").every(row =>
    row.status === "paused" && row.active_since_ms === null && row.elapsed_ms === 12000));
  assert.equal(f.read("SELECT elapsed_ms FROM shared_sessions")[0].elapsed_ms, 12000);
  assert.equal(JSON.stringify(f.read("SELECT * FROM support_timer_bindings ORDER BY session_id")), bindings);
  assert.equal(JSON.stringify(f.read("SELECT * FROM support_multi_time_bindings ORDER BY session_id")), sharedBinding);
  assert.equal(f.read("SELECT COUNT(*) AS count FROM support_timer_saves")[0].count, 0);
  assert.equal(f.read("SELECT COUNT(*) AS count FROM support_timer_assignment_fences")[0].count, 0);
  assert.equal(f.state.posted.length, 0);
});
test("cleanup preserves already paused clocks and uncertain native SaveIntent bodies and state", async t => {
  const f = fixture(t), pending = await f.start(USERS[0], "UNCERTAIN");
  f.state.now += 60000; f.state.onPost = async () => { throw new Error("Synthetic lost native response"); };
  await f.timer.stop(scope(USERS[0]), pending.id); f.state.onPost = null;
  const paused = await f.start(USERS[1], "PAUSED"); f.state.now += 10000;
  await f.timer.pause(scope(USERS[1]), paused.id);
  const before = JSON.stringify(f.read("SELECT * FROM support_timer_saves"));
  const clockBefore = JSON.stringify(f.read("SELECT * FROM sessions WHERE id=?", paused.id));
  const uncertainBefore = JSON.stringify(f.read("SELECT * FROM sessions WHERE id=?", pending.id));
  const result = f.timer.quiesce({ reason: "SHUTDOWN" });
  assert.equal(result.verified, true); assert.ok(result.unchangedUnsettledIds.includes(pending.id));
  assert.equal(JSON.stringify(f.read("SELECT * FROM support_timer_saves")), before);
  assert.equal(JSON.stringify(f.read("SELECT * FROM sessions WHERE id=?", paused.id)), clockBefore);
  assert.equal(JSON.stringify(f.read("SELECT * FROM sessions WHERE id=?", pending.id)), uncertainBefore);
  assert.equal(f.state.posted.length, 1);
});
test("expired review still permits cleanup-only pause using actual observed cutoff and recorded lateness", async t => {
  const f = fixture(t); f.config.isolatedDev.expiresAt = new Date(NOW + 5000).toISOString(); f.writeConfig();
  // Reload the reviewed expiry before beginning any work.
  f.timer.close(); const timer = f.open();
  const started = await timer.start({ ...scope(USERS[0]), ...selection("EXPIRY"), requestId: "lifecycle-expiry-start",
    activity: "Development", description: "Synthetic expiry" });
  f.state.now = NOW + 7500;
  await assert.rejects(() => timer.nativeWriter.assertOwnership(scope(USERS[0])), { status: 503 });
  const result = timer.quiesce({ reason: "EXPIRY", deadlineMs: NOW + 5000 });
  assert.equal(result.verified, true, result.errorCode);
  assert.equal(result.observedAtMs, NOW + 7500); assert.equal(result.cutoffMs, NOW + 7000);
  assert.equal(result.latenessMs, 2500);
  assert.equal(f.read("SELECT elapsed_ms,status FROM sessions WHERE id=?", started.id)[0].elapsed_ms, 7000);
  assert.equal(f.state.posted.length, 0);
});
test("quiesce is idempotent and restart retains paused duration without counting offline time", async t => {
  const f = fixture(t), started = await f.start(USERS[0], "RESTART");
  f.state.now += 23000; const first = f.timer.quiesce({ reason: "SHUTDOWN" });
  f.state.now += 60000;
  assert.deepEqual(f.timer.quiesce({ reason: "SHUTDOWN" }), first);
  assert.equal(f.read("SELECT COUNT(*) AS count FROM support_dev_runtime_quiescence")[0].count, 1);
  f.timer.close(); f.state.now += 86400000;
  f.config.isolatedDev.expiresAt = new Date(f.state.now + 3600000).toISOString(); f.writeConfig();
  const reopened = f.open(), status = await reopened.status(scope(USERS[0]));
  assert.equal(status.active.find(row => row.id === started.id).status, "paused");
  assert.equal(status.active.find(row => row.id === started.id).elapsedSeconds, 23);
  assert.equal(f.state.posted.length, 0);
});
test("clock reversal closes admission and preserves evidence until a real valid cutoff is observed", async t => {
  const f = fixture(t), started = await f.start(USERS[0], "BACKWARDS");
  const before = JSON.stringify(f.read("SELECT * FROM sessions WHERE id=?", started.id));
  f.state.now = NOW - 1000;
  const result = f.timer.quiesce({ reason: "SHUTDOWN" });
  assert.equal(result.verified, false); assert.equal(result.admissionClosed, true);
  assert.equal(result.errorCode, "ISOLATED_DEV_CLOCK_UNREVIEWED");
  assert.equal(JSON.stringify(f.read("SELECT * FROM sessions WHERE id=?", started.id)), before);
  await assert.rejects(() => f.start(USERS[1], "DENIED"), { code: "ISOLATED_DEV_QUIESCING" });
  f.state.now = NOW + 2000;
  assert.equal(f.timer.quiesce({ reason: "SHUTDOWN" }).verified, true);
  assert.equal(f.state.posted.length, 0);
});
test("JSON cleanup claims cannot pause clocks without the real private ownership capability", async t => {
  const f = fixture(t), started = await f.start(USERS[0], "FORGED");
  const db = new DatabaseSync(f.config.ledgerPath, { readOnly: true });
  try {
    const fake = createSupportDevLifecycle({ store: { db, now: () => f.state.now },
      ownership: { identity: f.timer.configurationIdentity, assertCleanup: () => ({
        verified: true, exclusive: true, ownershipMode: "ISOLATED_DEV", purpose: "PAUSE_ONLY",
        erpSite: SITE, ledgerId: f.config.ledgerId, writerId: f.config.writerId,
      }) }, config: f.config });
    const result = fake.quiesce({ reason: "SHUTDOWN" });
    assert.equal(result.verified, false); assert.equal(result.errorCode, "ISOLATED_DEV_CLEANUP_UNVERIFIED");
    assert.equal(f.read("SELECT status FROM sessions WHERE id=?", started.id)[0].status, "running");
  } finally { db.close(); }
});
test("a Start validated before quiesce cannot create a clock afterwards", async t => {
  const f = fixture(t), hold = holdValidation(f, "start");
  const pending = f.start(USERS[0], "LATE-START"); await hold.entered;
  assert.equal(f.timer.quiesce({ reason: "SHUTDOWN" }).verified, true);
  hold.release();
  await assert.rejects(() => pending, { code: "ISOLATED_DEV_QUIESCING" });
  assert.equal(f.read("SELECT COUNT(*) AS count FROM sessions")[0].count, 0);
});
test("a Resume validated before quiesce cannot reopen a paused clock afterwards", async t => {
  const f = fixture(t), started = await f.start(USERS[0], "LATE-RESUME");
  f.state.now += 10000; await f.timer.pause(scope(USERS[0]), started.id);
  const hold = holdValidation(f, "resume"), pending = f.timer.resume(scope(USERS[0]), started.id);
  await hold.entered; assert.equal(f.timer.quiesce({ reason: "SHUTDOWN" }).verified, true); hold.release();
  await assert.rejects(() => pending, { code: "ISOLATED_DEV_QUIESCING" });
  const row = f.read("SELECT status,elapsed_ms FROM sessions WHERE id=?", started.id)[0];
  assert.equal(row.status, "paused"); assert.equal(row.elapsed_ms, 10000);
});
test("shared Start awaiting task validation cannot commit after quiesce", async t => {
  const f = fixture(t), hold = holdValidation(f, "start"), pending = f.shared(USERS[2]);
  await hold.entered; assert.equal(f.timer.quiesce({ reason: "SHUTDOWN" }).verified, true); hold.release();
  await assert.rejects(() => pending, { code: "ISOLATED_DEV_QUIESCING" });
  assert.equal(f.read("SELECT COUNT(*) AS count FROM shared_sessions")[0].count, 0);
});
test("manual intake survives while its final intent creation is blocked by quiesce", async t => {
  const f = fixture(t), entered = deferred(), released = deferred();
  f.state.onOverlaps = async () => { entered.resolve(); await released.promise; };
  const pending = f.timer.multiTime.manual(scope(USERS[0]), { requestId: "lifecycle-manual-race",
    tasks: [selection("MANUAL")], activity: "Development", description: "Synthetic manual race",
    minutes: 5, endedAt: new Date(NOW - 60000).toISOString() });
  await entered.promise; assert.equal(f.timer.quiesce({ reason: "SHUTDOWN" }).verified, true); released.resolve();
  await assert.rejects(() => pending, { code: "ISOLATED_DEV_QUIESCING" });
  assert.equal(f.read("SELECT COUNT(*) AS count FROM support_manual_intakes")[0].count, 1);
  assert.equal(f.read("SELECT COUNT(*) AS count FROM support_timer_saves")[0].count, 0);
  assert.equal(f.state.posted.length, 0);
});
test("native dispatch admission closes inside the final claim, preserving a PENDING intent without POST", async t => {
  const f = fixture(t), started = await f.start(USERS[0], "LATE-DISPATCH");
  f.state.now += 60000; const hold = holdValidation(f, "identity");
  const pending = f.timer.stop(scope(USERS[0]), started.id); await hold.entered;
  const before = JSON.stringify(f.read("SELECT * FROM support_timer_saves"));
  assert.equal(f.timer.quiesce({ reason: "SHUTDOWN" }).verified, true);
  assert.equal(JSON.stringify(f.read("SELECT * FROM support_timer_saves")), before);
  hold.release(); await assert.rejects(() => pending, { code: "ISOLATED_DEV_QUIESCING" });
  assert.equal(f.read("SELECT state FROM support_timer_saves")[0].state, "PENDING");
  assert.equal(f.state.posted.length, 0);
});
test("already dispatched replies may drain exact readback after quiesce without another POST", async t => {
  const f = fixture(t), started = await f.start(USERS[0], "DISPATCHED");
  f.state.now += 60000;
  const entered = deferred(), released = deferred();
  f.state.onPost = async () => { entered.resolve(); await released.promise; };
  const pending = f.timer.stop(scope(USERS[0]), started.id); await entered.promise;
  const before = JSON.stringify(f.read("SELECT * FROM support_timer_saves"));
  assert.equal(f.read("SELECT state FROM support_timer_saves")[0].state, "DISPATCHED");
  const result = f.timer.quiesce({ reason: "SHUTDOWN" });
  assert.equal(result.verified, true); assert.equal(result.nativeWrites, 0);
  assert.equal(JSON.stringify(f.read("SELECT * FROM support_timer_saves")), before);
  released.resolve(); assert.equal((await pending).verified, true);
  assert.equal(f.state.posted.length, 1);
  assert.equal(f.read("SELECT state FROM support_timer_saves")[0].state, "VERIFIED");
});
test("factory close itself pauses active owned clocks before releasing the OS writer lock", async t => {
  const f = fixture(t), started = await f.start(USERS[0], "DIRECT-CLOSE");
  f.state.now += 9000; f.timer.close();
  const row = f.read("SELECT status,active_since_ms,elapsed_ms FROM sessions WHERE id=?", started.id)[0];
  assert.equal(row.status, "paused"); assert.equal(row.active_since_ms, null); assert.equal(row.elapsed_ms, 9000);
  assert.equal(f.open().available, true);
  assert.equal(f.state.posted.length, 0);
});

test("native adapter validation delayed across quiesce cannot issue a late POST", async t => {
  const f = fixture(t), started = await f.start(USERS[0], "ADAPTER-LATE-DISPATCH");
  f.state.now += 60000;
  const entered = deferred(), released = deferred();
  f.state.onBeforeDispatch = async () => { entered.resolve(); await released.promise; };
  const pending = f.timer.stop(scope(USERS[0]), started.id); await entered.promise;
  const before = f.read("SELECT body_json,body_hash,segments_json,native_schema_json FROM support_timer_saves")[0];
  assert.equal(f.read("SELECT state FROM support_timer_saves")[0].state, "DISPATCHED");
  assert.equal(f.timer.quiesce({ reason: "SHUTDOWN" }).verified, true);
  released.resolve();
  const result = await pending;
  assert.equal(result.verified, false);
  assert.equal(f.state.posted.length, 0);
  assert.equal(f.read("SELECT state FROM support_timer_saves")[0].state, "UNCERTAIN");
  assert.deepEqual(f.read("SELECT body_json,body_hash,segments_json,native_schema_json FROM support_timer_saves")[0], before);
});
