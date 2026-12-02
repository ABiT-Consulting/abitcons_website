import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, unlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSupportEnrollmentStore } from "../server/support-enrollments.js";
import { resolveSupportIdentity, SUPPORT_CAPABILITIES as CAP, requireCapability } from "../server/support-identity.js";

const SITE = "https://erp-enrollment.test";
const USER = "member@example.test";
const doc = (changes = {}) => ({
  name: USER, enabled: 1, custom_support_portal_enabled: 1,
  username: "member", ...changes,
});
const entry = (changes = {}) => ({
  erpUser: USER, accountKind: "Staff", enabled: true, ...changes,
});
const configuration = (changes = {}) => ({
  version: 1, erpSite: SITE, reviewId: "review-one", reviewedBy: "fixture-reviewer",
  principals: [entry()], ...changes,
});
function fixture(t, { configured = true, initial = configuration() } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "support-enrollments-"));
  const path = join(directory, "reviewed-enrollments.json");
  const db = new DatabaseSync(":memory:");
  writeFileSync(path, JSON.stringify(initial));
  const store = createSupportEnrollmentStore({ db, erpSite: SITE, manifestPath: configured ? path : "" });
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  return {
    db, store, path,
    write(value) { writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value)); },
    row(site = SITE, user = USER) {
      return db.prepare("SELECT * FROM support_principal_enrollments WHERE erp_site=? AND erp_user=?").get(site, user);
    },
    auditCount() { return db.prepare("SELECT COUNT(*) AS n FROM support_principal_audit").get().n; },
  };
}
const resolve = (document, enrollment) =>
  resolveSupportIdentity(document, { expectedErpUser: document.name, enrollment });

test("reviewed Staff enrollment is current, canonical and durably audited without duplicate grants", (t) => {
  const f = fixture(t);
  const enrolled = f.store.get(USER, doc());
  assert.deepEqual(enrolled, { erpUser: USER, accountKind: "Staff", enabled: true });
  assert.deepEqual(resolve(doc(), enrolled).roles, ["Assignee"]);
  assert.equal(f.row().source, "review-manifest");
  assert.equal(f.row().review_id, "review-one");
  assert.equal(f.auditCount(), 1);
  assert.deepEqual(f.store.get(USER, doc()), enrolled);
  assert.equal(f.auditCount(), 1);
});

test("removing a reviewed principal revokes its cached grant even if its ERP Admin flag is present", (t) => {
  const f = fixture(t);
  f.store.get(USER, doc());
  f.write(configuration({ reviewId: "review-remove", principals: [] }));
  const removed = f.store.get(USER, doc({ custom_support_admin: 1 }));
  assert.equal(removed.enabled, false);
  assert.equal(f.row().enabled, 0);
  assert.equal(f.row().source, "review-manifest");
  assert.throws(() => resolve(doc({ custom_support_admin: 1 }), removed), { status: 403 });
  assert.equal(f.auditCount(), 2);
  f.store.get(USER, doc({ custom_support_admin: 1 }));
  assert.equal(f.auditCount(), 2);
});

test("an explicitly disabled reviewed Staff principal cannot be resurrected by Admin bootstrap", (t) => {
  const f = fixture(t);
  f.store.get(USER, doc());
  f.write(configuration({ reviewId: "review-disable", principals: [entry({ enabled: false })] }));
  const enrollment = f.store.get(USER, doc({ custom_support_admin: 1 }));
  assert.deepEqual(enrollment, { erpUser: USER, accountKind: "Staff", enabled: false });
  assert.throws(() => resolve(doc({ custom_support_admin: 1 }), enrollment), { status: 403 });
  assert.equal(f.row().enabled, 0);
  assert.equal(f.auditCount(), 2);
});

test("missing configured manifest fails closed instead of trusting its previously cached grant", (t) => {
  const f = fixture(t);
  f.store.get(USER, doc());
  unlinkSync(f.path);
  assert.throws(() => f.store.get(USER, doc()), { status: 503 });
  assert.throws(() => f.store.get(USER, doc({ custom_support_admin: 1 })), { status: 503 });
  assert.equal(f.auditCount(), 1, "configuration read failure must not manufacture an enrollment transition");
});

test("removing manifest configuration itself revokes persisted reviewed grants across store restart", (t) => {
  const f = fixture(t);
  f.store.get(USER, doc());
  const restarted = createSupportEnrollmentStore({ db: f.db, erpSite: SITE, manifestPath: "" });
  const enrollment = restarted.get(USER, doc({ custom_support_admin: 1 }));
  assert.equal(enrollment.enabled, false);
  assert.equal(f.row().enabled, 0);
  assert.equal(f.row().review_id, "configuration-removed");
  assert.throws(() => resolve(doc({ custom_support_admin: 1 }), enrollment), { status: 403 });
});

test("malformed and incomplete configuration cannot fall back to a cached enrollment", (t) => {
  const f = fixture(t);
  f.store.get(USER, doc());
  const invalid = [
    "{not-json", null, [],
    configuration({ version: 2 }), configuration({ reviewId: "" }),
    configuration({ reviewedBy: "" }), configuration({ principals: {} }),
    configuration({ erpSite: "https://different-erp.test" }),
    configuration({ principals: [entry({ accountKind: "Admin" })] }),
    configuration({ principals: [entry({ enabled: 1 })] }),
  ];
  for (const value of invalid) {
    f.write(value);
    assert.throws(() => f.store.get(USER, doc()), { status: 503 });
  }
  assert.equal(f.auditCount(), 1);
});

test("duplicate and noncanonical reviewed principal IDs are rejected before any enrollment is written", (t) => {
  const f = fixture(t);
  for (const principals of [
    [entry(), entry({ enabled: false })],
    [entry({ erpUser: " " + USER })],
    [entry({ erpUser: "" })],
  ]) {
    f.write(configuration({ principals }));
    assert.throws(() => f.store.get(USER, doc()), { status: 503 });
    assert.equal(f.row(), undefined);
    assert.equal(f.auditCount(), 0);
  }
});

test("enrollment and review scope are isolated by normalized ERP site", (t) => {
  const f = fixture(t, { initial: configuration({ erpSite: "https://ERP-ENROLLMENT.test/" }) });
  assert.equal(f.store.get(USER, doc()).enabled, true);
  const other = createSupportEnrollmentStore({ db: f.db, erpSite: "https://other-erp.test", manifestPath: "" });
  assert.equal(other.get(USER, doc()), undefined);
  assert.equal(f.row("https://other-erp.test"), undefined);
  const wrongReview = createSupportEnrollmentStore({
    db: f.db, erpSite: "https://other-erp.test", manifestPath: f.path,
  });
  assert.throws(() => wrongReview.get(USER, doc()), { status: 503 });
  assert.equal(f.row().enabled, 1);
});

test("verified existing Admin enrollment persists, then retains only Assignee after Admin revocation", (t) => {
  const f = fixture(t, { configured: false });
  const admin = doc({ custom_support_admin: 1 });
  const enrollment = f.store.get(USER, admin);
  assert.deepEqual(enrollment, { erpUser: USER, accountKind: "Staff", enabled: true });
  assert.equal(f.row().source, "verified-erp-admin");
  requireCapability(resolve(admin, enrollment), CAP.ADMIN_NOTIFY);
  const restarted = createSupportEnrollmentStore({ db: f.db, erpSite: SITE });
  const ordinary = doc({ custom_support_admin: 0 });
  const current = resolve(ordinary, restarted.get(USER, ordinary));
  assert.deepEqual(current.roles, ["Assignee"]);
  requireCapability(current, CAP.OWN_TIME);
  assert.throws(() => requireCapability(current, CAP.ADMIN_NOTIFY), { status: 403 });
  assert.equal(f.auditCount(), 1);
  const disabled = doc({ custom_support_admin: 0, custom_support_portal_enabled: 0 });
  assert.throws(() => resolve(disabled, restarted.get(USER, disabled)), { status: 403 });
});

test("wrong, disabled, customer-conflicting or Client ERP documents cannot bootstrap Staff", (t) => {
  const f = fixture(t, { configured: false });
  for (const document of [
    undefined, doc({ name: "other@example.test", custom_support_admin: 1 }),
    doc({ enabled: 0, custom_support_admin: 1 }),
    doc({ enabled: "0", custom_support_admin: 1 }),
    doc({ custom_support_admin: 0 }),
    doc({ custom_support_admin: 1, custom_support_customer: "Client Customer" }),
    doc({ custom_support_admin: 1, custom_support_account_kind: "Client" }),
  ]) {
    assert.equal(f.store.get(USER, document), undefined);
    assert.equal(f.row(), undefined);
  }
  assert.equal(f.auditCount(), 0);
});

test("Guest and invalid canonical principal IDs never create an Admin-bootstrap enrollment", (t) => {
  const f = fixture(t, { configured: false });
  for (const user of ["Guest", "guest", "", " " + USER, "bad\u0000user"]) {
    let result;
    try { result = f.store.get(user, doc({ name: user, custom_support_admin: 1 })); }
    catch (error) { assert.equal(error.status, 403); }
    assert.equal(result, undefined);
    assert.equal(f.row(SITE, user), undefined);
  }
  assert.equal(f.auditCount(), 0);
});
