# W10-W12 native User ownership and optional Employee correction

Source checkpoint only until Azure validation and actual native DEV journey/readback evidence are attached.

## Approved requirement and reused reference

The attached Functional & Technical Specification v2.0, PDF page 17, requires the signed-in user and a valid Employee **if present**. Page 27 makes Employee linkage conditional on validity and installed-schema requirements. Page 39 T22 requires exact user, company, task, application, activity, interval, seconds and document-state readback. It does not require a fictitious or unnecessary HR record.

The existing DevPulse README section “TimeLog usability and Employee-free timer correction — 2026-11-11” and time-session-service.mjs permit verified assigned users to run time without Employee. The actual Project supplies Company, and a valid linked Employee is optional. Its legacy description markers are preserved for history, but a marker by itself is not sufficient Support ownership or readback proof.

Earlier Support checkpoint code/documentation unconditionally required one Employee. This candidate corrects that integration assumption against the approved specification. No Employee, Company or User business record is fabricated, and no original DevPulse source or live ledger is modified.

## Native schema and immutable time identity

The native adapter must review effective Timesheet metadata, Custom Fields and Property Setters. It must establish a User Link targeting User, an Employee Link targeting Employee with the actual requirement flag, and a Company Link targeting Company. The reviewed schema identity and revision accompany the existing timezone/hour-precision proof.

Native metadata observed in the current checkpoint marks Timesheet.user read-only in the UI and Employee optional. UI metadata does not establish actual write-controller behavior. New native time bodies must supply the exact authenticated canonical User; success still requires that same User in native readback. An automatically substituted API/service User is a mismatch, never verified user time.

A new frozen identity contains canonical site/User, actual Project Company, optional real Employee/null and schema revision. Zero Employee matches are allowed only when the reviewed schema permits absence. More than one eligible Employee, contradictory user/company links or incomplete lookup fail. An existing Employee-only SaveIntent is not rewritten to the new identity shape. Old intents retain their frozen body/hash and explicit legacy reconciliation path.

The native writer must check exact User, optional Employee, Company, Draft docstatus, non-billable fields, every row, interval/seconds, task/project/activity, application attribution and correlation. Shared/manual/independent modes use that same writer and ownership boundary.

## Own-time and report readers

The native read adapters return complete stable pages of Timesheet metadata including name, user, employee, company and docstatus. The reader performs the union of:

- Native Timesheets whose canonical user is one of the authorized selected users.
- Historical native Timesheets linked to an exact verified Employee for those users.

Each individual query rejects repeated IDs/inconsistent totals/truncated pages. The same ID found through both valid paths is counted once only when user, Employee, Company and document state agree. Full documents are then read once and checked again. A contradictory nonblank native User is never overridden by the Employee link. Neither owner/creator, current task assignment, person name nor text markers establish time ownership.

An exact legacy Employee link may establish ownership when the old native User field is absent. Missing Employee by itself cannot imply zero. Unsupported metadata or unavailable canonical native ownership fails explicitly. Fresh authorization, complete Employee mappings and schema are compared again before returning totals.

Own-time retains exact ERP stored-hours totals for requested Task IDs. Reports retain their existing verified interval/precision reconciliation, immutable application attribution, separate Draft/Submitted/Pending/Needs Review totals, exact snapshot hash and CSV/PDF parity.

## Unattributed historical coverage

Native User and Employee query paths cannot discover an Employee-free historical record whose native User was never populated. The module must not infer its owner from a free-text DevPulse marker or today's assignment.

New-policy readers therefore require an actual scoped coverage inspection before claiming complete totals or verified zero. The native coverage provider inspects all native time details/parents in the selected Task or Project scope, using complete pagination and exact owner links, or separately reviewed immutable legacy-ledger correlation. An unbounded report with unresolved legacy coverage remains unavailable; the user must select the reviewed DEV Task/Project scope. Empty own-task scope can be proved empty without fabricating historical ownership.

Provider contract:

- readOwnershipCoverage(scope, {userIds, taskIds, projectIds, fromNativeDate, toNativeDate})
- Result: verified/complete true, exact erpSite and sorted userIds, unattributedCount zero, a revision of the actual inspected evidence, and scope {taskIds, projectIds, fromNativeDate, toNativeDate}.
- Own-task reads supply explicit taskIds and null dates; report reads supply actual dates and the selected project/task filters.
- The identical scope is checked again after native documents are read. Missing/ambiguous/incomplete or changed evidence raises TIME_OWNERSHIP_INCOMPLETE and does not produce accepted zero.

This protects isolated fresh DEV journey evidence while leaving global historical reconciliation explicitly within W14/W15 acceptance. A synthetic “legacy cleared” flag is not a substitute for the native coverage provider.

## Same-ledger report attribution

support-time-ledger-reports.js reads the unchanged immutable binding and SaveIntent body hash. New User-policy records must match the persisted ERP user and optional Employee/null. Old Employee-only intents retain their original proof. Native attribution still uses the full shared Timesheet verifier; foreign/missing canonical User on a new record cannot become application/history authority. Read-only report matching never promotes a local write state or creates native time.

## Verification

Prepared Azure-only reader tests:

- tests/support-time-user-ownership.test.mjs: canonical User/no Employee own/report results, scoped verified zero, User/Employee union deduplication, legacy totals, missing coverage, native owner drift, conflicting query paths, changed coverage/schema and creator/marker rejection.
- tests/support-time-ledger-reports.test.mjs: added no-Employee frozen User attribution, uncertain-save projection and rejection of conflicting native User on a legacy Employee binding.
- Existing own-time, report, immutable snapshot and ledger tests remain regression gates.

The integration owner records Azure test IDs/results, approved native DEV Company/Project/User scope and exact native Task/ToDo/Timesheet readbacks. Passing synthetic tests is not evidence that the native controller persisted User or that global legacy history is reconciled.

## Original DevPulse provenance for read-only legacy records

An explicitly reviewed original DevPulse ledger/source adapter may establish historical ownership for a native Timesheet whose User and Employee are both blank. This is a separate read-only evidence path. It does not change the Timesheet, assign an Employee, create time, loosen the shared writer identity policy or infer ownership from current assignment, creator, personal names or text markers.

Own Time and reports query this path only when the server provider explicitly exposes `legacyReadEnabled === true` and reviewed native identity metadata is present. They use `legacyUser` / `legacyUserIds` queries with the selected Task/Project/date scope, alongside the existing canonical User and exact Employee queries. The original DevPulse adapter supplies full native documents and a module-branded `legacyOwnership` proof only after checking its configured site, pinned source files, read-only ledger identity/schema, exact completed-session/native-document correlation and current native references. Client JSON or copied `verified: true` flags cannot mint that proof.

The reader validates the proof for the exact selected canonical user and full native fingerprint during page collection and again after a fresh full document read. Proof user, Company, source identity, revision and native fingerprint must remain stable. A nonblank native identity always follows the strict native User/Employee path; the legacy proof cannot override a conflict. Query IDs and counts remain checked, duplicate documents are counted once and final scoped ownership coverage is rechecked before a complete total or zero is returned. Missing or unknown legacy provenance remains incomplete.

Public reconciliation exposes the number of verified legacy documents and distinguishes this read-only source. It does not expose ledger paths or claim that absent historical mode/application metadata is known. Native time values and UTC interval/precision reconciliation remain unchanged. The original ledger and native records remain untouched. Timer overlap/writer paths are not authorized by this reader opt-in; their separate strict ownership and interval requirements remain in force.

Focused reader tests are prepared for Azure execution: `tests/support-legacy-time-readers.test.mjs` adds eight cases using the production adapter against temporary SQLite/source fixtures, and `tests/support-time-user-ownership.test.mjs` adds three opt-in/forgery/query-boundary cases. Source changes and synthetic proof tests do not establish installed native historical coverage or W12 completion.

### Legacy source/native timezone diagnostic

The original DevPulse source pins Asia/Dubai. Current installed native metadata can specify a different zone, observed as America/Adak in this DEV investigation. Exact original ownership and clock-field correlation do not establish the historical ERP timezone. Own Time and reports expose `legacyChronology` with the verified source zone set, current verified native zone, document mismatch count and `CURRENT_VERIFIED_NATIVE_SCHEMA` interpretation. They retain native timestamps, native stored hours and the existing report interval parsing; no historical timestamp is relabeled or backfilled. The focused December fixture records the resulting fourteen-hour UTC difference and verifies that report-day inclusion follows current native metadata, with the discrepancy explicit. This diagnostic does not certify historical chronology.
