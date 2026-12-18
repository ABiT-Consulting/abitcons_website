import {randomUUID, createHash} from 'node:crypto';

const fail=(status,message)=>{const e=new Error(message);e.status=status;throw e;};
const validId=v=>typeof v==='string'&&v.length<=145&&/^[A-Za-z0-9_. -]+$/.test(v);
const zoneParts=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Asia/Dubai',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
});
const erpDate=sec=>zoneParts.format(new Date(sec*1000)).replace('T',' ');

// Sequential virtual slices account for exactly the WORKED time once.
// This is an allocation, not a claim that tasks occurred in that order.
export function allocateSharedTime(segments,tasks){
  if(!Array.isArray(tasks)||!tasks.length||tasks.length>8)throw Error('Choose 1–8 tasks.');
  const slots=segments.map(s=>({
    start:Math.round(s.from_ms/1000),end:Math.round(s.to_ms/1000)
  })).filter(s=>s.end>s.start);
  const total=slots.reduce((sum,s)=>sum+s.end-s.start,0);
  if(total<tasks.length)throw Error('Less than one second per task; record more time.');
  // Default weights are equal. Optional effort weights (1–100) permit
  // different explicit allocations while keeping the same total clock.
  const weights=tasks.map(t=>t.weight===undefined?1:Number(t.weight));
  if(weights.some(w=>!Number.isInteger(w)||w<1||w>100))throw Error('Effort weights must be 1–100.');
  const sum=weights.reduce((a,b)=>a+b,0);
  const exact=weights.map(w=>total*w/sum);
  const seconds=exact.map(Math.floor);
  let leftover=total-seconds.reduce((a,b)=>a+b,0);
  const order=seconds.map((_,i)=>i).sort((a,b)=>(exact[b]-seconds[b])-(exact[a]-seconds[a])||a-b);
  for(const index of order){if(leftover<=0)break;seconds[index]++;leftover--;}
  if(seconds.some(value=>value<1))throw Error('Not enough elapsed time for the requested effort weights.');
  const lines=[];
  let segmentIndex=0,point=slots[0]?.start;
  for(let index=0;index<tasks.length;index++){
    let remaining=seconds[index];
    while(remaining>0){
      const slot=slots[segmentIndex];
      if(!slot)throw Error('Allocation exceeds measured time.');
      point=Math.max(point,slot.start);
      const size=Math.min(remaining,slot.end-point);
      if(size<=0){segmentIndex++;point=slots[segmentIndex]?.start;continue;}
      const {project,task}=tasks[index];
      lines.push({task,project,from_time:erpDate(point),to_time:erpDate(point+size),
        hours:Number((size/3600).toFixed(5)),seconds:size});
      point+=size;remaining-=size;
      if(point>=slot.end){segmentIndex++;point=slots[segmentIndex]?.start;}
    }
  }
  if(lines.reduce((sum,line)=>sum+line.seconds,0)!==total)
    throw Error('Elapsed seconds must not be duplicated.');
  return {lines,totalSeconds:total,taskSeconds:tasks.map((t,i)=>({project:t.project,task:t.task,seconds:seconds[i]}))};
}

export class SharedTimeService {
  constructor({store,timer,list,get,erp,onTimeSaved}){
    Object.assign(this,{store,timer,list,get,erp,onTimeSaved});
    this.db=store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS shared_sessions(
        id TEXT PRIMARY KEY,user TEXT NOT NULL,tasks_json TEXT NOT NULL,
        activity TEXT NOT NULL,description TEXT NOT NULL,status TEXT NOT NULL,
        started_ms INTEGER NOT NULL,active_since_ms INTEGER,
        elapsed_ms INTEGER NOT NULL DEFAULT 0,ended_ms INTEGER,
        timesheet TEXT,allocation_json TEXT,error_code TEXT,updated_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shared_segments(
        id INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT NOT NULL,
        from_ms INTEGER NOT NULL,to_ms INTEGER NOT NULL,CHECK(to_ms>=from_ms)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS shared_one_unsettled_user
        ON shared_sessions(user) WHERE status IN ('running','paused','syncing','needs_review');
      CREATE TABLE IF NOT EXISTS shared_manual_requests(
        user TEXT NOT NULL,request_key TEXT NOT NULL,payload_hash TEXT NOT NULL,
        status TEXT NOT NULL,timesheet TEXT,updated_ms INTEGER NOT NULL,
        tasks_json TEXT NOT NULL,started_ms INTEGER NOT NULL,ended_ms INTEGER NOT NULL,
        PRIMARY KEY(user,request_key)
      );
    `);
  }
  now(){return this.store.now();}
  row(id,user){return this.db.prepare('SELECT * FROM shared_sessions WHERE id=? AND user=?').get(id,user)||null;}
  activeRow(user){return this.db.prepare("SELECT * FROM shared_sessions WHERE user=? AND status IN ('running','paused','syncing','needs_review') LIMIT 1").get(user)||null;}
  present(row){
    if(!row)return null;
    const ms=row.elapsed_ms+(row.status==='running'?Math.max(0,this.now()-row.active_since_ms):0);
    return {id:row.id,user:row.user,status:row.status,tasks:JSON.parse(row.tasks_json),
      activity:row.activity,description:row.description,elapsedSeconds:Math.floor(ms/1000),
      startedAt:new Date(row.started_ms).toISOString(),
      endedAt:row.ended_ms===null?null:new Date(row.ended_ms).toISOString(),
      timesheet:row.timesheet||null,
      allocation:row.allocation_json?JSON.parse(row.allocation_json):null,errorCode:row.error_code||null};
  }
  active(ctx){return this.present(this.activeRow(ctx.user));}
  recent(user){
    const timers=this.db.prepare('SELECT * FROM shared_sessions WHERE user=? ORDER BY started_ms DESC LIMIT 40').all(user).map(row=>this.present(row));
    const manual=this.db.prepare("SELECT * FROM shared_manual_requests WHERE user=? AND status IN ('completed','needs_review') ORDER BY updated_ms DESC LIMIT 40").all(user)
      .map(row=>({id:row.request_key,user,status:row.status,reported:true,
        tasks:JSON.parse(row.tasks_json),startedAt:new Date(row.started_ms).toISOString(),
        endedAt:new Date(row.ended_ms).toISOString(),elapsedSeconds:Math.floor((row.ended_ms-row.started_ms)/1000),timesheet:row.timesheet||null}));
    return [...timers,...manual].sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt)).slice(0,50);
  }
  segments(id){return this.db.prepare('SELECT from_ms,to_ms FROM shared_segments WHERE session_id=? ORDER BY id').all(id);}
  async validate(ctx,input,{startedSession=false,manual=false}={}){
    const tasks=input.tasks;
    if(!Array.isArray(tasks)||tasks.length<1||tasks.length>8)fail(400,'Select 1–8 assigned ERP tasks.');
    const ids=new Set();
    for(const item of tasks){
      if(!item||!validId(item.project)||!validId(item.task)||ids.has(item.task)||
        (item.weight!==undefined&&(!Number.isInteger(Number(item.weight))||Number(item.weight)<1||Number(item.weight)>100)))
        fail(400,'Every selected task must have one unique, valid project and task.');
      ids.add(item.task);
    }
    if(startedSession){
      // The saved timer proves a valid assignment at START. Users must be
      // able to stop after finishing tasks even if ERP marks ToDos closed.
      const docs=await Promise.all(tasks.map(t=>this.get('Task',t.task)));
      if(docs.some((doc,i)=>!doc||doc.project!==tasks[i].project))
        fail(409,'An ERPNext task changed its project while the shared timer was running.');
    }else if(!manual){
      // Live start must independently verify the selected ERP Task ToDos,
      // not fetch a team leader's entire portfolio (often hundreds of tasks).
      // Filtering by BOTH Task and current ERP user is fail-closed.
      const [assignments,docs]=await Promise.all([
        this.list('ToDo',['reference_name','reference_type','allocated_to','status'],[
          ['reference_type','=','Task'],['reference_name','in',tasks.map(t=>t.task)],
          ['allocated_to','=',ctx.user],['status','=','Open']
        ],Math.max(tasks.length,8)),
        Promise.all(tasks.map(t=>this.get('Task',t.task)))
      ]);
      const owned=new Set(assignments.filter(a=>a.reference_type==='Task'&&
        a.allocated_to===ctx.user&&a.status==='Open').map(a=>a.reference_name));
      if(!tasks.every((t,i)=>owned.has(t.task)&&docs[i]&&
        docs[i].name===t.task&&docs[i].project===t.project&&
        !['completed','cancelled'].includes(String(docs[i].status||'').trim().toLowerCase())))
        fail(403,'Only your unfinished ERPNext Tasks with an active Task assignment can start a timer.');
    }else{
      // Manual retrospective time may use completed but previously assigned
      // work; keep the separate existing historical-assignment validation.
      const choices=await this.timer.choices(ctx,{includeClosed:true});
      const owned=new Set(choices.tasks.map(t=>t.project+'|'+t.name));
      if(!tasks.every(t=>owned.has(t.project+'|'+t.task)))fail(403,'Only previously assigned ERPNext Tasks can receive manual time.');
    }
    const types=await this.timer.activityTypes();
    const preferred=types.find(type=>type.name===ctx.defaultActivity)?.name||
      types.find(type=>type.name==='Development')?.name||types[0]?.name;
    const activity=String(input.activity||preferred||'');
    if(!types.some(t=>t.name===activity))fail(400,'Choose a configured ERPNext activity type.');
    const projects=[...new Set(tasks.map(t=>t.project))];
    const docs=await Promise.all(projects.map(id=>this.get('Project',id)));
    if(docs.some(p=>!p?.company))fail(422,'Each selected ERPNext project must have a company.');
    if(new Set(docs.map(p=>p.company)).size!==1)fail(422,'Select tasks from projects under the same ERPNext company.');
    const employees=await this.list('Employee',['name','user_id','company'],[['user_id','=',ctx.user]],10);
    if(employees.length>1)fail(422,'Multiple Employee records exist for this ERP user.');
    const company=docs[0].company;
    if(employees[0]?.company && employees[0].company!==company)
      fail(422,'ERPNext Employee company and selected projects differ.');
    return {tasks:tasks.map(t=>({project:t.project,task:t.task,weight:t.weight===undefined?1:Number(t.weight)})),activity,company,employee:employees[0]?.name};
  }
  async start(ctx,input){
    if(this.timer.actives(ctx).length)fail(409,'Stop or reconcile existing individual timers before starting a shared timer.');
    const details=await this.validate(ctx,input);
    const description=String(input.description||'Work allocated equally across selected tasks').trim().slice(0,450);
    const row=this.store.transaction(()=>{
      if(this.activeRow(ctx.user))fail(409,'You already have an active or unsettled shared timer.');
      if(this.store.actives(ctx.user).length)fail(409,'A separate task timer is already running.');
      const id=randomUUID(),now=this.now();
      this.db.prepare("INSERT INTO shared_sessions(id,user,tasks_json,activity,description,status,started_ms,active_since_ms,updated_ms) VALUES(?,?,?,?,?,'running',?,?,?)")
        .run(id,ctx.user,JSON.stringify(details.tasks),details.activity,description,now,now,now);
      return this.row(id,ctx.user);
    });
    return this.present(row);
  }
  pause(ctx,id){
    return this.store.transaction(()=>{
      const row=this.row(id,ctx.user);
      if(!row)fail(404,'Shared timer not found.');
      if(row.status!=='running')fail(409,'Only a running shared timer can be paused.');
      const now=Math.max(this.now(),row.active_since_ms);
      this.db.prepare('INSERT INTO shared_segments(session_id,from_ms,to_ms) VALUES(?,?,?)').run(id,row.active_since_ms,now);
      this.db.prepare("UPDATE shared_sessions SET status='paused',active_since_ms=NULL,elapsed_ms=elapsed_ms+?,updated_ms=? WHERE id=?")
        .run(now-row.active_since_ms,now,id);
      return this.present(this.row(id,ctx.user));
    });
  }
  resume(ctx,id){
    return this.store.transaction(()=>{
      const row=this.row(id,ctx.user);
      if(!row)fail(404,'Shared timer not found.');
      if(row.status!=='paused')fail(409,'Only a paused shared timer can resume.');
      const now=this.now();
      this.db.prepare("UPDATE shared_sessions SET status='running',active_since_ms=?,updated_ms=? WHERE id=?").run(now,now,id);
      return this.present(this.row(id,ctx.user));
    });
  }
  beginStop(ctx,id){
    return this.store.transaction(()=>{
      const row=this.row(id,ctx.user);
      if(!row)fail(404,'Shared timer not found.');
      if(!['running','paused'].includes(row.status))fail(409,'Shared timer already ended or pending review.');
      const now=Math.max(this.now(),row.active_since_ms||0);
      if(row.status==='running')
        this.db.prepare('INSERT INTO shared_segments(session_id,from_ms,to_ms) VALUES(?,?,?)').run(id,row.active_since_ms,now);
      const add=row.status==='running'?now-row.active_since_ms:0;
      this.db.prepare("UPDATE shared_sessions SET status='syncing',elapsed_ms=elapsed_ms+?,active_since_ms=NULL,ended_ms=?,updated_ms=? WHERE id=?").run(add,now,now,id);
      return this.row(id,ctx.user);
    });
  }
  verified(ctx,id,timesheet,allocation){
    return this.store.transaction(()=>{
      const row=this.row(id,ctx.user);
      if(!row||row.status!=='syncing')fail(409,'Shared timer is not awaiting ERP confirmation.');
      const now=this.now();
      this.db.prepare("UPDATE shared_sessions SET status='completed',timesheet=?,allocation_json=?,error_code=NULL,updated_ms=? WHERE id=?")
        .run(timesheet,JSON.stringify(allocation),now,id);
      return this.present(this.row(id,ctx.user));
    });
  }
  needsReview(ctx,id){
    this.store.transaction(()=>{
      this.db.prepare("UPDATE shared_sessions SET status='needs_review',error_code='ERP_UNVERIFIED',updated_ms=? WHERE id=? AND user=? AND status='syncing'")
        .run(this.now(),id,ctx.user);
    });
  }
  async submitDraft(ctx,details,segments,marker,manual,description=''){
    const {lines,totalSeconds,taskSeconds}=allocateSharedTime(segments,details.tasks);
    const time_logs=lines.map(line=>({
      activity_type:details.activity,project:line.project,task:line.task,
      from_time:line.from_time,to_time:line.to_time,hours:line.hours,
      // Allocated (not independently measured) share and always a Draft,
      // non-billable until an authorized reviewer confirms the distribution.
      is_billable:0,description:(manual?'USER-REPORTED MISSED TIMER':'SHARED ELAPSED TIMER')+
        ' — proportional allocation, not sequential real task execution. '+String(description).slice(0,450)+' '+marker+
        ' [DevPulse user: '+ctx.user+']'
    }));
    const body={doctype:'Timesheet',company:details.company,time_logs};
    if(details.employee)body.employee=details.employee;
    const created=await this.erp('POST','/api/resource/Timesheet',undefined,body);
    if(!created?.name)throw Error('ERPNext did not confirm new Timesheet ID.');
    const check=await this.get('Timesheet',created.name);
    const expected=new Set(details.tasks.map(t=>t.project+'|'+t.task));
    const seen=new Set((check.time_logs||[]).filter(line=>String(line.description||'').includes(marker))
      .map(line=>line.project+'|'+line.task));
    if(![...expected].every(key=>seen.has(key))||check.docstatus!==undefined && Number(check.docstatus)!==0)
      throw Error('ERPNext Draft timesheet readback failed.');
    return {timesheet:created.name,totalSeconds,allocation:taskSeconds,docstatus:check.docstatus};
  }
  async stop(ctx,id){
    const row=this.row(id,ctx.user);
    if(!row)fail(404,'Shared timer not found.');
    if(row.status==='completed'||row.status==='needs_review'||row.status==='syncing')return this.present(row);
    const details=await this.validate(ctx,{tasks:JSON.parse(row.tasks_json),activity:row.activity},{startedSession:true});
    const now=this.now();
    const segs=[...this.segments(id)];
    if(row.status==='running')segs.push({from_ms:row.active_since_ms,to_ms:now});
    let preview;
    try{preview=allocateSharedTime(segs,details.tasks)}
    catch{fail(400,'Track at least one second per task before stopping the shared timer.');}
    if(preview.totalSeconds<details.tasks.length)fail(400,'Track at least one second per selected task.');
    this.beginStop(ctx,id); // commit durable idempotency checkpoint BEFORE ERP posting
    try{
      const result=await this.submitDraft(ctx,details,this.segments(id),'[DevPulse shared:'+id+']',false,row.description);
      const saved=this.verified(ctx,id,result.timesheet,result.allocation);
      const taskTimeSync=await this.onTimeSaved?.(details.tasks.map(t=>t.task)).catch(()=>({synced:false}))||{synced:false};
      return {...saved,taskTimeSync};
    }catch(e){
      this.needsReview(ctx,id);
      fail(502,'ERPNext confirmation pending. Shared timer retained for review; no duplicate Timesheet will be posted.');
    }
  }
  async reconcile(ctx,{id,timesheet,user,manual=false}){
    if(!['management','leader'].includes(ctx.role))fail(403,'Only a CEO or team leader can reconcile time.');
    const owner=String(user||ctx.user),reference=String(id||''),docId=String(timesheet||'');
    if(!ctx.memberIds.includes(owner)||!validId(docId)||!reference||reference.length>90)
      fail(403,'Time reconciliation is outside your assigned team scope.');
    const row=manual?
      this.db.prepare('SELECT * FROM shared_manual_requests WHERE request_key=? AND user=?').get(reference,owner):
      this.row(reference,owner);
    if(!row)fail(404,'Shared time record not found.');
    if(row.status==='completed')return {status:'completed',timesheet:row.timesheet};
    if(!['syncing','needs_review'].includes(row.status))fail(409,'Time record is not awaiting ERP reconciliation.');
    const tasks=JSON.parse(row.tasks_json);
    const marker=manual?'[DevPulse shared manual:'+reference+']':'[DevPulse shared:'+reference+']';
    const doc=await this.get('Timesheet',docId);
    const exact=(doc.time_logs||[]).filter(line=>
      String(line.description||'').includes(marker)&&
      String(line.description||'').includes('[DevPulse user: '+owner+']'));
    const expected=new Set(tasks.map(t=>t.project+'|'+t.task));
    const seen=new Set(exact.map(t=>t.project+'|'+t.task));
    if(!expected.size || ![...expected].every(key=>seen.has(key))||
      seen.size!==expected.size || !exact.length)
      fail(409,'Timesheet must match the same user, group UUID and every ERP task.');
    const now=this.now();
    this.store.transaction(()=>{
      if(manual){
        this.db.prepare("UPDATE shared_manual_requests SET status='completed',timesheet=?,updated_ms=? WHERE user=? AND request_key=? AND status IN ('syncing','needs_review')")
          .run(docId,now,owner,reference);
      }else{
        const allocation=allocateSharedTime(this.segments(reference),tasks).taskSeconds;
        this.db.prepare("UPDATE shared_sessions SET status='completed',timesheet=?,allocation_json=?,error_code=NULL,updated_ms=? WHERE user=? AND id=? AND status IN ('syncing','needs_review')")
          .run(docId,JSON.stringify(allocation),now,owner,reference);
      }
    });
    const taskTimeSync=await this.onTimeSaved?.(tasks.map(t=>t.task)).catch(()=>({synced:false}))||{synced:false};
    return {status:'completed',timesheet:docId,user:owner,manual,taskTimeSync};
  }
  async manual(ctx,input){
    const details=await this.validate(ctx,input,{manual:true});
    const totalMinutes=Number(input.minutes);
    if(!Number.isInteger(totalMinutes)||totalMinutes<1||totalMinutes>720)
      fail(400,'Report 1–720 actual total minutes, not hours per task.');
    const endedMs=Date.parse(String(input.endedAt||''));
    if(!Number.isFinite(endedMs)||endedMs>this.now()+60000 || endedMs<this.now()-31*86400000)
      fail(400,'Choose a work end time within the past 31 days.');
    const startedMs=endedMs-totalMinutes*60000;
    if(startedMs<this.now()-31*86400000)fail(400,'Reported work is outside the permitted 31-day window.');
    // A manual interval must not multiply hours already captured by DevPulse.
    // External ERP-only time logs still require management review; the new
    // entries are explicitly non-billable Drafts until that review.
    const older=this.db.prepare("SELECT 1 FROM sessions WHERE user=? AND status NOT IN ('discarded') AND started_ms < ? AND COALESCE(ended_ms,?) > ? LIMIT 1")
      .get(ctx.user,endedMs,this.now(),startedMs);
    const grouped=this.db.prepare("SELECT 1 FROM shared_sessions WHERE user=? AND status NOT IN ('discarded') AND started_ms < ? AND COALESCE(ended_ms,?) > ? LIMIT 1")
      .get(ctx.user,endedMs,this.now(),startedMs);
    const recorded=this.db.prepare("SELECT 1 FROM shared_manual_requests WHERE user=? AND request_key<>? AND status IN ('completed','pending','needs_review') AND started_ms < ? AND ended_ms > ? LIMIT 1")
      .get(ctx.user,String(input.requestId||''),endedMs,startedMs);
    if(older||grouped||recorded)
      fail(409,'The reported interval overlaps time already tracked in DevPulse. Check existing time logs before adding it.');
    if(this.store.actives(ctx.user).length||this.activeRow(ctx.user))
      fail(409,'Finish or reconcile active timers before adding past time.');
    const description=String(input.description||'').trim();
    if(description.length<5||description.length>500)fail(400,'Enter a short description of the actual work performed.');
    const requestId=String(input.requestId||'');
    if(!/^[A-Za-z0-9_-]{12,90}$/.test(requestId))fail(400,'A unique manual entry request is required.');
    const fingerprint=createHash('sha256').update(JSON.stringify({
      tasks:details.tasks,activity:details.activity,minutes:totalMinutes,endedAt:endedMs,description
    })).digest('hex');
    const claim=this.store.transaction(()=>{
      const old=this.db.prepare('SELECT * FROM shared_manual_requests WHERE user=? AND request_key=?').get(ctx.user,requestId);
      if(old){
        if(old.payload_hash!==fingerprint)fail(409,'Manual request ID was reused for different data.');
        if(old.status==='completed')return {timesheet:old.timesheet,alreadySaved:true};
        fail(409,'Manual entry is pending review; a duplicate was not created.');
      }
      this.db.prepare("INSERT INTO shared_manual_requests(user,request_key,payload_hash,status,updated_ms,tasks_json,started_ms,ended_ms) VALUES(?,?,?,'pending',?,?,?,?)")
        .run(ctx.user,requestId,fingerprint,this.now(),JSON.stringify(details.tasks),startedMs,endedMs);
      return null;
    });
    if(claim)return claim;
    const marker='[DevPulse shared manual:'+requestId+']';
    try{
      const result=await this.submitDraft(ctx,details,[{from_ms:startedMs,to_ms:endedMs}],marker,true,description);
      this.store.transaction(()=>{
        this.db.prepare("UPDATE shared_manual_requests SET status='completed',timesheet=?,updated_ms=? WHERE user=? AND request_key=?")
          .run(result.timesheet,this.now(),ctx.user,requestId);
      });
      const taskTimeSync=await this.onTimeSaved?.(details.tasks.map(t=>t.task)).catch(()=>({synced:false}))||{synced:false};
      return {...result,reported:true,taskTimeSync};
    }catch(e){
      this.store.transaction(()=>{
        this.db.prepare("UPDATE shared_manual_requests SET status='needs_review',updated_ms=? WHERE user=? AND request_key=? AND status='pending'")
          .run(this.now(),ctx.user,requestId);
      });
      fail(502,'Manual entry requires ERP confirmation. Do not submit again; ask a team leader to reconcile.');
    }
  }
}
