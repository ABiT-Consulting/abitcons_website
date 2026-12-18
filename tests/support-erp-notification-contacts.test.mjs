import test from "node:test";
import assert from "node:assert/strict";
import { createSupportErpNotificationContacts } from "../server/support-erp-notification-contacts.js";

const SITE = "https://erp.example.test";
const ADMIN = "admin@example.test";
const STAFF = "staff@example.test";
const CLIENT = "client@example.test";
const PHONE = "923001234567";
const SECOND_PHONE = "971501234567";
const accounts = () => ({ whatsapp: "support-wa", email: "support-mail" });
const eligible = (erpUser, isAdmin = false) => ({ erpUser, active: true, isAdmin, isAssignee: true });
const scope = (extra = {}) => ({ channel: "whatsapp", accountId: "support-wa", erpUser: ADMIN, ...extra });

function fixture(overrides = {}) {
  const docs = new Map([
    [ADMIN, { name: ADMIN, enabled: 1, mobile_no: PHONE, email: ADMIN }],
    [STAFF, { name: STAFF, enabled: 1, mobile_no: SECOND_PHONE, email: STAFF }],
    [CLIENT, { name: CLIENT, enabled: 1, mobile_no: "923001234568", email: CLIENT }],
  ]);
  const directory = { application: "support", erpSite: SITE, verified: true, complete: true,
    staff: [eligible(ADMIN, true), eligible(STAFF)] };
  const reads = [], directories = [];
  const configuration = { erpSite: SITE, accountIds: accounts(),
    listEligibleStaff: async input => {
      directories.push(input);
      return structuredClone(directory);
    },
    readUser: async input => {
      reads.push(input);
      return docs.get(input.erpUser);
    }, ...overrides };
  const service = createSupportErpNotificationContacts(configuration);
  return { docs, directory, reads, directories, configuration, service };
}
const rejectsCode = (promise, code) => assert.rejects(promise, error => error.code === code);

test("ERP contact resolves a bare international mobile number within the exact account", async () => {
  const f = fixture();
  const result = await f.service.resolve(scope({ application: "support", erpSite: SITE }));
  assert.deepEqual(result, { verified: true, application: "support", erpSite: SITE,
    channel: "whatsapp", accountId: "support-wa", erpUser: ADMIN, recipient: PHONE, senderId: PHONE });
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(f.service), true);
  assert.deepEqual(f.directories, [{ application: "support", erpSite: SITE }]);
  assert.equal(f.reads.length, 2);
  for (const request of f.reads) {
    assert.equal(request.erpSite, SITE);
    assert.equal(Object.isFrozen(request), true);
  }
});

test("ERP contact accepts explicit international prefixes and formatting without a default country", async () => {
  for (const value of ["+92 (300) 123-4567", "00 92 (300) 123-4567", " 923001234567 "]) {
    const f = fixture(); f.docs.get(ADMIN).mobile_no = value;
    assert.equal((await f.service.resolve(scope())).recipient, PHONE);
  }
});

test("ERP contact refreshes the phone for each new intent and rejects an old bound recipient", async () => {
  const f = fixture();
  assert.equal((await f.service.resolve(scope())).recipient, PHONE);
  f.docs.get(ADMIN).mobile_no = "923001234569";
  assert.equal((await f.service.resolve(scope())).recipient, "923001234569");
  await rejectsCode(f.service.resolve(scope({ senderId: PHONE })), "SUPPORT_CONTACT_SCOPE_INVALID");
  assert.equal(f.directories.length, 3);
  assert.equal(f.reads.length, 6);
});

test("ERP contact refreshes Staff eligibility rather than caching a previous grant", async () => {
  const f = fixture();
  await f.service.resolve(scope());
  f.directory.staff = [eligible(STAFF)];
  await rejectsCode(f.service.resolve(scope()), "SUPPORT_CONTACT_INELIGIBLE");
  assert.equal(f.reads.length, 2, "An ineligible requested principal must not cause native reads");
});

test("ERP contact uses the native email and refreshes it for later intents", async () => {
  const f = fixture(); f.docs.get(ADMIN).custom_support_email = "stale@example.test";
  const input = scope({ channel: "email", accountId: "support-mail" });
  assert.equal((await f.service.resolve(input)).recipient, ADMIN);
  f.docs.get(ADMIN).email = "NEW.ADMIN@EXAMPLE.TEST";
  assert.equal((await f.service.resolve(input)).recipient, "new.admin@example.test");
});

test("ERP contact rejects a disabled target while an unrelated disabled account does not block it", async () => {
  const f = fixture(); f.docs.get(ADMIN).enabled = 0;
  await rejectsCode(f.service.resolve(scope()), "SUPPORT_CONTACT_DISABLED");
  f.docs.get(ADMIN).enabled = 1; f.docs.get(STAFF).enabled = 0;
  assert.equal((await f.service.resolve(scope())).erpUser, ADMIN);
  await rejectsCode(f.service.resolve({ channel: "whatsapp", accountId: "support-wa", senderId: SECOND_PHONE }),
    "SUPPORT_CONTACT_UNMAPPED");
});

test("ERP contact never grants a Client or an unenrolled caller Staff eligibility", async () => {
  const f = fixture();
  await rejectsCode(f.service.resolve(scope({ erpUser: CLIENT, isAdmin: true })), "SUPPORT_CONTACT_INELIGIBLE");
  assert.equal(f.reads.length, 0);
});

test("ERP contact rejects duplicate canonical phone numbers for the selected recipient", async () => {
  const f = fixture(); f.docs.get(STAFF).mobile_no = "+92 (300) 123-4567";
  await rejectsCode(f.service.resolve(scope()), "SUPPORT_CONTACT_AMBIGUOUS");
  await rejectsCode(f.service.resolve({ channel: "whatsapp", accountId: "support-wa", senderId: PHONE }),
    "SUPPORT_CONTACT_AMBIGUOUS");
});

test("ERP contact does not block a valid target because other people share a different contact", async () => {
  const f = fixture(), third = "another.staff@example.test";
  f.directory.staff.push(eligible(third));
  f.docs.set(third, { name: third, enabled: 1, mobile_no: SECOND_PHONE, email: third });
  assert.equal((await f.service.resolve(scope())).recipient, PHONE);
  await rejectsCode(f.service.resolve(scope({ erpUser: STAFF })), "SUPPORT_CONTACT_AMBIGUOUS");
});

test("ERP contact detects duplicate normalized email recipients", async () => {
  const f = fixture(); f.docs.get(STAFF).email = ADMIN.toUpperCase();
  await rejectsCode(f.service.resolve(scope({ channel: "email", accountId: "support-mail" })),
    "SUPPORT_CONTACT_AMBIGUOUS");
});

test("ERP contact rejects incomplete, unverified or foreign directory responses before native reads", async () => {
  for (const change of [{ complete: false }, { verified: false }, { erpSite: "https://other.example.test" },
    { application: "another-app" }, { staff: null }]) {
    const f = fixture(); Object.assign(f.directory, change);
    await rejectsCode(f.service.resolve(scope()), "SUPPORT_CONTACT_DIRECTORY_UNVERIFIED");
    assert.equal(f.reads.length, 0);
  }
});

test("ERP contact rejects conflicting directory membership and duplicate native User IDs", async () => {
  for (const staff of [[eligible(ADMIN, true), eligible(ADMIN, true)],
    [{ ...eligible(ADMIN, true), isAssignee: false }],
    [{ ...eligible(ADMIN, true), accountKind: "Client" }],
    [{ ...eligible(ADMIN, true), active: false }],
    [{ ...eligible(ADMIN, true), erpUser: "Guest" }]]) {
    const f = fixture(); f.directory.staff = staff;
    await rejectsCode(f.service.resolve(scope()), "SUPPORT_CONTACT_DIRECTORY_UNVERIFIED");
    assert.equal(f.reads.length, 0);
  }
});

test("ERP contact fails only the selected User for missing, malformed or local-only numbers", async () => {
  for (const number of ["", null, "03001234567", "+123", "92abc3001234567",
    "923001234567\n", "++923001234567", "923001234567 ext 2", 923001234567]) {
    const f = fixture(); f.docs.get(ADMIN).mobile_no = number;
    await rejectsCode(f.service.resolve(scope()), "SUPPORT_CONTACT_INVALID");
  }
});

test("ERP contact permits a configured Admin when a different Staff member has no valid phone", async () => {
  for (const value of ["", "03001234567", "not-configured"]) {
    const f = fixture(); f.docs.get(STAFF).mobile_no = value;
    assert.equal((await f.service.resolve(scope())).recipient, PHONE);
    const reverse = await f.service.resolve({ channel: "whatsapp", accountId: "support-wa", senderId: "+" + PHONE });
    assert.equal(reverse.erpUser, ADMIN);
  }
});

test("ERP contact fails a target with missing or malformed native email", async () => {
  for (const email of ["", null, "missing-at", "Name <person@example.test>", "admin@example.test\n"]) {
    const f = fixture(); f.docs.get(ADMIN).email = email;
    await rejectsCode(f.service.resolve(scope({ channel: "email", accountId: "support-mail" })),
      "SUPPORT_CONTACT_INVALID");
  }
});

test("ERP contact rejects mailbox lists, groups and ambiguous SMTP address syntax", async () => {
  const invalid = [
    "group:admin@example.test;", "first,second@example.test",
    "admin@example.test,staff@example.test", "admin@example.test;staff@example.test",
    '"admin"@example.test', "admin\\name@example.test", "admin(comment)@example.test",
    "admin@[127.0.0.1]", "admin@[IPv6:2001:db8::1]",
  ];
  for (const email of invalid) {
    const f = fixture(); f.docs.get(ADMIN).email = email;
    await rejectsCode(f.service.resolve(scope({ channel: "email", accountId: "support-mail" })),
      "SUPPORT_CONTACT_INVALID");
    await rejectsCode(f.service.resolve({ channel: "email", accountId: "support-mail", senderId: email }),
      "SUPPORT_CONTACT_SCOPE_INVALID");
    assert.equal((await f.service.resolve(scope({ channel: "email", accountId: "support-mail", erpUser: STAFF }))).recipient, STAFF);
  }
});

test("ERP contact retains a valid single mailbox with a plus-tag and domain labels", async () => {
  const f = fixture(); f.docs.get(ADMIN).email = "Admin.Team+Support@Mail.Example.Test";
  const result = await f.service.resolve(scope({ channel: "email", accountId: "support-mail" }));
  assert.equal(result.recipient, "admin.team+support@mail.example.test");
  assert.equal((await f.service.resolve({ channel: "email", accountId: "support-mail", senderId: result.recipient })).erpUser, ADMIN);
});

test("ERP contact reverse lookup requires exactly one current valid active match", async () => {
  const f = fixture();
  const result = await f.service.resolve({ channel: "whatsapp", accountId: "support-wa", senderId: SECOND_PHONE });
  assert.equal(result.erpUser, STAFF);
  assert.equal(result.recipient, SECOND_PHONE);
  await rejectsCode(f.service.resolve({ channel: "whatsapp", accountId: "support-wa", senderId: "923001234560" }),
    "SUPPORT_CONTACT_UNMAPPED");
  f.directory.staff = [];
  await rejectsCode(f.service.resolve({ channel: "whatsapp", accountId: "support-wa", senderId: PHONE }),
    "SUPPORT_CONTACT_UNMAPPED");
});

test("ERP contact rejects a different sender bound to an otherwise valid requested User", async () => {
  const f = fixture();
  await rejectsCode(f.service.resolve(scope({ senderId: SECOND_PHONE })), "SUPPORT_CONTACT_SCOPE_INVALID");
});

test("ERP contact fails closed for mismatched native identity, tenant or DocType", async () => {
  for (const change of [{ name: STAFF }, { erpSite: "https://other.example.test" }, { doctype: "Task" }]) {
    const f = fixture(); Object.assign(f.docs.get(ADMIN), change);
    await rejectsCode(f.service.resolve(scope()), "SUPPORT_CONTACT_IDENTITY_CHANGED");
  }
});

test("ERP contact cannot complete when a roster member cannot be read natively", async () => {
  const f = fixture({ readUser: async () => { throw new Error("Private native error details"); } });
  await assert.rejects(f.service.resolve(scope()), error =>
    error.code === "SUPPORT_CONTACT_IDENTITY_UNAVAILABLE" && !error.message.includes("Private"));
});

test("ERP contact fails closed on an unavailable directory without leaking provider details", async () => {
  const f = fixture({ listEligibleStaff: async () => { throw new Error("Private directory details"); } });
  await assert.rejects(f.service.resolve(scope()), error =>
    error.code === "SUPPORT_CONTACT_DIRECTORY_UNVERIFIED" && !error.message.includes("Private"));
});

test("ERP contact enforces application, ERP site, channel, account and selector bounds", async () => {
  for (const input of [null, undefined, {}, scope({ application: "different-app" }),
    scope({ erpSite: "https://other.example.test" }), scope({ erpSite: SITE + "/" }),
    scope({ channel: "sms" }), scope({ accountId: "other-wa" }), scope({ accountId: "support-mail" }),
    scope({ erpUser: "Guest" }), scope({ erpUser: "x".repeat(141) }), scope({ erpUser: " " + ADMIN }),
    { channel: "whatsapp", accountId: "support-wa" }, scope({ senderId: "03001234567" }),
    scope({ senderId: null })]) {
    const f = fixture();
    await rejectsCode(f.service.resolve(input), "SUPPORT_CONTACT_SCOPE_INVALID");
    assert.equal(f.directories.length, 0);
    assert.equal(f.reads.length, 0);
  }
});

test("ERP contact requires an exact configured site and channel-account configuration", () => {
  const base = { erpSite: SITE, accountIds: accounts(), listEligibleStaff: async () => ({}), readUser: async () => ({}) };
  for (const erpSite of ["http://erp.example.test", SITE + "/", SITE + "?tenant=other",
    "https://user:password@erp.example.test", "not-a-site"]) {
    assert.throws(() => createSupportErpNotificationContacts({ ...base, erpSite }),
      error => error.code === "SUPPORT_CONTACT_CONFIGURATION_INVALID");
  }
  for (const accountIds of [{}, null, [], { sms: "support-sms" }, { whatsapp: "" },
    { whatsapp: "support-wa\n" }]) {
    assert.throws(() => createSupportErpNotificationContacts({ ...base, accountIds }),
      error => error.code === "SUPPORT_CONTACT_CONFIGURATION_INVALID");
  }
  assert.throws(() => createSupportErpNotificationContacts({ ...base, readUser: null }),
    error => error.code === "SUPPORT_CONTACT_CONFIGURATION_INVALID");
});

test("ERP contact account scope cannot be widened by mutating the caller configuration", async () => {
  const accountIds = { whatsapp: "support-wa" }, f = fixture({ accountIds });
  accountIds.whatsapp = "other-wa"; accountIds.email = "support-mail";
  await rejectsCode(f.service.resolve(scope({ accountId: "other-wa" })), "SUPPORT_CONTACT_SCOPE_INVALID");
  await rejectsCode(f.service.resolve(scope({ channel: "email", accountId: "support-mail" })), "SUPPORT_CONTACT_SCOPE_INVALID");
  assert.equal((await f.service.resolve(scope())).accountId, "support-wa");
});

test("ERP contact reads only native identity and contact fields, never authentication fields", async () => {
  const doc = { name: ADMIN, enabled: 1, mobile_no: PHONE, email: ADMIN };
  for (const field of ["api_key", "api_secret", "password", "session", "roles", "custom_support_email"]) {
    Object.defineProperty(doc, field, { get() { throw new Error("Authentication or unrelated field was accessed"); } });
  }
  const f = fixture({ readUser: async () => doc }); f.directory.staff = [eligible(ADMIN, true)];
  assert.equal((await f.service.resolve(scope())).recipient, PHONE);
  assert.equal((await f.service.resolve(scope({ channel: "email", accountId: "support-mail" }))).recipient, ADMIN);
});

test("ERP contact bounds simultaneous native reads without truncating the complete directory", async () => {
  let active = 0, maximum = 0, calls = 0;
  const staff = Array.from({ length: 11 }, (_, i) => eligible("staff" + i + "@example.test"));
  const f = fixture({
    listEligibleStaff: async () => ({ application: "support", erpSite: SITE, complete: true, verified: true, staff }),
    readUser: async ({ erpUser }) => {
      active++; maximum = Math.max(maximum, active); calls++;
      await new Promise(resolve => setImmediate(resolve));
      active--;
      const index = staff.findIndex(row => row.erpUser === erpUser);
      return { name: erpUser, enabled: 1, mobile_no: "92300123" + String(index).padStart(4, "0"), email: erpUser };
    },
  });
  const result = await f.service.resolve(scope({ erpUser: staff[10].erpUser }));
  assert.equal(result.erpUser, staff[10].erpUser);
  assert.equal(calls, 11); assert.ok(maximum <= 4); assert.equal(active, 0);
});

test("ERP contact lookup settles already-started native reads before returning a failure", async () => {
  let active = 0;
  const staff = Array.from({ length: 7 }, (_, i) => eligible("staff" + i + "@example.test"));
  const f = fixture({
    listEligibleStaff: async () => ({ application: "support", erpSite: SITE, complete: true, verified: true, staff }),
    readUser: async ({ erpUser }) => {
      active++;
      try {
        await new Promise(resolve => setImmediate(resolve));
        if (erpUser === staff[0].erpUser) throw new Error("Unavailable");
        return { name: erpUser, enabled: 1, mobile_no: "923001234567", email: erpUser };
      } finally { active--; }
    },
  });
  await rejectsCode(f.service.resolve(scope({ erpUser: staff[0].erpUser })), "SUPPORT_CONTACT_IDENTITY_UNAVAILABLE");
  assert.equal(active, 0);
});
