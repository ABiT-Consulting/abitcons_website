import { mapSupportReads } from "./support-read-concurrency.js";
import {supportReadIdentityPolicy,supportTimeEmployeeMap,supportReadTimesheetOwner,
  supportNativeTimeRowFingerprint,supportEmployeeFingerprint,supportOwnershipCoverageOptions,
  verifySupportOwnershipCoverage,verifySupportLegacyReadStability,
  supportLegacyChronologyDiagnostic} from "./support-time-read-identity.js";
const fail = (message, status = 503) => { throw Object.assign(new Error(message), { status,complete:false }); };
const docstatus = value => (typeof value === "number" || typeof value === "string" && value.trim() !== "") ? Number(value) : NaN;
const exact = value => typeof value === "string" && value && value === value.trim() && value.length <= 180 &&
  !/[\u0000-\u001f\u007f]/u.test(value);
const emptyLink=value=>value===undefined||value===null||value===""?null:value;

/** Complete native User + legacy Employee union; never Task-wide or creator-owned totals. */
export function createSupportOwnTimeReader({ erpSite, providers, pageSize = 100, maxPages = 200 } = {}) {
  if (typeof erpSite !== "string" || !["authorize", "listTimesheetsPage", "readTimesheet"].every(name =>
    typeof providers?.[name] === "function") || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000 ||
    !Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 1000) throw new Error("Invalid native own-time reader configuration.");
  const identityOf = (proof, scope, status = 503) => {
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser) {
      fail("Exact native User attribution is unavailable.",status);
    }
    const rows=Array.isArray(proof.employees)?proof.employees:proof.employee?[proof.employee]:[];
    const employees=supportTimeEmployeeMap(rows,[scope.erpUser]),policy=supportReadIdentityPolicy(proof.nativeSchema,erpSite);
    if (!policy&&!employees.size) fail("Exact complete native Employee attribution is unavailable.",status);
    return {employees,policy,schema:proof.nativeSchema};
  };
  const fingerprint=identity=>JSON.stringify([supportEmployeeFingerprint(identity.employees),identity.policy,
    identity.schema?.revision||null,identity.schema?.timeZone||null]);
  const read = async scope => {
    if (scope?.erpSite !== erpSite || !exact(scope.erpUser) || !Array.isArray(scope.taskIds) ||
        scope.taskIds.length > 10000 || scope.taskIds.some(id => !exact(id)) ||
        new Set(scope.taskIds).size !== scope.taskIds.length) fail("Invalid own-time identity or Task scope.",401);
    const identity=identityOf(await providers.authorize(scope),scope);
    const coverageOptions=supportOwnershipCoverageOptions({userIds:[scope.erpUser],taskIds:scope.taskIds});
    const coverage=await verifySupportOwnershipCoverage(providers,scope,coverageOptions,identity.policy);
    const legacyReadEnabled=Boolean(identity.policy && providers.legacyReadEnabled===true);
    const queries=[...(identity.policy?[{user:scope.erpUser}]:[]),
      ...[...identity.employees.keys()].sort().map(employee=>({employee})),
      ...(legacyReadEnabled?[{legacyUser:scope.erpUser}]:[])];
    const records=new Map();
    for (const query of queries) {
      let finished=false,total=null; const seen=new Set();
      for(let page=0;page<maxPages;page++) {
        const result=await providers.listTimesheetsPage(scope,{...query,offset:page*pageSize,limit:pageSize,
          ...(query.legacyUser?{taskIds:coverageOptions.taskIds,projectIds:coverageOptions.projectIds}:{}),
          docstatuses:[0,1],orderBy:"name asc"});
        if(!Array.isArray(result?.rows)||result.rows.length>pageSize) fail("Native own-time page is incomplete.");
        if(result.total!=null) {
          if(!Number.isSafeInteger(result.total)||result.total<0||total!==null&&total!==result.total) {
            fail("Native own-time pagination changed during the read.");
          }
          total=result.total;
        }
        for(const row of result.rows) {
          if(!exact(row?.name)||seen.has(row.name)||query.user&&row.user!==query.user||
              query.employee&&row.employee!==query.employee||![0,1].includes(docstatus(row.docstatus))) {
            fail("Native own-time page returned inconsistent identity or duplicate records.");
          }
          const owner=supportReadTimesheetOwner(row,{users:[scope.erpUser],employees:identity.employees,
            identityPolicy:identity.policy,erpSite});
          if(query.legacyUser&&owner.mode!=="DEVPULSE_LEDGER_LEGACY") {
            fail("Legacy own-time query returned an unverified provenance record.");
          }
          seen.add(row.name);
          const previous=records.get(row.name);
          if(previous&&supportNativeTimeRowFingerprint(previous)!==supportNativeTimeRowFingerprint(row)) {
            fail("Native own-time User/Employee query paths disagree.");
          }
          if(!previous) records.set(row.name,{...row});
        }
        if(result.rows.length<pageSize){finished=true;break;}
      }
      if(!finished||total!==null&&seen.size!==total) fail("Native own-time pagination is incomplete.");
    }
    const values=new Map(scope.taskIds.map(id=>[id,0]));
    const legacyChronologyProofs=[];
    let drafts=0,submitted=0,cancelledDuringRead=0,verifiedLegacyDocuments=0;
    const ordered = [...records.values()];
    const documents = typeof providers.readTimesheets === "function"
      ? await providers.readTimesheets(scope, ordered.map(row => row.name))
      : await mapSupportReads(ordered, row => providers.readTimesheet(scope, row.name));
    if (!Array.isArray(documents) || documents.length !== ordered.length) fail("Native own-time batch is incomplete.");
    for (let index = 0; index < ordered.length; index++) {
      const row = ordered[index], doc = documents[index];
      if(doc?.name!==row.name||emptyLink(doc.employee)!==emptyLink(row.employee)||emptyLink(doc.user)!==emptyLink(row.user)||
          doc.company!==row.company||![0,1,2].includes(docstatus(doc.docstatus))||!Array.isArray(doc.time_logs)) {
        fail("Native own-time record could not be verified.");
      }
      const owner=supportReadTimesheetOwner(doc,{users:[scope.erpUser],employees:identity.employees,
        identityPolicy:identity.policy,erpSite});
      verifySupportLegacyReadStability(row,doc,owner);
      if(owner.mode==="DEVPULSE_LEDGER_LEGACY"){verifiedLegacyDocuments++;legacyChronologyProofs.push(doc.legacyOwnership);}
      if(docstatus(doc.docstatus)===2){cancelledDuringRead++;continue;}
      if(docstatus(doc.docstatus)===0)drafts++;else submitted++;
      const childIds=new Set();
      for(const line of doc.time_logs) {
        if(line.name) {
          if(!exact(line.name)||childIds.has(line.name))fail("Native own-time detail is duplicated.");
          childIds.add(line.name);
        }
        if(!values.has(line.task))continue;
        const hours=typeof line.hours==="number"||typeof line.hours==="string"&&line.hours.trim()!==""?Number(line.hours):NaN;
        if(!Number.isFinite(hours)||hours<0)fail("Native own-time detail has invalid hours.");
        values.set(line.task,values.get(line.task)+hours*3600);
      }
    }
    const final=identityOf(await providers.authorize(scope),scope,403);
    if(fingerprint(final)!==fingerprint(identity))fail("Native own-time ownership mapping changed during the read.",403);
    const finalCoverage=await verifySupportOwnershipCoverage(providers,scope,coverageOptions,final.policy);
    if(JSON.stringify(finalCoverage)!==JSON.stringify(coverage))fail("Native own-time legacy coverage changed during the read.");
    const legacyChronology=supportLegacyChronologyDiagnostic(legacyChronologyProofs,identity.schema?.timeZone);
    return {erpSite,erpUser:scope.erpUser,complete:true,
      entries:[...values].map(([erpTaskId,seconds])=>({erpTaskId,seconds})),
      native:{documents:records.size,drafts,submitted,cancelledDuringRead,
        ...(identity.policy?{ownership:verifiedLegacyDocuments?
          "CANONICAL_USER_VERIFIED_EMPLOYEE_AND_READ_ONLY_DEVPULSE_LEGACY":"CANONICAL_USER_AND_VERIFIED_EMPLOYEE",
          verifiedLegacyDocuments,coverage,...(legacyChronology?{legacyChronology}:{})}: {})}};
  };
  return async suppliedScope => {
    // New per-invocation identity: concurrent calls cannot share native snapshots.
    const scope = { ...suppliedScope };
    try {
      providers.beginReadContext?.(scope);
      return await read(scope);
    } finally {
      providers.releaseReadContext?.(scope);
    }
  };
}
