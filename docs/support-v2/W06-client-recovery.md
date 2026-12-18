# W06 — Client intake recovery in the DEV candidate

This change adds recovery to the existing Client ticket submit handler. It does not change the Client renderer, HTML, CSS, navigation, form fields, attachment selection or ordinary successful workflow.

## Source and integration

- `src/support-client-intake.js` owns request identity, payload fingerprints, scoped recovery records, receipt validation and completion acknowledgement.
- `src/main.js` supplies the current verified Client identity and existing API transport. The helper receives `erpSite`, canonical `erpUser` and `customer` from the current authenticated overview. Cached role flags and route hashes cannot grant access.
- The existing `POST /api/support/tickets` payload gains `requestId`. Its other Client fields remain `subject`, `priority`, `projectId`, `message` and `attachments`.
- Own recovery uses `GET /api/support/ticket-intake/:requestId`.
- The API helper exposes HTTP status only when the caller opts into `withResponseMeta`. Other callers retain their existing return shape.
- This workflow sets `allowPhpFallback:false`. It never forwards an intake request to the retired PHP ticket endpoint.
- Only intake paths preserve the optional server error metadata `intake` and `intakeRecorded:false`.

The fresh overview must supply a verified ERP site and customer. Missing identity scope fails before any ticket request is sent. This is an additive contract for the verified DEV candidate; it is not a statement that an older or live backend already supports this workflow.

## What the browser saves

The existing tab's session storage uses an opaque key:

`abit-support-ticket-intake:v1:` + SHA-256 of the exact verified ERP site, ERP principal and customer tuple.

Each value contains only:

```json
{
  "requestId": "a-random-UUID-v4",
  "fingerprint": "a-SHA-256-hex-digest",
  "knownTaskId": null
}
```

No credentials, session tokens, complete business payload, filename list, attachment bytes or Base64 file bodies are saved in the recovery record. A known ERP Task ID is retained when an authorized receipt provides it.

The payload fingerprint includes every supported Client field and an ordered attachment manifest. Each attachment contributes its filename, content type, decoded byte length and SHA-256 hash of its actual bytes. A changed file with the same filename is a different payload. Unknown payload fields are rejected rather than omitted from the fingerprint.

The record is written and read back before the first network mutation. Missing, unreadable or unwritable storage fails closed. Corrupted recovery data is not silently discarded. Existing records in another Client scope block a new request in the same tab without exposing that scope's Task ID.

Session storage supports page reload and application reinitialization in the existing tab. Closing or clearing the browser session is not a supported way to recover an unresolved ticket. A full browser restart is not guaranteed to preserve session storage. The server's durable intake record remains authoritative; unresolved requests require their original reference for reconciliation.

## Retry behavior

| Evidence available on the user's next Submit click | Behavior |
| --- | --- |
| No pending recovery record in any scope | Generate one UUID, fingerprint and persist the payload identity, then POST once. |
| Own status is COMPLETE with a valid result | Return the confirmed result from GET; do not POST again. |
| Own status is PENDING_SYNC with retryable:true and the fingerprint matches | The explicit Submit click may POST the identical UUID and payload once. The server decides which existing stage can resume. |
| Own status is pending without retryable:true | Preserve the form and reference. Do not POST. |
| Status returns 404, there is no known Task ID, and the fingerprint matches | Resend only the same original UUID and payload. A 404 never authorizes substituting a new UUID. |
| Status returns 404 but a Task ID is already known | Preserve the Task ID; require reconciliation. Do not recreate the ticket. |
| Current payload differs from an unresolved request | Preserve the edited form and original request. Ask the user to restore the original fields and attachments; do not POST either version under a new UUID. |
| Current principal, ERP site or customer differs | Do not fetch another scope's receipt or issue another UUID while the prior request remains unresolved. |
| Server explicitly proves intakeRecorded:false with no receipt and no known Task ID | Clear the rejected request. A later explicit submission may correct the form and create a new UUID. |
| A contradictory absence flag accompanies a receipt or known Task ID | Retain recovery; do not treat the request as safely absent. |

There is no automatic retry of a ticket POST. The existing API transport may retry transient GET failures; those retries are read-only. A busy guard rejects concurrent submits, and the Client submit button is disabled before asynchronous attachment reading.

The browser does not infer native ERP creation from a title match, an HTTP 2xx alone or a known Task ID. Native creation-once behavior, trusted correlation recovery and stage advancement remain server responsibilities.

## Completion and unchanged Client behavior

A create response is eligible for the original success flow only when:

1. The response is HTTP 201.
2. Its original success shape has `success:true`, matching `task.id` and `task.erpTaskId`, the expected task metadata, and truthful attachment count/error fields.
3. Its `intake` proof is COMPLETE and matches the original request UUID and Task ID.
4. The same verified Client principal, ERP site, customer and session are still current.

An own status response may recover that same completed success object through HTTP 200. Both its outer receipt and its result's intake proof must match. This recovery does not dispatch another POST.

HTTP 200, 202 or 204 from create, malformed 201 data, pending/non-2xx responses, conflicting receipts and transport failures do not reset the form. The existing alert surface reports the result; no new Client controls are introduced.

The helper returns a verified completion first, then the submit handler acknowledges it synchronously in the same current Client context before clearing recovery and resetting the existing form. This prevents a response for a previous session from clearing a new session's form. A page reload between receipt and acknowledgement retains the original request and can recover via GET.

For an unchanged form, the existing flow remains: reset the form and selected-file preview, refresh the workspace, open Tasks and display existing attachment outcome messages. If the user edited the form while its request was in flight, the earlier ticket is acknowledged, the edited form remains intact and is not submitted silently.

If a recovered earlier ticket is complete but the current form has a different fingerprint, the earlier record is safely cleared and the existing alert reports that the edited form has not been submitted. Another explicit Submit click is required for a new ticket.

## Validation and remaining acceptance

`tests/support-client-intake-ui.test.mjs` contains 19 authored tests covering fingerprints and file content changes, pre-network persistence, lost-response recovery, same-ID replay, explicit pending retry permission, identity/tenant isolation, session changes, payload mismatch, strict completion proofs, non-201 2xx handling, storage failures, known Task preservation, definitive absence proof and concurrent submits.

These tests were authored without running local tests or builds. Azure execution evidence is recorded separately by the integration owner.

Remaining acceptance includes the integrated server receipt/native stage behavior; authentic Client dashboard, ticket, conversation and attachment journeys; reviewed DEV target configuration; and W01 deployed-source/database reconciliation. Browser/controller source and synthetic tests do not establish production deployment or completion of the native workflow. Production release and real-recipient messaging approval gates remain unchanged.
