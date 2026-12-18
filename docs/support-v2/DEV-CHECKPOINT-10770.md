# Support Portal DEV checkpoint — Azure 10770

Project **PROJ-0189**. Validated source **`2da387e57240a76010c7d9b7a61814bd988ba70c`** on `dev/support-v2-w01-20261201`.
[Azure build 10770](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10770), definition 194, succeeded.
[Sanitized machine evidence](CI-10770-evidence.json) contains the exact package/task/acceptance mapping and protected evidence digests.

## Verified stages

| Stage | Observed result | Acceptance boundary |
|---|---|---|
| Azure automated tests | TestRun **1001907: 844/844 Passed**, zero failed/incomplete; all 844 individual results read back against build 10770 | Synthetic and code-level evidence |
| Installed Azure candidate | **9/9 checks**; real Chrome sees the Support portal and login; sealed frontend/source match; mutation/origin/listener/shutdown checks pass | Synthetic installed preview; authenticated workflow remains pending |
| Candidate transfer | Artifact **5975**, exact source above, 692 files / 34,028,024 bytes; download receipt verified | Artifact transfer |
| Actual Linux activation | **READ_ONLY_PREVIEW** activated **2 December 2026, 16:28:29 Asia/Dubai**; loopback health, mutation restrictions and preservation of existing services verified | Actual DEV preview activation; production deployment false |
| Existing Linux Chrome | CDP **9228**, existing viewer connection **2**; Support portal and login visible at 1050 × 605; existing tabs preserved | **Authenticated: false. Native ERP acceptance: false** |

Recorded entry: **`http://127.0.0.1:18189/#support-portal`**, opened inside the existing authorized Linux desktop/viewer.
The recorded review expires **2 December 2026, 19:06:37 Asia/Dubai**. Subsequent availability requires the current runtime receipt; this historical checkpoint is not an evergreen availability claim.

The nine installed checks cover candidate health, exact runtime build/source, sealed frontend content, computed browser login visibility, denied native/message mutations, denied foreign origin, retained authentication route, loopback-only listener and graceful private-store shutdown.

## Package counts

| Current planning category | Count | Packages |
|---|---:|---|
| Full acceptance Completed | **0/16** | None |
| DEV checkpoints ready; acceptance pending | **8** | W02, W03, W04, W06, W08, W09, W13, W14 |
| Currently Working | **7** | W05, W07, W10, W11, W12, W15, W16 |
| Remaining baseline investigation | **1** | W01 |
| Still requiring full acceptance | **16/16** | W01–W16 |

The first four rows form the current planning partition. “DEV checkpoint ready” describes available development evidence; existing ERP statuses and original dates are preserved. W15 remains acceptance execution/tooling, and W16 remains reviewed DEV activation/release preparation.

The [original acceptance register](acceptance-register.json) remains unchanged: **T01–T28 pending, 0/28 installed acceptance passes, 0/20 accepted audit areas, G1–G6 pending**. A visible login and synthetic passes cannot satisfy the authenticated Client, native ERP, messaging or physical-device criteria.

## ERP status evidence

The coordinator verified **Working** status and progress-note readback for:

| Package / ERP task | Verified note reference |
|---|---|
| W05 — [TASK-2026-06503](https://erp.abit.ai/desk/task/TASK-2026-06503) | `t434nbi89l` |
| W07 — [TASK-2026-06504](https://erp.abit.ai/desk/task/TASK-2026-06504) | `v20dlluo64` |
| W10 — [TASK-2026-06507](https://erp.abit.ai/desk/task/TASK-2026-06507) | `v2js7bv7eb` |
| W11 — [TASK-2026-06508](https://erp.abit.ai/desk/task/TASK-2026-06508) | `v4gtvcbmqv` |
| W12 — [TASK-2026-06509](https://erp.abit.ai/desk/task/TASK-2026-06509) | `v4oh3nmb88` |
| W15 — [TASK-2026-06512](https://erp.abit.ai/desk/task/TASK-2026-06512) | `v4utu3nitf` |
| W16 — [TASK-2026-06513](https://erp.abit.ai/desk/task/TASK-2026-06513) | `v552t4056e` |

W01 — [TASK-2026-06500](https://erp.abit.ai/desk/task/TASK-2026-06500) — read **Pending Review** in the coordinator's fresh ERP GET at 12:30 UTC.
Six Working receipts were independently read from the protected ERP checkpoint file; W05 and the fresh W01 result come from the coordinator's verified readbacks. This document performs no ERP mutations. Assignment, descriptions, dates, collaborators and history remain preserved.

## Remaining owner actions and acceptance dependencies

| Required owner/action | Affected packages and acceptance |
|---|---|
| **ERPNext administrator / DEV owner:** resolve the exact permitted canonical User–Project–Company scope in the protected identity report; verify native assignment notification suppression and approved private configuration references. Activate the isolated writer, then execute Create internal task → assignment readback → My Tasks → Start → Stop → exactly one Draft/non-billable native record with exact readback. Follow with approve/assign/reassign and shared time. | W02–W07, W10–W12; particularly T09–T15 and T21–T26. The effective schema allows optional Employee, so absence alone does not justify inventing or requiring a new Employee. |
| **Hosting/application owner, Client owner and QA:** reconcile existing frontend, bridge and backend hosting/revisions/source/local changes and the deployed database engine/schema; obtain the authorized Client baseline and before/after dashboard, tasks, ticket, projects, account, conversation and attachment evidence. | W01, W02, W03, W06, W15; T01–T03, T06–T07, T11. Existing DNS requires no new setup. |
| **ERP history / Operations owner:** provide authoritative past assignment intervals and final native operation outcomes where recovery requires them; reconcile legacy task/application/time ownership. Current assignment and free-text markers cannot prove past ownership. | W07, W10–W12, W14; especially T07, T15, T22, T24, T26. Manual-time and uncertain reassignment evidence remain open. |
| **Messaging/mail owner and authorized approver:** verify Support routing, existing authorized credential references, signed/trusted ingress, sender mapping and durable consumer ownership while preserving Hafilat. Approve named recipients/channels before real sends, then collect delivery/thread/ACK and assignment readback. | W06, W08, W09, W14, W15; T12 and T16–T20. |
| **Device/signing and relay/speech owners:** verify package/upgrade identity, approved signing/distribution and physical device access; exercise Windows, Android, macOS, PWA, native iPhone/iPad workflows. Verify existing relay/speech references and real English/Urdu/Roman-Urdu microphone flows plus installed report/CSV/PDF parity. | W12, W13, W15; T26–T28. Compiler/simulator/PDF fixtures remain development evidence. |
| **Operations, business reviewer and production approver:** rehearse migration/recovery/rollback with exact native totals; agree load, retention and recovery policies; verify live writer handoff only for actual cutover. Approve the concrete accepted production artifact/target/cutover plan afterward. | W14–W16; relevant T07, T15, T22, T25–T26 and G6. Production approval remains pending. |

## Corrections to historical blocker descriptions

The register's original requirements and digests are preserved. Its historical blocker wording is qualified by the newer development evidence:

- **B04:** safe first-time isolated DEV initialization, actual exclusive ownership and shutdown/expiry cleanup are implemented and covered by CI. The original live DevPulse handoff belongs to W14/W16 cutover. Actual isolated native journey acceptance remains pending.
- **B03:** canonical User and permitted Company are mandatory; Employee follows the installed reviewed optional/required metadata. The protected native scope mismatch still needs resolution.
- **B12:** Unicode/Urdu PDF implementation and synthetic visual evidence exist. Installed native report parity, real PDF viewer behavior and voice acceptance remain pending.
- **B11:** the usable Admin recovery source exists. Verification of actual dispatched/rejected native outcomes remains required; dispatch flags and timer fences cannot be reset to manufacture success.

## Evidence scope

The exact validated commit includes isolated runtime lifecycle and the loopback UI fix. Later service-wide native mutation-gate and legacy provenance-adapter work is **excluded** from build 10770 claims until its own CI completes.

Raw runtime configuration, private User/Employee/Company details, business records, credentials, cookies, tokens, process inventories and browser screenshots remain outside this checked-in evidence. The JSON stores protected file basenames and SHA-256 digests so authorized reviewers can reconcile the originals without publishing their contents.

**No package completion, authenticated Client baseline, native ERP acceptance, production release or real-recipient test-message result is recorded by this checkpoint.**
