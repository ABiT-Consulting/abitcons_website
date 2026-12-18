# Support Portal — production release checkpoint

Date: 3 December 2026, Asia/Dubai

## Current live Staff UI fix — verified 3 December, 17:38 Dubai

**The live Support Portal now serves build 10880, source `697037245d43ef13103c5a10beff48336698fb52`, release `support-prod-20261203-69703724`.** This supersedes the initial build10868 runtime recorded below. The owner's screenshot defects were corrected and the new public JavaScript/CSS were independently verified.

### Diagnosed and corrected

- New Staff components used form/card/table classes without their corresponding styles. The release adds Staff-scoped cards, grouped forms, spacing, readable controls, keyboard focus and responsive layouts. Final mobile form/filter grids use one column. Existing Client renderer, shared Client CSS and index source remain unchanged.
- A fresh assignment catalog with individual unavailable references previously blocked every otherwise valid row and promoted the warning to a global red banner. Fresh partial results now retain valid task actions, with unavailable references reported locally on My Tasks. Authentication, pagination, stale-data, Project/Company and per-action checks remain enforced.
- Native read-only evidence for Kamran contained142 active Task references:113 readable/available Tasks and33 readable Projects, with29 unavailable Task references and1 unavailable Project reference. Prior direct reads returned403 for the unavailable references. The retained evidence does not establish the response subtype, deletion, or a specific native permission cause. No Task/ToDo was deleted, reassigned or granted broader access.
- Reports and other unavailable Staff features now present accurate availability and usable navigation instead of a broken disabled form. Production remains `EXTERNAL_DEVPULSE_EXISTING`: time tracking/reports continue in existing DevPulse. Integrated Support reports, timer acceptance, messaging automation and full consolidation are not claimed complete by this UI fix.

### Exact verification

| Evidence | Result |
| --- | --- |
| [Azure candidate10880](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10880) | Succeeded; TestRun1002539;946/946 passed, zero failures/errors/skips |
| Candidate artifact6060 | Content digest `86f7c746c86d990949d948c59e1598cbcd8d0aad440b54a901f254b993062372`;3,476 files sealed/verified |
| Visual artifact6061 |18 actual renderer captures:9 screens at1440px/390px; every capture visually inspected; mobile column, overlap, size and focus checks passed |
| Native catalog provenance | Original read-only proof rebound to69703724 by exact unchanged backend hashes;113 valid Tasks;29 Task and1 Project reference unavailable |
| Independent public verification,17:38:28 Dubai | Exact new health identity, new JS/CSS hashes, no-store HTML,2 retained cached Client assets, signed-out API401 and DevPulse200 |
| Runtime preservation | Both Support services active/running/enabled as mcpdev; existing database/session identities and DevPulse/relay/desktop service identities retained |

Visual captures use clearly identified synthetic component data. They do not establish authenticated Client/Assignee UI or native create/assignment/time-write acceptance. Full package acceptance remains open.

### Deployment history and recovery

[Azure upgrade10881](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10881) **remains Failed** at its early final public check: HTTP502 after successful backend upgrade, state preservation and transport start. The first recorded unchanged public fetch returned the exact release with200 at17:35:54 Dubai; the independent public asset/auth/service proof passed at17:38:28. The precise initial502 cause remains undetermined. No installer rerun, corrective service restart, rollback, reseed or database restoration was performed. The failed job and original receipt remain intact.

The current configuration is `support-production-runtime-69703724.json`, SHA256 `12b04b571e0c8ea4436b92a3043097448541ceb7db43be1900335a646a3496be`. Runtime/state IDs, approved Client/native scopes and zero Support time writers are unchanged. The prior configuration/unit are retained; recovery uses the supported prior-unit restore path with native outcome reconciliation, never a database rewind. Original isolated rehearsal10864 is reused with explicit unchanged-installer/source-delta review; no new production or existing-unit rollback rehearsal is claimed.

### ERP progress readback,17:40 Dubai

| Package / task | Progress note | Verified state |
| --- | --- | --- |
| W05 / TASK-2026-06503 | `re70hgnccj` | Working; task-list/UI fix recorded |
| W12 / TASK-2026-06509 | `refkl3us6v` | Working; Reports UI correction and external-mode boundary recorded |
| W16 / TASK-2026-06513 | `renhj17gqv` | Working; exact live upgrade and failed-job reconciliation recorded |

All three comments were read back. Ruman's native assignment, Task descriptions/dates, existing shares and prior history were preserved. This checkpoint created three progress comments and changed no Task status, assignment, share or time record. No full-scope package was marked Completed.

### Private evidence identities

| Record | SHA256 |
| --- | --- |
| final-validation-10880.json | `5e318eb4731b10cd40d65bae4cb5a1f9cf3ceeea366791d18fdca62de60156bc` |
| support-staff-hotfix-public-20261203.json | `7e3acd624673ea84f5d6fe42dbaa5b7f81845cc5e96f82f0940f03f59a22cbaf` |
| support-staff-hotfix-reconciliation-20261203.json | `d969afbaba57aff60b21b60666605de35688dab443c9eedab80212ac44db56ec` |
| production-upgrade-69703724.json — original failed final check | `54647263c6fd7d6476be627263f64baf399f4e856fbe94f76a61d13a8d770578` |
| support-kamran-catalog-fixed-native-readback-20261203.json | `09757f78f828f7340a3790125a3eb38c3df242e8a4754f44c1c97f036950baaa` |
| support-kamran-catalog-provenance-69703724-20261203.json | `ab443cf677dac142c251ad988bb055c10efd99becba8a56de0de98282c0e49cd` |
| support-hotfix-erp-note-readback-69703724-20261203.json | `289e349a02751d289d680b34c4549fb3c86df5bbd413a7985500457bbc3a98e7` |

All CI/deployment observers are terminal; automatic retries/actuation are disabled. The initial-release history below remains preserved.

---

## Initial technical release — verified 3 December, 16:23 Dubai

**The initial owner-authorized limited release was verified at https://support.abit.ai. Independent public verification at 16:23:36 Dubai (12:23:36 UTC) matched build 10868, source `01a87bd5947b0baff37a9ac747d88be197ee4c97` and release `support-prod-20261203-01a87bd5`. Full DevPulse consolidation and original T01–T28 acceptance remain open.**

The public verification passed eight checks: exact backend identity, both new published assets, fresh HTML with `Cache-Control: no-store`, both retained cached Client assets, signed-out API rejection (401), and existing DevPulse availability (200). A separate service readback at 16:25 Dubai verified both Linux services active/running, enabled and running as `mcpdev`.

**Azure activation build 10877 remains Failed.** Its original receipt verified backend identity, the application seed and transport before its final public-verification failure. The later independent public proof establishes the live technical release; it does not rewrite that pipeline history or establish signed-in business acceptance. The read-only reconciliation completed at 16:28:44 Dubai and recorded `LIVE_VERIFIED_AFTER_FINAL_PUBLIC_PROBE_FAILURE`. The historical public-probe exception remains undetermined because its underlying HTTP/network error was not retained; a later identical Node fetch returned 200 with unchanged headers/proxy. That later result does not reconstruct the earlier failure.

### Scope authorized for the first release

| Area | First-release behavior | Boundary |
| --- | --- | --- |
| Roles and screens | Existing Client screen retained. Admin includes Assignee functions; ordinary Assignee receives no Admin rights. No Team Lead product role. | Preserve native permissions and existing human identities; no service/AI enrollment. Authenticated Client and ordinary Assignee acceptance remain pending. |
| My Tasks and internal work | Personal assigned task list, Staff/Admin workspace, **Create Only**, internal/client isolation and initial assignment to an approved existing user. | No new Support Start/Stop or reassignment. |
| Applications | Two neutral **General Work / OTHER** defaults, one per existing Company, mapped to its reviewed Projects. | Existing DevPulse application inventory/history is not claimed migrated. Existing task/time attribution remains unchanged. |
| Initial assignment | Reviewed native assignment contract and native readback before confirmation. | `ASSIGN_REMOVE` is excluded; no bypass of an existing owner's running clock. |
| Time tracking | Link to **https://devpulse.abit.ai/timelog**. | `EXTERNAL_DEVPULSE_EXISTING`; existing apps/services/clocks preserved. Support owns **zero time writers** and does not open the DevPulse ledger. |
| Notifications | Preserve native ERP notification/governance behavior under `PRESERVE_NATIVE_DEFAULTS`. | New Support WhatsApp/email workers and reply-to-assign automation are **off**; no recipient test send is claimed. |
| Platforms | Existing DevPulse application access continues. | New Windows/Android/macOS/PWA/native iPhone/iPad signing, distribution and physical-device acceptance remain pending. |

Reviewed inventory: **10 Clients, 187 legacy Client Tasks, five human Admins, 192 active Company-mapped Projects, two Companies**. The sealed preparation requires fresh native comparison and exact reviewed visibility before activation. Scope differences require review; they never silently enlarge visibility or permissions.

### Exact validation evidence

Application validation bound to the live release:

- Source `01a87bd5947b0baff37a9ac747d88be197ee4c97`.
- [Azure build 10868](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10868), Test Run **1002529**, **933/933 passed**, zero failed/errors/skipped.
- Artifact **6046**; content digest `608163a6a5e5900575f69f2599b1dfab7fd11d966bbedc775135a3ecd3c315ee`.
- Manifest SHA-256 `283d5a2de4db21d9c722eb5dc242c86346d2b54807f6c4fae950b85e688714a9`.
- Private `final-validation-10868.json` SHA-256 `a659329722192d47b5d524bafe4c578cb220f60d2348ed1a3d01d235b657e348`.
- Native systemd parser results **100000/100001/100002** passed for the corrected generated unit and rejection of both formerly quoted scalar paths, including an ignored EnvironmentFile warning with exit zero.
- Client compatibility results **100224/100225/100223** passed: original cached ticket/private-attachment payload, explicit invalid/null request-ID rejection, and supplied valid-ID replay respectively.

[Actual isolated rehearsal 10864](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10864) completed install, application start, exact health, outside-network denial, clean stop, new-unit removal and state preservation. It exercised **build 10863 / `d09badd7` / artifact 6039**, with synthetic dependencies and zero native writes. Result SHA-256: `ab0434298e0dfb3b117bdfec991150bf2af82f2ff0a4af189d7070b2c8cf271d`.

Final build 10868 reuses that evidence with an explicit exact-change review. **2,847 critical files in each artifact were rehashed; 2,846 are identical.** The sole difference is the reviewed `server/erp-support.js` crypto import and missing-request-ID compatibility branch. Installer, bootstrap, production runtime, dependencies, strict intake validation and application-seed module are unchanged. The actual new Azure run covers the changed boundary. The proof `support-rehearsal-10864-final-10868-delta-binding-20261203.json` has SHA-256 `f028f5c826f835df556ebe6426b39a0db34fac08ef393ecc4cd9631ce4f89504`. **A second rehearsal on source `01a87bd5` is not claimed.**

Earlier rehearsal 10854 found the invalid quoted WorkingDirectory; `fd8ecf6b` corrected it. Rehearsal 10860 found the ignored quoted EnvironmentFile; `d09badd7` corrected it and added warning-sensitive native parser validation. Those incomplete attempts remain historical evidence, not successful rollback proofs. Sealed artifacts are never edited.

### Preservation and release classification

Client source/API parity, reviewed tenant visibility and both retained original hashed public assets support the owner's limited technical release. New HTML already uses `Cache-Control: no-store`; the original cached JavaScript and CSS remain available. The original JavaScript omits `requestId` on ticket creation. The final backend allocates one server UUID only when that field is absent, while supplied valid IDs and explicit invalid/null rejection retain the strict existing intake behavior. Original reply and private-attachment payload shapes are preserved. **A lost-response retry from an old tab cannot guarantee client-driven deduplication until the frontend is refreshed; equal submissions are not collapsed by content.** This compatibility evidence does not establish full W06 acceptance. **Authenticated Client dashboard, tickets, replies, attachments and account/project regression have not been observed.** No fabricated browser session, password reset or API-only reconstruction is presented as signed-in UI acceptance.

Classification: **`OWNER_DIRECTED_LIMITED_TECHNICAL_RELEASE`**. Keep `authenticatedClientUiAccepted=false`, `fullT01T28Accepted=false`, native timer acceptance false and fully accepted work packages at zero until separate evidence closes them.

The existing Cloudflare/Windows front door now uses the dedicated authenticated Support transport to Linux `127.0.0.1:18190`. DNS and the central ChatGPT relay are unchanged. The normal Node ERP connection is verified as `mimran@abitcons.com`; the earlier different Python-client 403 does not describe this application transport.

### Actual cutover and recovery

[Windows capture build 10876](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10876) quiesced only the old Support origin/supervisor and captured the final encrypted two-database snapshot. The old databases remained unchanged, both snapshot integrity checks were valid, and no native writes or DevPulse operations occurred in that capture. The dedicated Windows Support SSH transport was made automatic without restarting its processes or changing its keys/configuration.

[Linux activation build 10877](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10877) installed the exact candidate, verified backend identity, seeded the two defaults through the existing registry API and verified transport. Its original final receipt is preserved as `RECONCILIATION_REQUIRED` / `productionVerified=false`. The independent public proof and subsequent service readback establish that the application and route are live. The original failed build is not relabeled successful.

- Live configuration SHA-256: `2a05391ca1f19ce5b2ba7482cc01ee21f229d52e4539c1c9f7161623523eaad3`.
- Application seed receipt SHA-256: `e303129a5571dfb00627f9edc2c165745cfd3bdf5e67cf3774883dceeeb984c1`.
- `abit-support-backend.service` and `abit-support-transport.service`: active/running, enabled, `mcpdev`; service evidence was read without restarting them.

**Rollback must not rewind databases, replay native task/time writes or automatically restart an old writer.** Reconcile local/native outcomes and Client privacy before restoring the prior route. DevPulse remains the existing time writer throughout; an earlier historical empty-clock observation is not authority to stop it.

### Verified ERP register

ERP readback at **16:24:14 Dubai** recorded the live release on W01 and W16 while keeping both **Working**. Their existing assignments, dates, descriptions and collaborators were preserved. Notes: W01 `ehq4irn1jc`; W16 `eicur29v71`.

| ERP status | Count | Packages |
| --- | ---: | --- |
| Working | 7 | W01, W05, W07, W10, W11, W12, W16 |
| Pending Review | 8 | W02, W03, W04, W08, W09, W13, W14, W15 |
| Overdue | 1 | W06; original deadline retained |
| Completed with full acceptance | **0** | None |
| Total | **16** | W01–W16 |

**This technical release newly completed zero full-scope work packages.** Installed features, source-test passes, public deployment and package-specific business acceptance are separate evidence states.

### Final evidence references

Operational evidence is retained privately in the existing Support logs and corresponding root-sealed evidence files. These records contain no credential values.

| Record | SHA-256 | Meaning |
| --- | --- | --- |
| `public-release-verification-20261203.json` | `1299b1baeacf7a8dcb644e56d0b45b2b51c04979c8ee0ba452dba051d9bbfdfb` | Actual public identity, assets, signed-out protection and DevPulse availability passed |
| `service-release-verification-20261203.json` | `d93e6449069d0b80fb162fd3e2cfad7798be8ce274690df78e9fc975b389a10d` | Both production services active/running/enabled |
| `support-live-erp-readback-20261203.json` | `8e717b2f64c449efb11e3cf358417964f95bd0620421e7e5e31b423c0bb51f27` | W01/W16 progress notes, preservation and all 16 current statuses verified |
| `production-activation-original-10877.json` | `67a35df9652d3551741cba7978ed05caa2cdf8f601a292f039936235282d1a48` | Preserved original activation failure; not altered to claim a successful pipeline |
| `production-release-reconciliation-20261203.json` | `eda4d8b477026c22db44c094fb429945f1d275b7268f339da26759a76bea810d` | Later live verification linked to the unchanged failed-build history; no installer rerun, service restart or native business write |

### Remaining full-scope acceptance

- Authenticated Client and ordinary Assignee/Admin journeys, role/tenant/file/export isolation and unchanged Client UI.
- Actual create → initial assignment → My Tasks readback and native task/comment/file recovery.
- Reassignment with verified clock cutoff; integrated single/manual/shared/independent time, ERP Draft/nonbillable recording and authoritative history.
- WhatsApp/email notifications and reply assignment using reviewed Hafilat references, recipients and sole-consumer ownership.
- Native reports/export/voice, complete DevPulse application/history migration and all signed physical-device journeys.
- Full T01–T28, final migration/rollback/observation, handover and package-specific ERP completion readback.

**The public technical release and ERP progress notes are verified. Authenticated Client/native business journeys, device acceptance and full work-package completion remain unaccepted until their own evidence is recorded.**

---

## Historical investigation record

The earlier sections below are retained as audit history. Their former target uncertainty, Python/Cloudflare-client blocker, test totals, writer-handoff plan and ERP status counts are superseded by the current limited-release scope above and are not current release acceptance.

## Current live target

The active Windows service `cloudflared-abitcons-support` routes `support.abit.ai` to `http://127.0.0.1:8140` on DEV-02. That listener is Node24.15.0, supervised by the existing Scheduled Task `ABIT Support Portal`, using `C:/Code/ABiT-Consulting-Global/abitcons_website/scripts/run_support_server.ps1`.

The source checkout is on `main` at `9ff001664bf05ef93ec1ddae876baf4a7feb2929`, with 277 existing status entries. It has not been reset, overwritten or cleaned.

The exact current public and direct-origin asset identities match:

- JavaScript: `/assets/index-text-ceaacc0f65e4.js`, SHA256 `ceaacc0f65e48781a1be6ade5bab6c081cb4632db5d6dab5d47fe71a361a09ed`.
- CSS: `/assets/index-BZiqXx71.css`, SHA256 `a91aa24554babaf8575df66e22c6e7c6be203d369f6ac0ff98c5b2995b052898`.

The actual `server/index.js` and `server/erp-support.js` match the original candidate checkpoint `b434c039` after CRLF normalization. This resolves the previous candidate/backend identity uncertainty.

The running source uses ERPNext directly at `https://erp.abit.ai`. `abitask.abit.ai` is not the API bridge in this verified backend. Current SQLite metadata was inspected with read-only/query-only access: `data/abitcons.sqlite` contains users/companies/sessions, and `data/support-erp.sqlite` contains ERP Support sessions. Business rows and credentials were not dumped.

The older Azure release17/IIS site on port8085 is not this target and must not receive the release as a substitute.

## Preserved Client frontend

The verified live source and historical bundle-patching script identify three text/encoding corrections, existing Support favicon links, and a host-restricted ABIT Care branding script. These exact changes are carried into the existing Linux candidate, preserving its Staff/Admin/Messaging additions. No Client workflow redesign is included.

The current branding JavaScript and favicon are copied byte-for-byte from the verified live assets. The branding script is restricted to the two existing Support hostnames and changes the header/title/signed-out illustration.

## Source validation corrections

Azure10821, at `49178c2b4b791727ccdd01d9e389c3588a895cc8`, failed at its dependency-audit gate before application tests. The official maintainer advisory GHSA-7cfw-w2rf-f3jc affects the `fast-xml-parser@5.12.0` dependency pinned by `mailauth@8.2.0`. Corrective commit `9e7dc9a846c357303aa53bd694aa11568d421a84` adds the narrowly scoped fixed `5.12.1` override.

Azure10823 passed that dependency gate. Its full test run stalled. Source inspection identified legacy synthetic fixtures without the newly required mutation admission/API-principal response; those fixtures can wait indefinitely for a dispatch checkpoint that the rejected operation never reaches. Cancellation was requested; its old custom job condition did not honor cancellation promptly. No completed functional-pass count is claimed for that run.

This checkpoint corrects the isolated fixtures, including negative cases that keep missing admission denied, bounds dispatch waits, and makes the next Azure job honor cancellation and a runner timeout. Missing/truncated test evidence is recorded as unavailable rather than fabricated as passed.

These are synthetic fixture corrections. The real runtime's mutation, role, tenant and writer-ownership guards remain unchanged.

Azure10824 at18c7b13c completed its full source-test pass and published TestRun1002324:905 cases,887 passed,18 failed,zero incomplete. The remaining failures identified13 fixture packages without the newly required installer,3 access cases without explicit synthetic admission, and2 assertions expecting the older rejection point instead of the earlier Client-scope denial/pending receipt. The next revision corrects those fixtures and adds missing-installer and missing-admission negative coverage. It does not change the production guards or claim a passed release.

Azure10825 at64cc24e3 published TestRun1002325 with907/907 passed cases and a clean locked-dependency audit. Frontend/PWA builds passed. Candidate sealing then correctly rejected private-looking key/certificate files in a dependency package; no candidate or installed-preview success is claimed for that run.

Inspection of the80 exact production npm tarballs verified their SHA512 lock identities. Only the pinned @postalsys/vmc1.1.5 package contains the offending build/test certificate assets. Its runtime reads compiled data/root-store.json, not those raw inputs. The packager now omits only that exact name/version/integrity's reviewed build/test paths, retains runtime code and pinned compiled root data, and continues to reject arbitrary keys, PEMs, databases and environment files. Four focused negative/positive tests cover this distinction.

Azure10827 at4f900332 published TestRun1002326 with911/911 passed cases and a clean audit. Dependency sealing cleared; the candidate gate then found that the PWA producer now emits build-profile.json while its consumer still expected the old seven-file layout. The consumer now validates the complete eight-file disabled DEV profile, exact configuration identity, bootstrap/static hashes and manifest route at sealing and installed readback. Unexpected files and forged/activated profiles still fail. Four additional tests cover this contract.

## Production runtime and transport

The new production backend/ledger adapter runs on Linux beside the authoritative DevPulse ledger. The existing public frontdoor is Windows. A Support-specific authenticated private transport ending on Linux loopback must therefore be installed and verified before cutover.

The existing central ChatGPT relay forward is separate and remains unchanged. Its credentials, ports and ownership must not be repurposed as the Support business API.

The current DevPulse ledger has no running/paused/syncing/needs-review time records at the observed read-only checkpoint. Completed native time links are preserved. One legacy voice marker remains needs_review with a failed background relay request; it must retain its idempotency fence and must not be replayed or claimed reconciled.

The old DevPulse watchdog supervises both its writer and its public tunnel. A controlled writer handoff must account for both, recheck active work at cutover, retain the original data, and retain a working recovery route.

## ERP reporting and remaining release evidence

The documented Support coordinator connection now verifies ERP access as the existing authorized Admin. W16 remains Working. Progress Comment `okc4g0hti4` was created and read back; Task status, scope, assignment, descriptions and dates were preserved.

No work package has been marked Completed by this checkpoint. Native internal create/assignment/timer/ERP-write acceptance, authenticated Client regression, messaging/device acceptance and the actual release verification remain separate from source tests.

Private operational evidence is retained in the existing Support logs:

- `support-production-origin-20261203.json`, SHA256 `d136c0215106e64445e955cf815c10348c14ccc299287846193dac5c1ce553a7`.
- `support-frontend-preservation-20261203.json`, SHA256 `991fe42b5fbb2836ef824ec9be2690ef1ffa895762b27d4fb535af3e6751db2f`.

The existing public Support application, DNS, business data and central relay remain unchanged. A dedicated Support transport was prepared separately as described below; forwarding and the new application backend remain stopped.


## Verified candidate 10828

The exact application source `13a1416bbdd39d416ffadff9452afb9523dbef4a` completed manual Azure definition194/build10828 successfully. TestRun1002327 has 915 individually verified Passed results. The mandatory locked dependency audit, candidate sealing and publication passed. All10 installed Azure preview checks passed; these verify the unauthenticated candidate and do not claim a native ERP or Client acceptance journey.

Artifact6008 (`support-dev-candidate`) was obtained with its own fresh official Pipeline `signedContent` grant. All3,475 files (3,473 manifest content files) and55,491,129 bytes were verified, then the packaged verifier passed on Linux. The downloaded bytes match Azure's seal log:

- Content digest: `04c80000f582ff4760739b73770fecc585da67c8a299437e835a9a233cbb6721`.
- Manifest SHA256: `af5b5cd104ee7c287ecf55fd9c8077cd8311d2f421c5fc71fc80e7184f7881a4`.
- Download receipt SHA256: `4027dad838082b5e1ccd3ca55fa68ef226984253d948513d22636c13a51d50fe`.
- Private installed candidate: `/srv/abit-dev-linux/support-portal-dev/releases/build-10828-13a1416b`.

The new `azure-pipelines-support-linux-deploy.yml` is a separate manual, checkout-free infrastructure readiness lane. It pins the tested application identity above independently of its own YAML/documentation revision. It cannot activate the backend: the exact root-sealed release/configuration and scoped activation unit are still required. Existing application-specific Azure agents are not reused.

## Dedicated transport preparation

A separate Support-only OpenSSH endpoint was prepared on DEV-02, using its own non-admin technical account, client key and pinned server host key. The new endpoint allows only the reviewed Linux source and remote loopback8140 forwarding; it exposes no shell, TTY, password, agent forwarding or file subsystem. A no-forward authentication probe passed. The Linux transport service runs as `mcpdev` when activated, but is presently disabled/inactive. The old Support Node8140 listener and all central relay services/keys remain unchanged.

Preparation receipt SHA256: `a25819cea7e89ff765b6ed8030a63196f320c026527d034d92454d4db3da0507`.

## Production configuration preparation

A fresh native metadata read established192 active, Company-mapped Projects in the authorized API view,2 Companies,10 existing Clients and6 existing DevPulse/Support Staff migration candidates. The existing Client visibility inventory contains187 distinct legacy Task IDs. The private draft preserves them as `LEGACY_REVIEWED`; it does not falsely label them as newly created Client tickets. Client scope covers every existing Client and its exact Project/Company/Task mapping.

Installed native time metadata is `America/Adak`, hours precision3, with a read-only User link and optional Employee link. The private metadata review records these facts without changing times, users, Companies, native schema or historical records. Actual workflow acceptance is still pending. Existing approved ERP/Client scope, effective hook evidence, exact state migration, current visibility delta, authenticated baseline, writer fencing and rollback evidence must be completed before activation; the preparation draft is deliberately non-executable.

ERP W01 is Working after authoritative origin discovery. Progress note `4qmou23qm6` and status were read back. Build10828 results were recorded on W15 (`qhtgtnqnk5`) and W16 (`ql2bvdrcf3`), both Working, with status/note readback and assignment/date/description/collaborator preservation verified. No package has been marked Completed.


## Installed ERP evidence and migration rehearsal

Separate manual read-only Azure definition1019 observed the exact existing UBUNTU-CODEX agent242/group2430/pool109. Release8056 completed with116 installed callable definitions,43 source-file hashes,9 effective controllers and actual MariaDB schema; zero collector errors. Release8057 confirmed the current principal-policy booleans. The original observer definition950 remains unchanged.

The installed versions are Frappe16.17.2, ERPNext16.16.0, HRMS16.8.0 and abit_ai_assistant0.2.0. Actual `erpnext-abit-backend-1` and `/home/frappe/frappe-bench/sites/erp.abit.ai` were verified. The inspection used a read-only database session; no business operation, source edit or service restart occurred. Routine framework cache reads/fills were explicitly recorded.

Direct native ToDo add/cancel retains assignment history and Task._assign synchronization and avoids the legacy assign_to assignment-email wrapper. Actual governance audit/outbox behavior remains active and must be preserved. Client mentions and document-follow digests remain real native notification paths. The review supports a bounded fresh PROJ-0189/mimran self-assignment acceptance with controlled plain text and verified absence of exact Task followers; it does not establish blanket suppression for all192 Projects or Client content.

Private evidence:

- Complete report `support-native-hooks-report-release8056-20261203.json`, SHA256 `6a455dd86420c7b4407053090cdcf7ef967c0159d447a3756887cf38d645885b`.
- Principal report `support-native-principal-policy-report-release8057-20261203.json`, SHA256 `f4c62ad6caadd2000722640e2f20f80067bc29d652d292c3f91789d2f5299407`.
- Scoped review `support-native-assignment-notification-review-20261203.json`, SHA256 `9ab03b728c6bf3b1c44986a6982dd697df6ddd2e7cb8599e468155703853cb51`.

The two current Windows Support databases were backed up through read-only SQLite online-backup connections, transferred with authenticated RSA-OAEP/AES-GCM encryption and verified on Linux. File bytes, integrity checks, schema and every table-count digest match. Temporary Windows copies/ciphertext and Linux ephemeral encryption keys were cleaned; private inactive snapshots remain0600. Original Windows process25428/start time and the running task were unchanged. A fresh quiesced snapshot is still required for cutover.

The transferred three Support ERP values exactly match the existing approved Support coordinator configuration in a local constant-time comparison; no alternate credentials were introduced. A separate `Python-urllib/3.12` identity probe was denied by Cloudflare403/1010 `browser_signature_banned`, with owner_action_required. Further probes stopped. This is a specific blocked client request, not evidence of invalid credentials or a claim that every Linux integration is denied. No User-Agent, credential or egress substitution was used to bypass it.

Migration receipt SHA256: `7afca434aec5e03d0f9c8cfbbe34db53e18f06580ef3aace13c8dbd3b1fb7fe6`.

## Dedicated Azure execution route and final hold

Dedicated Support pool125/queue2446/agent262 is registered and online using the official SHA-verified Microsoft5.282.0 agent under `mcpdev`. Service `abit-support-azure-agent.service` has NoNewPrivileges and restricted filesystem/device access. Only manual pipeline196 is authorized; broad pipeline permission is disabled. Agent registration used the existing verified SDK principal and native Azure-returned agent/OAuth metadata; no alternate user grant, binary patch or credential exposure occurred.

Readiness build10830 pinned YAML revision73814f87 and separately pinned application13a1416b/build10828/artifact6008. It passed resource authorization but could not receive the organization's occupied sole private execution slot. After a bounded wait only this queued run was canceled; final result is completed/canceled, with no worker assigned and no script executed. Other jobs and capacity were preserved. Readiness therefore remains pending; online-agent status is not a deployment claim. No activation unit or Polkit release grant exists.

The final public check returnedHTTP200 and `{"ok":true}` and still loaded the original `index-text-ceaacc0f65e4.js`. New backend service is not installed; new Linux forwarding remains disabled/inactive. No public cutover has occurred.

Required remaining actions are consolidated:

1. Authorized Client owner completes the normal CHT login in existing viewer connection2 so the existing authenticated Client baseline can be captured. No password/OTP belongs in chat. Viewer cleanup is3 December12:00 Asia/Dubai.
2. Authorized Cloudflare owner reviews the specific ERP API1010 block; actual application's native ERP transport and create/assign/timer-write journey still require verification. Existing approved coordinator access is kept separate from the denied probe.
3. Run the sole Support readiness/deployment lane when existing Azure private capacity is available; do not cancel unrelated jobs or buy capacity.
4. Finalize the reviewed production assignment/Client scope, exact private configuration, current visibility delta, fresh state snapshot, actual DevPulse writer fence/lease, rollback and controlled public switch. None of these are inferred from915 source tests or from prepared infrastructure.

Final ERP readback:2 Blocked (W01,W16),8 Pending Review,5 Working,1 Overdue,0 Completed. W06's old deadline remains preserved. New notes were read back on W01 `e3clb1jd66`, W07 `e3mmlcfsrb`, W14 `e413f0dda9`, W15 `e4hjs223r8` and W16 `e59lkntg8i`, with assignments, descriptions, dates and collaborators preserved. No full native acceptance, recipient test message or production release is claimed.


## Live Support time integration — 3 December 2026, 19:42 Dubai

Current production is **support-prod-20261203-7b565bd9** on `https://support.abit.ai`. Earlier release holds in this document are historical checkpoints. The user's existing explicit live-release authorization covers this timer and error-handling correction.

### Shipped behavior

Admin and ordinary Assignee time recording is integrated into Support. An eligible My Tasks row offers **Track time**, revalidates the selection through a fresh GET, and opens My Time with that task selected. **Start** remains an explicit action after activity and description selection. Single, shared, independent and manual time controls, native Draft time recording, and reports use the Support runtime. Configured internal screens do not send users to DevPulse for time entry.

The old “Account server is unavailable. Please start the backend server.” message was emitted for a rejected fetch without proving that the backend was stopped. The replacement preserves accurate connectivity feedback, uses one bounded retry only for safe GET network/502–504 failures, and supports refresh/online recovery. Mutations and sign-in are not automatically replayed. Fresh, verified task rows remain usable when unrelated assignment references are unavailable. Sampled inaccessible ERP references returned PermissionError; no bulk role grant, assignment deletion or claim that every unavailable reference has the same cause was made.

Existing task/application mappings remain authoritative. Where a task has no mapping, an unambiguous eligible Company/Project application is resolved without GET writes and bound only during an explicit authorized time action. Actual ERP child joins required `group_by=name` to avoid duplicate Timesheet parents; strict duplicate/order/paging validation remains enabled. Recent manual time uses revalidated native Task/ToDo/Project revision evidence. Older intervals still require authoritative assignment history.

### Exact build and deployment

- Application: `7b565bd9a5721979f34453eceec58fd7999bb117`.
- [Azure validation 10887](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10887), Test Run **1002546**: **986 passed**, zero failed/errors/skipped; candidate artifact **6070**.
- All **22 actual synthetic component captures** were visually reviewed at 1440px and 390px, including expanded shared/manual effort-weight controls. The earlier 10886 failure remains recorded as Failed; its measurement included unpainted inputs inside collapsed details. The final harness opens those controls and retains overlap, size, focus and mobile-layout checks.
- [Azure production upgrade 10889](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10889), manual definition **196**, succeeded at **15:42:17 UTC / 19:42:17 Asia/Dubai**.
- Established public and local health checks returned HTTP200 with exact build/source, `PRODUCTION_HANDOFF`, and `ownsTimerWriter=true`. An independent local readback confirmed the same identity at 15:43:10 UTC.
- Public HTML returned HTTP200/no-store and references the new hashed assets. Both current JS/CSS assets and both retained Client assets returned HTTP200 with exact candidate hashes. Cloudflare adds email-protection markup and its email-decode script to served HTML, so whole-HTML byte equality is not claimed. The initial strict HTML comparison failure is retained in evidence.

A separate default Python public diagnostic was denied by Cloudflare403/1010. It was stopped without User-Agent, network or authentication substitution; this denial is not evidence that the application backend was down. The existing reviewed deployment controller and its established verification path remained unchanged.

### Authoritative ledger custody and preservation

The final locked check found no active timer or dispatch. The old writer was stopped and persistently fenced before Support acquired ownership. Separate systemd bind mounts prevent a same-inode rename between the two existing storage locations, so the reviewed operation used an explicit **VERIFIED_QUIESCENT_COPY**, preserving existing isolation. The checkpointed bytes, schema and original rows were verified; the original ledger remains read-only. There was no automatic fallback, restore, old-writer restart or command replay.

Post-start evidence verified **all 10 original business tables and all 77 native Timesheet links**, with zero missing or changed original rows. The actual Support process's ledger/owner descriptors and kernel writer lock were observed. Existing Portal/session state identities were preserved. The known historical unresolved voice command remains recorded and unreplayed. Historical ERP timestamps and the existing timezone interpretation were not rewritten.

The prior Project/Company/reference scope remains in force; **DRAFT_TIME_CREATE** is the only operation addition. No submit/cancel/accounting operation, new user grant, state reimport or application reseed occurred. The old DevPulse web entry redirects to Support; old API/non-navigation requests are rejected without executing or replaying them.

### ERP progress and remaining acceptance

Five progress comments were appended and read back against the protected baseline. All remain **Working**. Ruman's assignments, descriptions, dates, collaborators, DocShares and prior history are preserved.

| Package | ERP task | Verified progress comment |
| --- | --- | --- |
| W05 | TASK-2026-06503 | `3es4n7soav` |
| W10 | TASK-2026-06507 | `3fp0salnbt` |
| W11 | TASK-2026-06508 | `3g22d92j74` |
| W12 | TASK-2026-06509 | `3gbar2fbpo` |
| W16 | TASK-2026-06513 | `3gkfbiohir` |

This is a verified live release, not full W01–W16 acceptance. Authenticated native Start → Stop → exactly one new Draft Timesheet write, authenticated Client regression and remaining messaging/device acceptance are still open. Read-only native evidence and synthetic visual checks are not represented as those journeys. The deployment and verification created **zero native time records**.

Private receipts retained in the existing operational evidence locations:

| Receipt | SHA-256 |
| --- | --- |
| `final-validation-10887.json` | `6e6fe16325568fe3bff17e9a0ec96d809ebdf1ba0598306b1011aae0f68a9970` |
| `internal-time-upgrade-result.json` | `db43986de7842c12a6d9ee1ca6154dbc79cf0148ef05ec689501b389955e2c48` |
| `support-internal-time-public-frontend-10889.json` | `e1d0f7f3a1aad2d82cbdbcc85ae4401f02810faa946f90382a6608631fcd809e` |
| `support-original-history-poststart-7b565bd9.json` | `6ee6a3ee018589986d3f464bc5e29fb347456a879e6f687b79282bb9ed1181b6` |
| `support-internal-time-erp-notes-readback-7b565bd9-20261203.json` | `72623ff3566b79ea6408e79f7b0492872566a7b555f163a2cc69d8c1aee69aac` |


---

## DevPulse menu and App Downloads — live release and Azure verification passed

**The new public release is independently verified, and its separate Azure verification-only run passed.** [Azure deployment10900](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10900) ran at **19:03 UTC / 23:03 Dubai on 3 December 2026**, using deployment YAML `918dfe4c90dd094052d80aaabfc83542e294bf04`, and activated `support-prod-20261203-9bf407aa`. The run then failed at `VERIFYING_PUBLIC_MENU_AND_APPS` with `PUBLIC_PWA_ASSET_DIFFERS`. Build10900 and its original failed receipt remain unchanged; this appendix does not mark that run successful.

### Scope in the activated candidate

One expandable **DevPulse** parent groups the nine new Admin entries: My Tasks, New Internal Task, My Time, Time Reports, Assistant, App Downloads, Approve and Assign, Applications and Messaging. Ordinary Assignees receive only their six permitted children. The original Support navigation remains in its existing order, with existing role visibility and company/project links preserved. Client navigation and renderer are unchanged. Native keyboard expansion/collapse, closed-child Tab exclusion and visible focus are covered by the current capture evidence.

**App Downloads** uses the same Support account and fixed `https://support.abit.ai` destination. Staff-authenticated download responses are checked against reviewed size, headers and SHA-256 before saving; credentials are not placed in download URLs.

| Platform | Azure10897 artifact | Published package |
| --- | --- | --- |
| Windows x64 | 6097 | EXE; no verified publisher; internal distribution |
| Android | 6098 | Release APK; stable new Support signing identity; signature and non-debuggable package verified |
| macOS Apple silicon and Intel | 6100 | Two ZIP applications; valid ad-hoc signatures, no verified publisher; not notarized |
| PWA / iPhone / iPad | 6095 | Reviewed Support web app; Safari Add to Home Screen. No native iOS IPA is published. |

### Exact validation and immutable publication

- Application source `9bf407aa7d2ebb33e1d583a6d289cd665ae56954`; [Azure candidate10897](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10897), candidate artifact **6094**, Test Run **1002570**, **1000/1000 passed**.
- Candidate content digest: `4067652a78c4310a61b658f1a26c8047e86596d218699ba683664242a41895e6`.
- Visual artifact **6096**: all **28 current PNGs** and capture gates verified. Every PNG is byte-identical to the approved10895 set, so its visual review is reused exactly; no additional manual redraw inspection is claimed.
- Immutable publication contains **four binaries and eight PWA files**, all bound to the same source/build. Publication and subsequent activation are recorded as separate actions.

### Activation and manifest-verifier correction

The original10900 receipt records successful local/public health for source `9bf407aa…`, build10897 and `PRODUCTION_HANDOFF`, with the new backend owning the timer writer. The zero-work and shutdown checks passed; **no user timer was paused**. The same ledger, owner and Portal state identities and recorded business-row fingerprints were preserved. Backend identity, transports, old DevPulse retirement and package-file verification passed. No data reimport, application reseed, capability expansion or automatic database restore occurred.

The failed gate compared the served manifest against its pretty-printed artifact bytes. `server/support-platforms.js` intentionally serves compact JSON plus LF. Read-only diagnosis verified equality of every parsed manifest field **and exact equality to `JSON.stringify(parsedPackagedManifest) + LF`**; the other five public PWA assets matched their immutable bytes. This is a verifier serialization correction, without an application or manifest-content change.

| Manifest representation | Bytes | SHA-256 |
| --- | --- | --- |
| Reviewed packaged JSON | 457 | `edfe89dffd1f5d53dc190bc466644cb0f0af390dd4872ffb88a6039ea45ba6a2` |
| Expected and observed compact response | 349 | `6df0b5fa1e7c5dfe6394bb561939fe498845d7add8385905bb1a1ebfbc26bb45` |

Independent public readback at **19:21:47 UTC / 23:21:47 Dubai on 3 December 2026** passed: live health reported source `9bf407aa7d2ebb33e1d583a6d289cd665ae56954`, build10897 and timer-writer ownership; the served HTML referenced `index-DDoEf42q.js` and `index-DSQwfQFx.css`, and both public assets matched their expected bytes and SHA-256. All four signed-out native download HEAD requests returned **401**, confirming authentication enforcement for those routes. This readback does not establish authenticated download use or physical-device acceptance.

The separate **`verifyMenuDownloads`** operation, [Azure verification10902](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10902), **succeeded** using YAML commit `6c0fa57b7bc22cea03c469f322e117ae922b5cd6`. The official run readback records start **19:26:01.064 UTC** and finish **19:26:38.728 UTC / 23:26:38.728 Dubai on 3 December 2026**. Its sealed input pinned the original failed receipt and the published package receipt. Verification passed for exact public health, **eight public assets** including the compact manifest and frontend JS/CSS, required HTML asset references, and **four signed-out download HEAD responses of 401**. This run performed no activation, service changes or database operations; it records prior cutover proof separately from new public checks. The successful read-only reconciliation does not change build10900's failed status.

| Private evidence / sealed input | SHA-256 |
| --- | --- |
| `final-validation-10897.json` | `03f1195d4e0e4c5c8c8e7dc4f2b639ed59c5bd08b43ce7da1b4acd79b409ea5b` |
| `azure-hotfix-10897-staff-ui-visual-review.json` | `bc601a168ebf85cff364e1c9e14b24e72e4c017716c01219ccf7f97eea1491e4` |
| `support-apps-publication-10897-9bf407aa.json` | `45d283ca317109afad65a0e71afad1f18df3fdc210855e63a14b35daf8aebc49` |
| Original failed `production-menu-downloads-upgrade-9bf407aa.json` | `77990353c39980bd8082e2c33e30ac1da7bb58e592a202ed12a1cb6d4a6a0fa1` |
| `menu-downloads-public-verification.json` | `cbfa55f23364a7e5849dce4b919afdacfb4b86696229fdebd3991a471c19d28f` |
| `support-menu-downloads-public-readback-9bf407aa-20261203.json` | `4deecce347c4275c611edada5c6761b124d55e394239a9ec50f9caa59706d867` |
| `support-menu-downloads-public-reconciliation-10902.json` | `2f7966453b070a0f0e0518a041b3ce8501c64e4685118710e513b3a6add9cd79` |

The reconciliation receipt records `verifiedAtUtc: 2026-12-03T19:26:22.130Z`. Its content was reconstructed from the Azure verification step's timestamp-stripped JSON output; the source Azure log7 JSON SHA-256 is `d1ef4cf76fa8cfa66ff2603892ef210f096cea8dab9fa147fc75938f530476fd`. **Artifact6104** metadata and its successful Publish step were verified. This records step-output provenance, without claiming an artifact-payload download/readback.

The original publication receipt remains sealed under `/opt/abit-support/evidence/`; its inspected package review is `9bc0c3d48de7ca2581e9a6ded4ef4fc603363d0a97b3b43de6951e6f349f6cbe`. The executed deployment plan SHA remains `c25949d4a0ae9de4af420e5d015d4ba3b757ebaf2f09ef21eea26de611cfbd4d`.

### Remaining business acceptance

Independent public readback and Azure10902 verification both passed. Package construction/signature checks and synthetic screenshots do not establish authenticated download use, physical-device installation, authenticated Client/Staff workflows or full W01–W16 / T01–T28 acceptance. Messaging automation and native iOS distribution remain separate outstanding scope. No package is marked fully Completed by this checkpoint.
