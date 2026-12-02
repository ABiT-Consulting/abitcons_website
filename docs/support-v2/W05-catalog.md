# W05 personal assignment catalog — candidate implementation

Package: W05 / TASK-2026-06503. Specification acceptance: T09/T10.
Repository: ABiT-Consulting/abitcons_website.
Branch: dev/support-v2-w01-20261201.
Starting checkpoint: 7cd9af474d26a527749bff206382a6fd4310a8b3; root verified Azure194/build10722/TestRun1001809 with 139 passed.

This module is an isolated DEV read model. Its presence is not deployed-source verification, native ERP acceptance, a completed internal-create workflow or a timer implementation. W01 live source/provider/schema and authenticated Client baseline remain open. No Client renderer, DevPulse source, database, assignment, timer or external message is modified by this module.

## Reuse provenance

Existing W01 reference audit:
- /srv/abit-dev-linux/tmp/support-portal-w01-20261201/reference/W01-reference-foundation-audit.md
- /srv/abit-dev-linux/tmp/support-portal-w01-20261201/reference/devpulse-dirty-manifest.json
- /srv/abit-dev-linux/tmp/support-portal-w01-20261201/reference/devpulse-dirty-source-snapshot.tar.gz

Preserved archive SHA256:
0e0a15d9ff5fa07cf5902c54627b10174fecae9feb4527c352ba23f4f7f55688

DevPulse original checkout /srv/abit-dev-linux/abit-devpulse is on master at 2b8d1e82942ac4bf84407d63d06287260dfd7ba3 and contains unrelated modified/untracked work. HEAD alone does not reproduce the reference implementation. The recorded catalog worktree /srv/abit-dev-linux/abit-devpulse-consistency-20261117 is at 945b11d5bd7faec40974b6fe450057b2320b5e8b. Original work remains untouched.

On 2 December 2026, bounded read-only SHA256 comparison confirmed these four current source files still exactly match the preserved December 1 manifest:

| Source in original DevPulse checkout | SHA256 |
| --- | --- |
| assignment-catalog.mjs | eba042776090efcae43ed0b0cc7d675e74f41d8139c898bc54cf29e9d6689d48 |
| task-create-start.mjs | 823986e3e26598e61a62ccb750c91e85a9b125513118607ddeeed5d45292c221 |
| server.mjs | 53ef04e40ffc98226ee79eba69f3d282fe1b18b3d598bdafcf81a399920c00d5 |
| time-session-service.mjs | 1eeab098fc40762a6ffa07b9c0cb5f2cb5b6f3489c15598eda8a476bf246a47e |

The new module adapts AssignmentCatalog.read/load, its scope/revision/single-flight cache design and byte-aware task lookup batches. Explicit cached/degraded read-only behavior and invalidation derive from time-choices-cache.mjs. It intentionally does not import DevPulse management/leader/manager roles, another writable ledger or _assign-based task grants.

## API

Factory in server/support-assignment-catalog.js:

createSupportAssignmentCatalog({
  erpSite,
  listPage,
  getWorkItem,
  getPrimary,
  getApplication,
  readOwnTime?,
  now?,
  pageSize?,
  maxPages?,
  ttlMs?,
  staleMs?,
  maxEntries?
})

Returns read(identity, { fresh = true, allowStale = true }) and invalidate(erpUser?).

The root service must supply a freshly verified canonical Support identity, recheck current identity after asynchronous reads and use fresh:true, allowStale:false for its authenticated My Tasks endpoint. It must not pass browser role fields as identity. Optional stale behavior is available only to an explicitly authorized read-only consumer; the integrated Support endpoint must not show prior private tasks after an assignment revocation.

listPage(doctype, { fields, filters, orderBy, start, limit }) returns the actual array of ERP records or throws. Do not adapt a malformed/failed ERP response into an empty array. The module owns pagination and uses name ordering, unique native IDs, repeated-page detection and byte-bounded Task/Project queries. It returns a clear error if the configured safety envelope is exceeded; it never reports the truncated set as complete. Defaults are 500 rows/page and 400 pages per query. These are defensive implementation bounds, not accepted business capacity or the D06 load requirement.

getWorkItem/getPrimary/getApplication are synchronous site-qualified local registry readers. Unknown imports remain ERP_IMPORT and unmapped, with no invented persisted Unclassified association. An explicit primary attribution, when present, must match task/site/project/company; its current application determines eligibility. Archived, unmapped, unavailable, wrong-project or internal-system attribution cannot enable Start.

Optional readOwnTime({ erpSite, erpUser, taskIds }) returns:
{ erpSite, erpUser, entries: [{ erpTaskId, seconds }] }

It must use the existing authoritative protected time reader. Exact site/user identity, requested task IDs, unique rows and finite nonnegative seconds are validated. An omitted record, absent adapter or failed verification produces ownTimeSeconds:null and ownTimeStatus:unavailable. Only an explicitly verified zero is displayed as zero. No time database or aggregation writer is created here.

## Scope and data contract

Both Assignee and Admin use exact current Open ToDos allocated to their canonical ERP user. Same local-part email, another user's Task, a completed/cancelled ToDo, Project membership or _assign text cannot grant a Task.

Project options are the union of current own Task projects and exact own Open Project ToDos. Project._assign alone cannot authorize internal creation. Active/closed state and Company are checked in the returned project data; the actual create command still needs fresh authority and business validation.

The catalog contains:
- erpSite, erpUser, schemaVersion and a stable scope-bound revision;
- status complete/incomplete/error, complete, freshness, readOnly and verifiedAt;
- tasks, projects, missingTaskIds, missingProjectIds, unlinkedTaskIds and sanitized errors;
- counts that distinguish assigned references from available returned Tasks;
- explicit own-time availability.

Each available Task row has id/erpTaskId/title/projectId/projectName/company/description, application or null, applicationStatus/primaryRevision, origin/source/status/priority/dueDate/updatedAt, available, assignedTo, ownTimeSeconds/ownTimeStatus and canStart/unavailableReason. Application carries id/code/name/category/state/revision. Projects carry id/name/title/company/status/isActive/directlyAssigned/canCreate.

The service wrapper is { ...identity, tasks: compatibleCards, projects: compatibleProjectCards, catalog: fullCatalog }. New My Tasks and picker UI should consume the same catalog.tasks/revision. Legacy card field mapping belongs to the root service; Client screens remain unchanged.

A complete catalog means native assignment and referenced Task/Project coverage was verified. Optional own-time availability is separately explicit. Missing referenced Tasks, missing Projects or unlinked Tasks produce incomplete/read-only results and visible warning IDs. Genuine zero assignments is complete with assignedTasks:0. Failed/unverified upstream reads return error with tasks:[] and assignedTasks:null. A failed read must not be rendered as “no assigned tasks.”

Fresh canStart is only advisory catalog eligibility. The root service forces it false if no verified Support timer adapter is installed. Every timer command must independently revalidate current assignment, current identity, WorkItem approval, application and existing ledger constraints. Cached and stale projections always disable Start and create actions. Explicit stale fallback is also disallowed for a concurrent caller that requested allowStale:false. Authorization failures never fall back to old task rows.

Invalidation prevents an already running read from repopulating or returning actionable obsolete state. Shared results are deeply immutable so one picker cannot mutate another picker's data/revision.

## Focused validation prepared

tests/support-assignment-catalog.test.mjs contains 16 synthetic behavioral cases:
- every page and duplicate assignments;
- personal Admin scope and direct Project authority without task widening;
- Client/noncanonical/cross-site/role-conflict denial;
- missing/unlinked references and ordinary-empty versus upstream-error distinction;
- later-page failure and sanitized error output;
- cached/stale disabling, strict concurrent readers and stale expiry;
- assignment revocation, stable revision and application metadata changes;
- invalidation during an in-flight lookup;
- scoped time values, verified zero and unavailable totals;
- unmapped/archive/project-removal/internal-Unclassified eligibility;
- malformed/repeated/over-limit pages;
- Unicode query-size batching;
- provider filter drift, mismatched local attribution and authorization failure.

Tests are prepared for the existing isolated Azure194 validation path. They have not been run locally. Record the committed revision and actual Azure/test-run result after execution; prepared tests are not passing evidence.

## Remaining W05 integration and acceptance

- Root must wire one catalog/revision into My Tasks and all Staff task/project pickers, preserve ordinary Admin oversight separately and keep personal work personal.
- Internal creation must use fresh project/assignee checks, W03 private INTERNAL mapping and W04 required application.
- Adapt the existing TaskCreateStart durable request boundary, but persist the returned ERP Task ID before assignment attempts. Existing DevPulse createTask returns after assignment verification, leaving a recovery gap when Task creation succeeds but assignment fails. A retry must never create a second Task.
- Installed native Task/assignment write and Open ToDo readback acceptance remains open. GET assign_to.get returned403 in W01; the established readback is native ToDo.
- Create & Start needs the authoritative Support timer adapter and safe Start-only recovery, including preserving the known ERP Task ID if Start fails. Adapter absence is explicit, not a successful workflow.
- Actual provider/schema, reviewed legacy migration, authenticated Admin/Assignee journeys and unchanged Client browser regression remain pending.
- W05/T09/T10 is not complete from this catalog module alone. No production activation, real-recipient message or actual ERP time posting is included.
