# W07 — unified approval and native assignment DEV checkpoint

ERP task: TASK-2026-06504. Specification v2.0: T13, T14, T15.

This module is a DEV implementation checkpoint. Native installed ERP execution, authenticated Client regression, actual notification delivery and full package acceptance require separate evidence. Synthetic adapters do not establish those results.

## Scope and invariants

The portal, WhatsApp and email integrations call one command in server/support-assignment-workflow.js. It accepts an existing ERP Task ID and never exposes a Task creation operation. The existing W06 SupportTicket, intake UUID, Task mapping and original history remain unchanged.

ASSIGN approves a pending ticket only after a complete native read proves one exact open ToDo for the desired ERP user and Task. A method response, an _assign display value or a partial ToDo page is insufficient. The same transaction commits the APPROVED gate, native receipt, audit and one AssignmentVerified outbox event. An unavailable or uncertain native operation remains pending; no verified event is produced.

A different assignee requires REASSIGN, a 3–1000 character reason and a fresh version. That opaque version includes native ToDo IDs and exact ERP users, the candidate state revision and ticket approval revision. External assignment changes invalidate a previously captured version even when candidate state has not changed.

Reassignment first durably records and verifies the authoritative timer cutoff for the previous native ToDo. It then proves the new user's assignment and uses the installed removal adapter for the exact previous user and observed ToDo IDs. Multiple existing users or duplicate native ToDos are refused for explicit scoped review. The command does not silently remove unrelated collaborators. Every timer eligibility check must apply isTaskPending(taskId), in addition to the existing W06 approval gate and fresh native assignment check. Previously captured intervals and existing ERP time rows retain their original owner. The shared timer ledger freezes future elapsed time at the authorized boundary without automatically submitting time.

Each command persists actor, channel, immutable input, observed native baseline and write-dispatch markers before a native call. Per-task ownership and bounded leases serialize competing admins and channels. Dispatched add/remove calls are never automatically repeated after uncertainty. Read-only commandStatus reconciliation recovers exact native evidence after a timeout or restart. Recovery is bound to the original actor, whose current Admin authorization is checked again.

A same-target repeat checks the current native assignment and returns its existing verified event without another ToDo or notification event. An old receipt after reassignment or assignment removal cannot return a verified ACK. Loss of a previously verified native assignment gates the ticket back to Pending Review and requires an explicit reviewed command.

## Provider contract

Create the workflow after createClientIntakeWorkflow initializes the shared candidate database:

- authorize(ctx, scope) returns verified:true, erpUser equal to the current actor and isAdmin:true. Commands naming an assignee additionally require exact assignee and eligible:true.
- readAssignments(ctx, scope) returns verified:true, complete:true, exact erpSite and taskId, and every open native ToDo as name/reference_type/reference_name/allocated_to/status. Scope and pagination must be checked by the native adapter.
- addAssignment(ctx, scope) uses the installed assignment method with native notifications disabled until workflow verification. Its return value is never success proof.
- removeAssignment(ctx, scope) removes scope.previousAssignee, using scope.toDoIds and scope.expectedNativeAssignments to detect stale native state. Scope.assignee continues to identify the desired new target for authorization.
- freezeAssignmentTime(ctx, scope) is mandatory for reassignment/removal. Scope includes actor, requestId, taskId, previousAssignee, exact toDoIds, immutable whole-second boundaryMs and boundaryBasis:"AUTHORIZED_PRE_REMOVE". It returns exact site/request/task/owner/cutoff, verified:true, complete:true, ledgerId, receiptId and frozenSessionIds only after the same authoritative DevPulse ledger has persisted its fence and all affected clocks. Missing or uncertain proof leaves W07 pending before native mutation.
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

## Reassignment timing boundary correction — T15 / T22 / T23 / T25

The specification's reassignment edge case requires ending or freezing future work at an authorized boundary while preserving captured time and prior assignment evidence. A later manual Stop is insufficient: the old user's clock must not accrue the delay after ownership changes.

The controlled W07 command now records its authorized cutoff **before the first native reassignment mutation**, while the exact original open ToDo is still observed. This is a conservative, explicit workflow cutoff, not an inferred native transaction timestamp. The callback uses the authenticated Admin identity and the existing sole-writer ledger. It never fabricates a login for the previous assignee.

In one ledger transaction, the W10 adapter persists an immutable old-ToDo fence and pauses all matching Single/Independent clocks plus any Shared group containing the task. A Shared group's full original selection and weights remain frozen; time is not redistributed when one member is reassigned. Unrelated Independent clocks continue. The receipt, exact UTC cutoff, original elapsed state and any late observed unverified exposure are retained. No Timesheet is created by reassignment.

Start checks the old-ToDo fence inside its state transaction, closing a race where native validation began before the handoff. A frozen interval cannot resume, even if the same person later receives a new ToDo: Stop preserves its original ownership period, then a new Start uses the genuinely new assignment. Stop after a long delay uses the recorded cutoff and original segments. Receipts survive restart and replay without adding a second segment or dispatching duplicate native assignment operations.

An existing immutable SaveIntent whose segments extend beyond the proposed cutoff is never truncated or rewritten. The boundary remains pending with an explicit review issue. Active unbound/legacy sessions or groups also block complete proof and remain unchanged until reviewed migration. The command cannot silently ignore them.

At native save, the original open ToDo must still be exact, or a verified same-ledger cutoff must cover every frozen UTC segment. A direct ERP reassignment/removal outside Support has no reliable historical cutoff from polling alone. A delayed Stop retains the observed elapsed segments and immutable PENDING intent, exposes Needs Review, and sends no Timesheet. Resolution requires authoritative native assignment history or an approved operator reconciliation; current absence or a newly observed ToDo is not substituted for historical proof.

Focused new regressions cover missing/false cutoff proof, lost receipt/restart, external removal before the controlled boundary, delayed Stop, stale Start validation, new-assignment eligibility, independent isolation, shared selection conservation, immutable intent conflicts, pre-cutoff pending intents, legacy preservation, current Admin checks and external-removal native-save denial. These are candidate tests for Azure execution; no installed or physical-device acceptance is claimed by source presence.


## Native rejection after a frozen handoff — remaining recovery gap

Reviewed at Azure10750/commit5544a51554a7e3e9613f76b2cf729d1efb28ae49. If current authorization fails before the durable native dispatch flag, restoring authorization and replaying the same immutable request can proceed. If native dispatch has already been recorded and its result is rejected or uncertain, the command remains PENDING and retains the Task lock. The original ToDo stays fenced: its captured interval can Stop, but it cannot Resume or start another interval on that same old assignment.

The supported forward path is reviewed native reconciliation of the original desired assignment, followed by the original Admin's read-only command status/readback. Only exact verified native state completes the command. If ownership must subsequently return, use a fresh explicit reassignment that creates a genuinely new eligible native ToDo.

A dispatched request cannot be blindly restored or retried. Resetting dispatch flags, deleting fences, merely restoring permissions, or inferring that a timed-out write never occurred is not supported. The candidate recovery extension below provides safe read-only reconciliation and a deliberately gated final-outcome interface. The deployed native operation journal remains unverified; automated cancellation is unavailable until its adapter and actual evidence are reviewed. No actual native recovery is established by synthetic tests.


## Admin recovery candidate — restart, rejected dispatch and exact native outcomes

The existing task-assignment GET now returns `pendingCommand` only to the original currently authorized Admin. It contains the original immutable request ID, desired target, action, reason, channel, version, dispatch stages, exact original ToDo identities, latest complete native readback and retained time-boundary state. Another Admin receives the recovery owner's canonical User, without the other actor's command payload. An Admin can reload the page, choose the same ERP Task and recover the original pending command without creating another request.

The existing **Check native result** control invokes `commandStatus` and never dispatches native add/remove calls. It retains fresh pending readback, displays the original/current ToDo IDs and identifies the exact required operator evidence. **Resume same command** is offered only before a durable dispatch and only for a Portal-origin request. Messaging-origin commands keep their original channel and cannot be resubmitted as Portal requests. A dispatched or uncertain command remains pending when no reviewed operation journal exists; the screen explicitly explains this limitation.

The supported forward resolution is unchanged: the original desired assignment must be the complete exact native open-ToDo result, the timer cutoff must remain verified, and the current Admin and target must pass fresh checks before approval and one AssignmentVerified event. A partially successful reassignment with both original and new owners remains pending. An authorized native operator may complete the original desired operation; the portal's next readback can then verify it. The portal does not silently remove or restore native assignments during recovery.

### Optional final no-effect outcome provider

Enable only when `providers.assignmentOutcomesReviewed === true` and `providers.readAssignmentOutcome` is the reviewed authoritative native journal adapter. Standard ToDo state, a method response, an HTTP error, a browser claim, or local audit flags cannot supply this proof. No installed ERP journal is assumed by the candidate.

The read-only provider receives original `erpSite`, `actor`, `requestId`, `taskId`, target/action/channel/reason, immutable `intentHash`, `baselineHash`, and every dispatched `operations:[{stage,idempotencyKey}]`. Each idempotency key is the exact original `assignment:<erpSite>:<requestId>:<stage>`.

Required response:

```js
{
  verified: true, complete: true, final: true, noFurtherWrites: true,
  erpSite, requestId, taskId, actor, intentHash, baselineHash,
  outcome: "REJECTED" /* or "CANCELLED" */,
  sourceId, revision,
  operations: [{
    stage: "add" /* or "remove" */, idempotencyKey,
    final: true, outcome: "REJECTED" /* or "CANCELLED" */,
    effect: "NONE", sourceId
  }]
}
```

The provider must prove every dispatched operation is terminal, had no effect, cannot execute or retry later, and is correlated with the original intent. There can be no missing, duplicate, unrelated, successful, uncertain or still-running operation. Two identical complete journal reads and two exact original native-assignment readbacks are required. Fresh original Admin authority and the same task lease are checked before the local atomic commit. A now-disabled target does not prevent reading its rejected operation; assignment success still requires current eligible-target proof.

Only after those checks, the local command becomes terminal `CONFLICT` with `NATIVE_REJECTED` or `NATIVE_CANCELLED` and one immutable `support_assignment_recoveries` receipt. The public result is `state:"CANCELLED", verified:false, outcomeVerified:true`; this explicitly is not assignment success. The task lock is released but its state remains LOST/Pending Review, and no AssignmentVerified event or notification is emitted. Existing immutable request, dispatch flags, native receipts, cutoff, captured time, timer fences and original assignee history remain intact. Recovery receipts cannot be updated or deleted. Replay reads current native state without creating another receipt or modifying a later command.

This operation does not restore the prior owner or resume the frozen interval. The Admin must read current native assignment and issue a fresh reviewed command. The old ToDo remains ineligible for new timer intervals; a genuinely new eligible native ToDo is required. Old captured time can still be stopped/saved using its existing immutable boundary evidence. A successful add followed by rejected removal cannot be cancelled using this no-effect path; its original forward outcome requires native operator reconciliation.

### Candidate verification and remaining native acceptance

Prepared Azure cases cover restart recovery, original-actor binding, absent/unreviewed journal, complete final rejected/cancelled proof, immutable recovery receipts and cutoff, safe fresh handoff, malformed/foreign/nonfinal/mismatched evidence, changing revision/native readback, revoked Admin, concurrency, target deactivation and partial-success forward recovery. UI cases cover reload restoration, owner identification, no resubmission after dispatch, retained readback, exact cancellation receipts, missing proof and channel preservation. Run results belong to the integration owner's Azure evidence; these source changes alone are not a test pass or native acceptance.

Remaining required native input: an authorized final operation journal with original command correlation and terminal no-future-effect semantics. If unavailable, keep automated cancellation disabled and use the visible reviewed forward-resolution path. Production/message approval gates and Client screens remain unchanged.

## Manual-time historical assignment adapter contract

The current multi-time kernel accepts `historicalAssignment:{verified:true,complete:true,taskId,erpUser,intervals:[{sourceId,fromMs,toMs}]}` only when one authoritative interval covers the entire requested manual `fromMs..toMs`. `toMs:null` is valid only when the source proves that assignment remained active through the requested interval end. The ERP adapter must additionally validate exact `erpSite`, current task/project/company/user/Employee scope, requested bounds, authoritative timezone conversion, complete pagination and source provenance before supplying that proof.

Native minimum source fields are immutable ToDo identity, exact Task reference, exact allocated-to User, authoritative activation time, ordered close/cancel/reopen/allocation changes, an auditable source ID/revision for each lifecycle transition, and a completeness boundary covering the requested interval. Creation time plus the current Open ToDo is insufficient: historical closure, reassignment, reopening, deletion or gaps may be invisible. A partial Version page or `modified` timestamp cannot establish continuous ownership. Missing lifecycle history leaves the immutable manual request PENDING_VALIDATION and sends no ERP time entry. No adapter should infer historical eligibility from today's assignment.


### Read-only native history findings — 2026-12-02 11:24 UTC

The authorized `erp.abit.ai` metadata GET confirms current ToDo `track_changes=1` with Open/Closed/Cancelled statuses, User allocation and Task references. Task `track_changes=0`. All 16 W01–W16 task IDs were verified under PROJ-0189. Complete scoped resource pages contained 17 ToDos (all Open), zero ToDo Version rows and zero Task Version rows. No business row content or credentials were included in the sanitized evidence.

These findings establish current metadata and list coverage. They do not establish assignment activation/closure/reopening continuity, historical tracking/retention guarantees, deleted ToDo identities, or terminal operation correlation. Keep manual history and native cancellation adapters unreviewed. Required input is an authoritative complete lifecycle source with original identities, transitions, UTC conversion and coverage bounds; final no-effect operation proof additionally needs original request/intent correlation and a guarantee no in-flight or future operation can alter it.

Protected source evidence: `/srv/abit-dev-linux/tmp/support-portal-native-dev-20261202/assignment-history-metadata.json` and `assignment-history-coverage.json`. These are read-only native inspection results, not successful manual-time or cancellation acceptance.
