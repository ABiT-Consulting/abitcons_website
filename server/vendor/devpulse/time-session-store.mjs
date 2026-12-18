import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdirSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';

// Durable, single-writer timers. The server, not a client clock, owns elapsed time.
// One unsettled timer per ERP identity avoids overlapping/duplicate time entries.
export class TimeSessionStore {
  constructor(dbPath,{now=()=>Date.now()}={}) {
    if (dbPath!==':memory:') mkdirSync(dirname(dbPath),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(dbPath);
    this.now=now;
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS sessions(
        id TEXT PRIMARY KEY,
        user TEXT NOT NULL,
        project TEXT NOT NULL,
        task TEXT NOT NULL,
        activity TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL,
        started_ms INTEGER NOT NULL,
        active_since_ms INTEGER,
        elapsed_ms INTEGER NOT NULL DEFAULT 0,
        ended_ms INTEGER,
        timesheet TEXT,
        error_code TEXT,
        updated_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS segments(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id),
        from_ms INTEGER NOT NULL,
        to_ms INTEGER NOT NULL,
        CHECK(to_ms >= from_ms)
      );
      CREATE INDEX IF NOT EXISTS sessions_active_user
        ON sessions(user,status,updated_ms DESC);
      CREATE INDEX IF NOT EXISTS sessions_user_recent ON sessions(user,started_ms DESC);
      CREATE TABLE IF NOT EXISTS voice_requests(
        user TEXT NOT NULL,request_key TEXT NOT NULL,
        action TEXT NOT NULL,status TEXT NOT NULL,payload_hash TEXT NOT NULL,
        result_json TEXT,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,
        PRIMARY KEY(user,request_key)
      );
    `);
    // Migrate the original single-timer database in place. Do not delete data.
    this.db.exec(`DROP INDEX IF EXISTS sessions_one_active_user;
      CREATE UNIQUE INDEX IF NOT EXISTS sessions_one_unsettled_task ON sessions(user,task)
       WHERE status IN ('running','paused','syncing','needs_review');`);
    if (dbPath!==':memory:') try{chmodSync(dbPath,0o600);}catch{}
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {const result=fn();this.db.exec('COMMIT');return result;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  actives(user) {
    return this.db.prepare("SELECT * FROM sessions WHERE user=? AND status IN ('running','paused','syncing','needs_review') ORDER BY started_ms DESC LIMIT 12").all(user);
  }
  one(user) {
    return this.actives(user)[0]||null;
  }
  get(id,user) {
    return this.db.prepare('SELECT * FROM sessions WHERE id=? AND user=?').get(id,user)||null;
  }
  hasConcurrentWindow(id,user){
    const row=this.get(id,user);
    if(!row)return false;
    const end=row.ended_ms??this.now();
    return !!this.db.prepare(`SELECT 1 FROM sessions WHERE user=? AND id<>? AND
      status NOT IN ('discarded') AND started_ms < ? AND
      (ended_ms IS NULL OR ended_ms > ?) LIMIT 1`)
      .get(user,id,end,row.started_ms);
  }
  segments(id) {
    return this.db.prepare('SELECT from_ms,to_ms FROM segments WHERE session_id=? ORDER BY id ASC').all(id);
  }
  recent(user,limit=40) {
    return this.db.prepare('SELECT * FROM sessions WHERE user=? ORDER BY started_ms DESC LIMIT ?').all(user,Math.min(80,limit));
  }
  team(users) {
    if(!users?.length)return [];
    const filtered=[...new Set(users)].slice(0,50);
    return this.db.prepare(`SELECT * FROM sessions WHERE user IN (${filtered.map(()=>'?').join(',')}) AND status IN ('running','paused','syncing','needs_review') ORDER BY updated_ms DESC`).all(...filtered);
  }
  present(row) {
    if(!row)return null;
    const now=this.now();
    const elapsed=row.elapsed_ms+(row.status==='running' && row.active_since_ms!==null?Math.max(0,now-row.active_since_ms):0);
    return {
      id:row.id,user:row.user,project:row.project,task:row.task,activity:row.activity,
      description:row.description,status:row.status,
      startedAt:new Date(row.started_ms).toISOString(),
      updatedAt:new Date(row.updated_ms).toISOString(),
      elapsedSeconds:Math.max(0,Math.floor(elapsed/1000)),
      endedAt:row.ended_ms===null?null:new Date(row.ended_ms).toISOString(),
      timesheet:row.timesheet||null,errorCode:row.error_code||null,serverNow:new Date(now).toISOString()
    };
  }
  start({user,project,task,activity,description='Voice or manual task timer'}) {
    return this.transaction(()=>{
      const existing=this.actives(user);
      if (existing.some(x=>x.task===task))return {conflict:true,reason:'same_task',session:this.present(existing.find(x=>x.task===task))};
      if (existing.length>=8)return {conflict:true,reason:'limit',session:this.present(existing[0])};
      const time=this.now(),id=randomUUID();
      this.db.prepare(`INSERT INTO sessions(id,user,project,task,activity,description,status,started_ms,active_since_ms,updated_ms)
        VALUES(?,?,?,?,?,?,'running',?,?,?)`).run(id,user,project,task,activity,description,time,time,time);
      return {conflict:false,session:this.present(this.get(id,user)),overlappingCount:existing.filter(x=>x.status==='running').length};
    });
  }
  pause(id,user) {
    return this.transaction(()=>{
      const row=this.get(id,user);if(!row) return {missing:true};
      if(row.status!=='running')return {invalid:true,session:this.present(row)};
      const now=Math.max(this.now(),row.active_since_ms);
      this.db.prepare('INSERT INTO segments(session_id,from_ms,to_ms) VALUES (?,?,?)').run(id,row.active_since_ms,now);
      this.db.prepare(`UPDATE sessions SET status='paused',active_since_ms=NULL,elapsed_ms=elapsed_ms+?,updated_ms=? WHERE id=?`).run(now-row.active_since_ms,now,id);
      return {session:this.present(this.get(id,user))};
    });
  }
  resume(id,user) {
    return this.transaction(()=>{
      const row=this.get(id,user);if(!row)return {missing:true};
      if(row.status!=='paused')return {invalid:true,session:this.present(row)};
      const now=this.now();
      this.db.prepare(`UPDATE sessions SET status='running',active_since_ms=?,updated_ms=? WHERE id=?`).run(now,now,id);
      return {session:this.present(this.get(id,user))};
    });
  }
  // Move to 'syncing' before calling ERP. Once syncing, duplicate POSTs never occur.
  beginStop(id,user) {
    return this.transaction(()=>{
      const row=this.get(id,user);if(!row)return {missing:true};
      if(!['paused','running'].includes(row.status))return {invalid:true,session:this.present(row)};
      const now=Math.max(this.now(),row.active_since_ms||0);
      if(row.status==='running'){
        this.db.prepare('INSERT INTO segments(session_id,from_ms,to_ms) VALUES (?,?,?)').run(id,row.active_since_ms,now);
      }
      const add=row.status==='running'?now-row.active_since_ms:0;
      this.db.prepare(`UPDATE sessions SET status='syncing',active_since_ms=NULL,elapsed_ms=elapsed_ms+?,ended_ms=?,updated_ms=? WHERE id=?`).run(add,now,now,id);
      return {session:this.present(this.get(id,user)),segments:this.segments(id)};
    });
  }
  discardEmpty(id,user) {
    return this.transaction(()=>{
      const row=this.get(id,user);
      if(!row||row.status!=='syncing'||row.elapsed_ms>=1000)throw Error('Only an empty syncing timer may be discarded.');
      const now=this.now();
      this.db.prepare("UPDATE sessions SET status='discarded',error_code='ZERO_DURATION',updated_ms=? WHERE id=?").run(now,id);
      return this.present(this.get(id,user));
    });
  }
  // Mirror an ERP-verified manual Timesheet in local history (no HR-only gate).
  // Never record an unverified ERP result or substitute for the ERP ledger.
  recordManual({user,project,task,activity,description,fromMs,toMs,timesheet}) {
    if(!timesheet||!user||!task||!Number.isFinite(fromMs)||!Number.isFinite(toMs)||toMs<=fromMs)
      throw Error('Invalid verified manual time log');
    return this.transaction(()=>{
      const id=randomUUID(),now=this.now();
      this.db.prepare(`INSERT INTO sessions(id,user,project,task,activity,description,status,started_ms,
        active_since_ms,elapsed_ms,ended_ms,timesheet,updated_ms)
        VALUES(?,?,?,?,?,?,'completed',?,NULL,?,?,?,?)`).run(
        id,user,project,task,activity,description,fromMs,toMs-fromMs,toMs,timesheet,now);
      return this.present(this.get(id,user));
    });
  }
  claimVoice(user,requestKey,action,payloadHash){
    if(typeof requestKey!=='string'||! /^[a-zA-Z0-9_-]{10,100}$/.test(requestKey)||! /^[a-f0-9]{64}$/.test(payloadHash))throw Error('Invalid voice request idempotency key');
    return this.transaction(()=>{
      const previous=this.db.prepare('SELECT action,status,result_json,payload_hash FROM voice_requests WHERE user=? AND request_key=?').get(user,requestKey);
      if(previous){
        if(previous.action!==action||previous.payload_hash!==payloadHash)return {status:'conflict'};
        return {status:previous.status,result:previous.result_json?JSON.parse(previous.result_json):null};
      }
      const now=this.now();
      this.db.prepare("INSERT INTO voice_requests(user,request_key,action,payload_hash,status,created_ms,updated_ms) VALUES(?,?,?,?,'pending',?,?)")
        .run(user,requestKey,action,payloadHash,now,now);
      return {status:'new'};
    });
  }
  finishVoice(user,requestKey,result){
    const now=this.now();
    this.db.prepare("UPDATE voice_requests SET status='completed',result_json=?,updated_ms=? WHERE user=? AND request_key=? AND status='pending'")
      .run(JSON.stringify(result),now,user,requestKey);
  }
  failVoice(user,requestKey,canRetry=false){
    if(canRetry){this.db.prepare("DELETE FROM voice_requests WHERE user=? AND request_key=? AND status='pending'").run(user,requestKey);return}
    this.db.prepare("UPDATE voice_requests SET status='needs_review',updated_ms=? WHERE user=? AND request_key=? AND status='pending'")
      .run(this.now(),user,requestKey);
  }
  getAny(id) {
    return this.db.prepare('SELECT * FROM sessions WHERE id=?').get(id)||null;
  }
  verified(id,user,timesheet) {
    return this.transaction(()=>{
      const row=this.get(id,user);if(!row||!['syncing','needs_review'].includes(row.status))throw Error('Session is not awaiting ERP confirmation');
      const now=this.now();
      this.db.prepare(`UPDATE sessions SET status='completed',timesheet=?,error_code=NULL,updated_ms=? WHERE id=?`).run(timesheet,now,id);
      return this.present(this.get(id,user));
    });
  }
  needsReview(id,user,reason='ERP_SYNC_UNVERIFIED') {
    return this.transaction(()=>{
      const row=this.get(id,user);if(!row||row.status!=='syncing')return this.present(row);
      const now=this.now();
      this.db.prepare(`UPDATE sessions SET status='needs_review',error_code=?,updated_ms=? WHERE id=?`).run(reason,now,id);
      return this.present(this.get(id,user));
    });
  }
}
