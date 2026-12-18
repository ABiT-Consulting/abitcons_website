import { randomBytes } from "node:crypto";
import { createSupportTimeReports } from "./support-time-reports.js";

const fail = (message, status = 503) => { throw Object.assign(new Error(message), { status }); };
const exact = value => typeof value === "string" && value === value.trim() && value.length > 0 &&
  value.length <= 180 && !/[\u0000-\u001f\u007f]/u.test(value);
const immutable = value => {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) immutable(item);
    Object.freeze(value);
  }
  return value;
};

// Keeps the exact on-screen snapshot for a bounded authenticated export window.
// A new native query is a new report; its totals cannot silently replace an export.
export function createSupportReportService({ erpSite, providers, clock = Date.now,
  snapshotTtlMs = 10 * 60 * 1000, maxSnapshots = 100 } = {}) {
  const reports = createSupportTimeReports({ erpSite, providers, clock });
  if (!Number.isSafeInteger(snapshotTtlMs) || snapshotTtlMs < 1000 || snapshotTtlMs > 3600000 ||
      !Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1 || maxSnapshots > 1000) {
    throw new Error("Invalid report snapshot limits.");
  }
  const snapshots = new Map();
  const clean = () => {
    for (const [id, value] of snapshots) if (value.expiresMs <= clock()) snapshots.delete(id);
    while (snapshots.size >= maxSnapshots) snapshots.delete(snapshots.keys().next().value);
  };
  const authorizeSnapshot = async (scope, record) => {
    if (scope?.erpSite !== erpSite || scope.erpUser !== record.erpUser) fail("Report snapshot not found.", 404);
    const proof = await providers.authorize(scope, record.report.filters);
    const expectedUsers = record.users;
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser ||
        !Array.isArray(proof.allowedUsers) || record.report.reportScope === "TEAM" && proof.isAdmin !== true ||
        expectedUsers.some(user => !proof.allowedUsers.includes(user))) {
      fail("Current permissions no longer authorize this report.", 403);
    }
    return proof;
  };
  const query = async (scope, filters) => {
    const report = await reports.read(scope, filters);
    const serialized = JSON.stringify(report);
    if (Buffer.byteLength(serialized) > 4 * 1024 * 1024) fail("Narrow the report filters before exporting.", 422);
    const users = [...new Set([scope.erpUser, ...report.entries.map(row => row.erpUser),
      ...(report.exceptions || []).map(row => row.erpUser),
      ...(report.filters.userIds || [])])];
    const record = { erpUser: scope.erpUser, report: immutable(structuredClone(report)),
      users, expiresMs: clock() + snapshotTtlMs };
    await authorizeSnapshot(scope, record);
    clean();
    const reportId = randomBytes(24).toString("base64url");
    snapshots.set(reportId, record);
    return { ...report, reportId, exportExpiresAt: new Date(record.expiresMs).toISOString() };
  };
  const exportReport = async (scope, input) => {
    if (!input || Object.keys(input).some(key => !["reportId", "reportHash", "format"].includes(key)) ||
        !exact(input.reportId) || !/^[a-f0-9]{64}$/.test(input.reportHash || "") ||
        !["CSV", "PDF"].includes(input.format)) fail("Invalid report export request.", 422);
    const record = snapshots.get(input.reportId);
    if (!record || record.expiresMs <= clock()) {
      snapshots.delete(input.reportId);
      fail("This report export expired. Refresh the report.", 409);
    }
    await authorizeSnapshot(scope, record);
    if (record.report.reportHash !== input.reportHash) fail("Report snapshot changed. Refresh the report.", 409);
    const content = input.format === "CSV" ? reports.csv(record.report) : await reports.pdf(record.report);
    // Permissions may be revoked while a PDF is being rendered.
    await authorizeSnapshot(scope, record);
    return { content, contentType: input.format === "CSV" ? "text/csv; charset=utf-8" : "application/pdf",
      fileName: "support-time-" + record.report.filters.from + "-" + record.report.filters.to +
        (input.format === "CSV" ? ".csv" : ".pdf"), reportHash: record.report.reportHash };
  };
  return Object.freeze({ query, exportReport, clear: () => snapshots.clear() });
}
