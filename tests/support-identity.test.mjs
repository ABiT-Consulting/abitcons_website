import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveSupportIdentity,
  SUPPORT_CAPABILITIES as CAP,
  hasCapability,
  requireCapability,
} from "../server/support-identity.js";

const id = "staff@example.test";
const staffDoc = (overrides = {}) => ({
  name: id, username: "staff", full_name: "Staff Fixture", email: id,
  enabled: 1, custom_support_portal_enabled: 1, ...overrides,
});
const staffEnrollment = (overrides = {}) => ({
  erpUser: id, accountKind: "Staff", enabled: true, ...overrides,
});
function resolve(doc = staffDoc(), enrollment, options = {}) {
  return resolveSupportIdentity(doc, {
    expectedErpUser: id,
    enrollment: arguments.length > 1 ? enrollment : staffEnrollment(),
    ...options,
  });
}
const deny = (action) => assert.throws(action, { status: 403, code: "SUPPORT_ACCESS_DENIED" });

test("legacy enrolled Client retains identity/customer fields and only Client capabilities", () => {
  const result = resolve(staffDoc({
    username: "umar", full_name: "Client Fixture", custom_support_email: "reply@example.test",
    custom_support_customer: "Fixture Customer",
  }), undefined);
  assert.deepEqual(result, {
    erpUser: id, login: "umar", fullName: "Client Fixture", email: "reply@example.test",
    customer: "Fixture Customer", isSupportAdmin: false, accountKind: "Client",
    roles: ["Client"], capabilities: [CAP.CLIENT_PORTAL, CAP.CLIENT_CREATE, CAP.CLIENT_REPLY],
  });
  assert.equal(hasCapability(result, CAP.STAFF_TASKS), false);
  deny(() => requireCapability(result, CAP.ADMIN));
});

test("explicit Staff enrollment grants Assignee capabilities without Client or Admin access", () => {
  const result = resolve();
  assert.equal(result.accountKind, "Staff");
  assert.deepEqual(result.roles, ["Assignee"]);
  for (const cap of [CAP.STAFF_TASKS, CAP.STAFF_CREATE, CAP.STAFF_STATUS, CAP.OWN_TIME]) {
    assert.equal(requireCapability(result, cap), result);
  }
  for (const cap of [CAP.ADMIN, CAP.ADMIN_NOTIFY, CAP.CLIENT_PORTAL, CAP.CLIENT_CREATE]) {
    assert.equal(hasCapability(result, cap), false);
    deny(() => requireCapability(result, cap));
  }
});

test("existing verified Support Admin receives every Assignee capability automatically", () => {
  const result = resolve(staffDoc({
    custom_support_admin: 1, custom_support_portal_enabled: 0,
  }), undefined);
  assert.equal(result.customer, "__SUPPORT_ADMIN__");
  assert.deepEqual(result.roles, ["Admin", "Assignee"]);
  for (const cap of [CAP.STAFF_TASKS, CAP.STAFF_CREATE, CAP.STAFF_STATUS, CAP.OWN_TIME, CAP.ADMIN, CAP.ADMIN_NOTIFY]) {
    assert.equal(hasCapability(result, cap), true);
  }
  assert.equal(hasCapability(result, CAP.CLIENT_CREATE), false);
});

test("Admin revocation retains enrolled enabled Assignee and denies the refreshed privileged command", () => {
  const doc = staffDoc({ custom_support_admin: 1 });
  const enrollment = staffEnrollment();
  requireCapability(resolve(doc, enrollment), CAP.ADMIN_NOTIFY);
  doc.custom_support_admin = 0;
  const refreshed = resolve(doc, enrollment);
  assert.deepEqual(refreshed.roles, ["Assignee"]);
  assert.equal(refreshed.customer, "__SUPPORT_STAFF__");
  requireCapability(refreshed, CAP.OWN_TIME);
  deny(() => requireCapability(refreshed, CAP.ADMIN_NOTIFY));
  doc.custom_support_portal_enabled = 0;
  deny(() => resolve(doc, enrollment));
});

test("Guest, disabled, mismatched and missing verified ERP principals fail closed", () => {
  for (const doc of [undefined, null, {}, staffDoc({ enabled: 0 }), staffDoc({ enabled: "0" }),
    staffDoc({ enabled: "true" }), staffDoc({ name: "someone@example.test" })]) {
    deny(() => resolveSupportIdentity(doc, { expectedErpUser: id, enrollment: staffEnrollment() }));
  }
  deny(() => resolveSupportIdentity(staffDoc(), { enrollment: staffEnrollment() }));
  deny(() => resolveSupportIdentity({ name: "Guest", enabled: 1, custom_support_admin: 1 },
    { expectedErpUser: "Guest" }));
});

test("missing customer and unprovisioned Staff never inherit access from names or role labels", () => {
  const doc = staffDoc({ username: "Administrator", roles: ["Admin", "Team Lead"], isSupportAdmin: true });
  deny(() => resolve(doc, undefined));
  const client = resolve({ ...doc, custom_support_customer: "Fixture Customer" }, undefined);
  assert.deepEqual(client.roles, ["Client"]);
  assert.equal(hasCapability(client, CAP.ADMIN), false);
  deny(() => resolve(staffDoc({ custom_support_account_kind: "Team Lead" }), undefined));
});

test("disabled, mismatched, malformed and conflicting server enrollments fail closed", () => {
  for (const enrollment of [
    false, [], {}, staffEnrollment({ enabled: false }),
    staffEnrollment({ erpUser: "staff@other.test" }),
    staffEnrollment({ accountKind: "Admin" }),
    staffEnrollment({ accountKind: "" }),
  ]) deny(() => resolve(staffDoc(), enrollment));
  deny(() => resolve(staffDoc({ custom_support_account_kind: "Client", custom_support_customer: "Customer" })));
  deny(() => resolve(staffDoc({ enabled: 0, custom_support_admin: 1 })));
});

test("explicit Client/Admin conflicts deny even when other fields contain Staff claims", () => {
  deny(() => resolve(staffDoc({ custom_support_admin: 1, custom_support_account_kind: "Client" })));
  deny(() => resolve(staffDoc({ custom_support_admin: 1, custom_support_customer: "Customer" }), undefined));
  const reviewed = resolve(staffDoc({ custom_support_admin: 1, custom_support_customer: "Old mapping" }));
  assert.deepEqual(reviewed.roles, ["Admin", "Assignee"]);
  assert.equal(hasCapability(reviewed, CAP.CLIENT_PORTAL), false);
});

test("explicit ERP account kind requires supported exact spelling and current enrollment flag", () => {
  const doc = staffDoc({ custom_support_account_kind: "Staff" });
  assert.deepEqual(resolve(doc, undefined).roles, ["Assignee"]);
  deny(() => resolve({ ...doc, custom_support_portal_enabled: 0 }, undefined));
  deny(() => resolve({ ...doc, custom_support_account_kind: "staff" }, undefined));
  deny(() => resolve(staffDoc({ custom_support_account_kind: "Client" }), undefined));
  deny(() => resolve(staffDoc({ custom_support_customer: "__SUPPORT_ADMIN__" }), undefined));
});

test("canonical identity uses exact ERP user ID and cannot merge users sharing a local part", () => {
  deny(() => resolve(staffDoc({ name: "staff@other.test" })));
  deny(() => resolve(staffDoc(), staffEnrollment({ erpUser: "Staff@example.test" })));
  deny(() => resolve(staffDoc({ name: " " + id })));
  deny(() => resolve(staffDoc(), staffEnrollment({ erpUser: id + " " })));
  for (const invalidId of [" " + id, id + " ", "bad\u0000user"]) {
    deny(() => resolveSupportIdentity(staffDoc({ name: invalidId }), {
      expectedErpUser: invalidId,
      enrollment: staffEnrollment({ erpUser: invalidId }),
    }));
  }
  const other = resolveSupportIdentity(staffDoc({ name: "staff@other.test" }), {
    expectedErpUser: "staff@other.test",
    enrollment: { erpUser: "staff@other.test", accountKind: "Staff", enabled: true },
  });
  assert.notEqual(other.erpUser, resolve().erpUser);
});

test("browser-supplied flags and enrollment extras cannot manufacture Admin capabilities", () => {
  const result = resolve(staffDoc({ isSupportAdmin: true, capabilities: [CAP.ADMIN], role: "Admin" }),
    staffEnrollment({ isSupportAdmin: true, roles: ["Admin"], capabilities: [CAP.ADMIN] }));
  assert.deepEqual(result.roles, ["Assignee"]);
  deny(() => requireCapability(result, CAP.ADMIN));
  assert.equal(hasCapability(result, "unknown:capability"), false);
});

test("issued identity and nested capabilities are immutable", () => {
  const result = resolve();
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.roles), true);
  assert.equal(Object.isFrozen(result.capabilities), true);
  assert.throws(() => { result.capabilities.push(CAP.ADMIN); }, TypeError);
  assert.throws(() => { result.isSupportAdmin = true; }, TypeError);
});

test("reviewed checkbox rollout grants a checkbox-only Assignee without Client or Admin access", () => {
  const identity = resolve(staffDoc({ custom_support_assignee: 1, custom_support_portal_enabled: 0 }), undefined,
    { assigneeCheckboxRequired: true });
  assert.deepEqual(identity.roles, ["Assignee"]);
  assert.equal(identity.customer, "__SUPPORT_STAFF__");
  for (const capability of [CAP.STAFF_TASKS, CAP.STAFF_CREATE, CAP.STAFF_STATUS, CAP.OWN_TIME]) {
    assert.equal(hasCapability(identity, capability), true);
  }
  for (const capability of [CAP.ADMIN, CAP.ADMIN_NOTIFY, CAP.CLIENT_PORTAL, CAP.CLIENT_CREATE]) {
    assert.equal(hasCapability(identity, capability), false);
  }
});

test("checkbox values cannot activate a legacy deployment before its reviewed rollout", () => {
  deny(() => resolve(staffDoc({ custom_support_assignee: 1, custom_support_portal_enabled: 0 }), undefined));
  const preserved = resolve(staffDoc({ custom_support_assignee: 0 }));
  assert.deepEqual(preserved.roles, ["Assignee"], "pre-migration default0 must not silently revoke an approved legacy enrollment");
});

test("active unchecked Assignee revokes both reviewed Staff and old account-kind grants", () => {
  const options = { assigneeCheckboxRequired: true };
  for (const value of [0, "0", false, null]) {
    deny(() => resolve(staffDoc({ custom_support_assignee: value }), staffEnrollment(), options));
    deny(() => resolve(staffDoc({ custom_support_assignee: value, custom_support_account_kind: "Staff" }),
      undefined, options));
  }
});

test("active checkbox rollout retains Admin inheritance and unchanged Client capabilities", () => {
  const options = { assigneeCheckboxRequired: true };
  const admin = resolve(staffDoc({ custom_support_admin: 1, custom_support_assignee: 0,
    custom_support_portal_enabled: 0 }), undefined, options);
  assert.deepEqual(admin.roles, ["Admin", "Assignee"]);
  const clientDoc = staffDoc({ custom_support_customer: "Fixture Customer", custom_support_assignee: 0 });
  assert.deepEqual(resolve(clientDoc, undefined, options), resolve(clientDoc, undefined));
});

test("a checked Assignee cannot override a disabled principal or reviewed enrollment", () => {
  const options = { assigneeCheckboxRequired: true };
  deny(() => resolve(staffDoc({ enabled: 0, custom_support_assignee: 1 }), undefined, options));
  deny(() => resolve(staffDoc({ custom_support_assignee: 1 }), staffEnrollment({ enabled: false }), options));
});

test("checked Assignee refuses conflicting Client mappings instead of broadening customer access", () => {
  const options = { assigneeCheckboxRequired: true };
  deny(() => resolve(staffDoc({ custom_support_assignee: 1, custom_support_customer: "Customer" }), undefined, options));
  deny(() => resolve(staffDoc({ custom_support_assignee: 1, custom_support_account_kind: "Client",
    custom_support_customer: "Customer" }), undefined, options));
  deny(() => resolve(staffDoc({ custom_support_assignee: 1, custom_support_customer: "Customer" }),
    staffEnrollment({ accountKind: "Client" }), options));
});

test("active checkbox omission or malformed projection is unavailable and never a legacy fallback", () => {
  for (const document of [staffDoc(), staffDoc({ custom_support_assignee: undefined }),
    staffDoc({ custom_support_assignee: "true" }), staffDoc({ custom_support_admin: 1 }),
    staffDoc({ custom_support_customer: "Fixture Customer" })]) {
    assert.throws(() => resolve(document, staffEnrollment(), { assigneeCheckboxRequired: true }),
      { status: 503, code: "SUPPORT_ASSIGNEE_FIELD_UNAVAILABLE" });
  }
});

test("backfilled approved Staff keeps exact identity and capabilities when checkbox mode activates", () => {
  const before = resolve(staffDoc());
  const after = resolve(staffDoc({ custom_support_assignee: 1 }), staffEnrollment(), { assigneeCheckboxRequired: true });
  assert.deepEqual(after, before);
  const revoked = staffDoc({ custom_support_assignee: 0 });
  deny(() => resolve(revoked, staffEnrollment(), { assigneeCheckboxRequired: true }));
});

test("Task status capability belongs only to current Assignee and Admin identities", () => {
  assert.equal(CAP.STAFF_STATUS, "staff:task:status");
  assert.equal(hasCapability(resolve(), CAP.STAFF_STATUS), true);
  const admin = resolve(staffDoc({ custom_support_admin: 1 }), undefined);
  assert.equal(hasCapability(admin, CAP.STAFF_STATUS), true);
  const client = resolve(staffDoc({ custom_support_customer: "Fixture Customer" }), undefined);
  assert.equal(hasCapability(client, CAP.STAFF_STATUS), false);
  deny(() => requireCapability(client, CAP.STAFF_STATUS));
  assert.equal(hasCapability(null, CAP.STAFF_STATUS), false);
  deny(() => requireCapability(null, CAP.STAFF_STATUS));
  deny(() => resolve(staffDoc({ custom_support_assignee: 0 }), staffEnrollment(), { assigneeCheckboxRequired: true }));
});
