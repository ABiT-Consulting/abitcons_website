# Support Portal DEV platform candidates — W13

This directory contains new, separately identified Support DEV source for Windows, macOS, Android, PWA and native iPhone/iPad. It reuses the verified DevPulse shell patterns and frontend/server workflows. It does not replace DevPulse installations, identity, profile, update feed, signing configuration or source.

## Current state and configuration

Every committed native configuration is disabled: `reviewed:false`, `origin:""`, application ID `ai.abit.supportportal.dev`. Running an unsigned/debug candidate displays a configuration-required screen; it cannot connect to Support production. The artifact-only Azure jobs enforce this state before compilation and record it in the manifest.

The HTTPS DEV origin and supported Staff route must be established by the integration owner before activating a separate reviewed configuration. Once that non-secret configuration is approved, the generator below validates and writes it. It accepts no credential, token, secret, account, or signing fields. Known production destinations are blocked. This generator is not called by the artifact-only pipeline.

```sh
node platforms/support-dev/scripts/prepare-config.mjs \
  --config /path/to/reviewed-support-dev.json --platform desktop
```

Choose `desktop`, `android`, `ios` or `pwa`. The iOS generation binds the exact host into `WKAppBoundDomains`; there is no ATS exemption or certificate-trust override. The Support candidate ID is a distinct DEV default. Final release IDs and any explicit DevPulse continuity/migration remain the D05 decision.

The shell loads the existing Support frontend and its authenticated APIs. It does not implement a second assignment service, timer clock, time writer, offline mutation queue or ERP credential store. A foreground/resume event delegates reconciliation to the existing frontend/server state. This does not by itself prove Start → Stop → ERP readback on an installed device.

## Implemented source

| Target | Candidate | Controls and remaining acceptance |
| --- | --- | --- |
| Windows | Electron36.9.5/electron-builder26.0.12, NSIS x64, separate profile/partition, tray and compact/full view | Sandboxed isolated renderer, no privileged preload/Node bridge; same HTTPS origin, confirmed reviewed external destinations, audio-only user action. Unsigned candidate; installed workflow, native speech compatibility, sleep/upgrade and signing pending. |
| macOS | Same shell, separate x64 and arm64 ZIP targets | Signing identity is null and discovery disabled. No notarization/release claim. Actual Intel/Apple Silicon login/timers/voice/attachments/sleep testing pending. |
| Android | Native Java/WebView Activity, AGP8.6.1, SDK35/build-tools35.0.0, minSdk26, JDK17 | Separate candidate package, cleartext/TLS bypass disabled, no JS bridge, user-selected content URI file chooser, OS-gated audio capture. Debug APK only; release tasks reject pending D05. Attachment download explicitly opens the same-origin system browser and may require its independent login; installed workflow parity remains open. |
| PWA | Parameterized manifest generator, Staff-triggered installation module, static-only worker | Exact hashed icon cache only. No navigation, API, mutations, business content or credential caching. Refuses to replace an existing other-application service worker. Does not auto-register on Client pages. Actual hosted registration/installability/offline/UI acceptance remains open. |
| iPhone/iPad | SwiftUI application and real shared Xcode project/scheme, native WKWebView, iOS16 minimum candidate | Both device families, app-bound HTTPS host, no ATS exemption or copied credentials; OS prompt for user-requested microphone; native attachment share/export with private temporary files. Simulator compilation is distinct from signed IPA, TestFlight and physical-device acceptance. |

Native iOS is a separate Xcode application source, not the DevPulse Safari installation page. T28 requires the actual signed/distributed application and the specified iPhone/iPad workflows; native source or simulator compilation cannot close it.

## Azure-only compilation and artifact evidence

`azure-pipelines.support-platforms.jobs.yml` is a new job template for the existing isolated manual DEV validation definition194. It requires the exact `dev/support-v2-w01-20261201` branch, manual execution and successful candidate validation. It has three native OS jobs and no deployment/release environment. Full PWA bundling/publication now belongs to the existing full validation job, using its locked root Vite installation; packagePlatforms=false does not repeat native OS builds from10745.

The runtime remains disabled in all packaged candidates. No reviewer flag or DEV hostname is invented for a build. Dependencies are pinned directly to inspected DevPulse versions; because that inspected desktop source has no compatible lock file, Azure generates a package lock, installs from it and publishes it with its SHA256. The first resulting lock must be reviewed and committed for repeatable subsequent packaging; direct version pins alone do not make transitive resolution immutable.

Exact build operations:

```sh
# Windows Azure agent: unsigned x64 NSIS
cd platforms/support-dev/desktop
npm install --package-lock-only --ignore-scripts --no-audit --no-fund
npm ci --no-audit --no-fund
npm run build:win -- --config.win.signAndEditExecutable=false

# macOS Azure agent: unsigned x64 and arm64 ZIPs
npm run build:mac

# macOS Azure agent: native iPhone+iPad simulator, no signing
xcodebuild -project platforms/support-dev/ios/SupportPortalDev.xcodeproj \
  -scheme SupportPortalDev -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$DERIVED" \
  CODE_SIGNING_ALLOWED=NO ONLY_ACTIVE_ARCH=NO 'ARCHS=arm64 x86_64' build

# Ubuntu Azure agent with preinstalled SDK35/build-tools35 and JDK17:
gradle-8.11.1/bin/gradle --no-daemon --console=plain \
  -p platforms/support-dev/android :app:assembleDebug :app:lintDebug
```

The pipeline retrieves Gradle8.11.1 only from its official distribution and checks the published SHA256 `f397b287023acdba1e9f6fc5ea72d22dd63669d59ed4a289a29b1a76eee151c6`. It checks the preinstalled SDK/JDK; it does not silently accept additional Android licenses or read existing signing material. If an image lacks that SDK, the failed prerequisite identifies the exact approved-agent installation action.

`capture-platform-evidence.mjs` requires Azure definition/branch/manual identity, verifies the disabled configuration, hashes actual artifacts, records source commit/build/platform/signing state, and keeps T27/T28 and installed-device acceptance pending. The job publishes unsigned Windows/macOS packages, a debug APK, an unsigned simulator application archive and static PWA assets only after the respective build succeeds. Artifact publication is not production deployment or customer distribution.

## Provenance and preservation

The read-only source inventory is `docs/support-v2/W13-platform-source-inventory.json`: existing DevPulse checkout HEAD `2b8d1e82942ac4bf84407d63d06287260dfd7ba3`, including current uncommitted file hashes. The checkout has no remote.origin.url, so the report does not invent one.

Reused patterns: window/tray/compact desktop behavior, sandboxed renderer, microphone usage declaration, origin-limited Android WebView, explicit OS permissions and API-excluding PWA cache. Third-party versions match the inspected source. The copied ABiT brand assets are unchanged and SHA256-recorded in `asset-provenance.json`; no image alteration or other application's asset replacement occurs.

New code intentionally uses separate storage/profile/cache/package identities and continues calling the Support frontend and server APIs. No Hafilat source, DevPulse source, existing browser/profile/cookies or release/signing configuration is changed.

## Required integration and D05 acceptance

1. Establish and review the actual HTTPS DEV Support origin, served Staff route and API/native ERP timer flow. Generate a separate reviewed non-secret configuration in an approved DEV build; verify package readback contains that exact configuration.
2. Finish frontend integration of the explicit Staff PWA installation action and manifest/static asset hosting. Preserve any existing service worker. No new DNS/domain configuration is implied.
3. Confirm final supported OS/device matrix and release identity/continuity decision; supply existing authorized Windows/Android/Apple signing and distribution reference owners through approved configuration, never private keys/passwords in chat.
4. Validate install/login/Client isolation, assigned tasks, manual/shared/independent timers, real native ERP readback, microphone denial/allow, conversation/attachment behavior, offline/reconnect, sleep/resume, process kill, duplicate protection and upgrade on actual supported devices.
5. For native iPhone/iPad, produce the approved signed device artifact and complete physical iPhone and iPad T28 separately. A simulator .app is not a signed IPA.

No package is marked Completed by these source or compile checkpoints.

## Official framework/build references

- Electron renderer security: https://www.electronjs.org/docs/latest/tutorial/security/
- Electron36.5 mouse input event backport used by pinned36.9.5: https://releases.electronjs.org/release/v36.5.0
- Android WebView: https://developer.android.com/develop/ui/views/layout/webapps/webview
- Apple WKWebView/WKUIDelegate: https://developer.apple.com/documentation/webkit/wkwebview and https://developer.apple.com/documentation/webkit/wkuidelegate
- Apple simulator/device execution: https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices
- Azure hosted OS images: https://learn.microsoft.com/en-us/azure/devops/pipelines/agents/hosted
- Gradle8.11.1 notes/checksums: https://docs.gradle.org/8.11.1/release-notes.html and https://gradle.org/release-checksums/


## Explicit production package profile — source integration

Production now has a separate code path. The default API, source configuration and Azure artifact-only jobs remain DEV. Editing configuration.json cannot turn a DEV native binary into production: Android embeds environment, application ID, origin and configuration SHA256 in BuildConfig; iOS compiles SupportBuildProfile.swift and checks the installed bundle ID; Electron packages build-profile.cjs inside its application and verifies both package identity and configuration bytes. Each profile retains separate application storage and cookies.

The production configuration accepts the seven existing fields plus reviewId, reviewedBy and expiresAt. It requires environment PRODUCTION, reviewed true, the exact trusted HTTPS origin, and the separately reviewed non-DEV package identity (for example ai.abit.supportportal if selected by the release owner). The generator receives the expected origin and package ID independently from the trusted release inputs:

```sh
node platforms/support-dev/scripts/prepare-config.mjs \
  --environment PRODUCTION \
  --config /path/to/reviewed-support-production.json \
  --expected-origin https://support.abit.ai \
  --application-id ai.abit.supportportal \
  --platform desktop
```

Repeat the explicit preparation for android, ios and pwa inside the approved build job. Existing prepareDevConfiguration({config,platform,targetRoot}) remains DEV-only. The new prepareProductionConfiguration({config,platform,targetRoot,expectedOrigin,applicationId}) writes source/package metadata; it does not compile, sign, deploy or distribute anything.

Production manifests, worker, icon and bootstrap routes use /support-app/. DEV retains /support-dev/. Production PWA compilation emits a profile with its bootstrap digest. package-pwa.mjs accepts DESTINATION --environment PRODUCTION --expected-origin ORIGIN --application-id ID after preparation and compilation, checks that compiled output belongs to that profile, and emits asset digests. The server requires the corresponding profile and exact configuration hash before serving production install assets. API/private/navigation caching remains excluded, and another application's service worker is never replaced.

Production desktop metadata enables forceCodeSigning and removes the DEV macOS identity:null override. Signing identities must come from approved build keychain/secret references. Android release builds require the prepared production profile, matching SUPPORT_PLATFORM_RELEASE_REVIEW_ID, and the approved SUPPORT_ANDROID_KEYSTORE_FILE, SUPPORT_ANDROID_KEYSTORE_PASSWORD, SUPPORT_ANDROID_KEY_ALIAS and SUPPORT_ANDROID_KEY_PASSWORD environment references. iOS keeps manual signing: the actual team, certificate/provisioning and export/distribution options belong to the approved Apple build job. These code paths do not claim an available signing identity, signed artifact or distribution.

The existing Azure artifact-only job template and its disabled-DEV assertion were not converted into an automatic production release. Explicit reviewed production packaging must select the new preparation path before native/PWA compilation; deployment approval is still separate. No platform compilation, signing, installation or device acceptance has been performed for these source changes. The combined acceptance cycle must cover both unchanged DEV rejection of production configuration and all explicit production package/runtime identity checks.
