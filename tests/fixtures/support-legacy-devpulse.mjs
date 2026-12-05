import { allocateSharedTime } from "../../server/vendor/devpulse/shared-time.mjs";
import { mkdtempSync, writeFileSync, rmSync, chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createDevPulseLegacyReadAdapter } from "../../server/support-devpulse-legacy-read.js";

const sha=value=>createHash("sha256").update(value).digest("hex");
export function makeLegacyDevPulseFixture(options={}) {
  const directory=mkdtempSync(join(tmpdir(),"support-original-ledger-read-"));
  const erpSite=options.erpSite || "https://legacy-erp.test", user=options.user || "person@legacy.test",
    company=options.company || "Legacy Fixture Company",projectId=options.projectId || "LEGACY-PROJECT",
    taskId=options.taskId || "LEGACY-TASK",id=options.id || "TS-LEGACY-001";
  const ledgerPath=join(directory,"original.sqlite"),db=new DatabaseSync(ledgerPath);
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec(`
    CREATE TABLE sessions(id TEXT PRIMARY KEY,user TEXT NOT NULL,project TEXT NOT NULL,task TEXT NOT NULL,
      activity TEXT NOT NULL,description TEXT NOT NULL,status TEXT NOT NULL,started_ms INTEGER NOT NULL,
      active_since_ms INTEGER,elapsed_ms INTEGER NOT NULL DEFAULT 0,ended_ms INTEGER,timesheet TEXT,
      error_code TEXT,updated_ms INTEGER NOT NULL);
    CREATE TABLE segments(id INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT NOT NULL,from_ms INTEGER NOT NULL,to_ms INTEGER NOT NULL);
    CREATE TABLE shared_sessions(id TEXT PRIMARY KEY,user TEXT NOT NULL,status TEXT NOT NULL,timesheet TEXT,
      tasks_json TEXT,activity TEXT,description TEXT,started_ms INTEGER,active_since_ms INTEGER,elapsed_ms INTEGER,
      ended_ms INTEGER,allocation_json TEXT,error_code TEXT,updated_ms INTEGER);
    CREATE TABLE shared_segments(id INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT NOT NULL,from_ms INTEGER,to_ms INTEGER);
    CREATE TABLE shared_manual_requests(user TEXT NOT NULL,request_key TEXT NOT NULL,status TEXT NOT NULL,timesheet TEXT,
      payload_hash TEXT,tasks_json TEXT,started_ms INTEGER,ended_ms INTEGER,updated_ms INTEGER,
      PRIMARY KEY(user,request_key));
  `);
  chmodSync(ledgerPath,0o600);
  const start=Date.parse("2026-12-02T08:00:00Z"),end=start+60000,sessionId="original-session-1";
  db.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?, ?,NULL,?,?,?,NULL,?)")
    .run(sessionId,user,projectId,taskId,"Development","Private original work","completed",start,end-start,end,id,end+1000);
  if (options.singleInterval !== true) db.prepare("INSERT INTO segments(session_id,from_ms,to_ms) VALUES(?,?,?)")
    .run(sessionId,start,end);
  const doc={name:id,doctype:"Timesheet",user:"",employee:"",company,docstatus:0,modified:"2026-12-02 12:01:01",
    time_logs:[{name:id+"-DETAIL-1",parent:id,parenttype:"Timesheet",project:projectId,task:taskId,
      activity_type:"Development",from_time:"2026-12-02 12:00:00",to_time:"2026-12-02 12:01:00",
      hours:0.01667,is_billable:0,billable_hours:0,description:"No identity marker is required."}]};
  const docs=new Map([[id,doc]]), users=new Map([[user,{name:user,enabled:1}]]),
    projects=new Map([[projectId,{name:projectId,company}]]),tasks=new Map([[taskId,{name:taskId,project:projectId}]]);
  const reads=[];
  const providers={
    readTimesheet:async nativeId=>{reads.push(["Timesheet",nativeId]);return structuredClone(docs.get(nativeId));},
    readUser:async nativeId=>{reads.push(["User",nativeId]);return structuredClone(users.get(nativeId));},
    readProject:async nativeId=>{reads.push(["Project",nativeId]);return structuredClone(projects.get(nativeId));},
    readTask:async nativeId=>{reads.push(["Task",nativeId]);return structuredClone(tasks.get(nativeId));},
  };
  const sources=["server","store","timer","shared"].map(role=>{
    const path=join(directory,role+".mjs"),content=role==="server"?"const ERP_URL = '"+erpSite+"';\n":"// Reviewed synthetic "+role+" source fixture.\n";
    const pinned=role==="shared"?content+allocateSharedTime.toString()+"\n":content;
    writeFileSync(path,pinned);return {role,path,sha256:sha(pinned)};
  });
  const info=statSync(ledgerPath);
  const configuration={version:1,reviewed:true,mode:"READ_ONLY_LEGACY_ATTRIBUTION",erpSite,
    ledger:{path:ledgerPath,device:String(info.dev),inode:String(info.ino),schemaHash:sha(JSON.stringify(db.prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
    ).all().map(row=>[row.type,row.name,row.tbl_name,row.sql])))},
    sources,approvedProjectIds:[projectId],sourceTimeZone:"Asia/Dubai"};
  const addShared = ({manual=false,nativeId=manual?"TS-MANUAL-001":"TS-SHARED-001",from=start+120000,to=from+120000}={}) => {
    const key=manual?"original-manual-request-0001":"original-shared-session-0001",secondTask=taskId+"-SECOND";
    tasks.set(secondTask,{name:secondTask,project:projectId});
    const selected=[{project:projectId,task:taskId,weight:1},{project:projectId,task:secondTask,weight:2}];
    const activity="Development",description="Reviewed historical shared manual work";
    const allocation=allocateSharedTime([{from_ms:from,to_ms:to}],selected);
    if(manual) {
      const payloadHash=sha(JSON.stringify({tasks:selected,activity,minutes:(to-from)/60000,endedAt:to,description}));
      db.prepare("INSERT INTO shared_manual_requests VALUES(?,?,'completed',?,?,?,?,?,?)")
        .run(user,key,nativeId,payloadHash,JSON.stringify(selected),from,to,to+1000);
    } else {
      db.prepare("INSERT INTO shared_sessions(id,user,status,timesheet,tasks_json,activity,description,started_ms,active_since_ms,elapsed_ms,ended_ms,allocation_json,updated_ms) VALUES(?,?,'completed',?,?,?,?,?,NULL,?,?,?,?)")
        .run(key,user,nativeId,JSON.stringify(selected),activity,description,from,to-from,to,JSON.stringify(allocation.taskSeconds),to+1000);
      db.prepare("INSERT INTO shared_segments(session_id,from_ms,to_ms) VALUES(?,?,?)").run(key,from,to);
    }
    const marker=manual?"[DevPulse shared manual:"+key+"]":"[DevPulse shared:"+key+"]";
    const native={name:nativeId,doctype:"Timesheet",user:"",employee:"",company,docstatus:0,
      modified:"2026-12-02 12:04:01",time_logs:allocation.lines.map((line,index)=>({
        name:nativeId+"-DETAIL-"+index,parent:nativeId,parenttype:"Timesheet",project:line.project,task:line.task,
        activity_type:activity,from_time:line.from_time,to_time:line.to_time,hours:line.hours,
        is_billable:0,billable_hours:0,description:(manual?"USER-REPORTED MISSED TIMER":"SHARED ELAPSED TIMER")+
          " — proportional allocation, not sequential real task execution. "+description+" "+marker+" [DevPulse user: "+user+"]",
      }))};
    docs.set(nativeId,native);
    return {key,id:nativeId,doc:native,tasks:selected,allocation,from,to,manual,description,activity};
  };
  const adapter=createDevPulseLegacyReadAdapter({configuration,providers});
  return {directory,erpSite,user,company,projectId,taskId,id,sessionId,start,end,
    fromNativeDate:"2026-12-02",toNativeDate:"2026-12-02",doc,docs,users,projects,tasks,db,reads,
    configuration,providers,adapter,addShared,close(){db.close();rmSync(directory,{recursive:true,force:true});}};
}
