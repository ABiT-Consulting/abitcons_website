# W16 — release, cutover, recovery and operational handover

Project PROJ-0189. [ERP task TASK-2026-06513](https://erp.abit.ai/desk/task/TASK-2026-06513). Accountable implementer: Syed Ruman Ahmad, rumanahmadpk123@gmail.com. Dependencies: W14 TASK-2026-06511 and W15 TASK-2026-06512.

**State: reviewable DEV preparation; release is not authorized or performed.** This runbook does not close W01, G1–G6, T01–T28 or W16. Deployment, native ERP acceptance, messages, device installation and package publication are separate evidence stages.

## 1. Original scope and evidence authority

The current ERP description was read without mutation at 2026-12-02 08:51 UTC / 12:51 Asia/Dubai. Its W16 acceptance is: G1–G6 and explicit release approval must be evidenced; DEV authorization is not production approval. Ruman's existing Open assignment was present, dates were unset, and the task/history were preserved by this documentation work.

The approved specification is version2.0, 01 December2026, SHA256 3c5e9576615af661d747b6059844e35619726f5d6e93e8c810aebbfb3fc310ae. W01 contains the source/register. This runbook implements the original four W16 requirements:

1. Prepare an exact commit/artifact/environment release with release notes, queue/reconciliation monitoring and tested rollback; obtain Muhammad Imran's explicit production release approval before execution.
2. Close G1 source/decisions; G2 roles/isolation/apps/Client baseline; G3 staff work/all time modes/native ERP/reports; G4 intake and both reply channels with approved recipients; G5 all platforms/signing/real devices; G6 reconciliation/rollback/tests/critical-defect closure/sign-offs.
3. Obtain business, ERP, technical, Operations and QA sign-offs, keeping production approval and real-recipient messaging approval separate.
4. Deliver settings/recovery runbooks, support ownership and operational handover. Retire old write paths only after approved cutover and stability, and reconcile accepted ERP writes before rollback.

Linked existing tasks04661,04666 and04677 were also read. They remain Open and cover release scheduling, exact cPanel rollback rehearsal, and commit→artifact→deployment→live parity. Their historical Dev-02/cPanel descriptions are reference evidence, not proof of the current support.abit.ai/abitask.abit.ai hosting target. Preserve their ownership/history; do not create a competing release mechanism or change unrelated website scope.

## 2. Verified candidate and build boundary

Repository: ABiT-Consulting/abitcons_website. Working source: /srv/abit-dev-linux/abitcons-website-support-v2. Branch: dev/support-v2-w01-20261201. Development/testing remains on ABIT-DEV-LINUX and Azure; source tracing alone does not establish deployed parity.

| Evidence | Exact identity | Proven scope | Still not proven |
| --- | --- | --- | --- |
| Azure194 build10741 | Commit2def28ed00a7c600c5c3556ce8d281bb88e5bbb8; TestRun1001835;540/540 Passed | Candidate application/core/API synthetic validation and frontend build at that revision | Installed DEV/native business workflow, Client baseline, production |
| Azure194 build10745 | Commit8c94d18e32364a63bd5dc246ceca1796303370ac; TestRun1001840;28/28 Passed | Platform/migration cases; unsigned Windows NSIS, unsigned macOS x64/arm64 ZIP, Android debug APK/lint, native iPhone+iPad simulator arm64/x86_64 compilation | Approved origin/configuration, release signing, distribution, physical-device acceptance |
| Later full W12/PWA/integration revision | Must record its exact new build, commit, test run and artifact hashes | New source awaits the final successful combined readback; earlier540-pass evidence is not relabelled as covering changed code | Acceptance and deployment remain open |
| New runnable candidate bundle | support-dev-candidate, produced only by the exact successful full Azure194 run | Tracked backend/vendor/platform source, matching frontend/PWA, locked root package files, manifest/checksums | Configuration/installation/live routing/native acceptance |

Build links: https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10741 and https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10745. Preserved readback files are in /srv/abit-dev-linux/tmp/support-portal-w07-w10-20261202/.

The latest full run10747 was reported680/681, with one old OwnTime fixture expecting unavailable instead of the newly verified zero. Its correction and the pre-removal reassignment clock-cutoff integration are pending the next combined CI. Do not treat that failed run as a release pass. The final W15 register owns the acceptance matrix and updated test evidence; this document does not duplicate it.

Native candidates remain reviewed:false with empty origin. The iOS simulator application is not a signed IPA or a physical iPhone/iPad acceptance result.

## 3. Produce and verify one reviewable artifact

scripts/package-support-candidate.mjs runs only in manual Azure definition194, the exact DEV branch, Node24 and the declared Git source commit. The pipeline owns builds/tests; do not run a local replacement build to bypass it.

Pipeline command, after full frontend validation and same-build PWA packaging:

```sh
node scripts/package-support-candidate.mjs \
  --root "$BUILD_SOURCESDIRECTORY" \
  --output "$BUILD_ARTIFACTSTAGINGDIRECTORY/support-dev-candidate" \
  --pwa "$BUILD_ARTIFACTSTAGINGDIRECTORY/support-pwa-dev" \
  --validation "$BUILD_ARTIFACTSTAGINGDIRECTORY/support-dev-evidence/validation-manifest.json"
```

The packager rejects a changed tracked runtime, mismatched Git/source/build, stale frontend hashes, a different-build PWA, enabled platform configuration, unexpected/private files, symlinks and an existing output directory. It includes only tracked approved server/platform source and specific locked package/runbook files; the exact platform .gitignore metadata is omitted. It does not read or copy .env, runtime databases/WAL, tokens/cookies, private configuration, node_modules, signing material, runtime uploads or logs. The existing tracked website presentation assets under public/wp-content/uploads and its exact legacy cached-font CSS prefix are retained only when each built file matches its Git source blob; untracked, modified or private files cannot use this exception.

The server's current runtime imports use Node built-ins and bundled pinned vendor files. Root package.json/package-lock.json remain exact source copies. An added external runtime dependency fails packaging until explicitly supported; packaging does not run install hooks or fetch runtime dependencies.

The bundle installs the verified PWA files at platforms/support-dev/pwa/dist, the path used by the candidate server. It contains:

- support-candidate-manifest.json: source/build/branch/Node identity, entrypoint and every included byte count/SHA256.
- SHA256SUMS: every content file plus the manifest.
- evidence/frontend-validation.json and evidence/pwa-build-evidence.json.
- CANDIDATE-README.md and this runbook.

Read-only verification on the approved staging/installation host:

```sh
node scripts/package-support-candidate.mjs verify /absolute/reviewed/candidate-directory
```

The absolute directory is deliberately not assigned here: the hosting owner must identify it from the verified target. Verification rejects unexpected/missing files and modified content. Compare the resulting manifest SHA256 with the immutable Azure artifact record; do not accept a regenerated local manifest as independent proof.

No Node process, service, proxy route or database is started by packaging. Publishing support-dev-candidate is an artifact checkpoint, not installation.

## 4. Exact prerequisites and required owner actions

| Required input | Exact action/evidence needed | Owner role |
| --- | --- | --- |
| W01 current source/route/schema | Reconcile support.abit.ai frontend, effective bridge and abitask.abit.ai backend separately: active binding, actual host/platform/site/service, path/revision/local changes, bridge target and non-secret database provider/catalog/schema; inspect metadata with that engine's read-only route | Existing routing/hosting/backend/database owners |
| Approved DEV application target | Name the existing authorized HTTPS DEV origin, served Staff route, service/supervisor, account, install directory, listener/proxy binding and private state/config paths; DNS already exists and no new domain setup is prescribed | DEV runtime owner |
| Native ERP DEV scope | Confirm exact allowed project IDs in erp.abit.ai, Company, canonical users and native permissions; provide a supported exact Employee attribution for the assigned implementer or review the writer contract if Employee mapping cannot be used | ERP/time integration owner |
| Native notification behavior | Verify installed assignment/internal Task notifications are suppressed until approved recipient testing; provide the private reviewed assignment contract | ERP/provider owner |
| Existing ledger and sole writer | Identify existing authoritative ledger, old process IDs and supervisor units, writer/ledger IDs, expiry and named handoff evidence. Do not attach the live DevPulse ledger while its original writer is active | DevPulse/runtime owner |
| Time schema and policy | Refresh native IANA timezone/precision/type evidence; review overlap/DST/reassignment/correction behavior and the one Task.actual_time aggregate writer; name the reviewer for rejected/uncertain time | ERP/time policy owner |
| Hafilat reuse | Give approved current transport/ingress/mailbox/folder/credential reference names, inbound ownership, templates and recipient identity mapping; preserve Hafilat application and consumer cursors | Messaging/mail owners |
| Relay/speech | Provide an approved application-readable existing relay reference and exact Support project context; bind the existing speech path under current staff authorization | Central relay owner |
| Platform release | Confirm final package continuity/IDs, signing references, distribution/update routes and minimum OS/device matrix; arrange Windows, Android, Intel/Apple Silicon Mac, iPhone and iPad tests | Platform/certificate owners |
| Recovery/Operations | Approve retention, backup RPO/RTO, expected load, staffed exception escalation, observation period and service owner | Business/Operations/QA |
| Production/message approval | Approve the exact production digest/target/window/rollback separately from the exact real-recipient channel/template/test set | Muhammad Imran / authorized approval record |

Concrete existing gaps: Ruman's exact active Employee query returned no mapping; no dedicated native DEV project/write target was identified in PROJ-0189 environment fields. The existing relay token reference /srv/abit-dev-linux/relay-runtime/secrets/relay.token returned PermissionError under the approved MCP identity. Do not change permissions, copy tokens or use an alternate account; the existing owner must supply the approved configuration route.

Authenticated Client before/after evidence remains required for umar / umer.sadiq@cht.com, CHT PAKISTAN (PVT.) LIMITED / PROJ-0015. The owner enters credentials in the existing browser; no password/OTP belongs in chat or the release artifact.

## 5. Candidate installation and settings checklist

Perform only on the verified authorized DEV target after its exact paths/ownership are recorded. Do not infer the production OS/engine from the Node candidate.

1. Retain the old source/artifact and local changes. Verify the candidate digest without overwriting an existing directory.
2. Pin Node24 to the successfully tested Azure runtime and confirm platform compatibility. The current timer ownership verifier uses Linux systemctl/process evidence; a Windows/IIS origin requires a reviewed provider-specific adapter, never a bypass.
3. Keep all persistent stores/private references outside the versioned release directory. Use the reviewed backup/rehearsal procedure before any candidate initializer opens a store.
4. Reuse the approved service/supervisor and existing HTTPS binding. Record the exact foreground entrypoint node server/index.js and service arguments. Do not point live routes to a candidate as a test.
5. Configure the reviewed references below through the existing secure administration route. Record names/digests/expiry only, never values.
6. Keep write features unavailable until their native DEV contracts and sole-writer handoff are verified. Confirm readiness responses explain unavailable dependencies; a successful health response is not business acceptance.

| Setting | Required non-secret meaning |
| --- | --- |
| ERPNEXT_SUPPORT_URL | Exact ERP site; erp.abit.ai is the approved system of record, not proof that arbitrary project writes are DEV |
| ERPNEXT_SUPPORT_ENV_PATH | Existing private ERP credential reference; no credentials in source/package/logs |
| SQLITE_PATH | Exact private candidate website store path; this is not proof of deployed Support's engine |
| SUPPORT_SESSION_DB | Exact private candidate session/work-item/request store, preserved through upgrades |
| SUPPORT_ENROLLMENTS_FILE | Reviewed canonical staff enrollment; Client/Assignee/Admin only |
| SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE | Reviewed site-qualified legacy Client visibility |
| SUPPORT_INTERNAL_CREATE_ENABLED / SUPPORT_ASSIGNMENT_WRITES_ENABLED | Enable only for approved DEV scope after isolation/notification contract; flags alone are insufficient |
| SUPPORT_ASSIGNMENT_CONTRACT_FILE | Private version1 DEV contract, verified native notification suppression, assign_to API, approved projects, reviewer and expiry |
| SUPPORT_DEVPULSE_CONFIG_FILE | Private DEV ledgerPath/ledgerId/writerId, approved projects, native schema pin and fenceReceiptFile |
| SUPPORT_RELAY_CONFIG_FILE | Private DEV context with namespace abit:support, exact existing relay URL, approved token reference, project and expiry |
| SUPPORT_SPEECH_CONFIG_FILE | Private reviewed expiring DEV reference to the exact existing DevPulse speech Python, script and offline model; fields are documented in W12-offline-speech.md. No model downloads or new service |
| SUPPORT_DEV_PLATFORM_CONFIG_FILE | Separate reviewed non-secret DEV origin/path; committed package configuration remains disabled |

The timer fence receipt must match the exact real ledger path/site/writer, reviewed operator/expiry, old process IDs and stopped supervisor units. Configuration is evidence of a completed authorized handoff, not permission to stop a live writer. The factory rechecks it before each write.

Read-only native metadata established America/Adak and hours precision3 on 2026-12-02; business reporting dates remain Asia/Dubai. Refresh/pin the actual revision. Never change ERP settings to make a test pass. Exact UTC intervals must reconcile with native from/to and known decimal-hour rounding.

Current private configuration readers accept DEV only. Production activation requires a separately reviewed production configuration/release implementation and explicit approval; relabelling a DEV manifest or weakening guards is not an authorized release procedure.

## 6. Installed DEV acceptance before requesting release

Use W15's original T01–T28 evidence register. The following is the operational execution order, not a replacement acceptance checklist.

- Verify current deployed-source/schema and authorized Client before-baseline. Capture dashboard, task lists/counts, new-ticket form, projects/account, conversation and attachment visibility; later authorized submission/reply/upload regression must be recorded separately.
- Prove Admin receives Assignee functions; ordinary Assignee lacks Admin rights. Exercise internal isolation across lists/counts/direct IDs/files/exports and tenant boundaries.
- Use the same ERP Task for approved assign/reassign. Read back the exact native ToDo before success/notifications. Concurrent/repeated actions create no duplicate Task or assignment.
- For reassignment, freeze the prior owner's clock at the approved server UTC cutoff before native assignment removal. Prove no future seconds accrue after that cutoff; retain the old owner/segments, permit final Stop/read-only reconciliation, and reject further old-owner Resume/Start. The cutoff correction must pass the new combined integration run and installed test.
- Prove approved assigned task→Start→Pause/Resume→Stop→durable SaveIntent→exact native Draft nonbillable readback. Test zero duration, duplicate Stop, lost acknowledgement, process restart, sleep and reassignment. No pending-approval timer may start.
- Verify manual historical eligibility/local and ERP-only overlap, shared total conservation and up to8 independent timers. Pending/Needs Review retain original UTC evidence; no duplicate POST, altered intervals or bypassed ERP validation.
- Reconcile Own/Admin reports with complete native Draft/Submitted and local Pending/Needs Review. Unvalidated manual requests stay visible and uncounted. Compare exact on-screen/CSV/PDF snapshot hashes, filters, native IDs and totals; close the multilingual PDF font gap.
- Verify WhatsApp and email assignment and confirmation using the reused Hafilat route. Synthetic tests remain authorized. Real messages require the separately approved recipients/templates; capture exact inbound/correlation/native assignment/ACK evidence without secrets.
- Verify text/voice through the approved central Support context and the same manual authorization, English/Urdu/Roman Urdu, second-tap stop, denied microphone, uncertain-receipt recovery and manual fallback. Do not retain raw transcripts by default.
- Install the approved packages on actual supported devices and exercise login, Client isolation, staff tasks/all timing modes, native ERP readback, attachments/voice, offline/reconnect/sleep/kill and upgrade. A PWA or simulator cannot satisfy native iPhone/iPad acceptance.

Do not rerun unchanged540-pass source to invent progress. Run changed integration/risk coverage and the required final regression gates on the exact release candidate.

## 7. G1–G6 sign-off and approval packet

| Gate | Required signed evidence |
| --- | --- |
| G1 | Business scope/decisions, exact active source/schema/route and API baseline |
| G2 | Client baseline/regression, roles/inheritance, internal/tenant/file/export isolation, application mapping |
| G3 | Assigned list/internal work, assignment, all timer modes, exact native ERP readback, reports/voice parity |
| G4 | Durable intake, WhatsApp and email reply/confirmation, coexistence, approved real-recipient evidence |
| G5 | Windows/Android/macOS/PWA/native iPhone+iPad release identities, signing/distribution and physical devices |
| G6 | Complete migration/reconciliation, tested backup/restore and sole-writer rollback, load/recovery/retention, no open critical defects, all sign-offs |

The release packet must name one exact commit, Azure build/test run, backend/frontend/PWA manifest digest, each native artifact hash/signing identity, target/environment, release window, operator, change summary, known gaps, observation metrics, rollback artifact/digest and executed rollback rehearsal. Attach business, ERP, technical, Operations and QA sign-offs. Record separate production and real-recipient approval IDs. A filled template is not a sign-off.

## 8. Approved cutover sequence

This sequence is prepared for review and is not executed by the current DEV authorization.

1. Confirm all gates and exact written production approval. Validate the target/digest/reviewer again immediately before execution.
2. Freeze new old-writer/old-producer work through the existing owner route. Preserve active sessions, local requests, assignments, queue messages and delivery/mail cursors.
3. Drain or explicitly transfer every existing single/shared/independent timer under W14's verified contract. Legacy clocks without frozen attribution/native schema cannot be silently transferred.
4. Reconcile every DISPATCHED/UNCERTAIN/VERIFIED native write and every native ID before switching. Never infer absence from a timeout.
5. Capture engine-specific backup and complete before-inventory; run the tested rehearsal and preservation comparisons. Candidate SQLite tooling is used only for the proven candidate engine.
6. Verify old process and supervisor fencing. Establish exactly one authoritative timer writer and one intake producer. Keep Hafilat consumers/reference ownership/cursors unchanged.
7. Activate the exact approved immutable artifact through the established release mechanism, recording deployment ID, actual process/path, runtime configuration digests and effective frontend/bridge/backend binding.
8. Verify live asset/backend revision parity and approved business workflows. Health/build success alone is insufficient. Record exact native assignment/time readbacks and Client regression.
9. Observe the approved stability period and queue/ledger metrics. Retire old paths only after explicit stability acceptance; keep the retained rollback artifact/history and required backups.

Use the existing Azure release controls once the exact target is reconciled. Historical website build168/release17 and rejected release7352 are not authority to redeploy them blindly. No DNS/domain setup is part of this runbook.

## 9. Single-writer rollback and recovery

Trigger rollback review on incorrect Client visibility, role/tenant leak, native duplicate/mismatched writes, uncontrolled time accrual, wrong application/time attribution, unreadable queue/cursor, critical regression or inability to prove one writer. Numerical thresholds and observation period require D06 owner approval.

1. Freeze the new writer/producer through its verified supervisor; preserve its active-clock/SaveIntent/outbox/inbox state and incident evidence. Do not delete or reset the ledger.
2. Inventory every native acceptance since cutover. Read back the exact immutable native body/correlation/owner/Task/Project/Employee/company/seconds/ID and recording state. Resolve uncertain outcomes read-only before attempting any restoration.
3. Preserve accepted ERP writes and IDs. A database restore must not erase their correlation and then repost them. Do not cancel Timesheets, recreate Tasks, re-enter time or reset mail/delivery cursors as a rollback shortcut.
4. Apply the reviewed active-clock drain/transfer disposition. The old writer remains fenced until all ownership and elapsed-state evidence reconciles; never run old and new writers together.
5. Restore the prior matching backend/frontend/bridge/configuration through the approved target-specific rollback procedure. Retain post-cutover evidence and reconcile any replay-required local state before enabling a writer.
6. Verify exactly one writer/producer, native history/durations/IDs preserved, unchanged Hafilat consumers/cursors, correct live artifact/bridge parity and Client/staff business workflows. Record measured recovery duration against approved RTO.
7. Keep release and rollback records with the incident/ERP task. Reopen failed acceptance; do not mark W16 Completed because the previous site is reachable.

W14 provides a private clone rehearsal, not a live restore command. Use its exact documented engine-specific input/output manifest and original-readback procedure. No production backup path, restore command or RPO/RTO is invented here.

### Client intake schema 2 recovery — 5 December 2026 candidate

B09 upgrades `support_client_intake_schema` from 1 to 2 in the existing `SUPPORT_SESSION_DB`. It clears only attachment bytes whose exact persisted native receipt, accepted ticket scope, canonical base64, size and SHA-256 are verified. Native File IDs, content hashes, metadata, request identity and audit history remain unchanged. Unresolved or inconsistent uploads retain their payloads. This is logical payload removal; it is not a claim that historical backups or SQLite storage pages were securely erased.

The production prior source `5ccb5ece927480a80cb292e9864f605b5bd7554e` (build 10976) and branch prior `681136059d0ef104e304c849e4cee522fae35132` accept schema 1 only. Their exact intake-factory source hashes are respectively `dcee714489a87ede56a8e6adc35009e0f58b5400c82092f35b54a9591a767919` and `f61efbba224ced94095067143565644a622ec8a51459c2c526298b85fced4ffe`. Azure regression fixtures load those pinned factories against isolated upgraded stores and must prove controlled refusal without schema/table changes or provider dispatch. This proof concerns the intake factory; it does not authorize starting the entire old server against migrated state.

Before future activation, the exact rollback review and `deployment.rollback.clientIntakeSchemaCompatibility` must contain the same reviewed `SUPPORT_CLIENT_INTAKE_SCHEMA_RECOVERY` receipt. `validateClientIntakeRecoveryReceipt` binds the candidate source/build/artifact, prior source/build, observed before/after schema versions, successful candidate reopen, controlled prior-source refusal when incompatible, rehearsal evidence hash and a tested schema-2-compatible recovery artifact. The receipt expires within 24 hours. Missing, expired, mismatched, schema-1-only or unreviewed recovery evidence must stop release preparation before any service is stopped.

The rehearsal reports only the candidate clone facts it actually verifies. Its prior-source compatibility and recovery-artifact fields remain pending until separately bound evidence is reviewed; a successful clone migration does not manufacture production approval or a recovery artifact.

Restoring the prior service definition leaves it stopped. It must not be restarted against schema 2 merely because its definition or checksum matches. If activation fails after migration, preserve the migrated store and native receipts, reconcile outcomes, and use the reviewed schema-2-compatible rollback or rollforward artifact. Do not restore an older database, downgrade the schema marker, weaken the immutable guard or restore purged bytes to make an incompatible binary start. The source fix and Azure candidate validation do not activate this migration in production.

## 10. Operations and temporary-access cleanup

Assign named owners before handover for: deployment/runtime; ERP assignment/time integration; application catalog/role review; messaging/outbox/inbound cursor; relay/speech; platform updates/signing; backup/recovery; staffed time/message exceptions. These are operational responsibilities, not new product roles.

Monitor native assignment readback failures, pending approval timers denied, active/frozen clock counts and unexpected future accrual, SaveIntent age/state/ambiguity, native precision/schema drift, unresolved manual intake, outbox/inbound failures/duplicate suppression/ACK pending, mailbox UIDVALIDITY/cursor changes, incomplete report responses and backup/restore health. Log correlation hashes and safe error codes; exclude credentials and raw transcripts. Required thresholds/escalation intervals remain owner inputs.

W01 temporary viewer cleanup is a separate existing checkpoint: Guacamole connection2, named operator abitdev READ/connect only, localhost bridge15988/display:88, existing Chrome CDP9228, unit abit-w01-viewer.service and cleanup timer abit-w01-viewer-cleanup.timer. Preserved configuration schedules cleanup for 2026-12-02 19:00 UTC /23:00 Dubai. Re-read actual state at cleanup time; this document does not assert it has run.

The authorized administrator removes only the temporary connection2/operator grant and its temporary viewer bridge through the existing cleanup arrangement. Preserve original Guacamole connection1, other permissions, Chrome/profile/cookies, Xvfb, relay, existing desktop tunnel/RustDesk and origin allowlist. Keep before/after/rollback evidence in W01. An extension requires an explicit owner decision, not silent disabling of the cleanup timer.

## 11. W16 completion record

The integration owner records meaningful progress in the existing ERP task, preserving Ruman, dates, descriptions/history and collaborators. Every status change requires native ERP readback; a failed update is reported as ERP update pending.

Complete W16 only after the approved release/cutover and operational handover scope, all G1–G6 evidence, native/device/message acceptance and actual rollback/stability records are satisfied. If release approval or a required environment input remains pending, retain the appropriate available non-completed status and record the exact next action. The accompanying evidence template contains null/empty pending fields and no invented approvals.
