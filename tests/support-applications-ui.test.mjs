import test from "node:test";
import assert from "node:assert/strict";
import {
  canManageSupportApplications, applicationProjectsForCompany, buildSupportApplicationRequest,
  createSupportApplicationsController, renderSupportApplications,
} from "../src/support-applications-ui.js";

const staff = { accountKind: "Staff", roles: ["Assignee"], capabilities: ["staff:tasks:read"], erpUser: "worker@example.test" };
const admin = { ...staff, roles: ["Assignee", "Admin"], capabilities: ["staff:tasks:read", "admin:manage"] };
const application = { id: "APP-1", code: "SUPPORT_PORTAL", name: "Support Portal", category: "WEB", owner: staff.erpUser,
  company: "COMPANY-A", projectIds: ["PROJECT-A"], state: "ACTIVE", revision: 3 };
const catalog = () => ({
  ...admin,
  applications: [
    { id: "UNCLASSIFIED", code: "UNCLASSIFIED", name: "Unclassified", isSystem: true, state: "ACTIVE", revision: 1, projectIds: [] },
    { ...application, projectIds: [...application.projectIds] },
    { ...application, id: "APP-OLD", code: "OLD_APP", name: "Archived app", state: "ARCHIVED" },
  ],
  categories: [{ id: "WEB", name: "Web application" }],
  owners: [{ erpUser: staff.erpUser, fullName: "Eligible Staff" }, { erpUser: "admin@example.test", fullName: "Eligible Admin" }],
  companies: [{ id: "COMPANY-A", name: "Company A" }, { id: "COMPANY-B", name: "Company B" }],
  projects: [
    { id: "PROJECT-A", name: "Project A", company: "COMPANY-A" },
    { id: "PROJECT-B", name: "Project B", company: "COMPANY-B" },
  ],
});
const values = () => ({ code: "NEW_APP", name: "New application", category: "WEB", owner: staff.erpUser,
  company: "COMPANY-A", projectIds: ["PROJECT-A"], reason: "Register approved application" });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
async function ready(request, extra = {}) {
  const controller = createSupportApplicationsController({ request, ...extra });
  controller.setIdentity(admin, "session-a");
  await controller.load();
  return controller;
}

test("Application administration requires current consistent Admin identity and a session", async () => {
  let requests = 0;
  const controller = createSupportApplicationsController({ request: async () => { requests++; return catalog(); } });
  for (const identity of [
    null, staff, { isSupportAdmin: true, erpUser: staff.erpUser },
    { accountKind: "Client", roles: ["Client"], capabilities: ["client:portal"], isSupportAdmin: true, erpUser: "client@example.test" },
    { ...staff, capabilities: ["staff:tasks:read", "admin:manage"] },
    { ...admin, capabilities: ["staff:tasks:read"] },
    { ...admin, erpUser: "" },
  ]) {
    assert.equal(canManageSupportApplications(identity), false);
    assert.equal(controller.setIdentity(identity, "session-a"), false);
    assert.equal(await controller.load(), false);
    assert.equal(controller.create(), false);
    assert.equal(renderSupportApplications(controller.getState()), "");
  }
  assert.equal(controller.setIdentity(admin, ""), false);
  assert.equal(requests, 0);
  assert.equal(controller.setIdentity(admin, "session-a"), true);
  assert.equal(await controller.load(), true);
  assert.equal(requests, 1);
});

test("Create validation permits only eligible owners and projects of the selected company", () => {
  const data = catalog();
  assert.deepEqual(applicationProjectsForCompany(data, "COMPANY-A").map(item => item.id), ["PROJECT-A"]);
  assert.deepEqual(buildSupportApplicationRequest(values(), data), {
    path: "/api/support/applications", method: "POST", payload: values(),
  });
  for (const [change, message] of [
    [{ owner: "client@example.test" }, /eligible Staff or Admin/],
    [{ projectIds: ["PROJECT-B"] }, /belonging/],
    [{ projectIds: [] }, /Select 1–200/],
    [{ company: "UNKNOWN" }, /available company/],
    [{ category: "UNKNOWN" }, /available category/],
    [{ code: "lowercase" }, /uppercase/],
    [{ name: "x".repeat(181) }, /1–180/],
    [{ reason: "" }, /1–1000/],
    [{ reason: "x".repeat(1001) }, /1–1000/],
  ]) assert.throws(() => buildSupportApplicationRequest({ ...values(), ...change }, data), message);
});

test("Update excludes immutable identity fields and rejects protected system entries", () => {
  const operation = buildSupportApplicationRequest({
    ...values(), code: "REPLACED", company: "COMPANY-B", state: "ARCHIVED", expectedRevision: 3,
  }, catalog(), application);
  assert.equal(operation.path, "/api/support/applications/APP-1");
  assert.equal(operation.method, "PATCH");
  assert.equal(operation.payload.expectedRevision, 3);
  assert.equal(operation.payload.state, "ARCHIVED");
  assert.equal("code" in operation.payload, false);
  assert.equal("company" in operation.payload, false);
  assert.throws(() => buildSupportApplicationRequest(values(), catalog(), catalog().applications[0]), /read-only/);
  assert.throws(() => buildSupportApplicationRequest({ ...values(), state: "ACTIVE" }, catalog(), application), /Reload/);
});

test("Admin rendering escapes catalog text, keeps archived rows and protects Unclassified", async () => {
  const data = catalog();
  data.applications[1].name = '<img src=x onerror="alert(1)">';
  data.owners[0].fullName = "<script>not executable</script>";
  const controller = await ready(async () => data);
  const table = renderSupportApplications(controller.getState());
  assert.match(table, /Archived app/);
  assert.match(table, /UNCLASSIFIED/);
  assert.match(table, /System · read-only/);
  assert.doesNotMatch(table, /data-application-(?:edit|archive)="UNCLASSIFIED"/);
  assert.doesNotMatch(table, /<img|<script>/);
  assert.match(table, /&lt;img/);
  assert.equal(controller.edit("UNCLASSIFIED"), false);
  controller.create();
  controller.changeCompany({ ...values(), projectIds: ["PROJECT-A", "PROJECT-B"] });
  const form = renderSupportApplications(controller.getState()).split("<form")[1];
  assert.ok(form);
  assert.match(form, /value="worker@example.test"/);
  assert.match(form, /value="admin@example.test"/);
  assert.match(form, /value="PROJECT-A"/);
  assert.doesNotMatch(form, /value="PROJECT-B"/);
  assert.match(form, /aria-describedby="support-application-project-hint"/);
});

test("Create sends one validated request and renders the confirmed server revision", async () => {
  const calls = [];
  const controller = await ready(async (path, options) => {
    calls.push({ path, options });
    return options ? { application: { ...application, ...options.payload, id: "APP-NEW", revision: 1 } } : catalog();
  });
  controller.create();
  assert.equal(await controller.save(values()), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.method, "POST");
  assert.deepEqual(calls[1].options.payload, values());
  assert.equal(controller.getState().draft, null);
  assert.equal(controller.getState().catalog.applications.find(item => item.id === "APP-NEW").revision, 1);
  assert.match(renderSupportApplications(controller.getState()), /NEW_APP saved. Revision 1/);
  assert.doesNotMatch(JSON.stringify(calls[1]), /session-a/);
});

test("Archive uses the captured revision and requires a reason; form revision tampering is ignored", async () => {
  let saved;
  const controller = await ready(async (path, options) => {
    if (!options) return catalog();
    saved = options;
    return { application: { ...application, ...options.payload, revision: 4 } };
  });
  assert.equal(controller.edit("APP-1", true), true);
  assert.equal(await controller.save({ ...values(), reason: "" }), false);
  assert.equal(saved, undefined);
  assert.equal(await controller.save({ ...values(), state: "ARCHIVED", expectedRevision: 999 }), true);
  assert.equal(saved.payload.expectedRevision, 3);
  assert.equal(saved.payload.state, "ARCHIVED");
  assert.equal("company" in saved.payload, false);
  assert.equal("code" in saved.payload, false);
});

test("Revision conflict preserves the draft and blocks another write until an explicit reload", async () => {
  let writes = 0;
  let reads = 0;
  const controller = await ready(async (path, options) => {
    if (options) { writes++; throw Object.assign(new Error("Concurrent revision"), { status: 409 }); }
    reads++;
    const result = catalog();
    result.applications[1].revision = reads === 1 ? 3 : 4;
    return result;
  });
  controller.edit("APP-1");
  assert.equal(await controller.save({ ...values(), name: "Unsaved draft", state: "ACTIVE" }), false);
  assert.equal(controller.getState().draft.name, "Unsaved draft");
  assert.equal(controller.getState().needsReload, true);
  assert.match(renderSupportApplications(controller.getState()), /Discard draft and reload/);
  assert.match(renderSupportApplications(controller.getState()), /<fieldset disabled/);
  assert.equal(await controller.save(values()), false);
  assert.equal(writes, 1);
  assert.equal(await controller.reload(), true);
  assert.equal(controller.getState().draft, null);
  controller.edit("APP-1");
  assert.equal(controller.getState().draft.expectedRevision, 4);
});

test("An unconfirmed save is never automatically retried and requires catalog reconciliation", async () => {
  let writes = 0;
  const controller = await ready(async (path, options) => {
    if (!options) return catalog();
    writes++;
    throw new Error("Connection lost after submission");
  });
  controller.create();
  assert.equal(await controller.save(values()), false);
  assert.match(controller.getState().error, /could not be confirmed/);
  assert.equal(controller.getState().needsReload, true);
  assert.equal(await controller.save(values()), false);
  assert.equal(writes, 1);
});

test("Pending reads and writes cannot restore application data after role or session changes", async () => {
  for (const operation of ["read", "write"]) {
    const pending = deferred();
    let reads = 0;
    const controller = createSupportApplicationsController({ request: async (path, options) => {
      if (options) return pending.promise;
      reads++;
      return operation === "read" ? pending.promise : catalog();
    } });
    controller.setIdentity(admin, "session-a");
    let work;
    if (operation === "read") work = controller.load();
    else {
      await controller.load();
      controller.create();
      work = controller.save(values());
    }
    controller.setIdentity(staff, "session-a");
    assert.equal(controller.getState().catalog, null);
    assert.equal(controller.getState().draft, null);
    pending.resolve(operation === "read" ? catalog() : { application: { ...application, revision: 4 } });
    assert.equal(await work, false);
    assert.equal(renderSupportApplications(controller.getState()), "");
    controller.setIdentity(admin, "session-b");
    assert.equal(controller.getState().catalog, null);
    assert.equal(controller.getState().notice, "");
    assert.equal(reads, 1);
  }
});

test("Server permission revocation clears the catalog and draft and requests workspace revalidation", async () => {
  let revoked;
  const controller = await ready(async (path, options) => {
    if (!options) return catalog();
    throw Object.assign(new Error("Admin access removed"), { status: 403 });
  }, { onAccessLost: error => { revoked = error.status; } });
  controller.edit("APP-1");
  assert.equal(await controller.save({ ...values(), state: "ACTIVE" }), false);
  assert.equal(revoked, 403);
  assert.equal(controller.getState().authorized, false);
  assert.equal(controller.getState().draft, null);
  assert.equal(controller.getState().catalog, null);
  assert.equal(renderSupportApplications(controller.getState()), "");
});

test("Catalog failure remains an error and company changes discard incompatible project selections", async () => {
  const failed = await ready(async () => { throw Object.assign(new Error("Registry temporarily unavailable"), { status: 503 }); });
  assert.equal(failed.getState().catalog, null);
  const html = renderSupportApplications(failed.getState());
  assert.match(html, /role="alert"/);
  assert.match(html, /Registry temporarily unavailable/);
  assert.doesNotMatch(html, /No applications are registered/);
  const controller = await ready(async () => catalog());
  controller.create();
  controller.changeCompany({ ...values(), company: "COMPANY-B", projectIds: ["PROJECT-A", "PROJECT-B"] });
  assert.deepEqual(controller.getState().draft.projectIds, ["PROJECT-B"]);
  assert.equal(controller.getState().draft.name, "New application");
});


test("A catalog carrying another principal or non-Admin claims is rejected before rendering", async () => {
  for (const identity of [staff, { ...admin, erpUser: "other@example.test" }, { ...admin, roles: ["Admin"] }]) {
    let read = 0;
    let denied = 0;
    const controller = await ready(async () => ({ ...catalog(), ...(read++ ? identity : admin) }), {
      onAccessLost: error => { assert.equal(error.status, 403); denied++; },
    });
    controller.edit("APP-1");
    assert.equal(await controller.load(), false);
    assert.equal(denied, 1);
    assert.equal(controller.getState().authorized, false);
    assert.equal(controller.getState().catalog, null);
    assert.equal(controller.getState().draft, null);
    assert.equal(renderSupportApplications(controller.getState()), "");
  }
});

test("initial application loading and failed reads never display a verified zero count", async () => {
  const pending=deferred();
  const controller=createSupportApplicationsController({request:()=>pending.promise});
  controller.setIdentity(admin,"session");
  const loading=controller.load();
  const html=renderSupportApplications(controller.getState());
  assert.match(html,/Loading applications…/);
  assert.doesNotMatch(html,/>0 applications<|No applications are registered/);
  pending.reject(new Error("Catalog unavailable"));
  await loading;
  const failed=renderSupportApplications(controller.getState());
  assert.match(failed,/Applications not loaded/);
  assert.doesNotMatch(failed,/>0 applications<|No applications are registered/);
});

test("verified empty application catalogs show zero and refresh retains the last verified count", async () => {
  let reload;
  const controller=await ready(async()=>reload?reload.promise:catalog());
  reload=deferred();
  const pending=controller.load();
  const during=renderSupportApplications(controller.getState());
  assert.match(during,/>3 applications</);
  assert.match(during,/Loading applications…/);
  reload.resolve({...catalog(),applications:[]});await pending;
  const empty=renderSupportApplications(controller.getState());
  assert.match(empty,/>0 applications</);
  assert.match(empty,/No applications are registered/);
});
