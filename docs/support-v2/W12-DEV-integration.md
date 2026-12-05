# W12 DEV reports and voice/text integration

Package: W12 / TASK-2026-06509. Specification v2.0 acceptance: T26. Dependencies: W05, W10 and W11.

This checkpoint implements candidate source and focused Azure test cases. It is not an installed native ERP acceptance result, a verified microphone/device result, or a production deployment. ERP status remains Working until the full package acceptance is satisfied.

## Reused source

The unchanged DevPulse report-period and interval helpers and its locally hosted pdf-lib bundle are pinned in server/vendor/devpulse/W12-PROVENANCE.json. The report service imports only the applicable pure helpers; it does not expose the old leader/management product roles.

The existing DevPulse voice-agent, speech-transcription and browser recording files were inspected read-only. Their account verification, central relay route, structured response parsing and two-tap recording contracts are the reuse reference. The Support planner adds a separate site/user/project context, exact command schemas and the existing Support manual authorization boundary. Importing the original voice-agent wholesale would load its DevPulse configuration and action handlers, so Support uses the reviewed transport contract without changing that application.

No existing DevPulse/Hafilat application, running relay, browser, profile, token permissions, or existing timer database was changed by this package.

## Report source and authorization

server/support-time-reports.js exports createSupportTimeReports({erpSite, providers, clock, pageSize, maxPages}), returning read(scope, filters), csv(report) and pdf(report).

Filters are scope OWN or TEAM; inclusive from/to Asia/Dubai dates; optional userIds, projectIds, taskIds, applicationIds, categories and states. States are DRAFT, SUBMITTED, PENDING and NEEDS_REVIEW. An ordinary Assignee can read their own report. TEAM and other users require current Admin authorization; no separate Team Lead role is introduced. Authorization and native schema are rechecked after reading all pages.

The providers must supply:

- authorize(scope, filters): verified canonical site/user, current isAdmin and complete allowedUsers.
- listEmployees(scope, {userIds}): complete native Employee identities including exact user_id and company. Multiple Employee/company mappings per selected user are supported; a missing mapping is an explicit unavailable result.
- readNativeTimeSchema(scope): current reviewed native timeZone, hoursPrecision and schema revision.
- listTimesheetsPage(scope, {employeeIds OR userIds, offset, limit, fromNativeDate, toNativeDate, docstatuses:[0,1], orderBy:"name asc"}): real native rows and optional actual total. Query native start_date <= toNativeDate and end_date >= fromNativeDate.
- readTimesheet(scope, id): complete native document and child time_logs.
- readPending(scope, {userIds, startMs, endMs}): complete immutable local SaveIntent allocations and separate unvalidated manual exceptions.
- resolveAttribution(scope, {sheet, line}): optional exact immutable application/UTC proof, or null for Unclassified.

Pagination uses stable native IDs, repeated-page/duplicate detection and a clear failure at the configured safety ceiling. No failed native read is converted to an empty successful report. A native document that is cancelled during read is explicitly counted and excluded. Other unexpected native state/owner/company/interval changes fail closed.

## Native time, totals and historical attribution

Read-only metadata on 2026-12-02 established erp.abit.ai time_zone America/Adak and float_precision 3. This is the native storage interpretation; business report periods stay Asia/Dubai. The adapter takes the fresh reviewed schema from its provider and never hardcodes the site as Dubai.

Durations are exact UTC interval seconds. Native hours must agree with the interval at the reviewed precision. Native decimal-hour conversion and its rounding difference are shown separately. Ambiguous/nonexistent daylight-saving values require independently verified frozen UTC evidence or return unavailable; no guessed offset is used.

Report totals distinguish:

- Recorded Draft seconds.
- Submitted seconds.
- Pending immutable SaveIntent seconds.
- Needs Review immutable SaveIntent seconds.
- Native verified seconds: Draft + Submitted only.
- ERP stored decimal-hour conversion and rounding difference.

Pending/NeedsReview are never added again to native verified time. If a fully verified native document already covers a pending local intent, exact owner/task allocation totals must reconcile before it is omitted from the pending projection.

Historical application IDs, names and categories come from immutable Support bindings and full native readback. A free-text description alone is not application authority. Legacy native records without verified attribution remain Unclassified. Renaming or reclassifying a current application does not rewrite historical group labels.

## Read-only same-ledger adapter

server/support-time-ledger-reports.js exports createSupportTimeLedgerReports({erpSite, store, nativeWriter, authorize}). It enforces nativeWriter.usesStore(store) and returns:

- readPending(scope, {userIds, startMs, endMs}).
- resolveAttribution(scope, {sheet, line}).

The adapter reads the existing support_timer_saves table, frozen single/independent bindings, W11 shared/manual bindings and native UTC segments. It creates no tables and performs no writes. Body hashes, exact company/Employee, task/project/application bindings and conserved segment durations must match.

resolveAttribution first proves the actual native lifecycle is Draft or Submitted, then uses the same full-field native matcher as the sole writer. Its local comparison normalizes only the copied docstatus field to the writer's Draft expectation; the actual native docstatus remains in the returned report proof. This is read-only report attribution, never a Draft write acknowledgement, and never promotes any SaveIntent state.

Known native ID conflicts and two native IDs for the same correlated intent fail closed. A lost acknowledgement can be located by the exact private correlation, but only a whole-document match supplies authority. Unmigrated stopped legacy time produces an explicit incomplete result instead of disappearing as zero.

Unvalidated W11 manual requests are exposed as exceptions with the scoped user, request ID, reported duration and safe error code. They have validated:false, appliesTo:SELECTED_USERS_AND_PERIOD and no accepted/native/Pending seconds. Report hasUnvalidatedTime, CSV and PDF show these exceptions. No application/task attribution is invented for their unverified duration.

## Exports

Both exports consume the same complete authorized report object and retain its reportHash, exact filters, totals, rounding evidence and exceptions. The integration owner caches a permission-checked report snapshot for matching CSV/PDF downloads rather than rereading live data independently.

CSV is UTF-8 and quotes every text value; leading spreadsheet formula characters are escaped. PDF uses the unchanged existing pdf-lib bundle, paginates the rows, shows all four recording states and includes the exact authorized report JSON as an attachment. Its metadata contains the exact totals, filters and exceptions.

The Unicode PDF candidate uses pinned Noto Sans/Noto Naskh Arabic, fontkit shaping and bidi layout with logical ActualText, grapheme wrapping and exact snapshot attachment. See W12-Unicode-PDF.md and its Azure fixture evidence. Unsupported font coverage and hidden direction controls remain explicit PDF_EXPORT_UNAVAILABLE outcomes; UTF-8 CSV remains available. Azure visual review and installed multilingual parity/device evidence remain required; source presence is not acceptance.

## Voice/text command boundary

server/support-report-intents.js exports parseSupportIntent, createExistingSupportRelay and createSupportVoiceTextWorkflow.

The existing central route is http://127.0.0.1:8810/chatgpt-relay. The client calls GET /account, then POST /relay with the existing verified account ID, configured chatgpt_project_id and a separate thread derived from the canonical ERP site/user/project. It consumes the existing bounded NDJSON stream and accepts only a successful completion in the exact configured Support project.

The factory requires providers.projectId. A reply from another g-p context is denied even when structurally valid. No new browser, profile, relay or externally hosted alternative is created. A timeout/uncertain Send outcome is not automatically resubmitted.

createSupportVoiceTextWorkflow({db, erpSite, providers, clock}) returns:

- interpret(scope, {requestId, channel:"text"|"voice", text}).
- execute(scope, {requestId, planHash, confirmed}).
- status(scope, requestId).

providers.authorize must return current verified staff/Admin identity. providers.catalog returns complete canonical taskIds, startableTaskIds, manualTaskIds, projectIds, applicationIds, timerIds, assigneeIds and reportUserIds. providers.plan returns the same exact site/user/request/project and namespace abit:support. providers.executeManual must declare supportsIdempotency:true and invoke the same protected manual APIs as the normal staff UI.

Allowed plans are REPORT, START, PAUSE, RESUME, STOP, SHARED_START, INDEPENDENT_START, MANUAL_TIME, INTERNAL_CREATE, ASSIGN, REASSIGN or CLARIFY. Exact IDs and current eligibility are rechecked before execution. Assignment/reassignment uses W07's current lowercase SHA-256 expectedVersion, not an integer. A model response cannot grant Admin authority. A write needs the exact reviewed plan hash and explicit confirmation. Reports use the same current Own/Admin report boundary.

The durable command table stores request/input hashes, structured plan and bounded scoped receipt. It has no raw text/transcript column. Duplicate execute cannot dispatch a second business command. Unknown outcomes remain Pending. An optional providers.reconcileManual performs read-only receipt lookup by the original operation key, never replaying the command. Current authority is checked before cached/recovered results are disclosed.

English, Urdu and Roman Urdu reach the same exact manual command path. The test fixture demonstrates language-independent dispatch and transcript exclusion; it does not claim live speech recognition accuracy.

## Existing speech adapter contract and current access gap

Read-only DevPulse reference:

- speech-transcription.mjs exports readSpeechAudio(req) and transcribeSpeech(ctx, audio, language, executor).
- Existing route: POST /api/time/speech/transcribe, authenticated DevPulse ctx.user.
- Languages: en-US and ur-PK. Audio: WebM, Ogg or MP4, minimum128 bytes, maximum2 MB.
- Existing offline Python reference: /srv/abit-dev-linux/abit-ai/venv/bin/python with the existing scripts/transcribe-speech.py. Concurrency and per-user burst limits are already implemented.
- public/speech-fallback.js owns the existing MediaRecorder two-tap recording/stop and bounded chunk behavior.

Support must bind this through an explicitly reviewed staff-scoped adapter and keep recognized text only in memory until it enters the existing planner. Browser microphone consent and actual Windows/Android/macOS/iOS behavior remain device acceptance. The original DevPulse authenticated route must not be called with a fabricated account.

The integration owner observed PermissionError under the approved MCP execution identity for the existing relay reference /srv/abit-dev-linux/relay-runtime/secrets/relay.token. No alternate credentials, permission change, secret copy or account impersonation was attempted. The runtime owner must provide an approved application-readable reference through the existing configuration route and pin the Support project context. Until then planner/voice configuration remains unavailable and manual controls remain usable.

Raw speech/transcript is not stored in Support's command table. Any retention inside the existing central relay conversation is a separate infrastructure policy; the application does not falsely claim that remote conversation history is deleted.

## Focused verification and remaining acceptance

New focused tests prepared for Azure:

- tests/support-time-reports.test.mjs:14 cases.
- tests/support-time-ledger-reports.test.mjs:9 cases.
- tests/support-report-intents.test.mjs:15 cases.
- tests/support-internal-integration.test.mjs:6 additional W12 cases through the actual service/HTTP, timer and native-provider adapters.

They cover complete pagination, native Adak/Dubai conversion, precision rounding, Own/Admin denial, immutable historical attribution, same-ledger Pending/NeedsReview projections, full Draft/Submitted native proof, duplicate correlation, unvalidated manual exceptions, export parity, formula injection, exact command context/version, concurrent requests, uncertain outcomes, read-only recovery, revoked authority and denied relay references.

No local build/test command was run. Azure build/run IDs and actual results are recorded by the integration owner. The source checkpoint is not itself T26 acceptance.

Remaining required evidence: installed DEV native Employee/company and authorization mapping; sole-writer ledger configuration; native ERP Draft/Submitted and local pending reconciliation on the intended environment; unchanged authenticated Client regression; actual filtered on-screen/CSV/PDF parity including approved multilingual PDF font; approved central relay/Support project reference and speech adapter; real microphone English/Urdu/Roman-Urdu and device tests; relevant W01/W10/W11/W14 gates. Production and real-recipient messages remain separately approved.
