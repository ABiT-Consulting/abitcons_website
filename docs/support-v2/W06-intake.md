# W06 — durable Client intake candidate

## Scope

Package: W06, TASK-2026-04668 (existing ABITCONS-41). Dependencies: W02/W03. Acceptance: T11/T12; specification v2.0 pp12,26–29,34,38.

This checkpoint implements `server/support-client-intake.js` and synthetic tests. It uses the candidate repository's injected SQLite interface; it does not establish the live Support database engine or deployed backend. The existing Client form, labels, navigation and successful response fields remain the contract.

The specification requires one intake and one ERP Task across retry/restart/uncertain responses, atomic local acceptance and TicketCreated outbox, per-file outcomes, and all-authorized-Admin channel delivery. This module owns intake and local acceptance. The service owns current Client authorization/native reads; the separate outbox owns Admin fanout and delivery.

## Reused boundaries

- Existing Client submission: `src/main.js`; endpoint `/api/support/tickets`.
- Existing response adapter: `server/index.js`, `handleSupportTicketCreate`.
- Native Task/file service: `server/erp-support.js`.
- WorkItem identity/privacy: `server/support-work-items.js`.
- Application derivation and stable Unclassified: `server/support-applications.js`.
- Durable claim/uncertainty concepts already adapted from DevPulse in W05; no DevPulse source or live ledger is changed.

The historical ABITCONS-41 description references a bridge that is absent from this candidate checkout. Here `public/api/support-ticket.php` returns410. This change does not revive that path or assume it represents production.

## Public API

    createClientIntakeWorkflow({
      db, erpSite, providers,
      clock = Date.now,
      leaseMs = 120000
    })

    execute(ctx, input)
    status(ctx, requestId)
    listExceptions({ limit = 50, offset = 0 })

`ctx.erpUser` is the verified exact Client creator. Optional `ctx.erpSite` must match. The service must authenticate Client capability before execute/status; listExceptions is trusted-internal and must be exposed only through fresh Admin authorization.

Input retains subject, message/details, priority, projectId/project and attachments, with a hidden canonical request UUID. The existing mapping 0=Low,1=Medium,2=High,3=Urgent is preserved; canonical priority names are accepted. Subject is1–180 characters, details1–10,000, at most5 files and10MiB each. Oversize input is rejected before native writes. Base64 is canonical, decoded length is checked and each file receives a SHA256 content hash.

Unknown caller visibility/customer/origin fields do not enter the canonical payload. Customer, Company and resolved Project are server-derived.

A successful execute returns all original fields:

    {
      success: true,
      task: { id, erpTaskId, title, stage, project, updatedAt },
      attachmentCount,
      attachmentErrors,
      intake: { requestId, state: "COMPLETE", taskId }
    }

The added intake metadata does not create a Client screen. A COMPLETE status result contains the same successful object for recovery after a lost response.

Status is:

    {
      requestId,
      state: "PENDING_SYNC" | "COMPLETE",
      taskId: null | verifiedOrKnownTaskId,
      retryable,
      result // only COMPLETE
    }

PENDING_SYNC is never a successful 202 response. Execute throws safe503 with `error.intake` when ERP creation/readback or local acceptance is unresolved. The existing renderer treats2xx as success, so the service must preserve the non2xx failure path. A known ID alone does not produce success or an accepted local ticket.

`retryable:true` means a lease-free exact same-UUID/payload execute can safely resume. It is false while active, COMPLETE, in conflict, or when native creation is uncertain without an exact resolver. It never authorizes a new UUID. Authority denial has no intake/result/absence flag. A proven-absent pre-native execute failure may set `intakeRecorded:false`; a failed database read cannot assert absence. Unknown status returns404 without that flag.

## Durable identity and stages

`support_client_intakes` has global uniqueness by ERP site plus request UUID. Creator/customer/Company/resolved Project/ticket identity/canonical payload hash are immutable. Another principal or changed customer cannot reuse the same key or retrieve its receipt. Different ERP sites remain separate.

The payload hash includes subject, details, normalized priority, original requested Project and ordered file metadata/hashes. Private base64 is stored only in `support_client_intake_files` while native upload recovery remains unresolved; it is not passed to Task/commit providers, logged or exposed through receipts. Schema 2 removes redundant bytes after the exact native File receipt is verified, while retaining filename, MIME type, byte size, SHA-256, native File ID and immutable request/Task scope. Pending, uploading, uncertain and failed payloads remain available for their original recovery flow. The schema-1-to-2 migration validates historical receipt, accepted-ticket scope and canonical byte/hash/size evidence before cleanup; it preserves inconsistent or unproven bytes and forbids subsequent restoration or replacement through updates. Subsequent providers receive the persisted resolved Project even when the original submission used the default project; project ordering cannot silently move a retry.

Sequence:

1. Validate current Client scope.
2. Persist the UUID, immutable intent and file metadata/bytes.
3. Durably mark native creation dispatched before the Task POST.
4. Persist the returned canonical Task ID immediately, before native readback or binding.
5. Read back exact Task ID, subject, Project, status and timestamp.
6. Revalidate authority/scope.
7. In one synchronous database savepoint, insert the accepted local SupportTicket, bind the WorkItem/application, enqueue TicketCreated and advance acceptance.
8. Record each private upload outcome and form the original Client response.

A local SupportTicket is not an ERP Issue. It starts `approval_state='PENDING_REVIEW'` independently of the native Task's familiar Open status. W07 owns the governed approval transition/schema. Native auto-assignment does not approve Client intake or authorize a timer.

A failed local commit rolls back ticket, mapping/application and outbox changes together; the previously recorded native Task ID remains recoverable. Accepted ERP Task identity is unique within this candidate intake table. Legacy multiple ticket references require an explicit reviewed relation, not duplicated Task identity.

## Provider contract

All providers receive an envelope with erpSite, requestId, ticketId, taskId, creator, customer, company, projectId, projectTitle and normalized metadata-only payload. The initial validation has no recorded scope yet.

| Provider | Required result |
| --- | --- |
| async validate(ctx,envelopeWithStage) | Current authoritative `{customer,company,projectId,projectTitle}`. Status permits the original authorized own-customer receipt after project archival; mutation stages validate current native scope. |
| async createTask(ctx,envelope) | `{taskId}` immediately after known native identity. Do not combine later binding/readback/file operations into this boundary. |
| async verifyTask(ctx,envelope) | `{verified:true,taskId,subject,status,projectId,modified}` matching intent and stored native identity. Optional creator/customer/site proof must also match. |
| sync commitTicket(ctx,envelopeWithVerifiedTask) | `{verified:true,eventId?}` after WorkItem/application/outbox writes using the same db connection. Promise/thenable results are rejected and rolled back. |
| async uploadAttachment(ctx,envelopeWithFile) | Exact `{verified:true,fileId,taskId,hash}`. File/index/hash are added; only this boundary receives private base64. |
| optional async resolveCreatedTask | Exact `{verified:true,taskId,requestId,erpSite,creator,customer}`. No title guessing. |
| optional async resolveAttachment | File proof plus exact requestId/index/erpSite/creator/customer correlation. No blind re-upload. |

The root commit callback uses `origin:'CLIENT_TICKET'`, `customerVisible:true` and `originatingSupportTicket:ticketId`; derives an unambiguous active application or stable Unclassified; then calls the outbox's TicketCreated enqueue. All three operations share the savepoint. No new mandatory Client application field is introduced.

Native Task correlation fields in the specification, including custom_support_request_key, are proposed migrations. Their installation is not assumed. Without a trusted installed resolver, a lost Task create response remains PENDING_SYNC/uncertain and cannot automatically POST again.

## Concurrency and attachment recovery

Claims are durable, bounded leases. An active duplicate caller receives pending state. Expired in-flight Task creation becomes uncertain. An undispatched intent or known Task can be safely resumed after fresh validation. A late known Task ID is persisted even after lease loss, but its stale worker cannot resume binding. Conflicting identities preserve the first ID and stop acceptance; an in-flight verifier cannot overwrite that conflict.

Files have separate PENDING/UPLOADING/VERIFIED/UNCERTAIN/FAILED state, hash, native File ID and attempt evidence. Lost/invalid upload proof is an attachment exception and never blindly uploaded again. The created Task can still return normal success with truthful attachmentErrors. Known successful files are not uploaded twice. Trusted read-only reconciliation can repair uncertain file receipts on exact same-UUID replay; late verified file acknowledgements update attachment totals without creating or re-emitting the ticket.

No private file URL is accepted as proof here. The native service adapter must verify attachment ownership/privacy and exact bytes/hash before claiming success.

## Staff observability

listExceptions returns `{total,records}`, bounded to1–100 rows per request. It includes pending intakes and accepted tickets with attachment exceptions. Records contain request/state/Task IDs, creator/customer/Company/Project, event ID, exception count, timestamps and safe retry eligibility. It omits message bodies, file names/bytes, payload hashes and lease tokens.

This is observability only. It provides no Admin command that changes ownership, guesses a native Task, recreates uncertain work or resends messages.

## Verification and remaining acceptance

The focused unit suite covers native dispatch ordering, exact/global idempotency, principal/customer/site boundaries, strict files and existing priorities, immutable resolved scope, uncertain native recovery, exact readback, atomic commit rollback, synchronous callback enforcement, fresh authority, archived-receipt recovery, concurrency/restart/late acknowledgements, truthful file outcomes/correlation, conflicting native identity and bounded private exception metadata.

All tests use temporary synthetic databases and injected providers. No native ERP write, real-recipient message, deployment or local test/build was performed. Execute tests only through the authorized Azure pipeline.

T11 remains open for installed native correlation, actual DEV ERP workflow/readback and the verified deployed Client contract/baseline. T12 additionally requires complete current Admin recipient resolution, durable per-channel delivery, permitted Hafilat routing/reference/template configuration and approved real-recipient evidence. Outbox uniqueness is event+canonical recipient+channel+template version, with template version pinned for the event; WhatsApp priority must not block independent email. The specification's30-second p95 first-attempt target is distinct from actual external delivery.

W01 live source/schema and authenticated Client baseline, W07 approval/native reassignment, W10 timer acceptance, device acceptance and production release retain their own gates. This module's source/test presence does not complete W06.
