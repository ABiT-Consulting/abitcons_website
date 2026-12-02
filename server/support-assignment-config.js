import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

// A private reference to a reviewed installed DEV assignment/notification
// contract. Merely setting a write flag must not send unapproved notifications.
export function readSupportAssignmentContract(path = process.env.SUPPORT_ASSIGNMENT_CONTRACT_FILE || "") {
  if (!path) return null;
  try {
    if (!isAbsolute(path)) return null;
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 || info.size > 65536) return null;
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (!validSupportAssignmentContract(value, value.erpSite)) return null;
    return Object.freeze({ ...value, approvedDevProjectIds: Object.freeze([...value.approvedDevProjectIds]) });
  } catch { return null; }
}
export function validSupportAssignmentContract(value, erpSite, now = Date.now()) {
  const id = text => typeof text === "string" && text === text.trim() && text.length > 0 &&
    text.length <= 180 && !/[\u0000-\u001f\u007f]/.test(text);
  return Boolean(value && value.version === 1 && value.environment === "DEV" && value.erpSite === erpSite &&
    value.verified === true && value.nativeNotificationsSuppressed === true &&
    value.assignmentApi === "frappe.desk.form.assign_to" && id(value.reviewId) && id(value.reviewedBy) &&
    Number.isFinite(Date.parse(value.expiresAt)) && Date.parse(value.expiresAt) > now &&
    Array.isArray(value.approvedDevProjectIds) && value.approvedDevProjectIds.length > 0 &&
    value.approvedDevProjectIds.every(id) &&
    new Set(value.approvedDevProjectIds).size === value.approvedDevProjectIds.length);
}
