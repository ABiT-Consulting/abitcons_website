import test from "node:test";
import assert from "node:assert/strict";
import { createSupportOperationsController, renderSupportAssignmentDialog } from "../src/support-operations-ui.js";

const SITE = "https://assignment-dialog.fixture.test";
const ADMIN = "admin@example.test", RECIPIENT = "worker@example.test";
const TASK = "TASK-ROW-1", VERSION = "a".repeat(64);
const identity = { accountKind: "Staff", roles: ["Admin", "Assignee"], erpSite: SITE, erpUser: ADMIN,
  capabilities: ["staff:tasks:read", "staff:task:create", "staff:time:record", "admin:manage"] };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function fixture({ as = identity, handle } = {}) {
  const calls = [], notifications = [];
  const native = { taskId: TASK, version: VERSION, approved: false, state: "READY", nativeAssignments: [] };
  const options = { erpSite: SITE, erpUser: ADMIN, complete: true, writesAvailable: true, reassignmentAvailable: true,
    tasks: [{ id: TASK, title: "The selected task" }], assignees: [{ erpUser: RECIPIENT, fullName: "Fixture Worker" }] };
  const controller = createSupportOperationsController({
    randomId: () => "row-request-1", onVerified: receipt => notifications.push(receipt),
    request: async (path, args = {}) => {
      calls.push({ path, ...structuredClone(args) });
      if (handle) { const reply = await handle(path, args); if (reply !== undefined) return reply; }
      if (path === "/api/support/admin/assignment-options") return structuredClone(options);
      if (path === "/api/support/tasks/" + TASK + "/assignment" && !args.method) return structuredClone(native);
      if (path.endsWith("/assignment") && args.method === "POST") return {
        requestId: args.payload.requestId, taskId: TASK, assignee: RECIPIENT, state: "VERIFIED", verified: true,
        nativeToDoId: "TODO-ROW-1", eventId: "event-row-1", version: "b".repeat(64),
      };
      throw new Error("Unexpected synthetic request: " + path);
    },
  });
  controller.setIdentity(as, "fixture-session");
  return { controller, calls, native, options, notifications };
}
test("row selection verifies the exact task and current recipient catalog without creating a command", async () => {
  const f = fixture();
  const result = await f.controller.openAssignmentTask(TASK);
  assert.equal(result.taskId, TASK);
  assert.equal(f.controller.getState().taskId, TASK);
  assert.equal(f.controller.getState().assignment.version, VERSION);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every(call => !call.method));
  assert.equal(f.controller.getState().assignmentCommand, null);
});

test("Client and ordinary Assignee cannot open an assignment dialog or call its endpoints", async () => {
  const identities = [
    { ...identity, roles: ["Assignee"], capabilities: identity.capabilities.filter(value => value !== "admin:manage") },
    { accountKind: "Client", roles: ["Client"], erpSite: SITE, erpUser: "client@example.test",
      capabilities: ["client:portal", "client:task:create"] },
  ];
  for (const as of identities) {
    const f = fixture({ as });
    await assert.rejects(f.controller.openAssignmentTask(TASK), /Admin permission|Sign in/);
    assert.equal(f.calls.length, 0); assert.equal(renderSupportAssignmentDialog(f.controller.getState()), "");
  }
});

test("an unverified replacement row cannot retain the previous task version or enabled form", async () => {
  const f = fixture({ handle: path => path === "/api/support/tasks/TASK-MISSING/assignment"
    ? { taskId: "WRONG-TASK", version: VERSION, nativeAssignments: [] } : undefined });
  await f.controller.openAssignmentTask(TASK);
  assert.equal(await f.controller.openAssignmentTask("TASK-MISSING"), null);
  const current = f.controller.getState();
  assert.equal(current.taskId, "TASK-MISSING"); assert.equal(current.assignment, null);
  assert.equal(current.options, null);
  assert.match(renderSupportAssignmentDialog(current), /name="assignee" required disabled/);
  assert.match(current.error, /current native assignment/);
});

test("different account, site, incomplete catalog and malformed native record fail closed", async () => {
  for (const patch of [{ erpUser: "other@example.test" }, { erpSite: "https://other.example.test" },
    { complete: false }, { assignees: null }]) {
    const f = fixture(); Object.assign(f.options, patch);
    assert.equal(await f.controller.openAssignmentTask(TASK), null);
    assert.equal(f.controller.getState().assignment, null);
    assert.equal(f.controller.getState().options, null);
  }
  const f = fixture(); f.native.nativeAssignments = null;
  assert.equal(await f.controller.openAssignmentTask(TASK), null);
  assert.equal(f.controller.getState().assignment, null);
});

test("an in-flight row cannot cross a new login or overwrite its selected task", async () => {
  const held = deferred();
  const f = fixture({ handle: path => path.endsWith("/assignment") ? held.promise : undefined });
  const request = f.controller.openAssignmentTask(TASK);
  const before = f.calls.length;
  assert.equal(await f.controller.openAssignmentTask("TASK-OTHER"), null);
  assert.equal(f.calls.length, before);
  f.controller.setIdentity({ ...identity, erpUser: "next@example.test" }, "next-session");
  held.resolve(f.native); assert.equal(await request, null);
  assert.equal(f.controller.getState().taskId, ""); assert.equal(f.controller.getState().assignment, null);
});

test("dialog submission targets the selected row even if unrelated form data contains a task ID", async () => {
  const f = fixture(); await f.controller.openAssignmentTask(TASK);
  await f.controller.assign({ taskId: "TASK-UNRELATED", assignee: RECIPIENT, action: "ASSIGN" });
  const writes = f.calls.filter(call => call.method === "POST");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, "/api/support/tasks/" + TASK + "/assignment");
  assert.equal(writes[0].payload.expectedVersion, VERSION);
  assert.equal(writes[0].payload.assignee, RECIPIENT);
  assert.equal(f.notifications.length, 1);
});

test("closing and reopening a pending row preserves one command and blocks a different row", async () => {
  const f = fixture({ handle: (path, args) => {
    if (path.endsWith("/assignment") && args.method === "POST") throw Object.assign(new Error("Native result pending"), {
      status: 503, assignment: { requestId: args.payload.requestId, taskId: TASK, assignee: RECIPIENT,
        state: "PENDING", verified: false },
    });
  } });
  await f.controller.openAssignmentTask(TASK);
  await f.controller.assign({ assignee: RECIPIENT, action: "ASSIGN" });
  const pending = f.controller.getState().assignmentCommand;
  const before = f.calls.length;
  assert.equal(await f.controller.openAssignmentTask("TASK-OTHER"), null);
  assert.equal(f.calls.length, before); assert.equal(f.controller.getState().taskId, TASK);
  assert.deepEqual(f.controller.getState().assignmentCommand, pending);
  await f.controller.openAssignmentTask(TASK);
  assert.deepEqual(f.controller.getState().assignmentCommand, pending);
  assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
  assert.match(renderSupportAssignmentDialog(f.controller.getState()), /data-assignment-reconcile/);
});

test("task-specific dialog has no task selector and identifies eligible recipients unambiguously", async () => {
  const f = fixture();
  f.options.tasks[0].title = '<script>unsafe task</script>';
  f.options.assignees[0].fullName = '<script>worker</script>';
  await f.controller.openAssignmentTask(TASK);
  const html = renderSupportAssignmentDialog(f.controller.getState());
  assert.match(html, /data-assignment-task-context/); assert.match(html, /TASK-ROW-1/);
  assert.doesNotMatch(html, /data-assignment-select|name="taskId"|<script>|<select name="action"/);
  assert.match(html, /&lt;script&gt;worker&lt;\/script&gt; — worker@example.test/);
  assert.match(html, /type="hidden" name="action" value="ASSIGN"/);
  assert.match(html, /Approve and assign/);
});

test("verified current assignment determines Reassign and requires a reason", async () => {
  const f = fixture();
  f.native.approved = true; f.native.nativeAssignments = [{ id: "TODO-OLD", assignee: "old@example.test" }];
  await f.controller.openAssignmentTask(TASK);
  const html = renderSupportAssignmentDialog(f.controller.getState());
  assert.match(html, /type="hidden" name="action" value="REASSIGN"/);
  assert.match(html, /Reason for reassignment/);
  assert.match(html, /name="reason" maxlength="1000" value="" required minlength="3"/);
  assert.match(html, /Reassign task/);
  const before = f.calls.length;
  assert.equal(await f.controller.assign({ assignee: RECIPIENT, action: "REASSIGN", reason: "" }), null);
  assert.equal(f.calls.length, before);
});

test("unavailable timer handoff disables reassignment rather than offering an unsafe write", async () => {
  const f = fixture();
  f.options.reassignmentAvailable = false;
  f.options.reassignmentUnavailableReason = "Current task time must be verified first.";
  f.native.nativeAssignments = [{ id: "TODO-OLD", assignee: "old@example.test" }];
  await f.controller.openAssignmentTask(TASK);
  const html = renderSupportAssignmentDialog(f.controller.getState());
  assert.match(html, /Current task time must be verified first/);
  assert.match(html, /name="assignee" required disabled/);
  const before = f.calls.length;
  assert.equal(await f.controller.assign({ assignee: RECIPIENT, action: "REASSIGN", reason: "New owner" }), null);
  assert.equal(f.calls.length, before);
});
