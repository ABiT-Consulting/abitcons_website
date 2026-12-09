# Support Portal v2 — release readiness, 2 December 2026

Project **PROJ-0189**. [Draft PR 19](https://github.com/ABiT-Consulting/abitcons_website/pull/19). This is the remaining delivery plan for the approved full specification, not a release approval or a completed-workflow claim. Current source/artifact, preview-renewal, browser and native-scope readback evidence is indexed in [the readiness evidence record](RELEASE-READINESS-20261202-evidence.json).

## Verified position and evidence boundary

[Azure build 10777](https://dev.azure.com/abit-consulting/Common/_build/results?buildId=10777), definition 194, succeeded from **`70d9a632ebe84483faf9ff2f482fe0e80a75b67e`**: **902/902 automated tests**, TestRun 1001924, and **10/10 installed Azure preview checks**. Artifact 5986 is the Node 24 candidate with entrypoint `server/index.js`. The current read-only file review verified all **692 content files**, their checksums, and **450 Git-derived files** against that source.

- Content digest: `56a9077bd51721323f07e7a670c9c9325d73102b762b1a15059796c29e0eb1c8`.
- Manifest SHA-256: `3510c36d1e4557f985d415de98447ae03cb51091666c039a2ecca59017f0a002`.
- Historical native evidence: the installed 10775 adapter verified **20/20 records in its explicit read-only scope**, with no native business mutations. Its unchanged module was reused for 10777. It does not prove the new create/assignment/timer journey, complete historical assignments or global legacy coverage.
- Historical PDF evidence: six English/Urdu/mixed/wrapped pages reviewed; four exact logical-text/snapshot checks. Supported-viewer copy behavior and installed native screen/CSV/PDF parity remain open.
- Original temporary raw native execution files are no longer available. The [10777 Git evidence record](CI-10777-evidence.json) retains sanitized historical results and digests. Current source/release and browser receipts are retained privately in the existing runtime logs. Historical results are not represented as newly repeated observations.

**No installed T01–T28 acceptance pass or full package completion is claimed.** The new internal create → native assignment → My Tasks → Start → Stop → exactly one Draft/non-billable ERP record journey has not been executed.

| Current planning category | Count | Packages |
|---|---:|---|
| Full acceptance Completed | **0/16** | None |
| DEV checkpoint ready, acceptance pending | **8** | W02, W03, W04, W06, W08, W09, W13, W14 |
| Currently Working | **7** | W05, W07, W10, W11, W12, W15, W16 |
| Baseline investigation pending | **1** | W01 |
| Remaining full acceptance | **16** | W01–W16 |

These categories do not rewrite ERP statuses or dates. Existing task assignments, descriptions, dates, collaborators and history remain preserved; task updates require separate ERP readback.

### Current viewing and authentication checkpoint

The existing Linux Chrome/CDP 9228 session and Guacamole connection 2 are retained. At **21:49:27 Asia/Dubai on 2 December 2026**, read-only DOM observation showed:

- DEV preview: `ABiT Support — DEV`, password field and **Sign in to Support** visible; no Sign Out.
- Existing `https://support.abit.ai/#support-portal` tab: password field and **Sign in to ABiT Portal** visible.
- Existing `https://dash.cloudflare.com/login` tab: **Sign in to Cloudflare**, password and SSO choices visible; no observed challenge.

No new browser/profile, credential read or login impersonation was performed. This is **not authenticated workflow acceptance**. The renewed READ_ONLY_PREVIEW at `http://127.0.0.1:18189/#support-portal`, accessed inside the existing Linux viewer, expires **22:45 Asia/Dubai**; temporary viewer cleanup is scheduled for **23:00 Asia/Dubai**, both on 2 December 2026. Availability after those times is not promised. The private owner handoff retains the actual authenticated viewer link.

## Engineering work we own

| Priority | Concrete implementation/integration work | Required verification |
|---|---|---|
| 1 | Finish a legitimate native assignment contract and adapter after reviewing effective installed hooks. The current contract names `frappe.desk.form.assign_to`; its `notify=0` field is not verified notification suppression. A direct native ToDo route is a reviewed-source candidate, not an enabled suppression contract. | Exact native Task/ToDo/share access, permission enforcement, duplicate/concurrent actions, native outcome/readback and notification behavior. No false suppression receipt or blind old-assignment restore. |
| 1 | Connect the approved isolated DEV runtime to the existing permitted native scope and activate its real sole-writer controls. | First Admin create/assign/My Tasks/Start/Stop journey; one Draft/non-billable native record; complete exact readback and pending/retry recovery. No live DevPulse cutover is needed for isolated initialization. |
| 1 | Provide a reviewed isolated Client mutation path or equivalent explicitly scoped DEV comparison target. Current NATIVE_DEV admission denies legacy Client Task/reply/upload mutations. | Actual T02/T11 ticket, reply and attachment journeys plus before/after Client regression, without opening unrelated native writes or changing existing screens. |
| 2 | Bind authoritative history and installed transport/relay references; finish native all-mode/report/message/device integration and resolve observed defects. | T12–T28 evidence, including actual delivery/ACK, native totals, physical-device recovery and export/voice parity. Current assignment cannot substitute for historical eligibility. |
| 3 | Implement the explicit production runtime, backend deployment/bridge and real host-specific ledger ownership/handoff contracts. Existing runtime, timer and assignment configuration readers are DEV-only; absence of DEV configuration is legacy behavior, not a production admission policy. | Exact frontend/backend artifact-to-runtime parity, approved private state, startup/shutdown/admission, real sole-writer ownership and rehearsed rollback on the actual platform. DEV labels/guards are not removed or repurposed. |

### Exact source areas and prerequisites

- Native assignment: `server/erp-support.js`, `server/support-assignment-config.js`, `server/support-dev-mutation-policy.js` and the existing `server/support-assignment-workflow.js`. Effective installed hooks and notification behavior are needed to finalize the native adapter contract; source implementation and CI can proceed behind the closed native gate.
- Isolated Client regression: `server/erp-support.js` and `server/support-dev-mutation-policy.js`. The missing input is exact permitted Client DEV record scope and authenticated baseline, not a blanket Cloudflare dependency.
- Production runtime and time ownership: `server/support-dev-runtime.js`, `server/support-devpulse-config.js`, `server/support-assignment-config.js`, `server/index.js` and the actual deployment configuration. Host/service/storage/bridge identity is required for the platform-specific adapter and rollout; the existing DEV guards remain in force.

### Deployment compatibility that must be resolved

Historical website pipeline 168 builds and archives **`dist/` only** as `web-dist.zip`; release 17 applies that ZIP through IIS. The inspected retained successful archive has 755 entries and **no `server/index.js`**. It cannot deploy the new Node 24 backend, its private configuration or its ledger/state lifecycle.

The historical IIS/deployment-group records do not establish today's origin. The active `support.abit.ai` frontend, effective bridge destination, `abitask.abit.ai` backend revision and database engine/schema remain unverified. We must make the Node backend service/artifact/state installation and frontend/API route concrete for the actual host. No Linux/SQLite production assumption, arbitrary IIS deployment, main-branch release trigger or new DNS setup is included in this plan.

## Prioritized path and conditional effort

Ranges are focused engineering/QA estimates after the listed prerequisites arrive, assuming minor integration defects. They exclude owner response, certificate provisioning, external distribution review and unknown historical-data reconstruction. Available source/build evidence is reused; only changed or required installed acceptance is rerun.

| Order | Packages / gate | Exit evidence and dependency | Conditional effort |
|---|---|---|---:|
| A, immediately | W01 / G1 | Actual source/route/schema and authenticated Client baseline; complete environment decisions relevant to the next phase | **4–8h** after usable host reports/login; source/provider mismatches require re-estimation |
| B, alongside A where safe | W02–W07, W10 / G2–G4 | Safe native assignment path, roles/isolation/apps, own catalog/internal create and first exact timer-to-ERP flow; baseline dependent final acceptance stays open | **8–16h** after native hook/scope/login prerequisites |
| C | W11–W12 / G3 | Shared/manual/independent time, authoritative history/overlap, native report/export and voice parity; depends W10 | **12–24h** after usable history/relay references |
| D, parallel after W07 | W06,W08,W09 / G4 | All-Admin fanout; WhatsApp/email assignment, confirmation, dedupe/recovery and Hafilat coexistence | **6–12h** after transport ownership and permitted recipient tests |
| E | W13 / G5 | Approved package identities/signing/distribution; Windows/Android/macOS/PWA/native iPhone+iPad real-device matrix against stable integrated APIs | **16–32 tester-hours**, typically **2–4 working days** with parallel devices/operators |
| F, partly parallel | W14 / G6 preparation | Real host deployment contract, engine-specific migration/restore, historical reconciliation, active/uncertain work and single-writer/producer rollback rehearsal | **8–16h** on a known compatible target; unknown platform adaptation is additional |
| G | W15 / G6 preparation | All T01–T28 and 20 audit areas accepted; critical defects closed; exact RC regression/load/recovery evidence and sign-offs | **8–16h** after dependencies and ordinary fixes |
| H | W16 | Concrete release packet, separate final production approval, approved cutover, live parity/regression, observation and handover | **2–4h** packet; **1–3h** cutover plus agreed stability window |

**Planning envelope:** first usable native core journey in **1–2 working days after its essential prerequisites clear**; full release candidate in approximately **5–10 working days** if inputs, signing, devices and parallel reviewers are available promptly. Current evidence does not support a three-hour full-scope completion commitment. A firm release date cannot be established before the unknown host/schema, native assignment behavior, history source and distribution constraints are resolved.

The main feature chain is W05 → W10 → W11 → W12 → W13. W06 → W07 → W08/W09 can proceed alongside it. W14 depends on W03–W13; W15 closes all relevant package acceptance; W16 follows W14/W15 and sign-off.

**T23:** the specification requires four shared active hours to produce 2h+2h, and 3,601 equal seconds to produce 1,201+1,200+1,200. It specifies the behavior, allocations and native evidence, not a separate mandatory fresh four-hour tester wait. Record an explicit legitimate DEV test protocol; mocked allocation results alone do not satisfy native acceptance.

## Consolidated essential owner actions

| Owner / affected packages | Exact required action |
|---|---|
| Existing routing and actual hosting/database owners — W01, W14, W16 | For exactly `support.abit.ai` and `abitask.abit.ai`, provide current effective record/Worker/load-balancer/tunnel destination, proxy state, origin service host/port and configuration time/revision. On that established host, report the relevant binding/service/process, executable/runtime, physical/source paths, deployed revision/local-change or artifact hashes, effective bridge destination and non-secret database provider/catalog/schema identity. Inspect tables/columns/keys through that engine's native read-only metadata route. No credentials, connection strings or business rows. |
| Existing ERP site/bench owner — W05,W07,W10 and dependent packages | Run [the reviewed native-hook collector](../../scripts/collect-support-native-todo-hooks.py) through the actual site's normal authorized bench console. The physical bench/server/site-folder must come from the owner, not be invented. Return resolved relevant ToDo/Task/Comment/DocShare/Notification Log/Document Follow and wildcard events, overrides/extensions, installed app revisions and relevant source hashes/bodies. Review notification paths before accepting a native assignment contract. No install, restart, impersonation or notification-setting change. See [W07 native route review](W07-native-todo-readonly-review.md). |
| Authorized Portal owner and ERP test-scope owner — W02–W07,W10–W12 | Complete normal owner login in the existing DEV tab. The latest read-only native review confirms that the existing authenticated Admin API principal already has the exact selected Project/Company permission; Employee is optional. **The first Admin journey does not require a new Project, Employee or permission grant.** It still requires the owner Portal login and verified native assignment/notification contract. A further bounded native/configuration review found no established enabled, portal-enabled, non-Admin product Assignee in the selected Project scope, and no enabled Staff enrollment in the current candidate. Select an existing canonical internal User for ordinary-Assignee testing, confirm approved portal access and a reviewed Staff enrollment with exact Project/Company eligibility. The existing enrollment manifest supports this without adding a native custom field. Do not downgrade existing Admins or reinterpret Client accounts. Separately arrange two distinct Admin actors and safe revocation/disabled-user scenarios. This coverage does not block the first existing-Admin journey. Actual identities and scope remain in private ERP evidence. |
| Client owner / QA — W01–W03,W06,W15 | Complete the existing authorized Client login in the browser; capture dashboard/tasks/new-ticket/projects/account/conversation/attachment baseline at mobile/desktop widths. Identify exact permitted Client DEV records/company/project scope for submitted ticket/reply/upload regression through the isolated path. Passwords/OTPs stay in the browser. |
| ERP history / Operations owner — W07,W10–W12,W14 | Identify the complete authoritative past-assignment interval source and exact native outcomes required for uncertain/rejected reassignment recovery. Supply read-only source/coverage evidence. Current ToDo state, free-text markers and the historical 20-record legacy read proof are insufficient substitutes. |
| Hafilat messaging/mail owner and authorized test approver — W06,W08,W09,W14,W15 | Confirm existing Support-only transport/credential references, templates, sender mapping, webhook signature/trusted-email/thread boundary and durable inbox/consumer ownership. Approve exact named real recipients/channels before actual sends. Preserve Hafilat application and its consumers. |
| Central relay/speech owner — W12,W15 | Supply the approved application-readable existing relay reference, Support context and reviewed existing speech script/model references through the normal administration route. Verify English/Urdu/Roman-Urdu microphone→reviewed command→native workflow and manual fallback. Do not copy secrets or bypass access permissions. |
| Platform/signing/distribution owner and device QA — W13,W15 | Confirm Support package identity/upgrade continuity, certificate owners/references, approved Apple Team/bundle/provisioning and native distribution route; provide Windows, Android, Intel/Apple Silicon Mac, iPhone/iPad and desktop/mobile PWA devices/operators. The approved route may be store, TestFlight or managed distribution; PWA/simulator evidence does not replace native physical devices. |
| Business/ERP/Operations/QA reviewers — W14–W16 | Record D06 load envelope, retention, RPO/RTO, staffed exception/recovery ownership and observation window; D07 independent-overlap and amendment/review policy without bypassing ERP validation. Review executed reconciliation/rollback and sign the exact RC evidence. Production approval is requested later for the concrete ready release packet. |

The existing runtime collector is [`scripts/inspect-support-runtime.mjs`](../../scripts/inspect-support-runtime.mjs), supporting Node 24 or an approved runtime with `node:sqlite`, with Windows/Linux handling. It reads an owner-verified source root and writes a new report file into an **existing private evidence directory**. It does not establish the origin or prove deployment. Its SQLite option applies only after SQLite is established and an appropriate existing offline snapshot is supplied; otherwise use the actual provider's metadata report. The detailed current owner command/report handoff is retained privately with the source/release audit.

## Full-scope release gates and approval sequence

The exact original specification v2.0, SHA-256 `3c5e9576615af661d747b6059844e35619726f5d6e93e8c810aebbfb3fc310ae`, was freshly read from the attached file for pages 18 and 33–40. The [specification-backed acceptance register](acceptance-register.json) remains unchanged.

| Gate | Required scope |
|---|---|
| G1 | Exact baseline and D01–D07 environment decisions |
| G2 | Roles/inheritance, visibility/IDs/application mapping and Client regression/isolation |
| G3 | Own assigned work, internal creation, all four time modes, exact ERP time, reports and voice/manual parity |
| G4 | Durable intake, portal assignment, both reply channels, all-Admin alerts and assignee confirmations with permitted test recipients |
| G5 | Windows, Android, macOS, PWA and native iOS/iPadOS identities/signing/update/distribution and physical-device evidence |
| G6 | Migration/reconciliation/rollback, all mandatory acceptance, no unresolved critical isolation/duplicate-write defects, sign-offs and production approval |

None of the approved device families, manual/shared/independent time, voice/report parity, direct replies in both channels or Client isolation becomes an optional later phase by default. Admin includes Assignee; reviewer responsibilities do not introduce a Team Lead product role.

Prepare and verify all **pre-release** gate requirements before requesting the final production approval. That request must identify the exact RC commit, Azure build/test run, frontend/backend/PWA/native artifact digests, real target and configuration references, operator/window, executed rollback rehearsal, known limitations, sign-offs and observation plan. Real-recipient test approval remains a distinct earlier gate.

Only after that separate final production approval execute cutover: freeze/drain or explicitly reconcile old work, switch the authoritative writer and intake producer once, preserve Hafilat consumers/cursors and all accepted native facts, verify deployed source and Client/native behavior, observe stability, then complete handover and the applicable ERP tasks with readback. W16 and post-release G6 evidence cannot be marked complete before those observed actions.
