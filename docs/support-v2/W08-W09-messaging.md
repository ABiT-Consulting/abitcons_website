# W08 / W09 — reply assignment and independent verified confirmation

## State of this checkpoint

This is candidate DEV source for the Support namespace. It is not an installed WhatsApp ingress, email consumer, deployed transport, real-recipient test, or T16–T20 acceptance pass. Production release and any real-recipient test remain separately approved actions. Client renderers, navigation and forms are untouched.

The integration owner runs the focused tests through Azure definition 194 together with the changed shared service tests. This change does not run tests or builds on the Linux workspace. CI evidence belongs in the ERP task note; source presence alone does not establish a working transport.

## Verified reuse provenance

The read-only Hafilat source snapshot is from `ABiT-Consulting/sbodesk-sap-b1-enter-HAFILAT`, commit `3cd354be4ef3b1c6742ea71bc5ff0151a2835fe3`. Original source and application remain untouched.

| Reference | Reused boundary or behavior |
| --- | --- |
| `WhatsAppWebhookSecurity.cs` | HMAC-SHA256 over exact raw request bytes, fixed-time comparison, bounded payload and exact WABA/phone scope |
| `AbitProxyWhatsAppClient.cs` | Existing reviewed provider send interface; its deployed client/configuration remains the transport owner |
| `AbitProxyRelayInboxClient.cs` | Exact quoted provider message identity; a reply cannot bind to an unrelated outbound |
| `WhatsAppTenantSettings.cs`, `WhatsAppSettingsProvider.cs`, `DatabaseSecretStore.cs` | Authorized credential reference resolution; no credential values in source, evidence or replies |
| `ApprovalReplyCorrelator.cs` | Historical sent-provider identity lookup, scoped to application/account/recipient; Support does not accept its latest-recipient fallback |
| `EmailApprovalReplyProcessorJob.cs` | Thread correlation and independent acknowledgement retry |
| `EmailApprovalReplyIngestJob.cs` | Durable UIDVALIDITY/UID identity, adapted to a complete ascending cursor rather than the Hafilat latest-300/latest-50 selection |
| `ApprovalCrossChannelNotifier.cs` | Separate delivery lanes; WhatsApp and email notices do not execute the business command |

The snapshot SHA/blob inventory is already retained in W01. The C# source is a reviewed reference, not an imported Node runtime. The candidate receives server-owned adapters to the existing authorized Hafilat transport. No replacement HTTP sender, SMTP login, extra Hafilat consumer or shared credential file is created here.

## Files and trust boundaries

- `server/support-message-commands.js`: private candidate persistence for sent-alert correlation, deduped inbound commands, clarification, native readback and independent deliveries.
- `server/support-whatsapp-replies.js`: authenticated raw WhatsApp webhook envelope and exact provider scope.
- `server/support-email-replies.js`: trusted ingress/body/sender proof, per-recipient token and exact thread, authored-text extraction, complete scoped inbox cursor.
- Corresponding `tests/support-*.test.mjs`: synthetic provider and failure/recovery contracts.

Only reviewed server composition may call `registerAlert` or `receive` on the common command service. HTTP input must enter through the WhatsApp/email wrapper; a body containing `authenticated: true` is not an authentication mechanism.

### Common service construction

```js
const messages = createSupportMessageCommands({
  db, erpSite,
  providers: {
    verifyAdmin, resolveAssignee, executeAssignment, commandStatus,
    dispatchEnabled: false,
    verifyRecipient, prepareDelivery, sendDelivery, reconcileDelivery
  }
});
```

The database is the same protected candidate store, with site-qualified keys. The common service never creates a native ERP Task or ToDo itself.

| Provider | Required contract |
| --- | --- |
| `verifyAdmin(scope)` | Fresh `{verified:true,erpSite,erpUser,active:true,isAdmin:true}`; scope includes channel/account and SHA-256 of JSON-encoded canonical sender identity. Verify current canonical contact mapping where applicable. |
| `resolveAssignee(ctx,{taskId,query,exact})` | Complete eligible set `{complete:true,candidates:[{erpUser,label,enabled:true,enrolled:true}]}`. Never choose a partial list or the first ambiguous match. |
| `executeAssignment(ctx,input)` | W07 `execute`, using the immutable original actor, exact Task, request ID, expected version and channel. |
| `commandStatus(ctx,requestId)` | W07 read-only reconciliation. No repeat mutation from a pending reply or delivery retry. |
| `verifyRecipient(scope)` | Fresh exact canonical user proof, active plus Admin for ACK or Assignee for assignee notice. |
| `prepareDelivery(scope)` | Reviewed transport/template/contact proof `{verified:true,erpSite,erpUser,channel,ready:true,routingProof?}`. Routing proof remains ephemeral. |
| `sendDelivery(scope)` | Calls the installed approved Hafilat transport once for the durable idempotency key. |
| `reconcileDelivery(scope)` | Exact provider receipt lookup after an uncertain send; no blind retry. |

A W07 success is accepted only when all of `verified:true`, `state:VERIFIED`, request ID, exact Task/user, native ToDo ID, event ID and current version match. A missing, malformed or uncertain result remains Pending. A later authorization failure after dispatch also preserves Pending evidence.

The W07 request ID is deterministic from the incoming channel/account/provider message identity. W07 handles cross-channel same-target dedupe. A different target requires explicit Reassign with reason and fresh version. The common service does not substitute a displayed `_assign` field for native proof.

### Sent alert binding

After a real approved outbound receipt, the server calls:

```js
messages.registerAlert({
  verified: true, application: "support", erpSite,
  channel: "whatsapp", accountId, providerMessageId,
  senderId: canonicalRecipient, erpUser: canonicalAdmin,
  ticketId, taskId, expectedVersion, expiresMs
});
```

Email additionally supplies an opaque per-recipient `replyToken`. `createSupportReplyToken()` creates a cryptographically random token; the common database stores only its hash. The reviewed outbound adapter must durably retain its own token/reference before sending so recovery can bind the original sent message without generating a different token. Registering a token after the original value is lost does not repair already delivered email.

An alert cannot be rebound to another Task, sender, account, version or expiry. A reply requires exact sent-message correlation; a missing quote cannot select the newest ticket. Sender/account/recipient and current Admin status must all match.

Accepted command grammar:

- `assign to Kamran`
- `reassign to Kamran; reason: coverage; version: <current-version>`
- `select <clarification-id> 2`

An ambiguous result creates at most twenty choices. Clarification binds the original actor, sender, channel, account, alert, task/version and a short expiry. A consumed clarification cannot choose another target; disabled or no-longer-enrolled selections fail on fresh eligibility. Names are resolved by the reviewed exact directory adapter, never inferred from an email local part.

### WhatsApp adapter

`createSupportWhatsAppReplies` requires an explicit reviewed Support account with `accountId`, `wabaId`, `phoneNumberId` and `webhookSecretRef`. The provider resolves the authorized reference internally. The wrapper accepts only `{rawBody:Buffer,signature}`; it verifies the exact raw HMAC before parsing.

Only the configured WABA and phone scope routes into Support. Other signed scopes are counted as ignored and remain available to the existing Hafilat route; the Support wrapper does not claim it has processed them. Unknown content within the Support scope fails before a partial message batch executes. Forwarded text, media and reactions never become an assignment command.

`resolveSender` must return exact verified site/channel/account/canonical-phone/ERP-user proof. Optional `recordReceipt` receives only authenticated exact Support account events and must resolve the provider ID against a Support outbound before updating W06 or this delivery ledger.

### Email adapter

`createSupportEmailReplies` requires exact reviewed application/account/inbox/folder/consumer scope, an authorized ingress reference and a Support reply address namespace.

`verifyIngress` must authenticate a trusted transport independently of email-supplied From or Authentication-Results. Its proof contains:

- `verified:true`, exact `erpSite/application/accountId/inboxId/folder/consumerId`.
- SHA-256 of the supplied raw message bytes as `bodySha256`.
- `senderAuthenticated:true` and canonical `authenticatedSender`.
- Parsed `message`: single `from`, `envelopeTo`, canonical bracketed `messageId`, `inReplyTo`, ordered `references`, `textBody`, `subject`, safe unfolded unique `headers` and `hasForwardedAttachment`.

The envelope recipient is `<replyLocalPart>+<opaque-token>@<replyDomain>`. Token case is preserved. In-Reply-To must be unambiguous and agree with the last Reference when both are present; References-only replies use the exact last ID, with no subject or latest-ticket fallback.

Only newest authored plain text enters the command parser. Old quote/history, signatures, forwarded attachments/messages, automated responses, delivery failures, mailing-list traffic and Support ACKs do not assign. HTML-only mail requires a reviewed parser/normalizer upstream; HTML is never interpreted as a command by this boundary.

### Inbox cursor and recovery

`createSupportEmailInboxConsumer` takes the exact reviewed scope, trusted handler, and `inspectMailbox/listPage` providers. A candidate ownership row prevents a second consumer identity silently claiming the same application/account/inbox/folder. Actual coexistence with the installed Hafilat consumer still requires the hosting/mail owner to verify routing and folder ownership.

`listPage` must return `verified:true`, exact scope and UIDVALIDITY, `complete:true`, ascending `messages:[{uid,rawMessage,transportContext}]` and `hasMore`. It must represent the complete next range after `afterUid`, not a filtered newest-N sample.

Cursor advances only after the common reply is durably recorded or a permanent invalid message is quarantined with its hash/outcome. A temporary ingress failure leaves the current UID pending. A crash between command persistence and cursor advance replays the same provider Message-ID; the common ledger and W07 suppress duplicate business mutation. UIDVALIDITY change resets only the folder cursor and preserves global command history.

Batch limits return explicit `BACKLOG_PENDING`; the next run resumes. No inbox fallback, Seen flag change, new mailbox, service restart or Hafilat cursor change occurs.

### ACK and assignee delivery

On exact W07 proof, one same-channel ACK and independent WhatsApp/email assignee notifications are queued. Assignee notice identity is site/event/user/channel; a WhatsApp-plus-email repeat cannot fan out the same event twice.

Before a queued verified notice sends, the service repeats W07 `commandStatus` and checks that the current exact task/user/event still matches. It repeats this check after awaited preparation. Revoked Admin or changed assignment prevents a stale confirmation. Pending notices are explicitly Pending; a Pending ACK becomes superseded after the state advances.

Transport dispatch defaults off. An uncertain provider attempt only reconciles; disabling/re-enabling dispatch cannot turn it into a new send. ACCEPTED is distinct from DELIVERED. A failed ACK cannot execute the business command again.

The explicit worker APIs are `processReplies({limit})`, `processDeliveries({limit})`, `dispatch(deliveryId)` and inbox `run({pageSize,maxPages})`. No background worker or public route is started by importing these files.

## Remaining installation and acceptance inputs

1. Verified DEV backend/native ERP assignment adapter and exact source/runtime identity; W07 native readback must pass with installed permissions.
2. Active approved Hafilat transport reference names and owner-verified Support namespace/account route. Reference declarations in source are not actual deployed values.
3. Support WABA/phone IDs and ingress routing/coexistence proof, current canonical sender/recipient mapping and approved templates.
4. Dedicated Support email account/folder/consumer ownership, trusted ingress authentication contract, Reply-To domain/namespace and durable opaque-token handling in the outbound adapter.
5. Provider send timeout, receipt and idempotency guarantees. No adapter may call multiple unknown-status sends to simulate reliability.
6. W06-to-sent-alert correlation and AssignmentVerified-to-notice routing in the installed server composition.
7. Explicit approval and specified recipients for real WhatsApp/email tests, then T16–T20 evidence including receipt IDs/ACK threads/native assignment readback. No real recipients have been contacted by this checkpoint.

Configuration and adapters must be resolved through existing authorized references; do not paste credentials into task notes or chat.

## Connected server composition and native command integration

`server/support-messaging-service.js` composes the real W06 notification ledger, real W07 assignment workflow and both channel wrappers. `tests/support-messaging-integration.test.mjs` uses the actual candidate workflows with native ERP fixtures; it does not substitute a function returning an unconditional verified assignment.

Factory contract:

```js
createSupportMessagingService({
  db, erpSite, assignment, identity, transport, clock,
  onAssignmentVerified
});
```

`assignment` is the existing W07 object with `execute`, `commandStatus` and `status`. `identity` provides fresh `verifyAdmin`, canonical `resolveSender`, complete `resolveAssignee`, `verifyRecipient` and `createContext`. The last callback must create a server-owned, closure-marked context recognized by the native assignment providers; it receives the already authenticated canonical user, site, channel, account, sender hash and provider message ID. A request body cannot supply that context. The composition checks that the returned context preserves the user/site and repeats fresh authority before invoking W07.

`transport` is reviewed server configuration plus existing approved adapters:

- `reviewed`, `dispatchEnabled`, exact `whatsapp` and `email` settings described above.
- `resolveSecret`, `verifyEmailIngress`, optional `recordWhatsAppReceipt`.
- `prepareDelivery`, `sendDelivery`, `reconcileDelivery`.
- Optional reviewed `inbox` with `inspectMailbox` and complete `listPage`.

The returned service has authenticated `receiveWhatsApp`/`receiveEmail`, `runInbox`, trusted worker/status methods and `registerTicketCreatedReceipt`. It does not expose the common raw `receive` method or an arbitrary actor-based assignment function. Missing reviewed adapters return an explicit unavailable outcome; no synthetic success is substituted. `onAssignmentVerified` lets the owner invalidate the existing My Tasks catalog after native proof or reconciliation.

The W06 callback is **after persisted provider acceptance**, not before sending:

```js
await messaging.registerTicketCreatedReceipt({
  deliveryId,
  providerMessageId,
  senderId: canonicalRecipient,
  expectedVersion: versionRenderedInTheSentAlert,
  expiresMs,
  replyToken // email only: original durable opaque token
});
```

The callback loads the actual W06 event/delivery from the same protected database, requires persisted ACCEPTED/DELIVERED and exact provider ID, verifies the original accepted Client ticket/Task/customer/company/project, resolves the exact original Admin recipient, and checks current native W07 version before activating reply correlation. A claimed body flag, unknown delivery, bounced/pending receipt, changed recipient or stale version cannot activate it.

The outbound adapter must save the original canonical recipient/version/token metadata durably before its first send. The owner invokes the callback after W06 commits its verified receipt; it cannot be called inside a provider's `send` implementation before W06 has persisted that receipt. Unknown or lost send confirmation needs the existing provider reconciliation first.

Current assignment proof is re-read before notices and after awaited preparation. Nested immutable confirmation payloads prevent adapter mutation. WhatsApp and email delivery lanes start independently, reusing the existing W06 lane pattern; a slow WhatsApp attempt cannot prevent the email lane from starting.
