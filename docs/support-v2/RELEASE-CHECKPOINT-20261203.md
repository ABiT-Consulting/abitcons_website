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

Production services, DNS, business data and the central relay are unchanged at this checkpoint.
