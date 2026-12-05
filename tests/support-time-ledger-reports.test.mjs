import test from "node:test";
import assert from "node:assert/strict";
import { TimeSessionStore } from "../server/vendor/devpulse/time-session-store.mjs";
import { createSupportDevPulseTimer } from "../server/support-devpulse-timer.js";
import { createSupportMultiTime } from "../server/support-multi-time.js";
import { createSupportTimeLedgerReports } from "../server/support-time-ledger-reports.js";
const SITE="https://erp.fixture.test",USER="engineer@example.test",CTX={erpSite:SITE,erpUser:USER};
const START=Date.UTC(2026,11,2,5),range={userIds:[USER],startMs:Date.UTC(2026,11,1,20),endMs:Date.UTC(2026,11,2,20)};
const userIdentity={version:1,revision:"ledger-identity-fixture",doctype:"Timesheet",userField:"user",userFieldType:"Link",
  userOptions:"User",userReadOnly:true,employeeField:"employee",employeeFieldType:"Link",employeeOptions:"Employee",
  employeeRequired:false,companyField:"company",companyFieldType:"Link",companyOptions:"Company"};
function fixture(t,{employeeFree=false}={}) {
  let now=START;
  const state={fail:false,allowed:true,docs:new Map()};
  const store=new TimeSessionStore(":memory:",{now:()=>now});t.after(()=>store.db.close());
  const validate=async(scope,meta)=>({verified:true,erpSite:SITE,erpUser:scope.erpUser,approved:true,taskStatus:"Working",
    taskId:meta.taskId,projectId:meta.projectId,company:"Fixture Company",
    employee:employeeFree?null:{name:"EMP-1",user_id:scope.erpUser,company:"Fixture Company"},
    ...(employeeFree?{employeeLookup:{verified:true,complete:true,matches:[]}}:{}),
    assignment:{name:"TODO-"+meta.taskId,reference_type:"Task",reference_name:meta.taskId,allocated_to:scope.erpUser,status:"Open"},
    application:{applicationId:meta.applicationId,name:"Frozen application",code:"APP",category:"WEB",revision:1}});
  const providers={validate,
    assertWriter:async()=>({verified:true,exclusive:true,previousWriterFenced:true,erpSite:SITE,ledgerId:"ledger-fixture",writerId:"support-v2"}),
    readNativeTimeSchema:async()=>({verified:true,reviewed:true,erpSite:SITE,timeZone:"America/Adak",hoursPrecision:3,revision:"schema-v1",
      ...(employeeFree?{identity:userIdentity}:{})}),
    listActivities:async()=>({complete:true,activities:[{name:"Development"}]}),
    createTimesheet:async(_scope,body)=>{
      const name="TS-"+(state.docs.size+1);
      state.docs.set(name,{...structuredClone(body),name,time_logs:body.time_logs.map((line,index)=>({...line,name:"DETAIL-"+index}))});
      if(state.fail)throw new Error("Lost native acknowledgement");
      return{name};
    },
    readTimesheet:async(_scope,id)=>structuredClone(state.docs.get(id)),
  };
  const timer=createSupportDevPulseTimer({erpSite:SITE,store,providers,writerConfigured:true,ledgerId:"ledger-fixture"});
  const authorize=async scope=>({verified:state.allowed,erpSite:SITE,erpUser:scope.erpUser,isAdmin:false,allowedUsers:[USER]});
  const ledger=createSupportTimeLedgerReports({erpSite:SITE,store,nativeWriter:timer.nativeWriter,authorize});
  const input={...CTX,requestId:"ledger-start-0001",taskId:"TASK-1",projectId:"PROJECT-1",applicationId:"APP-1",activity:"Development",description:"Measured work"};
  return{store,timer,ledger,state,input,validate,advance:ms=>now+=ms};
}
test("W12 ledger projects frozen pending seconds and application without parsing description as authority",async t=>{
  const f=fixture(t);const timer=await f.timer.start(f.input);f.advance(61000);f.state.fail=true;await f.timer.stop(CTX,timer.id);
  const result=await f.ledger.readPending(CTX,range);
  assert.equal(result.complete,true);assert.equal(result.entries.length,1);
  assert.equal(result.entries[0].seconds,61);assert.equal(result.entries[0].state,"NEEDS_REVIEW");
  assert.equal(result.entries[0].application.name,"Frozen application");
  assert.deepEqual(result.entries[0].intervals,[{fromMs:START,toMs:START+61000}]);
});
test("W12 ledger attribution validates whole native Draft and Submitted while preserving writer state",async t=>{
  const f=fixture(t);const timer=await f.timer.start(f.input);f.advance(61000);await f.timer.stop(CTX,timer.id);
  const before=f.store.db.prepare("SELECT * FROM support_timer_saves").get();
  const sheet=structuredClone(f.state.docs.get("TS-1"));
  for(const status of [0,1]){
    sheet.docstatus=status;
    const proof=await f.ledger.resolveAttribution(CTX,{sheet,line:sheet.time_logs[0]});
    assert.equal(proof.verified,true);assert.equal(proof.nativeDocstatus,status);assert.equal(proof.seconds,61);
    assert.equal(proof.application.id,"APP-1");assert.equal(proof.documentVerified,true);
  }
  assert.deepEqual(f.store.db.prepare("SELECT * FROM support_timer_saves").get(),before);
  assert.deepEqual((await f.ledger.readPending(CTX,range)).entries,[]);
});
test("W12 ledger rejects forged text, altered seconds and extra native rows as historical app proof",async t=>{
  const f=fixture(t);const timer=await f.timer.start(f.input);f.advance(61000);await f.timer.stop(CTX,timer.id);
  for(const mutate of [
    sheet=>{sheet.time_logs[0].description+=" forged";},
    sheet=>{sheet.time_logs[0].to_time="2026-12-01 19:02:00";},
    sheet=>{sheet.time_logs.push({...sheet.time_logs[0],name:"EXTRA"});},
    sheet=>{sheet.employee="OTHER";},
  ]){const sheet=structuredClone(f.state.docs.get("TS-1"));mutate(sheet);assert.equal(await f.ledger.resolveAttribution(CTX,{sheet,line:sheet.time_logs[0]}),null);}
});
test("W12 lost native acknowledgement can be correlated read-only but conflicting native IDs are rejected",async t=>{
  const f=fixture(t);const timer=await f.timer.start(f.input);f.advance(61000);f.state.fail=true;await f.timer.stop(CTX,timer.id);
  const sheet=structuredClone(f.state.docs.get("TS-1"));
  const proof=await f.ledger.resolveAttribution(CTX,{sheet,line:sheet.time_logs[0]});
  assert.equal(proof.intentId,timer.id);assert.equal(proof.documentVerified,true);
  assert.equal(f.store.db.prepare("SELECT state FROM support_timer_saves").get().state,"UNCERTAIN");
  const other={...structuredClone(sheet),name:"TS-DUPLICATE"};
  await assert.rejects(()=>f.ledger.resolveAttribution(CTX,{sheet:other,line:other.time_logs[0]}),{status:503});
});
test("W12 unvalidated manual intake stays separate and adds no native or pending seconds",async t=>{
  const f=fixture(t);
  f.store.db.exec("CREATE TABLE support_manual_intakes(erp_site TEXT,erp_user TEXT,request_id TEXT,payload_json TEXT,error_code TEXT,state TEXT)");
  f.store.db.prepare("INSERT INTO support_manual_intakes VALUES(?,?,?,?,?,?)").run(SITE,USER,"manual-intake-1",
    JSON.stringify({fromMs:START,toMs:START+60000,minutes:1}),"HISTORICAL_ASSIGNMENT_UNVERIFIED","BLOCKED");
  const result=await f.ledger.readPending(CTX,range);
  assert.deepEqual(result.entries,[]);assert.equal(result.exceptions.length,1);
  assert.equal(result.exceptions[0].validated,false);assert.equal(result.exceptions[0].reportedSeconds,60);
});
test("W12 unmatched stopped legacy time is explicit incomplete instead of false zero",async t=>{
  const f=fixture(t);
  const legacy=f.store.start({user:USER,task:"LEGACY",project:"OLD",activity:"Development"}).session;
  f.advance(60000);f.store.beginStop(legacy.id,USER);f.store.needsReview(legacy.id,USER);
  await assert.rejects(()=>f.ledger.readPending(CTX,range),{status:503,complete:false});
});
test("W12 shared allocation reader uses frozen native slices and the same writer",async t=>{
  const f=fixture(t);
  const multi=createSupportMultiTime({erpSite:SITE,store:f.store,timer:f.timer,providers:{validate:f.validate}});
  const session=await multi.startShared(CTX,{requestId:"shared-report-0001",tasks:[
    {taskId:"TASK-1",projectId:"PROJECT-1",applicationId:"APP-1"},
    {taskId:"TASK-2",projectId:"PROJECT-1",applicationId:"APP-2"},
  ],activity:"Development",description:"Shared work"});
  f.advance(3601000);f.state.fail=true;
  await multi.stopShared(CTX,session.id);
  const report=await f.ledger.readPending(CTX,range);
  assert.equal(report.entries.length,2);assert.equal(report.entries.reduce((sum,row)=>sum+row.seconds,0),3601);
  assert.deepEqual(report.entries.map(row=>row.seconds),[1801,1800]);
  assert.equal(new Set(report.entries.map(row=>row.intentId)).size,1);
});
test("W12 ledger source and current identity boundaries fail closed",async t=>{
  const f=fixture(t);
  assert.throws(()=>createSupportTimeLedgerReports({erpSite:SITE,store:{db:{}},nativeWriter:f.timer.nativeWriter,authorize:async()=>({})}));
  await assert.rejects(()=>f.ledger.readPending({...CTX,erpUser:"other@example.test"},{...range,userIds:["other@example.test"]}),{status:403});
  f.state.allowed=false;await assert.rejects(()=>f.ledger.readPending(CTX,range),{status:403});
});

test("W12 manual lost acknowledgement resolves the exact manual-prefixed correlation without changing writer state",async t=>{
  const f=fixture(t);f.state.fail=true;
  const multi=createSupportMultiTime({erpSite:SITE,store:f.store,timer:f.timer,providers:{
    historicalAssignmentsAvailable:true,
    validate:async(scope,meta)=>({...await f.validate(scope,meta),historicalAssignment:{
      verified:true,complete:true,taskId:meta.taskId,erpUser:scope.erpUser,
      intervals:[{fromMs:START-86400000,toMs:null,sourceId:"HISTORICAL-TODO-1"}]}}),
    readOverlaps:async()=>({complete:true,erpSite:SITE,erpUser:USER,intervals:[]}),
  }});
  const result=await multi.manual(CTX,{requestId:"manual-report-lost-0001",tasks:[
    {taskId:"TASK-1",projectId:"PROJECT-1",applicationId:"APP-1"}],
    activity:"Development",description:"Reviewed historical manual work",minutes:1,endedAt:new Date(START).toISOString()});
  assert.match(result.id,/^manual:[a-f0-9]{64}$/);assert.equal(result.verified,false);
  const sheet=structuredClone(f.state.docs.get("TS-1"));
  const proof=await f.ledger.resolveAttribution(CTX,{sheet,line:sheet.time_logs[0]});
  assert.equal(proof.verified,true);assert.equal(proof.intentId,result.id);assert.equal(proof.seconds,60);
  assert.equal(f.store.db.prepare("SELECT state FROM support_timer_saves WHERE session_id=?").get(result.id).state,"UNCERTAIN");
});


test("W12 Employee-free ledger attribution preserves the frozen exact native User",async t=>{
  const f=fixture(t,{employeeFree:true}),timer=await f.timer.start(f.input);
  f.advance(61000);await f.timer.stop(CTX,timer.id);
  const before=f.store.db.prepare("SELECT * FROM support_timer_saves").get();
  const body=JSON.parse(before.body_json);assert.equal(body.user,USER);assert.equal(body.employee||null,null);
  const sheet=structuredClone(f.state.docs.get("TS-1"));
  const proof=await f.ledger.resolveAttribution(CTX,{sheet,line:sheet.time_logs[0]});
  assert.equal(proof.verified,true);assert.equal(proof.erpUser,USER);assert.equal(proof.seconds,61);
  assert.deepEqual(f.store.db.prepare("SELECT * FROM support_timer_saves").get(),before);
  for(const altered of [{...structuredClone(sheet),user:"foreign@example.test"},{...structuredClone(sheet),user:null}]) {
    assert.equal(await f.ledger.resolveAttribution(CTX,{sheet:altered,line:altered.time_logs[0]}),null);
  }
});
test("W12 Employee-free uncertain save remains visible without native success or inferred identity",async t=>{
  const f=fixture(t,{employeeFree:true}),timer=await f.timer.start(f.input);
  f.advance(61000);f.state.fail=true;await f.timer.stop(CTX,timer.id);
  const pending=await f.ledger.readPending(CTX,range);
  assert.equal(pending.entries.length,1);assert.equal(pending.entries[0].erpUser,USER);
  assert.equal(pending.entries[0].seconds,61);assert.equal(pending.entries[0].state,"NEEDS_REVIEW");
});
test("W12 legacy Employee binding accepts exact persisted User and rejects a conflicting native User",async t=>{
  const f=fixture(t),timer=await f.timer.start(f.input);f.advance(61000);await f.timer.stop(CTX,timer.id);
  const sheet=structuredClone(f.state.docs.get("TS-1"));sheet.user=USER;
  assert.equal((await f.ledger.resolveAttribution(CTX,{sheet,line:sheet.time_logs[0]})).verified,true);
  sheet.user="foreign@example.test";
  assert.equal(await f.ledger.resolveAttribution(CTX,{sheet,line:sheet.time_logs[0]}),null);
});
