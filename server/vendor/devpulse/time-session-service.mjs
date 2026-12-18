import {TimeSessionStore} from './time-session-store.mjs';

// ERPNext remains the authoritative record; the local DB is only an append-only
// timer state machine / idempotency guard, never a second timesheet ledger.
const reject=(status,message)=>{const e=new Error(message);e.status=status;throw e;};
const validId=s=>typeof s==='string' && s.length<=145 && /^[\w. -]+$/.test(s);
const unfinished=task=>!['completed','cancelled'].includes(String(task?.status||'').trim().toLowerCase());
const zone='Asia/Dubai';
const dateParts=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const erpDate=ms=>dateParts.format(new Date(ms)).replace('T',' ');
const detail=u=>`[ABIT DevPulse VoiceTime session:${u}]`;

export class TimeSessionService {
  constructor({store, list, listPaged, get, erp, projectTasks, allAssignments,onTimeSaved,catalog=null}) {
    this.catalog=catalog;
    this.store=store;this.list=list;this.listPaged=listPaged||list;this.get=get;this.erp=erp;
    this.projectTasks=projectTasks;this.allAssignments=allAssignments;this.onTimeSaved=onTimeSaved;
  }
  async myTasks(ctx,project) {
    const tasks=(await this.projectTasks(ctx,project)).tasks;
    const allowed=await this.allAssignments([ctx.user]);
    const names=new Set(allowed.filter(a=>a.allocated_to===ctx.user&&a.status==='Open').map(a=>a.reference_name));
    return tasks.filter(t=>names.has(t.name));
  }
  async choices(ctx,{includeClosed=false,fresh=false}={}) {
    if(this.catalog){
      const value=await this.catalog(ctx,{fresh});
      // Full visibility and permitted actions are independent. Legacy clients
      // retain eligible tasks; updated screens use allTasks for complete lists.
      const short=t=>({name:t.name,subject:t.subject,project:t.project,status:t.status,
        priority:t.priority,projectMissing:t.projectMissing,personalTask:t.personalTask,canStart:t.canStart,
        canLogManual:t.canLogManual,unavailableReason:t.unavailableReason});
      return {projects:value.projects,allTasks:value.allTasks.map(short),
        tasks:(includeClosed?value.manualTasks:value.tasks).map(short),
        revision:value.revision,counts:value.counts,warnings:value.warnings,
        schemaVersion:value.schemaVersion,scope:value.scope};
    }
    const assignments=(await this.allAssignments([ctx.user])).filter(a=>a.allocated_to===ctx.user);
    const relevantAssignments=assignments.filter(a=>includeClosed || a.status==='Open');
    const wanted=new Set(relevantAssignments.map(a=>a.reference_name));
    // Match existing profile/dashboard project visibility, which includes
    // historical Task assignments. Closed/Cancelled ToDos may keep a project
    // in the dropdown, but only wanted (current Open) tasks can start timers.
    // Bounded, byte-measured GET batches keep this full union safe to fetch.
    const allowed=await this.projectTasksForActive(ctx,assignments);
    const tasks=allowed.filter(t=>wanted.has(t.name) &&
      String(t.status||'').trim().toLowerCase()!=='cancelled' && (includeClosed||unfinished(t)));
    const [taskProjects,projectAssignments]=await Promise.all([
      this.projectsForTasks(ctx,allowed),this.directlyAssignedProjects(ctx)
    ]);
    // Project-level ERP assignment must remain visible even when all of the
    // user's Task ToDos have been completed or closed. It does NOT grant the
    // right to start a timer against anyone else's Task.
    const projects=[...new Map([...taskProjects,...projectAssignments].map(p=>[p.name,p])).values()]
      .sort((a,b)=>String(a.project_name||a.name).localeCompare(String(b.project_name||b.name)));
    return {projects,tasks};
  }
  async directlyAssignedProjects(ctx) {
    const user=String(ctx.user||'').trim().toLowerCase();
    if(!/^[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(user))return [];
    const [rows,todos]=await Promise.all([
      this.listPaged('Project',['name','project_name','status','_assign'],
        [['_assign','like','%'+user+'%']],5000),
      this.listPaged('ToDo',['reference_name','reference_type','allocated_to','status'],
        [['reference_type','=','Project'],['allocated_to','=',user],['status','=','Open']],5000)
    ]);
    // A project can be assigned through ERP's _assign JSON and/or its open
    // Project ToDo. Treat both as legitimate, while matching the EXACT user.
    // Completed projects remain visible (e.g. SAP Learning), but cannot be
    // used to create new work through the existing closed-project guard.
    const assigned=rows.filter(p=>{
      let members;
      try{members=Array.isArray(p._assign)?p._assign:JSON.parse(p._assign||'[]');}
      catch{return false;}
      return Array.isArray(members)&&members.some(x=>
        typeof x==='string'&&x.trim().toLowerCase()===user);
    });
    const byId=new Map(assigned.map(({name,project_name,status})=>
      [name,{name,project_name,status}]));
    const missing=[...new Set(todos.filter(t=>
      t.reference_type==='Project'&&t.allocated_to===user&&
      t.status==='Open'&&validId(t.reference_name)
    ).map(t=>t.reference_name))].filter(name=>!byId.has(name));
    for(let i=0;i<missing.length;i+=24){
      const names=missing.slice(i,i+24);
      const projects=await this.list('Project',['name','project_name','status'],
        [['name','in',names]],24);
      for(const p of projects)if(names.includes(p.name))
        byId.set(p.name,{name:p.name,project_name:p.project_name,status:p.status});
    }
    return [...byId.values()].filter(p=>
      String(p.status||'').trim().toLowerCase()!=='cancelled');
  }
  async projectTasksForActive(ctx,assignments) {
    const names=[...new Set(assignments.map(a=>a.reference_name).filter(validId))];
    if(names.length>5000)reject(422,'ERPNext task assignments exceed supported size.');
    const all=[];
    // Respect ERPNext's 4094-byte request-line ceiling, including URL-encoded
    // long Task IDs. Keep GET concurrency bounded to avoid ERP gateway 502s.
    const fields=['name','subject','project','status','priority'];
    const fits=ids=>Buffer.byteLength('/api/resource/Task?'+new URLSearchParams({
      fields:JSON.stringify(fields),filters:JSON.stringify([['name','in',ids]]),
      limit_page_length:String(ids.length),order_by:'modified desc'
    }).toString(),'utf8')<3500;
    const batches=[];
    let pending=[];
    for(const id of names){
      if(pending.length>=24||!fits([...pending,id])){
        if(pending.length)batches.push(pending);
        if(!fits([id]))reject(422,'Task ID exceeds ERPNext request-line budget.');
        pending=[];
      }
      pending.push(id);
    }
    if(pending.length)batches.push(pending);
    for(let i=0;i<batches.length;i+=3){
      const group=await Promise.all(batches.slice(i,i+3).map(names=>
        this.list('Task',fields,[['name','in',names]],names.length)));
      all.push(...group.flat());
    }
    return all;
  }
  async projectsForTasks(ctx,tasks) {
    const projects=[...new Set(tasks.map(t=>t.project).filter(validId))];
    if(!projects.length)return [];
    const rows=[];
    const batches=[];
    for(let i=0;i<projects.length;i+=70)batches.push(projects.slice(i,i+70));
    for(let i=0;i<batches.length;i+=3){
      const group=await Promise.all(batches.slice(i,i+3).map(names=>
        this.list('Project',['name','project_name','status'],[['name','in',names]],70)));
      rows.push(...group.flat());
    }
    return rows;
  }
  async activityTypes(){return this.listPaged('Activity Type',['name'],[],5000,'name asc');}
  async employee(ctx) {
    const employees=await this.list('Employee',['name','user_id','company'],[['user_id','=',ctx.user]],10);
    if(employees.length!==1 || !employees[0].company)reject(422,'Link exactly one Employee and company to this ERPNext user before starting a timer.');
    return employees[0];
  }
  async start(ctx,input) {
    if(this.sharedActive?.(ctx.user))reject(409,'Finish or reconcile the shared timer before starting an individual timer.');
    const {project,task}=input;
    const description=String(input.description||'Work on assigned task via DevPulse TimeLog').trim().slice(0,500);
    if(!validId(project)||!validId(task))reject(400,'Choose an ERPNext project and task.');

    // Verify only the specifically selected ERP task and its ToDo assignment.
    // Fetching a lead's entire project portfolio here can stall Start for
    // tens of seconds and is unnecessary for a single authorized timer.
    const [match,assignment]=await Promise.all([
      this.get('Task',task),
      this.list('ToDo',['name','reference_name','reference_type','allocated_to','status'],[
        ['reference_type','=','Task'],['reference_name','=',task],
        ['allocated_to','=',ctx.user],['status','=','Open']
      ],5)
    ]);
    if(!match||match.name!==task||match.project!==project||
       !assignment.some(a=>a.reference_name===task&&a.reference_type==='Task'&&
         a.allocated_to===ctx.user&&a.status==='Open'))
      reject(403,'This ERP Task is not currently assigned to your user in that project.');
    if(!unfinished(match))reject(409,'Cannot start time on a completed or cancelled task.');
    // A missing parent is visible for review, never a writable timer target.
    // Recheck only this Project; do not load a large role catalog on Start.
    if(this.catalog){
      const parent=await this.get('Project',project);
      if(!parent||parent.name!==project)reject(403,'This Task has no verified ERPNext Project.');
    }
    // Starting a server-clock timer requires a valid ERP Task assignment,
    // not an HR Employee record. Timesheet.employee is optional in this ERP.
    const available=await this.activityTypes();
    if(!available.length)reject(422,'No ERPNext Activity Type is configured.');
    const preferred=available.find(a=>a.name===ctx.defaultActivity)?.name||
      available.find(a=>a.name==='Development')?.name||available[0].name;
    const activity=String(input.activity||preferred);
    if(!available.some(a=>a.name===activity))reject(400,'Select an existing ERPNext Activity Type.');
    if(this.sharedActive?.(ctx.user))reject(409,'A shared timer is already running.');
    const res=this.store.start({user:ctx.user,project,task,activity,description});
    if(res.conflict)reject(409,res.reason==='same_task'?'This task already has an active timer.': 'Maximum eight active or unsettled task timers per user.');
    return {...res.session,overlappingCount:res.overlappingCount||0};
  }
  active(ctx){return this.store.present(this.store.one(ctx.user));}
  actives(ctx){return this.store.actives(ctx.user).map(row=>this.store.present(row));}
  history(ctx){return this.store.recent(ctx.user,50).map(row=>this.store.present(row));}
  team(ctx) {
    if(!['management','leader'].includes(ctx.role))return [];
    return this.store.team(ctx.memberIds).map(row=>this.store.present(row));
  }
  pause(ctx,id) {
    const result=this.store.pause(id,ctx.user);
    if(result.missing)reject(404,'Timer not found.');
    if(result.invalid)reject(409,'Only a running timer can be paused.');
    return result.session;
  }
  resume(ctx,id) {
    const result=this.store.resume(id,ctx.user);
    if(result.missing)reject(404,'Timer not found.');
    if(result.invalid)reject(409,'Only a paused timer can resume.');
    return result.session;
  }
  async stop(ctx,id) {
    const first=this.store.get(id,ctx.user);
    if(!first)reject(404,'Timer not found.');
    if(first.status==='completed')return this.store.present(first);
    if(['syncing','needs_review'].includes(first.status))return this.store.present(first);
    // Verify ERP mapping and project company BEFORE ending a timer. Missing
    // configuration must not turn a perfectly good running clock into a
    // permanently locked, unverified posting.
    const employees=await this.list('Employee',['name','user_id','company'],[['user_id','=',ctx.user]],10);
    if(employees.length>1)reject(422,'Multiple Employee links found. Ask HR to resolve duplicates before saving.');
    const project=await this.get('Project',first.project);
    const company=employees[0]?.company||project?.company;
    if(!company)reject(422,'This ERPNext project has no company. Choose a company in ERPNext before stopping.');
    const pending=this.store.beginStop(id,ctx.user);
    if(pending.invalid)reject(409,'Only running or paused timers can be stopped.');
    const segs=pending.segments.filter(s=>s.to_ms>s.from_ms);
    if(segs.reduce((sum,s)=>sum+s.to_ms-s.from_ms,0)<1000){
      // Less than one second is not a billable ERP entry. Unlock immediately.
      return this.store.discardEmpty(id,ctx.user);
    }
    const overlap=this.store.hasConcurrentWindow(id,ctx.user);
    const lines=segs.map(segment=>({
      activity_type:first.activity,
      from_time:erpDate(segment.from_ms),
      to_time:erpDate(segment.to_ms),
      hours:Number(((segment.to_ms-segment.from_ms)/3600000).toFixed(5)),
      project:first.project,
      task:first.task,
      description:first.description+' '+detail(id)+(overlap?' [CONCURRENT TIMER — review overlapping hours before billing]':''),
      is_billable:overlap?0:undefined
    }));
    let saved;
    try {
      // ERPNext Timesheet's Employee link is optional; the legal company is
      // sourced from the actual ERPNext Project, never guessed from the user.
      // Attribution remains explicit even for unlinked HR identities.
      // The UUID is used to verify every segment and deduplicate retries.
      for(const line of lines)line.description+=' [DevPulse user: '+ctx.user+']';
      const body={doctype:'Timesheet',company,time_logs:lines};
      if(employees.length===1)body.employee=employees[0].name;
      const create=await this.erp('POST','/api/resource/Timesheet',undefined,body);
      if(!create?.name)throw Error('ERPNext did not return a Timesheet ID');
      // Confirm from ERPNext, not just a network response.
      const verified=await this.get('Timesheet',create.name);
      if(!verified?.time_logs?.some(x=>x.task===first.task &&
        String(x.description||'').includes(detail(id)) &&
        String(x.description||'').includes('[DevPulse user: '+ctx.user+']'))) {
        throw Error('ERPNext time-log confirmation missing');
      }
      saved=this.store.verified(id,ctx.user,create.name);
    } catch (error) {
      // A network failure after POST could mean ERPNext committed the record.
      // Never retry blindly: keep the user-visible sync state for reconciliation.
      this.store.needsReview(id,ctx.user,'ERP_SYNC_UNVERIFIED');
      reject(502,'Timer stopped, but ERPNext confirmation is pending. No automatic duplicate posting will occur. Contact your team lead for reconciliation.');
    }
    // A Task update failure must not invalidate the already verified Draft.
    const taskTimeSync=await this.onTimeSaved?.([first.task]).catch(()=>({synced:false})) || {synced:false};
    return {...saved,taskTimeSync};
  }
  async reconcile(ctx,id,timesheet) {
    if(!['management','leader'].includes(ctx.role))reject(403,'Only a management or team lead can reconcile Timesheets.');
    if(typeof id!=='string'||!/^[-a-f0-9]{36}$/i.test(id)||!validId(timesheet))reject(400,'Provide a valid timer and ERPNext Timesheet ID.');
    const row=this.store.getAny(id);
    if(!row||!ctx.memberIds.includes(row.user))reject(404,'Timer not found in your authorized team.');
    if(!['needs_review','syncing'].includes(row.status))reject(409,'Timer is not awaiting reconciliation.');
    const employee=await this.list('Employee',['name','user_id'],[['user_id','=',row.user]],10);
    if(employee.length>1)reject(422,'ERP employee identity mapping is ambiguous.');
    const doc=await this.get('Timesheet',timesheet);
    if((employee.length===1 && doc.employee!==employee[0].name) || !doc.time_logs?.some(line=>
      line.task===row.task && line.project===row.project && String(line.description||'').includes(detail(id)))){
      reject(409,'The Timesheet does not match the timer UUID, owner, project and task.');
    }
    const saved=this.store.verified(id,row.user,timesheet);
    const taskTimeSync=await this.onTimeSaved?.([row.task]).catch(()=>({synced:false})) || {synced:false};
    return {...saved,taskTimeSync};
  }

}
