# W05 isolated DEV integration and exact acceptance limits

Repository ABiT-Consulting/abitcons_website; branch dev/support-v2-w01-20261201. Starting checkpoint 7cd9af474d26a527749bff206382a6fd4310a8b3, Azure194/build10722/TestRun1001809, 139 passed.

## Reused implementation

The personal catalog and durable create/start orchestration adapt the existing preserved DevPulse assignment-catalog.mjs, time-choices-cache.mjs, task-create-start.mjs, server.mjs and time-session-service.mjs references. Original DevPulse source, dirty changes and services are untouched. The prior source archive is /srv/abit-dev-linux/tmp/support-portal-w01-20261201/reference/devpulse-dirty-source-snapshot.tar.gz, SHA256 0e0a15d9ff5fa07cf5902c54627b10174fecae9feb4527c352ba23f4f7f55688. Detailed provenance and module contracts are in W05-catalog.md and W05-internal-create.md.

Support exposes only Client, Assignee and Admin roles. DevPulse manager/leader/management scopes and email normalization are not copied as product permissions. Both Admin and ordinary Assignee personal catalogs use the exact current canonical ERP user and native Open ToDo rows. Project metadata never grants another user's task or timer. Creation projects require exact native Open Project assignment or current own Task assignment; Project._assign display metadata does not grant creation here.

## Shared personal catalog

GET /api/support/my-tasks retains compatible existing task/project cards and adds catalog containing the common revision, schema, completeness, freshness, errors, missing references and normalized rows. The internal creation picker receives the same personal catalog. My Tasks filters operate only on these rows; Admin's personal preview displays catalog warnings. Future timer/manual/shared pickers must consume this same contract.

Every native page is read and Task/Project IDs are fetched in byte-bounded batches adapted from DevPulse. Malformed, repeated or failed pages cannot become a successful empty list. Missing references produce incomplete/read-only results. The service requests fresh data with stale fallback disabled; role/principal is checked again after the read. The inherited 20,000-row-per-query safety bound remains explicit and produces an error, not truncation; it is not a validated capacity target.

Rows include Task ID/title/project/company/application/origin/status/priority/due date and own-time evidence. Missing application mapping is explicitly unmapped; an unpersisted attribution is not invented. Missing own-time integration is null/unavailable, never zero or a Task-wide total. Closed, held and Pending Review tasks cannot be advertised as Start-eligible. The service also disables Start unless the authoritative timer adapter is available.

## Internal creation and recovery

New Staff-only UI and API routes:

- GET /api/support/internal-task-options
- POST /api/support/internal-tasks
- GET /api/support/internal-tasks/:requestId
- POST /api/support/internal-tasks/:requestId/retry

Ordinary Assignees self-assign. Admin may select a current eligible Staff/Admin recipient. Every mutation verifies current identity, permitted project, native Company/Project state and active application mapping. The application is re-read after asynchronous checks and immediately before native creation. Company remains separate from Client Customer. Internal task origin and visibility are determined by the server.

A stable site/creator/request key and payload hash are committed before native Task creation. The returned ERP Task ID is persisted before private WorkItem binding, application attribution, native assignment/readback or Start. Leases, late acknowledgements, restart and explicit stage retries preserve that identity. A known Task is never re-created because assignment or Start failed.

Native assignment reuses frappe.desk.form.assign_to.add with notify:0. Exact Open ToDo readback determines success. A durable operation guard records both dispatched assignments and already-present native auto-assignments. Uncertain retries only read back; they never blindly send another assignment or reopen a revoked ToDo. A definitive native denial may therefore require authorized ERP correction/review before the existing request can finish; creating a replacement Task is prohibited.

Create and Start outcomes are separate. Start checks the creator's current native assignment using verifyOnly and cannot recreate that assignment. An uncertain timer response requires a verified idempotent adapter and the same operation key. The default service has no authoritative timer adapter and creates no second timer/Timesheet ledger. Its UI offers Create Only when enabled; unavailable Create & Start is not presented as working.

Browser recovery saves the same principal's request ID, original payload and known Task ID in session storage, without authentication tokens. After an uncertain submission, it reads the existing request. Only a verified404 with no known Task ID permits resending the identical original payload and ID. A new request key is never substituted. Stored receipts are not disclosed by authority-denied responses; an authorized creator can read prior outcomes even after application archival.

## Installed prerequisites and write boundary

Internal native writes default OFF. SUPPORT_INTERNAL_CREATE_ENABLED=1 is an operator setting for a reviewed, authorized target only; the ordinary browser cannot set it. Synthetic Azure fixtures explicitly enable isolated fake ERP providers. No live environment setting or native Task/assignment was changed in this implementation.

W01's ERP metadata inventory found no custom_support_* Task correlation field. This candidate therefore does not invent a deployed field or recover an uncertain Task by subject. A lost Task creation response stays UNCERTAIN with a durable request and no second POST. Exact native correlation or documented manual ERP reconciliation is required to recover an unknown ID; the generic resolver interface remains unconfigured. W06 owns durable Client intake correlation/migration.

Full activation also requires W01's actual installed source/provider/schema and Client baseline, W03's reviewed Client-visible migration and native attachment ACL acceptance, and W04's reviewed application mappings. Adapt candidate SQLite persistence to the proven installed engine before migration if needed.

The authoritative Support-to-DevPulse timer/own-time adapter is specifically missing at server/index.js -> createErpSupportService({rootDir}). The tested injection interface is internalTaskTimer with available/supportsIdempotency/start and optional readOwnTime; it must connect to the chosen existing writer and current approval/assignment policies in W10. Passing a fake adapter in tests is not native timer acceptance.

## Verification scope

New synthetic coverage:16 catalog cases,24 orchestration/restart cases,18 UI/recovery cases and18 service/HTTP cases (76 new cases in total). Existing shared-service/Client authorization regressions are included in Azure definition194. Client renderer, index.html and CSS must retain byte parity with b434c039. All actual results must be read from the native Azure build/test run for the committed revision.

The first W05 run, Azure10725/TestRun1001814 at 56226a0, reported213 passed and1 failed: a request without headers raised500 instead of401. The correction makes missing authentication fail with401 and adds a built-in Administrator regression: only its own verified ERP session can satisfy self-owner/self-assignee selection, while another Admin cannot inherit that session. The corrected revision requires a new native Azure result.

W05 remains Pending Review after synthetic validation. T09 still requires actual own-time data and every later picker; T10 requires installed DEV Create Only/Create & Start and native Task/assignment/timer readback. Authenticated browser/device evidence is pending. No source helper, successful build or simulated timer receipt constitutes deployment or full acceptance.
