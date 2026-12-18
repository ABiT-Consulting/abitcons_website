import test from "node:test";
import assert from "node:assert/strict";
import { createSupportOwnTimeReader } from "../server/support-own-time.js";
const SITE = "https://erp.fixture.test", USER = "engineer@example.test";
const scope = { erpSite: SITE, erpUser: USER, taskIds: ["TASK-1", "TASK-2", "TASK-ZERO"] };
function fixture(options = {}) {
  const docs = [
    { name: "TS-A", employee: "EMP-1", company: "Fixture Company", docstatus: 0, time_logs: [{ name: "LINE-A", task: "TASK-1", hours: 1 }] },
    { name: "TS-B", employee: "EMP-1", company: "Fixture Company", docstatus: 1, time_logs: [{ name: "LINE-B", task: "TASK-1", hours: 0.25 }, { name: "LINE-C", task: "TASK-2", hours: 0.5 }] },
    { name: "TS-C", employee: "EMP-1", company: "Fixture Company", docstatus: 0, time_logs: [{ name: "LINE-D", task: "UNREQUESTED", hours: 100 }] },
  ];
  const calls = [], providers = {
    authorize: async input => ({ verified: true, erpSite: SITE, erpUser: input.erpUser,
      employee: { name: "EMP-1", user_id: input.erpUser, company: "Fixture Company" } }),
    listTimesheetsPage: async (_scope, query) => { calls.push(query); return { rows: docs.slice(query.offset, query.offset + query.limit), total: docs.length }; },
    readTimesheet: async (_scope, id) => docs.find(doc => doc.name === id),
    ...options,
  };
  return { docs, calls, providers, read: createSupportOwnTimeReader({ erpSite: SITE, providers, pageSize: 2, maxPages: 4 }) };
}
test("W10 own-time reads all ERP pages and includes verified zero without Task-wide totals", async () => {
  const f = fixture(); const result = await f.read(scope);
  assert.deepEqual(result.entries, [{ erpTaskId: "TASK-1", seconds: 4500 }, { erpTaskId: "TASK-2", seconds: 1800 }, { erpTaskId: "TASK-ZERO", seconds: 0 }]);
  assert.equal(result.complete, true); assert.deepEqual(f.calls.map(x => x.offset), [0, 2]);
  assert.ok(f.calls.every(x => x.employee === "EMP-1" && x.orderBy === "name asc"));
  assert.deepEqual(result.native, { documents: 3, drafts: 2, submitted: 1, cancelledDuringRead: 0 });
});
test("W10 own-time missing exact Employee never fabricates zero", async () => {
  const f = fixture({ authorize: async () => ({ verified: true, erpSite: SITE, erpUser: USER, employee: null }) });
  await assert.rejects(() => f.read(scope), { status: 503 }); assert.equal(f.calls.length, 0);
});
test("W10 own-time cross-user/native Employee, duplicates and truncated pages fail closed", async () => {
  for (const change of [
    f => { f.docs[0].employee = "OTHER"; },
    f => { f.docs[1].name = f.docs[0].name; },
    f => { f.providers.listTimesheetsPage = async () => ({ rows: [], total: 10 }); },
    f => { f.providers.listTimesheetsPage = async () => ({ rows: null }); },
    f => { f.docs[0].time_logs[0].hours = ""; },
    f => { f.docs[0].time_logs.push({ ...f.docs[0].time_logs[0] }); },
  ]) { const f = fixture(); change(f); await assert.rejects(() => f.read(scope), { status: 503 }); }
});
test("W10 own-time native read errors never return partial totals", async () => {
  const f = fixture({ readTimesheet: async () => { throw Object.assign(new Error("ERP unavailable"), { status: 502 }); } });
  await assert.rejects(() => f.read(scope), { status: 502 });
});
test("W10 own-time final authorization recheck prevents stale mapping disclosure", async () => {
  let checks = 0;
  const f = fixture({ authorize: async input => ({ verified: true, erpSite: SITE, erpUser: input.erpUser,
    employee: { name: ++checks === 1 ? "EMP-1" : "EMP-2", user_id: input.erpUser, company: "Fixture Company" } }) });
  await assert.rejects(() => f.read(scope), { status: 403 });
});
test("W10 own-time excludes a natively cancelled document observed during detail read", async () => {
  const f = fixture();
  f.providers.readTimesheet = async (_scope, id) => ({ ...f.docs.find(doc => doc.name === id), ...(id === "TS-A" ? { docstatus: 2 } : {}) });
  const result = await f.read(scope);
  assert.equal(result.entries[0].seconds, 900); assert.equal(result.native.cancelledDuringRead, 1);
});
test("W10 own-time site mismatch and duplicate Task scope are denied", async () => {
  const f = fixture();
  await assert.rejects(() => f.read({ ...scope, erpSite: "https://other.fixture.test" }), { status: 401 });
  await assert.rejects(() => f.read({ ...scope, taskIds: ["TASK-1", "TASK-1"] }), { status: 401 });
});

test("own-time includes all historical Employee/company mappings without sharing another user's totals", async () => {
  const f = fixture();
  f.docs.push({ name: "TS-OTHER-COMPANY", employee: "EMP-2", company: "Other Company", docstatus: 1,
    time_logs: [{ name: "LINE-OTHER", task: "TASK-2", hours: 2 }] });
  f.providers.authorize = async () => ({ verified: true, erpSite: SITE, erpUser: USER, employees: [
    { name: "EMP-1", user_id: USER, company: "Fixture Company" }, { name: "EMP-2", user_id: USER, company: "Other Company" }] });
  f.providers.listTimesheetsPage = async (_scope, query) => {
    const rows = f.docs.filter(doc => doc.employee === query.employee);
    return { rows: rows.slice(query.offset, query.offset + query.limit), total: rows.length };
  };
  const result = await f.read(scope);
  assert.equal(result.entries.find(row => row.erpTaskId === "TASK-2").seconds, 9000);
  f.docs[3].company = "Wrong Company";
  await assert.rejects(() => f.read(scope), { status: 503 });
});
test("own-time rejects cross-company full document drift and duplicate Employee mappings", async () => {
  const f = fixture();
  f.providers.readTimesheet = async (_scope, id) => ({ ...f.docs.find(doc => doc.name === id), company: "Foreign" });
  await assert.rejects(() => f.read(scope), { status: 503 });
  f.providers.authorize = async () => ({ verified: true, erpSite: SITE, erpUser: USER, employees: [
    { name: "EMP-1", user_id: USER, company: "Fixture Company" }, { name: "EMP-1", user_id: USER, company: "Fixture Company" }] });
  await assert.rejects(() => f.read(scope), { status: 503 });
});


test("own-time batch reads preserve exact identity and complete totals without serial rereads", async () => {
  const f = fixture(); let batches = 0;
  f.providers.readTimesheet = async () => { throw new Error("serial fallback must not run"); };
  f.providers.readTimesheets = async (input, ids) => {
    batches++; assert.equal(input.erpUser, USER); assert.deepEqual(ids, ["TS-A","TS-B","TS-C"]);
    return ids.map(id => f.docs.find(doc => doc.name === id));
  };
  const result = await f.read(scope);
  assert.equal(result.entries[0].seconds, 4500); assert.equal(batches, 1);
});
test("own-time malformed, reordered or foreign batch documents fail closed", async () => {
  for (const transform of [docs => docs.slice(1), docs => [...docs].reverse(),
    docs => docs.map((doc, i) => i ? doc : {...doc, employee:"FOREIGN"})]) {
    const f = fixture(); f.providers.readTimesheets = async () => transform(f.docs);
    await assert.rejects(() => f.read(scope), {status:503,complete:false});
  }
});
