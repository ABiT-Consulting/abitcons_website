import { createHash } from "node:crypto";
import { verifySupportTimesheet } from "./support-time-writer.js";
import {normalizeSupportTimeIdentityPolicy,matchesSupportTimesheetOwner} from "./support-time-identity.js";
const fail = message => { throw Object.assign(new Error(message), { status:503,complete:false,code:"TIME_LEDGER_INCOMPLETE" }); };
const parse = value => {
  try { return JSON.parse(value); } catch { fail("Frozen time ledger evidence is unreadable."); }
};
const exact = value => typeof value === "string" && value && value === value.trim() && value.length <= 180 &&
  !/[\u0000-\u001f\u007f]/u.test(value);
const overlap = (row,start,end) => row.fromMs < end && row.toMs > start;

/** Read-only report projection over the EXISTING sole timer store and writer. */
export function createSupportTimeLedgerReports({ erpSite, store, nativeWriter, authorize } = {}) {
  if (!store?.db || !nativeWriter?.usesStore?.(store) || typeof authorize !== "function") {
    throw new Error("Reports must use the same authoritative timer store and writer.");
  }
  const db=store.db, observed=new WeakMap();
  const hasTable = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  const auth = async (scope,users) => {
    if(scope?.erpSite!==erpSite||!exact(scope.erpUser)||!Array.isArray(users)||!users.length||
        users.length>5000||users.some(user=>!exact(user))||new Set(users).size!==users.length) fail("A canonical report identity and scope are required.");
    const proof=await authorize(scope,{userIds:users});
    if(proof?.verified!==true||proof.erpSite!==erpSite||proof.erpUser!==scope.erpUser||
        !Array.isArray(proof.allowedUsers)||users.some(user=>!proof.allowedUsers.includes(user))||
        users.some(user=>user!==scope.erpUser)&&proof.isAdmin!==true) {
      throw Object.assign(new Error("Timer ledger report scope is not authorized."),{status:403,complete:false});
    }
    return proof;
  };
  const binding = intent => {
    if(hasTable("support_timer_bindings")) {
      const one=db.prepare("SELECT * FROM support_timer_bindings WHERE session_id=? AND erp_site=? AND erp_user=?")
        .get(intent.session_id,erpSite,intent.erp_user);
      if(one)return {company:one.company,employee:one.employee,mode:one.mode||"SINGLE",
        identity:one.identity_json?parse(one.identity_json):null,tasks:[{taskId:one.task_id,projectId:one.project_id,application:parse(one.application_json)}]};
    }
    if(hasTable("support_multi_time_bindings")) {
      const multi=db.prepare("SELECT * FROM support_multi_time_bindings WHERE session_id=? AND erp_site=? AND erp_user=?")
        .get(intent.session_id,erpSite,intent.erp_user);
      if(multi)return {company:multi.company,employee:multi.employee,mode:multi.mode,
        identity:multi.identity_json?parse(multi.identity_json):null,tasks:parse(multi.tasks_json)};
    }
    fail("A native time intent has no immutable Support owner/application binding.");
  };
  const snapshot = intent => {
    if (createHash("sha256").update(intent.body_json).digest("hex") !== intent.body_hash) fail("Frozen time intent hash does not match its body.");
    const frozen=binding(intent),body=parse(intent.body_json);
    if(!intent.native_schema_json||!intent.segments_json)fail("This timer predates reviewed native timezone evidence.");
    const nativeSchema=parse(intent.native_schema_json),segments=parse(intent.segments_json);
    const identityPolicy=normalizeSupportTimeIdentityPolicy(nativeSchema.identity);
    if(identityPolicy&&!frozen.identity)fail("Frozen canonical User identity is missing from the timer binding.");
    if(frozen.identity&&(frozen.identity.version!==1||frozen.identity.erpSite!==erpSite||frozen.identity.user!==intent.erp_user||
        frozen.identity.company!==body.company||(frozen.identity.employee||null)!==(frozen.employee||null)||
        frozen.identity.mode!==(identityPolicy?"USER":"EMPLOYEE_LEGACY")||
        frozen.identity.policyRevision!==(identityPolicy?.revision||null)))fail("Frozen native identity does not match its timer binding.");
    if(identityPolicy&&body.user!==intent.erp_user||body.user&&body.user!==intent.erp_user||
        !identityPolicy&&!(body.employee&&frozen.employee)||
        identityPolicy?.employeeRequired===true&&!body.employee)fail("Frozen native User/Employee attribution is inconsistent.");
    if(body.company!==frozen.company||(body.employee||null)!==(frozen.employee||null)||!Array.isArray(body.time_logs)||
        !Array.isArray(segments)||segments.length!==body.time_logs.length||
        nativeSchema.erpSite!==erpSite||!Array.isArray(frozen.tasks))fail("Native time intent identity is inconsistent.");
    const tasks=new Map(frozen.tasks.map(task=>[task.taskId,task]));
    if(tasks.size!==frozen.tasks.length)fail("Frozen task selection is duplicated.");
    let total=0;
    const lines=body.time_logs.map((line,index)=>{
      const task=tasks.get(line.task),segment=segments[index];
      if(!task||task.projectId!==line.project||!segment||!Number.isSafeInteger(segment.fromMs)||
          !Number.isSafeInteger(segment.toMs)||segment.fromMs%1000||segment.toMs%1000||segment.toMs<=segment.fromMs||
          !task.application||!(task.application.id||task.application.applicationId))fail("Frozen native allocation is incomplete.");
      const seconds=(segment.toMs-segment.fromMs)/1000;total+=seconds;
      return {line,index,fromMs:segment.fromMs,toMs:segment.toMs,seconds,task,
        application:{id:task.application.id||task.application.applicationId,name:task.application.name,
          code:task.application.code||task.application.id||task.application.applicationId,category:task.application.category}};
    });
    if(total!==intent.seconds)fail("Frozen allocation does not conserve exact elapsed seconds.");
    return {frozen,body,nativeSchema,identityPolicy,segments,lines};
  };
  const readPending = async (scope,{userIds,startMs,endMs}) => {
    await auth(scope,userIds);
    if(!Number.isSafeInteger(startMs)||!Number.isSafeInteger(endMs)||startMs>=endMs)fail("A valid report period is required.");
    if(!hasTable("support_timer_saves"))fail("The authoritative time intent table is unavailable.");
    const placeholders=userIds.map(()=>"?").join(",");
    const intents=db.prepare("SELECT * FROM support_timer_saves WHERE erp_site=? AND erp_user IN ("+placeholders+") AND state IN ('PENDING','DISPATCHED','UNCERTAIN') ORDER BY session_id")
      .all(erpSite,...userIds);
    const entries=[];
    for(const intent of intents) {
      const value=snapshot(intent),groups=new Map();
      for(const line of value.lines) {
        const id=line.task.taskId;
        if(!groups.has(id))groups.set(id,{verified:true,erpSite,erpUser:intent.erp_user,intentId:intent.session_id,
          company:value.frozen.company,taskId:id,projectId:line.task.projectId,application:line.application,
          state:intent.state==="UNCERTAIN"?"NEEDS_REVIEW":"PENDING",seconds:0,intervals:[]});
        const group=groups.get(id);
        group.seconds+=line.seconds;group.intervals.push({fromMs:line.fromMs,toMs:line.toMs});
      }
      for(const group of groups.values()) {
        group.intervals.sort((a,b)=>a.fromMs-b.fromMs);
        if(group.intervals.some((row,index)=>index>0&&row.fromMs<group.intervals[index-1].toMs))fail("Frozen task intervals overlap inconsistently.");
        if(group.intervals.some(row=>overlap(row,startMs,endMs)))entries.push(group);
      }
    }
    const exceptions=[];
    if(hasTable("support_manual_intakes")) {
      const pending=db.prepare("SELECT erp_user,request_id,payload_json,error_code FROM support_manual_intakes WHERE erp_site=? AND erp_user IN ("+
        placeholders+") AND state IN ('PENDING_VALIDATION','BLOCKED') ORDER BY request_id").all(erpSite,...userIds);
      for(const row of pending) {
        const input=parse(row.payload_json);
        if(Number.isSafeInteger(input.fromMs)&&Number.isSafeInteger(input.toMs)&&overlap(input,startMs,endMs)) {
          exceptions.push({requestId:row.request_id,erpUser:row.erp_user,kind:"UNVALIDATED_MANUAL",
            validated:false,reportedSeconds:Number.isSafeInteger(input.minutes)?input.minutes*60:null,
            errorCode:row.error_code||"MANUAL_VALIDATION_PENDING"});
        }
      }
    }
    // Unmigrated stopped legacy time must not disappear behind a false zero.
    for(const [table,key,bindingTable] of [["sessions","id","support_timer_bindings"],
      ["shared_sessions","id","support_multi_time_bindings"],
      ["shared_manual_requests","request_key","support_multi_time_bindings"]]) {
      if(!hasTable(table))continue;
      const bindKey=table==="shared_manual_requests"?"request_id":"session_id";
      const bind=hasTable(bindingTable)?" AND NOT EXISTS(SELECT 1 FROM "+bindingTable+" b WHERE b."+bindKey+"=s."+key+" AND b.erp_user=s.user AND b.erp_site=?)":"";
      const params=[...userIds,endMs,startMs];if(bind)params.push(erpSite);
      const legacy=db.prepare("SELECT 1 FROM "+table+" s WHERE s.user IN ("+placeholders+") AND s.status IN ('pending','syncing','needs_review')"+
        " AND s.started_ms<? AND COALESCE(s.ended_ms,9223372036854775807)>?"+bind+" LIMIT 1").get(...params);
      if(legacy)fail("Unmigrated stopped DevPulse time needs reconciliation before pending totals are complete.");
    }
    await auth(scope,userIds);
    return {complete:true,entries,exceptions};
  };
  const resolveAttribution = async (scope,{sheet,line}) => {
    await auth(scope,[scope.erpUser]);
    if(!sheet||!exact(sheet.name)||!(typeof sheet.docstatus==="number"||typeof sheet.docstatus==="string"&&sheet.docstatus.trim()!=="")||![0,1].includes(Number(sheet.docstatus))||!Array.isArray(sheet.time_logs)||
        !line||!sheet.time_logs.includes(line))fail("An exact native report row is required.");
    if(!hasTable("support_timer_saves"))return null;
    let intents=db.prepare("SELECT * FROM support_timer_saves WHERE erp_site=? AND timesheet=?")
      .all(erpSite,sheet.name);
    if(!intents.length&&typeof line.description==="string") {
      // A marker is a locator only. Full native document comparison and the
      // immutable private binding below supply authority; text itself does not.
      const markers=line.description.split("\n").filter(value=>/^\[SupportTimer v2 [a-f0-9]{16}:(?:[A-Za-z0-9_-]{12,200}|manual:[a-f0-9]{64})\]$/.test(value));
      if(markers.length===1)intents=db.prepare("SELECT * FROM support_timer_saves WHERE erp_site=? AND correlation=?").all(erpSite,markers[0]);
    }
    if(!intents.length)return null;
    if(intents.length!==1)fail("Native time correlation is ambiguous.");
    const intent=intents[0];await auth(scope,[intent.erp_user]);
    if(intent.timesheet&&intent.timesheet!==sheet.name)fail("A native time correlation points at conflicting Timesheet IDs.");
    const value=snapshot(intent);
    // Reports permit native Draft and Submitted lifecycle. The shared matcher
    // compares every immutable field; this read-only normalization is NOT a
    // Draft write proof and never changes native/local state.
    if(!matchesSupportTimesheetOwner(sheet,{user:intent.erp_user,company:value.frozen.company,
      employee:value.frozen.employee||null,identityPolicy:value.identityPolicy,allowLegacyEmployee:!value.identityPolicy&&Boolean(value.frozen.employee)})||
      !verifySupportTimesheet({...sheet,docstatus:0},{body:value.body,nativeSchema:value.nativeSchema,erpUser:intent.erp_user},sheet.name))return null;
    let names=observed.get(scope);if(!names){names=new Map();observed.set(scope,names);}
    if(names.has(intent.session_id)&&names.get(intent.session_id)!==sheet.name)fail("The same time intent has multiple native Timesheets.");
    names.set(intent.session_id,sheet.name);
    const matches=value.lines.filter(item=>item.line.task===line.task&&item.line.project===line.project&&
      item.line.from_time===String(line.from_time).replace("T"," ").replace(/\.0+$/,"")&&
      item.line.to_time===String(line.to_time).replace("T"," ").replace(/\.0+$/,"")&&item.line.description===line.description);
    if(matches.length!==1)return null;
    const item=matches[0];await auth(scope,[intent.erp_user]);
    return {verified:true,documentVerified:true,erpSite,erpUser:intent.erp_user,intentId:intent.session_id,
      taskId:line.task,projectId:line.project,company:value.frozen.company,application:item.application,
      fromMs:item.fromMs,toMs:item.toMs,seconds:item.seconds,nativeDocstatus:Number(sheet.docstatus)};
  };
  return Object.freeze({readPending,resolveAttribution});
}
