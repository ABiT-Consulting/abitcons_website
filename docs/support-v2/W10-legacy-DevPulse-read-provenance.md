# W10/W12 — original DevPulse legacy ownership reads

This candidate adds read-only attribution for original DevPulse Timesheets whose native User and Employee are both blank. It does not backfill ERP fields, change the original ledger or writer, allow a new SaveIntent to adopt an existing Timesheet, or establish historical assignment eligibility.

## Verified native and original-ledger evidence

Authorized read-only inspection on 2026-12-02 established the actual running original DevPulse Node process and its open SQLite descriptors at /srv/abit-dev-linux/abit-devpulse/runtime/timelog.sqlite. The original server source fixes ERP_URL to https://erp.abit.ai. Database inspection used read-only connections, query_only and trusted_schema off; no original application constructor, migration, restart, handoff or write ran.

The complete permission-checked Timesheet parent query for PROJ-0189 returned 20 Draft records with blank native User and Employee. Each has exactly one stored native Timesheet ID link in an original completed sessions row; all 20 original canonical Users are Ruman. There were no unmatched or duplicate links across sessions, shared_sessions and shared_manual_requests. All native rows matched the recorded Task, Project, activity, formatted endpoints and duration. The current native Project Company and Task Project matched. All 20 were non-billable, and both complete native documents and relevant ledger records remained identical on a second read.

Thirteen records have explicit stored segments. Seven have the original recordManual path's single persisted start/end/elapsed interval and no segment rows. The schema has no persisted manual/timer discriminator, so the adapter calls these RECORDED_SINGLE_INTERVAL. It does not invent a historical entry mode.

The source's normal SQL does not update original User/Project/Task fields or delete sessions. The existing database nevertheless has no immutability triggers, per-row ERP site or frozen SaveIntent body. Authority is therefore a reviewed source/site/physical-ledger binding plus exact immutable-per-read snapshots and full native readback. It is not claimed to be database-enforced historical immutability.

## Chronology limitation discovered

Current ERP System Settings report America/Adak. The original DevPulse source formats legacy native date fields with hardcoded Asia/Dubai. The 20/20 comparison proves original ownership and exact emitted native clock fields and durations; it does **not** prove that original UTC and the current ERP interpretation of those fields are equal. The two interpretations differ by 14 hours in the December fixture. No historical ERP timezone configuration is inferred.

Reports retain the current verified native timezone interpretation. Their reconciliation exposes the original source timezone, current native timezone, and the number of legacy documents with a difference. Stored hours and native timestamps remain unchanged.

Overlap checks conservatively union the exact original UTC intervals with the current native-timezone interpretation. Matching windows are counted once. Divergent windows are tagged for chronology review. A new interval cannot be cleared merely because one of the two verified interpretations falls outside it. This is a read constraint, not a timestamp correction or another ERP time record.

## Adapter and integration

server/support-devpulse-legacy-read.js opens the original database with DatabaseSync readOnly and query_only. It requires an explicit reviewed READ_ONLY_LEGACY_ATTRIBUTION configuration with the ERP site, exact ledger path/device/inode/schema hash, all four reviewed source file hashes, source timezone and reviewed read Project IDs. Source/site/physical identity and schema are checked on every read; none is discovered or granted implicitly by a browser request.

A proof requires one exact completed sessions link across all known original link tables, full original interval consistency, native canonical User existence, exact Task→Project→Company, and a complete one-for-one comparison of every native detail. Source/ledger/native/User/Task/Project rereads must remain identical. Unknown, unsupported shared legacy, incomplete, ambiguous, changed or foreign-Project evidence stays unavailable.

Issued proof objects are frozen and branded in a private in-process WeakMap. Serialized, copied or fabricated flags have no authority. Proofs bind the full native document, source revision and original-record revision. They are accepted only for the requested canonical Users and only when both native identity links remain blank.

Own time and reports explicitly query canonical User, exact Employee and reviewed legacy paths. Full native IDs are deduplicated; metadata/proof drift and incomplete pagination fail closed. Final ownership coverage includes proof revisions. Overlap coverage additionally binds all proven original UTC records for the selected User, including records outside the current native calendar-day interpretation.

New native writes, native receipt verification and SaveIntent reconciliation continue to use their strict canonical native User/Employee contracts. No legacy proof is attached to writer readback. The original assignment lifecycle remains unavailable: native ToDo IDs and activation/end events are not stored by these timer sessions, and complete historical assignment coverage is not established by timer segments.

## Verification and remaining acceptance

Focused Azure cases cover genuine read-only SQLite/source fixtures, exact segmented and single-interval evidence, scope/pagination, forged/copy proofs, cross-user/site rejection, duplicate native links, changed source/schema/record/native rows, current Company/Task conflicts, read-only own/report unions, conservative dual-timezone overlap, unchanged writer identity restrictions, unresolved native rows and unchanged Client denial.

These files are candidate source until the integration owner's Azure run is recorded. No local app tests or build were run. Native acceptance still needs the approved DEV Project/Company/permitted-user context, notification suppression and the actual Create→assignment→Start→Stop→Draft readback journey. Ruman's current Company permission mismatch is independent of the optional Employee schema.

Protected read-only evidence:

- devpulse-live-ledger-schema.json
- devpulse-native-provenance-links.json
- devpulse-native-provenance-verification.json
- devpulse-live-native-binding.json
- devpulse-legacy-chronology-evidence.json
- devpulse-legacy-read-config.json

All are under /srv/abit-dev-linux/tmp/support-portal-native-dev-20261202/. They contain sanitized summaries, source identities or non-secret reviewed configuration; no credentials or business rows are printed.

## Installed reference

The server loads SUPPORT_DEVPULSE_LEGACY_READ_CONFIG_FILE through readDevPulseLegacyReadConfiguration. Absence keeps the adapter disabled. The reference must be an owned private regular file at its absolute real path, without symbolic or hard links; malformed, oversized or unreviewed/writer-mode content fails closed. Source/ledger/site/schema checks run in the adapter before any result. This reference authorizes only the reviewed historical read attribution and cannot enable a native Task, ToDo or Timesheet mutation.
