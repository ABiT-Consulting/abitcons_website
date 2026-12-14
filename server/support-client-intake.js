import { createHash, randomUUID } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";

const PRIORITY = Object.freeze({ "0": "Low", "1": "Medium", "2": "High", "3": "Urgent" });
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_FILE_BYTES / 3);
const TEXT = Object.freeze({
  pending: "ERP support ticket synchronization is pending. Keep this request reference and retry the same submission only when recovery is available.",
  uncertain: "ERP Task creation is unconfirmed. Exact native correlation or staff reconciliation is required; another Task will not be created.",
  verify: "The ERP Task ID is preserved, but its exact native scope could not be verified.",
  commit: "The ERP Task ID is preserved. Local ticket, visibility, application and notification commit requires recovery.",
  conflict: "Conflicting ERP Task identity requires staff reconciliation. The first known Task ID is preserved.",
  fileUnknown: "Upload confirmation is pending; the same file will not be uploaded again without exact reconciliation.",
  fileUnavailable: "Attachment upload is unavailable. The created Task is preserved.",
});
let transactionCounter = 0;
const problem = (message, status = 422) => Object.assign(new Error(message), { status });
const canonical = (value, label, max = 140) => {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) throw problem("Invalid " + label + ".");
  return value;
};
const uuid = value => {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
    throw problem("A canonical request UUID is required.");
  }
  return value;
};
const digest = value => createHash("sha256").update(value).digest("hex");
const jsonHash = value => digest(JSON.stringify(value));

export const CLIENT_INTAKE_SCHEMA_VERSION = 2;
const fileGuardPrefix = [
  "CREATE TRIGGER support_client_file_identity_immutable BEFORE UPDATE ON support_client_intake_files",
  " WHEN OLD.erp_site!=NEW.erp_site OR OLD.request_id!=NEW.request_id OR OLD.file_index!=NEW.file_index",
  " OR OLD.file_name!=NEW.file_name OR OLD.content_type!=NEW.content_type OR OLD.byte_size!=NEW.byte_size",
];
const fileGuardSuffix = [
  " OR (OLD.file_id IS NOT NULL AND OLD.file_id IS NOT NEW.file_id)",
  " BEGIN SELECT RAISE(ABORT,'Client attachment identity is immutable'); END;",
];
export const CLIENT_INTAKE_FILE_GUARDS = Object.freeze({
  1: [...fileGuardPrefix, " OR OLD.content_hash!=NEW.content_hash OR OLD.content_base64!=NEW.content_base64", ...fileGuardSuffix].join("\n"),
  2: [...fileGuardPrefix, " OR OLD.content_hash!=NEW.content_hash",
    " OR (OLD.content_base64!=NEW.content_base64 AND NOT(OLD.content_base64!='' AND NEW.content_base64=''",
    " AND OLD.state='VERIFIED' AND NEW.state='VERIFIED' AND OLD.error_code IS NULL AND NEW.error_code IS NULL",
    " AND OLD.file_id IS NOT NULL AND length(OLD.file_id)>0 AND OLD.file_id IS NEW.file_id))", ...fileGuardSuffix].join("\n"),
});
// SQLite normalizes CREATE/IF NOT EXISTS and the final statement separator.
// No expression, identifier or literal normalization is permitted here.
export const clientIntakeFileGuardDigest = sql => digest(String(sql || "")
  .replace(/^CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?/i, "CREATE TRIGGER ")
  .trim().replace(/;$/, "").split(/('(?:''|[^'])*')/g)
  .map((part, index) => index % 2 ? part : part.replace(/\s+/g, " ")).join(""));
const retentionKey = row => JSON.stringify([row.erp_site, row.request_id]);
const indexOfFile = value => typeof value === "bigint" ? Number(value) : value;
/** Pure local proof: never treats a state label alone as permission to discard bytes. */
export function clientIntakeRetentionCandidates({ erpSite, intakes = [], files = [], tickets = [], audit = [] }) {
  const site = normalizeErpSite(erpSite);
  const parents = new Map(intakes.map(row => [retentionKey(row), row]));
  const accepted = new Map(tickets.map(row => [retentionKey(row), row]));
  const groups = new Map(), nativeIds = new Map(), verified = new Set(), intentProofs = new Set();
  for (const file of files) {
    const key = retentionKey(file);
    groups.set(key, (groups.get(key) || 0) + 1);
    intentProofs.add(JSON.stringify([file.erp_site, file.request_id, indexOfFile(file.file_index), file.content_hash]));
    if (file.file_id) {
      const nativeKey = JSON.stringify([file.erp_site, file.file_id]);
      nativeIds.set(nativeKey, (nativeIds.get(nativeKey) || 0) + 1);
    }
  }
  for (const entry of audit) {
    if (entry.erp_site !== site || entry.event !== "ATTACHMENT_VERIFIED") continue;
    try {
      const detail = JSON.parse(entry.details_json), parent = parents.get(retentionKey(entry));
      const proofKey = JSON.stringify([entry.erp_site, entry.request_id, detail.index, detail.hash]);
      if (parent && entry.creator === parent.creator && entry.task_id === parent.task_id &&
          Number.isInteger(detail.index) && typeof detail.hash === "string" && intentProofs.has(proofKey)) {
        verified.add(proofKey);
      }
    } catch { /* An unreadable historical receipt cannot authorize deletion. */ }
  }
  return files.filter(file => {
    if (file.erp_site !== site || file.state !== "VERIFIED" || file.error_code !== null ||
        typeof file.content_base64 !== "string" || !file.content_base64) return false;
    try {
      const key = retentionKey(file), parent = parents.get(key), ticket = accepted.get(key);
      const index = indexOfFile(file.file_index), size = indexOfFile(file.byte_size);
      canonical(file.file_id, "verified ERP File ID");
      if (nativeIds.get(JSON.stringify([site, file.file_id])) !== 1 || !parent || !ticket ||
          !["ACCEPTED", "COMPLETE"].includes(parent.state) || parent.error_code !== null ||
          !parent.task_id || parent.erp_site !== site || ticket.erp_site !== site ||
          ticket.ticket_id !== parent.ticket_id || ticket.erp_task_id !== parent.task_id ||
          ["creator", "customer", "company", "project_id"].some(name => ticket[name] !== parent[name])) return false;
      uuid(parent.request_id);
      for (const name of ["creator", "customer", "company", "project_id", "task_id", "ticket_id"]) canonical(parent[name], name);
      const payload = JSON.parse(parent.payload_json), proof = JSON.parse(parent.verified_json);
      if (jsonHash(payload) !== parent.payload_hash || !Array.isArray(payload.attachments) ||
          payload.attachments.length !== groups.get(key) || !Number.isInteger(index) || index < 0 || index >= 5 ||
          !Number.isSafeInteger(size) || size < 1 || size > MAX_FILE_BYTES ||
          proof?.verified !== true || proof.taskId !== parent.task_id || proof.projectId !== parent.project_id ||
          proof.subject !== payload.subject || !Number.isFinite(Date.parse(proof.modified))) return false;
      const original = payload.attachments[index];
      if (!original || original.fileName !== file.file_name || original.contentType !== file.content_type ||
          original.size !== size || original.hash !== file.content_hash || !/^[a-f0-9]{64}$/.test(file.content_hash) ||
          !verified.has(JSON.stringify([site, file.request_id, index, file.content_hash])) ||
          file.content_base64.length > MAX_BASE64_LENGTH || file.content_base64.length % 4 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(file.content_base64)) return false;
      const bytes = Buffer.from(file.content_base64, "base64");
      return bytes.length === size && bytes.toString("base64") === file.content_base64 && digest(bytes) === file.content_hash;
    } catch { return false; }
  });
}
function purgeVerifiedClientIntakeBytes(db, erpSite, requestId = null) {
  if (requestId === null) {
    // Keyset scanning keeps startup memory bounded and does not hold a mutable
    // SELECT cursor while clearing its qualifying rows. Pending bytes are never
    // loaded merely to discover which accepted requests need retention cleanup.
    const next = db.prepare("SELECT request_id FROM support_client_intake_files WHERE erp_site=? " +
      "AND request_id>? AND state='VERIFIED' AND content_base64!='' GROUP BY request_id ORDER BY request_id LIMIT 1");
    let previous = "", row;
    while ((row = next.get(erpSite, previous))) {
      previous = row.request_id;
      purgeVerifiedClientIntakeBytes(db, erpSite, previous);
    }
    return;
  }
  const select = table => db.prepare("SELECT * FROM " + table + " WHERE erp_site=? AND request_id=?").all(erpSite, requestId);
  const files = db.prepare("SELECT erp_site,request_id,file_index,file_name,content_type,byte_size,content_hash," +
    "CASE WHEN state='VERIFIED' AND length(content_base64)<=? THEN content_base64 ELSE '' END AS content_base64,state,file_id,error_code,attempts,updated_ms " +
    "FROM support_client_intake_files WHERE erp_site=? AND request_id=?").all(MAX_BASE64_LENGTH, erpSite, requestId);
  const audit = db.prepare("SELECT erp_site,request_id,creator,event,task_id,details_json FROM support_client_intake_audit " +
    "WHERE erp_site=? AND request_id=? AND event='ATTACHMENT_VERIFIED' ORDER BY id").iterate(erpSite, requestId);
  const candidates = clientIntakeRetentionCandidates({ erpSite, intakes: select("support_client_intakes"),
    files, tickets: select("support_client_tickets"), audit });
  const other = db.prepare("SELECT 1 FROM support_client_intake_files WHERE erp_site=? AND file_id=? " +
    "AND NOT(request_id=? AND file_index=?) LIMIT 1");
  const clear = db.prepare("UPDATE support_client_intake_files SET content_base64='' " +
    "WHERE erp_site=? AND request_id=? AND file_index=? AND state='VERIFIED' AND file_id=? AND content_hash=?");
  for (const file of candidates) {
    const index = indexOfFile(file.file_index);
    if (!other.get(erpSite, file.file_id, file.request_id, index))
      clear.run(erpSite, file.request_id, index, file.file_id, file.content_hash);
  }
}

function transaction(db, action) {
  const name = "support_client_intake_" + (++transactionCounter);
  db.exec("SAVEPOINT " + name);
  try {
    const result = action();
    db.exec("RELEASE SAVEPOINT " + name);
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT " + name);
    db.exec("RELEASE SAVEPOINT " + name);
    throw error;
  }
}
function normalizeInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw problem("A ticket request is required.");
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  const rawMessage = input.message === undefined ? input.details : input.message;
  const message = typeof rawMessage === "string" ? rawMessage.trim() : "";
  if (!subject || subject.length > 180 || /[\u0000-\u001f\u007f]/.test(subject)) {
    throw problem("Ticket subject must contain 1–180 characters.");
  }
  if (!message || message.length > 10000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(message)) {
    throw problem("Ticket details must contain 1–10,000 characters.");
  }
  if (input.message !== undefined && input.details !== undefined &&
      (typeof input.details !== "string" || input.details.trim() !== message)) throw problem("Conflicting ticket details.");
  const requestedProject = input.projectId === undefined ? input.project : input.projectId;
  const projectId = requestedProject === undefined || requestedProject === "" ? ""
    : canonical(requestedProject, "ERP Project ID");
  if (input.projectId !== undefined && input.project !== undefined && input.project !== projectId) {
    throw problem("Conflicting ERP Project IDs.");
  }
  const inputPriority = input.priority === undefined ? "1" : String(input.priority);
  const priority = PRIORITY[inputPriority] || (Object.values(PRIORITY).includes(inputPriority) ? inputPriority : null);
  if (!priority) throw problem("Invalid ticket priority.");
  const attachments = input.attachments === undefined ? [] : input.attachments;
  if (!Array.isArray(attachments) || attachments.length > 5) throw problem("Attach no more than 5 files.");
  const files = attachments.map((file, index) => {
    if (!file || typeof file !== "object" || Array.isArray(file)) throw problem("Invalid attachment.");
    const fileName = canonical(file.fileName, "attachment file name", 255);
    if (/[\\/]/.test(fileName) || fileName === "." || fileName === "..") throw problem("Invalid attachment file name.");
    const contentType = file.contentType === undefined || file.contentType === ""
      ? "application/octet-stream" : canonical(file.contentType, "attachment content type", 140).toLowerCase();
    if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(contentType)) {
      throw problem("Invalid attachment content type.");
    }
    const contentBase64 = file.contentBase64;
    if (typeof contentBase64 !== "string" || !contentBase64 || contentBase64.length > MAX_BASE64_LENGTH ||
        contentBase64.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(contentBase64)) {
      throw problem("Attachment must contain canonical base64 and be no larger than 10 MiB.");
    }
    const bytes = Buffer.from(contentBase64, "base64");
    if (!bytes.length || bytes.length > MAX_FILE_BYTES || bytes.toString("base64") !== contentBase64) {
      throw problem("Attachment must contain canonical base64 and be no larger than 10 MiB.");
    }
    return Object.freeze({ index, fileName, contentType, size: bytes.length, hash: digest(bytes), contentBase64 });
  });
  const payload = Object.freeze({
    subject, message, priority, projectId,
    attachments: Object.freeze(files.map(({ fileName, contentType, size, hash }) =>
      Object.freeze({ fileName, contentType, size, hash }))),
  });
  return { payload, files, hash: jsonHash(payload) };
}

/**
 * Candidate SQLite intake. No native Task/custom-field schema is presumed.
 * commitTicket is synchronous and shares this db/savepoint with WorkItem,
 * application and TicketCreated outbox writes.
 */
export function createClientIntakeWorkflow({
  db, erpSite: configuredSite, providers, clock = Date.now, leaseMs = 120000,
}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (!db || !providers || ["validate", "createTask", "verifyTask", "commitTicket"]
    .some(name => typeof providers[name] !== "function")) {
    throw problem("Verified intake validation, Task creation/readback and synchronous commit providers are required.", 503);
  }
  if (typeof clock !== "function" || !Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > 900000) {
    throw problem("Invalid intake lease configuration.");
  }
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw problem("A valid server clock is required.", 503);
    return value;
  };
  transaction(db, () => {
    const existing = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='support_client_intake_schema'").get();
    const prior = existing ? db.prepare("SELECT singleton,version FROM support_client_intake_schema").all() : [];
    const version = existing && prior.length === 1 && prior[0].singleton === 1 ? prior[0].version : existing ? null : 2;
    if (![1, 2].includes(version)) throw problem("Unsupported Client intake schema; reviewed migration required.", 503);
    if (existing) {
      const guard = db.prepare("SELECT sql,tbl_name FROM sqlite_schema WHERE type='trigger' AND name='support_client_file_identity_immutable'").get();
      if (guard?.tbl_name !== "support_client_intake_files" ||
          clientIntakeFileGuardDigest(guard.sql) !== clientIntakeFileGuardDigest(CLIENT_INTAKE_FILE_GUARDS[version])) {
        throw problem("Client attachment guard differs from its reviewed schema.", 503);
      }
    } else if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name IN ('support_client_intakes','support_client_intake_files') LIMIT 1").get()) {
      throw problem("Unversioned Client intake state requires reviewed migration.", 503);
    }
    db.exec([
      "CREATE TABLE IF NOT EXISTS support_client_intake_schema(singleton INTEGER PRIMARY KEY CHECK(singleton=1),version INTEGER NOT NULL);",
      "INSERT OR IGNORE INTO support_client_intake_schema(singleton,version) VALUES(1,2);",
    ].join("\n"));
    db.exec([
      "CREATE TABLE IF NOT EXISTS support_client_intakes(",
      " erp_site TEXT NOT NULL,request_id TEXT NOT NULL,creator TEXT NOT NULL,customer TEXT NOT NULL,",
      " company TEXT NOT NULL,project_id TEXT NOT NULL,project_title TEXT NOT NULL,ticket_id TEXT NOT NULL,",
      " payload_hash TEXT NOT NULL,payload_json TEXT NOT NULL,task_id TEXT,",
      " state TEXT NOT NULL CHECK(state IN ('INTENT','CREATING','UNCERTAIN','KNOWN','VERIFIED','ACCEPTED','COMPLETE','CONFLICT')),",
      " error_code TEXT,verified_json TEXT,result_json TEXT,event_id TEXT,",
      " lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL CHECK(revision>0),",
      " created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,",
      " PRIMARY KEY(erp_site,request_id),UNIQUE(erp_site,ticket_id),",
      " CHECK(state NOT IN ('KNOWN','VERIFIED','ACCEPTED','COMPLETE') OR task_id IS NOT NULL)",
      ");",
      "CREATE TABLE IF NOT EXISTS support_client_intake_files(",
      " erp_site TEXT NOT NULL,request_id TEXT NOT NULL,file_index INTEGER NOT NULL CHECK(file_index>=0 AND file_index<5),",
      " file_name TEXT NOT NULL,content_type TEXT NOT NULL,byte_size INTEGER NOT NULL CHECK(byte_size>0 AND byte_size<=10485760),",
      " content_hash TEXT NOT NULL,content_base64 TEXT NOT NULL,",
      " state TEXT NOT NULL CHECK(state IN ('PENDING','UPLOADING','VERIFIED','UNCERTAIN','FAILED')),",
      " file_id TEXT,error_code TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_ms INTEGER NOT NULL,",
      " PRIMARY KEY(erp_site,request_id,file_index),CHECK(state!='VERIFIED' OR file_id IS NOT NULL)",
      ");",
      "CREATE TABLE IF NOT EXISTS support_client_tickets(",
      " erp_site TEXT NOT NULL,ticket_id TEXT NOT NULL,request_id TEXT NOT NULL,erp_task_id TEXT NOT NULL,",
      " creator TEXT NOT NULL,customer TEXT NOT NULL,company TEXT NOT NULL,project_id TEXT NOT NULL,",
      " approval_state TEXT NOT NULL DEFAULT 'PENDING_REVIEW' CHECK(approval_state='PENDING_REVIEW'),",
      " revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),event_id TEXT,created_ms INTEGER NOT NULL,",
      " PRIMARY KEY(erp_site,ticket_id),UNIQUE(erp_site,request_id),UNIQUE(erp_site,erp_task_id)",
      ");",
      "CREATE TABLE IF NOT EXISTS support_client_intake_audit(",
      " id INTEGER PRIMARY KEY AUTOINCREMENT,erp_site TEXT NOT NULL,request_id TEXT NOT NULL,creator TEXT NOT NULL,",
      " event TEXT NOT NULL,task_id TEXT,details_json TEXT NOT NULL,created_ms INTEGER NOT NULL",
      ");",
      "CREATE INDEX IF NOT EXISTS idx_support_client_intake_state ON support_client_intakes(erp_site,state,updated_ms);",
      "CREATE INDEX IF NOT EXISTS idx_support_client_intake_audit ON support_client_intake_audit(erp_site,request_id,id);",
      "CREATE INDEX IF NOT EXISTS idx_support_client_native_file ON support_client_intake_files(erp_site,file_id);",
      "CREATE TRIGGER IF NOT EXISTS support_client_intake_identity_immutable BEFORE UPDATE ON support_client_intakes",
      " WHEN OLD.erp_site!=NEW.erp_site OR OLD.request_id!=NEW.request_id OR OLD.creator!=NEW.creator OR OLD.customer!=NEW.customer",
      " OR OLD.company!=NEW.company OR OLD.project_id!=NEW.project_id OR OLD.ticket_id!=NEW.ticket_id",
      " OR OLD.payload_hash!=NEW.payload_hash OR OLD.payload_json!=NEW.payload_json",
      " OR (OLD.task_id IS NOT NULL AND OLD.task_id IS NOT NEW.task_id)",
      " BEGIN SELECT RAISE(ABORT,'Client intake identity is immutable'); END;",
      "CREATE TRIGGER IF NOT EXISTS support_client_ticket_identity_immutable BEFORE UPDATE ON support_client_tickets",
      " WHEN OLD.erp_site!=NEW.erp_site OR OLD.ticket_id!=NEW.ticket_id OR OLD.request_id!=NEW.request_id",
      " OR OLD.erp_task_id!=NEW.erp_task_id OR OLD.creator!=NEW.creator OR OLD.customer!=NEW.customer",
      " OR OLD.company!=NEW.company OR OLD.project_id!=NEW.project_id",
      " BEGIN SELECT RAISE(ABORT,'Accepted Client ticket identity is immutable'); END;",
    ].join("\n"));
    if (version === 1) db.exec("DROP TRIGGER support_client_file_identity_immutable");
    if (!existing || version === 1) db.exec(CLIENT_INTAKE_FILE_GUARDS[2]);
    purgeVerifiedClientIntakeBytes(db, erpSite);
    if (version === 1) db.prepare("UPDATE support_client_intake_schema SET version=2 WHERE singleton=1 AND version=1").run();
  });
  const user = ctx => {
    if (!ctx?.erpUser) throw problem("An authenticated Client identity is required.", 401);
    const creator = canonical(ctx.erpUser, "ERP user");
    if (ctx.erpSite !== undefined && normalizeErpSite(ctx.erpSite) !== erpSite) {
      throw problem("ERP session site does not match this request.", 403);
    }
    return creator;
  };
  const read = id => db.prepare("SELECT * FROM support_client_intakes WHERE erp_site=? AND request_id=?").get(erpSite, id) || null;
  const files = id => db.prepare(
    "SELECT * FROM support_client_intake_files WHERE erp_site=? AND request_id=? ORDER BY file_index"
  ).all(erpSite, id);
  const own = (row, creator) => {
    if (row && row.creator !== creator) throw problem("Ticket request is unavailable to this Client.", 403);
    return row;
  };
  const active = row => Boolean(row?.lease_token && row.lease_until > now());
  const audit = (row, event, details = {}) => db.prepare(
    "INSERT INTO support_client_intake_audit(erp_site,request_id,creator,event,task_id,details_json,created_ms) VALUES(?,?,?,?,?,?,?)"
  ).run(erpSite, row.request_id, row.creator, event, row.task_id, JSON.stringify(details), now());
  const write = (row, patch, event, details = {}) => {
    const values = { ...patch, revision: row.revision + 1, updated_ms: now() };
    const keys = Object.keys(values);
    const result = db.prepare("UPDATE support_client_intakes SET " + keys.map(key => key + "=?").join(",") +
      " WHERE erp_site=? AND request_id=? AND revision=?").run(...keys.map(key => values[key]), erpSite, row.request_id, row.revision);
    if (result.changes !== 1) throw problem("Ticket request changed; refresh the same request.", 409);
    const after = read(row.request_id);
    audit(after, event, details);
    return after;
  };
  const updateFile = (row, file, patch, event) => {
    const values = { ...patch, updated_ms: now() };
    const keys = Object.keys(values);
    db.prepare("UPDATE support_client_intake_files SET " + keys.map(key => key + "=?").join(",") +
      " WHERE erp_site=? AND request_id=? AND file_index=?")
      .run(...keys.map(key => values[key]), erpSite, row.request_id, file.file_index);
    audit(row, event, { index: file.file_index, hash: file.content_hash });
  };
  const effectivePayload = row => Object.freeze({ ...JSON.parse(row.payload_json), projectId: row.project_id });
  const envelope = row => ({
    erpSite, requestId: row.request_id, ticketId: row.ticket_id, taskId: row.task_id,
    creator: row.creator, customer: row.customer, company: row.company,
    projectId: row.project_id, projectTitle: row.project_title,
    createdAtMs: row.created_ms, payload: effectivePayload(row),
  });
  const attachmentRecoveryAvailable = row => ["ACCEPTED", "COMPLETE"].includes(row.state) &&
    typeof providers.resolveAttachment === "function" &&
    files(row.request_id).some(file => file.state === "UNCERTAIN" && file.error_code !== "FILE_ID_CONFLICT");
  const completedResult = row => {
    const result = JSON.parse(row.result_json);
    return { ...result, intake: { ...result.intake, attachmentRecoveryAvailable: attachmentRecoveryAvailable(row) } };
  };
  const receipt = row => ({
    requestId: row.request_id, state: row.state === "COMPLETE" ? "COMPLETE" : "PENDING_SYNC",
    attachmentRecoveryAvailable: attachmentRecoveryAvailable(row),
    // A verified, atomically committed ticket may release an edited Client form
    // even when its original attachments still need separate reconciliation.
    taskAccepted: ["ACCEPTED", "COMPLETE"].includes(row.state) && Boolean(row.task_id) && Boolean(
      db.prepare("SELECT 1 FROM support_client_tickets WHERE erp_site=? AND request_id=? AND ticket_id=? AND erp_task_id=? LIMIT 1")
        .get(erpSite, row.request_id, row.ticket_id, row.task_id)),
    taskId: row.task_id,
    retryable: !active(row) && !["COMPLETE", "CONFLICT", "CREATING"].includes(row.state) &&
      (row.state !== "UNCERTAIN" || typeof providers.resolveCreatedTask === "function"),
    ...(row.state === "COMPLETE" && row.result_json ? { result: completedResult(row) } : {}),
  });
  const recoverExpired = row => {
    if (!row?.lease_token || active(row)) return row;
    for (const file of files(row.request_id)) if (file.state === "UPLOADING") {
      updateFile(row, file, { state: "UNCERTAIN", error_code: "UPLOAD_UNCERTAIN" }, "UPLOAD_LEASE_EXPIRED");
    }
    return write(row, {
      lease_token: null, lease_until: 0,
      ...(row.state === "CREATING" && !row.task_id ? { state: "UNCERTAIN", error_code: "CREATE_UNCERTAIN" } : {}),
    }, "LEASE_EXPIRED");
  };
  async function validate(ctx, input, row, stage) {
    const creator = user(ctx);
    own(row, creator);
    const supplied = row ? envelope(row) : {
      erpSite, requestId: input.requestId, taskId: null, creator, payload: input.payload,
    };
    const result = await providers.validate(ctx, { ...supplied, stage });
    if (user(ctx) !== creator) throw problem("Client identity changed.", 403);
    const scope = {
      customer: canonical(result?.customer, "verified customer"),
      company: canonical(result?.company, "verified ERP Company"),
      projectId: canonical(result?.projectId, "verified ERP Project ID"),
      projectTitle: canonical(result?.projectTitle, "verified project title", 180),
    };
    if (row && scope.customer !== row.customer) throw problem("Ticket request is unavailable to this Client.", 403);
    if (row && (scope.company !== row.company || scope.projectId !== row.project_id)) {
      throw Object.assign(problem("The original ticket scope changed; staff reconciliation is required.", 409),
        { intakeAuthorized: true });
    }
    return scope;
  }
  const claim = (creator, id, normalized, scope) => transaction(db, () => {
    let row = own(read(id), creator);
    if (!row) {
      const timestamp = now();
      db.prepare([
        "INSERT INTO support_client_intakes",
        "(erp_site,request_id,creator,customer,company,project_id,project_title,ticket_id,payload_hash,payload_json,state,revision,created_ms,updated_ms)",
        "VALUES(?,?,?,?,?,?,?,?,?,?,'INTENT',1,?,?)",
      ].join(" ")).run(erpSite, id, creator, scope.customer, scope.company, scope.projectId, scope.projectTitle,
        randomUUID(), normalized.hash, JSON.stringify(normalized.payload), timestamp, timestamp);
      row = read(id);
      const insert = db.prepare([
        "INSERT INTO support_client_intake_files",
        "(erp_site,request_id,file_index,file_name,content_type,byte_size,content_hash,content_base64,state,updated_ms)",
        "VALUES(?,?,?,?,?,?,?,?,'PENDING',?)",
      ].join(" "));
      for (const file of normalized.files) insert.run(erpSite, id, file.index, file.fileName,
        file.contentType, file.size, file.hash, file.contentBase64, timestamp);
      audit(row, "INTAKE_INTENT_RECORDED", { payloadHash: row.payload_hash, attachmentCount: normalized.files.length });
    }
    if (row.customer !== scope.customer) throw problem("Ticket request is unavailable to this Client.", 403);
    if (row.company !== scope.company || row.project_id !== scope.projectId) throw problem("Original ticket scope changed.", 409);
    if (row.payload_hash !== normalized.hash) throw problem("This request UUID is already bound to a different ticket payload.", 409);
    if (active(row)) return { row, token: null };
    row = recoverExpired(row);
    const fileRecovery = row.state === "COMPLETE" && typeof providers.resolveAttachment === "function" &&
      files(id).some(file => file.state === "UNCERTAIN" && file.error_code !== "FILE_ID_CONFLICT");
    if ((row.state === "COMPLETE" && !fileRecovery) || row.state === "CONFLICT") return { row, token: null };
    const token = randomUUID();
    return { row: write(row, { lease_token: token, lease_until: now() + leaseMs }, "INTAKE_CLAIMED"), token };
  });
  const owned = (id, token) => {
    const row = read(id);
    return Boolean(row && row.state !== "CONFLICT" && row.lease_token === token && active(row));
  };
  const change = (id, token, patch, event, details) => transaction(db, () => {
    const row = read(id);
    if (!row || row.state === "CONFLICT" || row.lease_token !== token || !active(row)) throw problem("Ticket recovery claim expired or requires review; refresh this same request.", 409);
    return write(row, { ...patch, lease_until: now() + leaseMs }, event, details);
  });
  const release = (id, token) => {
    if (!token) return;
    transaction(db, () => {
      const row = read(id);
      if (row?.lease_token !== token) return;
      if (active(row)) write(row, { lease_token: null, lease_until: 0 }, "INTAKE_RELEASED");
      else recoverExpired(row);
    });
  };
  async function authorizeStage(ctx, id, token, stage) {
    const row = read(id);
    await validate(ctx, null, row, stage);
    return change(id, token, {}, "INTAKE_STAGE_AUTHORIZED", { stage });
  }
  const observeTask = (id, taskId, event) => transaction(db, () => {
    const row = read(id);
    if (row.task_id && row.task_id !== taskId) return write(row, {
      state: "CONFLICT", error_code: "TASK_ID_CONFLICT",
    }, "TASK_ID_CONFLICT", { preservedTaskId: row.task_id, observedTaskId: taskId });
    if (row.task_id || row.state === "CONFLICT") return row;
    return write(row, { task_id: taskId, state: "KNOWN", error_code: null }, event);
  });
  const authorityError = error => { if (error?.status === 401 || error?.status === 403) throw error; };
  async function createNative(ctx, id, token) {
    let row = await authorizeStage(ctx, id, token, "create");
    row = change(id, token, { state: "CREATING", error_code: null }, "NATIVE_CREATE_DISPATCHED");
    let taskId;
    try {
      const result = await providers.createTask(ctx, envelope(row));
      taskId = canonical(result?.taskId, "verified ERP Task ID");
    } catch (error) {
      if (owned(id, token)) change(id, token, { state: "UNCERTAIN", error_code: "CREATE_UNCERTAIN" }, "NATIVE_CREATE_UNCERTAIN");
      authorityError(error);
      // A failed acknowledgement does not prove that the ERP Task was not
      // created. Reconcile by verified read-only identity before returning a
      // pending response. This never re-dispatches the native POST.
      if (owned(id, token) && typeof providers.resolveCreatedTask === "function") {
        await resolveNative(ctx, id, token);
      }
      return;
    }
    try {
      observeTask(id, taskId, "NATIVE_TASK_ID_PERSISTED");
    } catch {
      const error = problem("ERP Task " + taskId + " exists but durable receipt storage failed. Preserve this Task and request reference for staff recovery; do not create another ticket.", 503);
      error.intake = { requestId: id, state: "PENDING_SYNC", taskId, retryable: false };
      throw error;
    }
  }
  async function resolveNative(ctx, id, token) {
    if (typeof providers.resolveCreatedTask !== "function") return;
    const row = await authorizeStage(ctx, id, token, "resolve");
    let result;
    try {
      result = await providers.resolveCreatedTask(ctx, envelope(row));
      if (result?.verified !== true || result.requestId !== id || result.creator !== row.creator ||
          result.customer !== row.customer || normalizeErpSite(result.erpSite) !== erpSite) {
        throw problem("Exact native correlation was not verified.", 502);
      }
      canonical(result.taskId, "verified ERP Task ID");
    } catch (error) {
      if (owned(id, token)) change(id, token, { error_code: "CORRELATION_UNVERIFIED" }, "NATIVE_CORRELATION_UNVERIFIED");
      authorityError(error);
      return;
    }
    observeTask(id, result.taskId, "NATIVE_TASK_ID_RECONCILED");
  }
  async function verifyAndCommit(ctx, id, token) {
    let row = await authorizeStage(ctx, id, token, "verify");
    let verifiedTask;
    try {
      const result = await providers.verifyTask(ctx, envelope(row));
      if (result?.verified !== true || result.taskId !== row.task_id || result.projectId !== row.project_id ||
          result.subject !== effectivePayload(row).subject ||
          (result.creator !== undefined && result.creator !== row.creator) ||
          (result.customer !== undefined && result.customer !== row.customer) ||
          (result.erpSite !== undefined && normalizeErpSite(result.erpSite) !== erpSite)) {
        throw problem("Exact native Task scope was not verified.", 502);
      }
      const status = canonical(result.status, "verified ERP Task status");
      const modified = canonical(result.modified, "verified Task timestamp", 60);
      if (!Number.isFinite(Date.parse(modified))) throw problem("Invalid verified Task timestamp.", 502);
      verifiedTask = Object.freeze({
        verified: true, taskId: row.task_id, subject: result.subject,
        status, projectId: row.project_id, modified,
      });
      if (!owned(id, token)) return;
      row = change(id, token, { state: "VERIFIED", verified_json: JSON.stringify(verifiedTask), error_code: null }, "NATIVE_TASK_VERIFIED");
    } catch (error) {
      if (owned(id, token)) change(id, token, { error_code: "VERIFY_PENDING" }, "NATIVE_TASK_VERIFY_PENDING");
      authorityError(error);
      return;
    }
    row = await authorizeStage(ctx, id, token, "commit");
    try {
      transaction(db, () => {
        const current = read(id);
        if (!owned(id, token)) throw problem("Ticket recovery claim expired.", 409);
        const collision = db.prepare("SELECT request_id FROM support_client_tickets WHERE erp_site=? AND erp_task_id=?")
          .get(erpSite, current.task_id);
        if (collision && collision.request_id !== id) throw Object.assign(problem(TEXT.conflict, 409), { taskConflict: true });
        const existing = db.prepare("SELECT * FROM support_client_tickets WHERE erp_site=? AND request_id=?").get(erpSite, id);
        if (existing) {
          if (existing.erp_task_id !== current.task_id || existing.ticket_id !== current.ticket_id) {
            throw Object.assign(problem(TEXT.conflict, 409), { taskConflict: true });
          }
          write(current, { state: "ACCEPTED", error_code: null, event_id: existing.event_id }, "TICKET_COMMIT_RECOVERED");
          return;
        }
        db.prepare([
          "INSERT INTO support_client_tickets",
          "(erp_site,ticket_id,request_id,erp_task_id,creator,customer,company,project_id,approval_state,created_ms)",
          "VALUES(?,?,?,?,?,?,?,?,'PENDING_REVIEW',?)",
        ].join(" ")).run(erpSite, current.ticket_id, id, current.task_id, current.creator, current.customer,
          current.company, current.project_id, now());
        if (providers.commitTicket.constructor?.name === "AsyncFunction") {
          throw problem("Ticket mapping and outbox commit must be synchronous.", 503);
        }
        const result = providers.commitTicket(ctx, { ...envelope(current), verifiedTask });
        if (!result || result.verified !== true || typeof result.then === "function") {
          throw problem("Ticket mapping and outbox commit was not synchronously verified.", 503);
        }
        const eventId = result.eventId === undefined || result.eventId === null ? null : canonical(result.eventId, "TicketCreated event ID", 200);
        db.prepare("UPDATE support_client_tickets SET event_id=? WHERE erp_site=? AND ticket_id=?")
          .run(eventId, erpSite, current.ticket_id);
        write(current, { state: "ACCEPTED", event_id: eventId, error_code: null }, "TICKET_MAPPING_AND_EVENT_COMMITTED", { eventId });
      });
    } catch (error) {
      if (owned(id, token)) change(id, token, {
        ...(error.taskConflict ? { state: "CONFLICT" } : {}),
        error_code: error.taskConflict ? "TASK_ID_CONFLICT" : "COMMIT_PENDING",
      }, error.taskConflict ? "ACCEPTED_TASK_ID_CONFLICT" : "TICKET_COMMIT_PENDING");
      authorityError(error);
    }
  }
  const fileArgument = (row, file) => ({
    ...envelope(row), index: file.file_index, hash: file.content_hash, fileId: file.file_id || null,
    file: Object.freeze({
      fileName: file.file_name, contentType: file.content_type, size: file.byte_size,
      hash: file.content_hash, contentBase64: file.content_base64,
    }),
  });
  const verifyFileProof = (row, file, result, correlation = false) => {
    if (result?.verified !== true || result.taskId !== row.task_id || result.hash !== file.content_hash ||
        (correlation && (result.requestId !== row.request_id || result.index !== file.file_index ||
          result.creator !== row.creator || result.customer !== row.customer || normalizeErpSite(result.erpSite) !== erpSite))) {
      throw problem("Exact private attachment proof was not verified.", 502);
    }
    return canonical(result.fileId, "verified ERP File ID");
  };
  const observeFile = (id, index, fileId, verified = true) => transaction(db, () => {
    canonical(fileId, "observed ERP File ID");
    const row = read(id);
    const file = files(id).find(item => item.file_index === index);
    if (!row || !file) throw problem("The original attachment intent is unavailable.", 503);
    if (file.error_code === "FILE_ID_CONFLICT") return;
    const other = db.prepare("SELECT 1 AS bound FROM support_client_intake_files WHERE erp_site=? AND file_id=? " +
      "AND NOT(request_id=? AND file_index=?) LIMIT 1").get(erpSite, fileId, id, index);
    if (other || file.file_id && file.file_id !== fileId) {
      updateFile(row, file, { state: "UNCERTAIN", error_code: "FILE_ID_CONFLICT" }, "ATTACHMENT_ID_CONFLICT");
    } else if (file.state === "VERIFIED") {
      return;
    } else if (verified) {
      updateFile(row, file, { file_id: fileId, state: "VERIFIED", error_code: null }, "ATTACHMENT_VERIFIED");
      // The verified receipt and removal of its redundant private bytes commit
      // together. Immutable hash/size/native identity still bind every replay.
      purgeVerifiedClientIntakeBytes(db, erpSite, id);
    } else if (!file.file_id) {
      // Persist a native acknowledgement before any later File/content read can
      // fail. An observed ID is evidence of dispatch, not yet verified success.
      updateFile(row, file, { file_id: fileId }, "ATTACHMENT_NATIVE_ID_PERSISTED");
    }
    // Late acknowledgements update the existing response without re-emitting
    // the accepted ticket event or replacing the first observed native ID.
    const latest = read(id);
    if (latest.state === "COMPLETE") write(latest, {
      result_json: JSON.stringify(success(latest)),
    }, "ATTACHMENT_RECEIPT_UPDATED");
  });
  async function uploadFiles(ctx, id, token, { reconcileOnly = false } = {}) {
    for (const original of files(id)) {
      if (!owned(id, token)) return;
      let row = read(id);
      const file = files(id).find(item => item.file_index === original.file_index);
      if (file.state === "VERIFIED" || file.error_code === "FILE_ID_CONFLICT") continue;
      if (file.state === "UNCERTAIN") {
        if (typeof providers.resolveAttachment !== "function") continue;
        row = await authorizeStage(ctx, id, token, "resolveAttachment");
        try {
          const proof = await providers.resolveAttachment(ctx, fileArgument(row, file));
          const fileId = verifyFileProof(row, file, proof, true);
          observeFile(id, file.file_index, fileId);
        } catch (error) { authorityError(error); }
        continue;
      }
      if (reconcileOnly || file.state !== "PENDING") continue;
      row = await authorizeStage(ctx, id, token, "upload");
      if (typeof providers.uploadAttachment !== "function") {
        transaction(db, () => updateFile(row, file, { state: "FAILED", error_code: "UPLOAD_UNAVAILABLE" }, "ATTACHMENT_ADAPTER_PENDING"));
        continue;
      }
      transaction(db, () => updateFile(row, file, {
        state: "UPLOADING", error_code: null, attempts: file.attempts + 1,
      }, "ATTACHMENT_UPLOAD_DISPATCHED"));
      try {
        const proof = await providers.uploadAttachment(ctx, { ...fileArgument(row, file),
          recordFileId: fileId => observeFile(id, file.file_index, fileId, false) });
        observeFile(id, file.file_index, verifyFileProof(row, file, proof));
      } catch (error) {
        if (owned(id, token)) transaction(db, () => {
          const current = files(id).find(item => item.file_index === file.file_index);
          // A late failure cannot overwrite a receipt already verified by an
          // exact read-only recovery, or erase an observed identity conflict.
          if (current.state !== "VERIFIED" && current.error_code !== "FILE_ID_CONFLICT") {
            updateFile(read(id), current, { state: "UNCERTAIN", error_code: "UPLOAD_UNCERTAIN" },
              "ATTACHMENT_UPLOAD_UNCERTAIN");
          }
        });
        authorityError(error);
      }
    }
  }
  const success = row => {
    const verified = JSON.parse(row.verified_json);
    const attachments = files(row.request_id);
    return {
      success: true,
      task: {
        id: row.task_id, erpTaskId: row.task_id, title: verified.subject, stage: verified.status,
        project: row.project_title, updatedAt: verified.modified,
      },
      attachmentCount: attachments.filter(file => file.state === "VERIFIED").length,
      attachmentErrors: attachments.filter(file => file.state !== "VERIFIED").map(file =>
        file.file_name + ": " + (file.error_code === "UPLOAD_UNAVAILABLE" ? TEXT.fileUnavailable : TEXT.fileUnknown)),
      intake: { requestId: row.request_id, state: "COMPLETE", taskId: row.task_id,
        attachmentRecoveryAvailable: attachmentRecoveryAvailable(row) },
    };
  };
  const finalizeIfReady = (row, allowActive = false) => {
    if (!row || row.state !== "ACCEPTED" || (!allowActive && active(row)) ||
        files(row.request_id).some(file => file.state === "PENDING" || file.state === "UPLOADING")) return row;
    return write(row, { state: "COMPLETE", result_json: JSON.stringify(success(row)), error_code: null }, "CLIENT_RESPONSE_READY");
  };
  const exposeError = (error, id, creator, scopeTrusted) => {
    const status = Number(error?.status);
    let result = error instanceof Error && [401, 403, 404, 409, 422, 503].includes(status)
      ? error : problem(TEXT.pending, 503);
    if (result.status === 401 || result.status === 403) {
      delete result.intake;
      delete result.intakeRecorded;
      delete result.result;
      return result;
    }
    try {
      const row = read(id);
      if (row?.creator === creator && (scopeTrusted || result.intakeAuthorized) && !result.intake) result.intake = receipt(row);
      else if (!row) result.intakeRecorded = false;
    } catch { /* A failed read cannot prove absence. Keep any already-known ID. */ }
    return result;
  };
  async function execute(ctx, input) {
    const creator = user(ctx);
    const id = uuid(input?.requestId);
    let token = null;
    let scopeTrusted = false;
    try {
      const before = own(read(id), creator);
      const normalized = normalizeInput(input);
      const scope = await validate(ctx, { requestId: id, payload: normalized.payload }, before,
        before?.state === "COMPLETE" ? "status" : "attempt");
      scopeTrusted = true;
      const claimed = claim(creator, id, normalized, scope);
      token = claimed.token;
      if (token) {
        const state = claimed.row.state;
        if (state === "INTENT") await createNative(ctx, id, token);
        else if (state === "UNCERTAIN") await resolveNative(ctx, id, token);
        let row = read(id);
        if (owned(id, token) && ["KNOWN", "VERIFIED"].includes(row.state)) await verifyAndCommit(ctx, id, token);
        row = read(id);
        if (owned(id, token) && row.state === "COMPLETE") {
          // Completed Task replays may reconcile uncertain file receipts through
          // a trusted read-only resolver. They never re-upload a file.
          await uploadFiles(ctx, id, token);
        }
        if (owned(id, token) && row.state === "ACCEPTED") {
          await uploadFiles(ctx, id, token);
          if (owned(id, token)) {
            await authorizeStage(ctx, id, token, "status");
            transaction(db, () => finalizeIfReady(read(id), true));
          }
        }
      }
    } catch (error) {
      try { release(id, token); } catch { /* Preserve the original error/known ID. */ }
      token = null;
      throw exposeError(error, id, creator, scopeTrusted);
    } finally {
      if (token) release(id, token);
    }
    const row = transaction(db, () => finalizeIfReady(recoverExpired(read(id))));
    if (row.state === "COMPLETE") return completedResult(row);
    const error = problem(row.state === "CONFLICT" ? TEXT.conflict :
      row.state === "UNCERTAIN" ? TEXT.uncertain : TEXT.pending, 503);
    error.intake = receipt(row);
    throw error;
  }
  async function status(ctx, requestId) {
    const creator = user(ctx);
    const id = uuid(requestId);
    let scopeTrusted = false, token = null;
    try {
      const before = own(read(id), creator);
      if (!before) throw problem("Ticket request not found.", 404);
      await validate(ctx, null, before, "status");
      scopeTrusted = true;
      token = transaction(db, () => {
        const row = own(finalizeIfReady(recoverExpired(read(id))), creator);
        if (active(row) || !["ACCEPTED", "COMPLETE"].includes(row.state) ||
            typeof providers.resolveAttachment !== "function" ||
            !files(id).some(file => file.state === "UNCERTAIN" && file.error_code !== "FILE_ID_CONFLICT")) return null;
        const claim = randomUUID();
        write(row, { lease_token: claim, lease_until: now() + leaseMs }, "ATTACHMENT_RECOVERY_CLAIMED");
        return claim;
      });
      // GET recovers only existing native receipts. It can never dispatch a
      // new Task or upload, including PENDING files in a partially saved intake.
      if (token) await uploadFiles(ctx, id, token, { reconcileOnly: true });
      await validate(ctx, null, own(read(id), creator), "status");
    } catch (error) {
      // No public absence flag on status: an unknown request is a 404, not
      // permission to issue a new request UUID or bypass initial validation.
      const safe = exposeError(error, id, creator, scopeTrusted);
      delete safe.intakeRecorded;
      throw safe;
    } finally {
      if (token) release(id, token);
    }
    return receipt(transaction(db, () => finalizeIfReady(recoverExpired(read(id)))));
  }
  const listExceptions = ({ limit = 50, offset = 0 } = {}) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(offset) || offset < 0 || offset > 1000000) throw problem("Invalid intake exception page.");
    const predicate = "i.erp_site=? AND (i.state!='COMPLETE' OR EXISTS(SELECT 1 FROM support_client_intake_files f " +
      "WHERE f.erp_site=i.erp_site AND f.request_id=i.request_id AND f.state!='VERIFIED'))";
    const total = db.prepare("SELECT COUNT(*) AS count FROM support_client_intakes i WHERE " + predicate).get(erpSite).count;
    const rows = db.prepare("SELECT i.*,(SELECT COUNT(*) FROM support_client_intake_files f WHERE f.erp_site=i.erp_site " +
      "AND f.request_id=i.request_id AND f.state!='VERIFIED') AS attachment_errors FROM support_client_intakes i WHERE " +
      predicate + " ORDER BY i.updated_ms,i.request_id LIMIT ? OFFSET ?").all(erpSite, limit, offset);
    return { total, records: rows.map(row => {
      const safe = receipt(row);
      return {
        requestId: safe.requestId, state: safe.state, taskId: safe.taskId, retryable: safe.retryable,
        creator: row.creator, customer: row.customer, company: row.company, projectId: row.project_id,
        eventId: row.event_id, attachmentErrorCount: row.attachment_errors,
        createdAt: new Date(row.created_ms).toISOString(), updatedAt: new Date(row.updated_ms).toISOString(),
      };
    }) };
  };
  return Object.freeze({ erpSite, schemaVersion: CLIENT_INTAKE_SCHEMA_VERSION, execute, status, listExceptions });
}
