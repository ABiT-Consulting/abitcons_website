# QA fix — exact Assistant reference amendment

Date: 4 December 2026 (Asia/Dubai)
Scope: existing Support Portal release, existing Master Project and existing central relay

## Observed cause and existing infrastructure

The verified live runtime at `/opt/abit-support/configuration/support-production-runtime-1d0a9309.json` omits `relayConfigurationFile`, `messagingConfigurationFile` and `speechConfigurationFile`. Assistant availability therefore has no production binding.

The existing backend identity `mcpdev` completed authenticated, read-only account and complete project-catalog requests against the existing relay. Both returned HTTP 200; account scope matched and the exact registered Master Project was present. No prompt, notification, ERP mutation, credential copy, browser/profile change or service modification was performed.

## Exact proposed binding

Private target: `/opt/abit-support/configuration/support-relay-master-20261204.json`
Reference key: `relayConfigurationFile`
Owner: `mcpdev` (UID 999), private mode 0600 or 0400.

```json
{
  "version": 1,
  "environment": "PRODUCTION",
  "reviewed": true,
  "erpSite": "https://erp.abit.ai",
  "namespace": "abit:support",
  "projectId": "g-p-6aeae0fee2148191a1c070d0bb8933dd",
  "relayUrl": "http://127.0.0.1:8810/chatgpt-relay",
  "tokenReference": "/srv/abit-dev-linux/relay-runtime/secrets/relay.token",
  "reviewId": "support-assistant-master-20261204",
  "expiresAt": "2027-12-03T09:00:00.000Z"
}
```

The expiry equals the verified existing runtime authority. The existing adapter keeps requests in a deterministic `abit:support` thread keyed by ERP site, canonical ERP User and Master Project. Current native permissions and explicit command review continue to apply.

The proposed file is retained in the existing development evidence directory as `support-relay-master-20261204.proposed.json`. Its SHA-256 is `d5f843b3cc59e6be4633755df622917b4d832126f5937f2307ab35bf9471040f`. This documentation does not install it.

## Narrow release admission

The default release path still requires full configuration equality. The optional amendment permits only the addition above from an absent/null previous reference.

The plan and exact candidate review must contain identical `assistantReferenceAmendment` objects with exactly these fields:

```json
{
  "version": 1,
  "purpose": "SUPPORT_ASSISTANT_REFERENCE_ADDITION",
  "referenceKey": "relayConfigurationFile",
  "previousReference": null,
  "nextReference": "/opt/abit-support/configuration/support-relay-master-20261204.json",
  "configurationSha256": "<exact private configuration bytes>",
  "preflightPath": "/opt/abit-support/evidence/support-relay-preflight-<buildId>-<source8>.json",
  "preflightSha256": "<exact root-sealed preflight receipt bytes>"
}
```

The new configuration must also appear with the same digest in the candidate's existing reference-hash map and must be absent from the prior map. Its file must be private, regular, canonical, singly linked and owned by UID 999. The preflight receipt must be private and root-owned, reference the exact prior source, and be no older than 24 hours. Its exact schema is enforced by `validateSupportAssistantReferenceAmendment`; it proves existing-runtime identity, matching authenticated account scope, complete catalog, exact Master Project, no credential output/copy, no prompts/messages and no service change.

Fresh unsealed preflight evidence is retained as `support-relay-preflight-20261204.proposed.json` in the existing logs directory. The release preparer must seal those observed bytes at the candidate-derived evidence path; it must not invent a successful receipt.

Every unrelated configuration reference, native operation, Project/Company scope, service, account, state identity, timer writer, approval constraint, rollback action and zero-active-work requirement remains governed by the existing checks. WhatsApp, email and speech are not activated by this amendment.

## Remaining WhatsApp and email boundary

OpenClaw 2026.11.5 responds healthy on the existing loopback Gateway. The documented passive status operation, without profile substitution or a credential probe, returned a configuration-only fallback with zero configured channels in `/srv/abit-dev-linux/.openclaw/openclaw.json`.

That result does not establish whether the owner's actual WhatsApp account is linked or disconnected. The current MCP service has `ProtectHome=yes`; the owner's existing `/home/jimran@abitcons.com/.openclaw` profile is outside its accessible configuration. No approved Support-readable Gateway credential reference or verified existing Support agent/session routing has been obtained.

Activation still needs the actual existing account's authenticated status and an approved runtime credential reference plus exact Support agent/session ownership. No new pairing, profile substitution, protection bypass or broad Gateway grant is included. Email additionally needs an existing authorized Support sender/mailbox/folder and ingress consumer ownership. Neither transport has been activated or tested by a real send.

## Validation status

Eight new Azure regression declarations cover correct addition, wrong paths/old reference, mismatched plan/review, file ownership and exact hashes, incorrect ERP/project/provider scope, stale or non-passive evidence, and attempts to activate another integration or expand native/runtime scope. Static syntax and diff review precede Azure execution. No local build/test suite, sealing, release or production configuration mutation is claimed.
