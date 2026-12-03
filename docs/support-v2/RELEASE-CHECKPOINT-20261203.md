# Support Portal — production release checkpoint

Date: 3 December 2026, Asia/Dubai

The owner has authorized the live release in the current conversation. This checkpoint records the verified target and corrections; it does not assert that a deployment or native acceptance has occurred.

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
