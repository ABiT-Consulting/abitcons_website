# W04 isolated DEV integration

Repository: ABiT-Consulting/abitcons_website. Branch: dev/support-v2-w01-20261201.
Starting checkpoint: 42506a76337e5856fe011300f8db4daf86799aaf, Azure definition194/build10721/TestRun1001808, 92 passed.

## Integrated candidate behavior

The existing ERP authentication boundary now governs application settings. Every catalog request requires current Admin capability. Create, edit, archive and project-mapping changes verify the current native Company, active Project.company mapping and eligible exact Staff/Admin owner. The current Admin is checked again after asynchronous native reads and immediately before the synchronous registry mutation. Browser roles, origin, Company and Project cannot confer task attribution permissions.

The Admin workspace has an Applications view using existing styling. It supports create, edit, archive, owner/category/company/project selection and explicit change reasons. Stable code and Company are read-only after creation. The protected Unclassified row is display-only. Revisions come from the controller's captured server state; conflicting or uncertain saves require catalog reconciliation and are never automatically retried. Catalog responses must carry the same current verified Admin identity. Role/session loss clears all registry data and drafts.

Client dashboard renderer, index.html and both existing CSS files are byte-identical to b434c039. Staff registry navigation is hidden from Client and ordinary Assignee identities. This source comparison is not a substitute for an authenticated Client browser regression.

## API and scope

- GET /api/support/applications: Admin catalog plus current categories, eligible owners, ERP companies and active project options.
- POST /api/support/applications: Admin create with code/name/category/owner/company/projectIds/reason; returns 201 and the accepted application.
- PATCH /api/support/applications/:id: Admin revision-checked mutable fields and reason; stable identity and Company cannot be changed.
- GET /api/support/tasks/:id/application: Staff-only, with the exact current task-access guard; returns the existing primary attribution and eligible applications.
- PATCH /api/support/tasks/:id/application: Admin-only, deriving Task, Project, Company and origin on the server. INTERNAL requires an explicit eligible application. Scope changes and stale revisions are rejected.

New JSON command bodies are limited to 64 KiB and application/json. Malformed input, oversized input, unsupported methods and forged fields are denied before registry writes. No new ERP custom fields or live migration are applied.

## Deliberate integration boundary

The candidate registry uses the already existing SQLite interface. This does not identify the actual deployed database engine. Native provider/schema and migration reconciliation remain W01 prerequisites for activation.

Client ticket creation is unchanged in this package. Its application binding will be integrated with W06's durable intake intent, so W04 does not introduce a new fallible step after an existing ERP Task has already been created. W05 must bind and require the application during internal creation. W10 must call the immutable snapshot adapter from the authoritative time writer. W12 must reconcile actual report totals against stored snapshots; W14 owns migration reconciliation and rollback rehearsal. Those workflow acceptances remain open.

The Admin task-attribution API is implemented, but a dedicated internal-create/task-picker UI belongs to W05. Do not describe registry helper tests as a completed native timer or device workflow.

## Validation

New synthetic tests: 19 registry/history cases, 16 service/HTTP access cases and 12 Admin UI/controller cases. Fixtures use synthetic ERP sites, temporary databases and intercepted fetch; no real messages or native business writes are permitted. The existing 92 tests provide regression coverage for the shared service/UI changes. Execute the combined suite only through the existing isolated Azure validation definition194; record its actual committed revision, build result and native test-run readback in TASK-2026-06502.

Remaining final acceptance: installed DEV native Company/Project/User permissions, authenticated Admin and unchanged Client browser journeys, complete reviewed legacy attribution, W01 deployed-source/schema reconciliation and the W05/W06/W10/W12/W14 integration checks above. W04 remains Pending Review until its required integrated acceptance is verified. No production release, DNS change, actual ERP time posting or real-recipient messaging is included.
