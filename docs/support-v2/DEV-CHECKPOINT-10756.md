# Support Portal DEV checkpoint — Azure 10756

Project **PROJ-0189**; specification v2.0; operator evidence captured **2 December 2026**.

## Result and acceptance boundary

Validated application commit: [`6cb80b169ad4b668ff6923edfb8203492b4d460f`](https://github.com/ABiT-Consulting/abitcons_website/commit/6cb80b169ad4b668ff6923edfb8203492b4d460f), branch `dev/support-v2-w01-20261201`. [Azure194 build10756](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10756) succeeded. Native Azure TestRun1001850 readback verifies **731/731 Passed**, zero failed/skipped. Frontend, full Staff PWA and candidate packaging succeeded.

**Fully accepted: 0/16. DEV checkpoints: 15 (W02–W16). Currently Working: 0. Remaining source/baseline investigation: W01.** W15 is QA tooling and synthetic regression preparation; W16 is candidate/release preparation. Native installation, ERP workflow, recipient, device and original T01–T28/G1–G6 acceptance remain open. No production deployment or real-recipient test message occurred.

## Newly verified integrated work

| Package | Implemented checkpoint | Relevant verified evidence |
| --- | --- | --- |
| W07 | Same ERP Task approve/assign/reassign; immutable concurrent request handling; exact native assignment readback before success/notification; pre-removal timer freeze | 35 assignment cases; combined single/shared reassignment cases |
| W10 | Pinned DevPulse ledger/writer reuse, single/Independent sessions, immutable save/reconcile and fresh permission/assignment checks | 46 timer cases; delayed Stop after another300s retains original60s |
| W11 | Shared/manual/Independent integration, fixed allocation, preserved historical attribution; same-session cutoff proof | 35 multi-time cases; native-shaped Shared→Reassign→300s delayed Stop preserves120s/60+60, one Draft save and zero Task creation |
| W12 | Native-shaped own/Admin totals, exact snapshot CSV/PDF, reviewed text commands, existing relay adapter and DevPulse offline English/Urdu segmented voice fallback | 20 speech service/UI cases; report/command/integration cases in full731 suite |
| W13 | Staff-only install controls, isolated PWA bundle/configuration and preserved Client renderer | Full PWA artifact5955; native Windows/macOS/Android/iPhone+iPad simulator build10745 reused, with native source unchanged |
| W15 | Approved T01–T28/SP01–SP20/G1–G6 machine evidence gate and regression register | 18 evidence-gate cases; no fake native/device acceptance admitted; actual acceptance records0/28 |
| W16 | Immutable matching backend/frontend/PWA candidate and actionable migration/cutover/recovery/handover runbook | 14 packager cases; published candidate5956 and storage/selected-file verification |

W02–W06 role/isolation/application/task/intake implementations are connected to the same service routes and included in the full integration suite. W08/W09 WhatsApp/email handlers feed the same protected assignment service and verify confirmation eligibility. Hafilat's application and existing consumers were not changed. These statements concern candidate code and synthetic native-shaped fixtures; no simulated adapter is described as installed ERP success.

## Verified build-dependency hardening

Azure10755 audited the original root lock and generated a reviewed compatible candidate using exact Vite6.4.6. The original report had6 affected packages (5high,1moderate); the proposal and final published Azure10756 npm audit both report0. Root package/lock hashes match the reviewed Azure proposal. A mandatory current audit gate now precedes full validation. No local audit/install/test/build ran.

The dependency change was validated with731/731 tests and fresh frontend/PWA/candidate builds. Windows/macOS/Android/iOS native sources and their existing10745 compiler evidence were reused. Zero root npm findings is not full native/platform/system security acceptance. See [dependency audit](W15-dependency-audit-10755.json) and [primary-source review](W15-build-dependency-review.md).

Published JavaScript bytes are identical to10750. The entire37-byte main CSS reduction consists of24 media-query whitespace changes; no selector/declaration/value change was found in the complete static token diff. [CSS comparison](CI-10750-10756-css-comparison.json) is not authenticated visual acceptance.

## Published artifact identity

`support-dev-candidate`, Azure artifact5956: **672 content files / 674 total published items / 30,822,010 bytes**. Complete storage paths/sizes and SHA256SUMS reconcile. Thirty-four selected published files were downloaded and independently rehashed, including critical backend modules, frontend HTML/JS/CSS, the seven PWA files and disabled configurations. Selected source files also match exact Git blobs. Other static-file hashes rely on the published CI manifest, with their paths/sizes checked against Azure storage.

- Manifest SHA256: `b683cfbdb7f2eee767c99b5533051c9552a1f7e5607c914415454b529f46bd72`.
- Content digest: `3231b51f0e8f3c0e1382425bb0e55609d8642b4faee13783227be854e96427f8`.
- Separate PWA artifact5955 has the same embedded build evidence.
- All platform configurations are DEV, `reviewed:false`, with empty origin. They are not installed, signed release packages or accepted devices.

[Detailed CI/artifact evidence](CI-10756-evidence.json), [ERP receipts](ERP-CI10756-readback.json), [acceptance register](acceptance-register.json), and [release runbook](W16-release-runbook.md) preserve the exact evidence.

## Client preservation

The Client dashboard rendering function remains byte-identical to original checkpointb434c039 (4050bytes, SHA25619b586278331970217c598ca03b38497cb13d408ae96527684e60c6b84919e16). `index.html`, `src/style.css` and `src/support-dashboard-ui.css` are also unchanged. [Source comparison](CI-10756-client-source-preservation.json) is not authenticated workflow acceptance.

Read-only existing Linux Chrome/CDP9228 observation at **13:44 Dubai /09:44UTC** still found Cloudflare `/login` with Continue with SSO and the Support login password field. No credentials/storage/business rows were read and no navigation/submission/restart occurred.

## Consolidated next actions

| Owner / input | Exact required action | Scope unlocked |
| --- | --- | --- |
| Existing Client/Cloudflare owners | Use [existing Guacamole connection2](https://abit-dev-linux.abitscloud.com/#/client/MgBjAHBvc3RncmVzcWw), authorized operator `abitdev`. In existing Cloudflare tab choose Continue with SSO. In existing [Support tab](https://support.abit.ai/#support-portal), Client owner enters `umar / umer.sadiq@cht.com` credentials for CHT. Password/OTP only in browser. | W01 authenticated baseline and authoritative routing readback |
| Hosting/backend owners | For `support.abit.ai` frontend/bridge and `abitask.abit.ai` backend separately provide active host/platform/site binding, process/service, deployed/source path and revision/local-change hashes, effective bridge target, non-secret database engine/catalog/schema metadata. Use existing approved owner route/collector; no new DNS setup or Linux/SQLite assumption. | W01 source/schema; exact native adapter/deployment target |
| DEV/ERP owner | Name the existing approved DEV HTTPS origin/service/state paths, exact native Project/Company/User/active Employee and reviewed assignment contract proving notification behavior. Ruman's active Employee mapping was absent; PROJ-0189 tracking fields did not identify a DEV write scope. | W02–W07 installed workflow and Client regression; native timer attribution |
| DevPulse/time owner | Provide existing ledger path/identity and reviewed sole-writer handoff/fence receipt, native schema and historical-assignment adapter. Preserve original running writer; do not start a parallel writer. | W10/W11 native Start→Stop→ERP, manual history, W14 rehearsal |
| Messaging/relay owners | Bind Support-specific authorized WABA/phone/templates and email mailbox/folder/ingress/consumer references. Supply existing runtime-readable relay reference/Support context and reviewed speech configuration/model access. | W08/W09 actual transport, W12 voice/text→native ERP |
| Device/QA/release owners | Supply approved origin/package continuity/signing/distribution/device matrix; execute installed T01–T28, recovery and sign-offs. Approve named real-recipient tests separately; production approval follows exact accepted artifact/target/cutover plan. | W13–W16 full acceptance and release |

## Explicit remaining implementation and operational gaps

A native rejection after a recorded reassignment dispatch intentionally retains PENDING and the original timer fence. Existing safe forward recovery is reviewed native completion of the original desired assignment followed by the original Admin's exact readback. There is no automatic cancellation/restore-original-ToDo path. Do not reset dispatch flags or delete fences; any such operation needs an authoritative native outcome contract. See [W07 recovery detail](W07-assignment-workflow.md#native-rejection-after-a-frozen-handoff--remaining-recovery-gap).

Manual time without a reviewed historical assignment source stays PENDING_VALIDATION; it is not accepted ERP time. Uncertain external assignment removal retains elapsed intent for review and performs no speculative time POST.

The existing relay token reference is not readable by the current authorized runtime identity. No alternate credentials or permissions were used. Extended Unicode PDF/font rendering remains unsupported; UTF-8 CSV works at the candidate level. Real English/Urdu microphone/device and command-to-ERP acceptance is outstanding.

Temporary viewer cleanup remains the existing operator checkpoint (2December2026 23:00Dubai /19:00UTC); use only its existing cleanup arrangement. Preserve Chrome/profile/cookies and other sessions.

## Verified ERP checkpoints

All following task status/comment readbacks succeeded, preserving Ruman, existing collaborators, descriptions and dates. Initial network-uncertain note responses were reconciled by unique checkpoint keys; no unresolved ERP update remains.

| Package | ERP task | Status | Progress comment | Readback |
| --- | --- | --- | --- | --- |
| W01 | [TASK-2026-06500](https://erp.abit.ai/desk/task/TASK-2026-06500) | Pending Review | `c4ptq4tbsm` | Verified |
| W02 | [TASK-2026-04651](https://erp.abit.ai/desk/task/TASK-2026-04651) | Pending Review | `7g2c8dpprt` | Verified |
| W03 | [TASK-2026-06501](https://erp.abit.ai/desk/task/TASK-2026-06501) | Pending Review | `7m2e6tee28` | Verified |
| W04 | [TASK-2026-06502](https://erp.abit.ai/desk/task/TASK-2026-06502) | Pending Review | `7nt40vne8e` | Verified |
| W05 | [TASK-2026-06503](https://erp.abit.ai/desk/task/TASK-2026-06503) | Pending Review | `7pedrqeuib` | Verified |
| W06 | [TASK-2026-04668](https://erp.abit.ai/desk/task/TASK-2026-04668) | Overdue (current) | `odfa266dmr` | Verified |
| W07 | [TASK-2026-06504](https://erp.abit.ai/desk/task/TASK-2026-06504) | Pending Review | `b2p5ng7pvv` | Verified |
| W08 | [TASK-2026-06505](https://erp.abit.ai/desk/task/TASK-2026-06505) | Pending Review | `7qintbh96d` | Verified |
| W09 | [TASK-2026-06506](https://erp.abit.ai/desk/task/TASK-2026-06506) | Pending Review | `7rf7f9q3eq` | Verified |
| W10 | [TASK-2026-06507](https://erp.abit.ai/desk/task/TASK-2026-06507) | Pending Review | `b4vvoc14cp` | Verified |
| W11 | [TASK-2026-06508](https://erp.abit.ai/desk/task/TASK-2026-06508) | Pending Review | `5d5g024bem` | Verified |
| W12 | [TASK-2026-06509](https://erp.abit.ai/desk/task/TASK-2026-06509) | Pending Review | `b56tqad3es` | Verified |
| W13 | [TASK-2026-06510](https://erp.abit.ai/desk/task/TASK-2026-06510) | Pending Review | `m1s6b3ecuv` | Verified |
| W14 | [TASK-2026-06511](https://erp.abit.ai/desk/task/TASK-2026-06511) | Pending Review | `7tlef9e09t` | Verified |
| W15 | [TASK-2026-06512](https://erp.abit.ai/desk/task/TASK-2026-06512) | Pending Review | `lmgu2g3m45` | Verified |
| W16 | [TASK-2026-06513](https://erp.abit.ai/desk/task/TASK-2026-06513) | Pending Review | `m2f59c3qg2` | Verified |

Review remains in [draft PR19](https://github.com/ABiT-Consulting/abitcons_website/pull/19), based on the original Support feature branch. No merge or release approval is implied.

Final ERP refresh:15 tasks read Pending Review and W06 reads Overdue. Its original expected end date30October2026 was preserved; the earlier Pending Review receipt remains historical evidence. DEV checkpoint counts are unchanged and no task is reported fully Completed.
