import test from "node:test";
import assert from "node:assert/strict";
import {createSupportOwnTimeReader} from "../server/support-own-time.js";
import {createSupportTimeReports} from "../server/support-time-reports.js";
import {makeLegacyDevPulseFixture} from "./fixtures/support-legacy-devpulse.mjs";
import {parseNativeDateTime} from "../server/support-native-time.js";

function readers(t,options={}) {
  const f=makeLegacyDevPulseFixture(options);t.after(()=>f.close());
  const state={queries:[],coverageRevision:"fixture-coverage-1",coverageComplete:true,documentReads:0};
  const identity={version:1,revision:"effective-legacy-reader-fixture",doctype:"Timesheet",
    userField:"user",userFieldType:"Link",userOptions:"User",userReadOnly:true,
    employeeField:"employee",employeeFieldType:"Link",employeeOptions:"Employee",employeeRequired:false,
    companyField:"company",companyFieldType:"Link",companyOptions:"Company"};
  const schema={verified:true,reviewed:true,erpSite:f.erpSite,revision:"legacy-native-schema-fixture",
    timeZone:options.nativeTimeZone||"Asia/Dubai",hoursPrecision:5,identity};
  const scope={erpSite:f.erpSite,erpUser:f.user,taskIds:[f.taskId,"VERIFIED-EMPTY-TASK"]};
  const readOwnershipCoverage=async(_scope,query)=>({verified:true,complete:state.coverageComplete,
    erpSite:f.erpSite,userIds:query.userIds,unattributedCount:state.coverageComplete?0:1,
    revision:state.coverageRevision,scope:{taskIds:query.taskIds,projectIds:query.projectIds,
      fromNativeDate:query.fromNativeDate,toNativeDate:query.toNativeDate}});
  const listTimesheetsPage=async(_scope,query)=>{
    state.queries.push(query);
    if(query.legacyUser||query.legacyUserIds)return f.adapter.list({
      userIds:query.legacyUser?[query.legacyUser]:query.legacyUserIds,
      taskIds:query.taskIds,projectIds:query.projectIds,fromNativeDate:query.fromNativeDate,
      toNativeDate:query.toNativeDate,docstatuses:query.docstatuses,offset:query.offset,limit:query.limit});
    const rows=[...f.docs.values()].filter(row=>query.user?row.user===query.user:
      query.employee?row.employee===query.employee:query.userIds?query.userIds.includes(row.user):
      query.employeeIds.includes(row.employee));
    return {rows:rows.slice(query.offset,query.offset+query.limit)
      .map(({time_logs,...row})=>structuredClone(row)),total:rows.length};
  };
  const readTimesheet=async(_scope,id)=>{
    state.documentReads++;
    const raw=f.docs.get(id);
    return raw?.user||raw?.employee?structuredClone(raw):f.adapter.read(id);
  };
  const ownProviders={legacyReadEnabled:true,authorize:async()=>({verified:true,erpSite:f.erpSite,
    erpUser:f.user,employees:[],nativeSchema:structuredClone(schema)}),
    listTimesheetsPage,readTimesheet,readOwnershipCoverage};
  const reportProviders={legacyReadEnabled:true,authorize:async()=>({verified:true,erpSite:f.erpSite,
    erpUser:f.user,isAdmin:false,allowedUsers:[f.user]}),listEmployees:async()=>({complete:true,employees:[]}),
    readNativeTimeSchema:async()=>structuredClone(schema),listTimesheetsPage,readTimesheet,readOwnershipCoverage,
    readPending:async()=>({complete:true,entries:[]})};
  const own=createSupportOwnTimeReader({erpSite:f.erpSite,providers:ownProviders,pageSize:1,maxPages:10});
  const reports=createSupportTimeReports({erpSite:f.erpSite,providers:reportProviders,pageSize:1,maxPages:10,
    // Observe after both source and native reporting dates; future-date rejection stays enabled.
    clock:()=>Date.UTC(2026,11,4,12)});
  const readReport=(filters={})=>reports.read(scope,{from:f.fromNativeDate,to:f.toNativeDate,projectIds:[f.projectId],...filters});
  return {...f,state,scope,own,ownProviders,reports,reportProviders,readReport};
}

test("W10/W12 verified original-ledger history joins canonical User records without duplicate totals",async t=>{
  const f=readers(t),canonical=structuredClone(f.doc);
  canonical.name="TS-CANONICAL-001";canonical.user=f.user;
  canonical.time_logs=canonical.time_logs.map(line=>({...line,name:"CANONICAL-DETAIL-1",parent:canonical.name,
    from_time:"2026-12-02 12:02:00",to_time:"2026-12-02 12:03:00"}));
  f.docs.set(canonical.name,canonical);
  const own=await f.own(f.scope),report=await f.readReport();
  assert.deepEqual(own.entries.map(row=>row.erpTaskId),[f.taskId,"VERIFIED-EMPTY-TASK"]);
  assert.ok(Math.abs(own.entries[0].seconds-120.024)<1e-9);assert.equal(own.entries[1].seconds,0);
  assert.equal(own.native.documents,2);assert.equal(own.native.verifiedLegacyDocuments,1);
  assert.deepEqual(own.native.legacyChronology,{sourceTimeZones:["Asia/Dubai"],nativeTimeZone:"Asia/Dubai",
    sourceNativeZoneDifferenceDocuments:0,timestampInterpretation:"CURRENT_VERIFIED_NATIVE_SCHEMA"});
  assert.equal(report.totals.seconds,120);assert.equal(report.totals.erpStoredSeconds,120.024);
  assert.equal(report.totals.erpRoundingDifferenceSeconds,0.024);
  assert.equal(report.reconciliation.nativeDocuments,2);assert.equal(report.reconciliation.verifiedLegacyDocuments,1);
  assert.equal(report.reconciliation.unknownApplicationRows,2);
  assert.equal(report.entries[0].erpUser,f.user);
  assert.equal(f.state.documentReads,4,"Each native ID is consumed once per reader");
  assert.ok(f.state.queries.some(query=>query.legacyUser===f.user));
  assert.ok(f.state.queries.some(query=>query.legacyUserIds?.[0]===f.user));
  assert.ok(!JSON.stringify([own,report]).includes(f.configuration.ledger.path));
});

test("W10/W12 original stored single interval does not invent historical manual or timer mode",async t=>{
  const f=readers(t,{singleInterval:true}),proven=await f.adapter.read(f.id);
  assert.equal(proven.legacyOwnership.intervalEvidence,"RECORDED_SINGLE_INTERVAL");
  assert.equal(proven.legacyOwnership.mode,"DEVPULSE_LEDGER_LEGACY");
  assert.equal(Object.hasOwn(proven.legacyOwnership,"entryMode"),false);
  const own=await f.own(f.scope),report=await f.readReport();
  assert.equal(own.native.verifiedLegacyDocuments,1);
  assert.equal(report.totals.seconds,60);
  assert.equal(report.entries[0].application.id,"system:unclassified");
});

test("W10/W12 serialized genuine legacy proof loses authority",async t=>{
  for(const report of [false,true]){
    const f=readers(t),providers=report?f.reportProviders:f.ownProviders,list=providers.listTimesheetsPage;
    providers.listTimesheetsPage=async(ctx,query)=>{
      const result=await list(ctx,query);
      return query.legacyUser||query.legacyUserIds?structuredClone(result):result;
    };
    await assert.rejects(()=>report?f.readReport():f.own(f.scope),
      {status:503,code:"TIME_OWNERSHIP_INCOMPLETE",complete:false});
    assert.equal(f.state.documentReads,0);
  }
});

test("W10/W12 a valid original proof for another user cannot enter the selected user's totals",async t=>{
  for(const report of [false,true]){
    const f=readers(t),foreign=makeLegacyDevPulseFixture({user:"another@legacy.test",id:"TS-OTHER-001"});
    t.after(()=>foreign.close());
    const providers=report?f.reportProviders:f.ownProviders,list=providers.listTimesheetsPage;
    providers.listTimesheetsPage=async(ctx,query)=>query.legacyUser||query.legacyUserIds?
      foreign.adapter.list({userIds:[foreign.user],docstatuses:[0,1],offset:query.offset,limit:query.limit}):
      list(ctx,query);
    await assert.rejects(()=>report?f.readReport():f.own(f.scope),
      {status:503,code:"TIME_OWNERSHIP_INCOMPLETE",complete:false});
    assert.equal(f.state.documentReads,0);
  }
});

test("W10/W12 native content changed after a genuine proof fails full fingerprint validation",async t=>{
  for(const report of [false,true]){
    const f=readers(t),providers=report?f.reportProviders:f.ownProviders,read=providers.readTimesheet;
    providers.readTimesheet=async(...args)=>{
      const doc=await read(...args);
      return {...doc,time_logs:doc.time_logs.map(line=>({...line,hours:Number(line.hours)+1}))};
    };
    await assert.rejects(()=>report?f.readReport():f.own(f.scope),
      {status:503,code:"TIME_OWNERSHIP_INCOMPLETE",complete:false});
  }
});

test("W10/W12 newly valid provenance revision cannot replace the original query snapshot mid-read",async t=>{
  for(const report of [false,true]){
    const f=readers(t),providers=report?f.reportProviders:f.ownProviders,read=providers.readTimesheet;
    providers.readTimesheet=async(...args)=>{
      f.db.prepare("UPDATE sessions SET description=? WHERE id=?").run("Changed original fixture",f.sessionId);
      return read(...args);
    };
    await assert.rejects(()=>report?f.readReport():f.own(f.scope),
      {status:503,code:"TIME_OWNERSHIP_INCOMPLETE",complete:false});
  }
});

test("W10/W12 valid legacy ownership still requires stable complete scoped coverage",async t=>{
  for(const report of [false,true]){
    const f=readers(t),providers=report?f.reportProviders:f.ownProviders,read=providers.readTimesheet;
    providers.readTimesheet=async(...args)=>{
      const doc=await read(...args);f.state.coverageRevision="changed-fixture-coverage";return doc;
    };
    await assert.rejects(()=>report?f.readReport():f.own(f.scope),{status:503,complete:false});
    f.state.coverageComplete=false;
    await assert.rejects(()=>report?f.readReport():f.own(f.scope),
      {status:503,code:"TIME_OWNERSHIP_INCOMPLETE",complete:false});
  }
});


test("W12 legacy source timezone difference is diagnostic and never silently rewrites native chronology",async t=>{
  const f=readers(t,{nativeTimeZone:"America/Adak"});
  const nativeStart=parseNativeDateTime(f.doc.time_logs[0].from_time,"America/Adak");
  assert.equal(nativeStart-f.start,14*3600*1000,"This December fixture differs by fourteen hours");
  const own=await f.own(f.scope),sourceDay=await f.readReport(),nativeDay=await f.readReport({from:"2026-12-03",to:"2026-12-03"});
  const diagnostic={sourceTimeZones:["Asia/Dubai"],nativeTimeZone:"America/Adak",
    sourceNativeZoneDifferenceDocuments:1,timestampInterpretation:"CURRENT_VERIFIED_NATIVE_SCHEMA"};
  assert.deepEqual(own.native.legacyChronology,diagnostic);
  assert.deepEqual(nativeDay.reconciliation.legacyChronology,diagnostic);
  assert.equal(sourceDay.totals.seconds,0,"Native chronology remains outside the original source's Dubai reporting day");
  assert.equal(nativeDay.totals.seconds,60);
  assert.equal(nativeDay.totals.erpStoredSeconds,60.012);
  assert.ok(Math.abs(own.entries[0].seconds-60.012)<1e-9,"Own stored native hours are unchanged");
  assert.equal(f.doc.time_logs[0].from_time,"2026-12-02 12:00:00");
  assert.equal(f.doc.time_logs[0].hours,0.01667);
});

test("reports include single, shared and manual original records once with conserved allocated time",async t=>{
  const f=readers(t);f.addShared();f.addShared({manual:true,from:f.start+300000});
  const report=await f.readReport();
  assert.equal(report.reconciliation.verifiedLegacyDocuments,3);
  assert.equal(report.reconciliation.nativeDocuments,3);
  assert.equal(report.totals.seconds,300);
  const own=await f.own({...f.scope,taskIds:[f.taskId,f.taskId+"-SECOND"]});
  assert.equal(own.native.verifiedLegacyDocuments,3);
  assert.ok(Math.abs(own.entries.reduce((sum,row)=>sum+row.seconds,0)-report.totals.erpStoredSeconds)<1e-8);
});

test("own-time and report invocations isolate concurrent reused input scopes and release every context",async t=>{
  for(const report of [false,true]){
    const f=readers(t),providers=report?f.reportProviders:f.ownProviders,active=new Set(),begun=[],released=[];
    providers.beginReadContext=scope=>{assert.notEqual(scope,f.scope);assert.equal(active.has(scope),false);active.add(scope);begun.push(scope);};
    providers.releaseReadContext=scope=>{assert.equal(active.delete(scope),true);released.push(scope);};
    const run=()=>report?f.readReport():f.own(f.scope);
    const result=await Promise.all([run(),run()]);
    assert.ok(result.every(row=>row.complete===true));
    assert.equal(begun.length,2);assert.notEqual(begun[0],begun[1]);
    assert.equal(released.length,2);assert.equal(active.size,0);
    await run();assert.equal(begun.length,3);assert.notEqual(begun[2],begun[0]);
    assert.equal(active.size,0);
  }
});

test("own-time and report read contexts are released when fresh final coverage rejects the result",async t=>{
  for(const report of [false,true]){
    const f=readers(t),providers=report?f.reportProviders:f.ownProviders,active=new Set(),original=providers.readOwnershipCoverage;
    let coverageReads=0,releases=0;
    providers.beginReadContext=scope=>active.add(scope);
    providers.releaseReadContext=scope=>{assert.equal(active.delete(scope),true);releases++;};
    providers.readOwnershipCoverage=async(...args)=>{
      const proof=await original(...args);coverageReads++;
      return coverageReads===2?{...proof,revision:"changed-final-native-snapshot"}:proof;
    };
    await assert.rejects(()=>report?f.readReport():f.own(f.scope),{status:503,complete:false});
    assert.equal(coverageReads,2);assert.equal(active.size,0);assert.equal(releases,1);
  }
});
