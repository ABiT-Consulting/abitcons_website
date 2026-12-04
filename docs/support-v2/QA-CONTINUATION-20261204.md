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

All **8 of 8** progressive-loading checks passed against the exact installed build10933:

- Fresh assigned-task API completed in **402 ms**; **106** usable task rows rendered approximately **434 ms** after request start.
- Historical verified totals arrived in **8.09 seconds**, while the task rows were already usable.
- A selected Task filter, the current My Time view, the exact input node, typed unsaved description and keyboard focus survived the delayed totals response.
- Two focus events coalesced into one normal status read; the completed timer had no running/stopping controls.
- Exact deployed build, actor and stopped timer identity were preserved.
- No non-read business API request or relevant JavaScript exception occurred.
- Only the temporary check tab was closed.

## Assistant transport interruption

One help-only **Interpret request** was submitted; Execute was never invoked. The browser reported `net::ERR_NETWORK_CHANGED` simultaneously for Interpret and unrelated My Tasks total reads. No HTTP application rejection was observed. Before/after build, actor and timer checks passed, with zero native action requests.

The durable application request ID is `c45985eb-3199-457d-87d4-51641eb02d89`. It must be checked through the existing owner-scoped receipt endpoint, not resubmitted. The execution tab had already closed, revealing that the current UI could not retrieve a saved request by ID after reopening. Backend and transport services reported no restarts. The exact cause of the Chrome network-change event remains unverified; this is not presented as a repaired infrastructure cause.

## Prepared follow-up source changes

- Preserve reading position during same-account background workspace refresh; keep intentional tab-navigation and initial-landing scroll behavior.
- Before a new manual time request, obtain a fresh authoritative time/catalog read with a 15-second bound. Preserve the entered draft on validation/read failure. Retain existing uncertain request IDs/payloads and server-side interval/ownership validation.
- Add explicit saved-request recovery using the existing owner-scoped GET endpoint. Recovering a receipt must not automatically Interpret or Execute a command or persist credentials/prompts.

These source changes require exact Azure194 validation and a separately authorized production release. They are not part of live build10933 merely because they exist in the development folder.

## Operational evidence

Evidence remains in the existing `support-portal-dev/logs` location:

- `azure-hotfix-10933-native-ui-reconcile-2026-12-04T15-13-39-366Z.json`
- `support-native-ui-reconcile-attempt-15d5142d-7d68-4ba2-8342-52e1c335ca66.json`
- `azure-hotfix-10933-live-progressive-2026-12-04T15-14-21-851Z.json`
- `support-continuation-native-report-20261204.json`
- `azure-hotfix-10933-live-assistant-2026-12-04T15-14-46-716Z.json`

The original exhaustive build10911 audit and failed Assistant attempt remain unchanged. Current Ruman acceptance is Admin plus Assignee; ordinary non-Admin Assignee, Client, real message delivery and physical device acceptance remain separate. No W package is marked Completed by these narrow checks.

## Additional public HTTP coverage

The prepared 33-case public release check executed on exact build10933. Its original immutable result records **31 Passed, 1 Failed assertion and 1 Blocked**. Current JS/CSS hashes, HTTP redirects/origin protection, malformed-input rejection, missing resources and anonymous API denial passed. The failed HEAD assertion required a positive Content-Length, although the observed response was HTTP200 HTML, no-store, nosniff and zero body bytes. [RFC9110 section8.6](https://www.rfc-editor.org/rfc/rfc9110.html#section-8.6) makes that header optional for HEAD; its absence alone is not an application defect. The original failed result is retained rather than rewritten. The incomplete UTF-8 path produced no complete response and remains an explicit edge-case verification gap.

Fresh normal My Time reads also verified no active single/shared timers and no ledger conflict. Existing QA Tasks06515/06516 were visible and eligible under the current General Work mapping. No new QA Task, assignment, timer or Timesheet was created. The prepared bounded native-mutation preflight remains incomplete, and Create & Start is separately constrained by the existing native notification policy.

Source regressions add six manual-preflight/draft tests, ten saved-request tests, and two bundled workspace cases (19 workspace checks in the expanded suite). These are declarations until exact Azure execution is recorded.
