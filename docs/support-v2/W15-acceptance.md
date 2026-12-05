# W15 — acceptance register and evidence gates

ERP package: [TASK-2026-06512](https://erp.abit.ai/app/task/TASK-2026-06512). Accountable implementer remains Syed Ruman Ahmad, `rumanahmadpk123@gmail.com`. This artifact neither changes assignment/history nor writes an ERP status.

## Current evidence and counts

The register preserves the approved existing planning register's exact T01–T28 wording, all W01–W16 dependencies/task IDs and all 20 SP audit areas from the specification. The original specification SHA-256 is `3c5e9576615af661d747b6059844e35619726f5d6e93e8c810aebbfb3fc310ae`; the acceptance and completion definitions are on pages 38–40, SP-01–SP-20 on pages 5–6, and release gates/decisions on page 36.

The coordinator's verified checkpoint at 08:56 UTC / 12:56 Asia/Dubai on 2 December 2026 is:

| Classification | Count | Packages |
| --- | --- | --- |
| Total | 16 | W01–W16 |
| Full acceptance Completed | 0/16 | None |
| DEV checkpoints ready, acceptance pending | 11 | W02–W11, W14 |
| Currently Working | 4 | W12, W13, W15, W16 |
| Remaining investigation package | 1 | W01, Pending Review with source/schema/Client baseline blockers |
| Installed acceptance tests passed | 0/28 | Native/device/source/message evidence is pending |
| Audit areas accepted | 0/20 | SP-01–SP-20 remain acceptance pending |

This is a dated checkpoint, not an automatically current ERP status mirror. Each later ERP update must still be read back.

Verified supporting evidence is recorded without upgrading it to installed acceptance:

| Evidence | Verified scope | Limit |
| --- | --- | --- |
| Commit `b434c039a8370ee84b30469ef15da805610b8bea`, build 10603, 33/33 | Existing W01 candidate checkpoint reused | Does not identify the actual deployed source/schema or prove Client workflow acceptance |
| Commit `2def28ed00a7c600c5c3556ce8d281bb88e5bbb8`, build 10741, test run 1001835, 540/540 | Last verified combined synthetic candidate suite | Does not establish deployment, native DEV assignment/time, actual message delivery or physical devices |
| Commit `8c94d18e32364a63bd5dc246ceca1796303370ac`, build 10745, 28/28 | W14 migration and W13 platform policy cases; Windows/macOS/Android/native Swift iOS simulator compiler artifacts read back | Runtime configuration remains disabled; simulator/compiler artifacts do not pass T27/T28 |

The source inventory compares each mapped test file against the verified commit. Unchanged test sources retain their existing CI evidence. Changed/new files remain explicitly pending the next relevant Azure run; the register does not assign all 540 passes to a subsequently modified file. W15's new validator tests are not included in the older results above.

## Files and machine-checkable contract

- `docs/support-v2/acceptance-register.json`: criteria, packages, SP areas, gates, exact task links, source-to-test mapping, dated CI/ERP checkpoint and consolidated owner actions. `acceptanceRecords` is empty because no installed acceptance pass is being claimed.
- `scripts/support-acceptance-gates.mjs`: validates the pinned criterion/policy/package mapping and evaluates observed acceptance records. It performs no ERP write, browser action, deployment, native business operation or send.
- `tests/support-acceptance-gates.test.mjs`: 18 focused synthetic validator cases. These exercise the acceptance-record schema only; their input objects are not real installed evidence and are never inserted into the real register.

The gate distinguishes these stages: source present, synthetic CI passed, native compiler/package artifact produced, runtime deployed, native workflow verified, provider delivery observed, physical-device acceptance and full acceptance. A build, source file, test fixture, HTTP health response or login page cannot substitute for the later stages.

The pinned hashes reject accidental changes to T wording, required evidence, W dependencies/task IDs or SP/gate mapping. Product roles remain Client, Assignee and Admin, with Admin including Assignee; reviewer/host-operator responsibilities do not introduce a Team Lead product role.

## Acceptance-record requirements

A record must identify the exact criterion and scenario set, source commit, approved target/origin/ERP site/DEV project scope, actual actor and relevant subject identities, timestamps, expected and actual observations, artifact hashes and a reviewer-bound record digest.

Artifacts must be observed, non-synthetic and bound to the same target, source commit, scope and actor. Each artifact has a stable provider/evidence URI and SHA-256. Credential-bearing URLs, passwords, OTPs, authorization headers, cookies, API secrets and private keys are rejected. The report outputs result IDs and missing-proof reasons, not the contents of native business records.

A record's runtime evidence must identify the observed deployed artifact and schema. T01 separately requires the actual active hosting platform/binding, service/process and path, bridge revision/destination, backend revision/source path, local-change digest and database engine/schema. It accepts verified Windows/IIS or another real platform/engine; it does not infer Linux or SQLite. An authorized named host operator may supply read-only T01 evidence without being invented as a fourth product role.

For Client regression, T02 requires each of dashboard, tasks, new-ticket, projects and account at both mobile and desktop widths before and after. The existing CHT Client-owner/company context is retained. Ticket, reply and attachment journeys are separately required scenarios; a screenshot alone cannot prove those workflows. Before-baseline artifacts bind to the verified original source/origin, while after artifacts bind to the designated DEV comparison scope.

Native assignment proof must match the exact Task, canonical assignee and Open ToDo, or an exact complete no-mutation denial result. Native time proof includes owner/Employee/Company, immutable application attribution, Task/Project/activity, UTC intervals, integer seconds, reviewed native timezone/precision, Draft status and non-billable values. Expected and actual normalized readbacks must agree; a successful POST or rounded hour field is insufficient.

Additional gates enforce:

| Area | Required evidence beyond source/tests |
| --- | --- |
| Admin inheritance | One actual account performs Admin and personal Assignee work; self-assignment/time and post-revocation Assignee behavior are read back |
| Assignment collision | Two distinct current Admins, two channels, one native winner and the current state returned to the loser |
| Complete catalogs/reports | All native pages, bound identity, no duplicate rows, and verified exact counts |
| WhatsApp/email | Scoped prior real-recipient approval, actual delivered provider receipts, correct same-channel/threaded ACK and assignee notices; ACCEPTED alone is not DELIVERED |
| All-Admin alerts | Complete current authorized roster, one exact event/recipient/channel delivery, no static-list exclusion or duplicate receipts |
| Shared time | Exact native 14,400-second 7,200+7,200 and 3,601-second 1,201+1,200+1,200 readbacks tied to frozen same-company selection |
| Historical manual time | Complete reviewed past membership source and interval coverage, 31-day/720-minute policy, local and all-native-page overlap evidence; a current ToDo is insufficient |
| Timer recovery/cutover | Two distinct physical devices where required, exact save intent/native proof, one observed writer, old-writer fence and accepted-write rollback reconciliation |
| Reports/voice | Complete native totals, Dubai date boundaries, matching normalized report hashes in CSV/PDF and existing authorized relay/manual parity |
| Native platforms | Actual physical-device install/sign-in/workflow/permissions/recovery/upgrade evidence, exact package/signature binding and approved native iPhone/iPad distribution/background-resume proof |

PWA output cannot pass native iPhone/iPad acceptance. iOS simulator compilation cannot pass a physical-device check. Windows/macOS/Android builds with disabled runtime configuration remain compiler evidence until their actual hosted workflow, signature/identity and device journeys are verified.

The gate is an evidence eligibility check, not a cryptographic source authenticator or a permission grant. Artifact hashes and reviewer-bound digests prevent accidental substitution within a reviewed record. The named reviewer still has to retrieve/check actual artifacts and authoritative readbacks; asserting `observed:true` in an untrusted JSON file does not establish reality.

## Use without performing an action

Read the current register and evaluate its retained evidence:

```bash
node scripts/support-acceptance-gates.mjs docs/support-v2/acceptance-register.json
```

Evaluate additional reviewed records from a private evidence bundle:

```bash
node scripts/support-acceptance-gates.mjs \
  docs/support-v2/acceptance-register.json \
  /absolute/private/observed-acceptance-evidence.json
```

The bundle supplies `records` and, when actually authorized and performed, `productionReleaseEvidence`. A later failed record supersedes an earlier pass for the same criterion. Duplicate evidence IDs, unknown tests or altered mandatory scope fail closed. Exit code 0 means all registered acceptance and release evidence satisfies the gate; 2 means acceptance remains open; 1 means the input/register is invalid. This command must run in the authorized Azure test/validation route where workspace rules require it; no local run is claimed here.

The program returns proposed acceptance classifications and `erpStatusUpdated:false`. The coordinator must still update the actual ERP Task only when its entire scope is accepted, read back the result, preserve Ruman's assignment/history and report the commit/tests/native acceptance separately.

## Consolidated remaining owner actions

The register's B01–B10 entries preserve the exact actionable prerequisites. They are not new requests for routine DEV permission.

1. **Hosting/application owner:** supply read-only authoritative active binding/origin, running service/path/revision, effective bridge destination and non-secret database/schema identity for `support.abit.ai` and `abitask.abit.ai`. Existing authorized host routes are used; no new DNS setup is required.
2. **Client owner/QA:** verify the existing Linux Chrome CDP 9228 / Guacamole connection 2 Client session for `umar / umer.sadiq@cht.com — CHT`, then capture the approved baseline and later DEV comparison. Any password/OTP is entered only in the browser. Submitted regression records must use the designated DEV scope.
3. **DEV/ERP owner:** identify the exact reviewed DEV backend origin/revision, approved Project/Company/Employee scope, assignment notification-suppression contract, installed permissions/readbacks and reviewed legacy/application mapping. Missing native configuration remains an explicit unavailable state.
4. **DevPulse/Operations owner:** supply the existing ledger and writer identity, approved owner route/fence receipt and active-session drain/transfer/native reconciliation. No second writer or copied ledger substitutes for that handoff.
5. **ERP history owner:** expose the reviewed historical assignment interval source needed by manual time. Shared/independent authorized work continues while manual history is unavailable; queued manual intent remains preserved.
6. **Messaging/mail owner:** provide existing Hafilat Support routing, credential references, templates, webhook verification, trusted email/thread and cursor ownership. Keep Hafilat code/consumers intact. The authorized approver must identify permitted real test recipients/channels before actual sends.
7. **Device release owner:** confirm Support package IDs/upgrade continuity, signing-reference owners, Apple Team/bundle/provisioning/distribution and the physical device matrix. Existing disabled compiler artifacts do not settle these decisions.
8. **Operations/business/ERP reviewers:** record D06 load/retention/RPO/RTO/exception ownership and D07 overlap/amendment handling, then complete installed migration/failure/rollback and exact native totals. After all acceptance, approve the concrete production artifact/target/cutover plan before release.

The production release gate additionally requires all mandatory acceptance, verified rollback, business/ERP/Operations/QA sign-offs, no unresolved critical defects, explicit commit/artifact/target approval and observed deployment/readback plus post-release Client regression. Production authorization and a deployment are separate evidence. No empty-test-list shortcut completes W16.

## Remaining W15 acceptance

The register and validator are a DEV QA checkpoint. W15 remains Working until T01–T28 actually pass with the required observed evidence, all SP target areas close and relevant failure/load/device checks are completed. The source, native ERP, Client, messaging, writer handoff and physical-device gaps above remain open. This package has not sent messages, deployed software, changed origin/DNS configuration or marked an incomplete ERP task Completed.
