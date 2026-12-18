# W04 — governed application registry and historical attribution

## Candidate implementation and acceptance boundary

This module implements W04/T08 application identity and attribution rules in the verified website DEV candidate. It uses that candidate's existing SQLite interface. It does not establish the production database engine, installed backend source or live schema. W01's unresolved production-source/schema and authenticated Client-baseline evidence remains separate.

The service must authorize every administrative operation from the freshly verified ERP identity and must verify the exact ERP Company, owner User and active Project records before calling this registry. Project.company is the ERP Company; a Client Customer is not substituted for Company. The registry does not grant HTTP privileges or make ERP requests itself.

Normal application catalog create/edit/archive and reviewed primary selection are this package's integration surface. W05 internal-task creation, W06 durable Client intake binding and W10 actual time-ledger/ERP recording integration remain pending. The presence of a snapshot helper does not mean native time recording or reports have passed acceptance.

## Stable model

Each application has an immutable site-qualified UUID `id`, uppercase stable `code`, ERP `company`, mutable `name`, `owner`, `category`, `state`, and exact `projectIds`. Codes follow `^[A-Z][A-Z0-9_]{1,63}$`; names are 1–180 characters. Owner, Company and Project identities are canonical nonempty strings up to 140 characters. A real application has 1–200 unique Project IDs.

Controlled categories are WEB, WINDOWS_EXE, ANDROID_APK, MACOS, IOS, PWA, INTEGRATION and OTHER. IOS and PWA remain distinct categories. States are ACTIVE and ARCHIVED. Several applications may map to one Project; one application may map to several Projects within its immutable ERP Company.

The service validates native Company/Project relationships. Registry writes additionally preserve site/company identity boundaries and optimistic revisions. Editing name, category, owner, state or project mappings creates a new audited revision. Removing a Project mapping does not rewrite existing WorkItem primary selections or historical snapshots; that application becomes ineligible for future assignments/time in the removed Project.

A stable system application `system:unclassified`, code `UNCLASSIFIED`, name `Unclassified`, category OTHER is inserted once per ERP site. It is marked `isSystem: true`, has no Company or Project mappings and cannot be edited, archived, deleted or recreated through normal catalog operations. It is omitted from real-application selection by default; include it explicitly for historical review/display.

## API contract

```js
import {
  createApplicationRegistry, APPLICATION_CATEGORIES, UNCLASSIFIED_APPLICATION_ID,
} from './support-applications.js';

const applications = createApplicationRegistry({ db, erpSite: configuredErpSite });
const context = { actor: verifiedAdmin.erpUser, reason: reviewedReason };

const app = applications.createApplication({
  code: 'SUPPORT_WEB', name: 'Support Portal', category: 'WEB',
  owner: verifiedOwner.name, company: verifiedCompany.name,
  projectIds: verifiedProjects.map(project => project.name),
}, context);

applications.updateApplication(app.id, {
  name: 'Reviewed display name', projectIds: verifiedReplacementProjects,
}, { ...context, expectedRevision: app.revision });
```

`APPLICATION_CATEGORIES` is a frozen array of the eight string codes. Public application objects contain `erpSite`, `id`, `code`, `name`, `category`, `owner`, `company`, `state`, `projectIds`, `isSystem`, `revision`, `createdAt` and `updatedAt`.

Other APIs:

```js
applications.getApplication(id);
applications.listApplications({
  includeArchived: false, includeSystem: false, company, projectId,
});
applications.getPrimary(erpTaskId);
applications.audit({ applicationId, erpTaskId, entryId });
```

All mutation contexts require a canonical actor and a nonempty reason of at most 1000 characters. Updating an application requires its current numeric `expectedRevision`. Missing or stale revisions are rejected. Site, ID, code and Company cannot be patched. Native configuration and application/site identity are never accepted as substitutes for authorization.

## One primary application per WorkItem

```js
applications.assignPrimary({
  erpTaskId: verifiedTask.name,
  origin: canonicalWorkItem.origin,
  company: verifiedProject.company,
  projectId: verifiedProject.name,
  applicationId: selectedApp.id,
}, { ...context, expectedRevision: existingPrimary?.revision ?? 0 });
```

The origin, Company and Project must come from current authoritative server evidence. The caller must not forward those fields from an untrusted task request. The registry's composite key permits exactly one current primary selection per ERP site and Task ID. Its WorkItem origin, Company and Project scope are immutable; an unexpected upstream scope change requires reconciliation rather than silently moving attribution.

INTERNAL always requires an explicit real ACTIVE application mapped to the same Company and Project. Unclassified cannot be used for new Internal work. Client/legacy/import work with no explicit selection derives the application only when exactly one active mapping exists for that scope; zero or multiple matches become explicit Unclassified. A reviewed administrative reassignment may select a different eligible application for future entries, with an audit reason and current expected revision.

First assignment accepts `expectedRevision: 0` or omission. Repeating the same eligible selection is idempotent. A different selection requires the current revision; concurrent/stale changes fail. Existing primary selections are not rewritten when the catalog later gains more applications, is renamed or is archived.

A known ERP Company and Project are required even for Unclassified attribution. A legacy task whose native scope is missing cannot be assigned an invented Company/Project merely to pass this gate.

## Historical time snapshots

```js
const snapshot = applications.snapshotTime({
  entryId: stableLedgerEntryId,
  erpTaskId: verifiedTask.name,
  expectedPrimaryRevision: primary.revision, // optional consistency guard
}, context);

applications.getTimeSnapshot(stableLedgerEntryId);
```

The snapshot stores the ERP site, entry/task identity, WorkItem origin and Company/Project, application ID/code/name/category/owner/state, application and primary revisions, capture time and actor. Existing entry identity returns the same snapshot after rename, reclassification, mapping edits, primary reassignment or archive. Reusing an entry ID for another WorkItem or attribution revision is rejected. Database triggers also reject updating, deleting or replacing an existing snapshot.

New time snapshots require an eligible current primary: ACTIVE real application and matching current Project mapping, or Unclassified for non-Internal work. Archive/removal of the mapping blocks new snapshots and leaves historical entries untouched. The time integration must not silently substitute Unclassified to force a failed entry through.

Historical reporting must group ledger durations by each immutable snapshot, not today's category/name. The synthetic tests demonstrate stable historical category totals after catalog reclassification. Actual time amounts and native Timesheet behavior remain W10/W11 responsibilities, reports belong to W12, and migration reconciliation/rollback belongs to W14.

## Rollback and audit

There is no delete operation for applications or historical attribution. Restore an earlier reviewed mutable configuration through `updateApplication()` with the current expected revision and an explicit rollback reason; the revision increases and both before/after states remain in audit. Restore a prior primary application with `assignPrimary()` in the same way. These actions affect future entries and never rewind historical snapshots.

Candidate schema version 1 uses `support_application_schema`, `support_applications`, `support_application_projects`, `support_work_item_applications`, `support_application_time_snapshots` and `support_application_audit`. An unknown schema version fails closed without rewriting metadata. Transactions use savepoints so partial catalog/mapping/audit writes are not committed on failure.

## Verification and remaining gaps

`tests/support-applications.test.mjs` covers generated and site-qualified identity, all controlled categories, canonical input bounds, duplicate codes, exact project mappings, optimistic edits, reserved Unclassified protection, Client/legacy derivation, Internal eligibility, one primary, immutable Company/Project scope, historical grouping, reassignment/rollback, removed mappings, archive, snapshot identity, database immutability, audit and restart behavior.

No local test or build was run for this module. Test execution and results must come from the existing isolated Azure DEV validation pipeline. These registry tests are separate from service/HTTP authorization and native ERP identity/mapping evidence.

Remaining acceptance includes the integrated Admin catalog/permission journey; real ERP owner/Company/Project checks in the intended DEV environment; deployed-source/database reconciliation; reviewed legacy attribution; W05/W06 automatic binding; W10 writer integration and W12 historical report totals; device/platform delivery tests. The registry does not itself produce EXE/APK/macOS/iOS/PWA deliverables or activate production changes.
