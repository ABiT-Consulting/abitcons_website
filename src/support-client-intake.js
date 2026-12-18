import { supportWorkspaceAccess } from "./support-staff-ui.js";

export const CLIENT_INTAKE_STORAGE_PREFIX = "abit-support-ticket-intake:v1:";
export const CLIENT_ATTACHMENT_RECOVERY_PREFIX = "abit-support-attachment-recovery:v1:";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hashPattern = /^[a-f0-9]{64}$/;
const exactText = value => typeof value === "string" && value.length > 0 && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const failure = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const hex = buffer => [...new Uint8Array(buffer)].map(value => value.toString(16).padStart(2, "0")).join("");

async function sha256(bytes, cryptoProvider) {
  if (!cryptoProvider?.subtle?.digest) throw failure("This browser cannot safely verify the ticket payload. Use a supported secure browser.", "CLIENT_INTAKE_CRYPTO_UNAVAILABLE");
  return hex(await cryptoProvider.subtle.digest("SHA-256", bytes));
}

function clientContext(getContext) {
  const current = getContext?.();
  const identity = current?.identity;
  const access = supportWorkspaceAccess(identity);
  if (!access.isClient || !access.canCreateClientTask || !current?.sessionKey ||
      !exactText(identity.erpUser) || !exactText(identity.customer) || !exactText(identity.erpSite)) {
    throw failure("Your current Client workspace could not be verified. Refresh or sign in before creating a support ticket.", "CLIENT_INTAKE_IDENTITY_REQUIRED");
  }
  let site;
  try { site = new URL(identity.erpSite); } catch { /* Rejected below. */ }
  if (!site || !["https:", "http:"].includes(site.protocol) || site.username || site.password || site.search || site.hash) {
    throw failure("The current support ERP site could not be verified.", "CLIENT_INTAKE_IDENTITY_REQUIRED");
  }
  return { erpSite: identity.erpSite, erpUser: identity.erpUser, customer: identity.customer, sessionKey: current.sessionKey };
}

const sameContext = (left, right) => ["erpSite", "erpUser", "customer", "sessionKey"].every(key => left[key] === right[key]);
const scopeTuple = context => JSON.stringify([context.erpSite, context.erpUser, context.customer]);

export async function fingerprintClientTicket(payload, { cryptoProvider = globalThis.crypto, decodeBase64 = value => globalThis.atob(value) } = {}) {
  if (!object(payload) || Object.keys(payload).some(key => !["subject", "message", "projectId", "priority", "attachments"].includes(key)) ||
      !["subject", "message", "projectId", "priority"].every(key => typeof payload[key] === "string") || !Array.isArray(payload.attachments)) throw failure("The ticket payload could not be verified.", "CLIENT_INTAKE_PAYLOAD_INVALID");
  const attachments = [];
  for (const file of payload.attachments) {
    if (!object(file) || Object.keys(file).some(key => !["fileName", "contentType", "contentBase64"].includes(key)) ||
        typeof file.fileName !== "string" || typeof file.contentType !== "string" ||
        typeof file.contentBase64 !== "string" || file.contentBase64.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.contentBase64)) {
      throw failure("An attachment could not be verified. Select the original file again.", "CLIENT_INTAKE_PAYLOAD_INVALID");
    }
    let bytes;
    try {
      const binary = decodeBase64(file.contentBase64);
      bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    } catch { throw failure("An attachment could not be read. Select the original file again.", "CLIENT_INTAKE_PAYLOAD_INVALID"); }
    attachments.push({ fileName: file.fileName, contentType: file.contentType, byteLength: bytes.byteLength,
      sha256: await sha256(bytes, cryptoProvider) });
  }
  const canonical = { version: 1, subject: payload.subject, priority: payload.priority, projectId: payload.projectId,
    message: payload.message, attachments };
  return sha256(new TextEncoder().encode(JSON.stringify(canonical)), cryptoProvider);
}

function checkedRecord(raw) {
  let record;
  try { record = JSON.parse(raw); } catch { /* Rejected below. */ }
  if (!object(record) || Object.keys(record).sort().join(",") !== "fingerprint,knownTaskId,requestId" ||
      typeof record.requestId !== "string" || !uuidPattern.test(record.requestId) ||
      typeof record.fingerprint !== "string" || !hashPattern.test(record.fingerprint) ||
      (record.knownTaskId !== null && !exactText(record.knownTaskId))) {
    throw failure("A previous ticket recovery record could not be verified. Do not recreate an uncertain ticket; ask support to reconcile it.", "CLIENT_INTAKE_RECOVERY_INVALID");
  }
  return record;
}

function checkedReceipt(value, record) {
  if (!object(value) || value.requestId !== record.requestId || !["PENDING_SYNC", "COMPLETE"].includes(value.state) ||
      (value.taskId !== null && !exactText(value.taskId)) || (value.state === "COMPLETE" && !value.taskId) ||
      (record.knownTaskId && value.taskId !== record.knownTaskId) ||
      (value.retryable !== undefined && typeof value.retryable !== "boolean") ||
      (value.taskAccepted !== undefined && (typeof value.taskAccepted !== "boolean" ||
        (value.taskAccepted && !value.taskId))) ||
      (value.attachmentRecoveryAvailable !== undefined && typeof value.attachmentRecoveryAvailable !== "boolean")) {
    throw failure("The ticket receipt could not be verified. Keep the original ticket details and check again.", "CLIENT_INTAKE_RECEIPT_INVALID");
  }
  return value;
}

function checkedSuccess(result, receipt, record) {
  const proof = checkedReceipt(result?.intake, record);
  if (result?.success !== true || proof.state !== "COMPLETE" || receipt.state !== "COMPLETE" ||
      proof.taskId !== receipt.taskId || !object(result.task) || result.task.id !== receipt.taskId ||
      result.task.erpTaskId !== receipt.taskId || !["title", "stage", "project", "updatedAt"].every(key => exactText(result.task[key])) ||
      !Number.isSafeInteger(result.attachmentCount) || result.attachmentCount < 0 || !Array.isArray(result.attachmentErrors) ||
      !result.attachmentErrors.every(message => typeof message === "string")) {
    throw failure("Support ticket creation has not been fully confirmed. Keep the original form and check this same request again.", "CLIENT_INTAKE_SUCCESS_INVALID");
  }
  return result;
}

export function createClientIntakeController({
  getContext, request, storage, cryptoProvider = globalThis.crypto,
  newRequestId = () => cryptoProvider.randomUUID(), decodeBase64,
}) {
  let busy = false;
  let completion = null;
  let generation = 0;
  let activeRequest = null;
  const attachmentChecks = new Set();

  const assertCurrent = expected => {
    let current;
    try { current = clientContext(getContext); } catch { /* Generic context-change message below. */ }
    if (!current || expected.generation !== generation || !sameContext(current, expected)) {
      throw failure("Your Client account, company or session changed while the ticket was processing. Return to the original workspace to check its request.", "CLIENT_INTAKE_IDENTITY_CHANGED");
    }
  };
  const requireStorage = () => {
    if (!storage || !["getItem", "setItem", "removeItem", "key"].every(key => typeof storage[key] === "function") ||
        !Number.isSafeInteger(storage.length) || storage.length < 0) {
      throw failure("This browser cannot safely preserve a ticket request. Session storage is required before creating a support ticket.", "CLIENT_INTAKE_STORAGE_UNAVAILABLE");
    }
  };
  const read = key => {
    requireStorage();
    try {
      const raw = storage.getItem(key);
      return raw === null ? null : checkedRecord(raw);
    } catch (error) {
      if (error?.code) throw error;
      throw failure("Ticket recovery storage could not be read. Do not resubmit an uncertain ticket from another browser.", "CLIENT_INTAKE_STORAGE_UNAVAILABLE");
    }
  };
  const otherPendingScope = key => {
    try {
      for (let index = 0; index < storage.length; index += 1) {
        const candidate = storage.key(index);
        if (typeof candidate === "string" && candidate.startsWith(CLIENT_INTAKE_STORAGE_PREFIX) && candidate !== key) return true;
      }
      return false;
    } catch { throw failure("Ticket recovery storage could not be verified.", "CLIENT_INTAKE_STORAGE_UNAVAILABLE"); }
  };
  const write = (key, record) => {
    try {
      storage.setItem(key, JSON.stringify({ requestId: record.requestId, fingerprint: record.fingerprint, knownTaskId: record.knownTaskId }));
      const saved = checkedRecord(storage.getItem(key));
      if (saved.requestId !== record.requestId || saved.fingerprint !== record.fingerprint || saved.knownTaskId !== record.knownTaskId) throw new Error("Recovery readback mismatch");
    } catch {
      throw failure("The ticket request could not be preserved safely in this browser. Its form has been kept; do not create another request.", "CLIENT_INTAKE_STORAGE_UNAVAILABLE");
    }
  };
  const clear = (key, record) => {
    const saved = read(key);
    if (!saved || saved.requestId !== record.requestId || saved.fingerprint !== record.fingerprint ||
        (saved.knownTaskId && record.knownTaskId && saved.knownTaskId !== record.knownTaskId)) {
      throw failure("The ticket recovery record changed. Keep the form and check the original request before submitting again.", "CLIENT_INTAKE_RECOVERY_CHANGED");
    }
    try {
      storage.removeItem(key);
      if (storage.getItem(key) !== null) throw new Error("Recovery removal failed");
    } catch {
      throw failure("The ticket result is confirmed, but browser recovery could not be cleared. Keep the request reference and retry checking its status.", "CLIENT_INTAKE_STORAGE_UNAVAILABLE");
    }
  };
  const remember = (key, record, receipt) => {
    if (receipt.taskId && record.knownTaskId !== receipt.taskId) {
      const saved = read(key);
      if (!saved || saved.requestId !== record.requestId || saved.fingerprint !== record.fingerprint ||
          (saved.knownTaskId && saved.knownTaskId !== receipt.taskId)) {
        throw failure("The ticket recovery record changed. Do not create another request.", "CLIENT_INTAKE_RECOVERY_CHANGED");
      }
      record.knownTaskId = receipt.taskId;
      write(key, record);
    }
  };
  const pending = (record, message = "The ticket is still syncing. Your form has been kept. Submit the unchanged form again to check the same request.") =>
    failure(message + " Reference: " + record.requestId + ".", "CLIENT_INTAKE_PENDING", { requestId: record.requestId, taskId: record.knownTaskId });

  const attachmentKey = key => CLIENT_ATTACHMENT_RECOVERY_PREFIX + key.slice(CLIENT_INTAKE_STORAGE_PREFIX.length);
  const readAttachments = key => {
    requireStorage();
    try {
      const raw = storage.getItem(attachmentKey(key)), references = raw === null ? [] : JSON.parse(raw);
      if (!Array.isArray(references) || references.length > 100 || references.some(reference =>
        !object(reference) || Object.keys(reference).sort().join(",") !== "requestId,taskId" ||
        !uuidPattern.test(reference.requestId || "") || !exactText(reference.taskId)) ||
        new Set(references.map(reference => reference.requestId)).size !== references.length) throw new Error("Invalid attachment references");
      return references;
    } catch { throw failure("Saved attachment checks could not be read. Keep the task and request reference for support.", "CLIENT_ATTACHMENT_RECOVERY_INVALID"); }
  };
  const updateAttachments = (key, reference, available) => {
    const references = readAttachments(key).filter(item => item.requestId !== reference.requestId);
    if (available) references.push({ requestId: reference.requestId, taskId: reference.taskId });
    if (references.length > 100) throw failure("Resolve the saved attachment checks before creating more requests.", "CLIENT_ATTACHMENT_RECOVERY_FULL");
    try {
      const name = attachmentKey(key), raw = JSON.stringify(references);
      if (references.length) storage.setItem(name, raw); else storage.removeItem(name);
      if (storage.getItem(name) !== (references.length ? raw : null)) throw new Error("Attachment reference readback failed");
    } catch { throw failure("The task is created, but its attachment check reference could not be preserved. Keep the task and request reference for support.", "CLIENT_ATTACHMENT_RECOVERY_UNAVAILABLE"); }
  };
  const attachmentContext = async () => {
    const context = { ...clientContext(getContext), generation };
    const key = CLIENT_INTAKE_STORAGE_PREFIX + await sha256(new TextEncoder().encode(scopeTuple(context)), cryptoProvider);
    assertCurrent(context); return { context, key };
  };
  const finish = (key, record, receipt, result, context, matchesPayload) => {
    const verified = checkedSuccess(result, receipt, record);
    remember(key, record, receipt);
    assertCurrent(context);
    if (!matchesPayload) {
      updateAttachments(key, { requestId: record.requestId, taskId: receipt.taskId }, verified.intake.attachmentRecoveryAvailable === true);
      clear(key, record);
      throw failure("Your earlier ticket " + receipt.taskId + " was created. The edited form has not been submitted. Review it and submit again if you want another ticket.",
        "CLIENT_INTAKE_PREVIOUS_COMPLETE", { requestId: record.requestId, taskId: receipt.taskId });
    }
    // Clearing recovery and resetting the existing form are acknowledged in
    // one synchronous caller turn, after checking the same Client context.
    completion = { key, record: { ...record }, context, result: verified };
    return verified;
  };

  return {
    reset() {
      // Forget private in-memory results and obsolete work, but retain durable
      // request references: logout never proves an uncertain ticket was not created.
      generation++;
      activeRequest?.abort();
      activeRequest = null;
      for (const cancellation of attachmentChecks) cancellation.abort();
      attachmentChecks.clear();
      busy = false;
      completion = null;
    },
    acknowledge(result) {
      if (!completion || completion.result !== result) throw failure("The ticket completion could not be verified.", "CLIENT_INTAKE_SUCCESS_INVALID");
      assertCurrent(completion.context);
      updateAttachments(completion.key, { requestId: completion.record.requestId, taskId: result.task.id },
        result.intake.attachmentRecoveryAvailable === true);
      clear(completion.key, completion.record);
      completion = null;
      return result;
    },
    async attachmentRecoveries() {
      const { context, key } = await attachmentContext();
      const references = readAttachments(key); assertCurrent(context); return references;
    },
    async checkAttachments(reference) {
      const { context, key } = await attachmentContext();
      if (!readAttachments(key).some(item => item.requestId === reference?.requestId && item.taskId === reference?.taskId))
        throw failure("This attachment check does not belong to your current Client workspace.", "CLIENT_ATTACHMENT_RECOVERY_SCOPE");
      const cancellation = new AbortController(); attachmentChecks.add(cancellation);
      try {
        const response = await request("/api/support/ticket-intake/" + encodeURIComponent(reference.requestId),
          { method: "GET", signal: cancellation.signal });
        assertCurrent(context);
        const record = { requestId: reference.requestId, knownTaskId: reference.taskId };
        if (response?.status !== 200) throw failure("Attachment status could not be confirmed. Keep this reference and check again.", "CLIENT_ATTACHMENT_RECOVERY_PENDING");
        const receipt = checkedReceipt(response.data, record);
        if (receipt.state !== "COMPLETE") throw pending(record, "The task attachments are still being reconciled. Check this same reference again.");
        const result = checkedSuccess(receipt.result, receipt, record);
        if (typeof receipt.attachmentRecoveryAvailable !== "boolean" ||
            receipt.attachmentRecoveryAvailable !== result.intake.attachmentRecoveryAvailable)
          throw failure("Attachment recovery evidence did not match. Keep this reference and check again.", "CLIENT_ATTACHMENT_RECOVERY_PENDING");
        updateAttachments(key, reference, receipt.attachmentRecoveryAvailable === true);
        assertCurrent(context); return result;
      } finally { attachmentChecks.delete(cancellation); }
    },
    async submit(payload) {
      if (busy) throw failure("A support ticket request is already being processed. Wait for its result.", "CLIENT_INTAKE_BUSY");
      busy = true;
      completion = null;
      const requestGeneration = generation;
      const cancellation = new AbortController();
      activeRequest = cancellation;
      try {
        const context = { ...clientContext(getContext), generation: requestGeneration };
        requireStorage();
        const key = CLIENT_INTAKE_STORAGE_PREFIX + await sha256(new TextEncoder().encode(scopeTuple(context)), cryptoProvider);
        const fingerprint = await fingerprintClientTicket(payload, { cryptoProvider, ...(decodeBase64 ? { decodeBase64 } : {}) });
        assertCurrent(context);
        let record = read(key);
        const alreadyRecorded = Boolean(record);
        if (!record) {
          if (otherPendingScope(key)) throw failure("An earlier ticket from another Client workspace is awaiting confirmation in this tab. Return to that account and company to resolve it before submitting another ticket.",
            "CLIENT_INTAKE_OTHER_WORKSPACE_PENDING");
          const requestId = newRequestId();
          if (typeof requestId !== "string" || !uuidPattern.test(requestId)) throw failure("This browser could not create a secure ticket reference.", "CLIENT_INTAKE_CRYPTO_UNAVAILABLE");
          record = { requestId, fingerprint, knownTaskId: null };
          write(key, record);
        }
        const matchesPayload = record.fingerprint === fingerprint;
        if (alreadyRecorded) {
          let status;
          try {
            assertCurrent(context);
            status = await request("/api/support/ticket-intake/" + encodeURIComponent(record.requestId), { method: "GET", signal: cancellation.signal });
          } catch (error) {
            assertCurrent(context);
            if (error?.status !== 404) throw pending(record, error?.message || "Ticket status is unavailable. Keep the original form and check again.");
            if (record.knownTaskId) throw pending(record, "A task was already reported for this ticket, but its receipt is unavailable. Do not recreate it; ask support to reconcile the existing request.");
            if (!matchesPayload) throw pending(record, "The original request was not found, but its details have changed. Restore the original fields and attachments to retry the same reference.");
            // A 404 permits only the identical original key and payload; it
            // never proves that a new key would be safe after a lost response.
            status = null;
          }
          if (status) {
            if (status.status !== 200) throw pending(record, "The ticket status response could not be verified. Keep the original form and check again.");
            const receipt = checkedReceipt(status.data, record);
            remember(key, record, receipt);
            assertCurrent(context);
            if (receipt.state === "COMPLETE") return finish(key, record, receipt, receipt.result, context, matchesPayload);
            if (!matchesPayload && receipt.taskAccepted === true) {
              // The server verified the original ERP Task and atomic Client
              // mapping. Keep attachment recovery independently, then release
              // only the earlier request key; never send this edited form yet.
              updateAttachments(key, { requestId: record.requestId, taskId: receipt.taskId }, true);
              clear(key, record);
              throw failure("Earlier ticket " + receipt.taskId + " is already created in ERPNext. Its attachments are pending separately. Your new form has been kept. Press Submit again to create the new ticket.",
                "CLIENT_INTAKE_PREVIOUS_ACCEPTED", { requestId: record.requestId, taskId: receipt.taskId });
            }
            if (!matchesPayload) throw pending(record, "An earlier ticket is still syncing. Restore the original subject, details, project, priority and attachments before retrying.");
            if (receipt.retryable !== true) throw pending(record);
            // The current Submit click is an explicit retry. The server alone
            // authorizes resuming this same durable request through retryable.
          }
        }
        if (!matchesPayload) throw pending(record, "The unresolved ticket details have changed. Restore the original form and attachments before retrying.");
        assertCurrent(context);
        let response;
        try {
          response = await request("/api/support/tickets", { method: "POST", payload: { ...payload, requestId: record.requestId }, signal: cancellation.signal });
        } catch (error) {
          let receipt = null;
          if (error?.intake) {
            receipt = checkedReceipt(error.intake, record);
            remember(key, record, receipt);
          }
          assertCurrent(context);
          if (error?.intakeRecorded === false && !record.knownTaskId && !receipt) {
            // This explicit server proof is narrower than an unknown-status
            // 404: the request was rejected before any durable/native intent.
            clear(key, record);
            throw error;
          }
          throw pending(record, error?.message || "Ticket creation has not been confirmed. Keep the original form and check the same request again.");
        }
        const receipt = checkedReceipt(response?.data?.intake, record);
        remember(key, record, receipt);
        assertCurrent(context);
        if (response.status !== 201) throw pending(record, "Support ticket creation has not been confirmed with the required response. Your form has been kept.");
        return finish(key, record, receipt, response.data, context, true);
      } finally {
        if (generation === requestGeneration) { busy = false; activeRequest = null; }
      }
    },
  };
}
