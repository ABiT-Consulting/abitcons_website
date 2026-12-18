# W16 isolated loopback DEV runtime

This is an opt-in DEV runtime for the user's authorized existing Linux Chrome/viewer. It is not a production deployment, native ERP acceptance, or a replacement for the original Client baseline.

The runtime uses the exact sealed Azure194 candidate. A private SUPPORT_DEV_RUNTIME_CONFIG_FILE binds its source revision, application/runtime identity, expiry, loopback address and external private state directory. Startup verifies every candidate file against the published manifest and checksums before opening its private stores. An absent configuration reference preserves the existing hosting behavior.

## Required configuration

The file must be owned by the runtime operator, regular, non-symbolic and mode0600. The state directory must already exist, be owned mode0700 and be empty for first initialization. Existing unmarked databases, foreign runtime provenance, unrelated files and unsafe links are refused. The configuration file and state directory are outside the immutable release.

Fields: version1; environment DEV; applicationId ai.abit.supportportal.dev; reviewed true; reviewId; reviewedBy; runtimeId; sourceRevision (exact full candidate commit); bindHost127.0.0.1; port1024–65535; mode READ_ONLY_PREVIEW or NATIVE_DEV; expiresAt; stateRoot.

READ_ONLY_PREVIEW preserves the real ERP sign-in route and read requests, while refusing task/time/assignment/message mutations at the server. It does not initialize a timer writer. NATIVE_DEV still requires the application's separate current enrollment, native assignment/notification contract and isolated DevPulse writer configuration; selecting this mode is not a permission grant.

The runtime uses portal.sqlite and sessions.sqlite in its dedicated private state root. It never opens the live DevPulse ledger. The isolated timer has its own independently reviewed ledger directory and lifetime OS lock. The runtime passes exact installed source identity into that factory. SIGTERM/SIGINT close HTTP and the candidate stores/lock gracefully.

Only matching localhost or127.0.0.1 Host/Origin values are accepted. The listener binds127.0.0.1. No external VNC/CDP/listener, new browser/profile, DNS record, tunnel or origin allowlist change is required. The existing authenticated Guacamole viewer supplies remote viewing of the same Chrome9228/:88 session.

GET /api/support/dev-runtime reports source/build/mode and explicitly false nativeIntegrationAccepted/productionDeployed values. These are stage labels; health/login success does not satisfy W01/T02 or a native workflow.

## Validation and activation evidence

Azure194 runs unit cases for private state, exact source, expiry, restart identity, origin rejection and mutation restrictions. After sealing, scripts/verify-support-dev-preview.mjs starts the actual candidate with synthetic private state, verifies served frontend bytes, rejects foreign origins/native mutations, checks non-loopback interfaces are unreachable and verifies graceful shutdown. The result is published as installed-preview-verification.json and is explicitly an Azure preview test.

A separate ABIT-DEV-LINUX activation receipt must record exact artifact/full manifest verification, real host/operator/Node version, private release/state paths, PID/listening address, browser target/viewer match, non-secret ERP reference identity, actual sign-in/workflow status and rollback. A successful Azure preview does not assert this activation occurred.

## Cleanup

Stop only the recorded Support DEV process and close its new preview tab after owner review; preserve the existing Chrome/profile/relay/live DevPulse and other applications. Keep candidate evidence, native SaveIntents and any native-record reconciliation data. Never delete ledger or private session/state data as a substitute for reconciliation. The pre-existing W01 viewer cleanup remains separately scoped to its recorded arrangement.

## Verified loopback presentation and lifecycle

The sealed website normally displays the Support workspace only on its dedicated Support hostnames. A verified opt-in DEV runtime marks only its served index HTML with an explicit loopback meta entry; the frontend accepts that marker only on localhost/127.0.0.1. Production Support hosts and other website hosts retain their prior presentation. No CSS, Client screen, or live routing change enables the preview. Azure additionally renders the installed sealed candidate in its own synthetic headless Chrome and checks the actual visible Support login, so a health-only success cannot pass this entry check.

DEV expiry and SIGTERM/SIGINT close admission, synchronously quiesce owned isolated clocks, drain already-dispatched async handlers, then close the stores and real OS ownership handle. Closing a browser connection does not close the ledger underneath an outstanding native reply. Cleanup failure keeps admission closed and retains the actual process/ownership handle for review. Preview mode has no timer and explicitly records a preview-only shutdown; it creates no writer fencing proof.

NATIVE_DEV also requires an explicit reviewed runtime-bound nativeScope: the exact ERP site, canonical actor/assignee Users, Project-to-Company pairs and allowed existing test Tasks. Other Task IDs need this private runtime's verified durable internal-create receipt. The native scope, timer review and outer runtime use the same expiry. A configured native runtime with an unavailable ERP service stops at startup; it cannot fall back to an alternate backend or password-recovery transport. The DEV browser title explicitly identifies the environment.
