import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSupportVoiceTextWorkflow, createExistingSupportRelay, parseSupportIntent } from "../server/support-report-intents.js";
const SITE="https://erp.fixture.test",USER="engineer@example.test",OTHER="assignee@example.test";
const PROJECT="g-p-supportfixtureproject1234",CTX={erpSite:SITE,erpUser:USER};
const textInput={requestId:"voice-text-request-001",channel:"text",text:"Start TASK-1 par kaam shuru karo"};
const startPlan={action:"START",taskId:"TASK-1",activity:"Development",description:"Assigned work",confidence:.99};
function fixture(t){
  const db=new DatabaseSync(":memory:");t.after(()=>db.close());
  const state={allowed:true,admin:false,eligible:true,plans:0,executions:0,next:startPlan};
  const providers={projectId:PROJECT,supportsIdempotency:true,
    authorize:async scope=>({verified:state.allowed,erpSite:SITE,erpUser:scope.erpUser,isStaff:state.allowed,isAdmin:state.admin}),
    catalog:async scope=>({complete:true,erpSite:SITE,erpUser:scope.erpUser,taskIds:["TASK-1"],
      assignmentTaskIds:state.admin?["TASK-1"]:[],startableTaskIds:state.eligible?["TASK-1"]:[],manualTaskIds:["TASK-1"],projectIds:["PROJECT-1"],
      applicationIds:["APP-1"],timerIds:["TIMER-1"],assigneeIds:[USER,OTHER],reportUserIds:[USER,OTHER]}),
    plan:async(scope,input)=>{
      state.plans++;if(state.onPlan)return state.onPlan(scope,input);
      return{verified:true,erpSite:SITE,erpUser:scope.erpUser,requestId:input.requestId,projectId:PROJECT,namespace:"abit:support",plan:state.next};
    },
    executeManual:async(scope,input)=>{
      state.executions++;state.lastCommand=input;if(state.onExecute)return state.onExecute(scope,input);
      return{verified:true,erpSite:SITE,erpUser:scope.erpUser,id:"TIMER-1",taskId:"TASK-1",status:"running",action:input.action};
    },
  };
  const flow=createSupportVoiceTextWorkflow({db,erpSite:SITE,providers,clock:()=>1800000000000});
  return{db,state,providers,flow,interpret:input=>flow.interpret(CTX,{...textInput,...input})};
}
test("W12 English, Urdu and Roman Urdu plans use the same authorized manual action without storing raw transcript",async t=>{
  const f=fixture(t);
  for(const [index,text]of["Start TASK-1","ٹاسک TASK-1 شروع کریں","TASK-1 par kaam shuru karo"].entries()){
    const plan=await f.interpret({requestId:"language-command-"+index,channel:index?"voice":"text",text});
    const result=await f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true});
    assert.equal(result.state,"COMPLETED");assert.equal(f.state.lastCommand.action,"START");
    const row=f.db.prepare("SELECT * FROM support_command_intents WHERE request_id=?").get(plan.requestId);
    assert.ok(!JSON.stringify(row).includes(text));assert.match(row.input_hash,/^[a-f0-9]{64}$/);
  }
  assert.equal(f.state.executions,3);
});
test("W12 voice writes require exact planned hash and explicit confirmation",async t=>{
  const f=fixture(t),plan=await f.interpret();
  await assert.rejects(()=>f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash}),{status:409});
  await assert.rejects(()=>f.flow.execute(CTX,{requestId:plan.requestId,planHash:"wrong",confirmed:true}),{status:409});
  assert.equal(f.state.executions,0);
});
test("W12 command parsing rejects injected fields, conflicting JSON and low confidence execution",()=>{
  assert.throws(()=>parseSupportIntent(JSON.stringify({...startPlan,role:"Admin"})),{status:502});
  assert.throws(()=>parseSupportIntent("```json {} ```\n```json {} ```"),{status:502});
  assert.equal(parseSupportIntent(JSON.stringify({...startPlan,confidence:.2})).action,"CLARIFY");
  assert.equal(parseSupportIntent("```json "+JSON.stringify(startPlan)+" ```").action,"START");
});
test("W12 ordinary Assignee cannot assign from a model reply; Admin uses exact W07 SHA256 version",async t=>{
  const f=fixture(t);f.state.next={action:"ASSIGN",taskId:"TASK-1",assignee:OTHER,expectedVersion:"a".repeat(64)};
  await assert.rejects(()=>f.interpret(),{status:403});assert.equal(f.state.executions,0);
  f.state.admin=true;f.state.next.expectedVersion=4;
  await assert.rejects(()=>f.interpret({requestId:"assign-integer-version"}),{status:422});
  f.state.next.expectedVersion="a".repeat(64);
  const plan=await f.interpret({requestId:"assign-current-version"});
  assert.equal(plan.state,"PLANNED");
  await f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true});
  assert.equal(f.state.lastCommand.input.expectedVersion,"a".repeat(64));
  f.state.admin=false;await assert.rejects(()=>f.flow.status(CTX,plan.requestId),{status:403});
});
test("W12 native eligibility is rechecked after planning and before dispatch",async t=>{
  const f=fixture(t),plan=await f.interpret();f.state.eligible=false;
  await assert.rejects(()=>f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true}),{status:403});
  assert.equal(f.state.executions,0);
});
test("W12 concurrent planning, duplicate execute and changed request preserve one business command",async t=>{
  const f=fixture(t);await Promise.all([f.interpret(),f.interpret()]);
  assert.equal(f.state.plans,1);
  const plan=await f.flow.status(CTX,textInput.requestId);
  await Promise.all([f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true}),
    f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true})]);
  assert.equal(f.state.executions,1);
  await assert.rejects(()=>f.interpret({text:"Changed command"}),{status:409});
});
test("W12 uncertain planning never resubmits automatically and exposes manual fallback",async t=>{
  const f=fixture(t);f.state.onPlan=async()=>{throw Object.assign(new Error("Unknown relay outcome"),{status:503});};
  await assert.rejects(()=>f.interpret(),{status:503,manualFallback:true});
  const repeat=await f.interpret();assert.equal(repeat.state,"UNCERTAIN");assert.equal(repeat.manualFallback,true);
  assert.equal(f.state.plans,1);assert.equal(f.state.executions,0);
});
test("W12 uncertain manual outcome recovers read-only receipt without replaying the command",async t=>{
  const f=fixture(t),plan=await f.interpret();
  f.state.onExecute=async()=>{throw Object.assign(new Error("Native outcome unknown"),{status:503});};
  await assert.rejects(()=>f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true}),{status:503});
  const retry=await f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true});
  assert.equal(retry.state,"PENDING");assert.equal(f.state.executions,1);
  let reads=0;
  f.providers.reconcileManual=async(scope,request)=>{reads++;assert.match(request.idempotencyKey,/^[a-f0-9]{64}$/);
    return{verified:true,erpSite:SITE,erpUser:scope.erpUser,id:"TIMER-1",taskId:"TASK-1",status:"running"};};
  assert.equal((await f.flow.status(CTX,plan.requestId)).state,"COMPLETED");
  assert.equal(reads,1);assert.equal(f.state.executions,1);
});
test("W12 wrong planner project or native response identity never becomes a verified receipt",async t=>{
  const f=fixture(t);f.state.onPlan=async(scope,input)=>({verified:true,erpSite:SITE,erpUser:USER,
    requestId:input.requestId,projectId:"g-p-wrongproject123456",namespace:"abit:support",plan:startPlan});
  await assert.rejects(()=>f.interpret(),{status:502});
  delete f.state.onPlan;const plan=await f.interpret({requestId:"correct-project-command"});
  f.state.onExecute=async()=>({verified:true,erpSite:SITE,erpUser:OTHER,secret:"wrong owner data"});
  await assert.rejects(()=>f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true}),{status:502});
  const row=f.db.prepare("SELECT * FROM support_command_intents WHERE request_id=?").get(plan.requestId);
  assert.equal(row.result_json,null);assert.equal(row.state,"PENDING");
});
test("W12 command receipt remains owned after assignment changes, while revoked staff stays denied",async t=>{
  const f=fixture(t),plan=await f.interpret();
  await f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true});
  f.state.eligible=false;
  assert.equal((await f.flow.status(CTX,plan.requestId)).state,"COMPLETED");
  f.state.allowed=false;await assert.rejects(()=>f.flow.status(CTX,plan.requestId),{status:403});
});
test("W12 report intent uses complete manual report proof and preserves current reporting authorization",async t=>{
  const f=fixture(t);f.state.admin=true;f.state.next={action:"REPORT",filters:{scope:"TEAM",userIds:[USER,OTHER]}};
  const plan=await f.interpret();
  f.state.onExecute=async()=>({complete:true,erpSite:SITE,erpUser:USER,reportHash:"report-sha",
    totals:{seconds:61},entries:[{erpUser:USER},{erpUser:OTHER}]});
  assert.equal((await f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash})).state,"COMPLETED");
  f.state.admin=false;await assert.rejects(()=>f.flow.status(CTX,plan.requestId),{status:403});
});
function relayFixture({wrongProject=false,deniedToken=false,uncertain=false}={}){
  const calls=[];
  const fetchImpl=async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith("/account"))return{ok:true,json:async()=>({account_id:"a".repeat(64)})};
    if(uncertain)throw new Error("Synthetic send uncertainty");
    return{ok:true,body:(async function*(){
      yield Buffer.from(JSON.stringify({type:"complete",result:{success:true,
        project:{id:wrongProject?"g-p-anotherproject1234":PROJECT},conversation_id:"conversation-fixture",
        response:"```json "+JSON.stringify(startPlan)+" ```"}})+"\n");
    })()};
  };
  const relay=createExistingSupportRelay({projectId:PROJECT,erpSite:SITE,fetchImpl,
    readToken:()=>{if(deniedToken)throw Object.assign(new Error("EACCES"),{code:"EACCES"});return"synthetic-private-relay-reference";}});
  return{relay,calls};
}
test("W12 relay reuses only existing localhost route and separate Support site/user thread",async()=>{
  const f=relayFixture();
  const result=await f.relay.plan(CTX,{requestId:textInput.requestId,channel:"text",text:textInput.text,catalog:{taskIds:["TASK-1"]}});
  assert.equal(result.namespace,"abit:support");assert.equal(result.projectId,PROJECT);
  assert.equal(f.calls.length,2);assert.ok(f.calls.every(call=>call.url.startsWith("http://127.0.0.1:8810/chatgpt-relay/")));
  const body=JSON.parse(f.calls[1].options.body);
  assert.match(body.thread_id,/^abit:support:[a-f0-9]{40}$/);
  assert.ok(!JSON.stringify(result).includes("synthetic-private-relay-reference"));
});
test("W12 denied credential reference, wrong project and uncertain relay outcome retain manual fallback",async()=>{
  for(const options of[{deniedToken:true},{wrongProject:true},{uncertain:true}]){
    const f=relayFixture(options);
    await assert.rejects(()=>f.relay.plan(CTX,{requestId:textInput.requestId,channel:"voice",text:textInput.text,catalog:{}}),
      error=>{assert.equal(error.manualFallback,true);return true;});
    assert.equal(f.calls.filter(call=>call.url.endsWith("/relay")).length,options.deniedToken?0:1);
  }
  assert.throws(()=>createExistingSupportRelay({projectId:PROJECT,erpSite:SITE,readToken:()=>"",relayUrl:"https://external.invalid"}),{status:503});
});

test("W12 Admin authority revoked during command dispatch prevents receipt disclosure",async t=>{
  const f=fixture(t);f.state.admin=true;
  f.state.next={action:"ASSIGN",taskId:"TASK-1",assignee:OTHER,expectedVersion:"a".repeat(64)};
  const plan=await f.interpret();
  f.state.onExecute=async()=>{f.state.admin=false;return{verified:true,erpSite:SITE,erpUser:USER,taskId:"TASK-1"};};
  await assert.rejects(()=>f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true}),{status:403});
  const row=f.db.prepare("SELECT * FROM support_command_intents WHERE request_id=?").get(plan.requestId);
  assert.equal(row.state,"PENDING");assert.equal(row.result_json,null);assert.equal(f.state.executions,1);
});

test("W12 cached team report rechecks unvalidated exception owners after scope revocation",async t=>{
  const f=fixture(t);f.state.admin=true;f.state.next={action:"REPORT",filters:{scope:"TEAM"}};
  const plan=await f.interpret();
  f.state.onExecute=async()=>({complete:true,erpSite:SITE,erpUser:USER,reportHash:"report-sha",totals:{seconds:0},entries:[],
    exceptions:[{kind:"UNVALIDATED_MANUAL",validated:false,erpUser:OTHER,requestId:"manual-unverified-1",reportedSeconds:60}]});
  assert.equal((await f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash})).state,"COMPLETED");
  const previous=f.providers.catalog;f.providers.catalog=async scope=>({...await previous(scope),reportUserIds:[USER]});
  await assert.rejects(()=>f.flow.status(CTX,plan.requestId),{status:403});
});


test("W12 help retains readable history but never reads assignment versions or executes an action",async t=>{
  const f=fixture(t);f.state.admin=true;f.state.next={action:"CLARIFY",question:"Open DevPulse, then My Tasks or Time Reports for the corresponding view."};
  const original=f.providers.catalog;f.providers.catalog=async scope=>({...await original(scope),
    taskIds:["TASK-1","TASK-COMPLETED"],manualTaskIds:["TASK-1","TASK-COMPLETED"]});
  let lookups=0;f.providers.readAssignmentVersion=async()=>{lookups++;throw Error("Help must not inspect assignment versions");};
  const value=await f.interpret({text:"Where do I find my task list? Do not change anything."});
  assert.equal(value.state,"CLARIFY");assert.match(value.plan.question,/My Tasks/);
  assert.equal(value.confirmationRequired,false);assert.equal(lookups,0);assert.equal(f.state.executions,0);
});

test("W12 selected assignment version is bound once by the server before review and confirmation",async t=>{
  const f=fixture(t);f.state.admin=true;f.state.next={action:"ASSIGN",taskId:"TASK-1",assignee:OTHER};
  const ids=[];f.providers.readAssignmentVersion=async(scope,taskId)=>{
    ids.push(taskId);return{verified:true,erpSite:SITE,erpUser:scope.erpUser,taskId,version:"b".repeat(64)};
  };
  const plan=await f.interpret();assert.equal(plan.state,"PLANNED");assert.deepEqual(ids,["TASK-1"]);
  assert.equal(plan.plan.expectedVersion,"b".repeat(64));assert.equal(plan.confirmationRequired,true);
  const saved=f.db.prepare("SELECT plan_json,plan_hash FROM support_command_intents WHERE request_id=?").get(plan.requestId);
  assert.equal(JSON.parse(saved.plan_json).expectedVersion,plan.plan.expectedVersion);assert.equal(saved.plan_hash,plan.planHash);
  await assert.rejects(()=>f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash}),{status:409});
  assert.equal(f.state.executions,0);
  await f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true});
  assert.equal(f.state.lastCommand.input.expectedVersion,"b".repeat(64));assert.deepEqual(ids,["TASK-1"]);
});

test("W12 a readable terminal task is never accepted as an assignment target or looked up",async t=>{
  const f=fixture(t);f.state.admin=true;f.state.next={action:"ASSIGN",taskId:"TASK-1",assignee:OTHER};
  const original=f.providers.catalog;f.providers.catalog=async scope=>({...await original(scope),assignmentTaskIds:[]});
  let lookups=0;f.providers.readAssignmentVersion=async()=>{lookups++;throw Error("Ineligible task");};
  await assert.rejects(()=>f.interpret(),{status:403});assert.equal(lookups,0);assert.equal(f.state.executions,0);
});

test("W12 planner cannot override a fresh authoritative assignment version",async t=>{
  const f=fixture(t);f.state.admin=true;
  f.state.next={action:"REASSIGN",taskId:"TASK-1",assignee:OTHER,reason:"Reviewed handover",expectedVersion:"a".repeat(64)};
  f.providers.readAssignmentVersion=async(scope,taskId)=>({verified:true,erpSite:SITE,erpUser:scope.erpUser,taskId,version:"b".repeat(64)});
  await assert.rejects(()=>f.interpret(),{status:409});assert.equal(f.state.executions,0);
  const saved=f.db.prepare("SELECT state,plan_json FROM support_command_intents").get();
  assert.equal(saved.state,"UNCERTAIN");assert.equal(saved.plan_json,null);
});

test("W12 native version binding rejects wrong site, owner, task and unverified proof",async t=>{
  const f=fixture(t);f.state.admin=true;f.state.next={action:"ASSIGN",taskId:"TASK-1",assignee:OTHER};
  for(const [index,patch]of[{erpSite:"https://foreign.fixture.test"},{erpUser:OTHER},{taskId:"TASK-FOREIGN"},
    {verified:false},{version:"not-a-version"}].entries()){
    f.providers.readAssignmentVersion=async(scope,taskId)=>({verified:true,erpSite:SITE,erpUser:scope.erpUser,taskId,version:"b".repeat(64),...patch});
    await assert.rejects(()=>f.interpret({requestId:"binding-proof-denied-"+index}),{status:502});
  }
  assert.equal(f.state.executions,0);assert.ok(f.db.prepare("SELECT plan_json FROM support_command_intents").all().every(row=>row.plan_json===null));
});

test("W12 Admin revocation during selected native version lookup cannot create an actionable plan",async t=>{
  const f=fixture(t);f.state.admin=true;f.state.next={action:"ASSIGN",taskId:"TASK-1",assignee:OTHER};
  f.providers.readAssignmentVersion=async(scope,taskId)=>{
    f.state.admin=false;return{verified:true,erpSite:SITE,erpUser:scope.erpUser,taskId,version:"b".repeat(64)};
  };
  await assert.rejects(()=>f.interpret(),{status:403});assert.equal(f.state.executions,0);
  assert.equal(f.db.prepare("SELECT plan_json FROM support_command_intents").get().plan_json,null);
});

test("W12 assignment eligibility is rechecked before executing the already reviewed bound version",async t=>{
  const f=fixture(t);f.state.admin=true;f.state.next={action:"ASSIGN",taskId:"TASK-1",assignee:OTHER};
  let lookups=0;f.providers.readAssignmentVersion=async(scope,taskId)=>{lookups++;return{
    verified:true,erpSite:SITE,erpUser:scope.erpUser,taskId,version:"b".repeat(64)};};
  const plan=await f.interpret();const original=f.providers.catalog;
  f.providers.catalog=async scope=>({...await original(scope),assignmentTaskIds:[]});
  await assert.rejects(()=>f.flow.execute(CTX,{requestId:plan.requestId,planHash:plan.planHash,confirmed:true}),{status:403});
  assert.equal(f.state.executions,0);assert.equal(lookups,1);
});

test("W12 assignment catalog cannot advertise a task outside the readable authorized context",async t=>{
  const f=fixture(t);f.state.admin=true;const original=f.providers.catalog;
  f.providers.catalog=async scope=>({...await original(scope),assignmentTaskIds:["TASK-FOREIGN"]});
  await assert.rejects(()=>f.interpret(),{status:503});assert.equal(f.state.plans,0);assert.equal(f.state.executions,0);
});
