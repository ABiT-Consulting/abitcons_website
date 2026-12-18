# W07 / W10 candidate service integration

## Source and runtime boundary

Repository ABiT-Consulting/abitcons_website; branch dev/support-v2-w01-20261201. Candidate Node Support service is connected end to end in source. Its production source/runtime parity is not established by this change. Existing Client HTML/CSS/dashboard renderer remain unchanged; new navigation is limited to current Staff/Admin capabilities.

## W07

- Admin-only native assignment options/status/command/receipt APIs; authorize before reading request bodies.
- Fresh exact Admin, target enrollment, Task, active Project and ERP Company checks.
- Full native open ToDo pages; compare exact complete assignment set immediately before native add/remove.
- Installed-contract candidate endpoints: frappe.desk.form.assign_to.add (args, notify=0), frappe.desk.form.assign_to.remove (doctype/name/assign_to).
- Durable core owns request identity, concurrency, expected version, native uncertainty and one verified event. NativeTask creation never occurs in W07.
- Native writes require SUPPORT_ASSIGNMENT_WRITES_ENABLED=1 and SUPPORT_ASSIGNMENT_CONTRACT_FILE referencing a private, unexpired, site/project-bound reviewed native API and notification-suppression contract on the designated DEV target. With this disabled, no command intent is created.
- Staff task catalog and every timer eligibility check respect local Client approval and pending/lost assignment gates.
- Admin UI reads current version before assigning/reassigning; pending commands retain their IDs. Retry resumes the exact original command.

## W10

- Current staff:time:record capability is checked server-side. No Client timer API access.
- Exact own native Open ToDo, approved Client ticket, active Task/Project, matching primary application, current Employee/user/company and native Activity Type required.
- Existing DevPulse timer store/service are pinned unchanged. No live DevPulse instance or ledger was modified.
- Single timer HTTP Start/Pause/Resume/Stop/reconcile connects to the strict adapter. Pause excludes idle; Stop preserves exact elapsed segments before native operations.
- All writes are Draft and non-billable. Exact full-document readback and correlation reconciliation are required before a verified completed DTO.
- After reassignment, prior elapsed evidence may stop/save without recreating the former assignment. Employee/project/company identity must still reconcile.
- Optional SUPPORT_DEVPULSE_CONFIG_FILE refers to an owner-only DEV configuration and existing ledger. It cannot create a ledger or fence a writer. A separately reviewed, unexpired ownership receipt and stopped previous writer/supervisor are checked before attach and on writes.
- Required configuration: version=1, environment=DEV, erpSite, existing ledgerPath, ledgerId, writerId, approvedDevProjectIds, fenceReceiptFile.
- Required fence receipt: matching version/environment/site/ledger/path/writer, exclusive=true, previousWriterFenced=true, reviewId, reviewedBy, expiresAt, previousWriterPids and previousWriterServiceUnits. Existing supervisor must be loaded and inactive/failed, and prior PIDs absent. This is candidate activation wiring, not an executed cutover.

## New integration tests

Service/HTTP fixtures exercise current role denial, existing Task assignment, same-user idempotency, explicit native reassignment, concurrent targets, lost response and configuration-disabled safety. Timer fixtures exercise assigned task -> Start -> Pause -> Resume -> Stop -> exact native Draft readback, lost response reconciliation, missing Employee/pending-review denial and reassignment elapsed retention. All native calls in these tests are isolated synthetic ERP responses. Azure execution evidence must be recorded separately.

## Actual native prerequisites observed 2 December 2026

- Existing DevPulse process and authorized configuration target erp.abit.ai; no separately designated DEV timer site/writer ownership manifest was found.
- PROJ-0189 Company is ABIT LLC; development/testing environment and URL fields were empty.
- Exact active Employee lookup for rumanahmadpk123@gmail.com returned no rows.
- Required native acceptance inputs: designated DEV project and test user/Employee/company, reviewed exclusive ledger/writer handoff, installed ERP timezone/precision and native assignment/Timesheet schema/permission readback.
- WhatsApp/email transport references, dedicated email ingress/consumer ownership and real-recipient approvals remain separate gates.
- W01 deployed source/schema and authenticated Client baseline remain pending. This file does not assert package completion, deployment or native acceptance.

## Native assignment notification finding

Read-only official Frappe version-15 assignment source calls notify_assignment after native add; a notify=0 request field alone is not evidence of suppressed native notifications. This reference version is not asserted to be the installed version. The candidate therefore fails closed without an independently verified native suppression contract; actual permission/notification behavior must be checked before any native DEV assignment. No real-recipient assignment test was executed.
