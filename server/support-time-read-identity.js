import { normalizeSupportTimeIdentityPolicy, matchesSupportTimesheetOwner } from "./support-time-identity.js";

const exact = value => typeof value === "string" && value.length > 0 && value === value.trim() && value.length <= 180 &&
  !/[\u0000-\u001f\u007f]/u.test(value);
const fail = message => { throw Object.assign(new Error(message), {status:503,complete:false,code:"TIME_OWNERSHIP_INCOMPLETE"}); };
const nullable = value => value === undefined || value === null || value === "" ? null : value;

export function supportReadIdentityPolicy(schema, erpSite) {
  if (schema?.identity === undefined || schema?.identity === null) return null;
  if (schema.verified !== true || schema.reviewed !== true || schema.erpSite !== erpSite || !exact(schema.revision)) {
    fail("Reviewed native time ownership schema is unavailable.");
  }
  return normalizeSupportTimeIdentityPolicy(schema.identity);
}
export function supportTimeEmployeeMap(rows, users) {
  if (!Array.isArray(rows)) fail("Complete native Employee mappings are unavailable.");
  const map = new Map();
  for (const row of rows) {
    if (!exact(row?.name) || !users.includes(row.user_id) || !exact(row.company) || map.has(row.name)) {
      fail("Native Employee identity is inconsistent or duplicated.");
    }
    map.set(row.name, row);
  }
  return map;
}
/** Source authority is a native User link or exact verified Employee link, never owner/text/assignment. */
export function supportReadTimesheetOwner(doc, { users, employees, identityPolicy }) {
  if (!doc || !exact(doc.company)) fail("Native Timesheet Company is unavailable.");
  const nativeUser = nullable(doc.user), employee = nullable(doc.employee);
  if (nativeUser !== null && !exact(nativeUser) || employee !== null && !exact(employee)) fail("Native Timesheet owner fields are malformed.");
  const mapped = employee === null ? null : employees.get(employee);
  if (employee !== null && (!mapped || mapped.company !== doc.company)) fail("Native Timesheet Employee/Company is outside the verified scope.");
  if (nativeUser !== null && (!users.includes(nativeUser) || mapped && mapped.user_id !== nativeUser)) {
    fail("Native Timesheet User conflicts with its authorized Employee identity.");
  }
  const user = nativeUser || mapped?.user_id;
  if (!user || !users.includes(user) || !identityPolicy && !mapped ||
      identityPolicy?.employeeRequired === true && !mapped) fail("Native Timesheet ownership cannot be established.");
  if (!matchesSupportTimesheetOwner(doc, {user, company:doc.company, employee,
    identityPolicy, allowLegacyEmployee:Boolean(mapped)})) fail("Native Timesheet ownership readback failed.");
  return {user,company:doc.company,employee,mode:nativeUser ? "USER" : "EMPLOYEE_LEGACY"};
}
export const supportNativeTimeRowFingerprint = row => JSON.stringify([
  row.name, nullable(row.user), nullable(row.employee), row.company, Number(row.docstatus),
]);
export const supportEmployeeFingerprint = map => JSON.stringify([...map.values()].sort((a,b)=>a.name.localeCompare(b.name))
  .map(row=>[row.name,row.user_id,row.company]));

export function supportOwnershipCoverageOptions({userIds,taskIds=[],projectIds=[],fromNativeDate=null,toNativeDate=null}) {
  return {userIds:[...userIds].sort(),taskIds:[...taskIds].sort(),projectIds:[...projectIds].sort(),fromNativeDate,toNativeDate};
}
export async function verifySupportOwnershipCoverage(providers, scope, options, identityPolicy) {
  if (!identityPolicy) return null;
  if (typeof providers.readOwnershipCoverage !== "function") {
    fail("Unattributed legacy time coverage is unavailable. Choose a reviewed DEV Task/Project scope.");
  }
  const proof = await providers.readOwnershipCoverage(scope, options);
  const expectedScope={taskIds:options.taskIds,projectIds:options.projectIds,
    fromNativeDate:options.fromNativeDate,toNativeDate:options.toNativeDate};
  const actualScope={taskIds:proof?.scope?.taskIds,projectIds:proof?.scope?.projectIds,
    fromNativeDate:proof?.scope?.fromNativeDate,toNativeDate:proof?.scope?.toNativeDate};
  if (proof?.verified !== true || proof.complete !== true || proof.erpSite !== scope.erpSite ||
      JSON.stringify(proof.userIds) !== JSON.stringify(options.userIds) ||
      JSON.stringify(actualScope) !== JSON.stringify(expectedScope) || proof.unattributedCount !== 0 || !exact(proof.revision)) {
    fail("Native legacy ownership is incomplete for this scope; no verified zero or global total can be claimed.");
  }
  return {revision:proof.revision,scope:expectedScope,userIds:options.userIds,unattributedCount:0};
}
