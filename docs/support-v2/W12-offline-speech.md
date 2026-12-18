# W12 offline speech reuse checkpoint

Package: W12 / TASK-2026-06509. Specification v2.0 voice/text acceptance remains open until the authenticated DEV workflow and required devices are verified.

## Implemented source

The Support candidate now reuses the existing DevPulse offline speech worker when the browser has no SpeechRecognition implementation. A Staff user taps the microphone to start, taps again to stop, and only the complete recognized command reaches the existing command planner. A partial segment never creates a plan or ERP action. The normal explicit plan-confirmation boundary remains responsible for business mutations.

The exact DevPulse server component is preserved as server/vendor/devpulse/speech-transcription.mjs. Its reviewed original Python script and existing offline model are referenced in place. The browser capture is a Support-scoped port of the existing 18-second, segmented MediaRecorder contract. Original application files were not edited. Provenance and the three original SHA-256 values are recorded in server/vendor/devpulse/W12-SPEECH-PROVENANCE.json.

This change starts no persistent service, replaces no browser or profile, downloads no model, changes no relay permission, and supplies no ERP or relay credentials to the transient speech process.

## Backend contract

server/support-speech.js exports:

- readSupportSpeechConfiguration(path = process.env.SUPPORT_SPEECH_CONFIG_FILE || ""): returns the original validated schema or null. It accepts only an absolute canonical regular file owned by the current process user, with private permissions and at most 16 KiB.
- createSupportSpeechService({erpSite, configuration, authorizeStaff, executor, referenceVerifier}): returns state(request) and transcribe(request, {language, signal}). The production default executor is the existing child-process contract; tests inject a synthetic child.
- createSupportSpeechRoutes({service, sendJson}): GET /api/support/speech and raw POST /api/support/speech/transcribe.

The root ERP service supplies fresh native identity on every authorization check. Both responses contain canonical erpSite and erpUser. A Staff role or identity change while checking readiness, reading audio or transcribing invalidates the result. Client access returns 403.

No configuration means available:false with reason REVIEWED_OFFLINE_SPEECH_REFERENCE_REQUIRED. It does not break the existing Client service. Configured availability verifies the original script hash, executable path and one existing offline model snapshot without running transcription. This filesystem readiness check is not microphone or model accuracy acceptance.

The input permits English (en-US) and Urdu (ur-PK); WebM, Ogg and MP4 with matching basic container signatures; 128 bytes through 2 MiB per segment; no encoded body. The unchanged worker enforces two simultaneous workers globally, one per canonical site/user, a 500 ms per-user burst interval and a 48-second timeout. The reviewed configuration is rechecked before and after reading raw input. The child environment contains only the basic path/locale and explicit offline/cache-write flags.

Audio remains in memory and is cleared after transcription. The child reads BytesIO and creates no raw-audio file. Stderr never reaches the response. A valid transcript is at most 6,000 characters, is returned only to the same current Staff identity, and is not persisted. Responses explicitly say commandExecuted:false and transcriptPersisted:false. HTTP responses use Cache-Control:no-store. Closing/cancelling a request kills its transient worker.

## Private configuration

An administrator must review the existing DEV execution identity and reference accessibility, then install a private configuration outside the repository and set SUPPORT_SPEECH_CONFIG_FILE. No reviewed configuration was invented or activated by this checkpoint.

The following is an intentionally disabled example. The reviewer must supply an actual review ID, future expiry and reviewed:true after confirming the existing references. Script/model/Python paths cannot be redirected to an arbitrary executable.

```json
{
  "schemaVersion": 1,
  "environment": "DEV",
  "reviewed": false,
  "reviewId": "",
  "expiresAt": "",
  "pythonPath": "/srv/abit-dev-linux/abit-ai/venv/bin/python",
  "scriptPath": "/srv/abit-dev-linux/abit-devpulse/scripts/transcribe-speech.py",
  "scriptSha256": "646fc4d2d30d810b7a51e46593c9527dbffc9d8970fe4f82f518d516f1d43163",
  "modelSnapshotsPath": "/srv/abit-dev-linux/abit-ai/data/cache/whisper/models/models--Systran--faster-whisper-base/snapshots"
}
```

## Browser and native shell integration

src/support-speech-ui.js exports:

```js
createSupportOfflineSpeechCapture({
  request,                // existing current-session raw Support adapter
  browser: globalThis,
  onState,                // boolean recording/processing indicator
  onText,                 // (completeText, true), after explicit Stop only
  onError,
  clock: Date.now
})
// => { toggle(language), abort(), setIdentity(identity, opaqueSessionKey),
//      supported, segmentMs: 18000 }
```

The request callback accepts (path, {method, body, headers, signal}) and returns parsed JSON. It must use the current authenticated Support session. The capture module neither constructs authorization headers nor stores credentials.

setIdentity must run when current Staff identity/session/roles change. Logout, authority change, clear/new command and navigation teardown call abort. A late readiness, permission or transcription response cannot cross an identity generation. If microphone permission is granted after logout, the stale stream is stopped.

The browser module checks authenticated availability before requesting microphone permission. Each 18-second segment has a separate container, queued transcription is sequential, the pending queue is capped at three segments, and the final request observes the existing burst interval. An oversize segment, queue overflow, permission error, identity mismatch or failed transcription discards the whole partial command and leaves text/manual controls available.

The integration owner wired the factory into the existing ERP service, the v2 routes and the Staff command UI. The root browser request adapter allows only the two exact speech endpoints, uses the existing current Bearer session, forwards AbortSignal and rechecks current identity after the response. Browser-native SpeechRecognition remains first choice; this adapter is selected only when that API is absent. No Client screen/control was added.

## Prepared Azure evidence and open acceptance

Twenty focused synthetic cases were added in tests/support-speech.test.mjs and tests/support-speech-ui.test.mjs. They cover exact source hash, private/expiring configuration, denied Client/config absence, current identity proof, sanitized exact worker invocation, input rejection, worker burst/concurrency/cancellation, malformed/overlong output, raw route handling, two-tap completion, segment rollover, permission failure, late permission/logout and bounded buffering.

These cases have not been run locally. Their authoritative pass/fail result must be taken from the combined Azure build that contains this checkpoint. The tests use synthetic audio bytes, an injected executor and a synthetic MediaRecorder; they do not execute Python, download a model, send audio to a real service or prove microphone accuracy.

Remaining acceptance:

- Reviewed private DEV speech configuration and actual readability/execution access to the pinned script and existing model.
- Authorized Staff English/Urdu capture and two-tap completion on the intended browsers/native shells, including OS microphone denial/recovery and logout.
- Actual complete voice/text-to-planner-to-confirmed-native-ERP workflow. The separately recorded central relay Support project/token access gap remains open; this speech adapter does not grant or bypass it.
- Authenticated Client regression and the package's remaining report/export/device acceptance.

Source presence, mocked execution and a future successful build must not be reported as deployment or full W12 acceptance.
