# W02/W03 isolated DEV integration

Owner authorization on 2 December 2026 permits independent candidate implementation and testing while W01 deployment/source/schema and authenticated Client baseline remain open. Existing ERP dependency records are preserved. This change does not configure DNS, deploy production, migrate a live database or send messages.

## Candidate scope

Repository: ABiT-Consulting/abitcons_website. Branch: dev/support-v2-w01-20261201.
Starting checkpoint: b434c039a8370ee84b30469ef15da805610b8bea, Azure194/build10603/TestRun1000324, 33 passed.

The existing Node ERP service remains the password authentication and session boundary. It now resolves current server capabilities on every request. Sessions are bound to their canonical ERP site; old unbound sessions must sign in again when this candidate is activated. Existing enabled Client mappings retain the Client identity fields. Staff requires explicit enrollment, and Admin includes Assignee. Existing verified Admin enrollment is retained as Staff when Admin is removed, provided ERP Support access remains enabled.

The original Client dashboard renderer, HTML, CSS, ticket form and conversation controls are retained. Staff uses a separate My Tasks view. Admin's personal list uses native open ToDo assignments for its exact canonical ERP user, without email-local-part or username inference. Assigned task IDs are complete and deduplicated within the existing bounded pagination policy. W04's broader catalog/device acceptance is not claimed by this W02 landing.

## Trusted enrollment configuration

Optional server configuration: SUPPORT_ENROLLMENTS_FILE points to a private reviewed JSON file:

```json
{
  "version": 1,
  "erpSite": "https://erp.example.test",
  "reviewId": "staff-enrollment-review-001",
  "reviewedBy": "authorized-reviewer@example.test",
  "principals": [
    {"erpUser": "canonical-staff@example.test", "accountKind": "Staff", "enabled": true}
  ]
}
```

These are synthetic examples, not approved real users. Configuration is server-only, re-read on each authorization, checked against the exact ERP site, and audited in the candidate store. Removal, disablement, missing or malformed configuration fails closed rather than restoring cached grants. Browser role flags, task origin and visibility fields cannot provision staff.

The optional ERP custom_support_account_kind field is used only when actually present. This change creates no ERP field. Confirm the installed enrollment model before live activation.

## Client visibility migration prerequisite

The candidate uses the already existing node:sqlite session adapter for the isolated WorkItem mapping. This is not evidence that production uses SQLite.

Unknown imports default private. Internal mappings cannot be client-visible or carry an originating SupportTicket. The site + ERP Task ID key is unique, and mappings/audit history retain original IDs. A reviewed allowlist is required to retain legitimate legacy Client visibility:

```json
{
  "version": 1,
  "erpSite": "https://erp.example.test",
  "reviewId": "client-baseline-review-001",
  "reviewedBy": "authorized-reviewer@example.test",
  "records": [{"erpTaskId": "TASK-REVIEWED-001"}]
}
```

Set SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE only to the reviewed manifest. Initialization imports it atomically and idempotently. Empty/unreviewed mappings deliberately disclose no legacy tasks. Do not activate this candidate for real Clients without the complete verified baseline and reviewed mapping.

The registry exposes importReviewedLegacy and rollbackReview for an authorized migration adapter. Rollback preserves ERP identities and audit records, removes only review-granted visibility, and refuses to overwrite a later mapping change. No public route can call these operator methods. Adapt the persistence layer to the proven deployed engine if it differs; do not apply candidate SQLite DDL to an unknown backend.

## Guarded API paths

- Existing overview, activity, reply and Client creation paths reuse the current session and visibility policy.
- GET /api/support/my-tasks requires Assignee capability, including Admin.
- GET /api/support/tasks and /api/support/tasks/export search/export only authorized filtered rows.
- GET /api/support/tasks/:id uses current customer/project + mapped visibility for Clients, exact current ToDo assignment for ordinary Staff.
- GET /api/support/tasks/:id/attachments and /attachments/:fileId/content validate task access and file ownership before metadata or bytes.
- Attachment URLs are not exposed upstream URLs. The proxy allows only the configured ERP origin's file paths, refuses redirects/traversal, caps content at 10 MiB, and returns attachment/no-store/nosniff headers.
- Existing Admin notify requires fresh admin:task:notify capability before any write.
- Client intake determines CLIENT_TICKET origin on the server and records visibility before the existing private upload path. Request-supplied roles/origin cannot change it.
- Browser intake alerts require explicit visible CLIENT_TICKET origin. Internal/imported work cannot create these intake alerts.
- Internal creation/timers are later packages; this change does not activate internal writes or advertise unavailable actions.

Project/task counts and Client progress are computed only from visible rows. Native ERP percent_complete may include internal tasks and is therefore not exposed as a Client task aggregate.

## Validation and exact remaining gates

Azure definition194 is the existing synthetic-only validation lane, on this branch, without release consumers or deployment tasks. It runs the existing regression suite plus new identity, enrollment, registry, service/route and Staff UI behavioral fixtures. All new ERP fixtures are synthetic and network interception rejects real/foreign hosts. Test/build evidence is recorded against the actual committed revision in Azure and the existing ERP tasks.

Remaining before package completion/activation:

1. W01 actual frontend/bridge/backend hosting and deployed revision reconciliation.
2. Installed database engine/schema identity, migration adapter and complete reviewed legacy Client allowlist.
3. Authenticated before-baseline and target-runtime Client regression; source preservation alone is not full screen/workflow acceptance.
4. Native ERP assignment/enrollment and attachment ACL evidence. Existing public ERP files can remain directly public outside this guarded portal; metadata/ACL remediation requires actual installed evidence and its authorized migration.
5. Later self-assignment/time/device/messaging acceptance stays with its owning work packages. No production release or real-recipient tests are implied by passing synthetic CI.
