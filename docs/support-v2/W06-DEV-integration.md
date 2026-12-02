# W06 isolated DEV intake integration

Repository: ABiT-Consulting/abitcons_website. Branch: dev/support-v2-w01-20261201. Verified starting revision7dd0a1bcb9735d2624a91cd18bcabedd5729a61f, Azure definition194/build10728/TestRun1001815:215 passed. This document describes candidate source; W01 has not proved it is the installed backend or that the installed database is SQLite.

## Existing Client contract

The visible Client renderer, index.html and CSS remain unchanged. The existing form still submits subject, project, priority, details and up to five files. A hidden canonical request UUID is added before network dispatch. Browser recovery stores only that UUID, a payload fingerprint and any known Task ID, under the exact verified ERP site/Client/customer scope. File contents and credentials are not copied into this recovery record. Current browser recovery uses sessionStorage: page reload in the existing tab is covered, while closing/clearing the browser session and native-device restart persistence remain explicit acceptance gaps.

The existing POST /api/support/tickets is handled once by support-client-intake-routes.js through support-v2-routes.js. The older duplicate index.js handler is removed. The retired PHP route is not used as a retry destination. Frontend and backend must be activated as a reviewed matching revision: this candidate requires the added request UUID, so deploying its backend behind an older unverified Client bundle is not accepted. Authenticated Client authorization precedes reading the attachment body; the service checks current identity and native Customer/Project/Company again before mutations.

The previous candidate's generic 1MB JSON limit conflicted with the form's five10MiB-file allowance. The dedicated Client handler now enforces a bounded70MiB JSON envelope, then strict per-file10MiB/five-file limits, canonical base64 and immutable file hashes. Other route limits are unchanged. The candidate database is restricted to owner-read/write mode600 because durable file staging requires private payload storage. Retention/encryption/backup decisions for an installed deployment remain open under D-07.

Only a verified native ERP Task and committed local acceptance produce201 with the existing success/task/attachmentCount/attachmentErrors fields, plus an additive intake proof. A pending or uncertain operation returns non-2xx and preserves the form. HTTP202 is prohibited for this Client workflow. The controller verifies the matching request and Task identity before acknowledging success and resetting the existing form; edits made during an in-flight request are preserved.

## Durable scope and native Task identity

The intake key is globally unique within ERP site+request UUID, with immutable creator, customer, company, resolved project and payload hash. A replay by another Client/customer fails. Retry/restart retains the same identity; changing the project/body/files cannot repurpose an existing UUID. Default-project selection is persisted so project ordering cannot move an in-flight request.

The returned native Task ID is stored before verification, private staging, application attribution or notifications. A fresh GET verifies that exact Task and its project/subject/details/priority. Unknown creation outcomes never repeat native POST. The accepted local SupportTicket starts Pending Review and retains its existing native ERP Task; it is not a new native Issue. The shared personal catalog also checks that local approval state: an Open native Task or automatic ToDo assignment cannot enable Start for a Pending Review intake. The catalog revision includes this approval eligibility, and W07 must supply the reviewed approval transition.

Local SupportTicket acceptance, visible CLIENT_TICKET WorkItem with originatingSupportTicket, application primary attribution and TicketCreated outbox event share one synchronous candidate-database savepoint. Failure rolls them back together while keeping the known native Task ID. Client form fields do not choose application or origin: the existing W04 mapping selects the unambiguous active application or explicit Unclassified.

Each file has a durable outcome. A successful upload requires readback of its exact File identity, Task attachment, is_private flag, private file path and SHA-256 of the returned bytes. An uncertain upload is not blindly repeated. A verified Task with a failed/unconfirmed file returns truthful per-file errors while retaining its Task ID. Optional exact correlation can reconcile a file receipt later without re-emitting TicketCreated.

GET /api/support/ticket-intake/:requestId is restricted to the original current Client/customer. A completed receipt remains readable after project archival, while a remapped/disabled principal cannot read it. GET /api/support/admin/ticket-intake is a bounded current-Admin-only exception view; it excludes payload/file bytes and gives safe pending-request and file-exception metadata. Ordinary Assignees cannot read it.

## All-Admin outbox and messaging boundary

The synchronous producer is called only by accepted Client intake. Internal creation/imports/ordinary sync do not call it. Recipient expansion reads all pages of enabled Support Admin candidates and independently resolves the same fresh ERP identity/enrollment policy used for requests. An unreadable candidate prevents a false complete roster; another account's authenticated Administrator session is never reused. No configured static recipient list can narrow this authoritative roster.

TicketCreated has durable event and per-canonical-recipient/channel/template-version identity. WhatsApp attempts are prioritized and email has an independent channel path. Missing contact, opt-out, template problems or uncertain provider responses remain explicit delivery states. Provider acceptance is distinct from delivery proof. The roster freezes only after its first complete verified expansion; each send rechecks current Admin authority, including after awaited contact/template preparation.

Transport dispatch defaults OFF. createErpSupportService accepts a trusted ticketNotifications adapter for reviewed templates, contact/credential-reference routing and send/reconcile operations; it cannot replace the service's authoritative roster. No worker, interval or new messaging service is started by this change. processTicketNotifications is a trusted server integration seam for one reviewed worker after cutover. Browser requests cannot activate dispatch or choose transport recipients. A trusted receipt method binds later provider delivery/bounce proof to an existing dispatched delivery; W08 must authenticate the provider callback before invoking it. Native adapters must impose bounded network timeouts; source orchestration alone is not a measured delivery SLA.

Hafilat component provenance remains the W01 pinned archive and D-04 register. This package uses the compatible provider/reference boundary; it does not claim a configured Hafilat transport, reuse an unverified credential value, or alter Hafilat. Installed application routing, authorized secret-reference names, template/recipient mappings and sole-producer coexistence acceptance are required before activation. No real recipient was messaged. The specified30-second first-attempt target requires installed worker/transport measurement and is not proven by synthetic tests.

## Exact remaining prerequisites

- server/index.js calls createErpSupportService({rootDir}) without a reviewed clientIntakeAdapter or ticketNotifications adapter. No native correlation field is assumed or installed. The optional correlation adapter is enabled only with supportsNativeCorrelation:true and paired createTask/resolveCreatedTask methods that prove exact site/creator/customer/request identity. Default uncertain create remains pending with no duplicate Task POST.
- W01's actual deployed source/runtime/database provider/schema must be reconciled before any installed migration. Candidate table presence does not prove compatibility.
- W03's complete reviewed legacy Client-visible IDs, upstream native File ACL behavior and authenticated Client before/after journeys remain mandatory.
- D-04 installed messaging owner must identify the existing approved Support route/provider, authorized credential references, approved templates/recipient identity mapping and single-worker cutover. Real-recipient acceptance still needs explicit approval.
- T11/T12 require installed native correlation/restart/Task readback and channel delivery evidence. The all-Admin synthetic fixture, local durable state and successful candidate build do not close these criteria.

## Verification record

Root added15 service/HTTP integration cases, including a payload above the old1MB boundary, exact replay, native timeout/restart, changed scopes, revocation, file readback/uncertainty, Admin-only exception access, more than500 Admins across native pages and independent email after a WhatsApp exception. The complete new synthetic set has72 cases:24 durable intake,14 outbox,19 browser recovery and15 service/HTTP integration. Combined with the215 prior cases, the expected declaration count is287; native Azure results remain authoritative. Authored tests are not passing evidence: the exact committed revision, native Azure TestRun and actual outcomes must be recorded in ERP after execution.

W06 remains Working until that DEV validation has been read back, then Pending Review while the native prerequisites above are open. No package completion, production deployment or live workflow acceptance is implied.
