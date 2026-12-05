import { mapSupportReads } from "./support-read-concurrency.js";
import { createHash } from "node:crypto";
import { teamTimePeriod, verifiedLineSeconds } from "./vendor/devpulse/team-time-report.mjs";
import { formatNativeDateTime, parseNativeDateTime } from "./support-native-time.js";
import { renderSupportReportPdf } from "./support-report-pdf.js";
import {supportReadIdentityPolicy,supportTimeEmployeeMap,supportReadTimesheetOwner,
  supportNativeTimeRowFingerprint,supportEmployeeFingerprint,supportOwnershipCoverageOptions,
  verifySupportOwnershipCoverage,verifySupportLegacyReadStability,
  supportLegacyChronologyDiagnostic} from "./support-time-read-identity.js";

const fail = (message, status = 503, code = "REPORT_INCOMPLETE") => {
  throw Object.assign(new Error(message), { status, code, complete: false });
};
const exact = value => typeof value === "string" && value && value === value.trim() && value.length <= 180 &&
  !/[\u0000-\u001f\u007f]/u.test(value);
const num = value => typeof value === "number" || typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
const states = ["DRAFT", "SUBMITTED", "PENDING", "NEEDS_REVIEW"];
const categories = new Set(["WEB", "WINDOWS_EXE", "ANDROID_APK", "MACOS", "IOS", "PWA", "INTEGRATION", "OTHER"]);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const unclassified = () => ({ id: "system:unclassified", name: "Unclassified", code: "UNCLASSIFIED", category: "OTHER" });
const array = (value, label, allowed) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 5000 || value.some(item => !exact(item) || allowed && !allowed.has(item)) ||
      new Set(value).size !== value.length) fail("Invalid " + label + " filter.", 422, "REPORT_FILTER_INVALID");
  return [...value].sort();
};
function filtersOf(input = {}, today) {
  if (!input || Array.isArray(input) || Object.keys(input).some(key =>
    !["scope", "from", "to", "userIds", "projectIds", "taskIds", "applicationIds", "categories", "states"].includes(key))) {
    fail("Unsupported report filters.", 422, "REPORT_FILTER_INVALID");
  }
  const scope = input.scope || "OWN";
  if (!["OWN", "TEAM"].includes(scope)) fail("Choose own or authorized team report.", 422, "REPORT_FILTER_INVALID");
  const defaults = teamTimePeriod({}, today);
  const from = input.from || defaults.from, to = input.to || defaults.to;
  // Reuse DevPulse's checked Dubai-day boundaries without its old 31-day
  // report restriction. Safety ceilings fail explicitly, never truncate.
  const first = teamTimePeriod({ from, to: from }, today), last = teamTimePeriod({ from: to, to }, today);
  if (first.startMs >= last.endMs) fail("The report date range is reversed.", 422, "REPORT_FILTER_INVALID");
  return { scope, from, to, userIds: array(input.userIds, "user"), projectIds: array(input.projectIds, "project"),
    taskIds: array(input.taskIds, "task"), applicationIds: array(input.applicationIds, "application"),
    categories: array(input.categories, "category", categories), states: array(input.states, "state", new Set(states)),
    startMs: first.startMs, endMs: last.endMs };
}
// Shared by command planning so malformed filters fail before its execution claim.
export { filtersOf as normalizeSupportTimeReportFilters };

const fields = ["draftSeconds", "submittedSeconds", "pendingSeconds", "needsReviewSeconds"];
const emptyTotals = () => ({ seconds: 0, draftSeconds: 0, submittedSeconds: 0, pendingSeconds: 0,
  needsReviewSeconds: 0, erpStoredSeconds: 0, erpRoundingDifferenceSeconds: 0 });
const stateField = { DRAFT: "draftSeconds", SUBMITTED: "submittedSeconds", PENDING: "pendingSeconds", NEEDS_REVIEW: "needsReviewSeconds" };
const appOf = value => {
  const app = value?.application;
  if (!value?.verified || !app) return unclassified();
  const id = app.id || app.applicationId;
  if (!exact(id) || typeof app.name !== "string" || !app.name || app.name.length > 300 || !categories.has(app.category)) {
    fail("Historical application attribution is incomplete.");
  }
  return { id, name: app.name, code: typeof app.code === "string" ? app.code : id, category: app.category };
};
const overlapSeconds = (fromMs, toMs, period) => Math.max(0, Math.min(toMs, period.endMs) - Math.max(fromMs, period.startMs)) / 1000;
function checkedSeconds(line, nativeSchema, proof) {
  const expected = proof?.verified === true && Number.isSafeInteger(proof.fromMs) && Number.isSafeInteger(proof.toMs);
  const fromMs = parseNativeDateTime(line.from_time, nativeSchema.timeZone, expected ? { expectedUtcMs: proof.fromMs } : {});
  const toMs = parseNativeDateTime(line.to_time, nativeSchema.timeZone, expected ? { expectedUtcMs: proof.toMs } : {});
  const seconds = (toMs - fromMs) / 1000, hours = num(line.hours);
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || !Number.isFinite(hours) || hours < 0 ||
      Math.abs(hours * 3600 - seconds) > 0.001 &&
      Math.abs(Number(hours.toFixed(nativeSchema.hoursPrecision)) - Number((seconds / 3600).toFixed(nativeSchema.hoursPrecision))) > 1e-10) {
    fail("A native time row does not reconcile with its interval and reviewed precision.");
  }
  if (expected && proof.seconds !== seconds) fail("Frozen time attribution does not match the native interval.");
  return { fromMs, toMs, seconds, erpStoredSeconds: hours * 3600 };
}

export function createSupportTimeReports({ erpSite, providers, clock = Date.now, pageSize = 100, maxPages = 2000 } = {}) {
  const required = ["authorize", "listEmployees", "readNativeTimeSchema", "listTimesheetsPage", "readTimesheet", "readPending"];
  if (!exact(erpSite) || required.some(name => typeof providers?.[name] !== "function") ||
      !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000 || !Number.isInteger(maxPages) || maxPages < 1) {
    throw new Error("Report providers are incomplete.");
  }
  const authorize = async (scope, filters) => {
    if (scope?.erpSite !== erpSite || !exact(scope.erpUser)) fail("A current staff identity is required.", 401, "REPORT_DENIED");
    const proof = await providers.authorize(scope, filters);
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser ||
        !Array.isArray(proof.allowedUsers) || proof.allowedUsers.some(user => !exact(user)) ||
        !proof.allowedUsers.includes(scope.erpUser) || filters.scope === "TEAM" && proof.isAdmin !== true) {
      fail("This report is outside the current staff authorization.", 403, "REPORT_DENIED");
    }
    const allowed = new Set(filters.scope === "OWN" ? [scope.erpUser] : proof.allowedUsers);
    const users = filters.userIds.length ? filters.userIds : [...allowed].sort();
    if (users.some(user => !allowed.has(user))) fail("Another user's report is not authorized.", 403, "REPORT_DENIED");
    return { proof, users: [...users].sort() };
  };
  const readScoped = async (scope, input = {}) => {
    const today = new Date(clock()).toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
    const filters = filtersOf(input, today), auth = await authorize(scope, filters);
    const [nativeSchema, employeeResult] = await Promise.all([
      providers.readNativeTimeSchema(scope), providers.listEmployees(scope, { userIds: auth.users }),
    ]);
    if (nativeSchema?.verified !== true || nativeSchema.reviewed !== true || nativeSchema.erpSite !== erpSite ||
        typeof nativeSchema.timeZone !== "string" || !Number.isInteger(nativeSchema.hoursPrecision) ||
        nativeSchema.hoursPrecision < 0 || nativeSchema.hoursPrecision > 9 || !exact(nativeSchema.revision)) {
      fail("The native time-zone and precision mapping is unavailable.");
    }
    const fromNativeDate = formatNativeDateTime(filters.startMs, nativeSchema.timeZone).slice(0, 10);
    const toNativeDate = formatNativeDateTime(filters.endMs - 1, nativeSchema.timeZone).slice(0, 10);
    const identityPolicy=supportReadIdentityPolicy(nativeSchema,erpSite);
    if(employeeResult?.complete!==true)fail("Native Employee pagination is incomplete.");
    const employees=supportTimeEmployeeMap(employeeResult.employees,auth.users);
    if(!identityPolicy&&auth.users.some(user=>![...employees.values()].some(employee=>employee.user_id===user))) {
      fail("Native Employee attribution is unavailable for one or more selected users.");
    }
    const coverageOptions=supportOwnershipCoverageOptions({userIds:auth.users,taskIds:filters.taskIds,
      projectIds:filters.projectIds,fromNativeDate,toNativeDate});
    const coverage=await verifySupportOwnershipCoverage(providers,scope,coverageOptions,identityPolicy);
    const legacyReadEnabled=Boolean(identityPolicy && providers.legacyReadEnabled===true);
    const queries=[],employeeIds=[...employees.keys()].sort();
    if(identityPolicy)for(let offset=0;offset<auth.users.length;offset+=40)queries.push({userIds:auth.users.slice(offset,offset+40)});
    for(let offset=0;offset<employeeIds.length;offset+=40)queries.push({employeeIds:employeeIds.slice(offset,offset+40)});
    if(legacyReadEnabled)for(let offset=0;offset<auth.users.length;offset+=40)queries.push({legacyUserIds:auth.users.slice(offset,offset+40)});
    const nativeRows=new Map();
    for(const query of queries) {
      const ids=new Set();let done=false,total=null;
      for(let page=0;page<maxPages;page++) {
        const result=await providers.listTimesheetsPage(scope,{...query,offset:page*pageSize,limit:pageSize,
          fromNativeDate,toNativeDate,
          ...(query.legacyUserIds?{taskIds:coverageOptions.taskIds,projectIds:coverageOptions.projectIds}:{}),
          docstatuses:[0,1],orderBy:"name asc"});
        if(!Array.isArray(result?.rows)||result.rows.length>pageSize)fail("Native Timesheet pagination is incomplete.");
        if(result.total!==undefined&&result.total!==null) {
          if(!Number.isSafeInteger(result.total)||result.total<0||total!==null&&total!==result.total) {
            fail("Native Timesheet count changed during the report.");
          }
          total=result.total;
        }
        for(const row of result.rows) {
          if(!exact(row?.name)||query.userIds&&!query.userIds.includes(row.user)||
              query.employeeIds&&!query.employeeIds.includes(row.employee)||![0,1].includes(num(row.docstatus))||ids.has(row.name)) {
            fail("Native Timesheet identity or pagination is inconsistent.");
          }
          const owner=supportReadTimesheetOwner(row,{users:query.legacyUserIds||auth.users,employees,identityPolicy,erpSite});
          if(query.legacyUserIds&&owner.mode!=="DEVPULSE_LEDGER_LEGACY") {
            fail("Legacy Timesheet query returned an unverified provenance record.");
          }
          ids.add(row.name);
          const previous=nativeRows.get(row.name);
          if(previous&&supportNativeTimeRowFingerprint(previous)!==supportNativeTimeRowFingerprint(row)) {
            fail("Native Timesheet User/Employee query paths disagree.");
          }
          if(!previous)nativeRows.set(row.name,{...row});
        }
        if(result.rows.length<pageSize){done=true;break;}
      }
      if(!done||total!==null&&total!==ids.size)fail("Native Timesheet pagination exceeded a checked boundary; narrow filters.");
    }
    const rows = [], nativeCoveredIntents = new Set(), coveredAllocationSeconds = new Map();
    const matches = row => (!filters.projectIds.length || filters.projectIds.includes(row.projectId)) &&
      (!filters.taskIds.length || filters.taskIds.includes(row.taskId)) &&
      (!filters.applicationIds.length || filters.applicationIds.includes(row.application.id)) &&
      (!filters.categories.length || filters.categories.includes(row.application.category)) &&
      (!filters.states.length || filters.states.includes(row.state));
    const legacyChronologyProofs=[];
    let cancelledDuringRead = 0, verifiedLegacyDocuments = 0;
    const ordered = [...nativeRows];
    const documents = typeof providers.readTimesheets === "function"
      ? await providers.readTimesheets(scope, ordered.map(([name]) => name))
      : await mapSupportReads(ordered, ([name]) => providers.readTimesheet(scope, name));
    if (!Array.isArray(documents) || documents.length !== ordered.length) fail("Native Timesheet batch is incomplete.");
    for (let index = 0; index < ordered.length; index++) {
      const [name, metadata] = ordered[index], sheet = documents[index];
      if(sheet?.name!==name||(sheet.employee||null)!==(metadata.employee||null)||(sheet.user||null)!==(metadata.user||null)||
          sheet.company!==metadata.company||![0,1,2].includes(num(sheet.docstatus))||!Array.isArray(sheet.time_logs)) {
        fail("Native Timesheet readback is incomplete.");
      }
      const owner=supportReadTimesheetOwner(sheet,{users:auth.users,employees,identityPolicy,erpSite});
      verifySupportLegacyReadStability(metadata,sheet,owner);
      if(owner.mode==="DEVPULSE_LEDGER_LEGACY"){verifiedLegacyDocuments++;legacyChronologyProofs.push(sheet.legacyOwnership);}
      if(num(sheet.docstatus)===2){cancelledDuringRead++;continue;}
      const seen = new Set();
      for (const line of sheet.time_logs) {
        if (!exact(line.name) || seen.has(line.name)) fail("Native time detail identity is incomplete or duplicated.");
        seen.add(line.name);
        if (!exact(line.task) || !exact(line.project)) fail("A native time row has no verified Task/Project identity.");
        const proof = typeof providers.resolveAttribution === "function" ? await providers.resolveAttribution(scope, { sheet, line }) : null;
        if (proof?.verified && (proof.erpSite !== erpSite || proof.erpUser !== owner.user ||
            proof.taskId !== line.task || proof.projectId !== line.project)) fail("Historical application attribution is outside the native owner scope.");
        const interval = checkedSeconds(line, nativeSchema, proof);
        if (proof?.verified && proof.documentVerified === true && exact(proof.intentId)) {
          nativeCoveredIntents.add(proof.intentId);
          const allocationKey = proof.intentId + "|" + owner.user + "|" + line.task;
          coveredAllocationSeconds.set(allocationKey, (coveredAllocationSeconds.get(allocationKey) || 0) + interval.seconds);
        }
        if (interval.seconds > 24 * 366 * 3600) fail("A native timer interval needs reviewed duration reconciliation.");
        // Reuse the verified DevPulse interval clipping with actual seconds;
        // native timezone is already resolved, then expressed in Dubai here.
        const seconds = verifiedLineSeconds({ hours: interval.seconds / 3600,
          from_time: formatNativeDateTime(interval.fromMs, "Asia/Dubai"),
          to_time: formatNativeDateTime(interval.toMs, "Asia/Dubai") }, filters);
        if (!seconds) continue;
        const row = { sourceId: name + "/" + line.name, timesheetId: name, detailId: line.name,
          erpUser: owner.user, company: sheet.company, taskId: line.task, projectId: line.project,
          application: appOf(proof), state: num(sheet.docstatus) === 0 ? "DRAFT" : "SUBMITTED",
          seconds, erpStoredSeconds: interval.erpStoredSeconds * seconds / interval.seconds,
          fromMs: Math.max(interval.fromMs, filters.startMs), toMs: Math.min(interval.toMs, filters.endMs) };
        if (matches(row)) rows.push(row);
      }
    }
    const pending = await providers.readPending(scope, { userIds: auth.users, startMs: filters.startMs, endMs: filters.endMs });
    if (pending?.complete !== true || !Array.isArray(pending.entries)) fail("Pending time ledger reconciliation is unavailable.");
    if (pending.exceptions !== undefined && !Array.isArray(pending.exceptions)) fail("Pending time exceptions are incomplete.");
    const exceptionKeys = new Set(), exceptions = (pending.exceptions || []).map(item => {
      if (item?.kind !== "UNVALIDATED_MANUAL" || item.validated !== false || !exact(item.requestId) ||
          !auth.users.includes(item.erpUser) || item.reportedSeconds !== null &&
          (!Number.isSafeInteger(item.reportedSeconds) || item.reportedSeconds <= 0 || item.reportedSeconds > 43200) ||
          !/^[A-Z0-9_]{1,100}$/.test(item.errorCode || "")) fail("Manual time exception attribution is incomplete.");
      const key = item.erpUser + "|" + item.requestId;
      if (exceptionKeys.has(key)) fail("Manual time exception was duplicated.");
      exceptionKeys.add(key);
      return { kind: "UNVALIDATED_MANUAL", requestId: item.requestId, erpUser: item.erpUser,
        validated: false, reportedSeconds: item.reportedSeconds, errorCode: item.errorCode,
        appliesTo: "SELECTED_USERS_AND_PERIOD" };
    }).sort((a,b) => a.erpUser.localeCompare(b.erpUser) || a.requestId.localeCompare(b.requestId));
    const pendingSeen = new Set(), resolvedPending = new Set();
    for (const entry of pending.entries) {
      if (entry?.verified !== true || entry.erpSite !== erpSite || !auth.users.includes(entry.erpUser) ||
          !exact(entry.intentId) || !exact(entry.taskId) || !exact(entry.projectId) || !exact(entry.company) ||
          !["PENDING", "NEEDS_REVIEW"].includes(entry.state) || !Array.isArray(entry.intervals)) {
        fail("Pending time attribution is incomplete.");
      }
      const key = entry.intentId + "|" + entry.taskId;
      if (pendingSeen.has(key)) fail("Pending time allocation was duplicated.");
      pendingSeen.add(key);
      let seconds = 0, fromMs = null, toMs = null, previousEnd = null;
      for (const interval of entry.intervals) {
        if (!Number.isSafeInteger(interval.fromMs) || !Number.isSafeInteger(interval.toMs) ||
            interval.fromMs % 1000 || interval.toMs % 1000 || interval.toMs <= interval.fromMs ||
            previousEnd !== null && interval.fromMs < previousEnd) fail("Pending time UTC intervals are invalid.");
        previousEnd = interval.toMs;
        seconds += overlapSeconds(interval.fromMs, interval.toMs, filters);
        fromMs = fromMs === null ? interval.fromMs : Math.min(fromMs, interval.fromMs);
        toMs = toMs === null ? interval.toMs : Math.max(toMs, interval.toMs);
      }
      const exactTotal = entry.intervals.reduce((sum, interval) => sum + (interval.toMs - interval.fromMs) / 1000, 0);
      if (!Number.isSafeInteger(entry.seconds) || entry.seconds !== exactTotal) fail("Pending allocation does not conserve recorded seconds.");
      if (nativeCoveredIntents.has(entry.intentId)) {
        if (coveredAllocationSeconds.get(entry.intentId + "|" + entry.erpUser + "|" + entry.taskId) !== exactTotal) {
          fail("Pending allocation differs from its verified native time proof.");
        }
        resolvedPending.add(entry.intentId); continue;
      }
      if (!seconds) continue;
      const row = { sourceId: key, intentId: entry.intentId, erpUser: entry.erpUser, company: entry.company,
        taskId: entry.taskId, projectId: entry.projectId, application: appOf(entry), state: entry.state,
        seconds, erpStoredSeconds: 0, fromMs: Math.max(fromMs, filters.startMs), toMs: Math.min(toMs, filters.endMs) };
      if (matches(row)) rows.push(row);
    }
    const groups = new Map(), totals = emptyTotals();
    for (const row of rows) {
      const key = JSON.stringify([row.erpUser, row.company, row.projectId, row.taskId,
        row.application.id, row.application.name, row.application.code, row.application.category]);
      if (!groups.has(key)) groups.set(key, { erpUser: row.erpUser, company: row.company, projectId: row.projectId,
        taskId: row.taskId, application: row.application, ...emptyTotals(), sourceIds: [], timesheetIds: [] });
      const group = groups.get(key), field = stateField[row.state];
      group[field] += row.seconds; totals[field] += row.seconds;
      if (["DRAFT", "SUBMITTED"].includes(row.state)) {
        group.seconds += row.seconds; totals.seconds += row.seconds;
        group.erpStoredSeconds += row.erpStoredSeconds; totals.erpStoredSeconds += row.erpStoredSeconds;
      }
      group.sourceIds.push(row.sourceId);
      if (row.timesheetId && !group.timesheetIds.includes(row.timesheetId)) group.timesheetIds.push(row.timesheetId);
    }
    const entries = [...groups.values()].sort((a, b) => a.erpUser.localeCompare(b.erpUser) ||
      a.projectId.localeCompare(b.projectId) || a.taskId.localeCompare(b.taskId) || a.application.id.localeCompare(b.application.id));
    for (const group of [...entries, totals]) {
      for (const field of ["seconds", ...fields, "erpStoredSeconds"]) group[field] = Number(group[field].toFixed(6));
      group.erpRoundingDifferenceSeconds = Number((group.erpStoredSeconds - group.seconds).toFixed(6));
    }
    const [finalSchema, finalEmployees, finalCoverage] = await Promise.all([
      providers.readNativeTimeSchema(scope), providers.listEmployees(scope, { userIds: auth.users }),
      verifySupportOwnershipCoverage(providers, scope, coverageOptions, identityPolicy),
    ]);
    // Check identity last, after all final native reads, before any result is disclosed.
    const finalAuth = await authorize(scope, filters);
    if (JSON.stringify(finalAuth.users) !== JSON.stringify(auth.users)) fail("Report authorization changed while reading native records.", 403, "REPORT_DENIED");
    if (finalSchema?.verified !== true || finalSchema.reviewed !== true || finalSchema.erpSite !== erpSite ||
        finalSchema.revision !== nativeSchema.revision || finalSchema.timeZone !== nativeSchema.timeZone ||
        finalSchema.hoursPrecision !== nativeSchema.hoursPrecision ||
        JSON.stringify(supportReadIdentityPolicy(finalSchema,erpSite))!==JSON.stringify(identityPolicy)) {
      fail("Native time schema changed during the report.");
    }
    if(finalEmployees?.complete!==true||supportEmployeeFingerprint(supportTimeEmployeeMap(finalEmployees.employees,auth.users))!==
        supportEmployeeFingerprint(employees))fail("Native Employee ownership changed during the report.");
    if(JSON.stringify(finalCoverage)!==JSON.stringify(coverage))fail("Native legacy ownership coverage changed during the report.");
    const legacyChronology=supportLegacyChronologyDiagnostic(legacyChronologyProofs,nativeSchema.timeZone);
    const publicFilters = { ...filters }; delete publicFilters.startMs; delete publicFilters.endMs;
    const report = { complete: true, erpSite, erpUser: scope.erpUser, reportScope: filters.scope,
      generatedAt: new Date(clock()).toISOString(), timeZone: "Asia/Dubai",
      nativeTimeZone: nativeSchema.timeZone, nativeHoursPrecision: nativeSchema.hoursPrecision,
      filters: publicFilters, entries, totals, exceptions, hasUnvalidatedTime: exceptions.length > 0,
      reconciliation: { nativeDocuments: nativeRows.size, cancelledDuringRead, nativeRows: rows.filter(row => row.timesheetId).length,
        pendingAllocations: rows.filter(row => row.intentId).length, nativeCoveredPendingIntents: [...resolvedPending].sort(),
        unknownApplicationRows: rows.filter(row => row.application.id === "system:unclassified").length,
        unvalidatedManualRequests: exceptions.length,
        ...(identityPolicy?{ownership:verifiedLegacyDocuments?
          "CANONICAL_USER_VERIFIED_EMPLOYEE_AND_READ_ONLY_DEVPULSE_LEGACY":"CANONICAL_USER_AND_VERIFIED_EMPLOYEE",
          verifiedLegacyDocuments,identityCoverage:coverage,...(legacyChronology?{legacyChronology}:{})}:{}) },
      secondsSource: "Verified UTC intervals; ERP decimal hours are separately reconciled presentation values" };
    report.reportHash = hash(report);
    return report;
  };
  const read = async (suppliedScope, input = {}) => {
    // Only this invocation reuses documents; all final native checks stay fresh.
    const scope = { ...suppliedScope };
    try {
      providers.beginReadContext?.(scope);
      return await readScoped(scope, input);
    } finally {
      providers.releaseReadContext?.(scope);
    }
  };
  return Object.freeze({ read, csv: renderSupportReportCsv, pdf: renderSupportReportPdf });
}

export const REPORT_CSV_COLUMNS = ["User", "Company", "Project", "Task", "Application ID", "Application", "Application code",
  "Category", "Recorded Draft seconds", "Submitted seconds", "Pending seconds", "Needs Review seconds", "Native verified seconds",
  "ERP stored seconds", "ERP rounding difference seconds", "Timesheets"];
const safeCell = value => {
  if (typeof value === "number") return String(value);
  let text = String(value ?? "");
  if (/^[\s]*[=+@-]/u.test(text) || /^[\t\r]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
};
export function renderSupportReportCsv(report) {
  if (report?.complete !== true || !Array.isArray(report.entries) || !report.reportHash) fail("Export requires a complete authorized report.", 422);
  const rows = [
    ["Report hash", report.reportHash], ["Report scope", report.reportScope], ["Period", report.filters.from, report.filters.to],
    ["Business timezone", report.timeZone], ["Native timezone", report.nativeTimeZone], ["Filters", JSON.stringify(report.filters)],
    ["Unvalidated manual requests", report.exceptions?.length || 0, "Reported time excluded from all accepted/native/pending totals"],
    ...(report.exceptions || []).map(item => ["UNVALIDATED MANUAL", item.erpUser, item.requestId, item.reportedSeconds,
      item.errorCode, item.appliesTo]),
    [], REPORT_CSV_COLUMNS,
    ...report.entries.map(row => [row.erpUser, row.company, row.projectId, row.taskId, row.application.id, row.application.name,
      row.application.code, row.application.category, row.draftSeconds, row.submittedSeconds, row.pendingSeconds, row.needsReviewSeconds,
      row.seconds, row.erpStoredSeconds, row.erpRoundingDifferenceSeconds, row.timesheetIds.join(" | ")]),
    ["TOTAL", "", "", "", "", "", "", "", report.totals.draftSeconds, report.totals.submittedSeconds,
      report.totals.pendingSeconds, report.totals.needsReviewSeconds, report.totals.seconds,
      report.totals.erpStoredSeconds, report.totals.erpRoundingDifferenceSeconds, ""],
  ];
  return "\uFEFF" + rows.map(row => row.map(safeCell).join(",")).join("\r\n") + "\r\n";
}
