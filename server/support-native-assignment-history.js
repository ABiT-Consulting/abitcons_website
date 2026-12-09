import { createHash } from "node:crypto";
import { parseNativeDateTime } from "./support-native-time.js";

const issued = new WeakMap();
const fields = Object.freeze({
  assignment: ["name", "reference_type", "reference_name", "allocated_to", "status", "creation", "modified"],
  task: ["name", "project", "creation", "modified"],
  project: ["name", "company", "creation", "modified"],
});
const exact = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const ids = value => Array.isArray(value) && value.length > 0 && value.every(exact) &&
  new Set(value).size === value.length;
const fail = message => { throw Object.assign(new Error(message),
  { status: 409, code: "HISTORICAL_ASSIGNMENT_UNVERIFIED" }); };
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const freeze = value => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
};
const pick = (doc, type) => Object.fromEntries(fields[type].map(key => [key, doc?.[key]]));
const timeText = value => typeof value === "string" &&
  /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));

/** An upper bound preserves native microseconds: never round a revision earlier. */
export function supportNativeRevisionUpperBound(value, timeZone) {
  const match = typeof value === "string" &&
    value.match(/^(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?$/);
  if (!match) fail("The native revision timestamp is missing or malformed.");
  const fraction = (match[2] || "").padEnd(6, "0");
  const milliseconds = parseNativeDateTime(match[1] + "." + fraction.slice(0, 3), timeZone);
  return milliseconds + (/[1-9]/.test(fraction.slice(3)) ? 1 : 0);
}

/**
 * A bounded proof of the current unchanged native revision, never a reconstruction
 * of earlier assignment history. No native/local write or actor impersonation.
 */
export function createSupportNativeAssignmentHistory({ configuration, erpSite, providers,
  assertConfiguration = () => {}, now = Date.now } = {}) {
  const config = structuredClone(configuration);
  const keys = ["version", "mode", "environment", "erpSite", "reviewed", "reviewId", "reviewedBy",
    "sourceId", "evidenceId", "expiresAt", "nativeTimeZone", "approvedProjectIds", "approvedCompanyIds", "approvedUserIds"];
  if (!config || Object.keys(config).some(key => !keys.includes(key)) || config.version !== 1 ||
      config.mode !== "NATIVE_REVISION" || !["DEV", "PRODUCTION"].includes(config.environment) ||
      config.erpSite !== erpSite || config.reviewed !== true ||
      ![config.reviewId, config.reviewedBy, config.sourceId, config.evidenceId, config.nativeTimeZone].every(exact) ||
      !timeText(config.expiresAt) || Date.parse(config.expiresAt) <= now() ||
      !ids(config.approvedProjectIds) || !ids(config.approvedCompanyIds) ||
      config.approvedUserIds !== undefined && !ids(config.approvedUserIds) ||
      !["listAssignments", "readAssignment", "readTask", "readProject", "readNativeTimeSchema"]
        .every(key => typeof providers?.[key] === "function")) {
    fail("A reviewed current native-revision policy and exact native readers are required.");
  }
  try { new Intl.DateTimeFormat("en", { timeZone: config.nativeTimeZone }).format(new Date()); }
  catch { fail("The reviewed native revision timezone is invalid."); }
  freeze(config);
  const configRevision = hash(config);
  const assertCurrent = () => {
    assertConfiguration();
    if (Date.parse(config.expiresAt) <= now()) fail("The native revision review has expired.");
  };
  const checkScope = scope => {
    assertCurrent();
    if (!scope || scope.erpSite !== erpSite ||
        ![scope.erpUser, scope.taskId, scope.projectId, scope.company].every(exact) ||
        !Number.isSafeInteger(scope.fromMs) || !Number.isSafeInteger(scope.toMs) ||
        scope.fromMs < 0 || scope.toMs <= scope.fromMs || scope.toMs > now() ||
        !config.approvedProjectIds.includes(scope.projectId) ||
        !config.approvedCompanyIds.includes(scope.company) ||
        config.approvedUserIds && !config.approvedUserIds.includes(scope.erpUser)) {
      fail("Manual time needs an exact reviewed actor, Task, Project, Company and past interval.");
    }
  };
  const inspect = async (scope, assignmentId = null) => {
    checkScope(scope);
    const schema = await providers.readNativeTimeSchema();
    if (schema?.verified !== true || schema.reviewed !== true || schema.erpSite !== erpSite ||
        schema.timeZone !== config.nativeTimeZone || !exact(schema.revision)) {
      fail("The installed native revision timezone has changed or is unverified.");
    }
    const listed = await providers.listAssignments(scope);
    if (listed?.complete !== true || !Array.isArray(listed.rows) || listed.rows.length !== 1) {
      fail("Exactly one complete current native Task assignment is required for recent manual time.");
    }
    const selected = listed.rows[0];
    if (!exact(selected?.name) || assignmentId && selected.name !== assignmentId) {
      fail("The original native assignment is no longer current.");
    }
    const [assignment, task, project] = await Promise.all([
      providers.readAssignment(selected.name), providers.readTask(scope.taskId), providers.readProject(scope.projectId),
    ]);
    const snapshot = { assignment: pick(assignment, "assignment"), task: pick(task, "task"),
      project: pick(project, "project"), schemaRevision: schema.revision, nativeTimeZone: schema.timeZone };
    const a = snapshot.assignment, t = snapshot.task, p = snapshot.project;
    if (a.name !== selected.name || a.reference_type !== "Task" || a.reference_name !== scope.taskId ||
        a.allocated_to !== scope.erpUser || a.status !== "Open" ||
        selected.reference_type !== a.reference_type || selected.reference_name !== a.reference_name ||
        selected.allocated_to !== a.allocated_to || selected.status !== a.status ||
        selected.modified !== a.modified || selected.creation !== a.creation ||
        t.name !== scope.taskId || t.project !== scope.projectId ||
        p.name !== scope.projectId || p.company !== scope.company) {
      fail("Native assignment, Task, Project or Company changed during manual-time verification.");
    }
    const revisions = [];
    for (const doc of [a, t, p]) {
      const created = supportNativeRevisionUpperBound(doc.creation, schema.timeZone);
      const modified = supportNativeRevisionUpperBound(doc.modified, schema.timeZone);
      if (modified < created || modified > now()) fail("Native revision chronology is inconsistent.");
      revisions.push(modified);
    }
    const fromMs = Math.max(...revisions), toMs = now();
    if (scope.fromMs < fromMs || scope.toMs > toMs) {
      fail("This manual interval predates the current native assignment/scope revision; reviewed historical evidence is required.");
    }
    checkScope(scope);
    return { snapshot, fromMs, toMs };
  };
  const read = async scope => {
    const captured = await inspect(scope);
    const again = await inspect(scope, captured.snapshot.assignment.name);
    if (hash(captured.snapshot) !== hash(again.snapshot)) fail("Native revisions changed while proving the manual interval.");
    const revision = "native-revision:" + hash([configRevision, captured.snapshot]);
    const proof = freeze({
      verified: true, complete: true, mode: "NATIVE_REVISION", erpSite, erpUser: scope.erpUser,
      taskId: scope.taskId, projectId: scope.projectId, company: scope.company,
      sourceId: config.sourceId, evidenceId: config.evidenceId, revision, sourceTimeZone: config.nativeTimeZone,
      capturedAt: new Date(again.toMs).toISOString(),
      coverage: { fromMs: again.fromMs, toMs: again.toMs, complete: true },
      intervals: [{ sourceId: "ToDo:" + captured.snapshot.assignment.name + ":" + revision,
        fromMs: again.fromMs, toMs: again.toMs }],
    });
    issued.set(proof, { owner: revalidate, scope: { ...scope }, snapshotHash: hash(captured.snapshot),
      assignmentId: captured.snapshot.assignment.name });
    return proof;
  };
  const revalidate = async proof => {
    const original = issued.get(proof);
    if (!original || original.owner !== revalidate) fail("Only this verified native revision proof may authorize dispatch.");
    const current = await inspect(original.scope, original.assignmentId);
    if (hash(current.snapshot) !== original.snapshotHash) {
      fail("The native assignment or scope revision changed before the Timesheet dispatch.");
    }
    return true;
  };
  return Object.freeze({ reviewed: true, mode: "NATIVE_REVISION", read, revalidate,
    summary: freeze({ environment: config.environment, erpSite, reviewId: config.reviewId,
      sourceId: config.sourceId, evidenceId: config.evidenceId, nativeTimeZone: config.nativeTimeZone,
      expiresAt: config.expiresAt, scope: "CURRENT_UNCHANGED_NATIVE_REVISION_ONLY" }) });
}
