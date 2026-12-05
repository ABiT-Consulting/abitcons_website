# Support Portal v2 — code implementation checkpoint

Date: 2 December 2026, Asia/Dubai

Repository: `ABiT-Consulting/abitcons_website`

Existing branch: `dev/support-v2-w01-20261201`

Starting revision: `317961561bed1b94f5c9a57056a0af9006d0765a`

## Delivery boundary

This pass follows the owner's instruction to finish the remaining source implementation before the consolidated test pass. The existing Linux checkout was used. No new checkout, replacement browser, service, deployment, native business record or real-recipient message was created.

**The changes in this commit have not had the combined functional, integration, native-platform or acceptance test pass.** Source inspection and syntax checks are recorded separately. Earlier Azure 10777 results apply to application revision `70d9a632`, not to the changed application source in this commit.

## Source implementation

| Packages | Source now provided |
| --- | --- |
| W03, W05, W06 | Exact Client customer/project/task mutation scope; durable request correlation using verified installed native metadata; Task-ID retention before subsequent verification; same-body reply and private-file admission; internal creation and native assignment integration. |
| W07 | Reviewed DEV/PRODUCTION native assignment contract; direct ToDo create and exact cancellation adapter; truthful native API principal; fresh assignment snapshots; read-only authoritative terminal-outcome journal adapter for uncertain/rejected commands. |
| W06, W08 | Existing Hafilat outbound proxy contract, durable per-recipient send identities, original alert correlation, separate authenticated quote-based relay lookup, and existing Meta-signature ingress. Provider HTTP acceptance is not recipient delivery. |
| W09 | Actual SMTP, IMAP and MIME adapters. Config-selected cryptographic DKIM or pinned signed-gateway sender verification, original per-recipient reply-token/thread binding, read-only ascending UID consumption, and size-only quarantine for empty/oversize messages. |
| W06–W09 | One explicitly enabled worker with ownership lease, independent lanes, pause/resume, runtime request-drain accounting and preserved uncertain outcomes. Portal, message and confirmed internal assignments all feed idempotent developer notifications. |
| W06, W08, W09 UI | Admin-only Messaging screen and persisted WhatsApp/email/worker switches. Revision conflict handling and audit rows. Controls can narrow external approvals; they cannot edit secrets or grant new provider/recipient authority. Initial controls are paused. |
| W10, W11 | Separate production timer ownership/handoff, original ledger identity checks and quiescence; authoritative assignment-history adapter for historical manual time. |
| W12 | Explicit environment propagation for the existing relay, speech, report and time components. No second relay or live DevPulse writer is started. |
| W13 | Explicit production profiles for desktop, Android, iPhone/iPad and PWA; compiled package/origin/configuration identity; production PWA path `/support-app/`; DEV remains `/support-dev/`. |
| W14, W16 | Complete backend dependency packaging; explicit Linux/systemd installation plan and separately approved activation; exact source/artifact/host/runtime admission; private persistent state; retained recovery material and stopped-unit restoration. |

Existing roles remain Client, Assignee and Admin. Admin retains Assignee capabilities; there is no separate Team Lead role. W04's existing application registry remains part of the candidate.

## Native runtime composition

`server/index.js` selects exactly one explicit runtime. Production and DEV configuration cannot be active together. Production requires explicit environment, timer and assignment references, verifies its effective ERP site before state initialization, and rejects ambient fallback references.

Business writes without an explicit runtime admission callback are denied. Reads and normal login remain available. A configured runtime binds each native mutation to the actual operation/body, actor, Task, Project, Company and source revision; Client writes additionally bind the reviewed customer scope. An old preview or successful source build does not grant native-write authority.

The implemented production host adapter is **Linux/systemd with Node 24 and private SQLite application state**. This is a source implementation option; it is not evidence that the existing production origin or ERP database uses this platform. ERP continues to own its native Task, ToDo and Timesheet records.

Production configuration references recognized by the entrypoint:

- `environmentFile`, `timerConfigurationFile`, `assignmentContractFile`
- `clientScopeFile`, `clientIntakeConfigurationFile`
- `assignmentHistoryConfigurationFile`, `assignmentOutcomeConfigurationFile`
- `messagingConfigurationFile`, `relayConfigurationFile`, `speechConfigurationFile`
- `platformConfigurationFile`, `pwaArtifactRoot`
- `legacyTimeReadConfigurationFile`, `enrollmentsFile`, `visibilityManifestFile`

Private references and business data are not committed. Installed native metadata, unique-index evidence, actual ownership and real host configuration must match before activation. The source does not invent an Employee, Project, Company permission, native index or production origin.

## Notification and reply behavior

The same protected database owns ticket notifications, assignment events, replies, message receipts and worker ownership.

1. Accepted Client intake durably records the ticket mapping and notification event.
2. Current enabled Admins are enumerated from ERP. WhatsApp and email delivery states remain independent.
3. Alert preparation binds the current native assignment version. Only an accepted, persisted provider receipt activates reply correlation.
4. An authenticated reply resolves the current Admin and the exact original alert. Ambiguous assignee names require clarification.
5. The existing unified assignment workflow performs native mutation and exact readback.
6. Only verified assignment events produce developer notices. Portal and internal-create assignments use their own durable source identity, not a fabricated inbound reply.
7. Unknown send or native-write outcomes remain pending for reconciliation; they do not trigger a blind retry.
8. Worker stop prevents further lanes and drains an already admitted operation before stores and writer ownership are released.

The main private messaging configuration is pinned and rechecked. Current settings, configuration expiry, recipient mappings and dispatch approval remain effective at the final provider boundary. Saving UI preferences does not directly send a message.

### Email verification choices

`SMTP_IMAP` uses the pinned production dependencies `nodemailer`, `imapflow` and `mailparser`.

- `DKIM_ALIGNED` performs real cryptographic verification through pinned `mailauth`, with strict author-domain alignment and a reviewed domain policy. The exact author mailbox must still map to an enabled ERP Admin, and the original secret reply token and message thread are mandatory. Domain signing alone does not identify a human.
- `SIGNED_JWS_ED25519` supports an independently installed trusted mail gateway with a pinned public key and exact signed raw-message/sender/account scope. Its signing protocol and gateway obligations are documented in the source. No claim is made that the existing provider already emits this attestation.

Ordinary From fields and textual Authentication-Results headers are not treated as authenticated commands. SMTP acceptance and a copy in a Sent folder are distinct; lost-send reconciliation requires an explicitly authoritative acceptance archive.

## Platform packaging

The existing `platforms/support-dev/` source tree is retained. Production preparation is explicit and binds the reviewed HTTPS origin and application identity:

```text
--environment PRODUCTION
--config FILE
--expected-origin HTTPS_ORIGIN
--application-id PACKAGE_ID
--platform desktop|android|ios|pwa
```

A DEV configuration JSON cannot convert a compiled DEV binary into a production binary. Android BuildConfig, iOS compiled metadata and desktop package metadata bind the intended environment and configuration bytes. Production PWA assets are tied to their compiled profile and asset hashes.

Actual platform builds, signing identities, installation, upgrades and physical-device journeys remain for the combined validation phase. Existing Azure definitions remain authoritative; no GitHub Actions workflow was added.

## Preservation

- Existing `index.html`, `src/style.css` and `src/support-dashboard-ui.js` were not changed.
- New Messaging navigation is Admin-only and cleared on sign-out, role change or session change.
- Existing Client markup was preserved; authenticated before/after Client regression is still required.
- Live DevPulse, Hafilat, Cloudflare/DNS and production services were not changed.
- No production deployment, merge, native time write or real-recipient message was performed.
- Root dependency manifests were updated without installing packages or running lifecycle scripts. Generated local `node_modules/.package-lock.json` changes were excluded.

## Source checks performed

- All **44 changed/new JavaScript, CommonJS and ECMAScript-module files** passed `node --check`.
- All **5 changed/new JSON files** parsed successfully.
- Static relative-import path inspection found no missing target files.
- `git diff --check` passed.
- `index.html`, `src/style.css` and `src/support-dashboard-ui.js` remained byte-identical to the starting Git revision.

These are syntax, source-preservation and wiring-path checks only. No application was started; **functional tests: 0, builds: 0, native acceptance runs: 0** for this source pass. Dependency audit and native Java/Swift/Gradle compilation are deferred.

## Consolidated validation still required

The next test pass must validate this exact code revision and new dependency lock, rather than reuse the earlier build as proof:

1. Source/unit regression, dependency audit and full backend/frontend/PWA candidate build through the existing Azure workflow.
2. Native role and Client-isolation regression, including preserved Client ticket/reply/attachment behavior.
3. Native internal create → assign → My Tasks → Start → Stop → exactly one Draft/non-billable ERP time record.
4. Portal/WhatsApp/email approval, assignment, ambiguity, current-role revocation and developer notification journeys.
5. Shared, manual and independent time, historical attribution, uncertain native outcomes and receipt reconciliation.
6. Reports, Urdu/Unicode output, speech/relay behavior and all required signed platform/device journeys.
7. Migration, sole-writer handoff, rollback rehearsal and the original T01–T28 acceptance register.

The actual source/hosting/schema baseline, current account permissions, authoritative history, approved messaging routes/contacts/templates, device/signing references and final production target remain operational inputs. Unknown installed-host/schema differences can still require source adaptation. Final production approval remains tied to a concrete tested candidate and rollback evidence.

## ERP progress reporting

No work package was marked Completed in this pass. Full acceptance has not been performed.

The attempt to read W01 through the existing ERP credential reference returned HTTP 403. No ERP status or progress-note write was attempted after that rejection; this source checkpoint must not be described as an ERP-verified update. Existing assignments, descriptions, dates and history were not altered.

Relevant task links remain in the existing W01–W16 register. This file records the source work so it can be linked to the permitted ERP progress update when record access is available.
