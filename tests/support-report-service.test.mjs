import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createSupportReportService } from "../server/support-report-service.js";
import { createSupportReportRoutes } from "../server/support-report-routes.js";

const SITE = "https://report-service.test", USER = "staff@report.test";
const CTX = { erpSite: SITE, erpUser: USER }, FILTERS = { scope: "OWN", from: "2026-12-02", to: "2026-12-02" };
function fixture() {
  let now = Date.UTC(2026, 11, 2, 8), admin = true, nativeReads = 0;
  const sheet = { name: "TS-EXACT", employee: "EMP", company: "COMPANY", docstatus: 0,
    time_logs: [{ name: "DETAIL", task: "TASK", project: "PROJECT", hours: 1,
      from_time: "2026-12-01 22:00:00", to_time: "2026-12-01 23:00:00" }] };
  const providers = {
    authorize: async scope => ({ verified: true, erpSite: SITE, erpUser: scope.erpUser, isAdmin: admin,
      allowedUsers: [USER] }),
    readNativeTimeSchema: async () => ({ verified: true, reviewed: true, erpSite: SITE, timeZone: "America/Adak",
      hoursPrecision: 3, revision: "native-fixture" }),
    listEmployees: async () => ({ complete: true, employees: [{ name: "EMP", user_id: USER, company: "COMPANY" }] }),
    listTimesheetsPage: async () => ({ rows: [{ name: sheet.name, employee: sheet.employee, company: sheet.company, docstatus: sheet.docstatus }] }),
    readTimesheet: async () => { nativeReads++; return structuredClone(sheet); },
    readPending: async () => ({ complete: true, entries: [] }),
  };
  const service = createSupportReportService({ erpSite: SITE, providers, clock: () => now, snapshotTtlMs: 1000 });
  return { service, sheet, providers, advance: () => { now += 1001; }, revoke: () => { admin = false; }, reads: () => nativeReads };
}
test("report CSV and PDF exports retain the exact displayed filtered snapshot and native totals", async () => {
  const f = fixture(), report = await f.service.query(CTX, FILTERS);
  assert.equal(report.totals.seconds, 3600); assert.equal(report.complete, true);
  f.sheet.time_logs[0].hours = 100;
  const csv = await f.service.exportReport(CTX, { reportId: report.reportId, reportHash: report.reportHash, format: "CSV" });
  const pdf = await f.service.exportReport(CTX, { reportId: report.reportId, reportHash: report.reportHash, format: "PDF" });
  assert.equal(csv.reportHash, report.reportHash); assert.equal(pdf.reportHash, report.reportHash);
  assert.match(csv.content, /3600/); assert.match(csv.content, new RegExp(report.reportHash));
  assert.equal(Buffer.from(pdf.content).subarray(0, 5).toString(), "%PDF-");
  assert.equal(f.reads(), 1, "Export must not silently replace the displayed native snapshot");
});
test("report snapshot rejects another user, wrong hash and expired download", async () => {
  const f = fixture(), report = await f.service.query(CTX, FILTERS);
  const input = { reportId: report.reportId, reportHash: report.reportHash, format: "CSV" };
  await assert.rejects(() => f.service.exportReport({ ...CTX, erpUser: "other@report.test" }, input), { status: 404 });
  await assert.rejects(() => f.service.exportReport(CTX, { ...input, reportHash: "0".repeat(64) }), { status: 409 });
  f.advance();
  await assert.rejects(() => f.service.exportReport(CTX, input), { status: 409 });
});
test("team report export rechecks current Admin authority", async () => {
  const f = fixture(), report = await f.service.query(CTX, { ...FILTERS, scope: "TEAM" });
  f.revoke();
  await assert.rejects(() => f.service.exportReport(CTX, {
    reportId: report.reportId, reportHash: report.reportHash, format: "PDF" }), { status: 403 });
});
test("report without complete pending ledger cannot claim complete native totals", async () => {
  const f = fixture(); f.providers.readPending = async () => ({ complete: false, entries: [] });
  await assert.rejects(() => f.service.query(CTX, FILTERS), { status: 503 });
});
test("report snapshots clear on service shutdown and cannot be exported afterward", async () => {
  const f = fixture(), report = await f.service.query(CTX, FILTERS); f.service.clear();
  await assert.rejects(() => f.service.exportReport(CTX, {
    reportId: report.reportId, reportHash: report.reportHash, format: "CSV" }), { status: 409 });
});
test("report routes authorize before consuming untrusted body and reject unsupported methods", async () => {
  let bodies = 0, calls = 0;
  const service = { enabled: true, authorizeTime: async () => { throw Object.assign(new Error("Denied"), { status: 403 }); },
    queryTimeReport: async () => { calls++; } };
  const route = createSupportReportRoutes({ service, readJsonBody: async () => { bodies++; return {}; },
    sendJson: (r, status, value) => { r.status = status; r.value = value; } });
  const response = {};
  await route({ method: "POST" }, response, new URL("/api/support/time-reports/query", SITE));
  assert.equal(response.status, 403); assert.equal(bodies, 0); assert.equal(calls, 0);
  await route({ method: "GET" }, response, new URL("/api/support/time-reports/query", SITE));
  assert.equal(response.status, 405);
});
test("report routes reject malformed actual streamed JSON without running a query", async () => {
  let calls = 0;
  const route = createSupportReportRoutes({ service: { enabled: true, authorizeTime: async () => ({}),
    queryTimeReport: async () => { calls++; } }, sendJson: (r, status, value) => { r.status = status; r.value = value; } });
  const request = Readable.from(["{bad"]); request.method = "POST"; request.headers = { "content-type": "application/json" };
  const response = {}; await route(request, response, new URL("/api/support/time-reports/query", SITE));
  assert.ok([400, 422].includes(response.status)); assert.equal(calls, 0);
});
