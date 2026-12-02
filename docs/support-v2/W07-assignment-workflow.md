# W07 — unified approval and native assignment DEV checkpoint

ERP task: TASK-2026-06504. Specification v2.0: T13, T14, T15.

This module is a DEV implementation checkpoint. Native installed ERP execution, authenticated Client regression, actual notification delivery and full package acceptance require separate evidence. Synthetic adapters do not establish those results.

## Scope and invariants

The portal, WhatsApp and email integrations call one command in server/support-assignment-workflow.js. It accepts an existing ERP Task ID and never exposes a Task creation operation. The existing W06 SupportTicket, intake UUID, Task mapping and original history remain unchanged.

ASSIGN approves a pending ticket only after a complete native read proves one exact open ToDo for the desired ERP user and Task. A method response, an _assign display value or a partial ToDo page is insufficient. The same transaction commits the APPROVED gate, native receipt, audit and one AssignmentVerified outbox event. An unavailable or uncertain native operation remains pending; no verified event is produced.

A different assignee requires REASSIGN, a 3–1000 character reason and a fresh version. That opaque version includes native ToDo IDs and exact ERP users, the candidate state revision and ticket approval revision. External assignment changes invalidate a previously captured version even when candidate state has not changed.

Reassignment first proves the new user's assignment, then uses the installed removal adapter for the exact previous user and observed ToDo IDs. Multiple existing users or duplicate native ToDos are refused for explicit scoped review. The command does not silently remove unrelated collaborators. Every timer eligibility check must apply isTaskPending(taskId), in addition to the existing W06 approval gate and fresh native assignment check. No elapsed session or ERP time row is edited.

Each command persists actor, channel, immutable input, observed native baseline and write-dispatch markers before a native call. Per-task ownership and bounded leases serialize competing admins and channels. Dispatched add/remove calls are never automatically repeated after uncertainty. Read-only commandStatus reconciliation recovers exact native evidence after a timeout or restart. Recovery is bound to the original actor, whose current Admin authorization is checked again.

A same-target repeat checks the current native assignment and returns its existing verified event without another ToDo or notification event. An old receipt after reassignment or assignment removal cannot return a verified ACK. Loss of a previously verified native assignment gates the ticket back to Pending Review and requires an explicit reviewed command.

## Provider contract

Create the workflow after createClientIntakeWorkflow initializes the shared candidate database:

- authorize(ctx, scope) returns verified:true, erpUser equal to the current actor and isAdmin:true. Commands naming an assignee additionally require exact assignee and eligible:true.
- readAssignments(ctx, scope) returns verified:true, complete:true, exact erpSite and taskId, and every open native ToDo as name/reference_type/reference_name/allocated_to/status. Scope and pagination must be checked by the native adapter.
- addAssignment(ctx, scope) uses the installed assignment method with native notifications disabled until workflow verification. Its return value is never success proof.
- removeAssignment(ctx, scope) removes scope.previousAssignee, using scope.toDoIds and scope.expectedNativeAssignments to detect stale native state. Scope.assignee continues to identify the desired new target for authorization.
- Both mutation adapters revalidate current actor, task/project/company, eligible target and the complete expected native assignment set immediately before the native operation.
- Credentials remain server-side references. Provider failures are reduced to safe pending receipts.

Public command shape:

    execute(ctx, {
      requestId, taskId, assignee,
      action: "ASSIGN" | "REASSIGN",
      expectedVersion, reason,
      channel: "PORTAL" | "WHATSAPP" | "EMAIL"
    })

A verified result contains state:"VERIFIED", verified:true, taskId, assignee, nativeToDoId, eventId, version and requestId. Pending native outcomes throw HTTP 503 with a non-success error.assignment receipt. Authorization failures do not expose that receipt.

status(ctx, taskId) provides current native assignment state and the next version. commandStatus(ctx, requestId) performs read-only recovery; it does not resend native writes. events({limit,offset}) is a trusted server-only read of the business event stream, not evidence of delivered notifications.

## Candidate approval migration

W06's initial SQLite candidate table permits only PENDING_REVIEW. migrateSupportTicketApproval widens that one candidate constraint to PENDING_REVIEW or APPROVED in a savepoint, preserving every original column, row, index and trigger. It checks the full known column list, compares all rows before/after and rejects unknown constraints or foreign-key dependencies. Existing identity immutability triggers remain enforced. Reinitialization is idempotent.

This migration does not identify the deployed database engine or alter native ERP schema. Apply only to the verified DEV candidate store through authorized application initialization. W14 still owns complete migration rehearsal, backup/reconciliation and rollback. Reverting to the earlier one-state constraint cannot discard approved records; native and candidate approval evidence must first be reconciled.

## Focused verification

tests/support-assignment-workflow.test.mjs covers migration preservation/fail-closed behavior; existing-Task approval; missing, foreign, closed or incomplete native proof; duplicate requests and channels; stale native versions; explicit reassign and elapsed preservation; multiple collaborator protection; pre-existing exact assignment reuse; role, site and target rejection; authorization revocation; restart/lease recovery; concurrent DB connections/Admins; uncertain add/remove; unexpected native collaborators; atomic outbox failure/recovery; lost native assignment and stale ACK denial; actor-bound recovery; malformed input; provider-text redaction; immutable intent/dispatch guards; and bounded events.

Run only in Azure DevOps definition 194 with the existing support DEV pipeline. The integration owner records exact commit, native Azure test run, all results, ERP progress note and status readback. No local test/build or production activation is performed by this checkpoint.

## Open acceptance

- Installed native DEV Task/ToDo assignment and removal behavior and service permissions.
- Actual approve → exact native readback → My Tasks → eligible Start flow through W10.
- Approved recipient notification/ACK delivery and readback through W08/W09.
- Authenticated unchanged Client before/after journeys and deployed source/schema reconciliation.
- Explicit operational review path for native multi-assignee tasks and permanently uncertain writes.
- W14 complete migration and rollback rehearsal; W15 acceptance against actual DEV runtime.

Client rendering, fields and navigation are not changed by this core module. Production deployment and real-recipient messages retain their approval gates.
