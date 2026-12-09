import { createHash } from "node:crypto";
import { isSupportClientDevMutationProof, assertSupportClientDevMutationProvenance } from "./support-client-dev-scope.js";

const minted = new WeakMap();
const fail = (code, message, status = 503) => { throw Object.assign(new Error(message), { status, code }); };
const invalid = message => fail("SUPPORT_DEV_NATIVE_SCOPE_UNVERIFIED", message);
const denied = message => fail("SUPPORT_DEV_NATIVE_SCOPE_DENIED", message, 403);
const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const record = value => value && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const identityKeys = ["environment", "applicationId", "runtimeId", "sourceRevision"];
const runtimeValid = value => record(value) && ["DEV", "PRODUCTION"].includes(value.environment) && id(value.applicationId) &&
  id(value.runtimeId) && /^[a-f0-9]{40}$/.test(value.sourceRevision || "");
const sameRuntime = (a, b) => runtimeValid(a) && runtimeValid(b) && identityKeys.every(key => a[key] === b[key]);
const identityOf = value => Object.freeze(Object.fromEntries(identityKeys.map(key => [key, value[key]])));
const uniqueIds = (value, empty = false) => Array.isArray(value) && (empty || value.length > 0) &&
  value.length <= 500 && value.every(id) && new Set(value).size === value.length;
const canonicalSite = value => {
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value ? value : null; }
  catch { return null; }
};
const OPERATIONS = Object.freeze({
  INTERNAL_TASK_CREATE: "/api/resource/Task",
  ASSIGN_ADD: "/api/method/frappe.desk.form.assign_to.add",
  ASSIGN_REMOVE: "/api/method/frappe.desk.form.assign_to.remove",
  DRAFT_TIME_CREATE: "/api/resource/Timesheet",
  STAFF_REPLY_CREATE: "/api/resource/Comment",
  TASK_NOTIFY_CREATE: "/api/resource/Notification%20Log",
  TASK_STATUS_UPDATE: "/api/resource/Task/",
});
const freezeProof = value => {
  if (value.statusIntent) Object.freeze(value.statusIntent);
  for (const item of value.taskRefs) { if (item.creationReceipt) Object.freeze(item.creationReceipt); Object.freeze(item); }
  for (const name of ["projectIds", "taskRefs", "targetUserIds", "relatedUserIds"]) Object.freeze(value[name]);
  return Object.freeze(value);
};
const sameSet = (a, b) => Array.isArray(a) && Array.isArray(b) &&
  JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());
const taskKey = value => JSON.stringify([value.taskId, value.projectId]);

// A private runtime's durable INTERNAL creation request is stronger than normal
// project membership. Native IDs from imports, arbitrary text or browser flags
// cannot become runtime-created tasks through this lookup.
const creationReceipt = (db, erpSite, taskId, projectId, company) => {
  const rows = db.prepare("SELECT erp_site,creator,request_id,payload_hash,payload_json,company,task_id,creation_status " +
    "FROM support_internal_create_requests WHERE erp_site=? AND task_id=? AND creation_status='CREATED' LIMIT 2")
    .all(erpSite, taskId);
  if (!rows.length) return null;
  if (rows.length !== 1) invalid("The private runtime has ambiguous internal Task creation evidence.");
  const row = rows[0];
  let payload;
  try { payload = JSON.parse(row.payload_json); } catch { invalid("The private internal Task receipt is unreadable."); }
  if (!id(row.creator) || !id(row.request_id) || row.company !== company ||
      payload?.projectId !== projectId || payload.requestId !== row.request_id ||
      hash(payload) !== row.payload_hash) invalid("The private internal Task receipt does not match the exact native scope.");
  return { creator: row.creator, requestId: row.request_id, payloadHash: row.payload_hash,
    taskId, projectId, company };
};

/** Called only by reviewed server adapters after current native authorization. */
export function createSupportDevMutationProvenance({ db, erpSite, runtimeIdentity } = {}) {
  if (!db?.prepare || !canonicalSite(erpSite) || !runtimeValid(runtimeIdentity)) {
    invalid("DEV dispatch provenance requires its exact private database, ERP site and runtime identity.");
  }
  const runtime = identityOf(runtimeIdentity);
  return input => {
    if (!record(input) || !Object.hasOwn(OPERATIONS, input.operation) || !id(input.actorUserId) ||
        !id(input.company) || !uniqueIds(input.projectIds) || !uniqueIds(input.targetUserIds) ||
        !uniqueIds(input.relatedUserIds || [], true) || !Array.isArray(input.taskRefs) ||
        input.taskRefs.length > 500 || !record(input.body)) {
      invalid("Exact server-verified native mutation scope is required.");
    }
    const seen = new Set(), taskRefs = input.taskRefs.map(task => {
      if (!exactKeys(task, ["taskId", "projectId"]) || !id(task.taskId) || !id(task.projectId) ||
          !input.projectIds.includes(task.projectId) || seen.has(task.taskId)) {
        invalid("Native mutation Task references must be exact and unique.");
      }
      seen.add(task.taskId);
      return { taskId: task.taskId, projectId: task.projectId,
        creationReceipt: creationReceipt(db, erpSite, task.taskId, task.projectId, input.company) };
    });
    const proof = freezeProof({ version: 1, ...runtime, erpSite, operation: input.operation,
      actorUserId: input.actorUserId, company: input.company,
      projectIds: [...input.projectIds], taskRefs,
      targetUserIds: [...input.targetUserIds], relatedUserIds: [...(input.relatedUserIds || [])],
      requestId: input.requestId == null ? null : input.requestId,
      method: input.method || "POST", path: input.path || OPERATIONS[input.operation],
      nativePrincipalUserId: input.nativePrincipalUserId || null,
      assignmentId: input.assignmentId || null,
      ...(input.operation === "TASK_STATUS_UPDATE" ? { statusIntent: record(input.statusIntent)
        ? { ...input.statusIntent } : null } : {}), bodySha256: hash(input.body) });
    minted.set(proof, () => {
      if (!db.isOpen) invalid("The private DEV provenance database is closed.");
      for (const task of proof.taskRefs) {
        const fresh = creationReceipt(db, erpSite, task.taskId, task.projectId, proof.company);
        if (JSON.stringify(fresh) !== JSON.stringify(task.creationReceipt)) {
          invalid("Durable internal Task provenance changed before native dispatch.");
        }
      }
    });
    return proof;
  };
}

function exactBodyTarget({ method, path, body, provenance: proof }) {
  if (method !== proof.method || path !== proof.path || !record(body) ||
      hash(body) !== proof.bodySha256) denied("The native request differs from its server-verified operation or payload.");
  const directAdd = proof.operation === "ASSIGN_ADD" && method === "POST" && path === "/api/resource/ToDo";
  const directCancel = proof.operation === "ASSIGN_REMOVE" && method === "PUT" &&
    id(proof.assignmentId) && path === "/api/resource/ToDo/" + encodeURIComponent(proof.assignmentId);
  const statusUpdate = proof.operation === "TASK_STATUS_UPDATE" && method === "PUT" &&
    proof.taskRefs.length === 1 && path === "/api/resource/Task/" + encodeURIComponent(proof.taskRefs[0].taskId);
  if (!directAdd && !directCancel && !statusUpdate && (method !== "POST" || path !== OPERATIONS[proof.operation])) {
    denied("This native operation does not admit the requested ERP route.");
  }
  if (statusUpdate) {
    const intent = proof.statusIntent;
    if (!exactKeys(body, ["status", "modified"]) || Object.keys(body).length !== 2 ||
        !exactKeys(intent, ["status", "expectedStatus", "expectedModified"]) || Object.keys(intent).length !== 3 ||
        !id(intent.status) || !id(intent.expectedStatus) ||
        !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(intent.expectedModified || "") ||
        body.status !== intent.status || body.modified !== intent.expectedModified ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(proof.requestId || "") ||
        proof.projectIds.length !== 1 || proof.taskRefs[0].projectId !== proof.projectIds[0] ||
        !sameSet(proof.targetUserIds, [proof.actorUserId])) {
      denied("A Task status update must retain its exact actor, native revision, status intent and single Task scope.");
    }
    return;
  }
  if (directAdd) {
    if (!exactKeys(body, ["reference_type", "reference_name", "allocated_to", "assigned_by", "status", "description"]) ||
        proof.taskRefs.length !== 1 || proof.targetUserIds.length !== 1 || body.reference_type !== "Task" ||
        body.reference_name !== proof.taskRefs[0].taskId || body.allocated_to !== proof.targetUserIds[0] ||
        !id(proof.nativePrincipalUserId) || body.assigned_by !== proof.nativePrincipalUserId ||
        body.status !== "Open" || typeof body.description !== "string" || /[<>]/.test(body.description)) {
      denied("A direct native assignment must retain its verified Task, recipient and actual API principal.");
    }
    return;
  }
  if (directCancel) {
    if (!exactKeys(body, ["status"]) || Object.keys(body).length !== 1 || body.status !== "Cancelled" ||
        proof.taskRefs.length !== 1 || proof.targetUserIds.length !== 1) {
      denied("Only the exact verified native ToDo may be cancelled; assignment history must be retained.");
    }
    return;
  }
  if (proof.operation === "INTERNAL_TASK_CREATE") {
    if (!exactKeys(body, ["subject", "description", "project", "status", "priority", "exp_end_date"]) ||
        proof.taskRefs.length || proof.projectIds.length !== 1 || body.project !== proof.projectIds[0] ||
        proof.targetUserIds.length !== 1 || !id(proof.requestId) || body.status !== "Open") {
      denied("Only the exact approved internal Task creation payload may be dispatched.");
    }
  } else if (proof.operation === "ASSIGN_ADD") {
    const args = body.args;
    if (!exactKeys(body, ["args"]) || !exactKeys(args, ["doctype", "name", "assign_to", "notify", "description"]) ||
        args.doctype !== "Task" || args.notify !== 0 || !uniqueIds(args.assign_to) || args.assign_to.length !== 1 ||
        proof.taskRefs.length !== 1 || args.name !== proof.taskRefs[0].taskId ||
        !sameSet(args.assign_to, proof.targetUserIds)) denied("Native assignment add must match one exact Task and suppressed recipient.");
  } else if (proof.operation === "ASSIGN_REMOVE") {
    if (!exactKeys(body, ["doctype", "name", "assign_to"]) || body.doctype !== "Task" ||
        proof.taskRefs.length !== 1 || body.name !== proof.taskRefs[0].taskId ||
        proof.targetUserIds.length !== 1 || body.assign_to !== proof.targetUserIds[0]) {
      denied("Native assignment remove must match the exact reviewed Task and previous assignee.");
    }
  } else if (proof.operation === "STAFF_REPLY_CREATE") {
    if (!exactKeys(body, ["comment_type", "reference_doctype", "reference_name", "content", "comment_email", "comment_by"]) ||
        body.comment_type !== "Comment" || body.reference_doctype !== "Task" ||
        proof.taskRefs.length !== 1 || body.reference_name !== proof.taskRefs[0].taskId ||
        body.comment_email !== proof.actorUserId || typeof body.content !== "string" ||
        !sameSet(proof.targetUserIds, [proof.actorUserId])) {
      denied("A Staff reply must match the authenticated actor and accessible Task.");
    }
  } else if (proof.operation === "TASK_NOTIFY_CREATE") {
    if (!exactKeys(body, ["type", "for_user", "subject", "email_content", "document_type", "document_name", "from_user"]) ||
        body.type !== "Alert" || body.document_type !== "Task" || proof.taskRefs.length !== 1 ||
        body.document_name !== proof.taskRefs[0].taskId || proof.targetUserIds.length !== 1 ||
        body.for_user !== proof.targetUserIds[0] || body.from_user !== proof.actorUserId) {
      denied("A task alert must match its currently verified native assignee and Admin actor.");
    }
  } else if (proof.operation === "DRAFT_TIME_CREATE") {
    if (!exactKeys(body, ["doctype", "docstatus", "company", "user", "employee", "time_logs"]) ||
        body.doctype !== "Timesheet" || body.docstatus !== 0 || body.company !== proof.company ||
        body.user !== proof.actorUserId || !sameSet(proof.targetUserIds, [body.user]) ||
        !Array.isArray(body.time_logs) || !body.time_logs.length || body.time_logs.some(row =>
          !exactKeys(row, ["task", "project", "activity_type", "from_time", "to_time", "hours",
            "is_billable", "billable_hours", "description"]) || row.is_billable !== 0 || row.billable_hours !== 0 ||
          !proof.taskRefs.some(task => task.taskId === row.task && task.projectId === row.project)) ||
        !sameSet(body.time_logs.map(row => JSON.stringify([row.task, row.project])), proof.taskRefs.map(taskKey))) {
      denied("Only exact User-owned Draft, non-billable time for the approved Tasks may be dispatched.");
    }
  } else denied("The native mutation operation is unsupported.");
}

/** Verify both capability provenance and exact native target before dispatch. */
export function assertSupportDevMutationProvenance(event) {
  if (isSupportClientDevMutationProof(event?.provenance)) return assertSupportClientDevMutationProvenance(event);
  const proof = event?.provenance, check = proof && minted.get(proof);
  if (!check) denied("This native mutation has no trusted DEV workflow provenance.");
  check();
  exactBodyTarget(event);
  return proof;
}

/** Default-deny policy for the explicitly activated isolated native DEV runtime. */
export function createSupportDevMutationPolicy(value, { runtimeIdentity, now = Date.now } = {}) {
  const allowed = ["version", "environment", "reviewed", "reviewId", "reviewedBy", "expiresAt",
    "applicationId", "runtimeId", "sourceRevision", "erpSite", "approvedActorUserIds",
    "approvedAssigneeUserIds", "projects", "existingTasks", "allowedOperations", "clientScopeSha256"];
  if (!exactKeys(value, allowed) || value.environment !== "DEV" || runtimeIdentity?.environment !== "DEV" ||
      value.version !== 1 || value.reviewed !== true ||
      !id(value.reviewId) || !id(value.reviewedBy) || !sameRuntime(value, runtimeIdentity) ||
      !canonicalSite(value.erpSite) || !Number.isFinite(Date.parse(value.expiresAt)) ||
      Date.parse(value.expiresAt) <= now() || !uniqueIds(value.approvedActorUserIds) ||
      !uniqueIds(value.approvedAssigneeUserIds) || !Array.isArray(value.projects) ||
      !value.projects.length || value.projects.length > 500 || !Array.isArray(value.existingTasks) ||
      value.existingTasks.length > 500) invalid("A current, reviewed, exact native DEV scope is required.");
  const projects = new Map();
  for (const item of value.projects) {
    if (!exactKeys(item, ["projectId", "company"]) || !id(item.projectId) || !id(item.company) ||
        projects.has(item.projectId)) invalid("Each approved DEV Project must have exactly one Company.");
    projects.set(item.projectId, item.company);
  }
  const tasks = new Map();
  for (const item of value.existingTasks) {
    if (!exactKeys(item, ["taskId", "projectId", "company"]) || !id(item.taskId) ||
        !id(item.projectId) || !id(item.company) || projects.get(item.projectId) !== item.company || tasks.has(item.taskId)) {
      invalid("Existing DEV test Tasks must match their exact approved Project and Company.");
    }
    tasks.set(item.taskId, Object.freeze({ ...item }));
  }
  if (value.clientScopeSha256 !== undefined && !/^[a-f0-9]{64}$/.test(value.clientScopeSha256)) {
    invalid("An explicit Client DEV scope must be bound to its reviewed configuration digest.");
  }
  const originalOperations = ["INTERNAL_TASK_CREATE", "ASSIGN_ADD", "ASSIGN_REMOVE", "DRAFT_TIME_CREATE"];
  const allowedOperations = value.allowedOperations || originalOperations;
  if (!uniqueIds(allowedOperations) || allowedOperations.some(operation => !Object.hasOwn(OPERATIONS, operation))) {
    invalid("The approved DEV native operation list is invalid.");
  }
  const policy = JSON.parse(JSON.stringify(value)), runtime = identityOf(runtimeIdentity);
  const actors = new Set(policy.approvedActorUserIds), recipients = new Set(policy.approvedAssigneeUserIds);
  return Object.freeze({
    summary: Object.freeze({ version: 1, reviewed: true, scopeSha256: hash(policy),
      expiresAt: policy.expiresAt, actors: actors.size, assignees: recipients.size,
      projects: projects.size, existingTasks: tasks.size, allowedOperations: Object.freeze([...allowedOperations]),
      clientScopeSha256: policy.clientScopeSha256 || null }),
    assertMutation(event) {
      if (Date.parse(policy.expiresAt) <= now()) invalid("The reviewed native DEV scope has expired.");
      const proof = assertSupportDevMutationProvenance(event);
      if (isSupportClientDevMutationProof(proof)) {
        if (!sameRuntime(proof, runtime) || proof.erpSite !== policy.erpSite ||
            !policy.clientScopeSha256 || proof.scopeSha256 !== policy.clientScopeSha256) {
          denied("This Client mutation is not bound to the runtime's explicitly reviewed Client scope.");
        }
        return Object.freeze({ verified: true, scopeSha256: hash(policy), operation: proof.operation });
      }
      if (!allowedOperations.includes(proof.operation)) denied("This native operation is not approved for DEV dispatch.");
      if (!sameRuntime(proof, runtime) || proof.erpSite !== policy.erpSite ||
          !actors.has(proof.actorUserId) || proof.targetUserIds.some(user => !recipients.has(user)) ||
          proof.relatedUserIds.some(user => !recipients.has(user)) ||
          proof.projectIds.some(projectId => projects.get(projectId) !== proof.company)) {
        denied("The native actor, recipient, ERP site or exact Project/Company is outside approved DEV scope.");
      }
      for (const task of proof.taskRefs) {
        const approved = tasks.get(task.taskId), receipt = task.creationReceipt;
        const declared = approved?.projectId === task.projectId && approved?.company === proof.company;
        const created = receipt && actors.has(receipt.creator) && receipt.taskId === task.taskId &&
          receipt.projectId === task.projectId && receipt.company === proof.company;
        if (!declared && !created) denied("This existing Task is neither an approved test record nor this runtime's verified internal creation.");
      }
      return Object.freeze({ verified: true, scopeSha256: hash(policy), operation: proof.operation });
    },
  });
}
