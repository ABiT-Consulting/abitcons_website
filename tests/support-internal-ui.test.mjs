import test from "node:test";
import assert from "node:assert/strict";
import {
  supportWorkspaceAccess, supportTabFor, supportMyTaskCatalog, supportMyTasksNotice,
  filterSupportMyTasks, renderSupportMyTasks, loadVerifiedSupportWorkspace,
} from "../src/support-staff-ui.js";
import { renderSupportAdminDashboard } from "../src/support-dashboard-ui.js";
import {
  canCreateSupportInternalTask, internalApplicationsForProject, canStartSupportInternalTask,
  buildSupportInternalPayload, createSupportInternalController, renderSupportInternalTask, internalOutcomeFinished,
} from "../src/support-internal-ui.js";

const requestId = "11111111-1111-4111-8111-111111111111";
const nextId = "22222222-2222-4222-8222-222222222222";
const staff = { accountKind: "Staff", roles: ["Assignee"], capabilities: ["staff:tasks:read", "staff:task:create", "staff:time:record"], erpUser: "worker@example.test" };
const admin = { ...staff, roles: ["Assignee", "Admin"], capabilities: [...staff.capabilities, "admin:manage"] };
const client = { accountKind: "Client", roles: ["Client"], capabilities: ["client:portal", "client:task:create"], erpUser: "client@example.test" };
const task = { id: "TASK-1", erpTaskId: "TASK-1", title: "Internal review", projectId: "PROJECT-A", projectName: "Project A", company: "COMPANY-A",
  application: { id: "APP-A", code: "APP_A", name: "Application A" }, origin: "INTERNAL", source: "INTERNAL", status: "Open", priority: "High",
  dueDate: "2026-12-04", available: true, ownTimeSeconds: null, ownTimeStatus: "unavailable", assignedTo: staff.erpUser };
const taskCatalog = (identity = staff) => ({
  erpUser: identity.erpUser, erpSite: "https://erp.example.test", schemaVersion: 1, revision: "catalog-revision-1",
  status: "complete", complete: true, freshness: "fresh", readOnly: false, verifiedAt: "2026-12-02T10:00:00Z", tasks: [{ ...task }],
  projects: [{ id: "PROJECT-A", name: "Project A", company: "COMPANY-A", canCreate: true }], missingTaskIds: [], missingProjectIds: [], errors: [],
});
const internalOptions = (identity = staff, patch = {}) => ({
  ...identity, projects: [{ id: "PROJECT-A", name: "Project A", company: "COMPANY-A" }, { id: "PROJECT-B", name: "Project B", company: "COMPANY-B" }],
  applications: [
    { id: "APP-A", code: "APP_A", name: "Application A", company: "COMPANY-A", state: "ACTIVE", projectIds: ["PROJECT-A"] },
    { id: "APP-B", code: "APP_B", name: "Application B", company: "COMPANY-B", state: "ACTIVE", projectIds: ["PROJECT-B"] },
    { id: "APP-OLD", name: "Archived", company: "COMPANY-A", state: "ARCHIVED", projectIds: ["PROJECT-A"] },
    { id: "UNCLASSIFIED", name: "Unclassified", isSystem: true, state: "ACTIVE", company: "COMPANY-A", projectIds: ["PROJECT-A"] },
  ],
  assignees: [{ erpUser: staff.erpUser, fullName: "Current Worker" }, { erpUser: "other@example.test", fullName: "Other Eligible Staff" }],
  timerAvailable: false, creationAvailable: true, catalog: taskCatalog(identity), ...patch,
});
const draftValues = (patch = {}) => ({
  subject: "Review support implementation", details: "Authorized internal task", projectId: "PROJECT-A", applicationId: "APP-A",
  priority: "Medium", dueDate: null, assignee: staff.erpUser, ...patch,
});
const outcome = (patch = {}) => ({
  requestId, taskId: "TASK-CREATED", creation: { status: "CREATED" }, binding: { status: "BOUND" },
  assignment: { status: "CONFIRMED", assignee: staff.erpUser, creatorAssigned: true },
  timer: { status: "NOT_REQUESTED" }, retryActions: [], message: "Task created and assigned.", ...patch,
});
const pendingCreation = (patch = {}) => outcome({
  taskId: null, creation: { status: "PENDING", error: "Task creation has not been sent to ERP." },
  binding: { status: "PENDING" },
  assignment: { status: "PENDING", assignee: staff.erpUser, creatorAssigned: false },
  timer: { status: "NOT_REQUESTED" }, retryActions: ["create"],
  message: "Retry this same request when the service is available.", ...patch,
});
const memoryStorage = () => {
  const records = new Map();
  return { records, getItem: key => records.get(key) || null, setItem: (key, value) => records.set(key, value), removeItem: key => records.delete(key) };
};
const deferred = () => {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
};
async function ready({ identity = staff, options = internalOptions(identity), request = async () => outcome(),
  storage = memoryStorage(), newRequestId = () => requestId, onAccessLost } = {}) {
  const controller = createSupportInternalController({
    request: (path, args) => path === "/api/support/internal-task-options" ? Promise.resolve(options) : request(path, args),
    storage, newRequestId, onAccessLost,
  });
  controller.setIdentity(identity, "session-current");
  await controller.load();
  return { controller, storage };
}

test("Internal task route requires verified Staff creation capability and never changes Client routes", () => {
  assert.equal(supportTabFor(supportWorkspaceAccess(client), "internal-task"), "dashboard");
  assert.equal(canCreateSupportInternalTask({ ...client, isSupportAdmin: true }), false);
  assert.equal(supportWorkspaceAccess(client).canCreateClientTask, true);
  assert.equal(supportTabFor(supportWorkspaceAccess(staff), "internal-task"), "internal-task");
  assert.equal(supportTabFor(supportWorkspaceAccess(admin), "internal-task"), "internal-task");
  const readOnlyStaff = { ...staff, capabilities: ["staff:tasks:read"] };
  assert.equal(canCreateSupportInternalTask(readOnlyStaff), false);
  assert.equal(supportTabFor(supportWorkspaceAccess(readOnlyStaff), "internal-task"), "dashboard");
});

test("My Tasks filters consume only the shared catalog and render explicit revision and verified own time", () => {
  const catalog = taskCatalog();
  catalog.tasks.push({ ...task, id: "TASK-2", erpTaskId: "TASK-2", title: "Client request", application: null, source: "CLIENT_TICKET",
    origin: "CLIENT_TICKET", status: "Completed", priority: "Low", ownTimeSeconds: 0, ownTimeStatus: "verified" });
  const wrapper = { ...staff, catalog, tasks: [{ id: "NOT-IN-CATALOG", title: "Unrelated legacy row" }] };
  assert.deepEqual(filterSupportMyTasks(catalog, { query: "application a", project: "PROJECT-A", application: "APP-A", source: "INTERNAL", status: "Open", priority: "High" }).map(row => row.id), ["TASK-1"]);
  assert.deepEqual(filterSupportMyTasks(catalog, { application: "unclassified" }).map(row => row.id), ["TASK-2"]);
  const html = renderSupportMyTasks(wrapper, staff);
  assert.match(html, /catalog-revision-1/);
  assert.match(html, /Catalog: complete/);
  assert.match(html, /Unavailable/);
  assert.match(html, /0h 0m 0s/);
  assert.doesNotMatch(html, /NOT-IN-CATALOG|Unrelated legacy row/);
  assert.match(html, /New Internal Task/);
});

test("Incomplete or failed catalogs never become successful empty states or clean Admin previews", () => {
  const catalog = { ...taskCatalog(admin), tasks: [], status: "error", freshness: "stale", readOnly: true,
    missingTaskIds: ["TASK-MISSING"], missingProjectIds: ["PROJECT-MISSING"], errors: ["Assignment source could not be verified."] };
  const wrapper = { ...admin, catalog, tasks: [] };
  const html = renderSupportMyTasks(wrapper, admin);
  assert.match(html, /TASK-MISSING/);
  assert.match(html, /PROJECT-MISSING/);
  assert.match(html, /A complete assigned task list is not available/);
  assert.doesNotMatch(html, /No tasks are currently assigned/);
  const preview = renderSupportAdminDashboard({ tasks: [], companies: [], projects: [] }, admin,
    { tasks: [], error: supportMyTasksNotice(wrapper) });
  assert.match(preview, /Assignment source could not be verified/);
  assert.doesNotMatch(preview.split("My assigned tasks")[1], /No ERP tasks assigned/);
  assert.equal(supportMyTasksNotice({ catalog: taskCatalog() }), "");
});

test("Legacy task responses stay explicitly unverified and cannot invent complete catalog or own-time evidence", () => {
  const wrapper = { tasks: [{ id: "LEGACY-1", title: "<script>unsafe</script>", stage: "Open", ownTimeSeconds: 0 }] };
  const catalog = supportMyTaskCatalog(wrapper);
  assert.equal(catalog.status, "unverified");
  assert.equal(catalog.readOnly, true);
  assert.equal(catalog.tasks[0].ownTimeSeconds, null);
  const html = renderSupportMyTasks(wrapper, staff);
  assert.match(html, /Catalog: unverified/);
  assert.match(html, /data-staff-open-task="LEGACY-1" disabled/);
  assert.doesNotMatch(html, /<script>|0h 0m 0s/);
});

test("A catalog for a different canonical ERP principal rejects the workspace response", async () => {
  await assert.rejects(loadVerifiedSupportWorkspace(async path => path.endsWith("my-tasks")
    ? { ...staff, catalog: { ...taskCatalog(), erpUser: "other@example.test" } } : staff),
  { status: 409, code: "SUPPORT_ROLE_CHANGED" });
});

test("Creation payload enforces exact project/application scope and ordinary Assignee self assignment", () => {
  const options = internalOptions();
  assert.deepEqual(internalApplicationsForProject(options, "PROJECT-A").map(item => item.id), ["APP-A"]);
  const payload = buildSupportInternalPayload(draftValues(), staff, options, requestId);
  assert.equal(payload.assignee, staff.erpUser);
  assert.equal(payload.start, false);
  assert.equal(payload.requestId, requestId);
  for (const [patch, message] of [
    [{ assignee: "other@example.test" }, /own ERP account/],
    [{ applicationId: "APP-B" }, /linked to this project/],
    [{ applicationId: "UNCLASSIFIED" }, /active application/],
    [{ applicationId: "APP-OLD" }, /active application/],
    [{ projectId: "UNASSIGNED-PROJECT" }, /available to your ERP account/],
    [{ subject: "abc" }, /4–180/],
    [{ details: "x".repeat(10001) }, /10,000/],
    [{ dueDate: "2026-02-30" }, /valid date/],
  ]) assert.throws(() => buildSupportInternalPayload(draftValues(patch), staff, options, requestId), message);
  assert.equal(buildSupportInternalPayload(draftValues({ assignee: "other@example.test" }), admin, internalOptions(admin), requestId).assignee, "other@example.test");
  assert.throws(() => buildSupportInternalPayload(draftValues({ assignee: "client@example.test" }), admin, internalOptions(admin), requestId), /eligible/);
});

test("Create and Start appears only for a verified timer and self assignment; unavailable native creation stays disabled", async () => {
  const disabledOptions = internalOptions(staff, { creationAvailable: false, unavailableReason: "Reviewed DEV creation target is not configured." });
  let posts = 0;
  const disabled = await ready({ options: disabledOptions, request: async () => { posts++; return outcome(); } });
  assert.equal(await disabled.controller.submit(draftValues(), false), false);
  assert.equal(posts, 0);
  const html = renderSupportInternalTask(disabled.controller.getState());
  assert.match(html, /Reviewed DEV creation target is not configured/);
  assert.match(html, /<fieldset disabled/);
  assert.doesNotMatch(html, /value="start"/);
  assert.equal(canStartSupportInternalTask(staff, internalOptions(), staff.erpUser), false);
  const enabled = await ready({ identity: admin, options: internalOptions(admin, { timerAvailable: true }) });
  assert.match(renderSupportInternalTask(enabled.controller.getState()), /value="start"/);
  enabled.controller.change(draftValues({ assignee: "other@example.test" }));
  assert.doesNotMatch(renderSupportInternalTask(enabled.controller.getState()), /value="start"/);
  assert.throws(() => buildSupportInternalPayload(draftValues({ assignee: "other@example.test" }), admin,
    internalOptions(admin, { timerAvailable: true }), requestId, true), /Timer start is unavailable/);
});

test("Creation success and follow-up failures remain separate, retain task ID and retry only the returned stage", async () => {
  for (const [stage, partial, retryAction] of [
    ["assignment", { binding: { status: "FAILED", error: "Application link is pending." }, assignment: { status: "PENDING", assignee: staff.erpUser, creatorAssigned: false },
      timer: { status: "PENDING" }, retryActions: ["assignment"] }, "assignment"],
    ["timer", { timer: { status: "PENDING", error: "Timer adapter temporarily unavailable." }, retryActions: ["start"] }, "start"],
  ]) {
    const calls = [];
    const { controller } = await ready({
      options: internalOptions(staff, { timerAvailable: true }),
      request: async (path, args) => {
        calls.push({ path, args });
        return path.endsWith("/retry") ? outcome({ timer: { status: "STARTED", id: "TIMER-1" } }) : outcome(partial);
      },
    });
    assert.equal(await controller.submit(draftValues(), true), true);
    assert.equal(controller.getState().knownTaskId, "TASK-CREATED");
    const html = renderSupportInternalTask(controller.getState());
    assert.match(html, /Task created: TASK-CREATED/);
    assert.match(html, new RegExp('data-internal-retry="' + retryAction + '"'));
    assert.equal(await controller.submit(draftValues(), true), false);
    assert.equal(await controller.retry(stage === "timer" ? "assignment" : "start"), false);
    assert.equal(await controller.retry(retryAction), true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].path, "/api/support/internal-tasks/" + requestId + "/retry");
    assert.deepEqual(calls[1].args.payload, { action: retryAction });
    assert.equal(controller.getState().knownTaskId, "TASK-CREATED");
    assert.equal(internalOutcomeFinished(controller.getState().outcome), true);
  }
});

test("Uncertain POST recovers across reload and only a verified missing record permits the identical original submission", async () => {
  const storage = memoryStorage();
  const originalPosts = [];
  let generated = 0;
  const first = await ready({ storage, newRequestId: () => { generated++; return requestId; },
    request: async (path, args) => { originalPosts.push(args.payload); throw new Error("Response lost"); } });
  assert.equal(await first.controller.submit(draftValues()), false);
  assert.equal(first.controller.getState().unknown, true);
  assert.equal(await first.controller.sendOriginal(), false);
  assert.equal(first.controller.newDraft(), false);
  assert.equal(originalPosts.length, 1);
  const stored = [...storage.records.values()][0];
  assert.doesNotMatch(stored, /session-current|sessionToken|capabilities/);
  assert.equal(JSON.parse(stored).erpUser, staff.erpUser);
  const recoveredPosts = [];
  const recovered = await ready({ storage, newRequestId: () => { generated++; return nextId; },
    request: async (path, args) => {
      if (!args) throw Object.assign(new Error("Unknown request"), { status: 404 });
      recoveredPosts.push(args.payload);
      return outcome();
    } });
  assert.equal(recovered.controller.getState().draft.requestId, requestId);
  assert.equal(recovered.controller.getState().notFound, true);
  assert.equal(generated, 1);
  assert.equal(await recovered.controller.sendOriginal(), true);
  assert.deepEqual(recoveredPosts, originalPosts);
  assert.equal(recovered.controller.getState().knownTaskId, "TASK-CREATED");
});

test("A durable uncertain request never retries Task creation or allows a new key", async () => {
  let posts = 0;
  const uncertain = outcome({ taskId: null, creation: { status: "UNCERTAIN" }, binding: { status: "PENDING" },
    assignment: { status: "PENDING", assignee: staff.erpUser, creatorAssigned: false }, retryActions: ["reconcile"] });
  const { controller } = await ready({ request: async () => { posts++; return uncertain; } });
  await controller.submit(draftValues());
  assert.equal(controller.getState().knownTaskId, null);
  assert.equal(await controller.sendOriginal(), false);
  assert.equal(controller.newDraft(), false);
  assert.equal(await controller.retry("assignment"), false);
  assert.equal(posts, 1);
  assert.match(renderSupportInternalTask(controller.getState()), /Task creation is not yet confirmed/);
});

test("Known task ID survives a failed retry and a missing status record, preventing duplicate creation", async () => {
  let creates = 0;
  const { controller } = await ready({ request: async (path, args) => {
    if (!args) throw Object.assign(new Error("Missing durable journal"), { status: 404 });
    if (path.endsWith("/retry")) throw new Error("Retry response lost");
    creates++;
    return outcome({ assignment: { status: "FAILED", error: "Assignment needs retry", assignee: staff.erpUser, creatorAssigned: false }, retryActions: ["assignment"] });
  } });
  await controller.submit(draftValues());
  assert.equal(await controller.retry("assignment"), false);
  assert.equal(await controller.retry("assignment"), false);
  assert.equal(await controller.checkStatus(), false);
  assert.equal(controller.getState().knownTaskId, "TASK-CREATED");
  assert.equal(controller.getState().notFound, false);
  assert.equal(await controller.sendOriginal(), false);
  assert.equal(creates, 1);
  assert.match(renderSupportInternalTask(controller.getState()), /Do not create another task/);
});

test("Recovery is principal-scoped and role or session changes clear visible state and ignore late results", async () => {
  const storage = memoryStorage();
  const pending = deferred();
  const first = await ready({ storage, request: async () => pending.promise });
  const submission = first.controller.submit(draftValues());
  first.controller.setIdentity(client, "client-session");
  assert.equal(renderSupportInternalTask(first.controller.getState()), "");
  assert.equal(first.controller.getState().submission, null);
  pending.resolve(outcome());
  assert.equal(await submission, false);
  assert.equal(renderSupportInternalTask(first.controller.getState()), "");
  const otherIdentity = { ...staff, erpUser: "other@example.test" };
  const other = await ready({ identity: otherIdentity, options: internalOptions(otherIdentity), storage,
    newRequestId: () => nextId, request: async () => { throw new Error("No status lookup should occur"); } });
  assert.equal(other.controller.getState().submission, null);
  assert.equal(other.controller.getState().draft.requestId, nextId);
  assert.equal(other.controller.getState().knownTaskId, null);
});

test("Options with a different principal or lost Staff capability clear the panel and request permission refresh", async () => {
  for (const options of [internalOptions({ ...staff, erpUser: "different@example.test" }), internalOptions(client)]) {
    let denied = 0;
    const { controller } = await ready({ options, onAccessLost: error => { assert.equal(error.status, 403); denied++; } });
    assert.equal(denied, 1);
    assert.equal(controller.getState().authorized, false);
    assert.equal(renderSupportInternalTask(controller.getState()), "");
  }
});

test("Unavailable or corrupted recovery storage prevents a new request from being sent", async () => {
  let posts = 0;
  const broken = { getItem: () => null, setItem: () => { throw new Error("Session storage full"); } };
  const first = await ready({ storage: broken, request: async () => { posts++; return outcome(); } });
  assert.equal(await first.controller.submit(draftValues()), false);
  assert.equal(posts, 0);
  const corrupt = { getItem: () => "{invalid", setItem: () => {} };
  const second = await ready({ storage: corrupt, request: async () => { posts++; return outcome(); } });
  assert.equal(second.controller.getState().draft, null);
  assert.equal(await second.controller.submit(draftValues()), false);
  assert.equal(second.controller.newDraft(), false);
  assert.match(renderSupportInternalTask(second.controller.getState()), /recovery could not be verified/);
  assert.equal(posts, 0);
});

test("Internal form keeps ordinary self-assignment, filters active applications and escapes entered text", async () => {
  const { controller } = await ready();
  controller.change(draftValues({ subject: '<img src=x onerror="bad()">', details: "</textarea><script>bad()</script>" }));
  let html = renderSupportInternalTask(controller.getState());
  assert.doesNotMatch(html, /<img|<script>|<select name="assignee"|value="APP-B"|value="APP-OLD"|value="UNCLASSIFIED"/);
  assert.match(html, /Assigned to your own ERP account/);
  assert.match(html, /value="APP-A"/);
  controller.change({ ...draftValues(), projectId: "PROJECT-B", applicationId: "APP-A" });
  assert.equal(controller.getState().draft.applicationId, "");
  html = renderSupportInternalTask(controller.getState());
  assert.match(html, /value="APP-B"/);
  assert.doesNotMatch(html, /value="APP-A"/);
});

test("Completed outcomes alone allow a new draft; a mismatched result remains uncertain under the original reference", async () => {
  let sequence = 0;
  const complete = await ready({ newRequestId: () => sequence++ ? nextId : requestId });
  await complete.controller.submit(draftValues());
  assert.equal(complete.controller.newDraft(), true);
  assert.equal(complete.controller.getState().draft.requestId, nextId);
  const bad = await ready({ request: async () => outcome({ requestId: nextId }) });
  assert.equal(await bad.controller.submit(draftValues()), false);
  assert.equal(bad.controller.getState().submission.requestId, requestId);
  assert.equal(bad.controller.getState().knownTaskId, null);
  assert.equal(bad.controller.getState().unknown, true);
  assert.equal(await bad.controller.sendOriginal(), false);
});

test("A validated same-request error receipt retains created task stages on workflow 409 or 403", async () => {
  for (const status of [409, 403]) {
    let denied = 0;
    const receipt = outcome({ assignment: { status: "FAILED", error: "Project no longer active", assignee: staff.erpUser, creatorAssigned: false }, retryActions: ["assignment"] });
    const { controller, storage } = await ready({
      onAccessLost: () => { denied++; },
      request: async () => { throw Object.assign(new Error("Project no longer active"), { status, result: receipt }); },
    });
    assert.equal(await controller.submit(draftValues()), false);
    assert.equal(controller.getState().knownTaskId, "TASK-CREATED");
    assert.equal(controller.getState().outcome.creation.status, "CREATED");
    assert.equal(controller.getState().unknown, false);
    assert.equal(denied, 0);
    assert.match(renderSupportInternalTask(controller.getState()), /Task created: TASK-CREATED/);
    assert.match(renderSupportInternalTask(controller.getState()), /Project no longer active/);
    assert.equal(JSON.parse([...storage.records.values()][0]).taskId, "TASK-CREATED");
    assert.equal(await controller.sendOriginal(), false);
  }
  let denied = 0;
  const invalid = await ready({
    onAccessLost: () => { denied++; },
    request: async () => { throw Object.assign(new Error("Access denied"), { status: 403, result: outcome({ requestId: nextId }) }); },
  });
  await invalid.controller.submit(draftValues());
  assert.equal(denied, 1);
  assert.equal(renderSupportInternalTask(invalid.controller.getState()), "");
});

test("A pending Start cannot be retried after the verified timer becomes unavailable", async () => {
  const options = internalOptions(staff, { timerAvailable: true });
  let writes = 0;
  const pendingTimer = outcome({ timer: { status: "PENDING", error: "Timer connection unavailable" }, retryActions: ["start"] });
  const { controller } = await ready({ options, request: async (path, args) => {
    if (args) writes++;
    return pendingTimer;
  } });
  await controller.submit(draftValues(), true);
  options.timerAvailable = false;
  await controller.load();
  assert.equal(await controller.retry("start"), false);
  assert.equal(writes, 1);
  assert.equal(controller.getState().knownTaskId, "TASK-CREATED");
  const html = renderSupportInternalTask(controller.getState());
  assert.match(html, /data-internal-retry="start" disabled/);
  assert.match(html, /task and request reference are retained/);
});


test("known unstarted Create and Start outcome offers explicit new task without losing the existing Task result", async () => {
  const timer = { status: "PENDING", outcome: "NOT_STARTED", verified: true,
    error: "The Task was created and assigned. Another timer is active." };
  const { controller } = await ready({ options: internalOptions(staff, { timerAvailable: true }),
    newRequestId: () => requestId, request: async () => outcome({ timer, retryActions: ["start"] }) });
  assert.equal(await controller.submit(draftValues(), true), true);
  const state = controller.getState(); assert.equal(state.knownTaskId, "TASK-CREATED");
  assert.equal(internalOutcomeFinished(state.outcome), true);
  const html = renderSupportInternalTask(state);
  assert.match(html, /not started/); assert.match(html, /data-internal-new/);
  assert.match(html, /data-internal-retry="start"/); assert.match(html, /TASK-CREATED/);
  assert.equal(controller.newDraft(), true);
});

test("uncertain or unsupported no-start claims never permit Create another", async () => {
  for (const timer of [{ status: "UNCERTAIN" }, { status: "PENDING" },
    { status: "UNCERTAIN", outcome: "NOT_STARTED", verified: true },
    { status: "PENDING", outcome: "NOT_STARTED", verified: false },
    { status: "PENDING", outcome: "NOT_STARTED", verified: true, id: "CONFLICTING-TIMER" }]) {
    const { controller } = await ready({ options: internalOptions(staff, { timerAvailable: true }),
      request: async () => outcome({ timer, retryActions: ["start"] }) });
    await controller.submit(draftValues(), true);
    assert.equal(controller.newDraft(), false);
    assert.doesNotMatch(renderSupportInternalTask(controller.getState()), /data-internal-new/);
  }
});


test("An explicit unsent creation receipt retries only its immutable request and suppresses duplicate clicks", async () => {
  const calls = [], pending = deferred();
  let generated = 0;
  const { controller, storage } = await ready({
    newRequestId: () => { generated++; return requestId; },
    request: async (path, args) => {
      calls.push({ path, args });
      if (path.endsWith("/retry")) return pending.promise;
      throw Object.assign(new Error("Task preparation is temporarily unavailable."), { status: 503, result: pendingCreation() });
    },
  });
  assert.equal(await controller.submit(draftValues()), false);
  const original = { ...controller.getState().submission };
  assert.equal(controller.getState().unknown, false);
  assert.equal(controller.getState().knownTaskId, null);
  assert.equal(controller.change({ subject: "Do not change the submitted request" }), false);
  assert.equal(controller.newDraft(), false);
  assert.equal(await controller.sendOriginal(), false);
  assert.equal(await controller.retry("assignment"), false);
  assert.match(renderSupportInternalTask(controller.getState()), /data-internal-retry="create">Retry task creation/);
  const retry = controller.retry("create");
  assert.equal(await controller.retry("create"), false);
  assert.equal(await controller.submit(draftValues()), false);
  assert.equal(controller.newDraft(), false);
  assert.match(renderSupportInternalTask(controller.getState()), /data-internal-retry="create" disabled/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, "/api/support/internal-tasks");
  assert.equal(calls[1].path, "/api/support/internal-tasks/" + requestId + "/retry");
  assert.deepEqual(calls[1].args, { method: "POST", payload: { action: "create" } });
  assert.deepEqual(controller.getState().submission, original);
  pending.resolve(outcome());
  assert.equal(await retry, true);
  assert.equal(controller.getState().knownTaskId, "TASK-CREATED");
  assert.equal(controller.getState().submission.requestId, requestId);
  assert.equal(generated, 1);
  assert.deepEqual(JSON.parse([...storage.records.values()][0]).payload, original);
  assert.equal(calls.filter(call => call.path === "/api/support/internal-tasks").length, 1);
});

test("A lost creation retry response requires status reconciliation before any further retry", async () => {
  const calls = [];
  const { controller } = await ready({ request: async (path, args) => {
    calls.push({ path, args });
    if (path.endsWith("/retry")) throw new Error("Creation retry response lost");
    return args ? pendingCreation() : outcome();
  } });
  assert.equal(await controller.submit(draftValues()), true);
  assert.equal(await controller.retry("create"), false);
  assert.equal(controller.getState().unknown, true);
  assert.equal(await controller.retry("create"), false);
  assert.equal(await controller.sendOriginal(), false);
  assert.equal(controller.newDraft(), false);
  assert.match(renderSupportInternalTask(controller.getState()), /original request reference is retained/);
  assert.doesNotMatch(controller.getState().error, /existing task/);
  assert.equal(await controller.checkStatus(), true);
  assert.equal(controller.getState().knownTaskId, "TASK-CREATED");
  assert.equal(await controller.retry("create"), false);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].path, "/api/support/internal-tasks/" + requestId);
  assert.equal(calls[2].args, undefined);
});

test("Create retry capability on uncertain, dispatched or inconsistent receipts fails closed", async () => {
  for (const patch of [
    { creation: { status: "UNCERTAIN" } },
    { creation: { status: "CREATING" } },
    { creation: { status: "CREATED" }, taskId: "TASK-ALREADY-CREATED" },
    { taskId: "TASK-ALREADY-CREATED" },
    { binding: { status: "BOUND" } },
    { assignment: { status: "CONFIRMED", assignee: staff.erpUser, creatorAssigned: true } },
    { assignment: { status: "PENDING", assignee: staff.erpUser, creatorAssigned: true } },
    { timer: { status: "STARTED", id: "TIMER-EXISTS" } },
    { timer: { status: "PENDING", id: "TIMER-EXISTS" } },
    { timer: { status: "PENDING", outcome: "NOT_STARTED", verified: true } },
    { retryActions: ["create", "assignment"] },
    { retryActions: ["create", "create"] },
  ]) {
    let calls = 0;
    const { controller } = await ready({ request: async () => { calls++; return pendingCreation(patch); } });
    assert.equal(await controller.submit(draftValues()), false);
    assert.equal(controller.getState().outcome, null);
    assert.equal(controller.getState().unknown, true);
    assert.equal(await controller.retry("create"), false);
    assert.equal(await controller.sendOriginal(), false);
    assert.equal(controller.newDraft(), false);
    assert.equal(calls, 1);
    assert.doesNotMatch(renderSupportInternalTask(controller.getState()), /data-internal-retry="create"/);
  }
});

test("A known Task cannot be replaced by a receipt offering task creation", async () => {
  let calls = 0;
  const { controller } = await ready({ request: async (path) => {
    calls++;
    return path.endsWith("/retry") ? pendingCreation() : outcome({
      assignment: { status: "FAILED", assignee: staff.erpUser, creatorAssigned: false }, retryActions: ["assignment"],
    });
  } });
  await controller.submit(draftValues());
  assert.equal(await controller.retry("assignment"), false);
  assert.equal(controller.getState().knownTaskId, "TASK-CREATED");
  assert.equal(controller.getState().unknown, true);
  assert.equal(await controller.retry("create"), false);
  assert.equal(await controller.sendOriginal(), false);
  assert.equal(calls, 2);
});

test("An unsent creation retry requires the unchanged request to remain within current options", async () => {
  for (const revoke of [
    options => { options.creationAvailable = false; },
    options => { options.projects = []; },
    options => { options.applications.find(app => app.id === "APP-A").state = "ARCHIVED"; },
    options => { options.assignees = []; },
    options => { options.timerAvailable = false; },
  ]) {
    const options = internalOptions(admin, { timerAvailable: true });
    let calls = 0;
    const { controller } = await ready({ identity: admin, options, request: async () => {
      calls++; return pendingCreation({ timer: { status: "PENDING" } });
    } });
    assert.equal(await controller.submit(draftValues(), true), true);
    revoke(options);
    assert.equal(await controller.retry("create"), false);
    assert.equal(calls, 1);
    assert.match(renderSupportInternalTask(controller.getState()), /data-internal-retry="create" disabled/);
    assert.equal(controller.getState().submission.start, true);
    assert.equal(controller.newDraft(), false);
  }
});

test("An unsent error receipt without an error message never claims that a Task exists", async () => {
  const { controller } = await ready({ request: async () => {
    throw { status: 503, result: pendingCreation() };
  } });
  assert.equal(await controller.submit(draftValues()), false);
  assert.match(controller.getState().error, /Task creation needs attention/);
  assert.doesNotMatch(controller.getState().error, /task exists/i);
  assert.equal(controller.getState().unknown, false);
});
