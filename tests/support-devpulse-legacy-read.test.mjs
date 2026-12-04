import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, chmodSync, symlinkSync, linkSync } from "node:fs";
import { join } from "node:path";
import { makeLegacyDevPulseFixture } from "./fixtures/support-legacy-devpulse.mjs";
import { createDevPulseLegacyReadAdapter, isVerifiedDevPulseLegacyReadProof, readDevPulseLegacyReadConfiguration } from "../server/support-devpulse-legacy-read.js";
const rejects = promise => assert.rejects(promise,{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});

test("legacy original ledger proves every native row without an owner or description marker",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const before=f.db.prepare("SELECT * FROM sessions").all();
  const doc=await f.adapter.read(f.id),proof=doc.legacyOwnership;
  assert.equal(proof.mode,"DEVPULSE_LEDGER_LEGACY");
  assert.equal(proof.intervalEvidence,"RECORDED_SEGMENTS");
  assert.equal(proof.user,f.user);
  assert.equal(proof.company,f.company);
  assert.equal(isVerifiedDevPulseLegacyReadProof(proof,doc,{erpSite:f.erpSite,users:[f.user]}),true);
  assert.equal(Object.isFrozen(proof),true);
  assert.equal(Object.hasOwn(f.doc,"legacyOwnership"),false);
  assert.equal(doc.user,"");assert.equal(doc.employee,"");
  assert.deepEqual(f.db.prepare("SELECT * FROM sessions").all(),before);
  assert.equal(f.adapter.readOnly,true);
  assert.equal(f.adapter.createTimesheet,undefined);
  assert.equal(f.adapter.readAssignmentHistory,undefined);
});

test("legacy explicit original single interval is proven without inventing a timer/manual mode",async t=>{
  const f=makeLegacyDevPulseFixture({singleInterval:true});t.after(()=>f.close());
  const doc=await f.adapter.read(f.id);
  assert.equal(doc.legacyOwnership.intervalEvidence,"RECORDED_SINGLE_INTERVAL");
  assert.equal(Object.hasOwn(doc.legacyOwnership,"manual"),false);
  assert.equal(isVerifiedDevPulseLegacyReadProof(doc.legacyOwnership,doc,{erpSite:f.erpSite,users:[f.user]}),true);
});

test("legacy candidate pages are complete, scope exact and user specific",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const options={userIds:[f.user],taskIds:[f.taskId],projectIds:[f.projectId],docstatuses:[0,1],offset:0,limit:1};
  const first=await f.adapter.list(options);
  assert.equal(first.total,1);assert.equal(first.rows.length,1);
  assert.equal(first.rows[0].name,f.id);
  assert.deepEqual(await f.adapter.list({...options,offset:1}),{rows:[],total:1});
  assert.deepEqual(await f.adapter.list({...options,userIds:["other@legacy.test"]}),{rows:[],total:0});
  assert.deepEqual(await f.adapter.list({...options,taskIds:["OTHER-TASK"]}),{rows:[],total:0});
  assert.deepEqual(await f.adapter.list({...options,fromNativeDate:"2026-12-03",toNativeDate:"2026-12-03"}),{rows:[],total:0});
});

test("legacy proof cannot be copied, forged, moved to another user/site or altered native document",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const doc=await f.adapter.read(f.id),proof=doc.legacyOwnership,scope={erpSite:f.erpSite,users:[f.user]};
  assert.equal(isVerifiedDevPulseLegacyReadProof({...proof},doc,scope),false);
  assert.equal(isVerifiedDevPulseLegacyReadProof(structuredClone(proof),doc,scope),false);
  assert.equal(isVerifiedDevPulseLegacyReadProof(proof,doc,{...scope,users:["other@legacy.test"]}),false);
  assert.equal(isVerifiedDevPulseLegacyReadProof(proof,doc,{...scope,erpSite:"https://other.test"}),false);
  assert.equal(isVerifiedDevPulseLegacyReadProof(proof,{...doc,company:"Other Company"},scope),false);
  assert.equal(isVerifiedDevPulseLegacyReadProof(proof,{...doc,time_logs:doc.time_logs.map(row=>({...row,hours:2}))},scope),false);
  assert.equal(isVerifiedDevPulseLegacyReadProof(proof,{...doc,user:f.user},scope),false);
  assert.equal(isVerifiedDevPulseLegacyReadProof(null,doc,scope),false);
});

test("legacy native ID ambiguity across original ledger tables never becomes attribution",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  f.db.prepare("INSERT INTO shared_sessions(id,user,status,timesheet) VALUES(?,?,?,?)").run("duplicate-source",f.user,"completed",f.id);
  await rejects(f.adapter.read(f.id));
  await rejects(f.adapter.list({userIds:[f.user],docstatuses:[0,1],offset:0,limit:100}));
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM shared_sessions").get().count,1);
});

test("legacy source/site/ledger/schema configuration is pinned and read-only by construction",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  for(const mutate of [
    config=>{config.reviewed=false;},
    config=>{config.mode="WRITER";},
    config=>{config.erpSite="https://wrong.test";},
    config=>{config.ledger.inode=String(Number(config.ledger.inode)+1);},
    config=>{config.ledger.schemaHash="0".repeat(64);},
    config=>{config.sources[0].sha256="0".repeat(64);},
  ]) {
    const configuration=structuredClone(f.configuration);mutate(configuration);
    assert.throws(()=>createDevPulseLegacyReadAdapter({configuration,providers:f.providers}),
      {code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  }
});

test("legacy proof rejects changed source or ledger schema after initial review",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const source=f.configuration.sources.find(item=>item.role==="store");
  writeFileSync(source.path,"// Changed original source\n");
  await rejects(f.adapter.read(f.id));
  const g=makeLegacyDevPulseFixture();t.after(()=>g.close());
  g.db.exec("ALTER TABLE sessions ADD COLUMN unreviewed TEXT");
  await rejects(g.adapter.read(g.id));
});

test("legacy full-row proof rejects missing/extra/changed intervals, attribution, activity and duration",async t=>{
  for(const mutate of [
    f=>{f.doc.time_logs[0].task="OTHER-TASK";},
    f=>{f.doc.time_logs[0].project="OTHER-PROJECT";},
    f=>{f.doc.time_logs[0].activity_type="Other Activity";},
    f=>{f.doc.time_logs.push({...f.doc.time_logs[0],name:"EXTRA-DETAIL"});},
    f=>{f.doc.time_logs[0].hours=1;},
    f=>{f.doc.time_logs[0].from_time=null;},
    f=>{f.doc.time_logs[0].to_time="2026-12-02 12:02:00";},
    f=>{f.doc.user=f.user;},
    f=>{f.doc.employee="SOME-EMPLOYEE";},
    f=>{f.projects.get(f.projectId).company="Other Company";},
    f=>{f.tasks.get(f.taskId).project="OTHER-PROJECT";},
    f=>{f.users.get(f.user).name="other@legacy.test";},
  ]) {
    const f=makeLegacyDevPulseFixture();try {mutate(f);await rejects(f.adapter.read(f.id));} finally {f.close();}
  }
});

test("legacy original interval consistency cannot be inferred from a matching native description",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  f.doc.time_logs[0].description="[DevPulse user: "+f.user+"] "+f.sessionId;
  f.db.prepare("UPDATE sessions SET elapsed_ms=elapsed_ms+1000 WHERE id=?").run(f.sessionId);
  await rejects(f.adapter.read(f.id));
});

test("legacy proof fails if original record changes while native readback is pending",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());let count=0;
  const providers={...f.providers,readTimesheet:async id=>{
    count++;
    if(count===2) f.db.prepare("UPDATE sessions SET description=? WHERE id=?").run("Concurrent edit",f.sessionId);
    return structuredClone(f.docs.get(id));
  }};
  const adapter=createDevPulseLegacyReadAdapter({configuration:f.configuration,providers});
  await rejects(adapter.read(f.id));
  assert.equal(count,2);
});

test("legacy proof fails when full native readback changes after exact first comparison",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());let count=0;
  const providers={...f.providers,readTimesheet:async id=>{
    count++;const doc=structuredClone(f.docs.get(id));
    if(count===2) doc.modified="2026-12-02 12:02:00";
    return doc;
  }};
  const adapter=createDevPulseLegacyReadAdapter({configuration:f.configuration,providers});
  await rejects(adapter.read(f.id));
});

test("unknown, unfinished or unreviewed project provenance remains explicitly absent",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  assert.equal(await f.adapter.read("UNLINKED-NATIVE"),null);
  f.db.prepare("UPDATE sessions SET status='needs_review' WHERE id=?").run(f.sessionId);
  assert.equal(await f.adapter.read(f.id),null);
  f.db.prepare("UPDATE sessions SET status='completed',project='UNREVIEWED-PROJECT' WHERE id=?").run(f.sessionId);
  assert.equal(await f.adapter.read(f.id),null);
});

test("legacy batched reads retain source-bound proof per full native document and deny duplicate IDs",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const [doc]=await f.adapter.readMany([structuredClone(f.doc)]);
  assert.equal(isVerifiedDevPulseLegacyReadProof(doc.legacyOwnership,doc,{erpSite:f.erpSite,users:[f.user]}),true);
  await rejects(f.adapter.readMany([f.doc,f.doc]));
});

test("legacy runtime reference is opt-in private owned and cannot select a writer mode",t=>{
  assert.equal(readDevPulseLegacyReadConfiguration(""),null);
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const path=join(f.directory,"read-config.json");
  writeFileSync(path,JSON.stringify(f.configuration),{mode:0o600});
  assert.deepEqual(readDevPulseLegacyReadConfiguration(path),f.configuration);
  chmodSync(path,0o644);assert.throws(()=>readDevPulseLegacyReadConfiguration(path),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  chmodSync(path,0o600);
  writeFileSync(path,JSON.stringify({...f.configuration,mode:"WRITER"}));
  assert.throws(()=>readDevPulseLegacyReadConfiguration(path),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
});
test("legacy runtime reference refuses aliases hard links malformed and oversized configuration",t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());const path=join(f.directory,"read-config.json");
  writeFileSync(path,JSON.stringify(f.configuration),{mode:0o600});
  const alias=join(f.directory,"alias.json");symlinkSync(path,alias);
  assert.throws(()=>readDevPulseLegacyReadConfiguration(alias),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  assert.throws(()=>readDevPulseLegacyReadConfiguration("relative.json"),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  writeFileSync(path,"{");assert.throws(()=>readDevPulseLegacyReadConfiguration(path),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  writeFileSync(path," ".repeat(65537));assert.throws(()=>readDevPulseLegacyReadConfiguration(path),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  writeFileSync(path,JSON.stringify(f.configuration));linkSync(path,join(f.directory,"hard.json"));
  assert.throws(()=>readDevPulseLegacyReadConfiguration(path),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
});

test("shared and manual legacy reads verify the original allocation and private payload without duplicating native IDs", async t => {
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const shared=f.addShared(),manual=f.addShared({manual:true,from:f.start+300000});
  const first=await f.adapter.read(shared.id),second=await f.adapter.read(manual.id);
  assert.equal(first.legacyOwnership.intervalEvidence,"RECORDED_SHARED_ALLOCATION");
  assert.equal(second.legacyOwnership.intervalEvidence,"RECORDED_MANUAL_ALLOCATION");
  assert.equal(first.legacyOwnership.user,f.user);assert.equal(second.legacyOwnership.user,f.user);
  const page=await f.adapter.list({userIds:[f.user],taskIds:[],projectIds:[f.projectId],
    fromNativeDate:null,toNativeDate:null,docstatuses:[0,1],offset:0,limit:20});
  assert.equal(page.total,3);assert.equal(new Set(page.rows.map(row=>row.name)).size,3);
  assert.ok(!JSON.stringify(page).includes(f.configuration.ledger.path));
  f.db.prepare("INSERT INTO sessions(id,user,project,task,activity,description,status,started_ms,active_since_ms,elapsed_ms,ended_ms,timesheet,updated_ms) VALUES(?,?,?,?,?,?,'completed',?,NULL,?,?,?,?)")
    .run("ambiguous-shared-link",f.user,f.projectId,f.taskId,"Development","duplicate",shared.from,shared.to-shared.from,shared.to,shared.id,shared.to);
  await assert.rejects(f.adapter.read(shared.id),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  await assert.rejects(f.adapter.list({userIds:[f.user],docstatuses:[0,1],offset:0,limit:20}),
    {code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
});

test("manual legacy native text alone cannot forge its private payload or change allocated identity", async t => {
  for(const mutate of [
    (f,m)=>{m.doc.time_logs[0].description=m.doc.time_logs[0].description.replace(m.description,"A forged description");},
    (f,m)=>{m.doc.time_logs.forEach(row=>{row.activity_type="Unproven activity";});},
    (f,m)=>{m.doc.time_logs[0].task="FOREIGN-TASK";},
    (f,m)=>{m.doc.time_logs[0].hours+=1;},
    (f,m)=>{f.db.prepare("UPDATE shared_manual_requests SET payload_hash=? WHERE request_key=?").run("0".repeat(64),m.key);},
  ]) {
    const f=makeLegacyDevPulseFixture();t.after(()=>f.close());const manual=f.addShared({manual:true});
    mutate(f,manual);
    await assert.rejects(f.adapter.read(manual.id),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  }
});

test("shared legacy proof rejects altered allocation, missing segments, native child duplication and changed Project", async t => {
  for(const mutate of [
    (f,m)=>{f.db.prepare("UPDATE shared_sessions SET allocation_json=? WHERE id=?").run("[]",m.key);},
    (f,m)=>{f.db.prepare("DELETE FROM shared_segments WHERE session_id=?").run(m.key);},
    (f,m)=>{m.doc.time_logs.push(structuredClone(m.doc.time_logs[0]));},
    (f,m)=>{f.tasks.get(m.tasks[1].task).project="FOREIGN-PROJECT";},
  ]) {
    const f=makeLegacyDevPulseFixture();t.after(()=>f.close());const shared=f.addShared();
    mutate(f,shared);
    await assert.rejects(f.adapter.read(shared.id),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  }
});

test("sealed historical snapshot requires exact bytes, readonly mode and no SQLite sidecars",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  f.db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE");
  chmodSync(f.configuration.ledger.path,0o400);
  const configuration=structuredClone(f.configuration);
  configuration.ledger.sha256=createHash("sha256").update(readFileSync(configuration.ledger.path)).digest("hex");
  const adapter=createDevPulseLegacyReadAdapter({configuration,providers:f.providers});
  assert.equal((await adapter.read(f.id)).legacyOwnership.verified,true);
  f.db.prepare("UPDATE sessions SET description=? WHERE id=?").run("Same-schema historical row changed",f.sessionId);
  await assert.rejects(adapter.read(f.id),{code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
  configuration.ledger.sha256=createHash("sha256").update(readFileSync(configuration.ledger.path)).digest("hex");
  writeFileSync(configuration.ledger.path+"-wal","");
  assert.throws(()=>createDevPulseLegacyReadAdapter({configuration,providers:f.providers}),
    {code:"LEGACY_TIME_PROVENANCE_UNVERIFIED"});
});

test("request-local legacy list reuses a genuine proof but still enumerates the complete original source",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const proven=await f.adapter.read(f.id),before=f.reads.length;
  const options={userIds:[f.user],taskIds:[f.taskId],projectIds:[f.projectId],docstatuses:[0,1],offset:0,limit:100};
  const seen=[];
  const result=await f.adapter.list(options,{readVerifiedDocument:id=>{seen.push(id);return id===f.id?proven:null;}});
  assert.equal(result.total,1);assert.equal(result.rows[0],proven);
  assert.deepEqual(seen,[f.id]);assert.equal(f.reads.length,before,"No duplicate middle native proof requests");
  const fresh=await f.adapter.list(options,{readVerifiedDocument:()=>null});
  assert.equal(fresh.total,1);assert.ok(f.reads.length>before,"A cache miss retains fresh proof verification");
});

test("request-local legacy reuse rechecks full original fields beyond the candidate summary",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const proven=await f.adapter.read(f.id);
  f.db.prepare("UPDATE sessions SET description=? WHERE id=?").run("Changed full original snapshot",f.sessionId);
  await rejects(f.adapter.list({userIds:[f.user],docstatuses:[0,1],offset:0,limit:100},
    {readVerifiedDocument:()=>proven}));
});

test("request-local legacy reuse rejects copied altered foreign and wrong-source proof documents",async t=>{
  for(const mode of ["serialized","native-content","foreign-user","wrong-source"]){
    const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
    const proven=await f.adapter.read(f.id);let supplied=proven;
    if(mode==="serialized")supplied=structuredClone(proven);
    if(mode==="native-content")supplied={...proven,time_logs:proven.time_logs.map(row=>({...row,hours:1}))};
    if(mode==="foreign-user"||mode==="wrong-source"){
      const g=makeLegacyDevPulseFixture({user:mode==="foreign-user"?"other@legacy.test":f.user});
      t.after(()=>g.close());supplied=await g.adapter.read(g.id);
    }
    await rejects(f.adapter.list({userIds:[f.user],docstatuses:[0,1],offset:0,limit:100},
      {readVerifiedDocument:()=>supplied}));
  }
});

test("request-local legacy reuse cannot omit an original candidate missing from native coverage",async t=>{
  const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
  const proven=await f.adapter.read(f.id),missing="TS-ORIGINAL-ORPHAN";
  f.db.prepare("INSERT INTO sessions SELECT 'orphan-source',user,project,task,activity,description,status,started_ms,active_since_ms,elapsed_ms,ended_ms,?,error_code,updated_ms FROM sessions WHERE id=?").run(missing,f.sessionId);
  f.db.prepare("INSERT INTO segments(session_id,from_ms,to_ms) VALUES(?,?,?)").run("orphan-source",f.start,f.end);
  await rejects(f.adapter.list({userIds:[f.user],docstatuses:[0,1],offset:0,limit:100},
    {readVerifiedDocument:id=>id===f.id?proven:null}));
  assert.ok(f.reads.some(([kind,id])=>kind==="Timesheet"&&id===missing));
});

test("request-local legacy reuse preserves shared and manual original snapshot provenance",async t=>{
  for(const manual of [false,true]){
    const f=makeLegacyDevPulseFixture();t.after(()=>f.close());
    const shared=f.addShared({manual}),documents=await f.adapter.readMany([...f.docs.values()].map(row=>structuredClone(row)));
    const proven=new Map(documents.map(doc=>[doc.name,doc])),before=f.reads.length;
    const options={userIds:[f.user],projectIds:[f.projectId],docstatuses:[0,1],offset:0,limit:100};
    const result=await f.adapter.list(options,{readVerifiedDocument:id=>proven.get(id)});
    assert.equal(result.total,2);assert.equal(f.reads.length,before);
    if(manual)f.db.prepare("UPDATE shared_manual_requests SET updated_ms=updated_ms+1 WHERE request_key=?").run(shared.key);
    else f.db.prepare("UPDATE shared_sessions SET description=? WHERE id=?").run("Concurrent source edit",shared.key);
    await rejects(f.adapter.list(options,{readVerifiedDocument:id=>proven.get(id)}));
  }
});
