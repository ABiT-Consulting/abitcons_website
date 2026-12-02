# Support Portal v2 — DEV checkpoint 10777

## Verified candidate and active preview

Project **PROJ-0189**; source **`70d9a632ebe84483faf9ff2f482fe0e80a75b67e`** on `dev/support-v2-w01-20261201`. [Azure build 10777](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10777), definition 194, succeeded. Machine evidence and protected receipt digests are in [CI-10777-evidence.json](CI-10777-evidence.json).

| Stage | Verified result | Acceptance boundary |
|---|---|---|
| Azure source tests | TestRun **1001924: 902/902 Passed**, all individual results read back | Automated source/fixture evidence |
| Installed Azure candidate | **10/10 checks**: sealed frontend/runtime parity, visible Support login, mutation and foreign-origin denial, loopback binding, normal authentication route, graceful store shutdown, native-mode alternate-backend denial | Synthetic installed preview; unauthenticated |
| Published and downloaded candidate | Artifact **5986**; **692 content files**; full manifest digest `56a9077bd51721323f07e7a670c9c9325d73102b762b1a15059796c29e0eb1c8` | Exact candidate verified; publication is separate from activation |
| Actual ABIT-DEV-LINUX activation | **READ_ONLY_PREVIEW**, replacing preview 10770; loopback health verified and native/message mutations blocked | DEV preview, not production deployment or native workflow acceptance |
| Existing Chrome observation | **2 December 2026, 17:27:16 Asia/Dubai**: `ABiT Support — DEV`, portal/login visible, **authenticated=false** | Authorized owner login and Client baseline remain open |

Entry inside the existing Linux viewer connection **2**, using the existing Chrome/CDP **9228** session: `http://127.0.0.1:18189/#support-portal`. Existing tabs, profile and sessions were preserved; no new browser/profile was created. The activation attempt began at **17:25:16 Asia/Dubai**; this receipt timestamp precedes shutdown/probe recovery and is not the successful activation completion time. The existing Chrome observation definitively confirms the active visible preview at **17:27:16 Asia/Dubai**. This temporary preview expires **2 December 2026, 19:06:37 Asia/Dubai**; these observations do not assert availability after expiry.

The previous preview shut down gracefully. An initial raw-bind check then reported the port unavailable; the coordinator verified that the old processes were gone, no LISTEN socket remained and a reuse-address bind succeeded before safely resuming activation. State and rollback material were preserved. Existing services remained unchanged. The raw configuration, screenshot and process evidence stay protected.

## Actual native read evidence reused without duplicate execution

The installed **10775** candidate, source `976fc857a4bae48de70531747609b8484a2fdf6d`, executed the original DevPulse provenance adapter against the approved read-only scope: **20/20 native records verified**, matching the complete 20-record query. Its sealed module SHA-256 is `c17eea2e8367746f1f89dd325af799e06ccb89bd0c31ca48dcc6f12b07d3e27a`, identical in 10777. The coordinator verified that the complete backend and dependency source were unchanged. This evidence is reused; the native reads were not repeated for 10777.

The proof covers exact original identity/native correspondence, all emitted clock endpoints and all 20 native detail-row interval/hour checks. It comprises **13 records with stored segments and 7 with an original stored single interval**; it does not infer manual/timer mode. The accepted interval/hour tolerance is **0.01836 seconds**. Original submitted millisecond-derived hours are not claimed to be byte-identical to native stored hours.

The source uses **Asia/Dubai** and the currently verified native schema uses **America/Adak**, producing an observed **14-hour difference for all 20 inspected documents**. Reports retain the native schema's chronology and expose this diagnostic. Native timestamps/hours are unchanged; no historical native timezone is inferred. Conservative overlap checks account for the verified source and native interpretations without relaxing new-write identity checks.

The native documents, original rows/schema, native coverage, original source files, physical ledger identity and original writer/services were stable before and after inspection. **Native business mutation calls: 0.** This is bounded historical read evidence. **New create → assign → My Tasks → Start → Stop → exactly one Draft/non-billable native time record journey: not executed.** Ticket approval/reassignment and shared-time native journeys also remain unaccepted.

## Current implementation and evidence

The candidate includes optional-Employee canonical User identity/readback checks; complete User/Employee/explicit verified legacy read unions; safe isolated DEV initialization and writer ownership controls; guarded approval/assignment/reassignment with Admin recovery; pending Stop retry controls; and exact report snapshot handling. Legacy read attribution cannot act as proof for new writes, and missing authoritative past assignment intervals cannot be reconstructed from current assignment.

The previous **10765** PDF proof is retained: **six English/Urdu/mixed/wrapped pages visually inspected**, with **4/4 exact logical text and snapshot/filter/total/hash checks**. The proof is bound to source `911b045a68a703f1804423b0562a94cd8e8bb348`. Raw Poppler RTL text output differs for three reports; supported-viewer copy behavior and installed native screen/CSV/PDF parity remain pending. See [the PDF visual review](evidence/azure-10765-pdf-visual-review.md).

The original native-wrapper compiler evidence from **10745** remains a separate checkpoint. It does not establish current physical device, signing, upgrade or new native ERP workflow acceptance. Client screens/workflows have not been accepted through an authenticated before/after baseline.

## Package and ERP status

| Planning category | Count | Packages |
|---|---:|---|
| Full acceptance Completed | **0/16** | None |
| DEV checkpoints ready, acceptance pending | **8** | W02, W03, W04, W06, W08, W09, W13, W14 |
| Currently Working | **7** | W05, W07, W10, W11, W12, W15, W16 |
| Baseline verification pending | **1** | W01 |
| Remaining full acceptance | **16** | W01–W16 |

These planning categories do not rewrite existing ERP dates/statuses. The original acceptance register is unchanged: **T01–T28 pending, 0/28 installed acceptance passes, 0/20 accepted audit areas, G1–G6 pending**.

The coordinator updated each current Working task with the 10777 progress note and read back its status and note. Latest W01 status/note are retained from the verified 10775 checkpoint. Assignments, descriptions, dates, collaborators and history were preserved.

| Package/task | Readback status | Verified progress note |
|---|---|---|
| W01 / [TASK-2026-06500](https://erp.abit.ai/desk/task/TASK-2026-06500) | Pending Review | `25ub0o1djj` |
| W05 / [TASK-2026-06503](https://erp.abit.ai/desk/task/TASK-2026-06503) | Working | `9et5tfo2o5` |
| W07 / [TASK-2026-06504](https://erp.abit.ai/desk/task/TASK-2026-06504) | Working | `9g6qrarvh1` |
| W10 / [TASK-2026-06507](https://erp.abit.ai/desk/task/TASK-2026-06507) | Working | `9gqnmqt2kk` |
| W11 / [TASK-2026-06508](https://erp.abit.ai/desk/task/TASK-2026-06508) | Working | `9horsqoat9` |
| W12 / [TASK-2026-06509](https://erp.abit.ai/desk/task/TASK-2026-06509) | Working | `9i04grlstg` |
| W15 / [TASK-2026-06512](https://erp.abit.ai/desk/task/TASK-2026-06512) | Working | `9ivvasohco` |
| W16 / [TASK-2026-06513](https://erp.abit.ai/desk/task/TASK-2026-06513) | Working | `9l5th56m4i` |

## Required owner actions and remaining acceptance

| Required action | Owner | Affected scope |
|---|---|---|
| Confirm exact permitted DEV Project/Company/canonical User scope and complete authorized owner login. Review effective installed assignment/ToDo/share/comment hooks through the prepared read-only collector before accepting a no-notification native route. Employee absence alone is not the blocker under the reviewed installed optional-Employee schema. | ERP administrator / DEV owner | W02–W07, W10–W12; new native journeys |
| Reconcile actual active frontend, bridge and backend hosting/source/revision and real database engine/schema; complete the authorized Client dashboard, task, ticket, project, account, conversation and attachment baseline. Existing DNS needs no new setup. | Hosting/application owner / Client owner / QA | W01 and Client regression |
| Supply complete historical assignment intervals and exact native outcomes where manual-time or reassignment recovery needs them. The inspected 20-record read scope is not global ownership/history proof. | ERP history / Operations owner | W07, W10–W12, W14 |
| Verify Support-only messaging configuration, signed/trusted ingress and durable consumer ownership using authorized Hafilat references; approve named real recipients/channels before sends. | Messaging/mail owner / test approver | W06, W08, W09, W14, W15 |
| Complete native report/CSV/PDF parity, authorized relay/speech workflows and physical Windows/Android/macOS/PWA/iPhone/iPad signing, upgrade and device journeys. | Platform / device QA / relay owner | W12, W13, W15 |
| For live cutover, complete authoritative writer handoff, active/uncertain time reconciliation, migration/rollback/recovery rehearsals and business review, followed by separate production release approval. | Operations / business reviewer / release approver | W14–W16 |

Safe first-time **isolated DEV** ledger initialization is implemented and tested independently of live cutover. The native scope/login/notification prerequisites still prevent claiming the new ERP write journey. The direct ToDo route is source-viable only; effective installed hooks remain unverified, so no suppression contract or notification gate bypass is claimed. This checkpoint performs no production release, real-recipient test messaging or application Task/assignment/Timesheet test writes and marks no package Completed. The authorized ERP project-progress notes are recorded separately above.
