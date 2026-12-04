import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createSupportTimeReports } from "../server/support-time-reports.js";
const require = createRequire(import.meta.url);
const { PDFDocument } = require("../server/vendor/devpulse/pdf-lib.cjs");
const SITE = "https://erp.fixture.test", USER = "engineer@example.test", OTHER = "other@example.test";
const CTX = { erpSite: SITE, erpUser: USER };
const FILTERS = { from: "2026-12-02", to: "2026-12-02" };
const schema = { verified: true, reviewed: true, erpSite: SITE, timeZone: "America/Adak", hoursPrecision: 3, revision: "fixture-adak3" };
const app = { id: "APP-1", name: "Historical application", code: "APP", category: "WEB" };
function fixture(options = {}) {
  const state = { admin: false, allowed: true, calls: [], pending: [], proof: null };
  const docs = [
    { name: "TS-A", employee: "EMP-1", company: "Fixture Company", docstatus: 0, time_logs: [
      { name: "DETAIL-A", task: "TASK-1", project: "PROJECT-1", from_time: "2026-12-01 19:00:00",
        to_time: "2026-12-01 19:01:01", hours: 0.017, description: "Native work" }] },
    { name: "TS-B", employee: "EMP-1", company: "Fixture Company", docstatus: 1, time_logs: [
      { name: "DETAIL-B", task: "TASK-1", project: "PROJECT-1", from_time: "2026-12-01 20:00:00",
        to_time: "2026-12-01 20:02:00", hours: 0.033, description: "Native work" }] },
  ];
  const providers = {
    authorize: async scope => ({ verified: state.allowed, erpSite: SITE, erpUser: scope.erpUser,
      isAdmin: state.admin, allowedUsers: state.admin ? [USER, OTHER] : [USER] }),
    readNativeTimeSchema: async () => schema,
    listEmployees: async (_scope, { userIds }) => ({ complete: true, employees: userIds.map((user, index) =>
      ({ name: user === USER ? "EMP-1" : "EMP-2", user_id: user, company: "Fixture Company" })) }),
    listTimesheetsPage: async (_scope, query) => {
      state.calls.push(query); const own = docs.filter(doc => query.employeeIds.includes(doc.employee));
      return { rows: own.slice(query.offset, query.offset + query.limit), total: own.length };
    },
    readTimesheet: async (_scope, id) => structuredClone(docs.find(doc => doc.name === id)),
    readPending: async () => ({ complete: true, entries: state.pending }),
    resolveAttribution: async (_scope, { sheet, line }) => state.proof ? state.proof(sheet, line) : null,
    ...options,
  };
  const reports = createSupportTimeReports({ erpSite: SITE, providers, clock: () => Date.UTC(2026,11,2,12), pageSize: 1, maxPages: 50 });
  return { state, docs, providers, reports, read: filters => reports.read(CTX, { ...FILTERS, ...filters }) };
}
const pending = (changes = {}) => ({ verified: true, erpSite: SITE, erpUser: USER, intentId: "INTENT-PENDING",
  company: "Fixture Company", taskId: "TASK-2", projectId: "PROJECT-1", application: app, state: "PENDING", seconds: 30,
  intervals: [{ fromMs: Date.UTC(2026,11,2,6), toMs: Date.UTC(2026,11,2,6,0,30) }], ...changes });

test("W12 complete native pagination reconciles exact seconds and installed rounded ERP hours", async () => {
  const f = fixture(); const report = await f.read();
  assert.equal(report.complete, true); assert.equal(report.timeZone, "Asia/Dubai"); assert.equal(report.nativeTimeZone, "America/Adak");
  assert.equal(report.totals.draftSeconds, 61); assert.equal(report.totals.submittedSeconds, 120);
  assert.equal(report.totals.seconds, 181); assert.equal(report.totals.erpStoredSeconds, 180);
  assert.equal(report.totals.erpRoundingDifferenceSeconds, -1);
  assert.deepEqual(f.state.calls.map(call => call.offset), [0,1,2]);
  assert.equal(f.state.calls[0].fromNativeDate, "2026-12-01");
  assert.equal(f.state.calls[0].toNativeDate, "2026-12-02");
  assert.equal(report.entries[0].application.id, "system:unclassified");
});
test("W12 pending and Needs Review remain separate from native verified total", async () => {
  const f = fixture(); f.state.pending = [pending(), pending({ intentId: "INTENT-REVIEW", state: "NEEDS_REVIEW",
    taskId: "TASK-3", seconds: 60, intervals: [{ fromMs: Date.UTC(2026,11,2,7), toMs: Date.UTC(2026,11,2,7,1) }] })];
  const report = await f.read();
  assert.equal(report.totals.seconds, 181); assert.equal(report.totals.pendingSeconds, 30); assert.equal(report.totals.needsReviewSeconds, 60);
  assert.equal(report.entries.length, 3);
});
test("W12 own scope cannot query another user or team without current Admin", async () => {
  const f = fixture();
  await assert.rejects(() => f.read({ userIds: [OTHER] }), { status: 403 });
  await assert.rejects(() => f.read({ scope: "TEAM" }), { status: 403 });
  f.state.admin = true;
  const own = await f.read(); assert.equal(own.reportScope, "OWN");
  const team = await f.read({ scope: "TEAM", userIds: [USER] }); assert.equal(team.reportScope, "TEAM");
});
test("W12 missing Employee, incomplete native pages and mismatched company never fabricate totals", async () => {
  for (const alter of [
    f => { f.providers.listEmployees = async () => ({ complete: true, employees: [] }); },
    f => { f.providers.listTimesheetsPage = async () => ({ rows: [], total: 2 }); },
    f => { f.docs[0].company = "Wrong Company"; },
    f => { f.docs[0].time_logs[0].hours = 5; },
    f => { f.docs[0].time_logs[0].name = ""; },
    f => { f.providers.readPending = async () => ({ complete: false, entries: [] }); },
  ]) { const f = fixture(); alter(f); await assert.rejects(() => f.read(), { status: 503, complete: false }); }
});
test("W12 date ranges beyond legacy fixed 31-day report cap remain complete", async () => {
  const f = fixture(); const report = await f.read({ from: "2026-10-01", to: "2026-12-02" });
  assert.equal(report.complete, true); assert.equal(report.filters.from, "2026-10-01");
  assert.equal(report.totals.seconds, 181);
});
test("W12 Dubai midnight clipping uses native site timezone once", async () => {
  const f = fixture();
  f.docs.splice(1);
  f.docs[0].time_logs = [{ name:"D-MIDNIGHT",task:"TASK-1",project:"PROJECT-1",hours:2,
    from_time:"2026-12-01 09:00:00",to_time:"2026-12-01 11:00:00" }];
  assert.equal((await f.read()).totals.seconds, 3600);
});
test("W12 historical app snapshots preserve old names and categories under filtering", async () => {
  const f = fixture();
  f.state.proof = (_sheet, line) => ({ verified:true,erpSite:SITE,erpUser:USER,taskId:line.task,projectId:line.project,
    application:{...app,...(line.name === "DETAIL-B" ? {name:"Renamed application",category:"PWA"} : {})} });
  const both = await f.read(); assert.equal(both.entries.length, 2);
  assert.equal((await f.read({ categories:["WEB"] })).totals.seconds, 61);
  assert.equal((await f.read({ categories:["PWA"] })).totals.seconds, 120);
  assert.equal((await f.read({ applicationIds:["APP-1"] })).totals.seconds, 181);
});
test("W12 stale role and schema changes prevent disclosure after native reads", async () => {
  const f = fixture(); let calls = 0;
  f.providers.authorize = async scope => ({ verified: ++calls === 1, erpSite:SITE,erpUser:scope.erpUser,allowedUsers:[USER] });
  await assert.rejects(() => f.read(), { status:403 });
  const g = fixture(); let schemas=0;
  g.providers.readNativeTimeSchema = async () => ({...schema,revision:++schemas===1?"v1":"v2"});
  await assert.rejects(() => g.read(), {status:503});
});
test("W12 exact native proof removes the same allocation from pending totals without double counting", async () => {
  const f = fixture(); f.docs.splice(1);
  f.state.proof = (_sheet,line) => ({verified:true,documentVerified:true,intentId:"INTENT-PENDING",
    erpSite:SITE,erpUser:USER,taskId:line.task,projectId:line.project,application:app});
  f.state.pending = [pending({taskId:"TASK-1",seconds:61,intervals:[{fromMs:Date.UTC(2026,11,2,5),toMs:Date.UTC(2026,11,2,5,1,1)}]})];
  const report = await f.read(); assert.equal(report.totals.seconds,61);assert.equal(report.totals.pendingSeconds,0);
  assert.deepEqual(report.reconciliation.nativeCoveredPendingIntents,["INTENT-PENDING"]);
  f.state.pending[0].seconds=30;f.state.pending[0].intervals[0].toMs=Date.UTC(2026,11,2,5,0,30);
  await assert.rejects(()=>f.read(),{status:503});
});
test("W12 duplicate pending allocation and ambiguous native DST cannot silently change totals", async () => {
  const f=fixture();f.state.pending=[pending(),pending()];
  await assert.rejects(()=>f.read(),{status:503});
  const g=fixture();g.docs.splice(1);
  Object.assign(g.docs[0].time_logs[0],{from_time:"2026-11-01 01:00:00",to_time:"2026-11-01 01:01:00",hours:0.017});
  await assert.rejects(()=>g.read({from:"2026-11-01",to:"2026-11-01"}),{code:"NATIVE_DATETIME_AMBIGUOUS"});
});
test("W12 filtered CSV and PDF carry identical exact totals, filters and source report hash", async () => {
  const f=fixture();f.state.pending=[pending()];
  const report=await f.read({states:["DRAFT","PENDING"]});
  const csv=f.reports.csv(report),bytes=await f.reports.pdf(report);
  assert.match(csv,/Recorded Draft seconds/);assert.ok(csv.includes(report.reportHash));assert.ok(csv.includes('"TOTAL"'));
  const pdf=await PDFDocument.load(bytes);
  const metadata=JSON.parse(pdf.getSubject());
  assert.deepEqual(metadata.totals,report.totals);assert.deepEqual(metadata.filters,report.filters);
  assert.equal(metadata.reportHash,report.reportHash);assert.ok(pdf.getPageCount()>=1);
  assert.equal(pdf.getTitle(),"ABiT Support Portal Time Report");
});
test("W12 CSV guards formula injection and incomplete report export is denied", async () => {
  const f=fixture();f.state.proof=(_sheet,line)=>({verified:true,erpSite:SITE,erpUser:USER,taskId:line.task,projectId:line.project,
    application:{...app,name:"=HYPERLINK(unsafe)",code:"+FORMULA"}});
  const report=await f.read(),csv=f.reports.csv(report);
  assert.ok(csv.includes("'=HYPERLINK(unsafe)"));assert.ok(csv.includes("'+FORMULA"));
  assert.throws(()=>f.reports.csv({...report,complete:false}),{status:422});
  await assert.rejects(()=>f.reports.pdf({...report,complete:false}),{status:422});
});
test("W12 Unicode PDF and CSV retain the same authorized Urdu snapshot", async () => {
  const f=fixture();f.state.proof=(_sheet,line)=>({verified:true,erpSite:SITE,erpUser:USER,taskId:line.task,projectId:line.project,
    application:{...app,name:"معاونت"}});
  const report=await f.read();assert.ok(f.reports.csv(report).includes("معاونت"));
  const pdf=await PDFDocument.load(await f.reports.pdf(report));
  assert.deepEqual(JSON.parse(pdf.getSubject()).totals,report.totals);
  assert.deepEqual(JSON.parse(pdf.getSubject()).filters,report.filters);
  assert.equal(JSON.parse(pdf.getSubject()).reportHash,report.reportHash);
});

test("W12 unvalidated manual requests remain visible in report, CSV and PDF without entering time totals", async () => {
  const f=fixture();f.docs.splice(0);
  const exception={kind:"UNVALIDATED_MANUAL",validated:false,requestId:"manual-unverified-1",erpUser:USER,
    reportedSeconds:600,errorCode:"HISTORICAL_ASSIGNMENT_UNAVAILABLE"};
  f.providers.readPending=async()=>({complete:true,entries:[],exceptions:[exception]});
  const report=await f.read();
  assert.equal(report.hasUnvalidatedTime,true);
  assert.equal(report.reconciliation.unvalidatedManualRequests,1);
  assert.equal(report.exceptions[0].reportedSeconds,600);
  assert.equal(report.exceptions[0].appliesTo,"SELECTED_USERS_AND_PERIOD");
  for(const field of["seconds","draftSeconds","submittedSeconds","pendingSeconds","needsReviewSeconds"])
    assert.equal(report.totals[field],0);
  assert.ok(f.reports.csv(report).includes("manual-unverified-1"));
  const pdf=await PDFDocument.load(await f.reports.pdf(report));
  assert.deepEqual(JSON.parse(pdf.getSubject()).exceptions,report.exceptions);
  f.providers.readPending=async()=>({complete:true,entries:[],exceptions:[{...exception,erpUser:OTHER}]});
  await assert.rejects(()=>f.read(),{status:503});
  f.providers.readPending=async()=>({complete:true,entries:[],exceptions:[exception,exception]});
  await assert.rejects(()=>f.read(),{status:503});
});


test("report batch read retains exact totals and rejects missing, reordered or foreign identities", async () => {
  const f = fixture(); let batches = 0;
  f.providers.readTimesheet = async () => { throw new Error("serial fallback must not run"); };
  f.providers.readTimesheets = async (input, ids) => {
    batches++; assert.equal(input.erpUser, USER); assert.deepEqual(ids, ["TS-A","TS-B"]);
    return ids.map(id => structuredClone(f.docs.find(doc => doc.name === id)));
  };
  assert.equal((await f.read()).totals.seconds, 181); assert.equal(batches, 1);
  for (const transform of [docs => docs.slice(1), docs => [...docs].reverse(),
    docs => docs.map((doc, i) => i ? doc : {...doc, company:"FOREIGN"})]) {
    f.providers.readTimesheets = async () => transform(f.docs);
    await assert.rejects(() => f.read(), {status:503,complete:false});
  }
});
