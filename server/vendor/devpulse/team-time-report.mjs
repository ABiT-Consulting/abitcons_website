/* Verified ERPNext team worklog by person → project → task.
   No browser role assumptions, no locally estimated or running time.
   Excludes cancelled/unverifiable entries and fails closed when ERP reads fail. */
const DAY=86400000;
const dubaiMidnight=day=>Date.parse(day+'T00:00:00+04:00');
const error=(status,message)=>{const e=new Error(message);e.status=status;throw e;};
const dateOk=day=>{
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
  const ms=Date.parse(day+'T00:00:00Z');
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===day;
};
export function teamTimePeriod(input={},today){
  if(!dateOk(today))error(500,'Invalid ERPNext report clock.');
  const to=input.to||today;
  const from=input.from||new Date(Date.parse(to+'T00:00:00Z')-6*DAY).toISOString().slice(0,10);
  if(!dateOk(from)||!dateOk(to))error(400,'Use valid report dates (YYYY-MM-DD).');
  const days=Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/DAY)+1;
  if(days<1||days>31||to>today)error(400,'Choose up to 31 days ending today or earlier.');
  return {from,to,days,startMs:dubaiMidnight(from),endMs:dubaiMidnight(to)+DAY};
}
export function verifiedLineSeconds(line,period){
  const hours=Number(line.hours);
  if(!Number.isFinite(hours)||hours<=0||hours>24*366)return 0;
  const started=Date.parse(String(line.from_time||'').replace(' ','T')+'+04:00');
  const finished=Date.parse(String(line.to_time||'').replace(' ','T')+'+04:00');
  if(!Number.isFinite(started)||!Number.isFinite(finished)||finished<=started)return 0;
  const overlap=Math.max(0,Math.min(finished,period.endMs)-Math.max(started,period.startMs));
  return hours*3600*overlap/(finished-started);
}
function ledgerEntries(db,members,period){
  if(!db||!members.length)return [];
  const before=period.startMs-DAY, after=period.endMs+DAY;
  const results=[];
  const qs=members.map(()=>'?').join(',');
  for(const [table,key,endCol] of [
    ['sessions','id','ended_ms'],
    ['shared_sessions','id','ended_ms'],
    ['shared_manual_requests','request_key','ended_ms']
  ]){
    const sql='SELECT user,timesheet,'+key+' AS marker FROM '+table+
      ' WHERE user IN ('+qs+") AND status='completed' AND timesheet IS NOT NULL"+
      ' AND '+endCol+'>=? AND started_ms<? LIMIT 501';
    const rows=db.prepare(sql).all(...members,before,after);
    if(rows.length>500)error(422,'Verified time exceeds safe report limits. Choose a shorter period.');
    results.push(...rows);
  }
  return results;
}
export async function buildTeamTimeReport(ctx,input,deps){
  if(!ctx?.user||!['leader','management'].includes(ctx.role))
    error(403,'Team work reports require a verified team leader or CEO role.');
  if(!Array.isArray(ctx.memberIds)||ctx.memberIds.length<1||ctx.memberIds.length>120||
    !ctx.memberIds.includes(ctx.user))
    error(403,'Verified ERPNext reporting scope is required.');
  const allowedUsers=new Set(ctx.memberIds);
  const period=teamTimePeriod(input,deps.today());
  // Server-revalidated project scope; a manager can access projects across this
  // authorized ERP tenant, a leader only projects held by their reporting team.
  const [projectRows,employeeRows]=await Promise.all([
    deps.projects(ctx),
    deps.list('Employee',['name','employee_name','user_id'],[['user_id','in',ctx.memberIds]],240,'name asc')
  ]);
  if(!Array.isArray(projectRows)||!Array.isArray(employeeRows))
    error(502,'ERPNext team project/employee verification unavailable.');
  const projects=new Map(projectRows.map(p=>[p.name,p]));
  const employees=new Map(employeeRows.filter(e=>allowedUsers.has(e.user_id))
    .map(e=>[e.name,e]));
  const employeeIds=[...employees.keys()];
  const ledger=ledgerEntries(deps.db,ctx.memberIds,period);
  const ledgerBySheet=new Map();
  for(const entry of ledger){
    if(!ledgerBySheet.has(entry.timesheet))ledgerBySheet.set(entry.timesheet,[]);
    ledgerBySheet.get(entry.timesheet).push(entry);
  }
  const names=new Set(ledgerBySheet.keys());
  for(let i=0;i<employeeIds.length;i+=40){
    const ids=employeeIds.slice(i,i+40);
    const rows=await deps.listPaged('Timesheet',
      ['name','employee','start_date','end_date','docstatus'],
      [['employee','in',ids],['start_date','>=',new Date(Date.parse(period.from+'T00:00:00Z')-DAY).toISOString().slice(0,10)],
       ['start_date','<=',period.to]],320,'start_date desc');
    if(!Array.isArray(rows))error(502,'ERPNext Timesheet list was not verified.');
    for(const row of rows)names.add(row.name);
  }
  if(names.size>240)error(422,'More than 240 ERP Timesheets match; choose a shorter date range.');
  const docs=[];
  const references=[...names];
  for(let i=0;i<references.length;i+=8){
    // No partial report on failed ERP reads: never silently report zero time.
    const batch=await Promise.all(references.slice(i,i+8).map(n=>deps.get('Timesheet',n)));
    if(batch.some(d=>!d||!Array.isArray(d.time_logs)))
      error(502,'ERPNext Timesheet readback incomplete. Please retry.');
    docs.push(...batch);
  }
  const grouped=new Map();
  const observedTasks=new Map();
  let draftSeconds=0,submittedSeconds=0,matchedDocs=0;
  for(const sheet of docs){
    const status=Number(sheet.docstatus);
    if(status!==0&&status!==1)continue;
    const sheetsLedger=ledgerBySheet.get(sheet.name)||[];
    const mappedUser=employees.get(sheet.employee)?.user_id||'';
    let matched=false;
    for(const line of sheet.time_logs){
      const project=String(line.project||'');
      const task=String(line.task||'');
      if(!project||!task||!projects.has(project))continue;
      const description=String(line.description||'');
      // A ledger marker proves an employee-free DevPulse entry belongs to
      // the original signed-in user. No free-text impersonation can grant scope.
      const verified=sheetsLedger.find(row=>
        allowedUsers.has(row.user)&&
        (description.includes(row.marker)||
          (sheetsLedger.length===1&&description.includes('[DevPulse user: '+row.user+']'))));
      const user=verified?.user||mappedUser;
      if(!allowedUsers.has(user))continue;
      const duration=verifiedLineSeconds(line,period);
      if(duration<=0)continue;
      const key=JSON.stringify([user,project,task]);
      if(!grouped.has(key))grouped.set(key,{user,project,task,seconds:0,draftSeconds:0,
        submittedSeconds:0,timesheets:new Set()});
      const group=grouped.get(key);
      group.seconds+=duration;
      if(status===0){group.draftSeconds+=duration;draftSeconds+=duration;}
      else{group.submittedSeconds+=duration;submittedSeconds+=duration;}
      group.timesheets.add(sheet.name);
      observedTasks.set(task,project);
      matched=true;
    }
    if(matched)matchedDocs++;
  }
  const taskLabels=new Map();
  const taskIds=[...observedTasks.keys()];
  for(let i=0;i<taskIds.length;i+=60){
    const rows=await deps.list('Task',['name','subject','project'],
      [['name','in',taskIds.slice(i,i+60)]],60,'name asc');
    for(const t of rows||[])if(observedTasks.get(t.name)===t.project)
      taskLabels.set(t.name,t.subject||t.name);
  }
  const entries=[...grouped.values()].map(e=>({
    user:e.user,
    memberName:employeeRows.find(x=>x.user_id===e.user)?.employee_name||e.user,
    project:e.project,projectName:projects.get(e.project)?.project_name||e.project,
    task:e.task,taskName:taskLabels.get(e.task)||e.task,
    seconds:Math.round(e.seconds),draftSeconds:Math.round(e.draftSeconds),
    submittedSeconds:Math.round(e.submittedSeconds),timesheets:[...e.timesheets]
  })).sort((a,b)=>a.user.localeCompare(b.user)||
    a.project.localeCompare(b.project)||a.task.localeCompare(b.task));
  const totalSeconds=entries.reduce((s,e)=>s+e.seconds,0);
  return {
    from:period.from,to:period.to,days:period.days,timeZone:'Asia/Dubai',
    source:'ERPNext verified Timesheets (Draft and Submitted)',
    reportScope:ctx.isCEO?'CEO':ctx.role==='leader'?'Team Leader':'Management',entries,
    totals:{seconds:totalSeconds,draftSeconds:Math.round(draftSeconds),
      submittedSeconds:Math.round(submittedSeconds),tasks:taskIds.length,
      projects:new Set(entries.map(e=>e.project)).size,
      members:new Set(entries.map(e=>e.user)).size,verifiedTimesheets:matchedDocs},
    members:ctx.memberIds.map(user=>({user,name:employeeRows.find(e=>e.user_id===user)?.employee_name||user})),
    projects:[...projects.values()].map(p=>({name:p.name,project_name:p.project_name||p.name})),
    note:'Shows ERP-confirmed lines only. Running timers and any entries without verified employee or DevPulse user attribution are excluded. Concurrent task timers may overlap; review such time before billing.'
  };
}

/**
 * Earliest ERP-confirmed work date for the current ERP-verified reporting scope.
 * Does not return raw timesheet rows, team memberships or another team's data.
 */
export async function firstTeamRecordedDate(ctx,deps){
  if(!ctx?.user||!['leader','management'].includes(ctx.role)||
    !Array.isArray(ctx.memberIds)||!ctx.memberIds.includes(ctx.user))
    error(403,'Team history requires an authorized team leader or CEO.');
  const today=deps.today();
  if(!dateOk(today))error(500,'Invalid ERPNext report clock.');
  const users=ctx.memberIds;
  const ids=users.map(()=>'?').join(',');
  const dates=[];
  for(const table of ['sessions','shared_sessions','shared_manual_requests']){
    const rows=deps.db.prepare(
      'SELECT MIN(started_ms) AS earliest FROM '+table+
      ' WHERE user IN ('+ids+") AND status='completed' AND timesheet IS NOT NULL"
    ).get(...users);
    if(Number.isFinite(rows?.earliest)&&rows.earliest>0)
      dates.push(new Date(rows.earliest+4*3600000).toISOString().slice(0,10));
  }
  const people=await deps.list('Employee',['name','user_id'],[['user_id','in',users]],240,'name asc');
  if(!Array.isArray(people))error(502,'ERPNext employees are temporarily unavailable.');
  const allowed=people.filter(p=>users.includes(p.user_id)).map(p=>p.name);
  for(let i=0;i<allowed.length;i+=40){
    const batch=allowed.slice(i,i+40);
    const sheets=await deps.list('Timesheet',['name','start_date'],
      [['employee','in',batch],['docstatus','<',2]],1,'start_date asc');
    if(sheets?.length&&dateOk(sheets[0].start_date))dates.push(sheets[0].start_date);
  }
  return {from:dates.length?dates.sort()[0]:today,to:today,
    source:'Earliest verified ERPNext Timesheet / DevPulse session in your authorized team'};
}
