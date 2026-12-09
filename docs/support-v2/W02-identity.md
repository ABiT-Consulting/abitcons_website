# W02 — canonical Support identity

This implementation belongs to the isolated Support DEV candidate in
`ABiT-Consulting/abitcons_website`. It does not establish that this checkout,
its session database, or its configured ERP integration is the currently
deployed Support backend. W01 deployed source/schema and authenticated Client
baseline acceptance remain open.

## Resolution boundary

`server/support-identity.js` resolves a current, password-verified ERP principal
from a freshly fetched User record. The caller supplies the exact canonical
ERP user ID as `expectedErpUser`. The record must match that ID and be enabled.
Guest, a missing/mismatched User, an invalid enrollment, and conflicting
account mappings fail with HTTP 403.

Username/email normalization still belongs to the existing password login
flow. A username, email local part, browser role flag, or requested role is
never a substitute for the canonical identity.

Optional server-managed enrollment has this shape:

```json
{
  "erpUser": "canonical-user@example.test",
  "accountKind": "Staff",
  "enabled": true
}
```

The caller obtains it from its trusted, ERP-site-qualified enrollment store.
Do not construct this object from request JSON or local browser storage.
An explicit disabled enrollment denies access, including for an Admin.

The optional configured ERP account-kind field defaults to
`custom_support_account_kind`; supported values are exactly `Client` and
`Staff`. This field is optional in the candidate and no live ERP field has
been created by this module. A different configured field must be an explicit
`custom_...` field. Unknown values and conflicts with stored enrollment deny
access.

## Account kind, roles and capabilities

| Verified account | Product roles | Capabilities |
| --- | --- | --- |
| Existing enabled Client with Support enabled and a valid customer | Client | `client:portal`, `client:task:create`, `client:task:reply` |
| Explicit enabled Staff with ERP Support enabled | Assignee | `staff:tasks:read`, `staff:task:create`, `staff:time:record` |
| Existing enabled User with Support Admin flag | Admin, Assignee | All Staff capabilities plus `admin:manage`, `admin:task:notify` |

There is no Team Lead product role. Capabilities describe permitted operation
categories; they do not claim that later task-creation or timer work packages
are complete.

Existing Client customer/login/name/email values and Client intake capability
remain compatible. A missing customer never implies Staff. Explicit Client
kind plus the Admin flag is invalid. A legacy Admin flag plus a nonempty
customer is ambiguous and requires a reviewed Staff enrollment before access
is granted.

For compatibility with the existing session columns, Staff principals use
`__SUPPORT_STAFF__` and Admin principals use `__SUPPORT_ADMIN__` as the
legacy customer value. These sentinels do not grant permission. The server
uses current account kind and capabilities. Client records cannot use these
reserved customer values.

## Revocation

The service must resolve current identity and enrollment before every
protected command. Removing the Admin flag retains Assignee access when the
user still has enabled Staff enrollment and ERP Support remains enabled.
The refreshed identity loses both Admin capabilities. Disabling the ERP
account, Support enrollment, or the stored enrollment denies access.

An existing Admin whose ERP Support flag is zero remains supported while the
Admin flag is active, preserving the prior explicit Admin enrollment
behavior. Removing Admin in that case denies access until the user is
explicitly enrolled for ordinary Staff access.

Do not serialize an old identity and treat it as current authorization.
`hasCapability` and `requireCapability` consume the freshly resolved identity,
not arbitrary browser-supplied objects.

## Validation and remaining acceptance

`tests/support-identity.test.mjs` adds synthetic behavioral cases for legacy
Client compatibility, Staff-only permissions, Admin inheritance, revocation,
disabled/Guest/mismatched identities, missing enrollment, contradictory
mappings, exact canonical IDs, forged browser flags and immutable issued
capabilities.

Tests must execute in Azure definition 194 with the integrated service and
UI changes. The pure resolver alone does not prove authenticated native ERP
workflows, deployed enrollment compatibility, or unchanged live Client
screens. Those claims require the relevant integration and W01/W15 evidence.

## 4 December 2026 — Assignee checkbox candidate

The requested ERP User checkbox is implemented in this source candidate behind
an explicit reviewed rollout policy. **The native Custom Field was installed on
4 December 2026 at 23:11:12 Asia/Dubai following the owner's explicit live-ERP
request. Checkbox-based Support authorization remains inactive.** The existing
authorized fixed-site ERP API verified the effective User schema and permission
rows; an authenticated ERP Desk visual check has not been performed.

### Installed ERP field — functional activation pending

| Property | Verified live value |
| --- | --- |
| DocType | User |
| Field name | `custom_support_assignee` |
| Label | Assignee |
| Type | Check |
| Insert after | `custom_support_admin` |
| Default | `0` |
| Required | No |
| Help text | Support Assignee mode is pending activation. This checkbox does not change Support access yet. Support Admins already have Assignee access. |
| Write permission level | **1**, using the existing effective System Manager read/write permission; no permission rows were changed. |

Native Custom Field `User-custom_support_assignee` and effective User metadata
both confirm this descriptor. It appears immediately after Support Admin and
before Support Customer. Existing Custom DocPerm already grants only System
Manager level-1 read/write access; effective permissions, Custom DocPerms and
Property Setters were unchanged. A real non-Admin self-service/API denial test
remains unperformed. The existing Support bridge must separately prove it can
read the canonical field, including its false value, before active policy is
accepted. Schema installation does not supply that production bridge proof.

### Reviewed activation policy

Existing deployments keep the original enrollment behavior unless their
existing site-qualified `SUPPORT_ENROLLMENTS_FILE` includes this additional
block:

```json
{
  "assigneeCheckbox": {
    "version": 1,
    "state": "ACTIVE",
    "fieldName": "custom_support_assignee",
    "schemaEvidenceSha256": "<SHA-256 of the reviewed installed field and permission evidence>",
    "backfillEvidenceSha256": "<SHA-256 of the reviewed current-Staff preservation readback>"
  }
}
```

The existing manifest `version`, exact `erpSite`, `reviewId`,
`reviewedBy` and `principals` remain mandatory. The example placeholders are
deliberately invalid; do not activate it before the actual evidence exists.
Both hashes must be exact lowercase SHA-256 values. The surrounding manifest
must preserve existing reviewed principals, including explicit denials.

The service records first adoption in the additive, site-qualified
`support_assignee_policy_reviews` table. Policy review rows are append-only
through this adapter; reusing a review ID with different policy evidence is
rejected. After adoption, removing the block, removing its configured file,
or restarting without its file fails closed instead of restoring legacy
Staff access. Ordinary checkbox-only users are not copied into a durable
Staff grant, so clearing the ERP checkbox cannot be defeated by a cached
checkbox enrollment.

Enrollment and policy are read from one current manifest snapshot. A policy
revision change during a fresh ERP User read or directory expansion rejects
that request and requires a refresh. An explicit disabled/removed reviewed
principal still cannot regain access merely by checking Assignee.

### Active-mode behavior

| Current verified ERP User | Result |
| --- | --- |
| Enabled; Support Admin checked; Assignee unchecked | Admin and Assignee, as before |
| Enabled; Assignee checked; no Client conflict | Assignee, My Tasks landing and DevPulse; no Admin or Client capabilities |
| Ordinary Staff; Assignee unchecked | Access denied even if an old Staff account-kind/enrollment grant exists |
| Enabled Client; Assignee unchecked; existing Support enabled/customer mapping | Existing Client role, screens and customer scope |
| Assignee checked together with conflicting Client/customer mapping | Access denied; resolve the mapping through reviewed administration |
| Disabled User or disabled/removed reviewed enrollment | Access denied |
| Canonical checkbox omitted or malformed after activation | Verification unavailable; no legacy fallback or complete Staff-directory claim |

The checkbox is an explicit Staff entitlement; it does not require the
existing Client-oriented Support Portal Enabled flag. Tasks still come only
from current Open native ToDo assignments for the exact canonical User ID.
An assignment to a username/local part, a Task's `_assign` text, another User
or a Project does not grant another Task. No assigned Tasks produces an empty
My Tasks list. Admin continues to have its broader existing administration
workspace in addition to its exact personal task list.

The common Staff directory now includes the additional checked-Assignee
cohort only in active mode. It feeds assignment choices, application owners,
Admin Team reports and the messaging Staff directory. All three cohorts use
existing strict bounded pagination and fresh identity verification. Missing
fields, malformed data, duplicate native identities, incomplete reads and
query failures cannot be presented as a complete empty list. Legacy mode
issues no optional-Assignee-field query against an older ERP schema.

### Required migration and preservation steps

1. Read the effective installed User DocType, relevant Custom Fields, Property
   Setters and Custom DocPerms through an authorized administrative interface.
   Resolve existing field names and verify administrative-only field writes,
   including the self-service API case. Verify bridge read access.
2. Before adding a default0 field, inventory every currently approved enabled
   non-Admin Staff identity using the actual current ERP identity and reviewed
   enrollment policy. Preserve canonical site/User IDs and approval
   provenance. Do not infer Staff from assigned Tasks, email addresses,
   customer absence or an old browser session.
3. Prepare the exact field and an exact allowlist backfill of1 only for those
   already approved Staff identities. Keep all Client mappings, Admin flags
   and unrelated User fields unchanged. An unreadable enrollment inventory
   blocks activation; it is not evidence of an empty Staff roster.
4. Apply the separately approved ERP migration while the application remains
   in legacy mode. Read back the field, administrative-only write controls and
   every allowlisted User. Compare effective role/capability membership with
   the before snapshot so default0 cannot silently revoke existing Staff.
5. Bind the actual schema/permission and backfill evidence hashes into the
   reviewed site-qualified manifest, preserving explicit principal denials.
   Activate only with the exact Azure-validated production candidate and the
   required production approval.
6. Verify a normal non-Admin Assignee login, exact own tasks, zero-assignment
   empty state, DevPulse, attempted unrelated task access, checkbox revocation,
   Admin inheritance and unchanged Client behavior through the normal UI/API.

The release is explicitly two stages:

- **Stage 1 — capable code, legacy mode:** deploy and verify the exact validated
  checkbox-capable candidate with the activation block absent and the
  existing enrollment behavior preserved. The established pre-feature
  rollback remains eligible only while checkbox mode has never been adopted.
- **Stage 2 — reviewed field/policy activation:** complete the effective field
  permission and existing-Staff backfill proof, then activate the bound
  policy only after a rollback or recovery target that also enforces checkbox
  mode has been validated and bound to the release plan.

After adoption, a pre-feature build such as 10933 or source 3ee2026e does not
understand the policy and could restore legacy Staff access. It is not an
eligible rollback target for active mode. If the current deployment tooling
cannot bind a verified enforcing rollback/recovery target, **Stage 2 activation
is blocked**. This source change grants no exception to the existing release
or approval guards, and does not claim that such a recovery target exists.

### Candidate validation

Added behavioral regressions cover checked/unchecked/missing fields, current
role revocation, unchanged legacy/Admin/Client contracts, conflicting
mappings, durable policy removal/restart protection, coherent review
snapshots, the built-in Administrator's explicit field projection,
checkbox-only directory inclusion, malformed cohort reads, own Task isolation
and DevPulse presentation.

The existing source migration rehearsal also initializes the additive
identity schema. It verifies no automatic grants in an older clone and
preservation of existing enrollment, audit and adopted-policy rows through
clone/replay/restore. The authoritative timer ledger is a separate database
and is untouched; no release table-hash exception is added.

Exact [Azure definition 194 build 10958](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10958) completed successfully at **20:59:41 Asia/Dubai on 4 December 2026** for source `48a462d2b84a11fb078c76c57879add280572920`. TestRun 1002674 recorded **1,337/1,337 passed**, including the 23 new regressions, with no failed build steps. Evidence artifact 6180 confirms zero failures/errors/skips; candidate artifact 6179 is published.

Bundled workspace 19/19, login 10/10, assignment 5/5 and installed Azure preview 10/10 also passed, with npm audit 0. The eight selected PNG and renderer-HTML hashes are identical to the reviewed 10952 captures; this comparison covers the Portal components, not the uninstalled ERP User field.

The candidate artifact does not support the bounded HTTP range retrieval used for independent manifest inspection. Its complete payload/manifest bytes were not downloaded; that limitation is retained, with no full-archive fallback or production deployment.

These results validate the source candidate. The subsequent native field installation and effective permission metadata verification are recorded below. Approved existing-Staff preservation/backfill, ordinary live Assignee acceptance, an enforcing recovery target and production policy activation remain incomplete. Any subsequent documentation-only commit is evidence bookkeeping, not a different tested application source.

All 16 source migration tests passed, including the additive enrollment/policy preservation case. The consolidated exact-build review is `azure-hotfix-10958-selected-review-20261204T170427Z.json`, SHA-256 `7541c2ffb2a1fe6406b753e2410c1b051a2356dc42f51dccb116ff1d2464e0e1`; the migration result receipt is `azure-hotfix-10958-migration-test-review-20261204T170354Z.json`, SHA-256 `b44ef705a6469611f7324234f234ec25798e29dd898618ae60f5da3434cec809`. Both remain in the existing `support-portal-dev/logs` directory. These migration results do not represent a native ERP schema change.


## Native field installed — 4 December 2026, 23:11 Asia/Dubai

The authorized fixed-site ERP principal `mimran@abitcons.com` was verified as an
enabled System User with System Manager before the mutation. The installer
rechecked field absence, exact effective metadata, existing level-1 permissions,
Property Setters and the five existing Admin records. It wrote a durable attempt
marker, then made exactly one `POST /api/resource/Custom%20Field`. HTTP 200 and
independent exact Custom Field/effective User metadata reads verified creation.
No automatic mutation retry was used.

Verified schema: `custom_support_assignee`, Check, label Assignee, default `0`,
permission level `1`, visible and editable under the existing System Manager
permission. Effective index 12 follows `custom_support_admin` and precedes
`custom_support_customer`. Temporary help explicitly says activation is pending
because installed Support build 10933 does not consume this field.

All pre-existing field definitions, effective permissions, Custom DocPerms and
Property Setters matched their before hashes. The five Admin users retain their
previous flags and modified timestamps; the new field reads zero for each.
There were 12 native GETs and one schema POST, zero User/role/permission writes,
zero messages and no production Support release or policy activation.

Evidence in the existing operational log directory:

- `support-assignee-user-schema-preflight-20261204T190518Z.json`, SHA256
  `115d2b74a5991f18b7f0b6e7748cd9fc03103c39f3f9c46dc773b8f77ec91661`.
- `support-assignee-field-install-20261204-attempt.json`, SHA256
  `34e4b77c6432b0f1bc3db8938c3524a71ed6cc00b7427d115db7ba715b333d5f`.
- `support-assignee-field-install-20261204-result.json`, SHA256
  `2db4034e1492d369234585346ecaceef2459f326e4f03395a3b7eaf907ba8f0c`.

A normal authenticated Support Applications read at 23:09:06 Dubai returned the
same five current eligible Staff owners, all existing Support Admins, from
`/api/support/applications`; no ordinary non-Admin Staff was in that current
eligible response. This is an effective eligible-directory observation, not an
inventory of every persisted enrollment/denial. Evidence:
`support-assignee-staff-inventory-live-read-2026-12-04T19-09-09-798Z.json`.
The native field installation did not invent a backfill allowlist or alter a
User merely to manufacture a non-Admin test session.

Installed 10933 continues to use legacy enrollment. Source 3059a04e (Azure 10968,
1,350/1,350 passing) includes the checkbox-capable application, but authoritative
activation also needs its reviewed enrollment manifest and enforcing recovery
path. The current source controller does not admit an `enrollmentsFile`
reference addition/replacement; its WhatsApp/Assistant amendments cannot be
repurposed. Stage 1 can deploy capable code in unchanged legacy mode through
the existing release process. Stage 2 needs a separately reviewed Assignee
configuration amendment plus actual schema/preservation evidence and a capable
recovery target. The current MCP cannot seal root-owned production inputs, and
Azure 196 only executes already-sealed inputs.

The owner has been asked which exact User should be used for Assignee-only
screen testing. No Admin has been demoted and no new identity has been created.
A currently enrolled legacy Staff user may use the existing ordinary-Assignee
flow only with its genuine existing Staff entitlement, Support Portal Enabled
and Admin off; that would test existing screens, not prove the new checkbox
controls access. Never temporarily grant Admin or inject browser roles to make
that path available.


## Selected Kamran login repair — 4 December 2026, 23:23 Asia/Dubai

The owner selected Muhammad Kamran (`jamkamran@abitcons.com`) for Assignee-only
testing and supplied screenshots with Support Admin off and Assignee on. A fresh
native read confirmed those values were saved by Administrator, while Support
Portal Enabled remained zero. The User was enabled, had no Support Customer
mapping, and the optional account-kind field was absent.

Installed 10933 requires Support Portal Enabled for ordinary Staff. Its existing
verified-Admin enrollment mechanism had already preserved Kamran's legitimate
Staff membership; the normal live Applications response at 23:09 Dubai included
him before the owner's Admin removal. No temporary Admin grant, private database
edit, new identity or browser role injection was used.

Under the owner's login-repair instruction, exactly one native User PUT changed
`custom_support_portal_enabled` from 0 to 1. The request used a freshly read User
version, followed a durable intent record and returned HTTP 200. Independent
readback at 23:23:22 Dubai verified Admin=0, Assignee=1, enabled=1, customer=null,
and unchanged role rows and compared unrelated nonsecret persistent fields.
There was no retry, password/reset operation, message or new policy activation.

At 23:23:42 Dubai, the actual signed-in Support Admin Applications page made its
normal authenticated request to the installed backend. HTTP 200 again returned
Kamran among eligible Staff owners while his native Admin flag was zero. Health
still identified healthy build 10933/source7acd033e. This confirms current live
Staff eligibility through the real backend, without claiming a completed
password login or an observed non-Admin browser session.

The screenshot also showed the separate message that ERPNext sign-in did not
respond. Installed code emits that only when its single password POST throws
before credentials/roles can be checked. Current MCP-process Python and native
Node reads reached ERP /login and /api/method/ping successfully; they do not
prove a credential POST from the exact backend process. The underlying failed
POST detail is unavailable through permitted logs. No restart, timeout change,
automatic password retry or wrong-password test was justified. The owner was
asked to perform one fresh normal Kamran login and report its result.

Evidence in the existing operational log directory:

- `support-kamran-assignee-state-read-20261204T192104Z.json`, SHA256
  `73eed7d95fffa6c403d018617ff92440a41360b6c8915dc750fbb16131173199`.
- `support-kamran-assignee-enable-20261204-attempt.json`, SHA256
  `ba9ff03fdf92e6f191c918f6cad8dbbc39753d0d6dacdab2c167094acf15be9e`.
- `support-kamran-assignee-enable-20261204-result.json`, SHA256
  `24044b342d3691b89579d8c1f49e947406d83030f9259faaccb5ebcfdeaa1ce2`.
- `support-assignee-staff-inventory-live-read-2026-12-04T19-23-45-834Z.json`.
- `support-login-transport-diagnosis-20261204T1921Z.json`, SHA256
  `16038f86216580d856a7914240a3cc6bc5cdbc144ea5d2715c67c749fc17ed81`.

This repairs one existing User's supported legacy Staff access. The new
Assignee-checkbox policy is still inactive globally: toggling that checkbox
alone is not yet the live access-revocation mechanism. The active Staff path
still relies on its genuine enrollment and Support Portal Enabled, with
Admin capabilities controlled by the separate current Support Admin flag.

## Owner-observed Kamran login and personal reporting request

The owner's subsequent screenshot on 4 December shows Muhammad Kamran signed
in normally at https://support.abit.ai/#support-portal/STAFF?view=projects,
with the personal DevPulse menu. This establishes owner-observed login success
after the narrow repair above. It supersedes the earlier request to retry login;
it is not an independently executed non-Admin permission/API acceptance test.

The owner then requested a dedicated Assignee dashboard and reports. The
candidate adds personal Dashboard and current-assignment Task/Project Reports
while retaining the independently authorized OWN historical Time Reports.
This UI work uses the existing personal APIs and does not activate the general
Assignee-checkbox policy or alter native User fields.
