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
5. Prepare the reviewed messagingConfigurationFile binding for the existing Support runtime. Keep all ordinary WhatsApp, email and worker switches off during the staged release; leave other message kinds outside its policy.
6. Stage the reviewed private messaging reference through the separately approved normal Support candidate release, preserving Client UI, native assignments, session state and timer ownership. Installed build10933 already contains the WhatsApp transport code, but the prepared controller amendment retains the existing newer-source/newer-build release gate. The current sealed production controller is unchanged; this source change does not activate10933.
7. After successful staging and fresh sender/roster proof, verify the separately authorized labelled transport message, recording provider acceptance separately from observed delivery. Enable the reviewed WhatsApp and worker switches through the ordinary Admin settings; keep email off. Exercise the Client-ticket path only using an approved test record/scope, then confirm one event and one accepted Admin WhatsApp delivery per recipient. Never create a live customer ticket merely to manufacture evidence.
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


## WhatsApp-only activation packet — prepared 4 December 2026

This packet is a reviewable configuration specification, not an executed release or sender test. No reviewed/accountVerified/supportRoutingReviewed claim has been manufactured. Account, routing, credential-reference custody and the configuration amendment remain prerequisites. Assignee activation is outside this packet.

### Existing runtime can use the implemented channel

Installed production `/opt/abit-support/releases/build-10933-7acd033e` was compared with Git source `7acd033e46b966d0ec0c5ef657c2dd95754882d5` and the current tested application source `48a462d2b84a11fb078c76c57879add280572920` (Azure194 build10958). These seven files are byte-identical in all three locations:

- `server/support-messaging-config.js`
- `server/support-openclaw-whatsapp.js`
- `server/support-ticket-outbox.js`
- `server/support-erp-notification-contacts.js`
- `server/support-messaging-worker.js`
- `server/support-messaging-settings.js`
- `server/support-notification-dispatch-policy.js`

The transport implementation is already present on10933. The production entrypoint accepts `configurationReferences.messagingConfigurationFile`; it intentionally ignores a messaging environment-variable fallback in production. The runtime and messaging configuration are pinned during the process lifetime, so a reviewed reference addition requires controlled restart. The source amendment below preserves the existing normal release requirement for a different source and newer Azure build; it does not introduce a same10933 configuration-only restart mode or authorize the unrelated Assignee activation.

Before this change, `scripts/support-state-preserving-upgrade.mjs` admitted only its specifically reviewed `relayConfigurationFile` addition. Its root-sealed production copy and current plan remain unchanged and name build10933/artifact6162/source7acd033e; that approval cannot be repurposed. The prepared source now adds a separate optional `messagingReferenceAmendment`, limited to an absent/null `messagingConfigurationFile` becoming the exact build/source-derived WhatsApp reference. Combined Assistant/WhatsApp amendments are rejected, and any installed Assistant reference is preserved unchanged. Full equality still rejects every unrelated configuration, native scope, service, state or rollback change. This candidate requires exact Azure validation, fresh real sender evidence, a new bound production review and its normal release; no source-only check constitutes activation.

### Exact private documents and references

The configuration, template document and referenced secret must be absolute regular files with one link, no group/other permissions, and ownership matching the production service account (`mcpdev`, UID999). The configuration path itself is pinned by canonical path and exact bytes. Each document must contain `version:1`, `application:"support"`, `environment:"PRODUCTION"`, `erpSite:"https://erp.abit.ai"`, a genuine review identity and a future expiry. Secret values never belong in this document, source, browser, evidence, command arguments or chat.

The following deliberately disabled specification shows the exact field names. Angle-bracket values are unresolved evidence/owner inputs. It is **not loadable or approved configuration**; do not change proof flags merely to make validation pass.

```json
{
  "version": 1,
  "application": "support",
  "environment": "PRODUCTION",
  "erpSite": "https://erp.abit.ai",
  "reviewed": false,
  "reviewId": "<actual activation review ID>",
  "reviewedBy": "<actual authorized reviewer>",
  "expiresAt": "<approved UTC expiry>",
  "templatesRef": "/opt/abit-support/configuration/support-whatsapp-templates-<build>-<sha8>.json",
  "recipientSource": {
    "provider": "ERP_USER_DIRECTORY",
    "reviewed": false,
    "erpSite": "https://erp.abit.ai"
  },
  "secretRefs": {
    "support-openclaw-gateway": {
      "path": "/opt/abit-support/configuration/support-openclaw-gateway.token"
    }
  },
  "whatsapp": {
    "provider": "OPENCLAW_GATEWAY_HTTP",
    "reviewed": false,
    "accountVerified": false,
    "accountId": "<existing authenticated WhatsApp account ID>",
    "supportRoutingReviewed": false,
    "agentId": "<existing verified Support-specific agent ID>",
    "sessionKey": "agent:<same agent ID>:<verified dedicated Support session>",
    "endpoint": "http://127.0.0.1:18789/tools/invoke",
    "gatewayTokenRef": "support-openclaw-gateway",
    "timeoutMs": 10000
  },
  "dispatchEnabled": false,
  "dispatchApproval": {
    "reviewed": false,
    "reviewId": "<actual all-Support-Admin dispatch review ID>",
    "expiresAt": "<approved UTC expiry>",
    "allAuthorizedRecipients": true
  },
  "worker": {
    "enabled": false,
    "reviewed": false,
    "ownershipReviewed": false,
    "workerId": "<existing verified worker owner, or reviewed first owner>",
    "expiresAt": "<approved UTC expiry>",
    "intervalMs": 5000,
    "leaseMs": 120000,
    "batchSize": 20,
    "dispatchPolicy": {
      "version": 1,
      "application": "support",
      "environment": "PRODUCTION",
      "erpSite": "https://erp.abit.ai",
      "reviewed": false,
      "reviewId": "<actual prospective activation review ID>",
      "notBeforeMs": "<integer Unix milliseconds fixed at approved activation>",
      "allowedKinds": ["TICKET_CREATED"],
      "channels": ["whatsapp"]
    }
  }
}
```

The reviewed template document uses the same version/application/site/environment/review/expiry envelope and exactly this payload shape:

```json
{
  "templates": {
    "TICKET_CREATED": {
      "whatsapp": {
        "version": "support-admin-ticket-created-v1",
        "textBody": "ABiT Support — New client ticket\nTicket: {{payload.taskId}}\nClient: {{payload.customer}}\nProject: {{payload.projectId}}\nSubject: {{payload.subject}}\nPriority: {{payload.priority}}\nReview: https://support.abit.ai/#support-portal/ADMIN"
      }
    }
  }
}
```

The OpenClaw provider uses `textBody`; Meta template name/language/bodyParameters are not required. The rendered text must be nonempty, at most3500 characters and16384 UTF-8 bytes. The session must have the exact `agent:<agentId>:` prefix, with a dedicated suffix; `main` and `global` are rejected. Names alone do not establish conversation ownership. Existing Gateway bearer authority is broader than message-only authority, so private-reference custody needs its actual security review; this packet grants no new operator permission.

### Prospective dispatch and settings

Choose and persist `notBeforeMs` immediately before the reviewed staged release, after the intended sender/recipient validation. The amendment requires a fixed integer at or after its actual preflight capture and plan preparation, not later than the current validation time, and before expiry; owner preflight may be at most15 minutes old. Do not substitute the process start time on every restart or reuse this document's preparation time. The outbox applies the cutoff to the immutable original event creation timestamp, and the transport additionally checks retained delivery creation time. Historical events before the cutoff remain held even if delivery rows were never expanded. New tickets created between that cutoff and later manual enable can queue; review this finite interval and enable promptly after fresh sender/roster proof, or prepare a fresh separately reviewed cutoff instead of silently replaying an old activation window.

Keep exactly one worker owner in the existing application; no additional service is needed. Before using a first worker ID, verify that no different persisted ownership exists. A configuration approval sets proven review flags and configuration `dispatchEnabled`/`worker.enabled` to true, while the ordinary Admin switches remain off throughout staging. The controller reads the actual ERP-site settings row using SQLite `mode=ro`/`query_only`, matches its revision and whole-row hash to sealed preflight, and repeats the check before drain, after drain, while stopped and after startup. It also verifies no other worker owner/active lease. Changed settings, metadata, worker ownership or stale inputs fail the release; the controller never resets switches or notification history. It revalidates configuration/template/preflight hashes and secret-file custody immediately before install, without reading secret bytes. Only after successful staging and fresh sender/roster proof, read the current revision with `GET /api/support/admin/messaging/settings` and apply the ordinary same-origin authenticated Admin request:

```json
{
  "expectedRevision": "<fresh integer revision>",
  "whatsappEnabled": true,
  "emailEnabled": false,
  "workerEnabled": true
}
```

This is `PUT /api/support/admin/messaging/settings`; all three switches and an integer revision are required. The settings request saves state; the existing worker dispatches on its next admitted cycle. It cannot supply credentials, recipient addresses or bypass the external configuration review. Leave email, reply and assignee-message lanes outside this initial policy.

### Validation execution and evidence boundary

The existing application exposes readiness/settings and verified ingress routes only. It has **no outbound test-send HTTP endpoint**. Do not invent a route, insert a fabricated Client event or send through a different tenant. A single owner-authorized labeled transport test, if supported by the verified existing OpenClaw sender interface, must use the same Support account/agent/session and a freshly verified enabled Support Admin's canonical ERP `User.mobile_no`. For example, the reviewed text may be:

> ABiT Support — WhatsApp validation. This is one approved setup test for new-ticket Support Admin alerts. No customer ticket has been created. Validation: <exact run ID>.

Record that test separately from native Client-ticket acceptance. The installed adapter's supported Gateway operation is `POST http://127.0.0.1:18789/tools/invoke` with `tool:"message"`, `action:"send"`, exact `agentId`/`sessionKey` and `args.channel:"whatsapp"`, `args.accountId`, `args.target`, `args.message`, and a stable idempotency key. The runtime supplies authorization server-side through its reviewed secret reference. This is not permission to extract or copy the protected owner credential.

For actual application acceptance, use a separately approved Client actor/customer/project already admitted by the current production Client scope, submit the normal Client form once with a clearly labeled QA subject, and retain its request ID. Require native Task readback and one durable `TicketCreated` event with `CLIENT_TICKET` origin. After complete current Admin expansion, require one WhatsApp delivery per eligible canonical Admin; each send must have a durable attempt and a provider receipt matching the exact account, target, channel, stable key and message ID. Missing or ambiguous contact is an explicit blocked delivery, not successful fanout. Verify ordinary request replay preserves the same Task/event/delivery identities only if that replay is included in the approved QA protocol.

The existing `/srv/abit-dev-linux/support-portal-dev/logs/support-final-read-and-native-qa-protocol-20261204.md` authorizes Ruman's internal timer/Task tests in PROJ-0189/ABIT LLC and expressly excludes Client tickets, WhatsApp sends and messaging changes. TASK-2026-06515/TASK-2026-06516 are internal fixtures and cannot establish this acceptance. Those restrictions describe the existing internal fixture records; they are not a global prohibition on the current user-authorized WhatsApp work. Acceptance still needs an actual eligible Client scope, and internal tasks cannot be repurposed. No qualifying Client test scope has been established by this packet.

A matching OpenClaw native receipt proves `ACCEPTED`, not handset delivery/read. The current readiness response deliberately returns `nativeAcceptanceVerified:false`; enabling settings cannot turn that field into proof. Capture actual durable acceptance evidence and independently observed delivery separately. On timeout or ambiguous provider response, preserve `UNCERTAIN` and reconcile the retained attempt; do not automatically resend. To pause, turn off the existing worker/channel settings while retaining the cutoff, state and evidence.

### Candidate controller inputs and verification

The new optional amendment contains exactly `version`, `purpose`, `referenceKey`, `previousReference`, `nextReference`, `configurationSha256`, `templatesPath`, `templatesSha256`, `preflightPath` and `preflightSha256`. Its purpose is `SUPPORT_WHATSAPP_REFERENCE_ADDITION`, its key is `messagingConfigurationFile`, and the prior reference must be absent/null. Derive paths from the exact reviewed candidate's build ID and first eight source characters:

- Configuration: `/opt/abit-support/configuration/support-whatsapp-<build>-<sha8>.json`
- Templates: `/opt/abit-support/configuration/support-whatsapp-templates-<build>-<sha8>.json`
- Root-owned nonsecret preflight: `/opt/abit-support/evidence/support-whatsapp-preflight-<build>-<sha8>.json`
- Private runtime token reference: `/opt/abit-support/configuration/support-openclaw-gateway.token`

The last path is a required approved reference specification, not an existing credential discovery or an instruction to copy the protected owner's token. No file at these proposed paths was created. Config/templates require UID999 and mode0400/0600; preflight requires UID0 and mode0400/0600. Existing file checks reject symlinks, extra hardlinks and noncanonical paths. The template has its own amendment hash; only the top-level configuration is added to the runtime `referenceHashes` set.

Actual root-sealed preflight must bind candidate source/build/artifact, prior source, capture time, config/template hashes, runtime identity, exact Gateway endpoint/account ID, actual enabled/configured/linked/running/connected account status, independent Support agent/session ownership, approved private credential-reference custody/readability, reviewed first/existing worker ownership and no active consumer, and the paused settings revision/whole-row SHA256. It must attest read-only collection, zero sends/native writes/service changes and no copied/output credentials. Do not fill accepted values from this schema or synthetic test fixtures; obtain them through an approved owner/runtime procedure.

The successful public release receipt reports `messagingStaging` with installation status, the observed paused switches/revision, an observation timestamp and `nativeAcceptanceVerified:false`. That timestamp precedes public ingress restoration; it is not a guarantee about later Admin actions. A failed release preserves notification rows, cutoff and uncertain attempts. Existing reconciliation-only rollback, no automatic database restore, no automatic old-writer restart, and zero-active-work gates remain unchanged.

Focused synthetic cases were added in the existing `tests/support-state-preserving-upgrade.test.mjs`, covering missing/mismatched approval, exact references/custody/hashes, wrong site/account/routing, static recipients/extra channels/credentials, template scope, stale/future cutoff, worker substitution, switch/revision/metadata races in the actual embedded Python settings gate, unchanged Assistant reference, combined-amendment denial, native scope/state/service preservation and stopped-only rollback. Test source is prepared, not a passing native or Azure result. All tests/builds remain on the existing Azure194 path.

### Fresh normal Admin read — 4 December 2026, 21:46 Asia/Dubai

At17:46:24Z, the normal signed-in Messaging page returned HTTP200 from both application endpoints. Settings revision1 still had WhatsApp/email/worker off, WhatsApp `UNCONFIGURED`, worker `UNAVAILABLE`, and `dispatchEnabled`/`nativeAcceptanceVerified` false. Public health continued to identify healthy build10933/source7acd033e. The ordinary authenticated application request worked; a prior generic fetch401 was not evidence of a broken session. No settings or native writes occurred. Evidence: `/srv/abit-dev-linux/support-portal-dev/logs/support-whatsapp-messaging-normal-read-2026-12-04T17-46-27-655Z.json`.

### Azure validation and native Admin roster — 4 December 2026, 21:52 Asia/Dubai

Azure194 build [10968](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10968) succeeded at21:52:13 Asia/Dubai (17:52:13Z) for exact source `3059a04eeade83a011c2c14f2596b773a11d266c`. TestRun1002687 recorded **1,350/1,350 passed**, with zero failures, errors or skips. This is the completed Azure validation for the source amendment described above. Artifacts: candidate6187, evidence6188, PDF6185 and PWA6186. Status receipt: `/srv/abit-dev-linux/support-portal-dev/logs/azure-whatsapp-10968-status.json`.

The selected artifact review verified16 evidence files and8 PNG captures. Candidate range retrieval returned `CANDIDATE_RANGE_UNSUPPORTED`; the full candidate payload was not downloaded or independently byte-verified. The review receipt retains `complete:false` and native acceptance false; selected screenshots carry automated evidence rather than a completed human visual-acceptance claim. Receipt: `/srv/abit-dev-linux/support-portal-dev/logs/azure-hotfix-10968-selected-artifact-review-20261204T175252Z.json`.

A fresh native ERP read at21:49:21 Asia/Dubai (17:49:21Z) found5 enabled Support Admins, including Muhammad Kamran. All5 have Support Portal Enabled off, which does not remove Admin notification eligibility. All5 native mobile contacts passed the implemented format check, with zero duplicate phone groups **within this Admin cohort only**. This establishes neither WhatsApp registration/account connectivity nor message acceptance/delivery, and does not claim uniqueness across the full Staff directory. The read made zero native writes and sent zero messages. Evidence: `/srv/abit-dev-linux/support-portal-dev/logs/support-admin-native-read-20261204T174921Z.json`; SHA256 `c3ff09750581e7231c80865ce4b7f29c5bdf742acc44c74603d00d7620c9059c`.

No production deployment or channel activation is recorded by this checkpoint. Latest verified live state remains build10933/source7acd033e with messaging switches off. The existing Linux sender and sanctioned production sealing route are being inspected through available authorized read-only mechanisms; authenticated sender/account proof, approved private runtime binding and actual notification acceptance remain outstanding.


### Normal sender access and release custody — 4 December 2026

The owner's latest direction was to investigate the existing Linux sender autonomously. The supported normal command `openclaw channels status --channel whatsapp --json --timeout 10000` ran once at 17:52:49–17:52:57Z under the unchanged MCP identity/environment, without `--probe`, profile substitution or identity provisioning. Installed source confirms its read-only status mode. The Gateway RPC returned `DeviceIdentityRequired`, so its config-only fallback is not a live WhatsApp account result. The fallback's default workspace configuration file does not exist; zero fallback channels must not be reported as an unconfigured/offline owner account. The earlier normal Control UI also required Gateway authentication. No approved existing workspace sender reference was found, and no protected owner profile or browser auth storage was read. Evidence: `/srv/abit-dev-linux/support-portal-dev/logs/support-openclaw-current-identity-status-20261204T175257Z.json`.

A separate read-only review verified the production boundary. The current MCP UID 722237112 cannot write the root-owned control, configuration, evidence, controller or drop-in paths. The current sealed plan still identifies 10933/artifact6162/source7acd033e with no messaging amendment. Existing Azure 196 `statePreservingUpgrade` validates and executes an already-sealed fixed controller; its UID 999 agent deliberately cannot prepare private configuration/evidence/state. The sanctioned preparation/sealing scripts require OS root, and no callable preparation service or connector action was found. Historical 10933 scripts bind prior 10922 and cannot be reused for current 10933→10968. No release or permission-change attempt occurred.

Remaining activation inputs are therefore an authorized normal existing OpenClaw device/sender interface, actual account and Support routing evidence, an approved runtime credential reference, and privileged sealing of the fresh candidate-bound WhatsApp configuration/review/controller plan through the existing release process. This is an access dependency, not evidence that the existing WhatsApp account is disconnected. No token/password is requested in chat; no device pairing, credential copying or approval flag has been fabricated.

Consolidated exact-source validation evidence: `/srv/abit-dev-linux/support-portal-dev/logs/azure-whatsapp-10968-completed-review-20261204T175430Z.json`, SHA256 `954d12debc4fb5917710512668272832056f2d647a41f813fdba9b1596c1a474`. All 16 selected files matched their recorded byte sizes/hashes; all 8 selected PNG and renderer-HTML hashes are identical to the already reviewed 10958 evidence. Workspace 19/19, login 10/10, assignment 5/5 and component captures 32/32 passed. Candidate range retrieval remains unsupported, so complete candidate payload verification is not claimed. The Azure observer finished with `running=false`, exit 0 and no observation errors. Production deployment and real-message delivery remain unperformed.
