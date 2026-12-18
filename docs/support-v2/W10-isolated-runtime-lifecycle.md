# W10 / W14 isolated DEV runtime lifecycle

This checkpoint adds shutdown and review-expiry behavior to an explicitly reviewed
`ISOLATED_DEV` ledger. It does not initialize or inspect the live DevPulse ledger,
alter the existing-ledger handoff, authorize native acceptance, or authorize messages.

## Process-only API

The configured timer exposes the synchronous
`quiesce({ reason: "EXPIRY" | "SHUTDOWN", deadlineMs? })` method only in isolated mode.
The ERP service delegates through `quiesceRuntime(reason, deadlineMs)`.
These methods have no HTTP route and accept no substitute actor or requested cutoff.

Quiesce immediately closes local mutation and native-dispatch admission. It samples
the authoritative server clock and floors it to the same UTC-second boundary used
by the existing timer writer. An expiry deadline is evidence, never a fabricated
earlier pause time. The receipt retains both the actual observation and cutoff,
the requested deadline, and any observed lateness.

The process verifies its still-held SQLite exclusive ownership transaction,
exact ledger handle, private directory and immutable provenance. A separately
minted in-memory cleanup capability permits only pausing that ledger's clocks
after the review expires. It is not accepted by the ordinary/native writer guard.

Single and independent clocks reuse the original DevPulse `TimeSessionStore.pause`;
shared clocks reuse `SharedTimeService.pause`. One outer SQLite transaction applies
the exact common cutoff and an immutable cleanup audit. Every running clock must
match its approved site, User, Company, Project and frozen task binding. Unknown,
future, conflicting or invalid clocks fail closed and preserve their evidence.

Already paused clocks, assignment fences, frozen bindings, native SaveIntent
bodies/states and already unsettled work remain unchanged by cleanup. No ERP call
occurs during quiesce. Already-dispatched responses may complete exact readback
while the HTTP controller drains their tracked request handlers.

## Admission and close

Final synchronous ownership/admission checks run inside local mutation transactions
and the native writer's PENDING-to-DISPATCHED claim. A trusted server-only
`immutableIntent.assertDispatch` callback is also checked immediately before the
native adapter's POST, after its awaited identity/schema/task validations.
A request blocked before claim stays PENDING. A claimed request blocked in the
adapter is conservatively retained as UNCERTAIN with unchanged payload; it is
never silently reposted.

Successful cleanup returns `verified:true`, `admissionClosed:true`,
`nativeWrites:0`, `nativeAcceptance:false`, source/runtime/provenance identity,
clock IDs and the immutable audit ID. Failure returns `verified:false`,
`admissionClosed:true`, an exact error code and `evidencePreserved:true`.
Admission remains closed after failure; a valid process-only retry may collect
a later real cutoff.

The factory's `close()` automatically quiesces before closing the ledger and
releasing ownership. A cleanup or ledger-close failure retains the handle/owner
for review. The HTTP controller must stop admission, quiesce, drain outstanding
async handlers, then call close. It must not terminate the process after an
unverified cleanup. The READ_ONLY_PREVIEW mode has no timer and records only its
preview shutdown, without a native writer claim.

## Validation prepared

`tests/support-dev-lifecycle.test.mjs` contains fourteen synthetic cases for:
all clock modes; unchanged pending/uncertain evidence; expired review and actual
lateness; idempotence and restart without offline accrual; clock reversal;
forged cleanup claims; Start/Resume/shared/manual races; final dispatch claim;
already-dispatched reply drain; direct close; and delayed native validation
crossing quiesce without a new POST. These use a real private SQLite ownership
lock and the existing DevPulse clock implementation.

Root-owned HTTP lifecycle tests cover expiry, late admission, async drain,
cleanup failure, preview-only shutdown and idempotence. Native adapter tests
cover the final dispatch callback after awaited validations.

This source checkpoint awaits Azure CI results. No local test/build was run, no
native record was created, and no live ledger or live writer was changed.

## Final native business-mutation gate

The optional service parameter `assertNativeMutationAdmission({method,path})`
is a synchronous, server-only callback installed by the explicit DEV runtime.
Every mutating ERP resource/method dispatch and direct private-file upload
checks it immediately before fetch. Native GET/readback and the separate
password-login authentication path continue to operate. Absent this opt-in
callback, existing hosting behavior is unchanged. Invalid or asynchronous
callbacks fail before business dispatch.

This closes the request-admitted-before-shutdown race for internal Task
creation and assignment add/remove, as well as native time. A partially
executed reassignment retains the actual native ToDo set and its durable
uncertainty; shutdown never restores an old assignment or retries a native
operation blindly. Six additional synthetic native-adapter regressions in
`support-internal-integration.test.mjs` cover delayed create, delayed add,
partial reassign, authentication/readback exemption, asynchronous gate denial
and the final Timesheet dispatch callback. Azure validation remains required.
