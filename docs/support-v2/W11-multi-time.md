# W11 — shared, manual and independent time DEV checkpoint

ERP task: TASK-2026-06508. Specification v2.0: T23, T24, T25.

## Reused components and one writer

server/vendor/devpulse/shared-time.mjs is an unchanged copy of the authorized DevPulse source, with its source revision and SHA-256 in W11-PROVENANCE.json. The Support adapter reuses allocateSharedTime and the existing shared clock state methods. DevPulse's older submitDraft, manual, stop and reconcile transport methods are never invoked.

server/support-multi-time.js accepts the same TimeSessionStore and W10 timer instance. The common nativeWriter checks that the database object is identical before multi-time initializes. Shared, manual, single and independent time all use support_timer_saves, the same native transport, the same exclusive writer fence and the same exact Draft/non-billable readback. This module opens no database or transport and starts no worker.

Independent clocks delegate to W10 with explicit INDEPENDENT mode. Up to eight unique task clocks may be active; existing Single, Shared or unknown legacy clocks block incompatible starts. Unknown request body fields cannot replace the authenticated site or user.

## Shared timers

Start requires 2–8 unique ERP Tasks, verified open native assignment to the current user, approval, configured activity, Employee and application attribution. Projects may differ but every task must belong to one ERP Company and the same Employee.

Task order, effort weights and application snapshots are immutable. Weights default to one and may be explicit integers from 1 to 100. The pinned allocator uses largest remainders and stored selection order:

- 3,601 seconds across three equal tasks becomes 1,201 + 1,200 + 1,200 seconds.
- Four hours across two equal tasks becomes two hours per task.
- Explicit 1:2:1 weights divide 4,000 seconds into 1,000 + 2,000 + 1,000.

Server clock segments are quantized to integer UTC seconds. Pause contributes no time. Resume rechecks current assignment and approval. Stop retains already elapsed work when an assignment has subsequently closed or been removed; save validation still checks the exact Task, Project, Company, Employee and immutable attribution.

Stop freezes segments and the common SaveIntent in one transaction before any native POST. Duplicate Stop, restart and uncertain responses cannot repeat a dispatched write. Verified native proof updates the common intent and shared clock together. Native overlap rejection leaves the exact elapsed evidence in Needs Review.

Zero duration is discarded without an ERP row. If the original allocator cannot assign at least one second to every selection, the clock freezes as Needs Review with ALLOCATION_TOO_SHORT. It does not continue accruing after Stop or discard its measured second.

## Native timezone and precision

The allocator's own Dubai display values are converted back to UTC as an internal representation. W10 nativeWriter.prepareIntent alone serializes the installed native ERP timezone and precision. The reviewed schema snapshot is captured at Start or manual intake and remains immutable with the original UTC segments.

A changed or unavailable native mapping blocks the first POST. An unsupported interval crossing a native daylight-saving transition remains frozen and pending; no guessed offset or rewritten ERP setting is used. Reports may display Asia/Dubai while native ERP fields follow their verified installed configuration.

Descriptions carry immutable Support site/user/application/category and exact seconds, as well as the common UTC markers. Shared rows explicitly identify proportional allocation as virtual slices, rather than claiming sequential independently measured task execution.

## Historical manual time

Manual entries accept 1–8 tasks, an existing activity, a 5–500 character description, 1–720 total minutes and an end time with an explicit UTC offset. The entire interval must fall within the prior 31 days.

Every task requires complete native historical assignment evidence covering the entire interval, not merely a current display assignment. A completed or no-longer-assigned task may be used only when that historical evidence is verified. Its Project, Company, Employee and application mapping still need exact proof.

Before a native SaveIntent and again before its first native POST, the adapter checks:

- Existing local single/shared work segments and prior manual requests, including uncertain intents.
- Native ERP-only Draft and Submitted intervals from complete pagination.
- Active/unsettled timer exclusion and exact historical assignment.

Adjacent intervals are allowed; overlapping intervals or incomplete native evidence are denied. The stable manual request ID binds the full original payload. A lost native response is reconciled by the common writer; repeating the entry cannot create another Timesheet.


After a fresh page/controller reload, an owned manual row with an existing undispatched PENDING SaveIntent exposes **Retry original manual request**. Its empty-body `POST /api/support/time/manual/:requestId/retry` uses the existing authenticated `staff:time:record` authority and the original server-retained binding. It rechecks the original payload hash and 31-day interval, then uses the same native writer, ownership fence, frozen mapping, assignment history, activity and local/native overlap validation. It creates no new request ID, intake, allocation or native body and returns no raw native payload.

Status/reload does not dispatch this action. Concurrent clicks still share the writer's one atomic dispatch. A lost response removes browser retry eligibility until fresh server proof is available; DISPATCHED, UNCERTAIN and VERIFIED intents cannot use this endpoint and retain their existing reconciliation behavior. An unvalidated NOT_RECORDED intake is not eligible. Recovery does not clear a different manual draft or pending command, and receipts must preserve the original owner, intent ID, selection and interval. These controls do not authorize missing historical assignment evidence or another user's time.

## Root integration contract

Constructor:

    createSupportMultiTime({ erpSite, store, timer, providers })

Operations:

    startShared(scope, { requestId, tasks, activity, description })
    pauseShared(scope, sessionId)
    resumeShared(scope, sessionId)
    stopShared(scope, sessionId)
    reconcileShared(scope, sessionId)
    manual(scope, { requestId, tasks, activity, description, minutes, endedAt })
    retryManual(scope, requestId)
    reconcileManual(scope, requestId)
    startIndependent(scope, { requestId, taskId, projectId, applicationId, activity, description })
    status(scope)

Each selected task is taskId/projectId/applicationId/weight. Scope is a trusted current erpSite/erpUser context. Native responses cannot be supplied by the browser.

providers.validate(scope, metadata) returns the exact W10 proof fields: verified, erpSite, erpUser, taskId, projectId, company, employee, application, and current approval/assignment for Start and Resume. Manual additionally returns:

    historicalAssignment: {
      verified: true, complete: true, taskId, erpUser,
      intervals: [{ fromMs, toMs: null | epochMilliseconds, sourceId }]
    }

At least one exact interval must cover the entire reported work interval. A missing or uncertain historical source fails closed.

providers.readOverlaps(scope, {fromMs,toMs}) returns complete:true, exact erpSite/erpUser and intervals containing id, fromMs, toMs and docstatus 0 or 1. It must consume all relevant native pages. Omitting the adapter disables manual time while independent/shared implementation remains usable. The trusted provider must explicitly set historicalAssignmentsAvailable:true only after its installed historical assignment source is verified. Status includes the exact unavailable reason.

A completed DTO requires verified:true, saveState:"VERIFIED" and the verified native Timesheet ID. Pending errors retain exact record identity in error.timer, except authorization failures. Manual intake still pending before dispatch is presented as syncing; reconciliation alone never initiates a new POST.

## Durable manual validation and Staff workflow

A valid, currently authenticated manual submission first records its immutable request payload in support_manual_intakes. Missing historical assignment returns HTTP 409 with error.manual.persisted:true and retains the original request ID. This is a validation checkpoint, not a native SaveIntent or recorded ERP time. Read-only reconciliation and status expose the retained request as validated:false, reported:true and saveState:NOT_RECORDED. Retrying the original UUID can proceed after its historical proof becomes available; changed payloads cannot reuse it.

The Staff operations controller and renderer add shared selection with explicit effort weights, independent Start, manual interval entry labeled Dubai time, and retained group/manual records with exact allocation and ERP proof. Manual pending requests have their own controller state so an unavailable historical source does not block independent/shared development. Assignment and single-timer controls remain in the same Staff workspace; Client rendering is unchanged.

Controller methods are startShared, startIndependent, saveManual, multiAction and retryMulti. Forms use data-time-shared-start, data-time-independent-start and data-time-manual-save. Shared/manual selection fields are taskIds with weight:<TaskID>, activity and description; manual adds minutes and endedAt. Buttons identify data-multi-kind, data-multi-id and data-multi-action; manual IDs in action routes are original request IDs. data-time-multi-retry carries the mode and retries the retained original payload.

Current catalog identity, task order, project/application mappings and same-Company rules are checked before submission. Responses cannot cross account/site/session changes. Shared Start and independent Start need verified current clock proof; completed time additionally requires the verified common writer state and native Timesheet ID. Error receipts and Needs Review never trigger the completed callback. Existing native payloads and credentials are not exposed in the UI.

## Verification and open acceptance

tests/support-multi-time.test.mjs covers pinned source identity; same-store enforcement; bounds and company/identity proof; idempotency and frozen selection; exact equal/weighted allocation; actual-schema serialization and rounded native readback; pause and immutable history; fresh Resume permission; atomic freeze; competing devices; restart/lost ACK; native rejection; zero/short duration; manual boundaries/history/local/native overlap; repeated and concurrent manual requests; eight independent clocks; mode exclusion; cross-user denial; native metadata changes; and preservation of legacy shared clocks.

The core cases are supplemented by Staff multi-time controller/rendering cases in tests/support-multi-time-ui.test.mjs. Recovery coverage includes store reopen and fresh controllers, original-ID HTTP routing and admission, duplicate dispatch, unchanged frozen details, uncertainty, wrong-owner rejection, every pre-dispatch gate and the compiled-page reload/lost-response journey in scripts/verify-support-login-browser.mjs. All tests run through Azure DevOps definition 194. Test results and exact commits belong in the package evidence after native Azure run readback. These synthetic fixtures do not establish installed native workflow acceptance.

Still open: verified DEV ledger ownership/configuration; native ERP assignment/Employee/time permissions; installed historical assignment and complete overlap adapters; actual combined UI workflow; real native timer/readback; Client regression; cross-device sleep/offline behavior; migration/handoff rollback; and relevant T23–T25 acceptance. Native ERP validation remains authoritative. No production activation, real-recipient message or original DevPulse modification is part of this checkpoint.

## Reassignment cutoff integration

A W07 reassignment uses W10's same-ledger freezeAssignment seam; W11 delegates to it rather than opening a second timer store or writer. If the affected Task is in a Shared selection, the entire group is paused at the durable authorized cutoff with selection/weights unchanged. No automatic native save occurs. Delayed Stop allocates only the frozen whole seconds; a frozen group must finish before a new group can start.

Shared Start checks every selected original ToDo against persistent assignment fences inside the state transaction. Resume of an interval already frozen by a handoff is denied. Before native save, each selected Task supplies its immutable original assignment and, where relevant, a same-ledger cutoff covering the entire frozen SaveIntent. Direct native removal without historical proof remains Needs Review with no native POST. An unresolved legacy group or conflicting already-frozen intent prevents W07 from emitting assignment success.
