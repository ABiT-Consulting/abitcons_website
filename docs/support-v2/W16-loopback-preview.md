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
