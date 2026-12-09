# W10 — authoritative DevPulse timer integration

Package: W10 / TASK-2026-06507. Relevant acceptance: T21, T22. This is a DEV implementation checkpoint, not completed native acceptance or a production deployment.

## Optional Employee / canonical native User correction

The latest candidate corrects the earlier unconditional Employee requirement against specification v2.0 PDF pages 17/27 and existing DevPulse behavior. A reviewed optional-Employee schema may record exact canonical Timesheet.user with the actual Project Company and no fabricated Employee. New native User readback, same-writer ownership, complete scoped history coverage and immutable legacy-intent preservation remain mandatory. See W10-W12-native-user-identity.md for the current contract and test/acceptance boundary. Earlier statements below describing mandatory Employee reflect the original checkpoint and must not be treated as a new HR provisioning requirement.

## Reused implementation and boundary

The existing DevPulse timer state machine is reused from the unchanged sources in `server/vendor/devpulse/`. `PROVENANCE.json` records their exact source paths and SHA-256 hashes. Original files, the active DevPulse process, and its live ledger are unchanged.

The adapter accepts an already selected `TimeSessionStore`; it does not open a database or create a timer service. Its request, attribution, SaveIntent and audit tables live in that same store. Native ERP Timesheets remain the business ledger. Its configuration must explicitly prove an exclusive writer and ledger/site identity. Existing-ledger handoff additionally requires independently verified fencing of the previous writer. The explicit isolated DEV mode below creates its own new private ledger and never claims that a live previous writer was fenced. Running the adapter against the live DevPulse database concurrently with the existing service is forbidden. Any actual writer handoff requires W14 reconciliation and rollback evidence.

Read-only discovery on 2026-12-02 found the active DevPulse `server.mjs` configured for fixed `https://erp.abit.ai`, with the existing authorized configuration reference `/srv/abit-dev-linux/.config/erpnext/erp.abit.ai.env`. The default listener is localhost:8887 and the default state path is `runtime/timelog.sqlite`. The existing runtime directory also contains a stage database; that filename does not establish an isolated native ERP target. No separate native DEV configuration or installed exclusive writer manifest was established by this inspection.

## Implemented single timer behavior

- Start requires a fresh canonical staff identity, exact approved Task/Project/Company, exact open native ToDo, application mapping and existing activity. The reviewed installed Timesheet identity mapping determines whether Employee is required: a complete exact zero-match lookup is permitted only when Employee is optional; any existing Employee must match the canonical User and Project Company. An ordinary staff user receives no management privilege.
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

`assertWriter` must return a freshly checked exact site/ledger/writer proof. Existing-ledger handoff requires `verified`, `exclusive` and `previousWriterFenced` all true. Explicit isolated DEV initialization instead returns a process-local proof backed by the currently held SQLite ownership lock, with `previousWriterFenced:false`. Its object must have been minted by `support-dev-ledger-ownership.js`; serializing or constructing a similar JSON object fails both writer guards. No browser input may satisfy either contract.

`validate` must recheck the current staff identity for every action. For start/resume it returns an exact native Task, approved state, current open ToDo, actual ERP Company, application snapshot and reviewed exact User/Company identity and any linked Employee/user/company. Stopping/pausing a historical owned session must not require reacquiring a revoked assignment, but the current account and original ledger ownership must still be verified.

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
2. Verify the designated DEV User and Project/Company scope. A missing Employee alone is no longer a blanket blocker when fresh effective Timesheet metadata proves Employee optional and the exact native User lookup is complete. Required, ambiguous, inactive or wrong-Company Employee mappings remain explicit blockers; native User attribution must still pass real ERP readback.
3. Activate and verify the isolated DEV writer against a reviewed native DEV scope using the new first-initialization path below. This needs no live writer handoff. The separate live DevPulse cutover still requires W14/W16 old-writer fencing, reconciliation and rollback acceptance; that path is unchanged.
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

## First-time isolated DEV initialization — implementation candidate

The user authorized an isolated DEV ledger/database independently of production cutover on 2026-12-02. `server/support-dev-ledger-ownership.js` implements this missing bootstrap while reusing the unchanged vendored DevPulse store/state machine and existing common native time writer. Writing this module does not activate a service, create a runtime database or establish native ERP acceptance.

### Reviewed configuration and runtime binding

The existing private `SUPPORT_DEVPULSE_CONFIG_FILE` supports an explicit additional mode:

```js
{
  version: 1,
  environment: "DEV",
  ownershipMode: "ISOLATED_DEV",
  erpSite: "<exact verified ERP site>",
  ledgerId: "<unique isolated DEV ledger ID>",
  writerId: "<designated Support writer ID>",
  ledgerPath: "<owned storageRoot>/timelog.sqlite",
  approvedDevProjectIds: ["<verified permitted native DEV Project>"],
  approvedDevUserIds: ["<verified canonical native User>"],
  approvedDevCompanyIds: ["<verified native Company>"],
  nativeTimeSchema: { timeZone: "<verified timezone>", hoursPrecision: 3, revision: "<review reference>" },
  isolatedDev: {
    version: 1, reviewed: true,
    reviewId: "<existing authorization and scope evidence reference>",
    reviewedBy: "<actual reviewer/operator identity>",
    expiresAt: "<review expiry timestamp>",
    storageRoot: "<exact existing owned mode-0700 local directory>",
    applicationId: "<registered DEV application identity>",
    runtimeId: "<verified DEV runtime/service identity>",
    sourceRevision: "<exact 40-character artifact source commit>",
    createIfMissing: true
  }
}
```

Place this owner-only regular configuration outside `storageRoot`; no credential belongs in it. Placeholder values are documentation, not an authorization receipt. The application must supply trusted, artifact-verified identity to the existing factory:

```js
configuredDevPulseFactory(configFile, {
  runtimeIdentity: { environment: "DEV", applicationId, runtimeId, sourceRevision }
});
```

The runtime identity must exactly match the private reviewed configuration. The native site, projects, users, companies, ledger/writer IDs, application/runtime IDs and native time schema are immutable ledger scope. The initial source revision is preserved in provenance; each subsequently reviewed source revision gets an append-only start record. A source upgrade therefore retains the original creation evidence while requiring a new matching private configuration and deployed identity. Scope changes fail closed and require an explicitly reviewed migration or a different new isolated ledger.

The returned timer exposes a sanitized `configurationIdentity` for server evidence and an idempotent `close()`. Shutdown must drain requests and call `close()`; it closes the DevPulse store before releasing ownership. Failed initialization returns `available:false` with a sanitized `configurationFailureCode`, without simulated timer success.

### Real exclusive ownership and preservation

- `storageRoot` must already exist, be canonical, owned by the runtime UID, mode 0700, and on supported local Linux storage. Network storage, symlinked paths, unrelated files, public files and unreviewed existing ledgers are rejected. The module creates no directory or service.
- A private `.support-dev-owner.sqlite` contains immutable provenance. Its dedicated connection holds an actual `BEGIN EXCLUSIVE` transaction for the writer lifetime. SQLite EXCLUSIVE locking mode retains the operating-system lock across the initial durable provenance commit. A competing process receives `ISOLATED_DEV_WRITER_BUSY`; no PID file or fictional service fence satisfies ownership.
- Only a missing ledger may be initialized. Its provenance is written to a private staging database, synced and published using a non-overwriting hard link. A pre-existing arbitrary database is never migrated or adopted by the isolated branch.
- Reattachment requires matching owner/ledger provenance, exact scope, private path and inode identity. The original DevPulse `TimeSessionStore` then performs its ordinary schema initialization against this isolated database. Each timer/native writer action rechecks the current private configuration, review expiry, path identity, immutable provenance and held ownership transaction.
- The native adapter continues to require exact current User, Employee/company, approved Task and native assignment. Fresh initialization grants none of those business permissions. Dispatch additionally checks the reviewed Company and every native Project, and all writer actors must be in the reviewed User list.
- Existing-ledger mode still checks the original reviewed handoff receipt, stopped previous PID and actual supervisor state. No live process, service, ledger, Hafilat application, production configuration or approval gate is changed by the new mode.

SQLite's documented locking semantics are the basis of the ownership connection: [PRAGMA locking_mode](https://www.sqlite.org/pragma.html#pragma_locking_mode). The vendored DevPulse ledger remains the only local timer state ledger; the ownership database holds only identity metadata and its lock, never time records.

### Restart, interruption and cleanup

Normal restart and process death release the actual OS lock. The next owner must acquire that lock and verify existing immutable provenance before opening the timer store. This preserves active sessions, original elapsed state and dispatched native SaveIntents; it never automatically repeats an uncertain native POST.

A matching fully written staging file can be published after interruption. A partially completed two-link publish is recovered only when both paths are the exact same inode with matching provenance. Empty, corrupt or ambiguous initialization artifacts are retained and initialization fails closed. The hosting owner must inspect the named private directory and preserve/quarantine the exact unproven initialization artifact after confirming no active ownership; an existing ledger or its owner marker must never be replaced to force startup. An ownership-busy result requires the actual competing DEV process to close normally, not a fabricated stopped-service receipt.

The temporary DEV cleanup checkpoint is after native acceptance evidence and any unresolved SaveIntent reconciliation are preserved. Drain the dedicated DEV application, close its timer owner and retain the isolated database and provenance for the agreed evidence period. No automatic ledger deletion, live DevPulse service stop, or production cutover is part of cleanup.

### New validation scope

`tests/support-dev-ledger-ownership.test.mjs` adds focused synthetic cases for first initialization, real in-process and child-process exclusion, actual child `SIGKILL`/restart, session preservation, clean close, forged/serialized proofs, exact native record scope, source mismatch, review expiry/revocation, private files/symlink rejection, unknown database preservation, recoverable staging/publication interruption and unproven artifact preservation. The factory case connects the same DevPulse timer and common writer without reading a handoff receipt or checking/stopping any live service. Existing handoff tests remain in `tests/support-runtime-config.test.mjs`.

All execution must occur in Azure validation. No local test pass, active runtime or native ERP acceptance is claimed by this source checkpoint. Native assigned Task → Start → Stop → exactly one Draft/non-billable Timesheet with exact readback, shared-time workflow and Client regression remain acceptance work after verified native scope and runtime activation.

## Canonical native User with optional Employee — implementation candidate

The earlier Employee-only requirement was stricter than the approved scope. The timer now treats canonical ERP User as mandatory attribution for every new native SaveIntent. An Employee is optional only when the installed effective Timesheet metadata verifies that its Link Employee field is not mandatory. The native adapter must inspect the actual DocType, relevant Custom Fields and Property Setters; unsupported or conditional requirements fail closed. Omitting an Employee from a client request or receiving an incomplete lookup never proves it is optional.

`server/support-time-identity.js` defines the common reviewed policy and exact ownership checks used by writers and readers. `nativeSchema.identity` is version 1 and freezes the native Timesheet user/Employee/Company Link fields, their options, effective Employee requirement, user read-only metadata, and an independent identity metadata revision. The existing native timezone/precision revision retains its original meaning. Configuration and isolated-ledger provenance pin this policy alongside the exact native site, User/Company/Project lists and runtime/source identity.

For a new timer or manual request, the adapter supplies `employeeLookup:{verified:true,complete:true,matches:[...]}` and its consistent selected `employee` object or null. Exactly zero matches plus an installed optional field yields a frozen User/Company identity with `employee:null`. Exactly one result must match the canonical User and exact native Project Company. Multiple, malformed, inactive or foreign results are not treated as an absent Employee. Shared/manual selections must agree on the same exact User, Company and optional Employee.

New single/independent and shared/manual bindings have an immutable `identity_json`; Employee absence is real SQL NULL. The two original Support binding tables had an Employee NOT NULL constraint. Their migration preserves all existing rows, columns, indexes and triggers in one SQLite transaction while relaxing only that constraint. The shared-session trigger referencing multi-time bindings is preserved as well. Unexpected foreign-key or view dependencies fail closed for reviewed migration. Existing frozen SaveIntent rows and their bodies are not rewritten.

Every new native Draft/non-billable body now includes `user` equal to the authenticated canonical ERP User. Employee is the exact frozen identifier or null. Full readback requires exact native User, Company and Employee/null as well as every existing interval, Task/Project, activity, seconds, application marker and billing check. A missing or conflicting native User leaves the original intent and measured seconds unverified; another Stop cannot repeat a dispatched POST.

Older frozen Employee-only bodies retain their exact original JSON/hash. Their saved `erp_user` supplies expected canonical ownership during native readback; a nonblank conflicting native User is always rejected. A trusted legacy dispatch context is derived only from the persisted SaveIntent and passed to the native adapter, which must freshly verify the exact linked Employee. This context is not accepted from a browser. Adding reviewed identity metadata is compatible with those frozen bodies only when their original timezone, precision and associated revision remain unchanged. Unknown Employee-free historical records cannot be assigned an owner from current assignment, description text or generic document owner.

`tests/support-time-identity.test.mjs` adds synthetic checks for optional/required metadata, complete zero-match lookup, multiple/malformed/foreign Employee matches, exact native User readback, source-preserving binding migration, original immutable triggers/indexes, Employee-free single/shared/manual journeys, unchanged manual-history requirements, native User mismatch recovery without repost, and byte-preserved legacy SaveIntent dispatch/readback. These cases are prepared for Azure execution; they do not themselves establish real ERP workflow acceptance.
