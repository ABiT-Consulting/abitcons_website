# W10 — authoritative DevPulse timer integration

Package: W10 / TASK-2026-06507. Relevant acceptance: T21, T22. This is a DEV implementation checkpoint, not completed native acceptance or a production deployment.

## Reused implementation and boundary

The existing DevPulse timer state machine is reused from the unchanged sources in `server/vendor/devpulse/`. `PROVENANCE.json` records their exact source paths and SHA-256 hashes. Original files, the active DevPulse process, and its live ledger are unchanged.

The adapter accepts an already selected `TimeSessionStore`; it does not open a database or create a timer service. Its request, attribution, SaveIntent and audit tables live in that same store. Native ERP Timesheets remain the business ledger. Its configuration must explicitly prove an exclusive writer, ledger/site identity, and fencing of the previous writer. Running the adapter against the live DevPulse database concurrently with the existing service is forbidden. Any actual writer handoff requires W14 reconciliation and rollback evidence.

Read-only discovery on 2026-12-02 found the active DevPulse `server.mjs` configured for fixed `https://erp.abit.ai`, with the existing authorized configuration reference `/srv/abit-dev-linux/.config/erpnext/erp.abit.ai.env`. The default listener is localhost:8887 and the default state path is `runtime/timelog.sqlite`. The existing runtime directory also contains a stage database; that filename does not establish an isolated native ERP target. No separate native DEV configuration or installed exclusive writer manifest was established by this inspection.

## Implemented single timer behavior

- Start requires a fresh canonical staff identity, exact approved Task/Project, exact open native ToDo, application mapping, existing activity, and exactly one matching Employee/company proof. An ordinary staff user receives no management privilege.
- Pending Review is denied even if a native assignment already exists. Resume performs the same current eligibility checks. An old assignee can stop an already-owned timer to preserve elapsed evidence after reassignment; current identity remains required.
- Start request identity, native assignment snapshot, Employee/company/application snapshot and original DevPulse session are committed atomically. Duplicate requests return the same timer. Changed payloads conflict.
- Single mode cannot overlap an existing unsettled legacy or Support single timer or a shared timer in the same ledger. Original elapsed state is preserved.
- Original DevPulse pause/resume and session storage are reused. Server clock boundaries are UTC integer seconds; idle pauses allocate no time. Browser sleep/restart does not substitute a client clock. Native timestamps use the freshly verified ERP site time zone; reporting dates remain Asia/Dubai independently.
- Stop freezes measured segments and one immutable SaveIntent before the native write. Every intended row is Draft and non-billable. The user cannot provide native docstatus, billing or Employee fields.
- A native response ID is persisted before readback. Success requires an exact Timesheet ID/company/Employee/docstatus and an exact, complete one-to-one match of all intended rows: Task, Project, activity, interval, hours, non-billable values and immutable site/user/application/seconds attribution.
- A native timeout or mismatched readback leaves preserved seconds in Needs Review. Neither another Stop nor process restart repeats a dispatched POST. Reconciliation reads the known ID or exactly one native correlation match.
- A writer/configuration failure before dispatch leaves a frozen PENDING intent for a safe retry of that same intent. Subsecond empty work is discarded without a native row.

## Adapter API

```js
createSupportDevPulseTimer({
  erpSite,
  store,                   // the approved existing sole TimeSessionStore
  writerConfigured: true,  // explicit configuration, never a browser flag
  ledgerId,
  writerId: "support-v2",
  providers: {
    validate, assertWriter, listActivities,
    createTimesheet, readTimesheet, readNativeTimeSchema,
    resolveSaveIntent,     // optional: read-only complete correlation lookup
  },
})
```

Methods: `start(scope)`, `pause(scope,id)`, `resume(scope,id)`, `stop(scope,id)`, `reconcile(scope,id)`, `status(scope)`, `listActivities(scope)`. Scope includes server-established `erpSite` and `erpUser`; an original request reference may be carried ephemerally for fresh authentication. Start additionally uses requestId/idempotencyKey, taskId, projectId, applicationId, activity and description.

`assertWriter` must return a freshly checked exact site/ledger/writer proof with `verified`, `exclusive` and `previousWriterFenced` all true. No browser input may satisfy this contract.

`validate` must recheck the current staff identity for every action. For start/resume it returns an exact native Task, approved state, current open ToDo, actual ERP Company, application snapshot and exact Employee/user/company. Stopping/pausing a historical owned session must not require reacquiring a revoked assignment, but the current account and original ledger ownership must still be verified.

`createTimesheet` returns only the native name. `readTimesheet` returns the authoritative full document. `resolveSaveIntent` returns `{complete:true,matches:[{name}]}`; zero, multiple or incomplete matches remain unverified.

The unavailable configuration returns `available:false`, a 503 for write actions, and incomplete status. It cannot produce simulated success.

Safe timer DTO includes id, taskId, projectId, erpUser/site, immutable application, company, activity, status, elapsedSeconds, timestamps, saveState and an ERP Timesheet ID only after verified native readback. Secrets, raw native credentials, write lease claims and opaque request hashes are not returned.

## Own-time native reader

`server/support-own-time.js` exports `createSupportOwnTimeReader({erpSite,providers,pageSize,maxPages})`.

Required providers:

- `authorize(scope)`: fresh exact site/user and Employee/user/company proof.
- `listTimesheetsPage(scope,{employee,offset,limit,docstatuses:[0,1],orderBy:"name asc"})`: native `{rows,total?}`. The adapter must preserve stable ordering and apply exact Employee/docstatus filters.
- `readTimesheet(scope,id)`: the full native Timesheet.

The returned `readOwnTime({erpSite,erpUser,taskIds})` function is compatible with the W05 assignment catalog. It reads every page and detail, sums only the requested tasks belonging to the exact native Employee, includes Draft and Submitted time, rejects incomplete/duplicated/mismatched records, rechecks identity before returning, and returns verified zero only after the full native scope is established. It never uses Task-wide time or the local timer subset as the user's actual ERP total.

## Test scope

Focused Azure-only candidates are in `tests/support-devpulse-timer.test.mjs` and `tests/support-own-time.test.mjs`. They exercise approval/assignment/Employee/writer checks, atomic duplicate Start, existing ledger conflicts, pause exclusion, immutable native intent, exact native field readback, double Stop, unknown native outcomes, restart, reassignment, identity isolation, zero duration and complete own-time pagination. Test results and exact source commit must be added after Azure execution. Writing these tests does not assert they passed.

## Remaining native acceptance and integration gates

1. Confirm the actual Support DEV backend and native DEV record scope. A fixed production system-of-record hostname alone does not establish authorization to use arbitrary live tasks for synthetic timer writes.
2. Provide the designated DEV user/Employee and project/company mapping. Root's read-only ERP checkpoint found no exact Employee for Ruman; that must be resolved in the authorized DEV scope before his timer can start.
3. Establish the single authoritative writer and ledger identity, including old-writer fencing and reconciliation. No live DevPulse mutation or extra writer was activated by this package.
4. Root's read-only native settings evidence identifies America/Adak and global float precision 3 at erp.abit.ai, not Asia/Dubai. The adapter now requires a reviewed, configuration-pinned native timezone/precision/revision proof and freezes it with every session and SaveIntent. Native payload hours retain exact seconds/3600; native readback accepts the exact value or the precisely reviewed rounding, while exact UTC interval markers and native from/to fields prove integer elapsed seconds. A settings change blocks dispatch and preserves the frozen intent. Intervals spanning an offset transition remain frozen PENDING for reviewed interval mapping; no misleading native duration is posted. Installed field-level overrides and the real native workflow still require acceptance.
5. Application snapshot and canonical user/seconds attribution currently use an exact immutable description marker. No installed native custom application/seconds fields have been verified. Such a mapping must be reviewed if required by the deployed schema.
6. Execute the real DEV assigned Task → Start → pause/resume → Stop → native Draft/non-billable full readback, lost-response reconciliation and two-device cases. Synthetic transport tests do not satisfy these acceptance steps.
7. Authenticate and complete Client before/after regression. Staff integration does not establish the unchanged Client workflow's native acceptance.
8. W11 shared/manual/independent modes, W12 reporting and W14 writer cutover/reconciliation remain separately scoped packages.

No production release, real-recipient message or native ERP time write is represented by this checkpoint.

## Shared writer seam and independent clocks

The single native writer is centralized in `server/support-time-writer.js`. `nativeTimer.nativeWriter` is a trusted server-only object shared with W11. `usesStore(store)` proves the identical DB handle; no additional native writer or time ledger is created.

- `readSchema(scope)` checks the reviewed native time-zone/precision contract.
- `assertOwnership(scope)` rechecks the sole writer fence.
- `prepareIntent(scope,{nativeSchema,company,employee,correlation,rows})` synchronously builds native fields from frozen UTC rows. Each row has fromMs/toMs, taskId/projectId, activity and immutable description.
- `record(scope,{sessionId,...prepared})` records one immutable intent inside the caller's stop/manual transaction.
- `send(scope,id,hooks)` and `reconcile(scope,id,hooks)` share the same exact native readback and never repeat a dispatched POST.
- `onVerified` and `onPending` hooks update the appropriate single/shared/manual state synchronously inside the same native-proof savepoint. Asynchronous callbacks are rejected.

The binding migration adds explicit SINGLE or INDEPENDENT mode and preserves old Single request hashes and state. Independent mode reuses the same DevPulse clocks, permits at most eight distinct tasks, and cannot mix with Single, Shared or unmigrated legacy sessions. Any native overlap rejection preserves measured seconds for review. W11 owns the shared/manual interfaces and acceptance.

The first baseline Azure run 10740 executed this package's then-current single-timer/own-time tests successfully, according to root's native run inspection; that build had separate UI fixture failures. The shared writer, native timezone/precision correction and additional independent cases require a new exact-commit Azure run; no result for those changes is claimed here.
