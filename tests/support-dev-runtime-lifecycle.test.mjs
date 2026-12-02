import test from "node:test";
import assert from "node:assert/strict";
import { createSupportDevRuntimeLifecycle } from "../server/support-dev-runtime-lifecycle.js";
function fixture({ mode="NATIVE_DEV", proof={verified:true,admissionClosed:true,nativeWrites:0}, closeError=null }={}) {
  let current=1000, callback, count=0; const events=[], scheduled=new Map();
  const timers={
    setTimeout(fn,ms){const id=++count;scheduled.set(id,{fn,ms,interval:false});return id;},
    clearTimeout(id){scheduled.delete(id);},
    setInterval(fn,ms){const id=++count;scheduled.set(id,{fn,ms,interval:true});return id;},
    clearInterval(id){scheduled.delete(id);}
  };
  const runtime={publicIdentity:{mode},expiresAtMs:5000};
  const controller=createSupportDevRuntimeLifecycle({runtime,now:()=>current,timers,
    service:{quiesceRuntime:(reason,deadline)=>{events.push(["quiesce",reason,deadline]);return proof;}},
    server:{close(fn){events.push(["stop-http"]);callback=fn;},closeIdleConnections(){events.push(["idle-close"]);},
      closeAllConnections(){events.push(["connections-close"]);callback();}},
    closeStores(){events.push(["stores-close"]);if(closeError)throw closeError;},
    onClosed(value){events.push(["exit",value]);},onBlocked(value){events.push(["blocked",value]);}
  });
  return {controller,events,scheduled,clock:value=>{current=value;},httpClosed:()=>callback(),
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
