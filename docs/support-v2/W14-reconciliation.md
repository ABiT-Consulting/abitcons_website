# W14 — candidate migration reconciliation and rollback rehearsal

## Scope and acceptance boundary

ERP package: TASK-2026-06511. Relevant specification checks: T07, T15, T22 and T25. Dependencies remain W03–W13.

This package supplies a DEV-only SQLite backup/rehearsal tool and an evidence evaluator for writer/notification-producer handoff. SQLite is the verified candidate implementation's store interface; this package does not establish the deployed Support origin or its database engine. It does not migrate the live Support database, attach the original DevPulse runtime as a new writer, change Hafilat, stop a service, activate an endpoint, send a message or perform a native ERP operation.

A successful rehearsal proves only the checks recorded for that private clone. It does not satisfy installed native ERP, authenticated Client baseline, device, actual writer-transfer or production-release acceptance. `readyForCutover` stays false in every rehearsal result. `evaluateWriterHandoff()` returns operator-review readiness and always reports `performed:false` and `productionAuthorized:false`.

## Existing code reused

The rehearsal imports the existing candidate initializers rather than duplicating their schema definitions:

- W03 WorkItem registry, reviewed legacy visibility and immutable history.
- W04 application catalog, primary mapping and historical snapshots.
- W05 internal requests; W06 durable Client intake and notification outbox.
- W07 approval-constraint migration, durable assignment commands and events.
- W08/W09 messaging command storage.
- W10 pinned DevPulse `TimeSessionStore`, the same SaveIntent table and native-schema metadata migration.
- W11 pinned shared state, immutable selection/weights and shared/manual/independent binding tables.

The original DevPulse store constructor writes schema, indexes and WAL configuration. The tool therefore never instantiates it against the original database. It opens the original through `DatabaseSync({readOnly:true,allowExtension:false})`, with `query_only=ON` and `trusted_schema=OFF`. Only a newly created rehearsal clone receives the existing initializers. Every injected native provider throws if called; initialization cannot create a Task, ToDo, Timesheet or delivery.

W12 reporting and W13 platform work do not add migration mutations here. Their actual acceptance remains separately tracked.

## Snapshot and reconciliation contract

`captureCandidateSnapshot(db,{erpSite,atMs,baselineColumns,maxRows})` performs SELECT/metadata reads only. It records:

- Canonical schema-object hashes, table counts, primary-identity digests and complete row-content digests. Unknown ordinary tables are included so unrelated history cannot disappear unnoticed. SQLite sequence state is included.
- The exact original columns for projection after additive migration; adding a supported column cannot conceal a changed old value.
- Site-qualified WorkItem/application identity counts, duplicate mapping checks, unknown/unclassified application flags and unreviewed Client visibility flags.
- Exact elapsed milliseconds and grouped hashes by ERP site, user, project, frozen application, mode, state and Dubai calendar day. Real segments split at Dubai midnight. Shared allocation reuses the pinned largest-remainder function and preserves the aggregate once.
- Separate user-reported manual groups and amounts. Manual records are not counted again as elapsed clocks or SaveIntent amounts; unvalidated manual requests remain a separate pending count.
- Active clock identity, owner, selection, elapsed amount, segment and binding hashes. Legacy clocks without reviewed frozen native-time metadata are explicitly non-transferable.
- Separate native-document references and immutable SaveIntent metadata, including uncertain/dispatched/verified state, exact seconds, body hash and correlation hash.

The JSON does not emit business row bodies, descriptions, credentials, file bytes, business-user identifiers or native document IDs. Group and identity keys are hashes. A trusted operator can compare these stable keys across two reports without disclosing the underlying records. Owner-only SQLite backup files still contain the original data and must remain private.

A legacy session whose elapsed amount does not reconcile with its stored segments is flagged. The report retains its total under `legacy-period-unverified`; it does not invent precise historical task intervals. Missing legacy application attribution, invalid shared allocation and unknown applications remain explicit flags. These flags are review inputs, not silently repaired classifications.

Snapshots fail on integrity failure, unsupported virtual tables, unsafe integer totals or a bounded row limit rather than returning truncated evidence. The default overall limit is 1,000,000 rows and 256 tables. An installed dataset that exceeds the bound requires a separately reviewed complete export/reconciliation approach.

`compareCandidatePreservation(before,after)` requires exact original row counts and original-column digests, retained existing schema objects and identical time evidence. Only the known W07 approval constraint, W10 added timer columns and the pinned DevPulse old active-index migration may change existing schema objects. A native history or timer change cannot be hidden by a successful build.

## Rehearsal command

Supported runtime: Node.js 22.16 or later, with the `node:sqlite` backup API. The backup includes committed WAL state through SQLite's backup mechanism; copying only the main database file is not used. Node documents this API in its [SQLite reference](https://nodejs.org/download/release/v22.21.0/docs/api/sqlite.html#sqlitebackupsource-destination-options).

Create an owner-only manifest identifying the already verified DEV candidate store:

```json
{
  "version": 1,
  "environment": "DEV",
  "engine": "sqlite",
  "role": "SUPPORT",
  "erpSite": "https://verified-dev-erp.example",
  "reviewId": "reviewed-rehearsal-id",
  "reviewedBy": "named-authorized-operator"
}
```

For an existing DevPulse candidate ledger, use `role:"DEVPULSE"` and provide its exact existing `ledgerId` and `writerId`. A conflicting stored identity is not overwritten. A manifest does not establish runtime ownership or authorize a cutover.

```bash
node scripts/support-v2-migration.mjs rehearse \
  /absolute/private/rehearsal-manifest.json \
  /absolute/verified-dev-candidate.sqlite \
  /absolute/new-private-rehearsal-directory
```

This is the supported command template; no real target path is asserted here. The caller must supply the existing verified candidate path. All paths must be absolute, symlink paths are rejected, the source must exist, and the output directory must not exist. The command will not overwrite an earlier report, backup or target database. Production or a different engine in the manifest fails before creating a clone. A multi-site source containing rows from another ERP site is rejected for this single-site rehearsal.

The output directory is mode 0700, and each file is mode 0600:

| File | Purpose |
| --- | --- |
| `before.sqlite` | SQLite backup of the unchanged original, including WAL state |
| `candidate.sqlite` | The only database receiving current candidate schema initialization |
| `restored.sqlite` | Separate restore rehearsal; never replaces the original |
| `report.json` | Sanitized reconciliation, replay, restore and original-readback evidence |

The operation checks the backup against the initial snapshot, applies the current initializer to the clone, compares the original columns/history/time, repeats initialization to prove idempotence, restores the original backup into another new clone and checks exact restoration. It reads the original again after success or failure. Source changes during the operation invalidate the evidence. Failed clone artifacts remain private for investigation; no destructive automatic cleanup erases their evidence.

No command in this package changes a live target database, writes an ERP Custom Field or performs a production SQL conversion. If W01 proves a different installed engine, a provider-specific reviewed adapter and rehearsal are still required.

## Writer and notification handoff evidence

`evaluateWriterHandoff(evidence)` is an operator-facing evidence validator. Its input must come from reviewed, complete, source-bound collectors; it cannot authenticate a manually asserted JSON claim. It is not an HTTP authorization API or a substitute for the runtime fence checks in `support-devpulse-config.js`.

The evidence includes the before/after snapshot digests, the same ERP site and ledger identity, named review, distinct old/new writer identities, the old process and supervisor stop/freeze proof, and exactly one active writer. The installed config adapter independently rechecks its private receipt and actual process/service state before a write.

An active-clock handoff must choose one of these reviewed dispositions:

| Disposition | Required evidence |
| --- | --- |
| Drain | Every old active clock accounted for; no remaining new active clock; same owner and frozen task selection; retained elapsed amount; exact native readback/document reference for the resulting save |
| Transfer | Exact same clock IDs, owner, mode, selection, elapsed amount, segments and frozen binding; reviewed native-schema metadata already present; old writer fenced; new writer can resume the exact immutable state |

The evaluator does not implement an unsafe transfer of a legacy session lacking frozen attribution/native-time metadata. Such a session requires a reviewed drain by its current owner or a separate migration adapter. Pending/uncertain native writes cannot be resolved by discarding the timer or starting another writer.

Before cutover, and especially before rollback/restoring a prior writer, every dispatched, uncertain or verified Support SaveIntent must have one exact, complete, read-only native proof matching the immutable body/correlation, seconds and Draft document identity. Duplicate, changed or incomplete receipts fail. Prior native Draft and Submitted history, ERP IDs, assignments, files and comments require complete matching inventory evidence. No cancellation, repost, Task recreation or time re-entry is part of rollback.

The notification evidence requires one active intake producer, the previous producer frozen, zero historical event replay, unchanged reviewed consumer inventory and preserved delivery/inbox cursor. Hafilat consumers and their credential references remain in place. Starting a second worker or resetting the historical cursor cannot satisfy the evaluator.

Recommended installed sequence after all dependencies are accepted:

1. Capture actual source/engine/schema and complete native/read-only inventory; verify the approved Client-visible baseline and application mappings.
2. Freeze new old-writer/old-producer work through the approved owner route; preserve active sessions, queued events and uncertainty records.
3. Drain or transfer every active single/shared/independent clock using the reviewed ownership contract. Reconcile accepted and uncertain native writes before making any rollback decision.
4. Capture complete native inventory and frozen candidate snapshots; run the private engine-specific backup/rehearsal and inspect all flags.
5. Verify actual old process/supervisor fencing, the sole new writer, one notification producer and unchanged Hafilat consumers/cursors.
6. Exercise authorized DEV workflows and authenticated Client regression, then record exact native assignment/time readback and failure/recovery evidence.
7. If rollback is required, preserve new evidence and reconcile every native acceptance first. Restore no prior writer until the current writer/producer is fenced and all clocks/receipts are accounted for. Keep audit sources and immutable original backups.

Production cutover still needs explicit approval. Native messaging acceptance retains its separate real-recipient approval gate.

## Synthetic validation and remaining gaps

`tests/support-migration.test.mjs` contains 15 focused cases for SELECT-only privacy, committed WAL backup, approval migration/history preservation, idempotent replay, separate exact restore, pinned single/shared/manual ledger preservation, unknown schema failure, site/engine/path/overwrite boundaries, bounded complete inventory, changed rows/triggers, active transfer/drain, uncertain native rollback proof, immutable intent protection and one notification producer with retained Hafilat consumers/cursors.

These tests are submitted to Azure CI. No local test/build or real database rehearsal has been executed by this package. Actual CI build/commit/results must be attached separately after root readback.

Full W14 acceptance remains open for the actual hosting/source/database provider, authenticated unchanged Client baseline, complete reviewed legacy visibility/application mapping, approved native DEV target and Employee/time permissions, original writer/producer owner route, installed active-session drain/transfer, full native ID/history/seconds reconciliation and a real failure/rollback rehearsal. Required project/device/messaging acceptance dependencies remain open where separately recorded.
