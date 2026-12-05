import test from "node:test";
import assert from "node:assert/strict";
import { isSupportStoppedUnitState, supportProductionProcessIdentityStopped } from "../server/support-production-ledger.js";

test("an installed inactive masked writer is fenced while a missing or active unit never is", () => {
  for (const loadState of ["loaded", "masked"]) {
    assert.equal(isSupportStoppedUnitState({ loadState, activeState: "inactive" }), true);
    assert.equal(isSupportStoppedUnitState({ loadState, activeState: "failed" }), true);
    for (const activeState of ["active", "activating", "deactivating", "reloading", "unknown", undefined]) {
      assert.equal(isSupportStoppedUnitState({ loadState, activeState }), false);
    }
  }
  for (const loadState of ["not-found", "error", "bad-setting", undefined]) {
    assert.equal(isSupportStoppedUnitState({ loadState, activeState: "inactive" }), false);
  }
});

test("recorded boot/start identity prevents PID reuse false positives without accepting the original writer", () => {
  const boot="12345678-1234-1234-1234-123456789abc",identity={pid:1234,startTicks:"99123",bootId:boot};
  const stat=ticks=>"1234 (node process) "+["S",...Array(18).fill("0"),ticks,"0"].join(" ");
  const read=(currentBoot=boot,currentStat=stat("99123"))=>path=>
    path==="/proc/sys/kernel/random/boot_id"?currentBoot:currentStat;
  assert.equal(supportProductionProcessIdentityStopped(identity,{read:read()}),false);
  assert.equal(supportProductionProcessIdentityStopped(identity,{read:read(boot,stat("100001"))}),true);
  assert.equal(supportProductionProcessIdentityStopped(identity,{read:read("22345678-1234-1234-1234-123456789abc")}),true);
  assert.equal(supportProductionProcessIdentityStopped(identity,{read:path=>{
    if(path==="/proc/sys/kernel/random/boot_id")return boot;
    throw Object.assign(Error("gone"),{code:"ENOENT"});
  }}),true);
  for(const code of ["EACCES","EPERM","EIO"])assert.equal(supportProductionProcessIdentityStopped(identity,{read:()=>{throw Object.assign(Error("unknown"),{code});}}),false);
  assert.equal(supportProductionProcessIdentityStopped(identity,{read:read(boot,"invalid process stat")}),false);
  assert.equal(supportProductionProcessIdentityStopped({...identity,startTicks:"bad"},{read:read()}),false);
});
