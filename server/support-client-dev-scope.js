import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { lstatSync, readFileSync, realpathSync } from "node:fs";

const proofs = new WeakMap();
const configurationSources = new WeakMap();
const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, allowed) => record(value) && Object.keys(value).every(key => allowed.includes(key));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const digest = value => /^[a-f0-9]{64}$/.test(value || "");
const uuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value || "");
const fail = (message, status = 403) => {
  throw Object.assign(new Error(message), { status, code: "SUPPORT_CLIENT_NATIVE_SCOPE_DENIED" });
};
const canonicalSite = value => {
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value; }
  catch { return false; }
};
const deepFreeze = value => {
  if (record(value) || Array.isArray(value)) { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
};
const identityKeys = ["environment", "applicationId", "runtimeId", "sourceRevision"];
const operations = Object.freeze({
  CLIENT_TASK_CREATE: ["POST", "/api/resource/Task"],
  CLIENT_REPLY_CREATE: ["POST", "/api/resource/Comment"],
  CLIENT_ATTACHMENT_UPLOAD: ["POST", "/api/method/upload_file"],
});
const runtime = (value, expectedEnvironment) => record(value) && value.environment === expectedEnvironment &&
  ["DEV", "PRODUCTION"].includes(expectedEnvironment) && id(value.applicationId) && id(value.runtimeId) &&
  /^[a-f0-9]{40}$/.test(value.sourceRevision || "");

/** A server-only reference. This never creates a scope, ERP field or permission. */
export function readSupportClientDevScopeConfiguration(path = process.env.SUPPORT_CLIENT_SCOPE_FILE || "") {
  if (!path) return null;
  if (!isAbsolute(path)) fail("An absolute private Client scope reference is required.", 503);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 262144 ||
      realpathSync(path) !== path || (stat.mode & 0o077) !== 0 ||
      typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    fail("The Client scope reference must be an owned private regular file.", 503);
  }
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (!record(value)) fail("The Client scope configuration is invalid.", 503);
  configurationSources.set(value, { path, sha256: hash(value) });
  return deepFreeze(value);
}

/** The opaque native key binds the request to its complete immutable tenant scope. */
export function supportClientCorrelationKey(value) {
  if (!canonicalSite(value?.erpSite) || !id(value.creator || value.actorUserId) ||
      !id(value.customer) || !id(value.company) || !id(value.projectId) || !uuid(value.requestId)) {
    fail("Exact Client request correlation scope is required.", 503);
  }
  return "spv2:" + hash([value.erpSite, value.creator || value.actorUserId, value.customer,
    value.company, value.projectId, value.requestId]);
}

function intakeReceipt(db, scope, requestId, taskId) {
  if (!db.isOpen) fail("The Client provenance database is closed.", 503);
  const rows = requestId
    ? db.prepare("SELECT * FROM support_client_intakes WHERE erp_site=? AND request_id=? LIMIT 2")
      .all(scope.erpSite, requestId)
    : db.prepare("SELECT * FROM support_client_intakes WHERE erp_site=? AND task_id=? LIMIT 2")
      .all(scope.erpSite, taskId);
  if (rows.length > 1) fail("Client intake provenance is ambiguous.", 503);
  if (!rows.length) return null;
  const row = rows[0];
  let payload;
  try { payload = JSON.parse(row.payload_json); } catch { fail("Client intake provenance is unreadable.", 503); }
  if (row.creator !== scope.actorUserId || row.customer !== scope.customer || row.company !== scope.company ||
      row.project_id !== scope.projectId || !uuid(row.request_id) || hash(payload) !== row.payload_hash ||
      payload.projectId && payload.projectId !== row.project_id || taskId && row.task_id !== taskId) {
    fail("Client intake provenance differs from the authenticated tenant or Task.");
  }
  return { requestId: row.request_id, taskId: row.task_id, creator: row.creator,
    customer: row.customer, company: row.company, projectId: row.project_id,
    payloadHash: row.payload_hash, state: row.state, payload };
}

function visibleTask(db, erpSite, taskId) {
  const item = db.prepare("SELECT origin,customer_visible,revision FROM support_work_items WHERE erp_site=? AND erp_task_id=?")
    .get(erpSite, taskId);
  if (!item || !["CLIENT_TICKET", "LEGACY_REVIEWED"].includes(item.origin) ||
      item.customer_visible !== 1 || !Number.isInteger(item.revision) || item.revision < 1) {
    fail("Internal, unknown or non-visible Tasks cannot receive Client mutations.");
  }
  return { origin: item.origin, customerVisible: true, revision: item.revision };
}

/**
 * The authorizeClient callback must freshly use the normal authenticated portal
 * identity plus native Project/Company/Task checks. It must never consume roles,
 * customer ownership or authorization flags from the browser payload.
 *
 * Absence of a configuration returns null; no broad Client mutation is enabled.
 * PRODUCTION requires an explicitly separate matching configuration and runtime.
 */
export function createSupportClientDevScope(configuration, {
  db, erpSite, runtimeIdentity, authorizeClient, now = Date.now,
  expectedEnvironment = "DEV", correlationField = null,
} = {}) {
  if (!configuration) return null;
  const configSource = configurationSources.get(configuration);
  const config = deepFreeze(JSON.parse(JSON.stringify(configuration)));
  const allowed = ["version", "environment", "applicationId", "runtimeId", "sourceRevision", "erpSite",
    "reviewed", "reviewId", "reviewedBy", "expiresAt", "clients",
    "notificationReviewId", "notificationEvidenceSha256"];
  if (!exact(config, allowed) || config.version !== 1 || config.reviewed !== true ||
      !runtime(config, expectedEnvironment) || !runtime(runtimeIdentity, expectedEnvironment) ||
      !identityKeys.every(key => config[key] === runtimeIdentity[key]) ||
      !canonicalSite(erpSite) || config.erpSite !== erpSite || !id(config.reviewId) || !id(config.reviewedBy) ||
      !id(config.notificationReviewId) || !digest(config.notificationEvidenceSha256) ||
      !Number.isFinite(Date.parse(config.expiresAt)) || Date.parse(config.expiresAt) <= now() ||
      !db?.prepare || typeof authorizeClient !== "function" || !Array.isArray(config.clients) ||
      !config.clients.length || config.clients.length > 500 ||
      correlationField !== null && !/^custom_[a-z][a-z0-9_]{0,120}$/.test(correlationField)) {
    fail("A current, exact reviewed Client scope and installed notification review are required.", 503);
  }
  const clients = new Map();
  for (const client of config.clients) {
    if (!exact(client, ["erpUser", "customer", "projects", "existingTasks"]) ||
        !id(client.erpUser) || !id(client.customer) || clients.has(client.erpUser) ||
        !Array.isArray(client.projects) || !client.projects.length || client.projects.length > 500 ||
        !Array.isArray(client.existingTasks) || client.existingTasks.length > 1000) {
      fail("Each Client scope must name an exact user, customer, projects and test Tasks.", 503);
    }
    const projects = new Map(), tasks = new Map();
    for (const project of client.projects) {
      if (!exact(project, ["projectId", "company"]) || !id(project.projectId) ||
          !id(project.company) || projects.has(project.projectId)) fail("Client Project/Company scope is invalid.", 503);
      projects.set(project.projectId, project.company);
    }
    for (const task of client.existingTasks) {
      if (!exact(task, ["taskId", "projectId", "company"]) || !id(task.taskId) || !id(task.projectId) ||
          !id(task.company) || projects.get(task.projectId) !== task.company || tasks.has(task.taskId)) {
        fail("Existing Client Tasks must match the exact reviewed Project and Company.", 503);
      }
      tasks.set(task.taskId, task);
    }
    clients.set(client.erpUser, { customer: client.customer, projects, tasks });
  }
  const scopeSha256 = hash(config);
  const assertScope = scope => {
    if (configSource && hash(readSupportClientDevScopeConfiguration(configSource.path)) !== configSource.sha256) {
      fail("Client scope configuration changed; reload the reviewed runtime.", 503);
    }
    if (Date.parse(config.expiresAt) <= now()) fail("The reviewed Client mutation scope expired.", 503);
    const client = clients.get(scope.actorUserId);
    if (!client || scope.erpSite !== erpSite || client.customer !== scope.customer ||
        client.projects.get(scope.projectId) !== scope.company) {
      fail("Client user, customer or Project/Company is outside the reviewed scope.");
    }
    return client;
  };
  const inspect = input => {
    const client = assertScope(input);
    const body = input.body;
    if (!Object.hasOwn(operations, input.operation) || !record(body)) fail("Unknown Client mutation.");
    if (input.operation === "CLIENT_TASK_CREATE") {
      if (!uuid(input.requestId) || input.taskId ||
          !exact(body, ["subject", "description", "project", "status", "priority",
            ...(correlationField ? [correlationField] : [])])) fail("Client Task creation payload is invalid.");
      const receipt = intakeReceipt(db, input, input.requestId, null);
      if (!receipt || receipt.state !== "CREATING" || receipt.taskId ||
          body.subject !== receipt.payload.subject || body.description !== receipt.payload.message ||
          body.priority !== receipt.payload.priority || body.project !== input.projectId || body.status !== "Open" ||
          correlationField && body[correlationField] !== supportClientCorrelationKey(input)) {
        fail("Client Task creation must match its durable active request exactly.");
      }
      return { receipt, visibility: null };
    }
    if (!id(input.taskId)) fail("An exact Client Task is required.");
    const declared = client.tasks.get(input.taskId);
    const declaredMatches = declared?.projectId === input.projectId && declared?.company === input.company;
    const receipt = declaredMatches && !input.requestId ? null
      : intakeReceipt(db, input, input.requestId || null, input.taskId);
    if (!declaredMatches &&
        (!receipt || !["KNOWN", "VERIFIED", "ACCEPTED", "COMPLETE"].includes(receipt.state))) {
      fail("This Task is neither approved Client test data nor this runtime's durable Client creation.");
    }
    const visibility = visibleTask(db, erpSite, input.taskId);
    if (input.operation === "CLIENT_REPLY_CREATE") {
      if (!exact(body, ["comment_type", "reference_doctype", "reference_name", "content", "comment_email", "comment_by"]) ||
          body.comment_type !== "Comment" || body.reference_doctype !== "Task" || body.reference_name !== input.taskId ||
          body.comment_email !== input.actorUserId || !id(body.comment_by) ||
          typeof body.content !== "string" || !body.content.length || body.content.length > 100000) {
        fail("Client reply target, author or payload is invalid.");
      }
    } else {
      if (!exact(body, ["doctype", "docname", "is_private", "fileName", "contentType", "size", "sha256"]) ||
          body.doctype !== "Task" || body.docname !== input.taskId || body.is_private !== "1" ||
          typeof body.fileName !== "string" || !body.fileName || body.fileName !== body.fileName.trim() ||
          body.fileName.length > 255 || /[\\/\u0000-\u001f\u007f]/.test(body.fileName) ||
          [".", ".."].includes(body.fileName) || !id(body.contentType) ||
          !Number.isSafeInteger(body.size) || body.size < 1 || body.size > 10485760 || !digest(body.sha256)) {
        fail("Client upload must bind exact private Task scope and file content.");
      }
      if (receipt) {
        const files = db.prepare("SELECT file_index,file_name,content_type,byte_size,content_hash,state " +
          "FROM support_client_intake_files WHERE erp_site=? AND request_id=? AND file_name=? AND content_hash=?")
          .all(erpSite, receipt.requestId, body.fileName, body.sha256)
          .filter(file => input.fileIndex === undefined || file.file_index === input.fileIndex);
        if (files.length !== 1 || files[0].state !== "UPLOADING" || files[0].content_type !== body.contentType ||
            files[0].byte_size !== body.size) fail("Client upload differs from its active durable file intent.");
      }
    }
    return { receipt, visibility };
  };
  const mint = async input => {
    if (!record(input) || !id(input.actorUserId) || !id(input.customer) || !id(input.company) ||
        !id(input.projectId) || !input.request) fail("A current server-authenticated Client request is required.");
    const exactInput = { ...input, erpSite, body: JSON.parse(JSON.stringify(input.body)) };
    const current = await authorizeClient(exactInput);
    if (!current || current.accountKind !== "Client" || current.erpUser !== exactInput.actorUserId ||
        current.customer !== exactInput.customer || current.projectId !== exactInput.projectId ||
        current.company !== exactInput.company || current.isSupportAdmin === true ||
        Array.isArray(current.roles) && current.roles.some(role => role !== "Client")) {
      fail("Fresh Client authorization does not match the native mutation.");
    }
    const evidence = inspect(exactInput);
    const issuedAtMs = now();
    if (!Number.isSafeInteger(issuedAtMs)) fail("Client authorization clock is invalid.", 503);
    const proof = deepFreeze({
      version: 1, ...Object.fromEntries(identityKeys.map(key => [key, config[key]])),
      erpSite, scopeSha256, operation: exactInput.operation,
      actorUserId: exactInput.actorUserId, customer: exactInput.customer, company: exactInput.company,
      projectIds: [exactInput.projectId],
      taskRefs: exactInput.taskId ? [{ taskId: exactInput.taskId, projectId: exactInput.projectId }] : [],
      targetUserIds: [exactInput.actorUserId], relatedUserIds: [],
      requestId: evidence.receipt?.requestId || exactInput.requestId || null,
      issuedAtMs, bodySha256: hash(exactInput.body),
    });
    proofs.set(proof, event => {
      const age = now() - issuedAtMs;
      if (!Number.isSafeInteger(age) || age < 0 || age > 30000) fail("Fresh Client authorization expired.", 503);
      const [method, path] = operations[proof.operation];
      if (event.method !== method || event.path !== path || hash(event.body) !== proof.bodySha256) {
        fail("The dispatched Client request differs from its exact authorized payload.");
      }
      if (JSON.stringify(inspect(exactInput)) !== JSON.stringify(evidence)) {
        fail("Client intake or visibility changed before native dispatch.");
      }
    });
    return proof;
  };
  return Object.freeze({
    summary: Object.freeze({ version: 1, environment: expectedEnvironment, scopeSha256,
      expiresAt: config.expiresAt, clients: clients.size }),
    mint,
    assertMutation(event) {
      const proof = assertSupportClientDevMutationProvenance(event);
      if (proof.scopeSha256 !== scopeSha256 || !identityKeys.every(key => proof[key] === config[key]) ||
          proof.erpSite !== erpSite) fail("Client proof belongs to a different reviewed runtime.");
      return Object.freeze({ verified: true, scopeSha256, operation: proof.operation });
    },
  });
}

export function isSupportClientDevMutationProof(proof) {
  return record(proof) && proofs.has(proof);
}

export function assertSupportClientDevMutationProvenance(event) {
  const proof = event?.provenance, verify = proof && proofs.get(proof);
  if (!verify) fail("The Client mutation lacks trusted server provenance.");
  verify(event);
  return proof;
}
