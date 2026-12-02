# W05 — durable Internal Create and Create & Start candidate

## Scope and acceptance boundary

This change adds the candidate orchestration in `server/support-internal-create.js` and synthetic tests in `tests/support-internal-create.test.mjs`. It adapts the persistent request and separated Task/timer outcome concepts from the existing DevPulse `task-create-start.mjs`, read without modification.

The candidate uses the existing injected `node:sqlite` database interface. This does **not** identify the production Support backend or production database engine. W01 source/runtime/schema reconciliation and authenticated Client baseline remain separate pending acceptance gates.

W05 also requires the complete Assigned Task List, authorized project/assignee choices, service routes and UI. Those components are implemented and reviewed separately. Unit fixtures do not establish native ERP acceptance, deployment, device behavior or timer integration. The native timer adapter is currently absent; no running timer or ERP time record is fabricated.

## Corrected durable boundary

The original DevPulse helper accepts a combined Task/assignment result. If native Task creation succeeds but assignment verification fails before that combined result returns, its catch path can lose the known Task ID.

This module separates the stages:

1. Validate current authority and native scope.
2. Persist immutable request intent and authoritative Company before any native Task POST.
3. Record that native creation was dispatched.
4. Receive the canonical Task ID from `createTask` and durably save it immediately.
5. Bind the Task to a private INTERNAL WorkItem and explicit application.
6. Ensure and read back the exact native assignment.
7. If requested, revalidate authority and independently verify the creator's current native assignment before Start.

Binding, assignment or Start failures retain the Task ID. Retry actions never re-enter native Task creation. The Task creation provider must return its verified Task ID as soon as that identity is known; it must not combine later binding, assignment or timer operations into the same return boundary.

A native POST without a verified response is **UNCERTAIN**, even if a transport error looks retryable. A lease expiry during an in-flight create also becomes UNCERTAIN. No automatic Task POST is allowed from that state.

## API

Factory:

    createInternalTaskWorkflow({
      db,
      erpSite,
      providers,
      clock = Date.now,
      leaseMs = 120000
    })

Methods:

    execute(ctx, input)
    retry(ctx, requestId, { action: "assignment" | "start" | "reconcile" })
    status(ctx, requestId)

The authenticated creator is the exact `ctx.erpUser`. Optional `ctx.erpSite`, if present, must match the configured canonical ERP site. The registry is scoped by `(erpSite, creator, requestId)`; one user's request ID is not another user's receipt.

Input:

    {
      requestId,
      projectId,
      applicationId,
      subject,
      details,
      priority: "Medium",
      dueDate: null,
      assignee,
      start: false
    }

- Request ID: 12–90 letters, digits, underscores or hyphens.
- Subject: 4–180 characters after trimming.
- Details: optional, at most 10,000 characters.
- Priority: Low, Medium, High or Urgent.
- Due date: null or a valid calendar date in YYYY-MM-DD format.
- Assignee: exact canonical native user; defaults to the verified creator.
- Start: strict boolean. Create & Start requires selection of the creator.
- Project/application IDs and creator/assignee identities retain case; unsupported fields such as origin/customerVisible are rejected.

Canonical payload hashing prevents reuse of the same scoped request ID for changed intent. Company is authoritative provider data, persisted separately and immutable. A later Project Company change blocks continuation; it does not silently move the original request.

A successful execute replay validates current authority and reports the existing receipt. It does not silently retry a failed binding, assignment or Start. An intent which never dispatched native creation may safely proceed through execute again. Unknown status/retry requests return 404 and never initiate creation.

## Provider contract

The service supplies freshly authorized native operations; this registry does not authenticate HTTP users.

| Provider | Input and verified result |
| --- | --- |
| validate | `validate(ctx, payload, { stage, erpSite, requestId, taskId, company })` returns `{ company }` from authoritative native Project/Company scope. |
| createTask | `createTask(ctx, { payload, erpSite, company, requestId, taskId:null })` returns `{ taskId }` separately from every later stage. |
| bindPrivateTask | Receives the same envelope with known Task ID; returns `{ verified:true }` only after private INTERNAL WorkItem/application binding is verified. |
| ensureAssignment | Receives the envelope plus `verifyOnly`; returns `{ verified:true, assignee, creatorAssigned }` with exact native user identity. |
| startTimer | Optional. Receives the envelope plus stable `idempotencyKey`; returns `{ verified:true, id, taskId, erpUser }` matching the exact creator and Task. |
| resolveCreatedTask | Optional. Receives the envelope for an uncertain create; returns `{ verified:true, taskId, requestId, erpUser, erpSite }` matching the exact immutable request scope. |

Validation runs on each execute/retry/status request and again before every side-effect stage. It runs again after the native assignment proof and before timer Start. Company drift rejects continuation.

`ensureAssignment(..., { verifyOnly:true })` is a **readback**, not permission to recreate an assignment removed since creation. Only the ordinary assignment stage passes false. The root service owns the native assignment attempt boundary and any exact Open ToDo proof.

The resolver is enabled only when a trusted installed native correlation mechanism is verified. This code does not assume or create a native custom field. A missing resolver, no match or mismatched site/creator/request proof leaves creation uncertain and does not reopen POST. Successful reconciliation saves the ID and resumes binding/assignment; requested Start remains an explicit later retry.

Binding and ordinary assignment adapters must be idempotent. Uncertain Start may be retried only when the trusted adapter explicitly sets `providers.startTimerSupportsIdempotency === true`, preserves the stable idempotency key and returns the same exact native timer identity. Without that capability, no Start retry action is offered and a direct retry is rejected.

## Receipt and failure behavior

The public receipt is:

    {
      requestId,
      taskId,
      creation: { status, error? },
      binding: { status, error? },
      assignment: { status, error?, assignee, creatorAssigned },
      timer: { status, error?, id? },
      retryActions,
      message
    }

| Stage | Public states |
| --- | --- |
| creation | PENDING, CREATING, CREATED, UNCERTAIN, CONFLICT |
| binding | PENDING, BOUND, FAILED |
| assignment | PENDING, CONFIRMED, FAILED |
| timer | NOT_REQUESTED, PENDING, STARTED, UNCERTAIN |

The internal STARTING marker is presented as PENDING while its active lease is in progress. It becomes UNCERTAIN if the worker disappears or its outcome is unverified.

Retry actions are derived from stored stage evidence and available trusted adapters:

- `assignment` resumes failed private binding and native assignment for the same known Task.
- `start` verifies current creator assignment and retries only timer Start.
- `reconcile` obtains exact trusted native creation correlation; it never POSTs another Task.
- There is no retry-create action.

The missing native timer adapter produces a real created Task plus PENDING Start and an explicit adapter prerequisite. It produces no timer record. Create-only remains NOT_REQUESTED.

Operational failures return bounded fixed stage messages rather than raw upstream errors, response bodies or credentials. Validation/authority errors preserve HTTP-compatible status codes. Authorized validation/conflict errors may include `error.result` containing the durable receipt. A 401/403 error exposes no stored internal receipt; the database still retains its Task ID.

## Concurrency, restart and audit

A durable scoped request row stores normalized intent/hash, Company, verified Task ID, separate stage statuses, exact assignee, verified timer identity, revision, lease and timestamps. SQLite constraints and identity triggers prevent overwriting creator/site/request/payload/Company/assignee and an already-known Task or timer ID.

Claims and stage transitions use short synchronous database transactions; no transaction is held across native network operations. An active competing claim returns 409. Expired in-flight creation/Start becomes uncertain before another worker can act.

A late verified create response is recorded monotonically even when its worker lost the lease. It does not permit that stale worker to resume binding/assignment. A conflicting later Task identity preserves the first known ID, records conflict evidence and requires review. A late verified timer response is similarly preserved. Uncertain timer state cannot be downgraded to safe-to-retry PENDING when its adapter or native assignment disappears.

Audit events record intent/hash, claim/release, fresh stage validation, native dispatch, verified IDs, stage failures, lease recovery and correlation/conflict results. Public receipts omit private lease tokens, payload hashes and internal payload storage.

The default lease is 120 seconds, configurable within 1–900,000 milliseconds for synthetic tests and reviewed host configuration. Native provider calls must use bounded request timeouts; leases do not replace provider idempotency or native proof.

## Synthetic test coverage

The unit suite covers:

- Intent before POST and verified Task ID before binding/assignment.
- Canonical idempotent replay, changed-payload conflicts and exact creator/site separation.
- Input/origin rejection, actual calendar dates and creator-only Create & Start.
- Immutable request identity and stage audit ordering.
- Binding/assignment failure recovery without another Task POST.
- Lost/malformed create response, exact and rejected correlation proofs.
- Concurrent workers, durable interrupted-create restart and late Task ID preservation after lease expiry.
- Fresh authority on replay/status/retry and between native stages.
- Company drift without scope rewrite.
- Missing native timer adapter and no invented time ledger.
- Fresh native assignment readback before Start.
- Uncertain Start without blind retries, stable idempotent retry keys and no uncertainty downgrade after assignment/adapter loss.
- Exact native timer proof and late timer acknowledgement.
- Unknown request 404 with no side effects.

Tests use synthetic temporary databases and injected providers only. They perform no native ERP requests, use no credentials and send no messages. Tests/builds must run through the authorized Azure pipeline; no local tests/builds were run for this change.

## Remaining W05 acceptance

- Native ERP Task creation, private binding and exact assignment readback with approved DEV fixtures.
- Installed native request correlation, if automatic uncertain-create recovery is desired.
- Verified native timer adapter, its idempotency guarantee and server-clock timer acceptance in the dependent timer package.
- Complete Assigned Task List/catalog, role/project/assignee checks and UI workflow evidence from the integrated service.
- W01 deployed source/schema reconciliation and authenticated unchanged Client baseline.
- Deployment/production approval and device/messaging acceptance remain their respective gates.

This orchestration checkpoint alone does not complete W05 or any production workflow.
