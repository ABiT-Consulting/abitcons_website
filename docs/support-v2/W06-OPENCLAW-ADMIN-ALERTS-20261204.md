# W06 — Existing Linux WhatsApp sender and new-client-ticket Admin alerts

Date: 4 December 2026 (Asia/Dubai)
Target: Support Portal / https://erp.abit.ai
ERP work package: TASK-2026-04668
Source branch: dev/support-v2-w01-20261201

## Requested behavior

A successfully accepted new Client ticket in the Support Portal creates one durable TicketCreated event. The worker reads the complete current enabled Support Admin roster, resolves each eligible Admin's native ERP User.mobile_no, and sends a reviewed WhatsApp alert through the existing Linux OpenClaw account. Phone numbers are not embedded in source or browser responses.

The requested jamkamran contact already matched the supplied international number in ERP. Native readback established the exact canonical User, existing Admin eligibility and unchanged record; no redundant User edit was needed. Private evidence is retained in support-portal-dev/logs/support-jamkamran-whatsapp-erp-contact-20261204.json. Five enabled Support Admins were verified on this date. Contact formatting is not evidence of WhatsApp registration or delivery.

## Verified runtime and current activation boundary

- The existing OpenClaw 2026.11.5 Gateway is active on loopback port 18789.
- Gateway readiness is distinct from WhatsApp account authentication and connectivity. An empty-envelope request without credentials returned HTTP 401; it requested no tool or message.
- Its existing service runs in the owner profile under /home/jimran@abitcons.com/.openclaw.
- The current MCP connection uses a separate workspace profile and ProtectHome=yes. It cannot read the owner's account credentials or prove the active WhatsApp account.
- No pairing, credential migration, profile substitution, Gateway restart or service permission change was performed.
- No Support WhatsApp configuration or dispatch switch has been activated, and no real message has been sent by this change.
- Live Support remains on the independently verified production release until a reviewed Azure deployment activates a newer candidate.

## Implemented source behavior

### Transport

server/support-openclaw-whatsapp.js uses the installed Gateway's deterministic core message tool at the exact existing loopback /tools/invoke endpoint. The configured account must be verified and fixed; arbitrary hosts, alternate accounts and LLM routes are not accepted. A reviewed Support-specific agentId and exact agent-bound sessionKey are mandatory and included in the HTTP envelope. Installed OpenClaw source shows that omitting them selects the default main context, and that a custom session alone does not isolate destination conversation history. supportRoutingReviewed is set only after the existing agent and its outbound history policy have been verified for Support.

The stable retained delivery key is included both at the HTTP invocation level and in message args. A send makes one HTTP attempt. Provider acceptance requires a structured native receipt with the exact account, channel and destination plus one message ID. HTTP 200 alone is insufficient. Provider acceptance is not handset delivery or read acknowledgement.

Queued, suppressed, partial, timed-out, lost or conflicting results retain an uncertain outcome for reconciliation. The Support worker does not automatically resend an uncertain intent.

The existing HTTP Gateway credential grants operator authority; it is not a newly provisioned message-only credential. An owner-approved server-side reference or approved sender interface is required. Credentials are never returned to the frontend, source repository or chat.

### Native ERP contacts

server/support-erp-notification-contacts.js resolves contacts only for a complete, verified and currently eligible Support Staff directory. It reads native User identity and contact projections afresh and checks exact ERP-site, messaging-account and user scope.

A valid selected Admin is not blocked by another Staff member's missing phone. A missing/invalid target contact, disabled or ineligible user, incomplete identity proof, or duplicate target contact holds that delivery. International formatting is normalized without inventing a country prefix. Contact changes cannot redirect an already prepared delivery; the immutable original intent must be reviewed.

The integration in server/erp-support.js supplies these native readers, preserves existing Client UI and ticket creation, and retains current role enforcement.

### Prospective activation and worker scheduling

server/support-notification-dispatch-policy.js requires a fixed, persisted activation timestamp and explicit production scope. The initial activation admits only TICKET_CREATED on WhatsApp.

- Events before the activation timestamp remain preserved and are not replayed.
- Email, reply commands, assignment notices and acknowledgement lanes remain held.
- Direct transport APIs enforce the same message-kind, channel and retained-intent boundary.
- Paused/unconfigured channels cannot occupy the active notification queue.
- Persisted fair scheduling prevents repeatedly blocked recipients from monopolizing every batch.
- The activation timestamp is not regenerated at every process start.
- Existing outbox and intent identities are retained; no ticket deletion or historical success marking occurs.

## Alert text

Use a reviewed plain-text template such as:

```text
ABiT Support — New client ticket
Ticket: {{payload.taskId}}
Client: {{payload.customer}}
Project: {{payload.projectId}}
Subject: {{payload.subject}}
Priority: {{payload.priority}}
Review: https://support.abit.ai/#support-portal/ADMIN
```

The accepted Client ticket is the source of these fields. No attachment, credential, private internal comment or full ticket conversation is included. The Admin opens the authenticated Portal to review and assign it.

## Owner handoff required to activate the existing sender

The owner runs the following from the Gateway owner's existing normal profile on ABIT-DEV-LINUX:

```bash
/srv/abit-dev-linux/.local/bin/openclaw channels status \
  --channel whatsapp --json --timeout 10000
```

The installed CLI documents this as a passive account-status read. It does not create or persist a new device identity. Return only the existing account ID, enabled/configured/linked/running/connected state and a sanitized error if any. A gateway-only ready result or config-only fallback is not an authenticated WhatsApp account proof. No password, token or pairing data should be pasted into chat.

Provide an owner-approved server-side authentication reference accessible to the existing Support runtime identity, or the approved existing sender interface. The operator bearer must not be copied into a browser, public file, repository, command argument or report. If the existing account is disconnected, its owner must restore that account through the approved interface; this change does not authorize replacing its identity.

Once those facts are available, the release operator can complete the already prepared flow:

1. Validate the exact existing account and installed HTTP response contract.
2. Prepare the private Support messaging configuration and reviewed template under existing configuration locations. Use recipientSource.provider=ERP_USER_DIRECTORY and the exact ERP site. Do not install the static candidate Admin-number directory as the live source.
3. Pin provider=OPENCLAW_GATEWAY_HTTP, the existing account ID, endpoint=http://127.0.0.1:18789/tools/invoke, gatewayTokenRef to an approved private secret reference, and a bounded timeout. Also supply the approved Support-specific agentId and exact sessionKey, with supportRoutingReviewed only after verifying dedicated Support conversation ownership. Mark accountVerified only after the actual account readback.
4. Set one prospective reviewed dispatch policy with allowedKinds=[TICKET_CREATED], channels=[whatsapp] and a fixed notBeforeMs. Review config/template/worker expiry and exclusive worker ownership. Existing User roles remain authoritative.
5. Connect messagingConfigurationFile through the existing Support runtime configuration and enable the reviewed WhatsApp and worker settings. Keep email and other message kinds held.
6. Deploy the exact Azure-validated candidate through the existing dedicated Support release mechanism, preserving Client UI, native assignments, session state and timer ownership.
7. Verify an explicitly labelled message to the requested recipient, recording provider acceptance separately from observed delivery. Exercise the Client-ticket path only using an approved test record/scope, then confirm one event and one accepted Admin delivery per channel. Never create a live customer ticket merely to manufacture evidence.
8. Recheck new-ticket processing, failure visibility, no historical replay and current Admin/contact revocation. Record exact candidate, runtime, settings and evidence in W06.

If activation must be paused, use the existing reviewed messaging channel/worker controls. Preserve pending and uncertain intents. Do not change the fixed cutoff or resend retained uncertain attempts as a rollback action.

## How assignees are identified

An Admin uses Approve and Assign to select an eligible canonical ERP User. Native assignment is represented and verified by an Open ToDo with reference_type=Task, the exact Task ID in reference_name, and the selected User in allocated_to. My Tasks is derived from these current native assignments. An Admin also has Assignee capabilities; an ordinary Assignee has no Admin rights.

The recipient mobile number is only a contact address and does not create an assignment or grant permissions. The initial sender activation described here covers new-ticket Admin alerts only; assignee WhatsApp notices and reply-based assignment remain held until their own native sender/command acceptance is completed. Do not advertise a first-name shortcut such as “assign to Kamran” as verified; the existing resolver does not establish that shortcut for Muhammad Kamran. The Portal's exact User selection remains unambiguous.

## Verification boundaries

Syntax and diff checks precede Azure execution. New focused tests cover contact identity/ambiguity and changes, strict native provider receipts, uncertain results, cutoff/backlog isolation, worker lane gating, and composition of the actual contact resolver with the transport. Only Azure Pipelines executes the suite and build.

A successful synthetic suite proves the implemented code behavior under its fixtures. It does not prove the existing owner account is linked, messages are delivered, or a production activation occurred. Record the exact Azure result in the accompanying evidence checkpoint; W06 must not be marked Completed until required native acceptance is demonstrated.

## Live status recheck — 4 December 2026, 20:40 Asia/Dubai

The normal signed-in Admin Messaging page was read against installed production build10933, source `7acd033e46b966d0ec0c5ef657c2dd95754882d5`. Both normal read endpoints returned HTTP200 from `https://erp.abit.ai`-scoped Support identity:

- `/api/support/admin/messaging/settings`: WhatsApp `configured=false`, `dispatchApproved=false`, `canEnable=false`, `enabled=false`, state `UNCONFIGURED`; worker `configured=false`, `canEnable=false`, `enabled=false`, state `UNAVAILABLE`.
- `/api/support/admin/messaging`: `dispatchEnabled=false`, `nativeAcceptanceVerified=false`; the visible UI states that WhatsApp is **Not connected** and Support messaging is not active.
- No settings PUT, new ticket, message send, credential/auth-storage read or native business change occurred. Both temporary inspection tabs were closed and the original Support tab/context were preserved.

The existing recipient rule already matches the owner's clarification: every currently enabled ERP User with `custom_support_admin=1` is a candidate; `custom_support_portal_enabled` is not required for Admin eligibility. Native recipient verification and a usable, unambiguous ERP `User.mobile_no` still apply. This source behavior does not mean the inactive channel is sending messages.

The requested separate **Assignee** checkbox is an identity/schema change tracked in `W02-identity.md`; it is independent of Admin notification eligibility. The current Linux browser has no authenticated ERP Desk session: the requested User form redirected to ERP login. No field installation, permission change or User entitlement was performed.

Read-only evidence: `/srv/abit-dev-linux/support-portal-dev/logs/support-whatsapp-assignee-live-read-2026-12-04T16-40-55-389Z.json`.
