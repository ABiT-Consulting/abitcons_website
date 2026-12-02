import test from "node:test";
import assert from "node:assert/strict";
import { createSupportReportsController, renderSupportReports } from "../src/support-reports-ui.js";
const SITE = "https://reports-ui.test", USER = "staff@example.test";
const identity = (admin = false) => ({ erpSite: SITE, erpUser: USER, accountKind: "Staff",
  roles: admin ? ["Admin", "Assignee"] : ["Assignee"],
  capabilities: ["staff:tasks:read", "staff:time:record", ...(admin ? ["admin:manage"] : [])] });
const client = { erpSite: SITE, erpUser: USER, accountKind: "Client", roles: ["Client"], capabilities: ["client:portal"] };
const filters = { scope: "OWN", from: "2026-12-02", to: "2026-12-02", userIds: [], projectIds: [], taskIds: [],
  applicationIds: [], categories: [], states: [] };
function fixture() {
  const calls = [], downloads = [], controls = { available: true, incomplete: false, foreign: false, hash: "a".repeat(64), response: null };
  const report = options => ({ complete: !controls.incomplete, erpSite: SITE, erpUser: controls.foreign ? "other@test" : USER,
    reportScope: options.payload.scope, filters: options.payload, entries: [], totals: {
      seconds: 0, draftSeconds: 0, submittedSeconds: 0, pendingSeconds: 0, needsReviewSeconds: 0, erpStoredSeconds: 0,
      erpRoundingDifferenceSeconds: 0 }, reportId: "opaque-snapshot", reportHash: "a".repeat(64), generatedAt: "2026-12-02T08:00:00Z" });
  const controller = createSupportReportsController({
    request: async (path, options) => { calls.push({ path, options }); if (controls.response) return controls.response;
      return path.endsWith("/query") ? report(options) : { erpSite: SITE, erpUser: USER,
        available: controls.available, scopes: ["OWN"], categories: ["WEB"], users: [] }; },
    download: async (_path, body) => { downloads.push(body); return { blob: new Blob(["fixture"]), reportHash: controls.hash }; },
    onDownload: (blob, name) => downloads.push({ blob, name }),
  });
  return { controller, calls, downloads, controls };
}
test("Client and stale report identities cannot expose navigation, data or export actions", async () => {
  const f = fixture(); assert.equal(f.controller.setIdentity(client, "session"), false);
  await f.controller.load(); assert.equal(f.calls.length, 0); assert.equal(renderSupportReports(f.controller.getState()), "");
  f.controller.setIdentity(identity(), "session"); await f.controller.load();
  f.controller.setIdentity(client, "session"); assert.equal(f.controller.getState().options, null);
});
test("report UI verifies exact filters and normalizes multi-value inputs deterministically", async () => {
  const f = fixture(); f.controller.setIdentity(identity(), "session"); await f.controller.load();
  const result = await f.controller.query({ ...filters, taskIds: "TASK-B, TASK-A, TASK-B" });
  assert.deepEqual(result.filters.taskIds, ["TASK-A", "TASK-B"]);
  assert.equal(f.controller.getState().report.complete, true);
});
test("ordinary Assignee cannot request Team scope even with a forged form value", async () => {
  const f = fixture(); f.controller.setIdentity(identity(), "session"); await f.controller.load();
  await f.controller.query({ ...filters, scope: "TEAM" });
  assert.equal(f.calls.length, 1); assert.match(f.controller.getState().error, /Admin/);
});
test("unconfigured or incomplete report responses never appear as zero success", async () => {
  const f = fixture(); f.controller.setIdentity(identity(), "session"); f.controls.available = false; await f.controller.load();
  await f.controller.query(filters); assert.equal(f.controller.getState().report, null); assert.equal(f.calls.length, 1);
  f.controls.available = true; await f.controller.load(); f.controls.incomplete = true;
  await f.controller.query(filters); assert.equal(f.controller.getState().report, null);
});
test("report export requires exact current displayed hash and scope", async () => {
  const f = fixture(); f.controller.setIdentity(identity(), "session"); await f.controller.load(); await f.controller.query(filters);
  await f.controller.exportReport("CSV"); assert.equal(f.downloads.length, 2);
  assert.equal(f.downloads[0].reportId, "opaque-snapshot");
  f.controls.hash = "b".repeat(64); await f.controller.exportReport("PDF");
  assert.equal(f.downloads.length, 3); assert.match(f.controller.getState().error, /match/);
});
test("foreign response and late results after identity switch are discarded", async () => {
  const f = fixture(); f.controller.setIdentity(identity(), "session"); await f.controller.load();
  f.controls.foreign = true; await f.controller.query(filters); assert.equal(f.controller.getState().report, null);
  let resolve; f.controls.response = new Promise(done => { resolve = done; });
  const pending = f.controller.load(); f.controller.setIdentity(client, "new-session");
  resolve({ erpSite: SITE, erpUser: USER, available: true, scopes: ["OWN"] }); await pending;
  assert.equal(f.controller.getState().options, null); assert.equal(f.controller.getState().authorized, false);
});
test("report UI escapes native user/application labels and renders distinct financial states", () => {
  const html = renderSupportReports({ authorized: true, admin: false, options: { available: true, categories: [] },
    report: { filters, generatedAt: "now", reportHash: "a".repeat(64), entries: [{ erpUser: "<script>alert(1)</script>",
      company: "C", projectId: "P", taskId: "T", application: { name: "<img onerror=x>", category: "WEB" },
      draftSeconds: 1, submittedSeconds: 2, pendingSeconds: 3, needsReviewSeconds: 4 }],
      totals: { draftSeconds: 1, submittedSeconds: 2, pendingSeconds: 3, needsReviewSeconds: 4,
        seconds: 3, erpStoredSeconds: 3, erpRoundingDifferenceSeconds: 0 } } });
  assert.ok(!html.includes("<script>")); assert.ok(!html.includes("<img "));
  assert.match(html, /Needs Review/); assert.match(html, /Export CSV/); assert.ok(!html.includes('value="TEAM"'));
});
