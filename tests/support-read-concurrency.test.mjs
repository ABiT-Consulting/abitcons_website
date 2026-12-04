import test from "node:test";
import assert from "node:assert/strict";
import { mapSupportReads } from "../server/support-read-concurrency.js";
const tick = () => new Promise(resolve => setImmediate(resolve));
test("bounded ERP reads run concurrently, retain input order and never exceed their cap", async () => {
  const starts = [], releases = new Map(); let active = 0, peak = 0;
  const pending = mapSupportReads([0,1,2,3,4,5], async value => {
    starts.push(value); peak = Math.max(peak, ++active);
    await new Promise(resolve => releases.set(value, resolve));
    active--; return "read-" + value;
  }, 3);
  await tick(); assert.deepEqual(starts, [0,1,2]);
  releases.get(2)(); await tick(); assert.deepEqual(starts, [0,1,2,3]);
  releases.get(0)(); releases.get(1)(); await tick();
  for (const value of [3,4,5]) releases.get(value)();
  assert.deepEqual(await pending, ["read-0","read-1","read-2","read-3","read-4","read-5"]);
  assert.equal(peak, 3); assert.equal(active, 0);
});
test("a failed ERP read drains active work, stops queued work and rejects without partial results", async () => {
  const started = []; let release, drained = false, settled = false;
  const error = Object.assign(new Error("upstream unavailable"), { status: 503 });
  const pending = mapSupportReads([0,1,2,3,4], async value => {
    started.push(value);
    if (value === 0) { await new Promise(resolve => { release = resolve; }); drained = true; return value; }
    throw error;
  }, 2);
  pending.then(() => { settled = true; }, () => { settled = true; });
  await tick(); assert.deepEqual(started, [0,1]); assert.equal(settled, false);
  release(); await assert.rejects(pending, value => value === error);
  assert.equal(drained, true); assert.deepEqual(started, [0,1]);
});
test("empty ERP batches perform no reads and invalid concurrency is rejected", async () => {
  assert.deepEqual(await mapSupportReads([], () => { throw new Error("must not run"); }), []);
  for (const value of [0,9,1.5]) await assert.rejects(mapSupportReads([1], async x => x, value), TypeError);
});
