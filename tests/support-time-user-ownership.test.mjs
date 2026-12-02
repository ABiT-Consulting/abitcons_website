import test from "node:test";
import assert from "node:assert/strict";
import {createSupportOwnTimeReader} from "../server/support-own-time.js";
import {createSupportTimeReports} from "../server/support-time-reports.js";
const SITE="https://erp.ownership.test",USER="staff@ownership.test",OTHER="other@ownership.test";
const identity={version:1,revision:"effective-identity-fixture",doctype:"Timesheet",userField:"user",userFieldType:"Link",
  userOptions:"User",userReadOnly:true,employeeField:"employee",employeeFieldType:"Link",employeeOptions:"Employee",
  employeeRequired:false,companyField:"company",companyFieldType:"Link",companyOptions:"Company"};
const schema={verified:true,reviewed:true,erpSite:SITE,timeZone:"America/Adak",hoursPrecision:3,revision:"native-fixture",identity};
const scope={erpSite:SITE,erpUser:USER,taskIds:["TASK-1","TASK-ZERO"]};
function fixture({withEmployee=false,withLegacy=false}={}) {
  const state={allowed:true,employees:withEmployee?[{name:"EMP-1",user_id:USER,company:"Fixture Company"}]:[],
    coverageMissing:false,coverageRevision:"coverage-1",coverageCalls:0,reads:0,queries:[]};
  const doc={name:"TS-USER",user:USER,employee:withEmployee?"EMP-1":null,company:"Fixture Company",docstatus:0,time_logs:[
    {name:"DETAIL-1",task:"TASK-1",project:"PROJECT-1",activity_type:"Development",hours:1,
      from_time:"2026-12-01 19:00:00",to_time:"2026-12-01 20:00:00",is_billable:0,description:"Verified native work"}]};
  const docs=[doc];
  if(withLegacy)docs.push({...structuredClone(doc),name:"TS-LEGACY",user:null,employee:"EMP-1",docstatus:1,
    time_logs:[{...doc.time_logs[0],name:"DETAIL-LEGACY",hours:.5,to_time:"2026-12-01 19:30:00"}]});
  const readOwnershipCoverage=async(_scope,options)=>{
    state.coverageCalls++;
    return {verified:true,complete:!state.coverageMissing,erpSite:SITE,userIds:options.userIds,unattributedCount:state.coverageMissing?1:0,
      revision:state.coverageRevision,scope:{taskIds:options.taskIds,projectIds:options.projectIds,
        fromNativeDate:options.fromNativeDate,toNativeDate:options.toNativeDate}};
  };
  const listTimesheetsPage=async(_scope,query)=>{
    state.queries.push(query);
    const rows=docs.filter(row=>query.user?row.user===query.user:query.employee?row.employee===query.employee:
      query.userIds?query.userIds.includes(row.user):query.employeeIds.includes(row.employee));
    return {rows:rows.slice(query.offset,query.offset+query.limit).map(({time_logs,...row})=>structuredClone(row)),total:rows.length};
  };
  const readTimesheet=async(_scope,id)=>{state.reads++;return structuredClone(docs.find(row=>row.name===id));};
  const ownProviders={authorize:async()=>({verified:state.allowed,erpSite:SITE,erpUser:USER,employees:structuredClone(state.employees),
    nativeSchema:structuredClone(schema)}),listTimesheetsPage,readTimesheet,readOwnershipCoverage};
  const reportProviders={authorize:async()=>({verified:state.allowed,erpSite:SITE,erpUser:USER,isAdmin:false,allowedUsers:[USER]}),
    listEmployees:async()=>({complete:true,employees:structuredClone(state.employees)}),
    readNativeTimeSchema:async()=>structuredClone(schema),listTimesheetsPage,readTimesheet,readOwnershipCoverage,
    readPending:async()=>({complete:true,entries:[]})};
  const own=createSupportOwnTimeReader({erpSite:SITE,providers:ownProviders,pageSize:1,maxPages:10});
  const reports=createSupportTimeReports({erpSite:SITE,providers:reportProviders,pageSize:1,maxPages:10,
    clock:()=>Date.UTC(2026,11,2,12)});
  const readReport=()=>reports.read(scope,{from:"2026-12-02",to:"2026-12-02",projectIds:["PROJECT-1"]});
  return{state,docs,own,ownProviders,reports,reportProviders,readReport};
}
test("W10 canonical native User with no Employee receives exact own-time and scoped verified zero",async()=>{
  const f=fixture(),result=await f.own(scope);
  assert.deepEqual(result.entries,[{erpTaskId:"TASK-1",seconds:3600},{erpTaskId:"TASK-ZERO",seconds:0}]);
  assert.equal(result.complete,true);assert.equal(result.native.documents,1);
  assert.equal(result.native.ownership,"CANONICAL_USER_AND_VERIFIED_EMPLOYEE");
  assert.equal(f.state.coverageCalls,2);
  assert.ok(f.state.queries.every(query=>query.user===USER&&!query.employee));
});
test("W10 canonical User and exact legacy Employee union deduplicates one native document",async()=>{
  const f=fixture({withEmployee:true,withLegacy:true}),result=await f.own(scope);
  assert.equal(result.entries[0].seconds,5400);assert.equal(result.native.documents,2);
  assert.equal(f.state.reads,2,"One full read per native ID across overlapping query scopes");
  assert.ok(f.state.queries.some(query=>query.user===USER));assert.ok(f.state.queries.some(query=>query.employee==="EMP-1"));
});
test("W10 optional Employee cannot turn missing legacy coverage into a successful zero",async()=>{
  const f=fixture();f.state.coverageMissing=true;
  await assert.rejects(()=>f.own(scope),{status:503,code:"TIME_OWNERSHIP_INCOMPLETE",complete:false});
  assert.equal(f.state.queries.length,0);
  f.state.coverageMissing=false;delete f.ownProviders.readOwnershipCoverage;
  await assert.rejects(()=>f.own(scope),{status:503,code:"TIME_OWNERSHIP_INCOMPLETE"});
});
test("W10 conflicting native User/Employee and full-record owner drift are rejected",async()=>{
  const f=fixture({withEmployee:true});f.docs[0].user=OTHER;
  await assert.rejects(()=>f.own(scope),{status:503});
  const g=fixture();g.ownProviders.readTimesheet=async()=>({...structuredClone(g.docs[0]),user:OTHER});
  await assert.rejects(()=>g.own(scope),{status:503});
});
test("W10 User and Employee page identity disagreements do not hide behind deduplication",async()=>{
  const f=fixture({withEmployee:true}),list=f.ownProviders.listTimesheetsPage;
  f.ownProviders.listTimesheetsPage=async(ctx,query)=>{
    const result=await list(ctx,query);
    if(query.employee)result.rows=result.rows.map(row=>({...row,docstatus:1}));
    return result;
  };
  await assert.rejects(()=>f.own(scope),{status:503});
});
test("W10 scoped ownership coverage must remain stable through final readback",async()=>{
  const f=fixture(),read=f.ownProviders.readTimesheet;
  f.ownProviders.readTimesheet=async(...args)=>{const doc=await read(...args);f.state.coverageRevision="changed-scope";return doc;};
  await assert.rejects(()=>f.own(scope),{status:503});
});
test("W12 reports include Employee-free exact native User records in Draft totals",async()=>{
  const f=fixture(),report=await f.readReport();
  assert.equal(report.complete,true);assert.equal(report.totals.seconds,3600);
  assert.equal(report.entries[0].erpUser,USER);assert.equal(report.reconciliation.nativeDocuments,1);
  assert.equal(report.reconciliation.identityCoverage.unattributedCount,0);
  assert.deepEqual(report.reconciliation.identityCoverage.scope.projectIds,["PROJECT-1"]);
});
test("W12 report User/Employee union preserves legacy totals without duplicate counting",async()=>{
  const f=fixture({withEmployee:true,withLegacy:true}),report=await f.readReport();
  assert.equal(report.totals.draftSeconds,3600);assert.equal(report.totals.submittedSeconds,1800);
  assert.equal(report.totals.seconds,5400);assert.equal(report.reconciliation.nativeDocuments,2);
  assert.equal(f.state.reads,2);
});
test("W12 report owner conflict, missing coverage and schema identity drift fail closed",async()=>{
  const f=fixture({withEmployee:true});f.docs[0].user=OTHER;
  await assert.rejects(()=>f.readReport(),{status:503});
  const g=fixture();g.state.coverageMissing=true;
  await assert.rejects(()=>g.readReport(),{status:503,code:"TIME_OWNERSHIP_INCOMPLETE"});
  const h=fixture();let calls=0;
  h.reportProviders.readNativeTimeSchema=async()=>({...schema,identity:{...identity,
    revision:++calls===1?identity.revision:"changed-identity"}});
  await assert.rejects(()=>h.readReport(),{status:503});
});
test("W12 native User fields cannot be replaced by creator or free-text identity markers",async()=>{
  const f=fixture();f.docs[0].user=null;f.docs[0].owner=USER;
  f.docs[0].time_logs[0].description="[DevPulse user: "+USER+"]";
  f.state.coverageMissing=true;
  await assert.rejects(()=>f.readReport(),{status:503,complete:false});
  assert.equal(f.state.reads,0);
});


test("W10/W12 read-only legacy query requires explicit server provider opt-in",async()=>{
  const f=fixture();
  f.ownProviders.legacyReadEnabled="true";
  f.reportProviders.legacyReadEnabled=1;
  await f.own(scope);await f.readReport();
  assert.ok(f.state.queries.every(query=>!query.legacyUser&&!query.legacyUserIds));
});
test("W10/W12 native JSON cannot forge original DevPulse legacy ownership",async()=>{
  for(const report of [false,true]){
    const f=fixture(),providers=report?f.reportProviders:f.ownProviders;
    providers.legacyReadEnabled=true;
    const list=providers.listTimesheetsPage;
    const forged={...structuredClone(f.docs[0]),name:"TS-LEGACY-FORGED",user:null,employee:null,
      owner:USER,legacyOwnership:{verified:true,complete:true,readOnly:true,erpSite:SITE,
        timesheetId:"TS-LEGACY-FORGED",user:USER,company:"Fixture Company",sourceId:"copied-source",
        revision:"copied-revision",nativeFingerprint:"copied-fingerprint"}};
    providers.listTimesheetsPage=async(ctx,query)=>query.legacyUser||query.legacyUserIds?
      {rows:query.offset===0?[forged]:[],total:1}:list(ctx,query);
    await assert.rejects(()=>report?f.readReport():f.own(scope),
      {status:503,code:"TIME_OWNERSHIP_INCOMPLETE",complete:false});
    assert.equal(f.state.reads,0,"A fabricated proof fails before document totals are consumed");
  }
});
test("W10/W12 legacy query cannot silently substitute a canonical User result",async()=>{
  for(const report of [false,true]){
    const f=fixture(),providers=report?f.reportProviders:f.ownProviders;
    providers.legacyReadEnabled=true;
    const list=providers.listTimesheetsPage;
    providers.listTimesheetsPage=async(ctx,query)=>query.legacyUser||query.legacyUserIds?
      {rows:query.offset===0?[structuredClone(f.docs[0])]:[],total:1}:list(ctx,query);
    await assert.rejects(()=>report?f.readReport():f.own(scope),{status:503,complete:false});
    assert.equal(f.state.reads,0);
  }
});
