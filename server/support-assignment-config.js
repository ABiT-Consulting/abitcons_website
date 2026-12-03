import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

export const SUPPORT_ASSIGNMENT_APIS = Object.freeze({
  LEGACY: "frappe.desk.form.assign_to",
  TODO: "frappe.resource.ToDo",
});

const identifier = value => typeof value === "string" && value === value.trim() && value.length > 0 &&
  value.length <= 180 && !/[\u0000-\u001f\u007f]/u.test(value);
const identifiers = value => Array.isArray(value) && value.length > 0 && value.length <= 10000 &&
  value.every(identifier) && new Set(value).size === value.length;
const canonicalSite = value => {
  try {
    const url = new URL(value);
    return typeof value === "string" && ["https:", "http:"].includes(url.protocol) &&
      !url.username && !url.password && !url.search && !url.hash &&
      !/%2f|%5c/i.test(url.pathname) && value === url.origin + url.pathname.replace(/\/+$/, "");
  } catch { return false; }
};
const freeze = value => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};

/** A private reference to an installed, reviewed assignment/notification contract.
 * The expectation belongs to the server runtime, never to the document itself.
 * An absent/invalid contract keeps writes closed; no suppression is inferred from
 * notify:0, an API name, a successful build, or the existence of credentials.
 */
export function readSupportAssignmentContract(path = process.env.SUPPORT_ASSIGNMENT_CONTRACT_FILE || "",
  { expectedEnvironment = "DEV" } = {}) {
  if (!path) return null;
  try {
    if (!isAbsolute(path)) return null;
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 || info.size > 65536) return null;
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (!validSupportAssignmentContract(value, value.erpSite, Date.now(), expectedEnvironment)) return null;
    return freeze(value);
  } catch { return null; }
}

const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function reviewedNotificationPolicy(value, expectedEnvironment) {
  // Existing DEV and legacy reviews retain their exact suppression requirement.
  if (value.nativeNotificationPolicy === undefined) return value.nativeNotificationsSuppressed === true;
  const policy = value.nativeNotificationPolicy;
  // Production can preserve installed native hooks, user preferences and normal
  // business notifications without making a false blanket suppression claim.
  // This private review does not authorize real-recipient test messages or enable
  // the separately configured Support messaging worker.
  return expectedEnvironment === "PRODUCTION" && value.version === 2 &&
    value.nativeNotificationsSuppressed === false && policy && typeof policy === "object" && !Array.isArray(policy) &&
    policy.mode === "PRESERVE_NATIVE_DEFAULTS" && policy.installedHooksReviewed === true &&
    digest(policy.installedHooksEvidenceSha256) && identifier(policy.authorizationReference) &&
    policy.normalBusinessNotificationsAuthorized === true;
}

/** Version 1 preserves the existing DEV assign_to contract only.
 * Version 2 adds explicit actor/recipient/API-principal scope and the reviewed
 * native ToDo route. PRODUCTION always requires version 2 plus an explicit
 * PRODUCTION expectation; a DEV contract can never satisfy that expectation.
 *
 * V2 common fields: approvedProjectIds, approvedActorUserIds,
 * approvedAssigneeUserIds, apiPrincipalUserId, and the existing review/site/
 * expiry/verified/nativeNotificationsSuppressed fields. An explicit production
 * nativeNotificationPolicy may instead preserve reviewed native defaults; its
 * installed-hook evidence hash and owner authorization reference are mandatory,
 * and nativeNotificationsSuppressed must be false. DEV never accepts this mode.
 * The direct ToDo route additionally requires nativeToDoWritesReviewed and
 * nativeTaskAssignmentSyncReviewed to be true based on installed evidence.
 * These declarations do not themselves perform any installed native acceptance.
 */
export function validSupportAssignmentContract(value, erpSite, now = Date.now(), expectedEnvironment = "DEV") {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !["DEV", "PRODUCTION"].includes(expectedEnvironment) ||
      value.environment !== expectedEnvironment || !canonicalSite(erpSite) || value.erpSite !== erpSite ||
      value.verified !== true || !reviewedNotificationPolicy(value, expectedEnvironment) ||
      !identifier(value.reviewId) || !identifier(value.reviewedBy) ||
      !Number.isFinite(now) || !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= now) {
    return false;
  }
  if (value.version === 1) {
    if (expectedEnvironment !== "DEV" || value.assignmentApi !== SUPPORT_ASSIGNMENT_APIS.LEGACY ||
        !identifiers(value.approvedDevProjectIds) || value.approvedProjectIds !== undefined) return false;
    // Existing v1 authorization remains enforced by the authenticated service and
    // final DEV mutation policy. Optional tighter scopes may not be silently ignored.
    return (value.approvedActorUserIds === undefined || identifiers(value.approvedActorUserIds)) &&
      (value.approvedAssigneeUserIds === undefined || identifiers(value.approvedAssigneeUserIds)) &&
      (value.apiPrincipalUserId === undefined || identifier(value.apiPrincipalUserId));
  }
  if (value.version !== 2 || value.approvedDevProjectIds !== undefined ||
      !Object.values(SUPPORT_ASSIGNMENT_APIS).includes(value.assignmentApi) ||
      !identifiers(value.approvedProjectIds) || !identifiers(value.approvedActorUserIds) ||
      !identifiers(value.approvedAssigneeUserIds) || !identifier(value.apiPrincipalUserId)) return false;
  return value.assignmentApi !== SUPPORT_ASSIGNMENT_APIS.TODO ||
    value.nativeToDoWritesReviewed === true && value.nativeTaskAssignmentSyncReviewed === true;
}

/** No environment inference or new authority: callers validate the contract first. */
export function supportAssignmentProjectIds(contract) {
  const ids = contract?.version === 1 ? contract.approvedDevProjectIds :
    contract?.version === 2 ? contract.approvedProjectIds : null;
  return Object.freeze(identifiers(ids) ? [...ids] : []);
}

export function supportAssignmentContractAllowsScope(contract, {
  erpSite, environment = "DEV", projectId, actorUserId, assigneeUserId, apiPrincipalUserId,
} = {}, now = Date.now()) {
  return validSupportAssignmentContract(contract, erpSite, now, environment) &&
    [projectId, actorUserId, assigneeUserId, apiPrincipalUserId].every(identifier) &&
    supportAssignmentProjectIds(contract).includes(projectId) &&
    (contract.approvedActorUserIds === undefined || contract.approvedActorUserIds.includes(actorUserId)) &&
    (contract.approvedAssigneeUserIds === undefined || contract.approvedAssigneeUserIds.includes(assigneeUserId)) &&
    (contract.apiPrincipalUserId === undefined || contract.apiPrincipalUserId === apiPrincipalUserId);
}
