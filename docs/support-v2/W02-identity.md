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
an explicit reviewed rollout policy. **No live ERP Custom Field, permission,
User flag or production configuration was changed by this work.** A normal
ERP Desk read currently reaches the sign-in page, so the installed User schema,
field name collision check and effective administrative permissions remain
unverified. The proposed canonical name is not a claim that this field exists
in production.

### Requested ERP field descriptor

| Property | Proposed value |
| --- | --- |
| DocType | User |
| Field name | `custom_support_assignee` |
| Label | Assignee |
| Type | Check |
| Insert after | `custom_support_admin` |
| Default | `0` |
| Required | No |
| Help text | Grants access to this user's assigned tasks and DevPulse. Support Admins already have this access. |
| Write permission level | **Unresolved until the effective live User permissions are inspected. Do not assume level0 or level1.** |

This descriptor is a review plan, not an importable or approved live migration.
The field must be writable only through the intended administrative User
management authority. A self-service User owner must not be able to enable
their own Staff access through the form or API. The existing Support bridge
must also be able to read the canonical field, including its false value, on
every freshly verified User document. Placement below Support Admin alone
does not establish these permissions.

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

These results validate the source candidate. Native User-field installation, effective live field permissions, approved existing-Staff backfill, ordinary live Assignee acceptance, an enforcing recovery target and production policy activation remain unexecuted. Any subsequent documentation-only commit is evidence bookkeeping, not a different tested application source.

All 16 source migration tests passed, including the additive enrollment/policy preservation case. The consolidated exact-build review is `azure-hotfix-10958-selected-review-20261204T170427Z.json`, SHA-256 `7541c2ffb2a1fe6406b753e2410c1b051a2356dc42f51dccb116ff1d2464e0e1`; the migration result receipt is `azure-hotfix-10958-migration-test-review-20261204T170354Z.json`, SHA-256 `b44ef705a6469611f7324234f234ec25798e29dd898618ae60f5da3434cec809`. Both remain in the existing `support-portal-dev/logs` directory. These migration results do not represent a native ERP schema change.
