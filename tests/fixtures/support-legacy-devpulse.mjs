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
    CREATE TABLE shared_sessions(id TEXT PRIMARY KEY,user TEXT NOT NULL,status TEXT NOT NULL,timesheet TEXT);
    CREATE TABLE shared_manual_requests(user TEXT NOT NULL,request_key TEXT NOT NULL,status TEXT NOT NULL,timesheet TEXT,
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
    writeFileSync(path,content);return {role,path,sha256:sha(content)};
  });
  const info=statSync(ledgerPath);
  const configuration={version:1,reviewed:true,mode:"READ_ONLY_LEGACY_ATTRIBUTION",erpSite,
    ledger:{path:ledgerPath,device:String(info.dev),inode:String(info.ino),schemaHash:sha(JSON.stringify(db.prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
    ).all().map(row=>[row.type,row.name,row.tbl_name,row.sql])))},
    sources,approvedProjectIds:[projectId],sourceTimeZone:"Asia/Dubai"};
  const adapter=createDevPulseLegacyReadAdapter({configuration,providers});
  return {directory,erpSite,user,company,projectId,taskId,id,sessionId,start,end,
    fromNativeDate:"2026-12-02",toNativeDate:"2026-12-02",doc,docs,users,projects,tasks,db,reads,
    configuration,providers,adapter,close(){db.close();rmSync(directory,{recursive:true,force:true});}};
}
