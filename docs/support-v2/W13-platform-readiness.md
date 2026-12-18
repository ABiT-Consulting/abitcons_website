# W13 — platform reuse and exact remaining delivery prerequisites

## Read-only checkpoint

Inspected the existing DevPulse checkout at `/srv/abit-dev-linux/abit-devpulse`, HEAD `2b8d1e82942ac4bf84407d63d06287260dfd7ba3`. Its modified and untracked files were preserved. No `remote.origin.url` is configured in that checkout; this report does not invent an external repository identity. The accompanying `W13-platform-source-inventory.json` records exact current file hashes, including the existing modified service worker.

This checkpoint reuses the W01 D05 findings and adds current source hashes plus the current Azure Common pipeline lookup. It does not repeat unchanged application tests, build installers, sign packages, deploy, change existing DevPulse IDs/origins, access signing secrets, or perform a physical-device acceptance test.

| Platform | Existing reusable source and lineage | Remaining Support delivery |
| --- | --- | --- |
| Windows | `desktop/main.cjs`, `preload.cjs`, `speech.ps1`, package v1.0.7; Electron 36.9.5/electron-builder 26.0.12; NSIS x64; appId `ai.abit.devpulse.timelog`; compact/tray/window logic | Support package identity/upgrade decision, verified DEV origin and staff route, reviewed API/native-voice binding, authorized Authenticode reference, Azure native build, actual install/update/microphone/sleep tests |
| Android | Java WebView shell in `mobile/android`; existing `ai.abit.devpulse.timelog`; versionCode5/versionName1.0.7, minSdk26/targetSdk35; existing signing environment references | Preserve approved lineage or record explicit separate Support identity; reference existing protected signing material through approved build configuration, adapt approved origin/route and voice binding, Azure build, physical-device install/login/all timers/offline/sleep/upgrade acceptance |
| macOS | Same Electron source; x64 and arm64 ZIP targets; package identity above; microphone usage declaration | Source metadata has `identity:null`, and release manifest says unsigned/not notarized. Requires authorized Apple signing/notarization reference, approved macOS build route and physical Intel/Apple Silicon acceptance |
| PWA | `public/manifest.webmanifest`, existing service worker, safe static-shell allowlist; API responses excluded from cache; iPhone/iPad Safari installation page | Support-specific reviewed manifest/scope/cache namespace, verified DEV hosted staff workflow, offline reconciliation and physical Safari install/login/timer acceptance |
| Native iPhone/iPad | No Swift/Xcode/native iOS source was found in the inspected DevPulse desktop/mobile/public source scope. `config/release.json` explicitly has `nativeIpaAvailable:false`; `public/ios.html` describes Safari PWA | Separate native source/build/signing/distribution route; authorized Apple Team/bundle/provisioning references and actual iPhone/iPad acceptance. Existing PWA cannot close T28 |

## Important reuse constraints from current source

- Desktop and Android hardcode `https://devpulse.abit.ai` and `/quick`. Desktop full view is `/timelog` and uses `persist:abit-devpulse-timelog`. These are not already Support-native routes or profiles.
- The existing desktop shell disables Node integration, uses context isolation/sandbox/web security, limits privileged IPC to its fixed origin/routes and has explicit external-link handling.
- Android disables cleartext/file/content access, cancels TLS errors, limits the JavaScript bridge to the fixed DevPulse origin and requests microphone access through the existing OS flow.
- The current Android source declares `DEVPULSE_ANDROID_KEYSTORE` and `DEVPULSE_ANDROID_KEY_PASSWORD` references. Its README identifies protected signing material on the authorized Dev-02 host. Neither a key nor a password was read or copied.
- The existing DevPulse service worker is modified/uncommitted. Its current bytes are hashed; its cache namespace and original application remain unchanged.
- Retargeting the existing DevPulse package ID/profile to Support without the D05 continuity decision would modify another installed application's identity. Parameterized candidate source can be prepared, but release identity/signing cannot be invented to mark delivery complete.

## Available CI evidence

Read-only Azure DevOps build-definition lookup in the existing authorized `Common` project returned `194 — SUPPORT_PORTAL_DEV_VALIDATION` as the only definition whose name contains DevPulse or Support. Definition194 validates candidate Support Node/web source and has no native-device release claim. This lookup does not establish whether an approved native pipeline exists in a different Azure project.

Historical DevPulse QA documents describe older Windows/Android/macOS artifacts and explicitly leave several device/signing checks open. Those historical build results are reused as reference evidence only; they do not prove the new Support workflow or a new signed package.

## Consolidated D05 actions still required

The release/account owner must identify the approved Support package IDs and whether the delivery is a separate installation or an explicit migration of DevPulse's existing IDs. Supply the existing approved signing references/owners and Windows/Android/macOS/iOS distribution/update routes, without sending certificate private keys or passwords in chat.

For Apple, identify the approved macOS/Xcode build route, Apple Team/bundle/provisioning references and TestFlight/store/managed distribution choice. Then provide the physical device test matrix/available devices for Windows, Android, Intel Mac, Apple Silicon Mac, iPhone and iPad. Exact minimum OS policy and customer-facing distribution remain D05 decisions.

The implementation can continue on common server APIs, synthetic native-client contract tests and parameterized source templates while these environment-specific inputs are open. W13, T27 and T28 remain acceptance pending.

## Subsequent DEV source checkpoint — 2026-12-02

Separate Support candidate source is now implemented in `platforms/support-dev`: Electron Windows/macOS shell; Android Java/WebView and Gradle project; native SwiftUI/WKWebView iPhone+iPad application with real shared Xcode project/scheme; reviewed configuration generator; explicit Staff PWA installer and static-only service worker. The prior table records the original DevPulse source, not the newly added candidate source.

All committed runtime configurations remain disabled (`reviewed:false`, blank origin). The new `azure-pipelines.support-platforms.jobs.yml` contains guarded manual definition194 jobs for Windows, macOS including native iOS simulator, and Linux Android/PWA. There is no production deployment, signing secret or release distribution. Exact commands, provenance, contract, physical-device gaps and D05 follow-up are in `platforms/support-dev/README.md`.

Thirteen new synthetic policy cases cover reviewed origins/identity, origin bypasses, same-origin paths, user-action microphone/external permissions, native configuration generation, canonical Staff access, preservation of another app's service worker, API/mutation cache exclusion, exact asset hashes and cache namespace cleanup. Execution and native compiler results must come from Azure; no local application test/build result is claimed at this source checkpoint.

This is new DEV source, not full W13/T27/T28 acceptance. The exact reviewed HTTPS DEV target, installed end-to-end timer/native ERP workflow, PWA hosting integration, final identity/signing/distribution and actual device evidence remain open.
