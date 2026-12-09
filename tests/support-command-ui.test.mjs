import test from "node:test";
import assert from "node:assert/strict";
import { createSupportCommandController, createSupportSpeechCapture, renderSupportCommands } from "../src/support-command-ui.js";
const SITE="https://command-ui.fixture",USER="worker@example.test",OTHER="other@example.test",HASH="a".repeat(64);
const identity=(admin=false,user=USER)=>({erpSite:SITE,erpUser:user,accountKind:"Staff",
  roles:admin?["Admin","Assignee"]:["Assignee"],
  capabilities:["staff:tasks:read","staff:time:record",...(admin?["admin:manage"]:[])]});
const client={erpSite:SITE,erpUser:USER,accountKind:"Client",roles:["Client"],capabilities:["client:portal"]};
const plan={action:"START",taskId:"TASK-1",activity:"Development",description:"Approved work"};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
function fixture(){
  const calls=[],results=[],accessLost=[],changes=[];
  const state={available:true,handler:null,nextState:"COMPLETED",count:0};
  const planned=(requestId,extra={})=>({requestId,state:"PLANNED",planHash:HASH,plan,confirmationRequired:true,manualFallback:true,...extra});
  const completed=(requestId,extra={})=>planned(requestId,{state:"COMPLETED",result:{
    verified:true,erpSite:SITE,erpUser:USER,id:"TIMER-1",status:"running"},...extra});
  const controller=createSupportCommandController({randomId:()=>"ui-command-request-"+(++state.count),
    request:async(path,options)=>{
      calls.push({path,options:options?structuredClone(options):undefined});
      if(state.handler){const result=await state.handler(path,options);if(result!==undefined)return result;}
      if(path==="/api/support/commands")return{erpSite:SITE,erpUser:USER,available:state.available,manualFallback:true};
      if(path.endsWith("/interpret"))return planned(options.payload.requestId);
      if(path.endsWith("/execute"))return completed(options.payload.requestId,{state:state.nextState});
      if(path.includes("/requests/"))return completed(path.split("/").at(-1));
      throw new Error("Unexpected fixture route");
    },
    onChange:value=>changes.push(value),onAccessLost:error=>accessLost.push(error),onResult:result=>results.push(result),
  });
  return{controller,calls,results,accessLost,changes,state,planned,completed,
    ready:async(admin=false)=>{controller.setIdentity(identity(admin),"fixture-session");await controller.load();}};
}
test("W12 command UI is Staff-only; Admin inherits it and Client receives no controls or requests",async()=>{
  const f=fixture();assert.equal(f.controller.setIdentity(client,"session"),false);
  await f.controller.load();await f.controller.interpret("hello");await f.controller.execute();
  assert.equal(f.calls.length,0);assert.equal(renderSupportCommands(f.controller.getState()),"");
  await f.ready(true);assert.equal(f.controller.getState().authorized,true);
  f.controller.setIdentity(client,"new-session");assert.equal(f.controller.getState().options,null);
  assert.equal(renderSupportCommands(f.controller.getState()),"");
});
test("W12 command UI requires verified availability and a proposed plan before any mutation",async()=>{
  const f=fixture();await f.ready();await f.controller.execute();
  assert.equal(f.calls.filter(row=>row.path.endsWith("/execute")).length,0);
  f.controller.setText("Start my assigned task");
  const receipt=await f.controller.interpret();
  assert.equal(receipt.state,"PLANNED");assert.equal(f.results.length,0);
  const body=f.calls.at(-1).options.payload;
  assert.deepEqual(body,{requestId:receipt.requestId,text:"Start my assigned task",channel:"text"});
  await f.controller.execute();
  assert.deepEqual(f.calls.at(-1).options.payload,{requestId:receipt.requestId,planHash:HASH,confirmed:true});
  assert.equal(f.results.length,1);assert.equal(f.controller.getState().receipt.state,"COMPLETED");
});
test("W12 unavailable or foreign command availability exposes manual fallback without submission",async()=>{
  const f=fixture();f.state.available=false;await f.ready();
  await f.controller.interpret("Start");assert.equal(f.calls.length,1);
  assert.equal(f.controller.getState().pending,null);assert.match(f.controller.getState().error,/Manual controls/i);
  assert.match(renderSupportCommands(f.controller.getState()),/Assigned Tasks, My Time and Time Reports/);
  f.state.handler=async()=>({erpSite:SITE,erpUser:OTHER,available:true,manualFallback:true});
  await f.controller.load();assert.match(f.controller.getState().error,/permissions/);
});
test("W12 wrong request ID or malformed plan hash never enables execute",async()=>{
  for(const patch of[{requestId:"wrong-request-receipt"},{planHash:"bad"}]){
    const f=fixture();await f.ready();
    f.state.handler=async(path,options)=>path.endsWith("/interpret")?f.planned(options.payload.requestId,patch):undefined;
    await f.controller.interpret("Start");assert.equal(f.controller.getState().receipt,null);
    await f.controller.execute();assert.equal(f.calls.filter(row=>row.path.endsWith("/execute")).length,0);
  }
});
test("W12 changed reviewed plan or hash is rejected after dispatch and retains exact pending request",async()=>{
  for(const patch of[{planHash:"b".repeat(64)},{plan:{...plan,taskId:"FOREIGN-TASK"}}]){
    const f=fixture();await f.ready();const receipt=await f.controller.interpret("Start");
    f.state.handler=async(path,options)=>path.endsWith("/execute")?f.completed(options.payload.requestId,patch):undefined;
    await f.controller.execute();assert.equal(f.results.length,0);
    assert.equal(f.controller.getState().receipt.state,"PENDING");
    assert.equal(f.controller.getState().receipt.planHash,HASH);
    assert.equal(f.controller.getState().pending.requestId,receipt.requestId);
    assert.equal(f.controller.newRequest(),false);
  }
});
test("W12 foreign or unverified native success is not displayed as completed",async()=>{
  for(const result of[{verified:true,erpSite:SITE,erpUser:OTHER},
    {verified:false,erpSite:SITE,erpUser:USER},{verified:true,erpSite:"https://foreign.fixture",erpUser:USER}]){
    const f=fixture();await f.ready();await f.controller.interpret("Start");
    f.state.handler=async(path,options)=>path.endsWith("/execute")?f.completed(options.payload.requestId,{result}):undefined;
    await f.controller.execute();assert.equal(f.results.length,0);
    assert.equal(f.controller.getState().receipt.state,"PENDING");assert.match(f.controller.getState().error,/verified/);
    assert.ok(!renderSupportCommands(f.controller.getState()).includes("<p>Verified result</p>"));
  }
});
test("W12 network uncertainty recovers original receipt using GET without repeat execute or new UUID",async()=>{
  const f=fixture();await f.ready();const receipt=await f.controller.interpret("Start");
  f.state.handler=async path=>{if(path.endsWith("/execute")||path.includes("/requests/"))throw new Error("Network acknowledgement lost");};
  await f.controller.execute();assert.equal(f.controller.getState().receipt.state,"PENDING");
  assert.equal(f.controller.newRequest(),false);assert.equal(f.controller.setText("Changed command"),false);
  await f.controller.execute();assert.equal(f.calls.filter(row=>row.path.endsWith("/execute")).length,1);
  f.state.handler=null;await f.controller.checkStatus();
  assert.equal(f.calls.at(-1).path,"/api/support/commands/requests/"+receipt.requestId);
  assert.equal(f.calls.at(-1).options,undefined);assert.equal(f.state.count,1);
  assert.equal(f.controller.getState().receipt.state,"COMPLETED");assert.equal(f.results.length,1);
  assert.equal(f.controller.newRequest(),true);assert.equal(f.controller.getState().text,"");
});
test("W12 pending server proof stays pending until a verified status receipt arrives",async()=>{
  const f=fixture();await f.ready();await f.controller.interpret("Start");f.state.nextState="PENDING";
  await f.controller.execute();assert.equal(f.results.length,0);
  assert.equal(f.controller.getState().receipt.state,"PENDING");assert.equal(f.controller.newRequest(),false);
  await f.controller.checkStatus();assert.equal(f.controller.getState().receipt.state,"COMPLETED");
});
test("W12 stale async responses are discarded after user, token or Client identity changes",async()=>{
  for(const replacement of[()=>identity(false,OTHER),()=>client,()=>identity()]){
    const f=fixture();await f.ready();const wait=deferred();
    f.state.handler=async(path,options)=>path.endsWith("/interpret")?wait.promise:undefined;
    const loading=f.controller.interpret("Original owner command");const id=f.controller.getState().pending.requestId;
    f.controller.setIdentity(replacement(),"replacement-session");
    wait.resolve(f.planned(id));await loading;
    assert.equal(f.controller.getState().receipt,null);assert.equal(f.controller.getState().pending,null);
    assert.equal(f.results.length,0);
  }
});
test("W12 typed English Urdu and Roman Urdu use unchanged text transport and remain transient",async t=>{
  const saved=new Map();
  for(const name of["localStorage","sessionStorage"]){
    saved.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
    Object.defineProperty(globalThis,name,{configurable:true,get(){throw new Error("Transcripts must not enter browser storage");}});
  }
  t.after(()=>{for(const[name,descriptor]of saved){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];}});
  for(const text of["Start assigned task","میرا تفویض کردہ کام شروع کریں","Mera assigned kaam shuru karo"]){
    const f=fixture();await f.ready();assert.equal(f.controller.setText(text,"text"),true);await f.controller.interpret();
    assert.equal(f.calls.at(-1).options.payload.text,text);assert.equal(f.calls.at(-1).options.payload.channel,"text");
    f.controller.clear();assert.equal(f.controller.getState().text,"");assert.equal(f.controller.getState().pending,null);
    assert.equal(f.controller.getState().receipt,null);
  }
});
test("W12 permission errors invoke access loss and rendering escapes command text and results",async()=>{
  const f=fixture();await f.ready();f.state.handler=async()=>{throw Object.assign(new Error("Permission changed"),{status:403});};
  await f.controller.interpret("Start");assert.equal(f.accessLost.length,1);
  const html=renderSupportCommands({authorized:true,busy:false,options:{available:true},text:"<script>bad</script>",
    language:"en-US",error:"<img onerror=x>",pending:{requestId:"safe-request"},receipt:{state:"PLANNED",
      plan:{action:"CLARIFY",question:"<svg onload=bad>"},planHash:HASH}});
  assert.ok(!html.includes("<script>"));assert.ok(!html.includes("<img "));
  // Trusted workspace icons may contain SVG; untrusted event-handler markup must remain escaped.
  assert.doesNotMatch(html, /<svg\b[^>]*\bonload\s*=/i);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/&lt;img onerror=x&gt;/);
  assert.match(html,/&lt;svg onload=bad&gt;/);
});
test("W12 language selection stays fixed while recording and invalid languages are ignored",async()=>{
  const f=fixture();await f.ready();f.controller.language("ur-PK");
  assert.equal(f.controller.getState().language,"ur-PK");
  f.controller.recording(true);f.controller.language("en-US");assert.equal(f.controller.getState().language,"ur-PK");
  f.controller.recording(false);f.controller.language("invalid");assert.equal(f.controller.getState().language,"ur-PK");
  f.controller.language("en-US");assert.equal(f.controller.getState().language,"en-US");
});

function speechFixture(options={}){
  const instances=[],states=[],texts=[],errors=[];
  class Recognition{
    constructor(){instances.push(this);this.starts=0;this.stops=0;this.aborts=0;}
    start(){this.starts++;if(options.startThrows)throw new Error("Synthetic start failure");this.onstart?.();}
    stop(){this.stops++;if(options.stopThrows)throw new Error("Synthetic stop failure");this.onend?.();}
    abort(){this.aborts++;}
    final(text){const row={0:{transcript:text},isFinal:true};this.onresult?.({resultIndex:0,results:[row]});}
  }
  const capture=createSupportSpeechCapture({Recognition:options.unsupported?undefined:Recognition,
    onState:value=>states.push(value),onText:(text,requested)=>texts.push({text,requested}),onError:value=>errors.push(value)});
  return{capture,instances,states,texts,errors};
}
test("W12 speech uses first tap to record and second tap to stop before returning final Urdu text",()=>{
  const f=speechFixture();f.capture.toggle("ur-PK");const rec=f.instances[0];
  assert.equal(rec.lang,"ur-PK");assert.equal(rec.continuous,true);assert.equal(rec.interimResults,false);
  rec.final("میرا کام");assert.deepEqual(f.texts,[]);assert.equal(f.states.at(-1),true);
  f.capture.toggle("ur-PK");assert.equal(rec.starts,1);assert.equal(rec.stops,1);
  assert.deepEqual(f.texts,[{text:"میرا کام",requested:true}]);assert.equal(f.states.at(-1),false);
});
test("W12 speech natural end is distinguishable from explicit stop and does not claim owner confirmation",()=>{
  const f=speechFixture();f.capture.toggle("en-US");const rec=f.instances[0];
  rec.final("Start my task");rec.onend();
  assert.deepEqual(f.texts,[{text:"Start my task",requested:false}]);assert.equal(rec.stops,0);
});
test("W12 speech abort clears transcript and ignores late events from the previous identity",()=>{
  const f=speechFixture();f.capture.toggle("en-US");const rec=f.instances[0];
  rec.final("Old private words");f.capture.abort();rec.final("Late words");rec.onend();
  assert.equal(rec.aborts,1);assert.deepEqual(f.texts,[]);
  f.capture.toggle("en-US");f.instances[1].final("New words");f.capture.toggle("en-US");
  assert.deepEqual(f.texts,[{text:"New words",requested:true}]);
});
test("W12 unsupported devices languages microphone denial and recognition failure retain text fallback",()=>{
  const unsupported=speechFixture({unsupported:true});unsupported.capture.toggle("en-US");
  assert.equal(unsupported.capture.supported,false);assert.match(unsupported.errors[0],/Type your command/);
  const language=speechFixture();language.capture.toggle("invalid");assert.equal(language.instances.length,0);
  for(const code of["not-allowed","audio-capture","network","no-speech"]){
    const f=speechFixture();f.capture.toggle("en-US");const rec=f.instances[0];rec.final("Transient");
    rec.onerror({error:code});rec.onend();assert.equal(rec.aborts,1);assert.deepEqual(f.texts,[]);
    assert.equal(f.states.at(-1),false);assert.ok(f.errors.length>0);
  }
});
test("W12 excessive audio text or recognition start and stop errors never submit partial transcripts",()=>{
  const long=speechFixture();long.capture.toggle("en-US");long.instances[0].final("a".repeat(6001));
  long.instances[0].onend();assert.equal(long.instances[0].aborts,1);assert.deepEqual(long.texts,[]);
  assert.match(long.errors[0],/too long/);
  for(const options of[{startThrows:true},{stopThrows:true}]){
    const f=speechFixture(options);assert.doesNotThrow(()=>f.capture.toggle("en-US"));
    if(options.stopThrows){f.instances[0].final("Unconfirmed");assert.doesNotThrow(()=>f.capture.toggle("en-US"));}
    assert.deepEqual(f.texts,[]);assert.ok(f.errors.length>0);assert.equal(f.states.at(-1),false);
  }
});
test("W12 speech ignores interim recognition and exposes empty recording as manual input fallback",()=>{
  const f=speechFixture();f.capture.toggle("en-US");const rec=f.instances[0];
  rec.onresult({resultIndex:0,results:[{0:{transcript:"unconfirmed interim"},isFinal:false}]});
  f.capture.toggle("en-US");assert.deepEqual(f.texts,[]);assert.match(f.errors[0],/No words captured/);
});

test("saved command lookup retrieves its existing help receipt with one GET and no new request",async()=>{
  const f=fixture();await f.ready();const id="saved-help-request-123";
  f.state.handler=async path=>path.endsWith("/requests/"+id)?{
    requestId:id,state:"CLARIFY",planHash:HASH,plan:{action:"CLARIFY",question:"Open My Tasks or Time Reports."},
    confirmationRequired:false,manualFallback:true}:undefined;
  const offset=f.calls.length,receipt=await f.controller.recoverRequest("  "+id+"  ");
  assert.equal(receipt.state,"CLARIFY");assert.equal(f.calls.length,offset+1);
  assert.deepEqual(f.calls.at(-1),{path:"/api/support/commands/requests/"+id,options:undefined});
  assert.equal(f.state.count,0);assert.equal(f.results.length,0);
  assert.deepEqual(f.controller.getState().pending,{requestId:id,recoveryOnly:true});
  assert.equal(f.controller.getState().recoveryRequestId,id);
  const html=renderSupportCommands(f.controller.getState());
  assert.match(html,/Open My Tasks or Time Reports\./);assert.match(html,/data-command-status/);
  assert.doesNotMatch(html,/data-support-command-form|data-command-execute|data-support-command-recovery-form/);
  await f.controller.interpret("Do the same request again");
  assert.equal(f.calls.length,offset+1);assert.equal(f.state.count,0);
  assert.match(f.controller.getState().error,/saved request is open for status checks/);
  await f.controller.checkStatus();assert.equal(f.calls.at(-1).path,"/api/support/commands/requests/"+id);
});

test("recovered command plans require their existing explicit review and confirmation before execution",async()=>{
  const f=fixture();await f.ready();const id="saved-planned-request-123";
  f.state.handler=async path=>path.endsWith("/requests/"+id)?f.planned(id):undefined;
  await f.controller.recoverRequest(id);
  assert.equal(f.controller.getState().receipt.state,"PLANNED");assert.equal(f.results.length,0);
  assert.equal(f.calls.filter(row=>row.path.endsWith("/interpret")||row.path.endsWith("/execute")).length,0);
  assert.match(renderSupportCommands(f.controller.getState()),/Confirm and run this action/);
  await f.controller.execute();
  assert.equal(f.calls.filter(row=>row.path.endsWith("/execute")).length,1);
  assert.deepEqual(f.calls.at(-1).options.payload,{requestId:id,planHash:HASH,confirmed:true});
  assert.equal(f.controller.getState().receipt.state,"COMPLETED");assert.equal(f.results.length,1);
  assert.equal(f.state.count,0);
});

test("saved command lookup validates the request reference and never replaces another retained command",async()=>{
  for(const id of[null,123,"short","../private-request-123","a".repeat(91),"request id with spaces"]){
    const f=fixture();await f.ready();const offset=f.calls.length;
    await f.controller.recoverRequest(id);
    assert.equal(f.calls.length,offset);assert.equal(f.controller.getState().pending,null);
    assert.match(f.controller.getState().error,/valid Request ID/);
  }
  const f=fixture();await f.ready();const original=await f.controller.interpret("Start current work"),offset=f.calls.length;
  await f.controller.recoverRequest("different-saved-request-123");
  assert.equal(f.calls.length,offset);assert.equal(f.controller.getState().pending.requestId,original.requestId);
  assert.equal(f.controller.getState().receipt.requestId,original.requestId);
  assert.match(f.controller.getState().error,/current request/);
});

test("missing or forbidden saved command receipts remain honest errors with the typed ID retained",async()=>{
  for(const status of[404,403]){
    const f=fixture();await f.ready();const id="saved-request-not-readable";
    f.state.handler=async path=>{if(path.includes("/requests/"))throw Object.assign(new Error(status===404?"Command request not found.":"Current receipt access denied."),{status});};
    const value=await f.controller.recoverRequest(id),state=f.controller.getState();
    assert.equal(value,null);assert.equal(state.pending,null);assert.equal(state.receipt,null);
    assert.equal(state.recoveryRequestId,id);assert.equal(f.results.length,0);assert.equal(f.state.count,0);
    assert.match(state.error,status===404?/not found/:/access denied/);
    assert.equal(f.accessLost.length,status===403?1:0);
    const html=renderSupportCommands(state);
    assert.match(html,/data-support-command-recovery-form/);assert.match(html,new RegExp('value="'+id+'"'));
    assert.doesNotMatch(html,/Verified result|data-command-execute/);
  }
});

test("saved command lookup rejects mismatched receipts and never adopts unverified native success",async()=>{
  const id="saved-request-result-123";
  for(const patch of[{requestId:"another-saved-request"},{planHash:"invalid"},
    {result:{verified:true,erpSite:SITE,erpUser:OTHER}},
    {result:{verified:true,erpSite:"https://foreign.fixture",erpUser:USER}},
    {result:{verified:false,erpSite:SITE,erpUser:USER}}]){
    const f=fixture();await f.ready();
    f.state.handler=async path=>path.includes("/requests/")?f.completed(id,patch):undefined;
    await f.controller.recoverRequest(id);
    assert.equal(f.controller.getState().pending,null);assert.equal(f.controller.getState().receipt,null);
    assert.equal(f.results.length,0);assert.ok(f.controller.getState().error);assert.equal(f.state.count,0);
    assert.equal(f.calls.filter(row=>row.options?.method==="POST").length,0);
  }
  const f=fixture();await f.ready();await f.controller.recoverRequest(id);
  assert.equal(f.results.length,1);assert.equal(f.results[0].requestId,id);
  assert.equal(f.controller.getState().receipt.state,"COMPLETED");
  assert.equal(f.controller.getState().receipt.result.erpUser,USER);
  assert.match(renderSupportCommands(f.controller.getState()),/Verified result/);
  assert.equal(f.calls.filter(row=>row.options?.method==="POST").length,0);
});

test("saved command recovery uses current Staff identity and discards responses after account changes",async()=>{
  const id="saved-request-account-bound";
  for(const replacement of[()=>identity(false,OTHER),()=>client,()=>identity()]){
    const f=fixture();await f.ready();const delayed=deferred();
    f.state.handler=async path=>path.includes("/requests/")?delayed.promise:undefined;
    const pending=f.controller.recoverRequest(id);
    f.controller.setIdentity(replacement(),"replacement-session");
    delayed.resolve(f.completed(id));await pending;
    assert.equal(f.controller.getState().pending,null);assert.equal(f.controller.getState().receipt,null);
    assert.equal(f.controller.getState().recoveryRequestId,"");assert.equal(f.results.length,0);
  }
  const f=fixture();f.controller.setIdentity(client,"client-session");
  await f.controller.recoverRequest(id);assert.equal(f.calls.length,0);
  assert.equal(renderSupportCommands(f.controller.getState()),"");
});

test("saved command lookup preserves pending server state without automatic execution or resubmission",async()=>{
  for(const state of["PLANNING","UNCERTAIN","EXECUTING","PENDING"]){
    const f=fixture();await f.ready();const id="saved-pending-request-"+state;
    f.state.handler=async path=>path.includes("/requests/")?{
      requestId:id,state,plan:null,planHash:null,result:null,manualFallback:true,confirmationRequired:false}:undefined;
    await f.controller.recoverRequest(id);
    assert.equal(f.controller.getState().receipt.state,state);assert.equal(f.results.length,0);
    await f.controller.execute();await f.controller.interpret("Try again");
    assert.equal(f.calls.filter(row=>row.options?.method==="POST").length,0);assert.equal(f.state.count,0);
    if(state!=="UNCERTAIN")assert.equal(f.controller.newRequest(),false);
    assert.doesNotMatch(renderSupportCommands(f.controller.getState()),/Verified result|data-command-execute/);
  }
});

test("saved command lookup stores no browser transcript or credential and renders an escaped reference",async t=>{
  const saved=new Map();
  for(const name of["localStorage","sessionStorage"]){
    saved.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
    Object.defineProperty(globalThis,name,{configurable:true,get(){throw new Error("Recovery must not access browser storage");}});
  }
  t.after(()=>{for(const[name,descriptor]of saved){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];}});
  const f=fixture();await f.ready();await f.controller.recoverRequest("saved-no-storage-request");
  assert.equal(f.controller.getState().pending.recoveryOnly,true);assert.equal(f.controller.getState().text,"");
  assert.equal(f.controller.getState().pending.text,undefined);assert.equal(f.controller.getState().pending.channel,undefined);
  f.controller.newRequest();assert.equal(f.controller.getState().recoveryRequestId,"");
  const html=renderSupportCommands({...f.controller.getState(),recoveryRequestId:'"><img src=x onerror=bad>'});
  assert.match(html,/data-support-command-recovery-form/);assert.match(html,/minlength="12" maxlength="90"/);
  assert.match(html,/&quot;&gt;&lt;img/);assert.doesNotMatch(html,/<img src=x/);
});

test("saved request input pattern compiles with browser v semantics and rejects invalid references",async()=>{
  const f=fixture();await f.ready();const html=renderSupportCommands(f.controller.getState());
  const pattern=html.match(/name="requestId"[^>]*pattern="([^"]+)"/)?.[1];
  assert.ok(pattern,"The rendered lookup input must include its native constraint");
  // HTML pattern uses Unicode sets and matches the complete field value.
  const constraint=new RegExp("^(?:"+pattern+")$","v");
  for(const value of["c45985eb-3199-457d-87d4-51641eb02d89","saved_request-123","a".repeat(90)])assert.equal(constraint.test(value),true);
  for(const value of["short","saved/request-123","saved!request-123","saved[request]123","saved request 123","a".repeat(91)])assert.equal(constraint.test(value),false);
});

test("recovered clarification requires a bounded question and stored plan hash before display",async()=>{
  const id="saved-malformed-help-123",base={requestId:id,state:"CLARIFY",planHash:HASH,
    plan:{action:"CLARIFY",question:"Open My Tasks."},manualFallback:true,confirmationRequired:false};
  for(const patch of[{plan:null},{plan:{action:"START",question:"Open My Tasks."}},
    {plan:{action:"CLARIFY",question:"   "}},{plan:{action:"CLARIFY",question:123}},
    {plan:{action:"CLARIFY",question:"a".repeat(501)}},{planHash:null},{planHash:"invalid"}]){
    const f=fixture();await f.ready();
    f.state.handler=async path=>path.includes("/requests/")?{...base,...patch}:undefined;
    await f.controller.recoverRequest(id);
    assert.equal(f.controller.getState().pending,null);assert.equal(f.controller.getState().receipt,null);
    assert.match(f.controller.getState().error,/saved clarification is incomplete/);
    assert.equal(f.results.length,0);assert.equal(f.calls.filter(row=>row.options?.method==="POST").length,0);
  }
  const f=fixture();await f.ready();
  f.state.handler=async path=>path.includes("/requests/")?{...base,state:"PLANNING",plan:null,planHash:null}:undefined;
  await f.controller.recoverRequest(id);
  f.state.handler=async path=>path.includes("/requests/")?{...base,plan:{action:"CLARIFY",question:""}}:undefined;
  await f.controller.checkStatus();
  assert.equal(f.controller.getState().receipt.state,"PLANNING");
  assert.match(f.controller.getState().error,/saved clarification is incomplete/);
});

test("unavailable command workflow offers no new saved-request lookup because its status route is unavailable",async()=>{
  const f=fixture();f.state.available=false;await f.ready();
  const before=f.calls.length;
  await f.controller.recoverRequest("saved-unavailable-request");
  assert.equal(f.calls.length,before);assert.equal(f.controller.getState().pending,null);
  assert.match(f.controller.getState().error,/lookup is not available/);
  const html=renderSupportCommands(f.controller.getState());
  assert.doesNotMatch(html,/data-support-command-recovery-form|data-support-command-form/);
  assert.match(html,/Refresh availability/);
});

const notExecuted = (f, requestId, reasonCode="PRE_EXECUTION_VALIDATION_FAILED", patch={}) => f.planned(requestId, {state:"UNCERTAIN",
  result:{erpSite:SITE,erpUser:USER,requestId,outcome:"NOT_EXECUTED",reasonCode,executionNotDispatched:true,
    message:"No action was dispatched.",...patch}});
test("proven planning and pre-execution failures offer a new request without claiming native success",async()=>{
  for(const reason of["PLANNING_EXPIRED","PLAN_VALIDATION_FAILED","PRE_EXECUTION_VALIDATION_FAILED","PLANNING_FAILED"]){
    const f=fixture();await f.ready();
    f.state.handler=async(path,options)=>path.endsWith("/interpret")?notExecuted(f,options.payload.requestId,reason):undefined;
    await f.controller.interpret("Review request");
    const value=f.controller.getState();assert.equal(value.notExecuted.reasonCode,reason);
    assert.match(renderSupportCommands(value),reason==="PLANNING_EXPIRED"?/Planning expired/:/Request was not run/);
    assert.equal(f.results.length,0);assert.equal(f.controller.newRequest(),true);
    assert.equal(f.calls.filter(item=>item.path.endsWith("/execute")).length,0);
  }
});
test("a rejected execute performs one exact status read and only proven nonexecution unlocks a new request",async()=>{
  const f=fixture();await f.ready();const receipt=await f.controller.interpret("Start assigned work");
  f.state.handler=async path=>{
    if(path.endsWith("/execute"))throw Object.assign(new Error("Activity failed validation"),{status:422});
    if(path.includes("/requests/"))return notExecuted(f,receipt.requestId);
  };
  await f.controller.execute();assert.equal(f.controller.getState().notExecuted.reasonCode,"PRE_EXECUTION_VALIDATION_FAILED");
  assert.equal(f.controller.newRequest(),true);assert.equal(f.results.length,0);
  assert.equal(f.calls.filter(item=>item.path.endsWith("/execute")).length,1);
  assert.equal(f.calls.filter(item=>item.path.includes("/requests/")).length,1);
  assert.equal(f.calls.at(-1).path,"/api/support/commands/requests/"+receipt.requestId);
});
test("foreign, missing, contradictory or unknown nonexecution proof cannot unlock an uncertain execution",async()=>{
  for(const patch of[{erpUser:OTHER},{erpSite:"https://foreign.fixture"},{requestId:"another-request"},
    {executionNotDispatched:false},{outcome:"PENDING"},{reasonCode:"UNKNOWN"},{verified:true}]){
    const f=fixture();await f.ready();const receipt=await f.controller.interpret("Start assigned work");
    f.state.handler=async path=>{
      if(path.endsWith("/execute"))throw Object.assign(new Error("Unconfirmed request"),{status:422});
      if(path.includes("/requests/"))return notExecuted(f,receipt.requestId,"PRE_EXECUTION_VALIDATION_FAILED",patch);
    };
    await f.controller.execute();assert.equal(f.controller.getState().receipt.state,"PENDING");
    assert.equal(f.controller.getState().notExecuted,null);assert.equal(f.controller.newRequest(),false);assert.equal(f.results.length,0);
  }
});
test("authorization errors skip automatic lookup and late failure lookups cannot cross identity",async()=>{
  const denied=fixture();await denied.ready();await denied.controller.interpret("Start");
  denied.state.handler=async()=>{throw Object.assign(new Error("Role changed"),{status:403});};
  await denied.controller.execute();assert.equal(denied.accessLost.length,1);
  assert.equal(denied.calls.filter(item=>item.path.includes("/requests/")).length,0);
  const f=fixture();await f.ready();const receipt=await f.controller.interpret("Start"),gate=deferred(),started=deferred();
  f.state.handler=async path=>{if(path.endsWith("/execute"))throw new Error("Connection lost");
    if(path.includes("/requests/")){started.resolve();return gate.promise;}};
  const running=f.controller.execute();await started.promise;f.controller.setIdentity(identity(false,OTHER),"new-account");
  gate.resolve(notExecuted(f,receipt.requestId));await running;
  assert.equal(f.controller.getState().receipt,null);assert.equal(f.controller.getState().notExecuted,null);assert.equal(f.results.length,0);
});

test("Assistant typing updates current state without repainting and survives language/availability changes",async()=>{
  const f=fixture();await f.ready();const changes=f.changes.length;
  assert.equal(f.controller.setText("Mera unfinished request اردو", "text", {notify:false}),true);
  assert.equal(f.controller.setRecoveryText("saved-request-draft"),true);assert.equal(f.changes.length,changes);
  f.controller.language("ur-PK");await f.controller.load();
  const state=f.controller.getState();assert.equal(state.text,"Mera unfinished request اردو");assert.equal(state.language,"ur-PK");
  assert.equal(state.recoveryRequestId,"saved-request-draft");assert.match(renderSupportCommands(state),/Mera unfinished request اردو/);
  assert.equal(f.calls.filter(call=>call.options?.method==="POST").length,0);
  await f.controller.interpret();assert.equal(f.controller.setText("must not rewrite pending", "text", {notify:false}),false);
  assert.equal(f.controller.setRecoveryText("other-request"),false);
  f.controller.setIdentity(identity(false,OTHER),"new-session");assert.equal(f.controller.getState().text,"");assert.equal(f.controller.getState().recoveryRequestId,"");
});
