import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSupportTaskStatusWorkflow, supportTaskStatusError,
  supportTaskStatusPublicError, supportTaskStatusRevisionKey,
} from "../server/support-task-status.js";

const SITE="https://erp.status-fixture.test", STAFF="staff@fixture.test", OTHER="other@fixture.test", ADMIN="admin@fixture.test";
const TASK="TASK-STATUS-1", PROJECT="PROJECT-STATUS-1", COMPANY="Status fixture company";
const CTX=Object.freeze({erpSite:SITE,erpUser:STAFF});
const ADMIN_CTX=Object.freeze({erpSite:SITE,erpUser:ADMIN});
const uuid=n=>"00000000-0000-4000-8000-"+n.toString(16).padStart(12,"0");
const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const copy=value=>JSON.parse(JSON.stringify(value));
const denied=()=>Object.assign(Error("Synthetic current access revoked"),{status:403});
const initialTask=id=>({erpSite:SITE,taskId:id,projectId:PROJECT,company:COMPANY,status:"Working",
  modified:"2026-12-05 09:00:00.123456",assigned:new Set([STAFF,OTHER])});
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),"support-status-workflow-")),path=join(dir,"workflow.sqlite"),handles=[];
  const state={now:Date.UTC(2026,11,5,9),revision:0,actors:new Map([[STAFF,false],[OTHER,false],[ADMIN,true]]),
    tasks:new Map([[TASK,initialTask(TASK)]]),puts:[],reads:[],settled:[],adminScope:true};
  let db;
  const open=()=>{db=new DatabaseSync(path);handles.push(db);return db;};
  const authorize=async ctx=>{
    if(ctx.erpSite!==SITE||!state.actors.has(ctx.erpUser))throw denied();
    return{erpSite:SITE,erpUser:ctx.erpUser,isSupportAdmin:state.actors.get(ctx.erpUser)};
  };
  const observe=task=>({erpSite:SITE,taskId:task.taskId,projectId:task.projectId,company:task.company,
    status:task.status,modified:task.modified});
  const nextRevision=()=>new Date(Date.UTC(2026,11,5,10)+1000*(++state.revision)).toISOString().slice(0,19).replace("T"," ")+".654321";
  const apply=op=>{
    const task=state.tasks.get(op.taskId);
    if(task.modified!==op.intent.expectedModified)throw Object.assign(Error("Synthetic native optimistic conflict"),
      {status:417,upstreamExceptionType:"TimestampMismatchError"});
    task.status=op.intent.status;task.modified=nextRevision();
    if(["Completed","Cancelled"].includes(task.status))task.assigned.clear();
    return observe(task);
  };
  const providers={
    authorizeActor:authorize,
    async authorizeTask(ctx,id){
      await authorize(ctx);const task=state.tasks.get(id);
      if(!task||(!state.actors.get(ctx.erpUser)&&!task.assigned.has(ctx.erpUser))||
        state.actors.get(ctx.erpUser)&&!state.adminScope)throw supportTaskStatusError("TASK_STATUS_ACCESS_DENIED");
      return{...observe(task),erpUser:ctx.erpUser};
    },
    async prepareChange(ctx,op){
      if(state.prepare)await state.prepare(ctx,op);
      await authorize(ctx);
      const task=state.tasks.get(op.taskId);
      if(!task||task.projectId!==op.projectId||task.company!==op.company)throw supportTaskStatusError("TASK_STATUS_SCOPE_CHANGED");
      if(task.status!==op.intent.expectedStatus||task.modified!==op.intent.expectedModified)
        throw supportTaskStatusError("TASK_STATUS_VERSION_CONFLICT");
    },
    async dispatchChange(ctx,op,hooks){
      if(state.dispatch)return state.dispatch(ctx,op,hooks);
      await authorize(ctx);
      if(state.admissionError)throw state.admissionError;
      hooks.beforeDispatch();
      state.puts.push({erpUser:op.erpUser,taskId:op.taskId,body:{status:op.intent.status,modified:op.intent.expectedModified}});
      if(state.nativeError)throw state.nativeError;
      const observed=apply(op);
      if(state.loseAck)throw new TypeError("Synthetic lost acknowledgement");
      return observed;
    },
    async readReceiptTask(ctx,op,{admin}={}){
      await authorize(ctx);state.reads.push({actor:ctx.erpUser,original:op.erpUser,requestId:op.requestId,admin:Boolean(admin)});
      if(state.read) return state.read(ctx,op,{admin});
      if(admin&&!state.adminScope)throw denied();
      const task=state.tasks.get(op.taskId);
      if(!task||task.projectId!==op.projectId||task.company!==op.company)throw denied();
      return observe(task);
    },
    async getTaskAccess(ctx,op){
      await authorize(ctx);const task=state.tasks.get(op.taskId);
      return task&&task.projectId===op.projectId&&task.company===op.company&&
        (state.actors.get(ctx.erpUser)?state.adminScope:task.assigned.has(ctx.erpUser))?"ALLOWED":"DENIED";
    },
    onSettled(op){state.settled.push(copy(op));},
  };
  const make=connection=>createSupportTaskStatusWorkflow({db:connection,erpSite:SITE,clock:()=>state.now,providers,preparationLeaseMs:1000});
  let workflow=make(open());
  t.after(()=>{for(const handle of handles)try{handle.close();}catch{}rmSync(dir,{recursive:true,force:true});});
  return{state,providers,observe,apply,nextRevision,get db(){return db;},get workflow(){return workflow;},
    body:(n=1,status="Completed",id=TASK)=>({requestId:uuid(n),status,expectedStatus:state.tasks.get(id).status,
      expectedModified:state.tasks.get(id).modified}),
    row:(n=1,actor=STAFF)=>db.prepare("SELECT * FROM support_task_status_requests WHERE erp_site=? AND erp_user=? AND request_id=?")
      .get(SITE,actor,uuid(n)),
    reopen(){db.close();workflow=make(open());return workflow;},
    second(){const connection=new DatabaseSync(path);handles.push(connection);return make(connection);},
  };
}

test("Completed and Cancelled receipts survive native ToDo closure, process reopen and same-request retry without another PUT",async t=>{
  for(const status of ["Completed","Cancelled"])await t.test(status,async child=>{
    const f=fixture(child),body=f.body(1,status),result=await f.workflow.change(CTX,TASK,body);
    assert.equal(result.httpStatus,200);assert.equal(result.receipt.state,"VERIFIED");
    assert.equal(result.receipt.attribution,"THIS_REQUEST");assert.equal(result.receipt.evidence,"NATIVE_RESPONSE");
    assert.equal(result.receipt.taskAccess,"DENIED");assert.equal(f.state.tasks.get(TASK).assigned.size,0);
    assert.deepEqual(f.state.puts[0].body,{status,modified:body.expectedModified});
    const original=copy(result.receipt);f.reopen();
    assert.deepEqual((await f.workflow.get(CTX,body.requestId)).receipt,original);
    assert.deepEqual((await f.workflow.change(CTX,TASK,body)).receipt,original);
    assert.equal(f.state.puts.length,1);
    assert.equal((await f.workflow.list(CTX)).requests[0].requestId,body.requestId);
    assert.deepEqual(f.workflow.readiness(),{verified:true,complete:true,zeroWork:true,pendingRequests:0,activeFences:0});
    for(const patch of [{status:"Open"},{expectedStatus:"Open"},{expectedModified:"2026-12-05 09:00:00.123455"}])
      await assert.rejects(()=>f.workflow.change(CTX,TASK,{...body,...patch}),{code:"TASK_STATUS_REQUEST_REUSED"});
  });
});
test("concurrent instances share one preparation/fence and exact immutable request identity",async t=>{
  const f=fixture(t),entered=defer(),release=defer(),body=f.body();f.state.prepare=async()=>{entered.resolve();await release.promise;};
  const first=f.workflow.change(CTX,TASK,body);await entered.promise;
  const other=f.second(),same=await other.change(CTX,TASK,body);
  assert.equal(same.receipt.state,"PREPARING");assert.equal(same.httpStatus,202);
  await assert.rejects(()=>other.change(CTX,TASK,{...body,requestId:uuid(2)}),{code:"TASK_STATUS_TASK_BUSY"});
  await assert.rejects(()=>other.change({...CTX,erpUser:OTHER},TASK,{...body,requestId:uuid(3)}),{code:"TASK_STATUS_TASK_BUSY"});
  assert.equal(f.state.puts.length,0);assert.throws(()=>other.captureTimeGuard(TASK));
  release.resolve();assert.equal((await first).receipt.state,"VERIFIED");assert.equal(f.state.puts.length,1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_task_status_requests").get().n,1);
});
test("expired preparation is durable NOT_EXECUTED and a late dispatch callback cannot reach fetch",async t=>{
  const f=fixture(t),entered=defer(),release=defer(),body=f.body();f.state.prepare=async()=>{entered.resolve();await release.promise;};
  const before=f.workflow.captureTimeGuard(TASK),work=f.workflow.change(CTX,TASK,body);await entered.promise;f.state.now+=1001;
  const expired=(await f.workflow.get(CTX,body.requestId)).receipt;
  assert.equal(expired.state,"NOT_EXECUTED");assert.equal(expired.code,"TASK_STATUS_PREPARATION_EXPIRED");
  assert.equal(expired.dispatchedAt,null);assert.equal(f.state.puts.length,0);
  assert.throws(()=>f.workflow.assertTimeGuard(TASK,before));
  release.resolve();assert.equal((await work).receipt.state,"NOT_EXECUTED");assert.equal(f.state.puts.length,0);
  f.state.prepare=null;assert.equal((await f.workflow.change(CTX,TASK,body)).receipt.state,"NOT_EXECUTED");
  const fresh=await f.workflow.change(CTX,TASK,f.body(2));assert.equal(fresh.receipt.state,"VERIFIED");
  assert.equal(f.state.puts.length,1);
});
test("admission failures before the private callback are not dispatched; late callback after expiry remains fenced out",async t=>{
  const f=fixture(t),body=f.body();
  f.state.admissionError=supportTaskStatusError("TASK_STATUS_NOT_ENABLED");
  let result=await f.workflow.change(CTX,TASK,body);
  assert.equal(result.receipt.state,"NOT_EXECUTED");assert.equal(result.receipt.dispatchedAt,null);
  assert.equal(f.state.puts.length,0);
  f.state.admissionError=null;let callback;const entered=defer(),release=defer();
  f.state.dispatch=async(_ctx,_op,hooks)=>{callback=hooks.beforeDispatch;entered.resolve();await release.promise;callback();f.state.puts.push("unreachable");};
  const pending=f.workflow.change(CTX,TASK,f.body(2));await entered.promise;f.state.now+=1001;
  assert.equal((await f.workflow.get(CTX,uuid(2))).receipt.state,"NOT_EXECUTED");
  assert.throws(()=>callback(),{code:"TASK_STATUS_PREPARATION_EXPIRED"});
  release.resolve();result=await pending;assert.equal(result.receipt.state,"NOT_EXECUTED");
  assert.equal(f.state.puts.length,0);
});
test("lost acknowledgement retains one PUT and settles only on exact-scope advanced native revision",async t=>{
  for(const changed of ["desired","different","unchanged-padding","foreign-scope"])await t.test(changed,async child=>{
    const f=fixture(child),body=f.body();f.state.loseAck=true;f.state.read=()=>{throw Error("Synthetic read outage");};
    let result=await f.workflow.change(CTX,TASK,body);assert.equal(result.receipt.state,"PENDING");
    assert.ok(result.receipt.dispatchedAt);f.reopen();
    const native=f.state.tasks.get(TASK);
    if(changed==="different")native.status="Open";
    if(changed==="unchanged-padding"){native.status=body.status;native.modified=body.expectedModified;}
    if(changed==="foreign-scope")native.company="Different private company";
    f.state.read=null;
    result=await f.workflow.get(CTX,body.requestId);
    if(changed==="desired"){
      assert.equal(result.receipt.state,"VERIFIED");assert.equal(result.receipt.attribution,"DESIRED_STATE_OBSERVED");
      assert.equal(result.receipt.evidence,"NATIVE_READBACK");
    }else if(changed==="different"){
      assert.equal(result.receipt.state,"SUPERSEDED");assert.equal(result.receipt.attribution,"UNKNOWN");
      assert.equal(result.receipt.result.status,"Open");assert.equal(f.workflow.isTaskBlocked(TASK),false);
      assert.throws(()=>f.apply({taskId:TASK,intent:{status:body.status,expectedModified:body.expectedModified}}),
        {status:417,upstreamExceptionType:"TimestampMismatchError"});
      native.assigned.add(STAFF);f.state.loseAck=false;
      const next=await f.workflow.change(CTX,TASK,f.body(2,"Working"));assert.equal(next.receipt.state,"VERIFIED");
    }else{
      assert.equal(result.receipt.state,"PENDING");assert.equal(result.receipt.result,null);
      assert.equal(f.workflow.isTaskBlocked(TASK),true);
    }
    assert.equal(f.state.puts.length,changed==="different"?2:1);
    await f.workflow.change(CTX,TASK,body);assert.equal(f.state.puts.length,changed==="different"?2:1);
  });
});
test("matching desired status with equivalent zero-padded native revision cannot release an ambiguous fence",async t=>{
  const f=fixture(t);f.state.tasks.get(TASK).modified="2026-12-05 09:00:00.1";const body=f.body();
  f.state.dispatch=async(_ctx,_op,hooks)=>{hooks.beforeDispatch();f.state.puts.push("once");throw Error("Lost acknowledgement");};
  f.state.tasks.get(TASK).status=body.expectedStatus;
  let result=await f.workflow.change(CTX,TASK,body);assert.equal(result.receipt.state,"PENDING");
  Object.assign(f.state.tasks.get(TASK),{status:body.status,modified:"2026-12-05 09:00:00.100000"});
  result=await f.workflow.get(CTX,body.requestId);assert.equal(result.receipt.state,"PENDING");
  assert.equal(f.workflow.isTaskBlocked(TASK),true);assert.equal(f.state.puts.length,1);
});
test("only trusted exact native error/status pairs settle rejection or version conflict after dispatch",async t=>{
  const pairs=[[417,"TimestampMismatchError","CONFLICT"],...[ "ValidationError","MandatoryError","LinkValidationError","WorkflowTransitionError"]
    .map(type=>[417,type,"REJECTED"]),[403,"PermissionError","REJECTED"],[404,"DoesNotExistError","REJECTED"],
    [500,"ValidationError","PENDING"],[417,"PermissionError","PENDING"],[417,"UnknownHookError","PENDING"],
    [403,null,"PENDING"],[500,"TimestampMismatchError","PENDING"]];
  for(const [status,type,expected]of pairs)await t.test(status+" "+type,async child=>{
    const f=fixture(child),body=f.body();
    f.state.nativeError=Object.assign(Error("Synthetic native failure"),{status,...(type?{upstreamExceptionType:type}:{})});
    const result=await f.workflow.change(CTX,TASK,body);
    assert.equal(result.receipt.state,expected);assert.ok(result.receipt.dispatchedAt);
    assert.notEqual(result.receipt.executionNotDispatched,true);
    if(expected!=="PENDING"){assert.equal(result.receipt.evidence,"NATIVE_REJECTION");assert.equal(f.workflow.isTaskBlocked(TASK),false);}
    await f.workflow.change(CTX,TASK,body);assert.equal(f.state.puts.length,1);
  });
});
test("a delayed native rejection or success cannot downgrade an independently settled receipt",async t=>{
  for(const late of ["reject","success"])await t.test(late,async child=>{
    const f=fixture(child),entered=defer(),release=defer(),body=f.body();
    f.state.dispatch=async(_ctx,op,hooks)=>{hooks.beforeDispatch();f.state.puts.push("once");entered.resolve();
      const result=await release.promise;return result;};
    const operation=f.workflow.change(CTX,TASK,body);await entered.promise;
    const observed=f.apply({taskId:TASK,intent:{status:body.status,expectedModified:body.expectedModified}});
    const settled=(await f.workflow.get(CTX,body.requestId)).receipt;assert.equal(settled.state,"VERIFIED");
    if(late==="reject")release.reject(Object.assign(Error("Delayed failure"),{status:417,upstreamExceptionType:"ValidationError"}));
    else release.resolve(observed);
    const returned=(await operation).receipt;
    assert.deepEqual(returned,settled);assert.equal(f.state.puts.length,1);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_task_status_audit WHERE event='VERIFIED'").get().n,1);
  });
});
test("revoked actor cannot recover receipts, while a scoped current Admin can settle an orphan fence without impersonation",async t=>{
  for(const outcome of ["VERIFIED","SUPERSEDED"])await t.test(outcome,async child=>{
    const f=fixture(child),body=f.body();f.state.loseAck=true;f.state.read=()=>{throw Error("Read unavailable");};
    assert.equal((await f.workflow.change(CTX,TASK,body)).receipt.state,"PENDING");
    f.state.actors.delete(STAFF);f.state.read=null;
    if(outcome==="SUPERSEDED")f.state.tasks.get(TASK).status="Open";
    await assert.rejects(()=>f.workflow.get(CTX,body.requestId),{status:403});
    await assert.rejects(()=>f.workflow.get(ADMIN_CTX,body.requestId),{code:"TASK_STATUS_REQUEST_NOT_FOUND"});
    assert.equal((await f.workflow.list(ADMIN_CTX)).requests.length,0);
    const other={erpSite:SITE,erpUser:OTHER};
    await assert.rejects(()=>f.workflow.get(other,body.requestId),{code:"TASK_STATUS_REQUEST_NOT_FOUND"});
    assert.equal((await f.workflow.reconcileTaskBlocker(other,TASK)).blockingRequestId,null);
    f.state.adminScope=false;assert.ok(await f.workflow.reconcileTaskBlocker(ADMIN_CTX,TASK));
    assert.equal(f.row().state,"PENDING");
    f.state.adminScope=true;assert.equal(await f.workflow.reconcileTaskBlocker(ADMIN_CTX,TASK),null);
    assert.equal(f.row().state,outcome);assert.equal(f.row().erp_user,STAFF);assert.equal(f.state.puts.length,1);
    const audit=f.db.prepare("SELECT reconciliation_actor FROM support_task_status_audit WHERE event=?").get(outcome);
    assert.equal(audit.reconciliation_actor,ADMIN);
  });
});
test("receipt ownership/site and actor authorization are rechecked after asynchronous reads",async t=>{
  const f=fixture(t),body=f.body();f.state.nativeError=Error("Synthetic unknown effect");
  assert.equal((await f.workflow.change(CTX,TASK,body)).receipt.state,"PENDING");
  await assert.rejects(()=>f.workflow.get({...CTX,erpSite:"https://other.fixture.test"},body.requestId),{status:403});
  const entered=defer(),release=defer();f.state.read=async()=>{entered.resolve();await release.promise;return f.observe(f.state.tasks.get(TASK));};
  const reading=f.workflow.get(CTX,body.requestId);await entered.promise;f.state.actors.delete(STAFF);release.resolve();
  await assert.rejects(()=>reading,{status:403});
  assert.equal(f.row().state,"PENDING");assert.equal(f.state.puts.length,1);
});
test("own paginated recovery includes recent terminal receipts and an exact pending count beyond the first page",async t=>{
  const f=fixture(t),body=f.body();f.state.nativeError=Error("Unknown effect");
  await f.workflow.change(CTX,TASK,body);f.state.nativeError=null;
  for(let n=2;n<=7;n++){const id="TASK-LIST-"+n;f.state.tasks.set(id,initialTask(id));f.state.now++;
    await f.workflow.change(CTX,id,f.body(n,"Open",id));}
  const first=await f.workflow.list(CTX,{limit:2});assert.equal(first.requests.length,2);
  assert.equal(first.pendingCount,1);assert.ok(first.nextCursor);
  assert.ok(first.requests.every(row=>row.state==="VERIFIED"));
  const seen=[];let page=first;
  do{seen.push(...page.requests.map(row=>row.requestId));page=page.nextCursor?await f.workflow.list(CTX,{limit:2,cursor:page.nextCursor}):null;}while(page);
  assert.equal(new Set(seen).size,7);assert.equal(seen.at(-1),body.requestId);
  assert.equal((await f.workflow.list({...CTX,erpUser:OTHER})).requests.length,0);
  for(const options of [{limit:0},{limit:101},{limit:1.1},{cursor:"not+base64"},{cursor:Buffer.from(JSON.stringify([1,"bad-id"])).toString("base64url")}])
    await assert.rejects(()=>f.workflow.list(CTX,options),{code:"TASK_STATUS_INPUT_INVALID"});
});
test("Task generations invalidate old native proofs even after a fence is released and the status returns",async t=>{
  const f=fixture(t),before=f.workflow.captureTimeGuard(TASK),unrelated=f.workflow.captureTimeGuard("TASK-OTHER");
  await f.workflow.change(CTX,TASK,f.body(1,"Open"));
  await f.workflow.change(CTX,TASK,f.body(2,"Working"));
  assert.equal(f.state.tasks.get(TASK).status,"Working");
  assert.throws(()=>f.workflow.assertTimeGuard(TASK,before));
  const current=f.workflow.captureTimeGuard(TASK);assert.equal(current.generation,4);
  assert.doesNotThrow(()=>f.workflow.assertTimeGuard(TASK,current));
  assert.doesNotThrow(()=>f.workflow.assertTimeGuard("TASK-OTHER",unrelated));
  for(const table of ["support_task_status_requests","support_task_status_tasks"])
    assert.throws(()=>f.db.exec("DELETE FROM "+table),/immutable|retained|preserved/i);
});
test("native civil revisions and public error maps reject malformed or inherited inputs",()=>{
  for(const value of ["2026-02-31 12:00:00","2025-02-29 12:00:00","2026-12-05T09:00:00Z",
    "2026-12-05 09:00:00.1234567","2026-12-05 09:00:00\n"])assert.equal(supportTaskStatusRevisionKey(value),null,value);
  assert.equal(supportTaskStatusRevisionKey("2024-02-29 12:00:00.1"),"2024-02-29 12:00:00.100000");
  for(const code of ["__proto__","constructor","toString","TASK_STATUS_UNKNOWN"])for(const status of [undefined,409,503])
    assert.equal(supportTaskStatusPublicError({code,status}),null);
});

test("orphan pending requests and malformed active fences fail closed for every timer guard and shutdown proof",async t=>{
  for(const kind of ["pending-without-fence","missing-request","terminal-request","wrong-actor","duplicate-pending"])await t.test(kind,async child=>{
    const f=fixture(child),guard=f.workflow.captureTimeGuard(TASK),body=f.body();
    if(kind!=="missing-request"){
      if(kind!=="terminal-request")f.state.nativeError=Error("Synthetic unknown native effect");
      await f.workflow.change(CTX,TASK,body);
    }
    if(kind==="missing-request")f.db.prepare("INSERT INTO support_task_status_tasks VALUES(?,?,?,?,?)")
      .run(SITE,TASK,1,STAFF,body.requestId);
    else if(kind==="pending-without-fence")f.db.prepare("UPDATE support_task_status_tasks SET generation=generation+1,active_actor=NULL,active_request=NULL WHERE erp_site=? AND task_id=?")
      .run(SITE,TASK);
    else if(kind==="terminal-request"||kind==="wrong-actor")f.db.prepare("UPDATE support_task_status_tasks SET generation=generation+1,active_actor=?,active_request=? WHERE erp_site=? AND task_id=?")
      .run(kind==="wrong-actor"?OTHER:STAFF,body.requestId,SITE,TASK);
    else f.db.prepare("INSERT INTO support_task_status_requests SELECT erp_site,erp_user,?,task_id,project_id,company,payload_json,payload_hash,state,created_ms,updated_ms,lease_until,preparation_token,dispatched_ms,error_code,native_response_json,result_json,evidence,attribution FROM support_task_status_requests WHERE request_id=?")
      .run(uuid(2),body.requestId);
    for(const check of [()=>f.workflow.captureTimeGuard(TASK),()=>f.workflow.assertTimeGuard(TASK,guard),()=>f.workflow.isTaskBlocked(TASK)])
      assert.throws(check,{code:"TASK_STATUS_RECEIPT_UNAVAILABLE"});
    const readiness=f.workflow.readiness();
    assert.equal(readiness.verified,false);assert.equal(readiness.complete,false);assert.equal(readiness.zeroWork,false);
    assert.equal(f.state.puts.length,kind==="missing-request"?0:1);
  });
});
test("safe no-receipt input/access/busy codes apply only before the attempted request is recorded",async t=>{
  const f=fixture(t),body=f.body();
  await assert.rejects(()=>f.workflow.change(CTX,TASK,{...body,status:body.expectedStatus}),{code:"TASK_STATUS_INPUT_INVALID",status:422});
  assert.equal(f.row(),undefined);assert.equal(f.state.puts.length,0);
  f.state.tasks.get(TASK).assigned.delete(STAFF);
  await assert.rejects(()=>f.workflow.change(CTX,TASK,body),{code:"TASK_STATUS_ACCESS_DENIED",status:404});
  assert.equal(f.row(),undefined);assert.equal(f.state.puts.length,0);
  f.state.tasks.get(TASK).assigned.add(STAFF);f.state.nativeError=Error("Synthetic lost effect");
  assert.equal((await f.workflow.change(CTX,TASK,body)).receipt.state,"PENDING");
  await assert.rejects(()=>f.workflow.change(CTX,TASK,{...body,requestId:uuid(2)}),{code:"TASK_STATUS_TASK_BUSY",status:409});
  assert.equal(f.row(2),undefined);assert.equal(f.row().state,"PENDING");assert.equal(f.state.puts.length,1);
  for(const patch of [{status:""},{status:body.expectedStatus},{expectedModified:"invalid"},{extra:true}])
    await assert.rejects(()=>f.workflow.change(CTX,TASK,{...body,...patch}),{code:"TASK_STATUS_REQUEST_REUSED",status:409});
  assert.equal(f.row().state,"PENDING");assert.equal(f.state.puts.length,1);
});
test("a late initial scope denial recovers a concurrently admitted same UUID instead of claiming no dispatch",async t=>{
  const f=fixture(t),body=f.body(),entered=defer(),release=defer(),authorize=f.providers.authorizeTask;
  let calls=0;
  f.providers.authorizeTask=async(...args)=>{
    if(++calls===1){entered.resolve();await release.promise;throw supportTaskStatusError("TASK_STATUS_ACCESS_DENIED");}
    return authorize(...args);
  };
  const first=f.workflow.change(CTX,TASK,body);await entered.promise;
  const other=f.second(),accepted=await other.change(CTX,TASK,body);
  assert.equal(accepted.receipt.state,"VERIFIED");assert.equal(accepted.receipt.taskAccess,"DENIED");
  release.resolve();const recovered=await first;
  assert.deepEqual(recovered.receipt,accepted.receipt);assert.equal(f.state.puts.length,1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_task_status_requests").get().n,1);
});
test("known pre-record codes carry durable no-dispatch receipts after admission and never imply no dispatch after callback",async t=>{
  for(const code of ["TASK_STATUS_INPUT_INVALID","TASK_STATUS_ACCESS_DENIED","TASK_STATUS_TASK_BUSY"])for(const stage of ["preparation","dispatched"])
    await t.test(code+" "+stage,async child=>{
      const f=fixture(child),body=f.body();
      if(stage==="preparation")f.state.prepare=()=>{throw supportTaskStatusError(code);};
      else f.state.nativeError=supportTaskStatusError(code);
      const result=await f.workflow.change(CTX,TASK,body);
      assert.equal(result.receipt.requestId,body.requestId);
      if(stage==="preparation"){
        assert.equal(result.receipt.state,"NOT_EXECUTED");assert.equal(result.receipt.code,code);
        assert.equal(result.receipt.evidence,"LOCAL_PREFLIGHT");assert.equal(result.receipt.attribution,"NONE");
        assert.equal(result.receipt.dispatchedAt,null);assert.equal(f.state.puts.length,0);
      }else{
        assert.equal(result.receipt.state,"PENDING");assert.ok(result.receipt.dispatchedAt);
        assert.equal(result.receipt.attribution,"UNKNOWN");assert.equal(f.state.puts.length,1);
      }
      const before=f.state.puts.length;await f.workflow.change(CTX,TASK,body);assert.equal(f.state.puts.length,before);
    });
});
test("post-settlement notification failure cannot escape as a safe no-receipt code or replay the native change",async t=>{
  const f=fixture(t),body=f.body();f.providers.onSettled=()=>{throw supportTaskStatusError("TASK_STATUS_ACCESS_DENIED");};
  await assert.rejects(()=>f.workflow.change(CTX,TASK,body),{code:"TASK_STATUS_RECEIPT_UNAVAILABLE",status:503});
  assert.equal(f.row().state,"VERIFIED");assert.equal(f.state.puts.length,1);
  assert.equal((await f.workflow.get(CTX,body.requestId)).receipt.state,"VERIFIED");
  assert.equal((await f.workflow.change(CTX,TASK,body)).receipt.state,"VERIFIED");assert.equal(f.state.puts.length,1);
});
