import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSupportNativeAssignmentHistory, supportNativeRevisionUpperBound } from "../server/support-native-assignment-history.js";
import { configuredSupportAssignmentHistory } from "../server/support-assignment-history-config.js";

const SITE = "https://native-revision.test", USER = "assignee@native.test";
const NOW = Date.parse("2026-12-03T14:00:00Z");
const config = () => ({ version: 1, mode: "NATIVE_REVISION", environment: "DEV", erpSite: SITE,
  reviewed: true, reviewId: "review-native-revision", reviewedBy: "reviewer@native.test",
  sourceId: "native-erp-document-revisions", evidenceId: "native-source-review",
  expiresAt: "2027-01-01T00:00:00Z", nativeTimeZone: "America/Adak",
  approvedProjectIds: ["PROJECT-A"], approvedCompanyIds: ["Company A"], approvedUserIds: [USER] });
const scope = () => ({ erpSite: SITE, erpUser: USER, taskId: "TASK-A", projectId: "PROJECT-A", company: "Company A",
  fromMs: Date.parse("2026-12-03T12:00:00Z"), toMs: Date.parse("2026-12-03T13:00:00Z") });
function fixture() {
  let now = NOW, changed = false, listed = 1;
  const revision = { creation: "2026-12-01 00:00:00.123456", modified: "2026-12-01 00:00:00.123456" };
  const docs = {
    assignment: { name: "TODO-A", reference_type: "Task", reference_name: "TASK-A", allocated_to: USER, status: "Open", ...revision },
    task: { name: "TASK-A", project: "PROJECT-A", ...revision },
    project: { name: "PROJECT-A", company: "Company A", ...revision },
  };
  const schema = { verified: true, reviewed: true, erpSite: SITE, timeZone: "America/Adak", revision: "native-v1" };
  const providers = {
    listAssignments: async () => ({ complete: true, rows: Array.from({ length: listed }, () => structuredClone(docs.assignment)) }),
    readAssignment: async () => structuredClone(docs.assignment),
    readTask: async () => structuredClone(docs.task),
    readProject: async () => structuredClone(docs.project),
    readNativeTimeSchema: async () => structuredClone(schema),
  };
  const adapter = createSupportNativeAssignmentHistory({ configuration: config(), erpSite: SITE, providers,
    now: () => now, assertConfiguration: () => { if (changed) throw Error("policy changed"); } });
  return { adapter, docs, schema, providers, now: value => { now = value; },
    changed: () => { changed = true; }, listed: value => { listed = value; } };
}

test("native revision proof covers only the unchanged finite native interval and can be rechecked before dispatch", async () => {
  const f = fixture(), proof = await f.adapter.read(scope());
  assert.equal(proof.verified, true); assert.equal(proof.complete, true); assert.equal(proof.mode, "NATIVE_REVISION");
  assert.equal(proof.coverage.fromMs, Date.parse("2026-12-01T10:00:00.124Z"));
  assert.equal(proof.coverage.toMs, NOW);
  assert.equal(proof.intervals.length, 1);
  assert.equal(await f.adapter.revalidate(proof), true);
  await assert.rejects(f.adapter.revalidate(structuredClone(proof)), /Only this verified native revision proof/);
});

test("native microseconds round upward and ambiguous or nonexistent local revisions never authorize time", () => {
  assert.equal(supportNativeRevisionUpperBound("2026-12-03 02:00:00.123456", "America/Adak"),
    Date.parse("2026-12-03T12:00:00.124Z"));
  assert.equal(supportNativeRevisionUpperBound("2026-12-03 02:00:00.123000", "America/Adak"),
    Date.parse("2026-12-03T12:00:00.123Z"));
  assert.throws(() => supportNativeRevisionUpperBound("2026-11-01 01:30:00.000001", "America/New_York"),
    { code: "NATIVE_DATETIME_AMBIGUOUS" });
  assert.throws(() => supportNativeRevisionUpperBound("2026-03-08 02:30:00.000001", "America/New_York"),
    { code: "NATIVE_DATETIME_NONEXISTENT" });
});

test("whole manual interval cannot precede even a microsecond of the latest native revision", async () => {
  for (const type of ["assignment", "task", "project"]) {
    const f = fixture(); f.docs[type].modified = "2026-12-03 02:00:00.000001";
    await assert.rejects(f.adapter.read(scope()), { code: "HISTORICAL_ASSIGNMENT_UNVERIFIED" });
    assert.equal((await f.adapter.read({ ...scope(), fromMs: scope().fromMs + 1 })).verified, true);
  }
});

test("changed ToDo, Task, Project, identity, lifecycle or native schema fail the final proof without inventing history", async () => {
  const mutations = [
    f => { f.docs.assignment.status = "Closed"; },
    f => { f.docs.assignment.allocated_to = "another@native.test"; },
    f => { f.docs.assignment.name = "TODO-REASSIGNED"; },
    f => { f.docs.assignment.modified = "2026-12-03 00:00:00"; },
    f => { f.docs.task.project = "PROJECT-OTHER"; },
    f => { f.docs.task.modified = "2026-12-03 00:00:00"; },
    f => { f.docs.project.company = "Company B"; },
    f => { f.docs.project.modified = "2026-12-03 00:00:00"; },
    f => { f.schema.revision = "native-v2"; },
    f => { f.schema.timeZone = "UTC"; },
    f => { f.listed(0); }, f => { f.listed(2); },
  ];
  for (const mutate of mutations) {
    const f = fixture(), proof = await f.adapter.read(scope()); mutate(f);
    await assert.rejects(f.adapter.revalidate(proof), { code: "HISTORICAL_ASSIGNMENT_UNVERIFIED" });
  }
});

test("incomplete native pages, native failures, unreviewed scope and changed private policy remain closed", async () => {
  const f = fixture();
  for (const override of [{ erpSite: "https://foreign.test" }, { erpUser: "other@native.test" },
    { projectId: "PROJECT-B" }, { company: "Company B" }, { toMs: NOW + 1 },
    { fromMs: Date.parse("2026-11-30T12:00:00Z") }]) {
    await assert.rejects(f.adapter.read({ ...scope(), ...override }), { code: "HISTORICAL_ASSIGNMENT_UNVERIFIED" });
  }
  f.providers.listAssignments = async () => ({ complete: false, rows: [f.docs.assignment] });
  await assert.rejects(f.adapter.read(scope()), { code: "HISTORICAL_ASSIGNMENT_UNVERIFIED" });
  f.providers.listAssignments = async () => { throw Object.assign(Error("native denied"), { status: 403 }); };
  await assert.rejects(f.adapter.read(scope()), { status: 403 });
  const changed = fixture(); changed.changed();
  await assert.rejects(changed.adapter.read(scope()), /policy changed/);
  const expired = fixture(); expired.now(Date.parse("2027-01-01T00:00:01Z"));
  await assert.rejects(expired.adapter.read(scope()), /expired/);
});

test("existing private history reference explicitly opts into native revision mode and remains pinned", async () => {
  const f = fixture(), dir = mkdtempSync(join(tmpdir(), "support-native-history-")), path = join(dir, "policy.json");
  try {
    writeFileSync(path, JSON.stringify(config()), { mode: 0o600 });
    const factory = configuredSupportAssignmentHistory(path, { expectedEnvironment: "DEV", now: () => NOW });
    const adapter = factory({ erpSite: SITE, nativeReaders: f.providers });
    assert.equal(adapter.reviewed, true);
    assert.equal((await adapter.read(scope())).mode, "NATIVE_REVISION");
    const wrong = configuredSupportAssignmentHistory(path, { expectedEnvironment: "PRODUCTION", now: () => NOW });
    assert.equal(wrong({ erpSite: SITE, nativeReaders: f.providers }), null);
    writeFileSync(path, JSON.stringify({ ...config(), evidenceId: "changed-reference" }));
    await assert.rejects(adapter.read(scope()), /policy changed|Policy changed/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
