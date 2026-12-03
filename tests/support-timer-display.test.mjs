import test from "node:test";
import assert from "node:assert/strict";
import { createSupportTimerDisplayClock, formatSupportTimerSeconds } from "../src/support-timer-display.js";
const running = { id: "SINGLE-1", mode: "SINGLE", status: "running", verified: true, elapsedSeconds: 60,
  serverNow: "2026-12-03T12:00:00.000Z", saveState: "NOT_REQUESTED" };
function fixture() {
  let milliseconds = 1000, callback, nextHandle = 0, paints = [], cancelled = [];
  const clock = createSupportTimerDisplayClock({ now: () => milliseconds,
    schedule: value => { callback = value; return ++nextHandle; }, cancel: value => cancelled.push(value),
    paint: values => paints.push(new Map(values)) });
  return { clock, advance: value => { milliseconds += value; callback?.(); },
    last: () => paints.at(-1), cancelled, paints };
}
test("live display advances monotonically from verified snapshots without mutating authoritative seconds", () => {
  const f = fixture(), rows = [structuredClone(running), { ...running, id: "SHARED-1", mode: "SHARED", elapsedSeconds: 120 },
    { ...running, id: "MANUAL-1", mode: "MANUAL", elapsedSeconds: 180 }, { ...running, id: "PAUSED-1", status: "paused", elapsedSeconds: 240 }];
  const original = structuredClone(rows);
  f.clock.sync({ identity: "staff-session", enabled: true, rows }); f.advance(2500);
  assert.equal(f.last().get("SINGLE:SINGLE-1"), 62);
  assert.equal(f.last().get("SHARED:SHARED-1"), 122);
  assert.equal(f.last().get("MANUAL:MANUAL-1"), 180);
  assert.equal(f.last().get("SINGLE:PAUSED-1"), 240);
  assert.deepEqual(rows, original);
  f.clock.sync({ identity: "staff-session", enabled: true, rows }); f.advance(1000);
  assert.equal(f.last().get("SINGLE:SINGLE-1"), 63, "unrelated render must not reset the anchor");
});
test("server pause/refetch and route or account cleanup replace visual estimates with authoritative snapshots", () => {
  const f = fixture();
  f.clock.sync({ identity: "first-session", enabled: true, rows: [running] }); f.advance(5000);
  assert.equal(f.last().get("SINGLE:SINGLE-1"), 65);
  f.clock.sync({ identity: "first-session", enabled: true, rows: [{ ...running, status: "paused", elapsedSeconds: 64, serverNow: "later" }] });
  f.advance(5000); assert.equal(f.last().get("SINGLE:SINGLE-1"), 64);
  assert.ok(f.cancelled.length);
  f.clock.sync({ identity: "other-session", enabled: true, rows: [{ ...running, id: "OTHER", elapsedSeconds: 0 }] });
  assert.equal(f.last().has("SINGLE:SINGLE-1"), false);
  f.clock.sync({ identity: "other-session", enabled: false, rows: [running] });
  f.clock.tick(); assert.equal(f.last().size, 0);
  assert.equal(formatSupportTimerSeconds(3661), "1h 1m 1s");
});
test("unverified, negative or unavailable timer snapshots never gain elapsed time", () => {
  const f = fixture();
  f.clock.sync({ identity: "staff-session", enabled: true, rows: [{ ...running, verified: false },
    { ...running, id: "INVALID", elapsedSeconds: -1 }] });
  f.advance(30000); f.clock.tick();
  assert.equal(f.last().get("SINGLE:SINGLE-1"), 60);
  assert.equal(f.last().has("SINGLE:INVALID"), false);
  f.clock.stop(); f.clock.tick(); assert.equal(f.last().size, 0);
});
