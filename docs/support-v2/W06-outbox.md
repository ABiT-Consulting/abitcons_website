# W06 TicketCreated notification outbox — isolated DEV candidate

Package: W06 / TASK-2026-04668. The existing planning register names durable intake and all-Admin notifications, with T11/T12 acceptance. This document covers the notification outbox component; the root service owns Client intake, file outcomes, ERP Task verification, authorization and endpoint integration.

Files:
- server/support-ticket-outbox.js
- tests/support-ticket-outbox.test.mjs

No production transport, credential value, live recipient test or operational notification SLA is activated by this component. The actual deployed source/database engine remains a W01 verification boundary. This module uses the candidate application's existing SQLite interface.

## Durable event boundary

createTicketNotificationOutbox({ db, erpSite, providers = {}, clock = Date.now, leaseMs = 120000 }) exposes:
- enqueueTicketCreated(input): synchronous { eventId, created, status };
- expand(eventId): verified roster expansion;
- process(eventId): every delivery in that event;
- processPending({ limit = 20 }): { processed, events }, where limit applies to event count, never recipient count;
- status(eventId, { includeRecipientIds = false }): safe event/delivery status;
- recordReceipt(deliveryId, proof): synchronous trusted provider receipt ingestion, returning safe event status.

enqueueTicketCreated accepts only ticketId/requestId/taskId/origin/customer/company/projectId/subject/priority/actor. Origin must be exactly CLIENT_TICKET. INTERNAL, imports, legacy review and synchronization cannot emit this event. There is no request-supplied recipient list.

The event identity is site-qualified and deterministic. Site+ticket and site+ERP Task are both unique. A duplicate identical intent returns the original event; conflicting payload, request, ticket or Task identity is rejected. Payload and delivery identity are protected from update. SAVEPOINT handling allows the caller to enqueue inside the same transaction as its verified ticket/private WorkItem/application mapping. Enqueue invokes no asynchronous provider.

Candidate tables:
- support_ticket_notification_events: immutable event payload/hash and roster expansion checkpoint;
- support_ticket_notification_deliveries: one recipient/channel delivery with its first reviewed template and stable idempotency key;
- support_ticket_notification_attempts: durable SEND/RECONCILE attempts, including uncertain attempts;
- support_ticket_notification_audit: event and delivery transitions with sanitized reason codes.

These are event/delivery records, not a second ticket producer or time ledger.

## Complete Admin roster

The root service supplies listAdmins and verifyAdmin from its current canonical ERP identity/enrollment policy. The transport adapter must not override those readers or narrow the roster through a static list.

listAdmins({ erpSite, eventId }) returns:
{ complete: true, admins: [{ erpUser, active: true, isAdmin: true }] }

Every returned principal must be canonical, active and authorized. Duplicate exact ERP IDs are deduplicated. Incomplete, unavailable or malformed roster results do not commit any partial fanout. Both channel intents are created for every verified Admin, including recipients whose channel contact/template is later unavailable. The module does not truncate to one ERP page.

The first complete verified roster expansion freezes the event's cohort. “Current Admins” means active and authorized at that recorded expansion time; status retains event createdMs and rosterVerifiedMs separately. A later newly enrolled Admin does not receive old expanded events retroactively. Revocation is rechecked before each dispatch.

verifyAdmin({ erpSite, eventId, erpUser }) returns:
{ verified: true, erpUser, active: boolean, isAdmin: boolean }

Wrong identity, missing proof or verification failure stays pending. A revoked recipient cannot receive a new send. Existing uncertain sends retain their uncertainty; read-only reconciliation may still establish what the provider accepted earlier.

## Reviewed templates and channel exceptions

The trusted templates({ erpSite, eventId }) provider returns:
{ reviewed: true, whatsapp: "approved-version", email: "approved-version" }

An unknown/unreviewed/malformed version blocks that channel; the event is not discarded. Once the first reviewed version is bound, its version and idempotency key are immutable. Later configuration changes do not manufacture another delivery for the same event/recipient/channel.

prepare(scope) must return verified canonical erpUser/channel/templateVersion and either:
- ready:true;
- ready:false with MISSING_CONTACT, OPTED_OUT, TEMPLATE_UNAVAILABLE, BOUNCED, CONTACT_UNVERIFIED, CHANNEL_DISABLED, PROVIDER_UNAVAILABLE or CONFIG_UNVERIFIED.

Contact and authorized-reference lookup belongs inside the trusted adapter. Returned routing proof is passed to send only in memory and is never serialized into event status, attempts or audit. Unknown provider exceptions are converted to fixed safe reason codes; raw messages, addresses and credentials are not logged.

WhatsApp processing is scheduled first. Email has an independent channel lane, so a blocked/failing WhatsApp path does not stop email. A slow WhatsApp call does not prevent email's lane from starting, but the overall process(eventId) promise still awaits both lanes. Provider adapters must enforce bounded connection/request timeouts and cancellation appropriate to their real transport. This source does not certify the specification's 30-second first-attempt operational SLA.

Eligibility is rechecked after awaited contact/template preparation, immediately before synchronous attempt persistence and send. A role revoked during preparation cannot inherit an earlier authorization result.

## Dispatch and proof

Dispatch is disabled unless the server-injected provider explicitly sets dispatchEnabled:true. Missing send/prepare adapters remain blocked. No browser field or request parameter enables dispatch.

send receives:
{ erpSite, eventId, deliveryId, erpUser, channel, templateVersion, idempotencyKey, payload, routingProof }

A confirmed provider result requires:
{ verified:true, erpUser, channel, idempotencyKey, status:"ACCEPTED"|"DELIVERED"|"BOUNCED", providerId }

ACCEPTED means a verified provider acceptance; it is not proof that a recipient received/read the message. DELIVERED requires explicit delivery proof. BOUNCED remains an explicit channel exception.

A durable SEND attempt is recorded before calling transport. Lease loss/restart with a dispatched but unconfirmed attempt becomes UNCERTAIN. A lost response, malformed proof or wrong user/channel/key does not cause a blind second send.

Optional reconcile receives the exact delivery scope and must return the same exact proof contract. A missing/nonmatching result does not authorize a new send. Retry after uncertainty is allowed only when supportsIdempotency(channel) returns true for a genuinely guaranteed provider contract; the original delivery key/template is reused. This capability is a trusted adapter assertion requiring provider evidence, not a claim made about the current Hafilat outbound endpoint.

Concurrent workers use durable leases. A late verified provider response can record acceptance without resuming further side effects. Contradictory provider receipt identities are held for review rather than silently replacing the first identity.

## Delayed delivery receipts

recordReceipt(deliveryId, proof) is a synchronous internal method, not an HTTP endpoint. W08 must verify provider HMAC/raw-body integrity, account/tenant scope and exact message correlation before calling it.

Its proof adds erpSite to the exact send proof above. The existing site-qualified delivery, canonical user, channel, idempotency key, provider ID and a durable SEND attempt must match. Unsent delivery acceptance, foreign site, wrong user/channel/key/provider or contradictory final receipt is rejected.

A verified ACCEPTED delivery can become DELIVERED or BOUNCED. Repeated identical receipts are idempotent. A late older ACCEPTED acknowledgment cannot downgrade DELIVERED/BOUNCED. Receipt ingestion never sends a message or creates another delivery.

## Safe status

Default status omits canonical recipient IDs, addresses, full message/event payload, provider receipt IDs, routing proof, credential references and secret values. It exposes event/ticket/Task IDs, roster checkpoint/count, channel/state counts and delivery IDs/status/reason/attempt timestamps.

A separately guarded Admin diagnostic caller may request includeRecipientIds:true to see canonical ERP user IDs. These IDs may be email-formatted; this option must not be exposed to ordinary Staff or Client callers without the corresponding policy. Delivery addresses and provider credentials remain omitted even then.

FirstAttemptMs is recorded when a real SEND attempt is dispatched. It supports later operational measurement, but does not establish running worker cadence, provider performance or SLA compliance.

## Hafilat reference boundary

Existing read-only inventory:
- /srv/abit-dev-linux/tmp/support-portal-w01-20261201/reference/W01-reference-foundation-audit.md
- Repository ABiT-Consulting/sbodesk-sap-b1-enter-HAFILAT, pin 3cd354be4ef3b1c6742ea71bc5ff0151a2835fe3.

Relevant existing components are under server/ProxyApi/SBODESK.Messaging/:
- WhatsApp/AbitProxyWhatsAppClient.cs: outbound templates and provider message IDs;
- Models/WhatsAppTenantSettings.cs and Services/WhatsAppSettingsProvider.cs: tenant/company configuration and authorized reference fields;
- Services/DatabaseSecretStore.cs: protected secret-reference boundary;
- Services/ApprovalCrossChannelNotifier.cs: independent cross-channel acknowledgment retry;
- Services/WhatsAppWebhookSecurity.cs: incoming raw-body/HMAC/account verification, for future receipt ingress.

The new adapter seam preserves those reference and transport responsibilities. A connected Hafilat transport adapter, current authorized reference names, reviewed Support templates and provider-specific proof/idempotency guarantees remain to be verified. No Hafilat application or credential configuration is changed. No SAP approval namespace or newest-recipient fallback is reused.

## Prepared validation and remaining acceptance

tests/support-ticket-outbox.test.mjs contains 14 synthetic cases covering synchronous caller-transaction rollback, immutable ticket/Task identity, non-Client exclusion, more than 500 Admins, roster failure/no partial fanout, frozen cohorts, dispatch/template gates, independent channel exceptions, fresh role revocation, safe status, restart/uncertainty/reconciliation, guaranteed idempotency, concurrent leases, late proof, all deliveries per selected event and the two delayed-receipt security cases.

Tests are prepared for the existing isolated Azure validation pipeline. No local test/build was executed. Record the actual commit, Azure build and test-run result after execution; test source is not passing evidence.

Open acceptance: root intake/API integration and original Client response/form behavior; actual installed source/provider/schema; live complete Admin-role verification; approved current Hafilat references and templates; real provider acceptance/delivery/bounce behavior; callback authentication/correlation; approved real-recipient tests; installed worker scheduling, bounded failures and measured first attempt within 30 seconds. W06/T11/T12 cannot be marked complete from this module alone.
