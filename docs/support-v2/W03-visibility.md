# W03 — canonical WorkItem visibility in the DEV candidate

## Scope and current boundary

This change adds a server-side WorkItem registry and Client privacy policy to the verified `ABiT-Consulting/abitcons_website` candidate. The adapter uses the `node:sqlite` database already used by that candidate. It does **not** establish the production origin, deployed revision or actual production database engine. W01's source/schema reconciliation and authenticated Client baseline remain required before deployment or final acceptance.

No task body, attachment content, customer business row or credential is stored in the registry. It stores canonical identity, origin, visibility and the review/audit history necessary to decide whether a Client may receive a task.

## Identity and privacy invariants

- A WorkItem key is the canonical configured ERP site plus the exact, case-sensitive ERP Task ID. Different ERP sites may have the same Task ID without colliding.
- Site keys accept HTTP(S), normalize URL host/default port and remove trailing slashes. Credentials, query strings, fragments and encoded slash ambiguity are rejected.
- An unknown task has no Client visibility. An `ERP_IMPORT` is private until an explicit reviewed legacy allowlist grants visibility.
- `INTERNAL` is always private and has no originating SupportTicket. Both JavaScript validation and SQLite constraints enforce this.
- A `CLIENT_TICKET` may be visible. At the W03 checkpoint, the candidate wrote directly to ERP Task without a separate SupportTicket, so existing originating references may be null. W06 now creates a durable local SupportTicket and records its real originatingSupportTicket identity for new accepted Client intake in the same transaction as application binding and TicketCreated. Historical null references are preserved; this adapter never fabricates them.
- A `LEGACY_REVIEWED` task is visible only through an audited allowlist import. New legacy grants cannot be created through the ordinary `record()` function.
- Client access additionally requires the current authenticated customer's exact match with the task's current project customer. The caller must resolve current ERP project scope; the registry is not a substitute for that check.
- Ordinary mapping writes cannot change origin or replace an originating ticket identity. Authorized later visibility decisions require an actor, reason and optional expected revision. A stale expected revision cannot restore revoked visibility.
- Only a visible `CLIENT_TICKET` satisfies `canEmitClientIntakeAlert()`. Internal, imported and legacy backfill tasks never qualify as new Client intake events.

## Integration API

```js
import {
  createWorkItemRegistry, canClientAccessTask, assertClientTaskAccess,
  canEmitClientIntakeAlert,
} from './support-work-items.js';

const registry = createWorkItemRegistry({ db, erpSite: configuredErpUrl });
const mappings = registry.getMany(tasks.map(task => task.name));
const visibleTasks = tasks.filter(task => canClientAccessTask(
  mappings.get(task.name),
  {
    erpSite: configuredErpUrl,
    customer: verifiedSession.customer,
    projectCustomer: accessibleProjectById.get(task.project)?.custom_support_customer,
  },
));
```

Filter **before** serializing rows or deriving task/ticket/project/company counts. Reuse `assertClientTaskAccess()` for direct task, activity, reply, attachment metadata/content and export paths. Its denial is a generic `404 Task not found.` with no task title, filename or record identity.

`getMany()` retrieves every supplied identity in batches of 400 parameters; it does not silently truncate long lists. A missing key remains private.

For a newly created and verified Client intake task, trusted server code records the origin after the ERP write and before publishing that task, files or notifications:

```js
registry.record({
  erpTaskId: created.name,
  origin: 'CLIENT_TICKET',
  customerVisible: true,
  originatingSupportTicket: null,
}, {
  actor: verifiedSession.erpUser,
  reason: 'Authenticated Client intake',
});
```

These write APIs are for trusted server/operator code. Never derive origin, visibility, audit actor or reviewed allowlist membership from a Client request body. Internal creation remains gated on the actual W03 isolation acceptance; this module does not create Internal tasks or expose a public classification endpoint.

## Reviewed legacy reconciliation

The W01 Client baseline must supply the legitimate visible ERP Task IDs. Do not import an entire customer project merely because its tasks exist in ERP. The configured reviewer/manifest must be approved through the existing administrative process; a review ID is an audit identity, not authorization by itself.

```js
registry.importReviewedLegacy([
  { erpTaskId: 'TASK-FIXTURE-1' },
  { erpTaskId: 'TASK-FIXTURE-2' },
], {
  reviewId: 'reviewed-baseline-version-1',
  reviewedBy: 'authorized-reviewer@fixture.test',
});
```

The import is atomic and validates all conflicts before granting any visibility. Duplicate IDs, wrong-site entries, Internal/Client-ticket origin conflicts and a later revoked legacy mapping cause a conflict instead of partial migration. Review membership is sorted and immutable. The same review ID, reviewer and identities can be replayed after process restart without duplicate WorkItems or audit events. Reusing that ID with different identities/reviewer, or after rollback, is rejected. Replaying a review does not reverse a later privacy decision; the current mapping remains authoritative.

The five candidate tables are `support_work_item_schema`, `support_work_items`, `support_work_item_audit`, `support_work_item_reviews` and `support_work_item_review_members`. Schema version 1 is explicit. An unsupported version fails closed and requires a reviewed migration; it is never rewritten silently.

## Rollback and history preservation

```js
registry.rollbackReview('reviewed-baseline-version-1', {
  reviewedBy: 'authorized-reviewer@fixture.test',
  reason: 'Approved rollback after baseline reconciliation',
});
```

Rollback preserves canonical ERP IDs and every audit record. New mappings introduced by the reviewed allowlist become private `ERP_IMPORT` records; existing imported mappings return to their earlier state. No ERP Task, comment, file or original history is deleted or changed. Existing visible rows that were merely acknowledged by a second review are not revoked by rolling back that second review.

If any changed mapping has a later revision, rollback rejects the entire operation until that work is reconciled. Repeated rollback is idempotent. A rolled-back review cannot be reactivated by replaying its old manifest; remove/replace that configured manifest before an application restart. A new approved review requires a new review ID.

## Verification and remaining acceptance

`tests/support-work-items.test.mjs` contains behavioral fixtures for unknown imports, Internal privacy, current customer/site scope, case-sensitive identity, invalid site URLs, audit attribution, revocation/concurrency, legacy import conflicts, duplicate detection, replay/restart, more than one SQL batch, rollback and schema-version rejection.

No local build or tests were run for this module. Execute the tests through the existing isolated Azure validation definition 194 and record its actual result. The integrated service tests must separately prove that lists/counts/direct reads/activity/replies/files/exports all use the policy before serialization or upstream writes. Passing the pure policy tests alone is not full W03 workflow acceptance.

Remaining production-dependent evidence: deployed adapter/schema reconciliation; approved complete legacy Client-visible allowlist; authenticated before/after Client workflow comparison; installed ERP file-access behavior; verified migration/rollback in the chosen target database. No production schema migration or activation is authorized by these candidate changes.
