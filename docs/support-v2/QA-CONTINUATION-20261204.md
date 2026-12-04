# Support Portal QA continuation — 4 December 2026

## Verified installed release

Public health, build metadata and the Azure deployment receipt identify source `7acd033e46b966d0ec0c5ef657c2dd95754882d5`, candidate build [10933](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10933), release `support-prod-20261204-7acd033e`. Deployment [10937](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10937) succeeded at 17:53:42 Asia/Dubai. Candidate validation recorded 1,297 tests with zero failures, errors or skips. These existing release facts do not establish full role, messaging or device acceptance.

## Business timer reconciliation executed

The ordinary **Verify ERP result** action was invoked once for the existing stopped timer `15d5142d-7d68-4ba2-8342-52e1c335ca66`, Task `TASK-2026-06514`, ERP Timesheet `TS-2026-04226`.

The normal UI response and a fresh My Time read returned `completed`, `VERIFIED`, `verified=true`, the same native Timesheet, and **1,546 seconds (25 minutes 46 seconds)**. The request completed in approximately 631 ms. No Start, Stop, Pause or Resume action was performed. The original browser tab remained present at its original route; only the execution tab was closed.

Comparison with the accessible pre-release observation preserved all 12 displayed immutable fields: timer, task, project, application, company, activity, mode, user, ERP site, elapsed seconds, start and end. The interval remains 11:42:00–12:07:46 UTC. The expected changes were the local outcome fields and confirmed Timesheet pointer. Source review confirms the deployed reconciliation path reads/verifies the existing native record and updates its receipt; it does not call native creation.

A separate normal **Time Reports → My time** query for 4 December, PROJ-0189, TASK-2026-06514, `general-work:abit-llc`, Draft state completed independently. It returned four native documents/rows: **TS-2026-04223, TS-2026-04224, TS-2026-04225 and TS-2026-04226**, totalling **25,091 seconds (6 hours 58 minutes 11 seconds)**. Submitted, Pending and Needs Review totals were zero; native attribution was complete. The ERP-stored hour conversion differed by -0.0008 seconds, retained explicitly as rounding evidence.

The report confirms current native existence, Draft classification, scoped IDs/counts and totals. It does not expose raw billable fields, document bytes or a global correlation-marker search. Those are not claimed as independently recomputed. The optional report screenshot timed out; the successful native report response and screenshot failure are both retained.

## Executed live read-only checks

All **8 of 8** progressive-loading checks passed against the exact installed build 10933:

- Fresh assigned-task API completed in **402 ms**; **106** usable task rows rendered approximately **434 ms** after request start.
- Historical verified totals arrived in **8.09 seconds**, while the task rows were already usable.
- A selected Task filter, the current My Time view, the exact input node, typed unsaved description and keyboard focus survived the delayed totals response.
- Two focus events coalesced into one normal status read; the completed timer had no running/stopping controls.
- Exact deployed build, actor and stopped timer identity were preserved.
- No non-read business API request or relevant JavaScript exception occurred.
- Only the temporary check tab was closed.

## Targeted original UI rechecks

A further **12 of 12** live assertions passed on exact build 10933, including three checks that no non-read API attempt occurred. The measured UI paths covered the exact Sign in submit-button keyboard focus; the semantic welcome heading and password-recovery target; all 188 Staff task cards at 320, 390 and 768 CSS-pixel viewports; the tablet navigation with DevPulse expanded; browser Back/Forward and a full My Time reload; and reversed report dates with retained inputs and linked validation. Invalid dates caused no report-query POST.

The login focus, 320 px task content and 768 px navigation screenshots were visually reviewed. These are browser-emulated viewport observations, not physical-device acceptance. All temporary tabs and the isolated signed-out context were removed, with the original tab/context preserved. The initial Staff cleanup sample preceded asynchronous tab disappearance; a separate receipt independently verified cleanup.

The exact original HTTP HEAD redirect also passed: HTTP308 to `https://support.abit.ai/`, zero body bytes, 52.8 ms. Alongside the earlier GET observation, this completes that narrow redirect check.

## Assistant transport interruption

One help-only **Interpret request** was submitted; Execute was never invoked. The browser reported `net::ERR_NETWORK_CHANGED` simultaneously for Interpret and unrelated My Tasks total reads. No HTTP application rejection was observed. Before/after build, actor and timer checks passed, with zero native action requests.

The durable application request ID is `c45985eb-3199-457d-87d4-51641eb02d89`. It must be checked through the existing owner-scoped receipt endpoint, not resubmitted. The execution tab had already closed, revealing that the current UI could not retrieve a saved request by ID after reopening. Backend and transport services reported no restarts. The exact cause of the Chrome network-change event remains unverified; this is not presented as a repaired infrastructure cause.

## Prepared follow-up source changes

- Preserve reading position during same-account background workspace refresh; keep intentional tab-navigation and initial-landing scroll behavior.
- Before a new manual time request, obtain a fresh authoritative time/catalog read with a 15-second bound. Preserve the entered draft on validation/read failure. Retain existing uncertain request IDs/payloads and server-side interval/ownership validation.
- Add explicit saved-request recovery using the existing owner-scoped GET endpoint. Recovering a receipt must not automatically Interpret or Execute a command or persist credentials/prompts. Show and accept a new lookup only when the command workflow is configured; preserve the existing pending-request recovery path.

These source changes passed the exact Azure 194 validation recorded below and still require a separately authorized production release. Live build 10933 does not include them.

## Validation outcome for candidate 10952

The earlier queued run completed successfully at **20:04:40 Asia/Dubai** on 4 December 2026; the fresh Azure read at 20:36:47 bound definition 194/build 10952 to exact source `3ee2026e8d207e738726abe2d7d37b232427b25b`.

- TestRun 1002661: **1,314/1,314 passed**, with zero failures, errors or skips.
- Workspace browser 19/19; login 10/10 plus immediate-login 5/5; assignment 5/5; installed Azure preview 10/10.
- Component captures 32/32 passed automated checks. All 8 selected desktop/mobile Assistant/My Time screenshots were visually reviewed without an observed layout regression.
- npm audit: zero vulnerabilities.
- Artifacts: candidate 6173, evidence 6174, PDF 6171 and PWA 6172. No production deployment occurred.

Evidence artifact 6174 yielded 16 selected files with verified sizes and hashes. The candidate archive did not support HTTP range retrieval, so its manifest/payload bytes were not independently downloaded or verified; the helper retained `CANDIDATE_RANGE_UNSUPPORTED` without a full-archive fallback. The authenticated Azure seal log records 3,493 files, manifest SHA-256 `9f22575ebe4e98149d4baece7d2ab518c9d507861186d376aa985c0e5808a5b9` and content digest `c777ac771fa9073bb40b17e10f8f8f9557ab02c602c8090a24c886235a5892b5`.

Review receipts: `azure-hotfix-10952-selected-artifact-review-20261204T164336Z.json` and `azure-hotfix-10952-selected-visual-review-20261204T164607Z.json` in the existing logs directory. This validation belongs only to source 3ee2026e; subsequent Assignee-checkbox changes require their own exact Azure run.

## Historical queue checkpoint — before build 10952 execution

Candidate source is [3ee2026e8d207e738726abe2d7d37b232427b25b](https://github.com/ABiT-Consulting/abitcons_website/commit/3ee2026e8d207e738726abe2d7d37b232427b25b), including the earlier manual-draft/background-refresh/receipt changes in `acfb166a`. [Azure 194 build 10952](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10952) was queued at **19:34:12 Asia/Dubai** on 4 December 2026.

At the final bounded monitor read at **19:50:43 Asia/Dubai**, the run remained `notStarted`, with no assigned worker, active execution step, test result or artifact result. The server-side checkpoint succeeded. Exact agent request 26170 reported **Microsoft-Hosted Private parallelism exhausted: current 1, maximum 1**, and queue position 8 at 19:44:52. This is a hosted-capacity delay; no application test failure has occurred. The existing run remains queued. The 15-minute observer process finished cleanly and is no longer monitoring.

Superseded build 10950 was canceled while still awaiting execution after the availability correction was reviewed; Azure confirmed completed/canceled, zero test runs and zero artifacts. The original queue/cancellation evidence is retained.

Source syntax, whitespace checks and independent static review passed. The full application suite was not run locally: the workspace requires Azure validation, and approximately 41.4 GiB available storage remains below its 45 GiB local full-build guard. No queue/pool/billing configuration, unrelated build, protected state or production runtime was changed for this candidate.

Exact successful-build artifact retrieval is prepared and gated on build 10952/source 3ee2026e. Artifact identity, browser receipts and selected screenshots still require review after the hosted run succeeds. Production release approval applies to that concrete validated candidate; it has not been requested or executed while validation is pending.

The source commit above is the candidate identity. Any later documentation-only commit records this checkpoint and must not be represented as the executed application source.

## Operational evidence

Evidence remains in the existing `support-portal-dev/logs` location:

- `azure-hotfix-10933-native-ui-reconcile-2026-12-04T15-13-39-366Z.json`
- `support-native-ui-reconcile-attempt-15d5142d-7d68-4ba2-8342-52e1c335ca66.json`
- `azure-hotfix-10933-live-progressive-2026-12-04T15-14-21-851Z.json`
- `support-continuation-native-report-20261204.json`
- `azure-hotfix-10933-live-assistant-2026-12-04T15-14-46-716Z.json`

The original exhaustive build 10911 audit and failed Assistant attempt remain unchanged. Current Ruman acceptance is Admin plus Assignee; ordinary non-Admin Assignee, Client, real message delivery and physical device acceptance remain separate. No W package is marked Completed by these narrow checks.

## Additional public HTTP coverage

The prepared 33-case public release check executed on exact build 10933. Its original immutable result records **31 Passed, 1 Failed assertion and 1 Blocked**. Current JS/CSS hashes, HTTP redirects/origin protection, malformed-input rejection, missing resources and anonymous API denial passed. The failed HEAD assertion required a positive Content-Length, although the observed response was HTTP200 HTML, no-store, nosniff and zero body bytes. [RFC9110 section8.6](https://www.rfc-editor.org/rfc/rfc9110.html#section-8.6) makes that header optional for HEAD; its absence alone is not an application defect. The original failed result is retained rather than rewritten. Independent public curl subsequently reproduced HTTP520 for the same incomplete-percent-escape path `/%E0%A4%A`; the exact installed Node origin returned HTTP400 `SUPPORT_REQUEST_PATH_INVALID`. The application parser therefore rejected the path correctly. The remaining failure is upstream of Node, between Cloudflare and the Windows origin adapter; the available evidence does not distinguish those components. No source correction or production proxy change is justified by this observation.

Fresh normal My Time reads also verified no active single/shared timers and no ledger conflict. Existing QA Tasks06515/06516 were visible and eligible under the current General Work mapping. No new QA Task, assignment, timer or Timesheet was created. The prepared bounded native-mutation preflight remains incomplete, and Create & Start is separately constrained by the existing native notification policy.

Source regressions add six manual-preflight/draft tests, eleven saved-request tests, two bundled workspace cases (19 workspace checks in the expanded suite), and four Assistant component captures (32 total captures declared). These are declarations until exact Azure execution is recorded.

## Original 40-issue register

The frozen build 10911 audit contains 844 executed assertions (787 passed, 57 failed), 151 blocked scenarios and 40 consolidated issues. It remains unchanged. The current derived map records **21 issues verified within stated live scope, 13 source fixes awaiting exact live recheck, 2 partially verified, 3 open runtime/upstream issues and 1 configuration/access blocker**. The three new follow-up source changes are outside the original 40 and are not counted as closures.

Structured map: `support-original40-closure-map-final-20261204.json`; SHA-256 `0b16f21724924b7fee5e61219c4bd4336cfdf13480629e6a8aa10d10acccb119`.

### Current dispositions

| Disposition | Count | IDs |
|---|---:|---|
| Verified closed (stated scope) | 21 | BUG-001, BUG-002, BUG-003, BUG-004, BUG-005, BUG-006, BUG-007, BUG-008, BUG-009, BUG-010, BUG-011, BUG-013, BUG-014, BUG-015, BUG-016, BUG-023, BUG-024, BUG-026, BUG-027, BUG-034, BUG-036 |
| Open runtime/upstream | 3 | BUG-012, BUG-017, BUG-019 |
| Partially verified | 2 | BUG-018, BUG-037 |
| Configuration/access blocked | 1 | BUG-020 |
| Source fix present; live recheck needed | 13 | BUG-021, BUG-022, BUG-025, BUG-028, BUG-029, BUG-030, BUG-031, BUG-032, BUG-033, BUG-035, BUG-038, BUG-039, BUG-040 |

### Exact issue mapping

Each closed row applies only to its stated observed contract. No physical-device or ordinary Assignee/Client acceptance is inferred. Source and synthetic checks are not live closure.

| Issue | Original finding | Current disposition | Evidence and scope |
|---|---|---|---|
| BUG-001 | Cold login screen paints after 7.892 seconds | Verified closed (stated scope) | Isolated signed-out context: first contentful paint 1060 ms, ready 1629 ms; closes this measured navigation sample, not a latency SLA. Evidence: `LOGIN10922#LIVE-LOGIN-001` |
| BUG-002 | Visual welcome title is not exposed as a semantic heading | Verified closed (stated scope) | Fresh build 10933 login displays visible semantic H 2 Welcome back. Evidence: `LOGIN_EXACT10933#LIVE-EXACT-002` |
| BUG-003 | Forgot-password mobile target is only 14 px high | Verified closed (stated scope) | Fresh build 10933 at 390 px: Forgot password target 115.4×44 CSSpx, meeting original 40 px criterion. Evidence: `LOGIN_EXACT10933#LIVE-EXACT-003` |
| BUG-004 | Unknown page returns HTTP 200 and silently renders the login screen | Verified closed (stated scope) | Unknown page 404 with accessible not-found heading and return link. Evidence: `PUBLIC10933#POST-HTTP-007` |
| BUG-005 | Unsupported web-share feature warning on login load | Verified closed (stated scope) | No unsupported web-share warning in new login observation. Evidence: `LOGIN10922#LIVE-LOGIN-007` |
| BUG-006 | Malformed login username returns HTTP 503 instead of an input or credential rejection | Verified closed (stated scope) | Malformed qa@@invalid receives bounded 422 SUPPORT_SIGNIN_LOGIN_INVALID; original defect was 503 classification. Evidence: `PUBLIC10933#POST-HTTP-017` |
| BUG-007 | Overlong login values return HTTP 503 instead of a length or credential rejection | Verified closed (stated scope) | 4096-character username/password receive bounded 422 length errors; no authentication bypass inferred. Evidence: `PUBLIC10933#POST-HTTP-018,POST-HTTP-019` |
| BUG-008 | Sign-in keyboard focus is visually indistinct | Verified closed (stated scope) | Keyboard Tab sequence reached the exact Sign in to Support submit button. Its visible focus is a blue 3 px solid outline with 3 px offset; screenshot captured and visually reviewed. Earlier password-input check is not used for this closure. Evidence: `LOGIN_EXACT10933#LIVE-EXACT-008` |
| BUG-009 | Plain HTTP is rejected by the application origin guard instead of redirecting to HTTPS | Verified closed (stated scope) | Both original HTTP root contracts now verified: GET 308 to exactHTTPSroot; fresh HEAD 308 with the same Location, zero body and 52.8 ms. Strict HTTP API denial remains intact. Evidence: `PUBLIC10933#POST-HTTP-005`, `HTTP_HEAD_EXACT10933#observation` |
| BUG-010 | Missing CSS URL returns the HTML document with HTTP 200 | Verified closed (stated scope) | MissingCSS 404 plain text, no HTML 200 fallback. Evidence: `PUBLIC10933#POST-HTTP-010` |
| BUG-011 | Missing JavaScript URL returns the HTML document with HTTP 200 | Verified closed (stated scope) | MissingJS 404 plain text, no HTML 200 fallback. Evidence: `PUBLIC10933#POST-HTTP-009` |
| BUG-012 | Malformed encoded URL returns Cloudflare 520 | Open runtime/upstream | Node read incomplete; independent curl obtained 520. Separate supported loopback diagnosis returned app 400 for same path, localizing failure upstream of Node app. Upstream Cloudflare versus Windows origin adapter is not distinguished. Evidence: `PUBLIC10933#POST-HTTP-013`, `HTTP_RECON10933#malformedPathIndependentRead` |
| BUG-013 | Build metadata URL falls back to an HTML document | Verified closed (stated scope) | Build metadata 200 JSON exact allowed fields and deployed identity. Evidence: `PUBLIC10933#POST-HTTP-002` |
| BUG-014 | Missing image URL returns the HTML document with HTTP 200 | Verified closed (stated scope) | MissingPNG 404 plain text, no HTML 200 fallback. Evidence: `PUBLIC10933#POST-HTTP-011` |
| BUG-015 | One manual-time method-protection read suffered a transient transport failure | Verified closed (stated scope) | Manual route GET 405 observed; closes recovered method-contract observation, not transport reliability. Evidence: `PUBLIC10933#POST-HTTP-032` |
| BUG-016 | One independent-time method-protection read suffered a transient transport failure | Verified closed (stated scope) | Independent route GET 405 observed; closes recovered method-contract observation, not timer Start acceptance or transport reliability. Evidence: `PUBLIC10933#POST-HTTP-033` |
| BUG-017 | Intermittent Staff API network failures and overview503 | Open runtime/upstream | Later simultaneous ERR_NETWORK_CHANGED on Interpret/totals remains observed. No backend rootcause established; overview 503 cause not proven resolved. Evidence: `ASSISTANT10933#AST-LIVE-003` |
| BUG-018 | Routine Staff APIs and dependent controls repeatedly take 2.9–27.5 seconds | Partially verified | Task catalog 402 ms/render 434 ms; My Time 583 ms. Totals 8089 ms, other original options/create/retry latency scopes not fully rechecked. Material improvement, not whole issue closure. Evidence: `PROGRESSIVE10933#READ-LIVE-002,READ-LIVE-003,READ-LIVE-005` |
| BUG-019 | Support Assistant unavailable in live workspace | Open runtime/upstream | Availability enabled but 10922 help 409 and 10933 network failure prevent successful help receipt. Saved-request recovery source is queued separately, not live verified. Evidence: `REPORT_ASSISTANT10922#AST-001`, `ASSISTANT10933#AST-LIVE-003` |
| BUG-020 | WhatsApp and email notification channels are inactive | Configuration/access blocked | Messaging reference absent; approved WhatsApp sender/account and email binding/delivery evidence unavailable. No recipient send performed. Evidence: `SOURCE_FIXES#Remaining integration evidence` |
| BUG-021 | Messaging fallback leads to removed assignment view | Source fix present; live recheck needed | Messaging guidance route fixed in source; exact live click unexecuted. Evidence: `SOURCE_FIXES#Candidate changes` |
| BUG-022 | Completed task exposes misleading Assign action | Source fix present; live recheck needed | Terminal/held assignment affordance fixed in source; exact live completed-task presentation unexecuted. Evidence: `SOURCE_FIXES#Candidate changes` |
| BUG-023 | Reversed report dates show a generic refresh error | Verified closed (stated scope) | Original reversed dates 2026-12-05→2026-12-04 produce visible From date must be on or before To date. Both values remain, each field references the validation message and has aria-invalid=true; submit is editable. Zero query POST or blocked write attempts. Evidence: `NAV_DATE_EXACT10933#LIVE-EXACT-023` |
| BUG-024 | Unfiltered Admin Team time report fails after a long wait | Verified closed (stated scope) | Unfiltered TEAMsame-day report 200/5 rows/47025 seconds; totals reconciled; CSV/PDF liveexports passed. Query 18447 ms still slow, covered separately. Evidence: `REPORT_ASSISTANT10922#RPT-004,RPT-005,RPT-006` |
| BUG-025 | Independent timer normal UI sends a field rejected by its own server | Source fix present; live recheck needed | Supported Independent payload/conflict recovery source fixed. Protocol explicitly unexecuted; business SINGLE reconciliation is not Independent Start evidence. Evidence: `NATIVE_PROTOCOL#NATIVE-QA-002,NATIVE-QA-005` |
| BUG-026 | Tasks content overflows narrow mobile and tablet viewports | Verified closed (stated scope) | Fresh live Staff layout: all 188 task cards and actions fit original 768/390/320 px viewports. Document widths 753/375/320 px respectively; zero overflowing cards. Original 390/768 desktop-emulated and 320 mobile-emulated modes retained. Physical devices and Client layout remain unverified. Evidence: `STAFF_EXACT10933#LIVE-EXACT-026-768,LIVE-EXACT-026-390,LIVE-EXACT-026-320`, `STAFF_CLEANUP10933` |
| BUG-027 | Primary page navigation is absent from browser history | Verified closed (stated scope) | Normal Dashboard→Projects→Account adds history entries 3→4→5. Back returns Projects; Forward returns Account. Full reload from My Time keeps view=time, the authenticated actor and active Time view, with JavaScript reload marker cleared. Evidence: `NAV_DATE_EXACT10933#LIVE-EXACT-027` |
| BUG-028 | Whitespace-only task reply silently does nothing | Source fix present; live recheck needed | Blank-reply visible validation source fix; exact live whitespace form unexecuted. Evidence: `SOURCE_FIXES#Candidate changes` |
| BUG-029 | Escaped literal markup text disappears from reply display | Source fix present; live recheck needed | Literal encoded conversation text source fix; original saved Unicode reply display not live rechecked. Evidence: `SOURCE_FIXES#Candidate changes` |
| BUG-030 | Previous Timer started feedback remains beside rejected Start error | Source fix present; live recheck needed | Stale success conflict feedback source fix; exact live rejectedStart not executed. Empty alerts after reconciliation are a different path. Evidence: `NATIVE_PROTOCOL#NATIVE-QA-002` |
| BUG-031 | New activity is shown in unlabelled native ERP date/time | Source fix present; live recheck needed | Verified native timezone label source fix; exact original activity rendering not rechecked live. Evidence: `SOURCE_FIXES#Candidate changes` |
| BUG-032 | Initial internal-task options request interrupted in additional tab | Source fix present; live recheck needed | Bounded loading/read improvements present; fresh internal-task options journey not rechecked live. Evidence: `SOURCE_FIXES#Candidate changes` |
| BUG-033 | Create and Start with existing timer yields uncertain state and exposed retry | Source fix present; live recheck needed | Known-conflict Create&Start source fix; newTask/assignment/liveconflict protocol unexecuted. Evidence: `NATIVE_PROTOCOL#NATIVE-QA-003` |
| BUG-034 | My Time connection closed without HTTP response | Verified closed (stated scope) | Current MyTimeGET 200 completed 583 ms; closes scoped transient recovery observation only. No claim of reliable transport universally. Evidence: `PROGRESSIVE10933#READ-LIVE-005` |
| BUG-035 | Applications count briefly claims zero while data is still loading | Source fix present; live recheck needed | Loadingcount no longer representedaszero in source; initial live Applications loading not rechecked. Evidence: `SOURCE_FIXES#Candidate changes` |
| BUG-036 | Tablet sidebar clips the primary navigation into a 22 px area | Verified closed (stated scope) | At 768×1024 with DevPulse expanded, primary nav clientHeight=scrollHeight=209 px, overflowY=visible and flex 0 0 auto. All four 43 px buttons are fully inside the nav. Screenshot visually reviewed. Evidence: `STAFF_EXACT10933#LIVE-EXACT-036`, `STAFF_CLEANUP10933` |
| BUG-037 | Reload leaves My Tasks loading while catalog connections close | Partially verified | Fresh-tab tasklist usable 434 ms and delayed totals preserved drafts/filter/view. Original conversation→reload→tasklist journey remains unexecuted. Evidence: `PROGRESSIVE10933#READ-LIVE-002,READ-LIVE-004` |
| BUG-038 | Assignment dialog omits the selected task title | Source fix present; live recheck needed | Assignmenttitle source fix; exact selectedQA task title+ID modal not rechecked live. Evidence: `SOURCE_FIXES#Candidate changes` |
| BUG-039 | Open task labels use inconsistent status totals | Source fix present; live recheck needed | Admin status/filter source fix; exact summary Open versus company Open aggregation not rechecked live. Evidence: `SOURCE_FIXES#Candidate changes` |
| BUG-040 | Header search gives no visible result on Projects | Source fix present; live recheck needed | Admin header/company filter source fix; exact Projects no-match search not rechecked live. Evidence: `SOURCE_FIXES#Candidate changes` |

### This continuation

- Twelve bounded live UI assertions passed, including three write guards. They close BUG-008, 023, 026, 027 and 036, and reconfirm 002/003. All temporary tabs were closed, the isolated login context disposed, and the original browser tab/context preserved.
- Root independently verified the original HTTP HEAD redirect; together with earlier GET evidence, BUG-009 is now closed.
- The public 33-case raw receipt remains 31 pass, 1 fail and 1 blocked. HEAD failed because its verifier incorrectly required Content-Length. Independent curl proves the malformed incomplete-percent path still returns 520; do not claim 33 pass.
- Ordinary reconciliation shows the existing 1,546-second record completed/VERIFIED with TS-2026-04226. Independent OWN reporting verifies four native Draft documents totaling 25,091 seconds. Raw billing flags and frozen native document bytes are not exposed, so their independent preservation proof remains a separate limit.
- Progressive live 8/8 verifies task rows in 434 ms and My Time in 583 ms, with draft/filter preservation. Totals still take 8,089 ms; broad latency and the original full-reload My Tasks journey are not fully closed.

### Remaining work

1. BUG-019: Resolve or safely recover the exact existing help receipt through the reviewed runtime. Current HTTP 409/network-failure evidence does not show successful Assistant help. No Execute or new request is needed merely to inspect saved status.

2. BUG-025, BUG-030, BUG-033: Run the already prepared bounded native QA protocol only under root coordination after exact validated release and prerequisites; current SINGLE business reconciliation does not verify Independent or Create&Start conflict paths.

3. BUG-017, BUG-018, BUG-032, BUG-037: Complete the specific remaining connection/loading scopes. Fast task rows and My Time are verified, but totals still 8.09 s and full original options/create/retry/reload journeys are not all rechecked.

4. BUG-020: Obtain the existing approved WhatsApp account/sender and email transport bindings and authorized delivery acceptance. No unapproved pairing, credential substitution, or recipient send.

5. BUG-012: Inspect authorized upstream Cloudflare/Windows origin-adapter evidence for incomplete percent escapes. Same installed Node app returns 400; no speculative app change.

6. BUG-021, BUG-022, BUG-028, BUG-029, BUG-031, BUG-035, BUG-038, BUG-039, BUG-040: Targeted original UI rechecks remain for deployed source fixes. Avoid treating synthetic browser coverage as live closure.

### Evidence sources

Frozen audit: `ABiT_Support_Portal_E2E_QA_Audit_2026-12-04.md`, version 0, section 5. The exact 40 IDs and source-ID mapping were read directly from it.

| Key | Evidence path | SHA-256 |
|---|---|---|
| LOGIN10922 | `/srv/abit-dev-linux/support-portal-dev/logs/support-qa-fix10922-login-live-reviewed.json` | `daf7f29d4934fbf453c65051594a5ffdbc4df409670eea3be6cd73c972e154bc` |
| PUBLIC10933 | `/srv/abit-dev-linux/support-portal-dev/logs/support-qa-fix-postrelease-public-10933.json` | `b58e4215d90e50f3c67bde27a6fc75e69724b3814cf7e712f8a7c706c0ea52e5` |
| HTTP_RECON10933 | `/srv/abit-dev-linux/support-portal-dev/logs/support-public-http-reconciliation-10933-20261204.json` | `ae015e48281125aade2e1fb48a8ff9f628cf2c176361cfe26f017c44614368a5` |
| PROGRESSIVE10933 | `/srv/abit-dev-linux/support-portal-dev/logs/azure-hotfix-10933-live-progressive-2026-12-04T15-14-21-851Z.json` | `e64acc4217b3c59423470aae29e63cb21f0072eada24ed3e924cd498a63e5eb8` |
| REPORT_ASSISTANT10922 | `/srv/abit-dev-linux/support-portal-dev/logs/azure-hotfix-10922-live-report-assistant.json` | `c7c354bd3bee99a96f0c9353e5cfd16d9bb8290015248d84f39133c9d2a22780` |
| ASSISTANT10933 | `/srv/abit-dev-linux/support-portal-dev/logs/azure-hotfix-10933-live-assistant-2026-12-04T15-14-46-716Z.json` | `a93a10daab23bb87b9c3488cd4d21bd193cce96145976f4dcada4b6ab1375cdb` |
| NATIVE_UI10933 | `/srv/abit-dev-linux/support-portal-dev/logs/azure-hotfix-10933-native-ui-reconcile-2026-12-04T15-13-39-366Z.json` | `0e97dddbfc9485a45f6939b210e021606b79f5f538df279088d667f2bed31d3c` |
| NATIVE_REPORT10933 | `/srv/abit-dev-linux/support-portal-dev/logs/support-continuation-native-report-20261204.json` | `d81f66491f1071054afe582f7818fe41490356f86e3c9343e33487f4116ad480` |
| SOURCE_FIXES | `/srv/abit-dev-linux/abitcons-website-support-v2/docs/support-v2/QA-FIXES-20261204.md` | `77168cb3623a93856d0a747dfb7ca3193f46fb38540ab61979349210ad8d1b92` |
| NATIVE_PROTOCOL | `/srv/abit-dev-linux/support-portal-dev/logs/support-final-read-and-native-qa-protocol-20261204.md` | `1a7272f33e3a4283c742b9d426d8e49cc4a481bfb415707dc61e71ab79a77bdc` |
| LOGIN_EXACT10933 | `/srv/abit-dev-linux/support-portal-dev/logs/support-qa-live-ui-10933-login-2026-12-04T15-46-46-363Z.json` | `25db1ac54b757a050cf03aa782a060ae6c48e464be07539f34487e233c673a52` |
| STAFF_EXACT10933 | `/srv/abit-dev-linux/support-portal-dev/logs/support-qa-live-ui-10933-staff-2026-12-04T15-46-53-006Z.json` | `e6b1cece207bf58bf6a21177cd57e84e6beab05230f44a3aa7e0286582d797cb` |
| STAFF_CLEANUP10933 | `/srv/abit-dev-linux/support-portal-dev/logs/support-qa-live-ui-10933-staff-cleanup-confirmed-20261204.json` | `f4334c3ea2acad86c58d7d43bc09c5ff0fdf36be37b5406247e5c4e0abacd8e2` |
| NAV_DATE_EXACT10933 | `/srv/abit-dev-linux/support-portal-dev/logs/support-qa-live-ui-10933-navigation-2026-12-04T15-48-49-257Z.json` | `867a64b40270403e60ceea5e236a4b9f859277ced7aaf5cbee2c0823129ec79a` |
| HTTP_HEAD_EXACT10933 | `/srv/abit-dev-linux/support-portal-dev/logs/support-live-http-head-redirect-10933-20261204T154857Z.json` | `331b19c555d0bab0323ff5302b231c6b1b378cc5d613163f02aa9880b169f0d8` |

Full structured provenance, exact source issue IDs, original test references and scope limits are in `/srv/abit-dev-linux/support-portal-dev/logs/support-original40-closure-map-final-20261204.json`.

## Assignee personal Dashboard and Reports — source checkpoint

The owner supplied a successful Muhammad Kamran STAFF login screenshot and
requested his own dashboard and reports. This supersedes the earlier
unconfirmed-login checkpoint, without claiming an independently executed
non-Admin live session.

The candidate adds Dashboard as the ordinary Assignee default, a primary
Reports menu, and view-specific header titles. Dashboard shows open work,
overdue/due-today tasks, completed Tasks within current assignments, own Task
projects, status distribution, priority/due work and verified recorded time.
Reports applies intersecting search/status/project/priority filters to Task
rows, counts and project totals. Existing My Tasks and DevPulse remain.

Both screens use the existing current canonical ERP User/site personal catalog.
No extra backend endpoint, global project metric, team query, native write or
permission grant is introduced. Missing or partial assignments/time are labelled;
zero time is only shown when verified. Current-assignment time covers all recorded
dates. Date-filtered own historical work and CSV/PDF export remain in the existing
OWN Time Reports flow, including legitimate past assignments.

Delayed time hydration patches only time cells/status; it does not replace report
filters/focus. Account/role changes clear the new views and filters. A failed
workspace refresh suppresses personal summaries until they can be reverified.
Task opening rechecks current catalog identity, ownership and freshness.
Client/Admin navigation and existing business flows remain scoped as before.

Validation is pending exact Azure 194 execution. Declared coverage adds pure-model
scope/filter/time/date regressions, six desktop/mobile visual scenarios and five
bundled-browser Assignee scenarios, alongside the existing regression suite.
Static checks do not constitute a successful build or a deployment.

Production was last verified at 10933/source7acd033e; this feature is not yet
installed. The existing root-owned release sealing boundary remains. Azure 196
executes sealed plans and cannot prepare a new candidate plan through this MCP
identity. No release gate, runtime configuration, timer or message setting is
changed by this source checkpoint.

### First Dashboard validation attempt — Azure 10974

Exact source da1e94a5e91c959b2dd3f309f8d69f998a13092e passed all 1,359
source tests (TestRun 1002706), 44 automated component captures, 24 workspace
browser cases, 10 login cases and 5 immediate-login checks. The run then failed
in the older assignment browser harness: its ordinary-Assignee case still
waited for My Tasks to be the default landing view. The observed authenticated
view was the new Dashboard. Four preceding assignment cases passed.

The correction retains the original permission-denial checks and explicitly
opens My Tasks after verifying Dashboard landing. No application behavior is
weakened to satisfy the old expectation. Build 10974 is retained as failed; no
candidate package or deployment success is claimed. The corrected exact source
requires another Azure run.

### Verified Dashboard candidate — 5 December 2026, 00:05 Asia/Dubai

[Azure 194 build 10976](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10976)
succeeded at 00:05:21 Asia/Dubai for exact source
[5ccb5ece927480a80cb292e9864f605b5bd7554e](https://github.com/ABiT-Consulting/abitcons_website/commit/5ccb5ece927480a80cb292e9864f605b5bd7554e).
Application UI source is unchanged from da1e94a5; 5ccb5ece corrects the old
assignment harness expectation and records the first failed attempt.

- TestRun 1002707: **1,359/1,359 passed**, zero failures/errors/skips.
- Actual bundled browser: workspace **24/24**, login **10/10**, immediate-login
  **5/5**, assignment **5/5**. Installed Azure preview **10/10**.
- Component captures **44/44** passed automated checks. All **16 selected PNGs**
  were visually reviewed: four populated component views, eight empty/error/
  loading/no-match views, and four actual bundled desktop/320px/390px views.
- Personal scope labels, mobile reflow, long-title wrapping, retry and filter
  controls were readable without a blocking visual defect. Mobile report tables
  and primary navigation use internal horizontal scrolling. Static screenshots
  do not establish physical-device or gesture acceptance.
- All **24 selected evidence files** matched their recorded byte counts and
  SHA-256 hashes. npm audit reported zero vulnerabilities.
- Artifacts: candidate **6196**, evidence **6197**, PDF **6194**, PWA **6195**.
  Candidate range retrieval remained unsupported. Full candidate/manifest bytes
  were not independently downloaded; the authenticated Azure seal recorded
  3,493 files, manifest SHA-256
  144eb3d10d0552e50ff054d5819b4ab983bc6c5f33ffb2bee966f5aeb2fa69b0.
- The bounded Azure observer completed with exit 0 and no observation errors.

Completed review: azure-assignee-10976-completed-review-20261204.json,
SHA-256 36f92992e839dcaf3589a68800b2d8ccf2bfc22d45880ceb8d0bd684532206f0,
in the existing operational logs directory.

**Production remains unchanged.** At 00:03:26 Asia/Dubai, the existing normal
Support browser returned HTTP 200 for health and build metadata, identifying
healthy 10933/source7acd033e. Its original tab/session was preserved. Direct
non-browser public probes returned HTTP 403; those observations are retained,
and the successful normal-browser read is the runtime identity evidence.

The current MCP cannot seal root-owned production release inputs. Azure 196
executes an existing sealed plan; it does not prepare the new candidate plan.
Build 10976 therefore remains a tested candidate awaiting the existing
privileged release preparation and deployment process. No deployment, native
User/permission change, timer action or message send occurred in this feature
work. The general Assignee-checkbox and WhatsApp activation dependencies remain
separate. Later documentation-only commits do not change tested source 5ccb5ece.


### Owner-approved release preparation — 5 December 2026

The owner explicitly requested **live kro** for the tested Assignee Dashboard and
Reports candidate. Production approval is recorded; it is not the remaining
blocker. The current MCP connection is jimran@abitcons.com with no advertised
sudo capability and cannot write the root-owned release inputs. No deployment
was started and no successful release is claimed.

#### Complete candidate bytes verified

At **00:24:31 Asia/Dubai**, a reviewed, bounded candidate-only download completed
for exact Azure 194 build **10976**, artifact **6196**, source
**5ccb5ece927480a80cb292e9864f605b5bd7554e**. Fresh Azure build/artifact/seal
metadata matched the existing approved identity. This closes the earlier
HTTP-range retrieval limitation for this candidate; the earlier failed range
observation and review remain preserved.

- Archive: **31,956,652 bytes**, SHA-256
  **9de7f6b5b754e96d3ec9814e6f4e66836f7fae7a272f05b2bb9d9eb4dc203869**.
- All **3,493 manifest files / 3,495 ZIP entries** passed exact member-set,
  per-file length/SHA-256, CRC and safe-path checks.
- Exact manifest SHA-256:
  **144eb3d10d0552e50ff054d5819b4ab983bc6c5f33ffb2bee966f5aeb2fa69b0**.
- Canonical content digest:
  **14909bb24f3ac2db36494c4c5cd2b0090be1a65026f3d33918cdb23ebc62848b**.
  The complete SHA256SUMS file matched the packaging contract.
- Exclusive mode0600 archive and receipt were written in the existing
  operational logs directory. No extraction, candidate execution, local build
  or test, root sealing, credential copy or service mutation occurred.
- Independent helper review resolved guarded receipt reread, raw ZIP-name
  validation and published archive identity checks before execution.
  The bounded background job completed with **exit 0**. These owner-writable
  verification files do not establish privileged custody.

The existing Azure results remain **1,359/1,359 source tests**, workspace 24/24,
login 10/10 plus immediate-login 5/5, assignment 5/5, installed preview 10/10,
44 automated component captures and 16 visually reviewed PNGs. No application
code changed during release preparation.

#### Fresh production and timer preflight

At **00:20:40 Asia/Dubai**, the existing normal Support browser returned HTTP 200
for health, identifying healthy production **10933 / 7acd033e**. Its authenticated
Ruman context returned complete available single/multi time state with empty
active arrays, empty recent unsettled histories, and both ledger-conflict flags
false. This is one user's normal scoped observation, **not global zero-work
proof**. No timers or native records were modified; the original tab/session
was preserved and the temporary read-only tab was closed.

At **00:21:51 Asia/Dubai**, both Support services were active/running with
NRestarts=0. The public root-owned control plan still bound **10933 / artifact 6162 /
7acd033e**, SHA-256
**a9a4bd48f713226cb632e8f22ebdd7337c268c9a256f0bb77581aac8db2c9056**.
Its historical approved flag does not authorize or identify candidate 10976.
The current connection cannot write control/configuration/evidence/release
paths or read the root-only installed upgrade helper.

#### Exact remaining release handoff

The existing privileged release process must obtain a fresh 10933 private
configuration/reference/unit/helper/state/ledger/writer baseline and **global**
readiness, then seal the candidate 10976 validation/review/rollback/configuration
and control plan. Historical 10922-bound preparation scripts cannot be rerun
unchanged or have their evidence relabelled. Once those gates pass, use the
existing Azure 196 statePreservingUpgrade with exact source 5ccb5ece, then verify
the deployed receipt, public runtime/frontend and ordinary Assignee screens.
Do not queue Azure 196 while its installed plan still points to 10933.

This release preserves existing authorization mode and integration settings.
General Assignee-checkbox enforcement and WhatsApp activation remain pending.
No privilege/permission change, live release, timer action or message send
occurred.

All files below are in /srv/abit-dev-linux/support-portal-dev/logs:

| Evidence | SHA-256 |
| --- | --- |
| support-assignee-candidate-10976-byte-verification.json | 20abd582b0e057ea389d19ac60bc90fd111a4f220bf5d2362985ebd23e6721d1 |
| support-assignee-dashboard-approved-release-capability-20261204T202151Z.json | c648c8dbc67ec427c0684c3573b04e0b5048242d29a17ecccc29cc577d6c11cd |
| support-assignee-10976-privileged-preparation-handoff.md | 52f525cb06845907e384eeffdfdec58e5ccbe2063493da7ea9e51f7be9f8aa7f |
| support-assignee-candidate-10976-download-verify.py | c14dfc042e698a16f1c1c42baf29f583b817b044358213b839ae0a6ab76cc470 |

Normal scoped timer/health read:
support-assignee-dashboard-release-preflight-2026-12-04T20-20-43-296Z.json.
The immutable prior completed review retains SHA-256
36f92992e839dcaf3589a68800b2d8ccf2bfc22d45880ceb8d0bd684532206f0;
this later checkpoint supplies the full byte verification and explicit owner
release approval without rewriting its historical observations.

## Assignee Dashboard/Reports production release — 5 December 2026

**Production release completed.** The owner's repeated `live kro` and
`pehle kesay live kia hy wese kr do` authorize this exact Dashboard/Reports
release. The existing Azure 196 state-preserving process deployed validated
candidate **10976 / artifact 6196 / 5ccb5ece927480a80cb292e9864f605b5bd7554e**.
[Deployment 10980](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10980)
**succeeded at 01:20:45 Asia/Dubai, 5 December 2026**.
The root release receipt reached **LIVE_STATE_PRESERVING_UPGRADE_VERIFIED**
at 01:20:32 Dubai. No application source changed during this release preparation.

### Corrected access finding and actual preparation

The earlier access-blocker conclusion relied on connector metadata reporting
`sudo:false`. A direct existing-policy check established that the connected
`jimran@abitcons.com` identity already has passwordless sudo; an actual
`sudo -n /usr/bin/id -u` returned 0. No account, ACL, group, sudo policy,
credential or service infrastructure change was made to obtain this access.
The earlier capability/handoff records remain historical evidence; their
conclusion that no authorized privileged route was available is superseded.

A fresh root baseline at **00:51:48 Dubai** verified the actual prior 10933
configuration, units, references, state file identities, sole timer writer and
global zero-work state. Existing ledger records and settled reconciliation
evidence were preserved. The full candidate archive, all 3,493 manifest files,
source/manifest/content digests and exact Azure evidence were reverified.
Root sealed the exact candidate release, validation, technical/owner review and
rollback review. This reused the tested installer and existing rollback
contract; it does not claim a new recovery rehearsal.

The newly sealed runtime configuration changes release/source bindings and
their exact derived reference hashes. It preserves the existing native
authority, legacy enrollment mode, messaging settings, Assistant reference,
session and application databases, sole timer ledger and owner lock, and
published native/PWA assets from apps 10897. No candidate DEV publication was
activated.

The existing exited oneshot release controller was reset only after confirming
zero process IDs, no stop hooks or stop-propagation relationships. Installing
the reviewed helper and exact new plan preserved all application service PIDs.
Root backups and an exclusive installation receipt were retained. One Azure 196
queue request then invoked `statePreservingUpgrade`; it was not retried.

### Live release and state preservation

Installed release:
`/opt/abit-support/releases/build-10976-5ccb5ece`;
release ID `support-prod-20261205-5ccb5ece`.

The successful root receipt verifies production/backend identity, transport,
public origin, same ledger, package assets, DevPulse retirement and zero-work
gate; `noUserTimerPaused=true`, `stateReimported=false`,
`applicationsReseeded=false`, and `capabilitiesExpanded=false`.

An independent read-only state comparison, before interactive browser reads,
passed **27 checks**. All prior portal/session table row counts, column metadata
hashes and row hashes were preserved with the same database inodes. The only
new table is the expected empty `support_assignee_policy_reviews` in
`sessions.sqlite`, with its exact five columns and composite primary key.
Enrollment rows remained unchanged. Messaging remained revision 1, all three
switches off. The ledger/owner identities, exclusive new writer, stopped prior
writer, original fence and settled global time were verified.

The state verifier's remaining `nativeScopeUnchanged` assertion compared the
entire native-scope object and therefore rejected the approved derived
`clientScopeSha256` change. Its original failed receipt is preserved.
A separate pinned read-only reconciliation reproduced both hash contracts:
raw reference-file hashes and the runtime Node `JSON.stringify` digest.
It proved that the client-scope file differs **only in sourceRevision**
(7acd033e to 5ccb5ece), and nativeScope differs **only in the corresponding
re-derived clientScopeSha256**. All permission, project, user and review fields
are identical. Reconciliation passed; no configuration or database repair was
performed. The baseline covers table column metadata and rows, not a historical
full DDL/index/trigger snapshot.

### Browser readback

At **01:28:43 Asia/Dubai**, the existing normal Ruman Admin browser session
verified production **10976 / 5ccb5ece** through public health and build metadata.
Fresh public HTML and the loaded document referenced the exact tested bundles:
JS `index-CyqUuE2t.js` (280,899 bytes, SHA256
`b15caf8454faacb03b53d077134426ff5d3cd4d7d3a54e83dc4e0efa525a2dd0`)
and CSS `index-U4Qvgskp.css` (150,251 bytes, SHA256
`81a840b6cc2f15f7351a6c1b533cd8cd551948aa5e0ff73e3acb107dd45d5022`).

Normal Overview, My Tasks and Applications responses were all **HTTP 200**.
Actual visible My Tasks and Applications navigation was verified. All 106
returned personal tasks were uniquely identified and assigned to the
authenticated Ruman ERP User. The catalog explicitly reported **partial**
with 9 missing task IDs; this is not a complete personal task total and no
missing rows were invented or repaired. Applications returned 4 applications
and 5 canonical unique eligible owners, with Kamran present exactly once.

This is an actual existing **Ruman/Admin** readback, not a Kamran password login
or live non-Admin role-isolation test. Ordinary Assignee behavior remains covered
by the exact-build Azure tests and selected visual evidence, together with the
owner's prior normal STAFF-login screenshot.

The first two readback attempts were stopped by their overly strict treatment
of blocked background analytics POSTs. The first tab-close acknowledgment
preceded target-list propagation; a subsequent independent inventory confirmed
that temporary target was absent and the original tab was preserved.
Both failed receipts remain unchanged. The final reviewed verifier continued
only after blocking exact known analytics destinations and waited for actual
tab closure. It issued no non-read request: one same-origin RUM POST was
blocked, no unexpected destination occurred, its temporary tab closed, and
the original tab/session/context remained intact. No role injection, cookie,
authentication header or session-storage extraction occurred.

Final browser receipt:
`support-assignee-postdeploy-browser-readonly-10976-2026-12-04T21-28-43-146Z-0db9ebe6-fe3b-4216-8663-e73570019845.json`,
SHA256 **222f933fdfbfc84c2fe76aaa173d54b1893efb6785ed6207936aa29f5042a752**.
The preserved earlier receipts have SHA256
**d453062230fd4a22239322c5a11da7d9f0c986d7bf14ddc57ff0a2e16f9de25f**
and **2b7d4cd891d649aa8b74c02664f069ed1026ea1257b55e05636982825da6a054**.

Live ordinary-Assignee routes:
[My Dashboard](https://support.abit.ai/#support-portal/STAFF?view=dashboard)
and [Reports](https://support.abit.ai/#support-portal/STAFF?view=task-reports).
These require the actual eligible Staff session; the URL does not grant a role.

### Evidence custody

Root-owned evidence is retained under `/opt/abit-support/evidence`:

| File | SHA-256 |
| --- | --- |
| final-validation-10976.json | dd774d153abc47986ae2c39afff6b5912bbf552ccb3a7fd9bf3c7c666837d9af |
| support-state-preserving-review-10976-5ccb5ece.json | 6cdcd12a65e4ecb939902a94d76f70fd0d5cc106981765f376962b85ccae2666 |
| support-state-preserving-rollback-review-10976-5ccb5ece.json | c42b81179734e15d594be89c10ff59114f2c52d316b896d0348a264d4b13cb91 |
| support-assignee-plan-10976-5ccb5ece.json | ec8b2232e5c83c09be9b0f2d3760129211b4fbe3f704a37e861718bf00e9f457 |
| support-control-installed-10976-5ccb5ece.json | b896936008487b6e367f13a26b448594f956f6f2b26ae758c0885594c837bb95 |
| production-state-preserving-upgrade-10976-5ccb5ece.json | 507bac4b8ced422a07e4dacfdcd5775c7d6746959cfea73f17d82de8731f0955 |

Additional receipts in the existing operational logs directory,
`/srv/abit-dev-linux/support-portal-dev/logs`:

| File | SHA-256 |
| --- | --- |
| support-assignee-release-baseline-10933-20261205.json | 77ecfef3ca7af973656042a36bffac7a73b3a3b8f578e4851821c9b7b45d138c |
| support-state-preserving-upgrade-queue-10976.json | 9a2e193c822cf227be01a1b684560f1c59ef70e2fc48443dbc07cb1eff135e0b |
| azure-state-preserving-upgrade-10980-build.json | 6c6c8b44f37b4fe0b89be123a7a8262fce659c1be2088744eabff5c73ccd1e35 |
| support-assignee-post-deploy-state-10976-20261205.json (original assertion failure retained) | 97ec8455750eff83619af803ac26688e9d38557d3c52fda29f19187dd3159219 |
| support-assignee-native-scope-reconciliation-10976-20261205.json | 60f3c2f3fe2b866d0dea6588baaae53b32b75a338531fbc8e63e36e63002c98e |

The exact Azure 194 validation remains **1,359/1,359 passed**, workspace 24/24,
login 10/10, immediate-login 5/5, assignment 5/5 and installed-preview 10/10.
Automated component captures 44/44 and 16 selected visual reviews remain the
ordinary-Assignee UI/role acceptance evidence for this source. No local build
or source test suite was run during deployment.

### Scope retained after this release

This release makes the personal Dashboard and general task Reports available
with My Tasks and DevPulse. The current owner's Kamran STAFF screenshot remains
the normal-login evidence; deployment verification does not invent a password
login or inject an Assignee role.

General checkbox-enforced authorization remains inactive under the existing
legacy mode; the new policy-review table is empty and no enrollmentsFile
reference was added. WhatsApp sender activation remains pending, with all
messaging switches off and no messagingConfigurationFile reference. No ERP User
or role update, timer command, real-recipient message, or unrelated application
deployment was performed during this release.
