import { allocateSharedTime } from "./vendor/devpulse/shared-time.mjs";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { formatNativeDateTime, parseNativeDateTime } from "./support-native-time.js";

const issued = new WeakMap();
const exact = value => typeof value === "string" && value.length > 0 && value === value.trim() &&
  value.length <= 300 && !/[\u0000-\u001f\u007f]/u.test(value);
const sha = value => createHash("sha256").update(value).digest("hex");
const fail = message => { throw Object.assign(new Error(message), {
  status:503, code:"LEGACY_TIME_PROVENANCE_UNVERIFIED", complete:false
}); };
const nullable = value => value === undefined || value === null || value === "" ? null : value;
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort()
    .filter(key => value[key] !== undefined).map(key => [key,canonical(value[key])]));
  return value;
};
const hash = value => sha(JSON.stringify(canonical(value)) ?? "[undefined]");
const fullFingerprint = doc => {
  if (!doc || !Array.isArray(doc.time_logs)) return null;
  const { legacyOwnership: ignored, ...native } = doc;
  return hash(native);
};
const deepFreeze = value => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
};
const ids = (value, label, {empty=true}={}) => {
  if (!Array.isArray(value) || value.length > 10000 || !empty && !value.length ||
      value.some(item => !exact(item)) || new Set(value).size !== value.length) fail("Invalid legacy read " + label + ".");
  return [...value].sort();
};
const validSite = value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
      (url.pathname === "" || url.pathname === "/") && value === url.origin;
  } catch { return false; }
};
const schemaFingerprint = db => sha(JSON.stringify(db.prepare(
  "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
).all().map(row => [row.type,row.name,row.tbl_name,row.sql])));
const required = {
  sessions:["id","user","project","task","activity","status","started_ms","ended_ms","elapsed_ms","timesheet","updated_ms"],
  segments:["id","session_id","from_ms","to_ms"],
  shared_sessions:["id","user","status","timesheet"],
  shared_manual_requests:["user","request_key","status","timesheet"]
};
const pool = async (values, work, concurrency=4) => {
  const results = new Array(values.length); let next=0;
  await Promise.all(Array.from({length:Math.min(concurrency,values.length)},async () => {
    while (next < values.length) { const index=next++; results[index]=await work(values[index]); }
  }));
  return results;
};

/** Private reference only. Its read scope never authorizes assignment or native time writes. */
export function readDevPulseLegacyReadConfiguration(path = process.env.SUPPORT_DEVPULSE_LEGACY_READ_CONFIG_FILE || "") {
  if (!path) return null;
  try {
    if (!isAbsolute(path)) fail("An absolute private legacy read configuration reference is required.");
    const info=lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink() || realpathSync(path) !== path || info.nlink !== 1 ||
        (info.mode & 0o077) !== 0 || info.size > 65536 ||
        typeof process.getuid === "function" && info.uid !== process.getuid()) {
      fail("The legacy read reference must be an owned private regular file.");
    }
    const configuration=JSON.parse(readFileSync(path,"utf8"));
    if (configuration?.version !== 1 || configuration.reviewed !== true ||
        configuration.mode !== "READ_ONLY_LEGACY_ATTRIBUTION" || !validSite(configuration.erpSite))
      fail("The legacy read reference is not a reviewed attribution configuration.");
    return configuration;
  } catch(error) {
    if (error?.code === "LEGACY_TIME_PROVENANCE_UNVERIFIED") throw error;
    fail("The private legacy read configuration could not be loaded.");
  }
}

/**
 * This is an attribution read adapter, never a writer or an assignment-history
 * adapter. The ledger supplies original identity and an exact native ID; every
 * native row is independently compared before a module-branded proof is issued.
 */
export function createDevPulseLegacyReadAdapter({configuration,providers}={}) {
  if (!configuration || configuration.version !== 1 || configuration.reviewed !== true ||
      configuration.mode !== "READ_ONLY_LEGACY_ATTRIBUTION" || !validSite(configuration.erpSite) ||
      configuration.sourceTimeZone !== "Asia/Dubai" ||
      !["readTimesheet","readProject","readTask","readUser"].every(key => typeof providers?.[key] === "function")) {
    fail("A reviewed read-only original DevPulse source binding is required.");
  }
  const config=structuredClone(configuration), ledger=config.ledger;
  config.approvedProjectIds=ids(config.approvedProjectIds,"Projects",{empty:false});
  if (!ledger || !isAbsolute(ledger.path || "") || !/^\d+$/.test(String(ledger.device)) ||
      !/^\d+$/.test(String(ledger.inode)) || !/^[a-f0-9]{64}$/.test(ledger.schemaHash || "") ||
      ledger.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(ledger.sha256) ||
      !Array.isArray(config.sources) || config.sources.length !== 4 ||
      JSON.stringify(config.sources.map(item=>item?.role).sort()) !== JSON.stringify(["server","shared","store","timer"])) {
    fail("The exact original ledger and source identities are unavailable.");
  }
  for (const source of config.sources) {
    if (!isAbsolute(source.path || "") || !/^[a-f0-9]{64}$/.test(source.sha256 || "")) fail("The original source binding is incomplete.");
  }
  config.sources.sort((a,b)=>a.role.localeCompare(b.role));
  deepFreeze(config);
  const sourceId="devpulse-legacy-source-v1:"+hash(config);
  const verifyFiles = () => {
    try {
    const info=statSync(ledger.path);
    if (!info.isFile() || realpathSync(ledger.path) !== ledger.path ||
        String(info.dev) !== String(ledger.device) || String(info.ino) !== String(ledger.inode) ||
        (info.mode & 0o077) !== 0) fail("The reviewed original ledger identity or private access changed.");
    if (ledger.sha256 && ((info.mode & 0o222) !== 0 ||
        ["-wal", "-shm", "-journal"].some(suffix => existsSync(ledger.path + suffix)) ||
        sha(readFileSync(ledger.path)) !== ledger.sha256)) {
      fail("The reviewed immutable historical snapshot bytes, readonly mode or sidecar state changed.");
    }
    for (const source of config.sources) {
      if (realpathSync(source.path) !== source.path || !statSync(source.path).isFile()) fail("The reviewed original source path changed.");
      const text=readFileSync(source.path,"utf8");
      if (sha(text) !== source.sha256) fail("The original DevPulse source changed after review.");
      if (source.role === "server") {
        const site=/\bconst\s+ERP_URL\s*=\s*(['"])([^'"]+)\1\s*;/.exec(text)?.[2];
        if (site !== config.erpSite) fail("The original DevPulse ERP site binding does not match.");
      }
    }
    } catch (error) {
      if (error?.code === "LEGACY_TIME_PROVENANCE_UNVERIFIED") throw error;
      fail("The reviewed original source and ledger files are unavailable.");
    }
  };
  const readSnapshot = callback => {
    verifyFiles();
    let db;
    try {
      db=new DatabaseSync(ledger.path,{readOnly:true});
      db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN;");
      if (db.prepare("PRAGMA query_only").get()?.query_only !== 1 ||
          schemaFingerprint(db) !== ledger.schemaHash) fail("The reviewed original ledger schema changed.");
      for (const [table,columns] of Object.entries(required)) {
        const actual=new Set(db.prepare("PRAGMA table_info("+table+")").all().map(row=>row.name));
        if (columns.some(column=>!actual.has(column))) fail("The original ledger is missing required provenance fields.");
      }
      const value=callback(db);
      db.exec("ROLLBACK");
      verifyFiles();
      return value;
    } catch (error) {
      if (error?.code === "LEGACY_TIME_PROVENANCE_UNVERIFIED") throw error;
      fail("The original DevPulse ledger could not be inspected read-only.");
    } finally { try { db?.close(); } catch {} }
  };
  const selection = row => {
    let tasks;
    try { tasks = JSON.parse(row.tasks_json); } catch { fail("Original shared selection is unreadable."); }
    if (!Array.isArray(tasks) || !tasks.length || tasks.length > 8 ||
        tasks.some(task => !exact(task?.task) || !exact(task?.project) ||
          task.weight !== undefined && (!Number.isInteger(task.weight) || task.weight < 1 || task.weight > 100)) ||
        new Set(tasks.map(task => task.task)).size !== tasks.length) {
      fail("Original shared selection is incomplete, duplicated or invalid.");
    }
    return tasks;
  };
  const snapshot = id => readSnapshot(db => {
    const tables=["sessions","shared_sessions","shared_manual_requests"], links=[];
    for (const table of tables) {
      const rows=db.prepare("SELECT * FROM "+table+" WHERE timesheet=? LIMIT 3").all(id);
      for (const row of rows) links.push({table,row:{...row}});
    }
    if (links.length > 1) fail("The original native Timesheet link is ambiguous.");
    if (!links.length || links[0].row.status !== "completed") return null;
    const {table,row}=links[0];
    if (table==="sessions") {
      if (!config.approvedProjectIds.includes(row.project)) return null;
      const segments=db.prepare("SELECT id,session_id,from_ms,to_ms FROM segments WHERE session_id=? ORDER BY id").all(row.id).map(item=>({...item}));
      if (segments.length > 20000) fail("The complete original segment set exceeds the reviewed bound.");
      return {table,row,segments};
    }
    const tasks=selection(row);
    if (tasks.some(task=>!config.approvedProjectIds.includes(task.project))) return null;
    let segments=[];
    if (table==="shared_sessions") {
      segments=db.prepare("SELECT id,session_id,from_ms,to_ms FROM shared_segments WHERE session_id=? ORDER BY id")
        .all(row.id).map(item=>({...item}));
      if (!segments.length || segments.length > 20000) fail("Complete original shared intervals are unavailable.");
    }
    return {table,row,tasks,segments};
  });
  const cacheRead = (cache,kind,id) => {
    const key=JSON.stringify([kind,id]);
    if (!cache.has(key)) cache.set(key,Promise.resolve().then(()=>providers[kind](id)));
    return cache.get(key);
  };
  const context = () => ({first:new Map(),last:new Map()});
  const proveShared = async (id, supplied, reads, original) => {
    const row=original.row, manual=original.table==="shared_manual_requests", tasks=original.tasks;
    const key=manual?row.request_key:row.id;
    if (!exact(key) || !exact(row.user) || !Number.isSafeInteger(row.started_ms) ||
        !Number.isSafeInteger(row.ended_ms) || row.ended_ms<=row.started_ms || row.timesheet!==id ||
        !manual && (!exact(row.activity) || row.active_since_ms!==null || !Number.isSafeInteger(row.elapsed_ms) || row.elapsed_ms<=0)) {
      fail("The completed original shared/manual attribution is inconsistent.");
    }
    const originalSharedSource=readFileSync(config.sources.find(source=>source.role==="shared").path,"utf8");
    if (!originalSharedSource.includes(allocateSharedTime.toString())) {
      fail("The pinned original shared allocator differs from this reviewed read projection.");
    }
    let segments=manual?[{from_ms:row.started_ms,to_ms:row.ended_ms}]:original.segments;
    let end=null,total=0;const ids=new Set();
    for (const segment of segments) {
      if (!Number.isSafeInteger(segment.from_ms) || !Number.isSafeInteger(segment.to_ms) ||
          segment.to_ms<=segment.from_ms || segment.from_ms<row.started_ms || segment.to_ms>row.ended_ms ||
          end!==null && segment.from_ms<end ||
          !manual && (segment.session_id!==key || !Number.isSafeInteger(segment.id) || ids.has(segment.id))) {
        fail("Original shared/manual intervals are incomplete, overlapping or duplicated.");
      }
      ids.add(segment.id); end=segment.to_ms; total+=segment.to_ms-segment.from_ms;
    }
    if (!manual && total!==row.elapsed_ms) fail("Original shared elapsed time disagrees with its full interval set.");
    let allocation;
    try { allocation=allocateSharedTime(segments,tasks); } catch { fail("Original shared allocation cannot be reproduced exactly."); }
    if (!manual) {
      let stored;try{stored=JSON.parse(row.allocation_json);}catch{fail("Original shared allocation receipt is missing.");}
      if(hash(stored)!==hash(allocation.taskSeconds))fail("Original shared allocation differs from its durable receipt.");
    }
    const doc=supplied??await providers.readTimesheet(id);
    if (!doc || doc.name!==id || doc.docstatus==="" || doc.docstatus===null ||
        ![0,1].includes(Number(doc.docstatus)) || nullable(doc.user)!==null || nullable(doc.employee)!==null ||
        !exact(doc.company) || !Array.isArray(doc.time_logs) || !doc.time_logs.length || Object.hasOwn(doc,"legacyOwnership")) {
      fail("Legacy proof requires an unchanged native Timesheet with both identity links blank.");
    }
    let activity=row.activity;
    if (manual) {
      const activities=[...new Set(doc.time_logs.map(line=>line.activity_type))];
      const descriptions=[...new Set(doc.time_logs.map(line=>line.description))];
      const prefix="USER-REPORTED MISSED TIMER — proportional allocation, not sequential real task execution. ";
      const suffix=" [DevPulse shared manual:"+key+"] [DevPulse user: "+row.user+"]";
      if (activities.length!==1 || !exact(activities[0]) || descriptions.length!==1 ||
          typeof descriptions[0]!=="string" || !descriptions[0].startsWith(prefix) || !descriptions[0].endsWith(suffix)) {
        fail("Original manual native fields cannot be matched to its private payload hash.");
      }
      activity=activities[0];
      const description=descriptions[0].slice(prefix.length,-suffix.length);
      const minutes=(row.ended_ms-row.started_ms)/60000;
      if (!Number.isInteger(minutes) || minutes<1 || minutes>720 ||
          description!==description.trim() || description.length<5 || description.length>450 ||
          sha(JSON.stringify({tasks,activity,minutes,endedAt:row.ended_ms,description}))!==row.payload_hash) {
        fail("Original manual time payload hash does not verify the native activity and description.");
      }
    }
    const [user,taskDocs,projectDocs]=await Promise.all([
      cacheRead(reads.first,"readUser",row.user),
      Promise.all(tasks.map(task=>cacheRead(reads.first,"readTask",task.task))),
      Promise.all(tasks.map(task=>cacheRead(reads.first,"readProject",task.project))),
    ]);
    if (!user || user.name!==row.user || tasks.some((task,index)=>
        !taskDocs[index] || taskDocs[index].name!==task.task || taskDocs[index].project!==task.project ||
        !projectDocs[index] || projectDocs[index].name!==task.project || projectDocs[index].company!==doc.company)) {
      fail("Original shared User, every Task/Project and native Company must be verified.");
    }
    const tuple=line=>[line.project,line.task,line.activity_type,line.from_time,line.to_time];
    const expected=allocation.lines.map(line=>({project:line.project,task:line.task,activity_type:activity,
      from_time:line.from_time,to_time:line.to_time,seconds:line.seconds}));
    const actual=[], children=new Set();
    for(const line of doc.time_logs) {
      if(!exact(line.name) || children.has(line.name) || !exact(line.project) || !exact(line.task) ||
          !exact(line.activity_type) || line.hours===null || line.hours==="" || !Number.isFinite(Number(line.hours))) {
        fail("Native shared/manual detail identity is incomplete or duplicated.");
      }
      children.add(line.name);
      let from,to;
      try{from=parseNativeDateTime(line.from_time,config.sourceTimeZone);to=parseNativeDateTime(line.to_time,config.sourceTimeZone);}
      catch{fail("Native shared/manual allocation timestamps are invalid.");}
      if(from%1000 || to%1000 || to<=from || Math.abs(Number(line.hours)-(to-from)/3600000)>0.0000051)
        fail("Native shared/manual hours differ from the original allocation.");
      actual.push({...line,from_time:formatNativeDateTime(from,config.sourceTimeZone),to_time:formatNativeDateTime(to,config.sourceTimeZone)});
    }
    const sorted=values=>values.map(line=>JSON.stringify(tuple(line))).sort();
    if(JSON.stringify(sorted(expected))!==JSON.stringify(sorted(actual))) {
      fail("Every native shared/manual detail must match its exact original allocated slice.");
    }
    const originalHash=hash(original),nativeFingerprint=fullFingerprint(doc);
    const [freshDoc,freshUser,freshTasks,freshProjects]=await Promise.all([
      providers.readTimesheet(id),cacheRead(reads.last,"readUser",row.user),
      Promise.all(tasks.map(task=>cacheRead(reads.last,"readTask",task.task))),
      Promise.all(tasks.map(task=>cacheRead(reads.last,"readProject",task.project))),
    ]);
    const fresh=snapshot(id);
    if(!fresh || hash(fresh)!==originalHash || fullFingerprint(freshDoc)!==nativeFingerprint ||
        hash(user)!==hash(freshUser) || hash(taskDocs)!==hash(freshTasks) || hash(projectDocs)!==hash(freshProjects)) {
      fail("Original shared/manual provenance or native readback changed during verification.");
    }
    const revision="devpulse-legacy-proof-v1:"+hash([sourceId,originalHash,nativeFingerprint,hash(user),hash(taskDocs),hash(projectDocs)]);
    const proof=deepFreeze({verified:true,complete:true,readOnly:true,mode:"DEVPULSE_LEDGER_LEGACY",
      erpSite:config.erpSite,timesheetId:id,user:row.user,company:doc.company,sourceId,revision,nativeFingerprint,
      sourceTimeZone:config.sourceTimeZone,intervalEvidence:manual?"RECORDED_MANUAL_ALLOCATION":"RECORDED_SHARED_ALLOCATION"});
    const sourceIntervals=expected.map(line=>{
      const native=actual.find(item=>JSON.stringify(tuple(item))===JSON.stringify(tuple(line)));
      return {nativeDetailId:native.name,fromMs:parseNativeDateTime(line.from_time,config.sourceTimeZone),
        toMs:parseNativeDateTime(line.to_time,config.sourceTimeZone)};
    });
    issued.set(proof,{erpSite:config.erpSite,user:row.user,company:doc.company,timesheetId:id,nativeFingerprint,sourceId,originalHash,
      sourceIntervals,sourceTimeZone:config.sourceTimeZone});
    return {...doc,legacyOwnership:proof};
  };
  const prove = async (id, supplied, reads) => {
    if (!exact(id)) fail("A valid native Timesheet ID is required.");
    const original=snapshot(id);
    if (!original) return null;
    if (original.table !== "sessions") return proveShared(id, supplied, reads, original);
    const row=original.row;
    if (![row.id,row.user,row.project,row.task,row.activity].every(exact) ||
        !Number.isSafeInteger(row.started_ms) || !Number.isSafeInteger(row.ended_ms) ||
        !Number.isSafeInteger(row.elapsed_ms) || row.ended_ms <= row.started_ms ||
        row.elapsed_ms <= 0 || row.active_since_ms !== null || row.timesheet !== id) {
      fail("The completed original session has inconsistent immutable attribution.");
    }
    let segments=original.segments;
    const hasSegments=segments.length > 0;
    if (!hasSegments) {
      // Original recordManual persists a single explicit interval but no segment
      // rows. Do not assert a manual/timer mode absent a persisted discriminator.
      if (row.elapsed_ms !== row.ended_ms-row.started_ms) fail("The original single interval cannot be reconciled.");
      segments=[{from_ms:row.started_ms,to_ms:row.ended_ms}];
    }
    const seenSegments=new Set(); let end=null,total=0;
    for (const segment of segments) {
      if (!Number.isSafeInteger(segment.from_ms) || !Number.isSafeInteger(segment.to_ms) ||
          segment.to_ms <= segment.from_ms || segment.from_ms < row.started_ms ||
          segment.to_ms > row.ended_ms || end !== null && segment.from_ms < end ||
          hasSegments && (segment.session_id !== row.id || !Number.isSafeInteger(segment.id) || seenSegments.has(segment.id))) {
        fail("The original completed interval set is invalid or duplicated.");
      }
      seenSegments.add(segment.id); end=segment.to_ms;total+=segment.to_ms-segment.from_ms;
    }
    if (total !== row.elapsed_ms) fail("The original elapsed total disagrees with its full interval set.");
    const doc=supplied ?? await providers.readTimesheet(id);
    if (!doc || doc.name !== id || doc.docstatus === "" || doc.docstatus === null ||
        ![0,1].includes(Number(doc.docstatus)) ||
        nullable(doc.user) !== null || nullable(doc.employee) !== null ||
        !exact(doc.company) || !Array.isArray(doc.time_logs) || Object.hasOwn(doc,"legacyOwnership")) {
      fail("Legacy proof requires an unchanged native Timesheet with both identity links blank.");
    }
    const [user,task,project]=await Promise.all([
      cacheRead(reads.first,"readUser",row.user),cacheRead(reads.first,"readTask",row.task),
      cacheRead(reads.first,"readProject",row.project)
    ]);
    if (!user || user.name !== row.user || !task || task.name !== row.task || task.project !== row.project ||
        !project || project.name !== row.project || project.company !== doc.company) {
      fail("Original canonical User, Task, Project or native Company could not be verified.");
    }
    const expected=segments.map(segment=>[row.project,row.task,row.activity,
      formatNativeDateTime(segment.from_ms,config.sourceTimeZone),formatNativeDateTime(segment.to_ms,config.sourceTimeZone)]);
    const actual=[], children=new Set();
    for (const line of doc.time_logs) {
      if (!exact(line.name) || children.has(line.name) || !exact(line.project) ||
          !exact(line.task) || !exact(line.activity_type) ||
          typeof line.from_time !== "string" || typeof line.to_time !== "string" ||
          line.hours === null || line.hours === "" || !Number.isFinite(Number(line.hours))) {
        fail("Native legacy details are missing, duplicated or invalid.");
      }
      children.add(line.name);
      let from,to;
      try {
        from=parseNativeDateTime(line.from_time,config.sourceTimeZone);
        to=parseNativeDateTime(line.to_time,config.sourceTimeZone);
      } catch { fail("The native legacy interval cannot be compared with the reviewed source timezone."); }
      if (from % 1000 !== 0 || to % 1000 !== 0 || to <= from ||
          Math.abs(Number(line.hours)-(to-from)/3600000) > 0.0000051) {
        fail("Native legacy duration does not equal the complete original interval.");
      }
      actual.push([line.project,line.task,line.activity_type,
        formatNativeDateTime(from,config.sourceTimeZone),formatNativeDateTime(to,config.sourceTimeZone)]);
    }
    const sorted=value=>value.map(item=>JSON.stringify(item)).sort();
    if (JSON.stringify(sorted(expected)) !== JSON.stringify(sorted(actual))) {
      fail("Every native legacy detail must exactly match the original Task, Project, activity and interval.");
    }
    const originalHash=hash(original), nativeFingerprint=fullFingerprint(doc);
    const [freshDoc,freshUser,freshTask,freshProject]=await Promise.all([
      providers.readTimesheet(id),cacheRead(reads.last,"readUser",row.user),
      cacheRead(reads.last,"readTask",row.task),cacheRead(reads.last,"readProject",row.project)
    ]);
    const fresh=snapshot(id);
    if (!fresh || hash(fresh) !== originalHash || fullFingerprint(freshDoc) !== nativeFingerprint ||
        hash(user) !== hash(freshUser) || hash(task) !== hash(freshTask) || hash(project) !== hash(freshProject)) {
      fail("Original provenance or authoritative native readback changed during verification.");
    }
    const revision="devpulse-legacy-proof-v1:"+hash([sourceId,originalHash,nativeFingerprint,
      hash(user),hash(task),hash(project)]);
    const proof=deepFreeze({verified:true,complete:true,readOnly:true,mode:"DEVPULSE_LEDGER_LEGACY",
      erpSite:config.erpSite,timesheetId:id,user:row.user,company:doc.company,sourceId,revision,nativeFingerprint,
      sourceTimeZone:config.sourceTimeZone,
      intervalEvidence:hasSegments?"RECORDED_SEGMENTS":"RECORDED_SINGLE_INTERVAL"});
    const sourceIntervals=segments.map(segment => {
      const fromNative=formatNativeDateTime(segment.from_ms,config.sourceTimeZone),
        toNative=formatNativeDateTime(segment.to_ms,config.sourceTimeZone);
      const native=doc.time_logs.find(line=>formatNativeDateTime(parseNativeDateTime(line.from_time,config.sourceTimeZone),config.sourceTimeZone)===fromNative &&
        formatNativeDateTime(parseNativeDateTime(line.to_time,config.sourceTimeZone),config.sourceTimeZone)===toNative);
      return {nativeDetailId:native.name,fromMs:segment.from_ms,toMs:segment.to_ms};
    });
    issued.set(proof,{erpSite:config.erpSite,user:row.user,company:doc.company,timesheetId:id,nativeFingerprint,sourceId,originalHash,sourceIntervals,sourceTimeZone:config.sourceTimeZone});
    return {...doc,legacyOwnership:proof};
  };
  // Open read-only immediately; configuration errors never become a silent zero.
  readSnapshot(()=>null);
  const read = (id,doc) => prove(id,doc,context());
  const readMany = async documents => {
    if (!Array.isArray(documents) || documents.length > 20000) fail("The native legacy read set is incomplete.");
    const reads=context(), seen=new Set();
    for (const doc of documents) {
      if (!exact(doc?.name) || seen.has(doc.name)) fail("The native legacy read set is duplicated.");
      seen.add(doc.name);
    }
    return pool(documents,doc=>prove(doc.name,doc,reads));
  };
  const list = async (options, { readVerifiedDocument } = {}) => {
    if (readVerifiedDocument !== undefined && typeof readVerifiedDocument !== "function") {
      fail("The request-local verified legacy document reader is invalid.");
    }
    const userIds=ids(options?.userIds,"Users",{empty:false}), taskIds=ids(options?.taskIds || [],"Tasks"),
      projectIds=ids(options?.projectIds || [],"Projects");
    const offset=options?.offset,limit=options?.limit, from=options?.fromNativeDate ?? null,to=options?.toNativeDate ?? null;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000 ||
        JSON.stringify(options.docstatuses) !== "[0,1]" || (from===null)!==(to===null) ||
        from!==null && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from>to)) {
      fail("An exact bounded legacy read page is required.");
    }
    const candidateSnapshot=() => readSnapshot(db => {
      const candidates=[];
      for(const table of ["sessions","shared_sessions","shared_manual_requests"]) {
        const rows=db.prepare("SELECT * FROM "+table+" WHERE status='completed' AND timesheet IS NOT NULL ORDER BY timesheet LIMIT 20001").all();
        if(rows.length>20000)fail("The original legacy candidate list exceeds the reviewed complete bound.");
        for(const row of rows) {
          const tasks=table==="sessions"?[{project:row.project,task:row.task}]:selection(row);
          if(!userIds.includes(row.user) || tasks.some(task=>!config.approvedProjectIds.includes(task.project)) ||
              taskIds.length&&!tasks.some(task=>taskIds.includes(task.task)) ||
              projectIds.length&&!tasks.some(task=>projectIds.includes(task.project)))continue;
          candidates.push({table,key:table==="shared_manual_requests"?row.request_key:row.id,user:row.user,
            timesheet:row.timesheet,tasks,started_ms:row.started_ms,ended_ms:row.ended_ms});
        }
      }
      if(candidates.length>20000)fail("The complete combined legacy candidate list exceeds the reviewed bound.");
      return candidates.sort((a,b)=>a.timesheet.localeCompare(b.timesheet)||a.table.localeCompare(b.table)||a.key.localeCompare(b.key));
    });
    const candidates=candidateSnapshot();
    if (new Set(candidates.map(row=>row.timesheet)).size !== candidates.length) fail("The original legacy candidate list has ambiguous native IDs.");
    // The caller may reuse a genuine initial-coverage document only inside one
    // read bracketed by fresh coverage. Enumerate every original candidate and
    // re-read its FULL original snapshot; absent native coverage never hides an
    // orphan source reference. Uncovered candidates retain the fresh proof path.
    const reads=context(), documents=await pool(candidates,async row=>{
      const reused=readVerifiedDocument ? await readVerifiedDocument(row.timesheet) : null;
      if (reused == null) return prove(row.timesheet,undefined,reads);
      const proof=reused.legacyOwnership, authority=proof && issued.get(proof);
      const current=snapshot(row.timesheet);
      if (!authority || authority.sourceId!==sourceId || proof.sourceId!==sourceId ||
          !current || hash(current)!==authority.originalHash ||
          !isVerifiedDevPulseLegacyReadProof(proof,reused,{erpSite:config.erpSite,users:[row.user]}) ||
          reused.name!==row.timesheet) {
        fail("Request-local original provenance or native document proof changed.");
      }
      return reused;
    });
    if (documents.some(doc=>!doc) || hash(candidateSnapshot()) !== hash(candidates)) {
      fail("Original legacy candidate ownership changed while reading its complete list.");
    }
    const filtered=documents.filter(doc=>from===null || doc.time_logs.some(line=>
      line.from_time <= to+" 23:59:59.999999" && line.to_time >= from+" 00:00:00")).sort((a,b)=>a.name.localeCompare(b.name));
    return {rows:filtered.slice(offset,offset+limit),total:filtered.length};
  };
  return Object.freeze({enabled:true,readOnly:true,sourceId,erpSite:config.erpSite,read,readMany,list});
}

/** Only this process's verified full-document proof can establish legacy read ownership. */
export function isVerifiedDevPulseLegacyReadProof(proof,doc,{erpSite,users}={}) {
  const value=proof && issued.get(proof);
  return Boolean(value && proof.verified===true && proof.complete===true && proof.readOnly===true &&
    proof.mode==="DEVPULSE_LEDGER_LEGACY" && proof.sourceTimeZone===value.sourceTimeZone &&
    value.erpSite===erpSite && Array.isArray(users) &&
    users.includes(value.user) && proof.user===value.user && proof.company===value.company &&
    doc?.name===value.timesheetId && doc.company===value.company &&
    nullable(doc.user)===null && nullable(doc.employee)===null &&
    fullFingerprint(doc)===value.nativeFingerprint);
}


/** Original UTC is a conservative read constraint, never a native timestamp correction. */
export function readVerifiedDevPulseLegacyIntervals(proof,doc,scope) {
  if (!isVerifiedDevPulseLegacyReadProof(proof,doc,scope)) return null;
  return {sourceTimeZone:proof.sourceTimeZone,
    intervals:issued.get(proof).sourceIntervals.map(interval=>({...interval}))};
}
