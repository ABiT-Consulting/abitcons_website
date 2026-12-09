import { isVerifiedDevPulseLegacyReadProof } from "./support-devpulse-legacy-read.js";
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
/** Read authority is native identity or a branded, exact read-only original DevPulse provenance proof. */
export function supportReadTimesheetOwner(doc, { users, employees, identityPolicy, erpSite }) {
  if (!doc || !exact(doc.company)) fail("Native Timesheet Company is unavailable.");
  const nativeUser = nullable(doc.user), employee = nullable(doc.employee);
  if (nativeUser !== null && !exact(nativeUser) || employee !== null && !exact(employee)) fail("Native Timesheet owner fields are malformed.");
  if (nativeUser === null && employee === null && identityPolicy &&
      isVerifiedDevPulseLegacyReadProof(doc.legacyOwnership, doc, {erpSite, users})) {
    const proof=doc.legacyOwnership;
    if (!exact(proof.user) || !users.includes(proof.user) || proof.company !== doc.company) {
      fail("Original DevPulse read-only ownership proof is outside the authorized scope.");
    }
    return {user:proof.user,company:doc.company,employee:null,mode:"DEVPULSE_LEDGER_LEGACY"};
  }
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
  nullable(row.user) === null && nullable(row.employee) === null ? [
    row.legacyOwnership?.user, row.legacyOwnership?.sourceId, row.legacyOwnership?.revision,
    row.legacyOwnership?.nativeFingerprint,
  ] : null,
]);
export function verifySupportLegacyReadStability(metadata, document, owner) {
  if (owner.mode !== "DEVPULSE_LEDGER_LEGACY") return;
  const before=metadata?.legacyOwnership,after=document?.legacyOwnership;
  if (!before || !after || before.user !== after.user || before.company !== after.company ||
      before.sourceId !== after.sourceId || before.revision !== after.revision ||
      before.nativeFingerprint !== after.nativeFingerprint) {
    fail("Original DevPulse provenance or native record changed during the read.");
  }
}
export function supportLegacyChronologyDiagnostic(proofs, nativeTimeZone) {
  if (!proofs.length) return null;
  const validZone = zone => {
    try { return exact(zone) && Boolean(new Intl.DateTimeFormat("en",{timeZone:zone})); }
    catch { return false; }
  };
  if (!validZone(nativeTimeZone) || proofs.some(proof=>!validZone(proof.sourceTimeZone))) {
    fail("Verified legacy source/native chronology metadata is unavailable.");
  }
  return {sourceTimeZones:[...new Set(proofs.map(proof=>proof.sourceTimeZone))].sort(),nativeTimeZone,
    sourceNativeZoneDifferenceDocuments:proofs.filter(proof=>proof.sourceTimeZone!==nativeTimeZone).length,
    timestampInterpretation:"CURRENT_VERIFIED_NATIVE_SCHEMA"};
}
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
