import {
  SUPPORT_ASSIGNMENT_APIS,
  supportAssignmentContractAllowsScope,
  validSupportAssignmentContract,
} from "./support-assignment-config.js";

const failure = (message, code, status = 409) => Object.assign(new Error(message), { code, status });
const identifier = (value, label) => {
  if (typeof value !== "string" || value.length === 0 || value.length > 180 ||
      value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw failure("An exact " + label + " is required.", "SUPPORT_ASSIGNMENT_IDENTITY_INVALID", 422);
  }
  return value;
};
const freeze = value => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
const descriptionText = value => {
  const description = value === undefined ? "Support verified assignment" : value;
  if (typeof description !== "string" || !description || description !== description.trim() ||
      description.length > 1000 || /[\u0000-\u001f\u007f<>]/u.test(description)) {
    throw failure("Assignment description must be bounded plain text.",
      "SUPPORT_ASSIGNMENT_DESCRIPTION_INVALID", 422);
  }
  return description;
};

function assignmentRows(value, taskId) {
  if (!Array.isArray(value) || value.length > 10000) {
    throw failure("Complete native assignment rows are required.",
      "SUPPORT_ASSIGNMENT_READBACK_INVALID", 503);
  }
  const names = new Set(), users = new Set();
  return value.map(row => {
    const name = identifier(row?.name, "native ToDo ID");
    const allocatedTo = identifier(row?.allocated_to, "native assignee");
    if (row.reference_type !== "Task" || row.reference_name !== taskId || row.status !== "Open" ||
        names.has(name) || users.has(allocatedTo)) {
      throw failure("Native assignments have duplicate or conflicting ToDo, Task, user or status evidence.",
        "SUPPORT_ASSIGNMENT_READBACK_CONFLICT");
    }
    names.add(name);
    users.add(allocatedTo);
    return Object.freeze({ name, reference_type: "Task", reference_name: taskId,
      allocated_to: allocatedTo, status: "Open" });
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

function currentAssignments(input, { erpSite, taskId, projectId, actorUserId }) {
  const proof = input.nativeReadback;
  if (proof?.verified !== true || proof.complete !== true ||
      proof.erpSite !== erpSite || proof.taskId !== taskId) {
    throw failure("A fresh, complete native readback for this exact site and Task is required.",
      "SUPPORT_ASSIGNMENT_READBACK_INVALID", 503);
  }
  // The service owns authorization and native readback. If it also supplies its
  // verified Project/actor scope, it must agree exactly with this prepared request.
  if (proof.nativeScope && (proof.nativeScope.actorUserId !== actorUserId ||
      proof.nativeScope.taskId !== taskId || proof.nativeScope.projectId !== projectId)) {
    throw failure("Native readback authority does not match this actor and Project.",
      "SUPPORT_ASSIGNMENT_READBACK_SCOPE_MISMATCH", 403);
  }
  const current = assignmentRows(proof.assignments, taskId);
  const expected = assignmentRows(input.expectedNativeAssignments, taskId);
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw failure("Native assignment changed before preparation; reconcile the existing durable command.",
      "SUPPORT_ASSIGNMENT_CHANGED");
  }
  return current;
}

function checkedPrincipal(proof, erpSite) {
  if (proof?.verified !== true || proof.enabled !== true || proof.erpSite !== erpSite) {
    throw failure("The current enabled native API principal must be verified by the server.",
      "SUPPORT_ASSIGNMENT_PRINCIPAL_UNVERIFIED", 503);
  }
  return identifier(proof.erpUser, "native API principal");
}

/** PURE preparation, never a network client or an independent assignment writer.
 *
 * Only the server may supply nativePrincipal/nativeReadback/exactToDo: obtain
 * these through the authenticated native API and fresh authorization, never from
 * a browser/message payload. The native API principal is the identity returned by
 * get_logged_user plus an enabled User readback; the actor is separately retained
 * by the existing durable workflow. They must not be substituted for each other.
 *
 * The caller keeps its existing lease, dispatch marker, trusted mutation
 * provenance, final dispatch admission and exact post-write readback. This module
 * never interprets HTTP success as assignment success and never retries an
 * uncertain write. A remote external writer can still race a local read; unchanged
 * snapshots and the durable workflow's final readback remain mandatory.
 */
export function prepareSupportNativeAssignmentRequest(input = {}) {
  const {
    contract, erpSite, environment = "DEV", operation,
    actorUserId: rawActor, projectId: rawProject, taskId: rawTask,
    assigneeUserId: rawAssignee, now = Date.now(),
  } = input;
  if (!["ASSIGN_ADD", "ASSIGN_REMOVE"].includes(operation)) {
    throw failure("Unsupported native assignment operation.", "SUPPORT_ASSIGNMENT_OPERATION_INVALID", 422);
  }
  if (!validSupportAssignmentContract(contract, erpSite, now, environment)) {
    throw failure("An unexpired, reviewed assignment and notification contract for this environment is required.",
      "SUPPORT_ASSIGNMENT_CONTRACT_UNVERIFIED", 503);
  }
  const actorUserId = identifier(rawActor, "authenticated actor");
  const projectId = identifier(rawProject, "ERP Project ID");
  const taskId = identifier(rawTask, "ERP Task ID");
  const assigneeUserId = identifier(rawAssignee, "target ERP assignee");
  const apiPrincipalUserId = checkedPrincipal(input.nativePrincipal, erpSite);
  const allowed = user => supportAssignmentContractAllowsScope(contract, {
    erpSite, environment, actorUserId, projectId, assigneeUserId: user, apiPrincipalUserId,
  }, now);
  if (!allowed(assigneeUserId)) {
    throw failure("The exact actor, recipient, Project or native API principal is outside the reviewed scope.",
      "SUPPORT_ASSIGNMENT_SCOPE_DENIED", 403);
  }
  const current = currentAssignments(input, { erpSite, taskId, projectId, actorUserId });
  const direct = contract.assignmentApi === SUPPORT_ASSIGNMENT_APIS.TODO;
  const metadata = { operation, assignmentApi: contract.assignmentApi, erpSite, projectId, taskId,
    actorUserId, apiPrincipalUserId, requiresNativeReadback: true, automaticRetryAllowed: false };

  if (operation === "ASSIGN_ADD") {
    const existing = current.filter(row => row.allocated_to === assigneeUserId);
    if (existing.length) {
      throw Object.assign(failure("An Open assignment already exists; reconcile it without another native POST.",
        "SUPPORT_ASSIGNMENT_ALREADY_PRESENT"), { matchedToDoId: existing[0].name });
    }
    const description = descriptionText(input.description);
    const body = direct ? {
      reference_type: "Task", reference_name: taskId, allocated_to: assigneeUserId,
      assigned_by: apiPrincipalUserId, status: "Open", description,
    } : {
      args: { doctype: "Task", name: taskId, assign_to: [assigneeUserId], notify: 0, description },
    };
    return freeze({ ...metadata, targetUserId: assigneeUserId, method: "POST",
      path: direct ? "/api/resource/ToDo" : "/api/method/frappe.desk.form.assign_to.add",
      body, matchedToDoId: null });
  }

  const previousAssigneeUserId = identifier(input.previousAssigneeUserId, "previous ERP assignee");
  if (previousAssigneeUserId === assigneeUserId || !allowed(previousAssigneeUserId)) {
    throw failure("Reassignment must retain an authorized new recipient and target an exact previous assignee.",
      "SUPPORT_ASSIGNMENT_REMOVE_SCOPE_DENIED", 403);
  }
  if (!Array.isArray(input.toDoIds) || input.toDoIds.length !== 1) {
    throw failure("Exactly one reviewed Open native ToDo ID may be cancelled by this operation.",
      "SUPPORT_ASSIGNMENT_CANCEL_TARGET_AMBIGUOUS");
  }
  const matchedToDoId = identifier(input.toDoIds[0], "ToDo cancellation ID");
  const matches = current.filter(row => row.allocated_to === previousAssigneeUserId);
  if (matches.length !== 1 || matches[0].name !== matchedToDoId ||
      !current.some(row => row.allocated_to === assigneeUserId) ||
      current.some(row => ![previousAssigneeUserId, assigneeUserId].includes(row.allocated_to))) {
    throw failure("The exact previous ToDo and the retained new assignment must both be verified before cancellation.",
      "SUPPORT_ASSIGNMENT_CANCEL_TARGET_CHANGED");
  }
  if (direct) {
    const exact = input.exactToDo;
    if (!exact || exact.name !== matchedToDoId || exact.reference_type !== "Task" ||
        exact.reference_name !== taskId || exact.allocated_to !== previousAssigneeUserId ||
        exact.status !== "Open") {
      throw failure("Fresh exact-ToDo readback must match the cancellation ID, Task, user and Open status.",
        "SUPPORT_ASSIGNMENT_CANCEL_READBACK_INVALID");
    }
    // Retain the historic ToDo and its allocation/assigned_by/reference fields.
    // No DELETE or broad user/task cancellation endpoint exists on this route.
    return freeze({ ...metadata, targetUserId: previousAssigneeUserId, method: "PUT",
      path: "/api/resource/ToDo/" + encodeURIComponent(matchedToDoId),
      body: { status: "Cancelled" }, matchedToDoId });
  }
  // Legacy compatibility is allowed only after the same exact single-ToDo
  // snapshot check. Its installed native behavior must be covered by the review.
  return freeze({ ...metadata, targetUserId: previousAssigneeUserId, method: "POST",
    path: "/api/method/frappe.desk.form.assign_to.remove",
    body: { doctype: "Task", name: taskId, assign_to: previousAssigneeUserId }, matchedToDoId });
}
