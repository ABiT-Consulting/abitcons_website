import test from "node:test";
import assert from "node:assert/strict";
import { createSupportDevRuntimeLifecycle } from "../server/support-dev-runtime-lifecycle.js";
function fixture({ mode="NATIVE_DEV", proof={verified:true,admissionClosed:true,nativeWrites:0}, closeError=null }={}) {
  let current=1000, callback, count=0;
  let statusProof={verified:true,complete:true,zeroWork:true,pendingRequests:0,activeFences:0};
  const events=[], scheduled=new Map();
  const timers={
    setTimeout(fn,ms){const id=++count;scheduled.set(id,{fn,ms,interval:false});return id;},
    clearTimeout(id){scheduled.delete(id);},
    setInterval(fn,ms){const id=++count;scheduled.set(id,{fn,ms,interval:true});return id;},
    clearInterval(id){scheduled.delete(id);}
  };
  const runtime={publicIdentity:{mode},expiresAtMs:5000};
  const controller=createSupportDevRuntimeLifecycle({runtime,now:()=>current,timers,
    service:{quiesceRuntime:(reason,deadline)=>{events.push(["quiesce",reason,deadline]);return proof;},
      taskStatusReadiness(){events.push(["status-readiness"]);return typeof statusProof==="function"?statusProof():statusProof;}},
    server:{close(fn){events.push(["stop-http"]);callback=fn;},closeIdleConnections(){events.push(["idle-close"]);},
      closeAllConnections(){events.push(["connections-close"]);callback();}},
    closeStores(){events.push(["stores-close"]);if(closeError)throw closeError;},
    onClosed(value){events.push(["exit",value]);},onBlocked(value){events.push(["blocked",value]);}
  });
  return {controller,events,scheduled,setStatusProof:value=>{statusProof=value;},clock:value=>{current=value;},httpClosed:()=>callback(),
    fire(ms){const entry=[...scheduled].find(([,x])=>x.ms===ms&&!x.interval);assert.ok(entry);scheduled.delete(entry[0]);entry[1].fn();}};
}
test("W16 expiry closes admission and quiesces at the actual deadline before store release",()=>{
  const f=fixture();f.controller.start();assert.equal(f.controller.beginRequest(),true);
  f.clock(5200);f.fire(4000);
  assert.deepEqual(f.events[0],["quiesce","EXPIRY",5000]);
  assert.equal(f.controller.beginRequest(),false);f.httpClosed();
  assert.equal(f.events.some(x=>x[0]==="stores-close"),false);
  f.controller.endRequest();
  assert.deepEqual(f.events.slice(-2).map(x=>x[0]),["stores-close","exit"]);
});
test("W16 connection drain never closes the writer beneath an already-dispatched asynchronous handler",()=>{
  const f=fixture();f.controller.beginRequest();
  f.controller.stop("SHUTDOWN");f.fire(5000);
  assert.equal(f.events.some(x=>x[0]==="stores-close"),false);
  assert.deepEqual(f.events[0],["quiesce","SHUTDOWN",undefined]);
  f.controller.endRequest();assert.equal(f.events.filter(x=>x[0]==="stores-close").length,1);
  f.controller.stop("EXPIRY");assert.equal(f.events.filter(x=>x[0]==="quiesce").length,1);
});
test("W16 failed native cleanup retains the real handles and never reports successful exit",()=>{
  const f=fixture({proof:{verified:false,admissionClosed:true,nativeWrites:0,errorCode:"ISOLATED_DEV_CLOCK_UNREVIEWED"}});
  f.controller.beginRequest();f.controller.stop("EXPIRY");f.httpClosed();f.controller.endRequest();
  assert.equal(f.controller.beginRequest(),false);
  assert.equal(f.events.some(x=>x[0]==="stores-close"||x[0]==="exit"),false);
  assert.equal([...f.scheduled.values()].some(x=>x.interval),true);
  assert.equal(f.controller.receipt.evidencePreserved,true);
});
test("W16 unexpected store close failure cannot produce a clean exit or drop evidence",()=>{
  const f=fixture({closeError:Object.assign(Error("cleanup"),{code:"ISOLATED_DEV_CLEANUP_FAILED"})});
  f.controller.stop();f.httpClosed();
  assert.equal(f.events.some(x=>x[0]==="exit"),false);
  assert.equal(f.controller.receipt.verified,false);
});
test("W16 preview shutdown never invokes a native timer or creates a fencing claim",()=>{
  const f=fixture({mode:"READ_ONLY_PREVIEW"});f.controller.stop();f.httpClosed();
  assert.equal(f.events.some(x=>x[0]==="quiesce"),false);
  assert.equal(f.controller.receipt.previewOnly,true);
  assert.equal(f.controller.receipt.available,false);
  assert.equal(f.controller.receipt.nativeAcceptance,false);
  assert.equal(f.controller.receipt.previousWriterFenced,undefined);
});
test("W16 a request arriving after expiry triggers cleanup even before the scheduled callback runs",()=>{
  const f=fixture();f.controller.start();f.clock(6000);
  assert.equal(f.controller.beginRequest(),false);
  assert.deepEqual(f.events[0],["quiesce","EXPIRY",5000]);
  f.httpClosed();assert.equal(f.events.filter(x=>x[0]==="exit").length,1);
});

test("Task status readiness is checked only after in-flight handlers settle, preserving a frozen timer receipt",()=>{
  const timerProof=Object.freeze({verified:true,admissionClosed:true,nativeWrites:0});
  const f=fixture({proof:timerProof});f.controller.beginRequest();
  f.setStatusProof({verified:true,complete:true,zeroWork:false,pendingRequests:1,activeFences:1});
  const receipt=f.controller.stop();f.httpClosed();
  assert.equal(f.events.filter(x=>x[0]==="status-readiness").length,0);
  f.setStatusProof({verified:true,complete:true,zeroWork:true,pendingRequests:0,activeFences:0});
  f.controller.endRequest();
  assert.equal(f.events.filter(x=>x[0]==="stores-close").length,1);
  assert.strictEqual(f.controller.receipt,receipt);
  assert.deepEqual(receipt.taskStatusReadiness,{verified:true,complete:true,zeroWork:true,pendingRequests:0,activeFences:0});
  assert.equal(Object.hasOwn(timerProof,"taskStatusReadiness"),false);
});
test("every pending Task status phase and any orphan fence prevent release of the authoritative handles",()=>{
  for(const state of ["PREPARING","DISPATCHING","PENDING"])for(const [pendingRequests,activeFences]of [[1,1],[1,0],[0,1]]){
    const f=fixture();f.setStatusProof({verified:true,complete:true,zeroWork:false,pendingRequests,activeFences});
    f.controller.stop();f.httpClosed();
    assert.equal(f.events.some(x=>x[0]==="stores-close"||x[0]==="exit"),false,state);
    assert.equal(f.controller.receipt.errorCode,"TASK_STATUS_PENDING_AT_SHUTDOWN");
    assert.equal(f.controller.receipt.evidencePreserved,true);
    assert.equal([...f.scheduled.values()].some(x=>x.interval),true);
    assert.deepEqual(f.controller.receipt.taskStatusReadiness,{verified:true,complete:true,zeroWork:false,pendingRequests,activeFences});
  }
});
test("unavailable, asynchronous or malformed status readiness cannot become a clean shutdown",async()=>{
  const good={verified:true,complete:true,zeroWork:true,pendingRequests:0,activeFences:0};
  for(const proof of [null,Promise.resolve(good),Promise.reject(Error("Synthetic rejected asynchronous readiness")),{...good,verified:false},{...good,complete:false},
    {...good,pendingRequests:-1},{...good,pendingRequests:0.5},{...good,activeFences:"0"},{...good,activeFences:NaN}]){
    const f=fixture();f.setStatusProof(proof);f.controller.stop();f.httpClosed();
    assert.equal(f.controller.receipt.errorCode,"TASK_STATUS_QUIESCENCE_UNVERIFIED");
    assert.equal(f.events.some(x=>x[0]==="stores-close"||x[0]==="exit"),false);
  }
  const f=fixture();f.setStatusProof(()=>{throw Object.assign(Error("synthetic unavailable workflow store"),{code:"TASK_STATUS_STORE_UNAVAILABLE"});});
  f.controller.stop();f.httpClosed();
  assert.equal(f.controller.receipt.errorCode,"TASK_STATUS_STORE_UNAVAILABLE");
  assert.equal(f.events.some(x=>x[0]==="stores-close"),false);
  await new Promise(resolve=>setImmediate(resolve));
});
