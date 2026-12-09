# W07 native ToDo route: read-only source and installed metadata review

Date: 2026-12-02. Package W07 / TASK-2026-06504. No native Task, ToDo, notification setting, permission or outbound message was changed by this investigation.

## Finding

A standard native REST ToDo route is source-viable for creating/removing an assignment without invoking the core assignment-email function. It is not yet an established installed notification-suppression contract. The remaining input is the effective installed custom-app/controller/hook report from the owner of erp.abit.ai.

The exact upstream Frappe v16.17.2 tag resolves to commit `02a0b635ab71c920130d2b8498e6feb9451ec118`. ERPNext v16.16.0 resolves to `4d5c665e222f299e8b3efc428d96256d678b21af`. Installed versions were obtained through the existing authorized native interface; these upstream pins do not establish that every installed controller or custom hook matches them.

## Standard native route and preserved behavior

| Stage | Standard route | Verified source behavior |
| --- | --- | --- |
| Create assignment | POST /api/resource/ToDo | Native API calls normal new_doc(...).insert(), with normal document permission checks and hooks. |
| Remove assignment | PUT /api/resource/ToDo/{exact native ToDo ID}, status Cancelled | Normal save retains the ToDo, creates native removal history and updates the referenced document's _assign. |
| Reassign | Create and verify the intended new ToDo, then cancel the exact prior ToDo under the existing W07 command/uncertain-outcome controls | Preserves separate original/new assignment records and avoids silently changing allocated_to on an existing history record. |

Frappe ToDo.validate/on_update create Assigned or Assignment Completed comments and recompute native _assign from Open ToDos. They do not call assign_to.notify_assignment. DELETE is unnecessary and would remove the original history record.

The installed active ABIT Task Assignment Share Guard explicitly supports direct ToDo insertion. It calls the standard frappe.share.add with read=1, write/submit/share/everyone=0 and notify=0 when no exact Task/user DocShare exists. The upstream share method checks native Share permission; its notification function actually observes notify=0. Existing shares are preserved, including on cancellation, as in the standard assignment removal path. Exact readback still has to establish usable assignee access.

The authenticated native actor must remain truthful in assigned_by. The exact existing native principal is recorded in the protected investigation evidence. Fabricating self-assignment to exploit the notification function's self-assignment skip would corrupt audit attribution and is not an acceptable approach.

The direct ToDo route lacks an automatic duplicate safeguard equivalent to the assignment wrapper's precheck. The existing W07 durable command, concurrency checks and exact native ToDo readback remain required. No unknown outcome may be blindly retried; duplicate/external concurrent ToDos must be surfaced explicitly.

## Why the current assignment wrapper remains gated

Pinned assign_to.add calls notify_assignment after insertion regardless of an arbitrary notify=0 request field. assign_to.remove/set_status also calls it after saving the cancellation. The inspected target User Notification Settings has assignment email enabled. No setting was modified.

The normal ToDo route removes that particular core call, but document lifecycle notifications, hooks, webhooks and comment/follow behavior still run. Source absence of one function call is insufficient to authorize live-recipient testing.

## Fresh installed read-only findings

These observations came from GET requests through the established protected ERP helper under the existing principal. Queries completed without truncated pages for the stated scope: Task, ToDo, Comment, DocShare and Document Follow.

- Enabled Notification definitions: 0.
- Active Assignment Rules: 0.
- Active Workflows: 0.
- Active Server Scripts: 5. They comprise the Task/ToDo/Comment governance fences, the direct-ToDo share guard and a sales scheduler script limited to TASK-2026-04082 / PROJ-0176.
- Active Webhooks: 16. Every relevant condition requires the server-owned agov_legacy_dispatch_blocked flag to be false.
- PROJ-0189 has custom_agentic_governance_enabled=1. The active Before Save fences derive their flag from that exact native Project/Task state. Their unchanged logic therefore predicts blocked legacy callbacks for this governed Project; no flag or Project change is proposed. Effective runtime hook review is still required.
- The Comment webhook additionally requires comment_type=Comment. Standard assignment/share/removal history uses other comment types.
- The inspected target User and the native principal have follow_assigned_documents=0, follow_shared_documents=0 and document_follow_notify=0. No Document Follow rows were found for TASK-2026-06500, TASK-2026-04651 or TASK-2026-06501. A newly chosen test Task still requires its own scoped check; this is not a claim about all Tasks/users.
- ToDo has track_changes=1, normal native create/write metadata, no Custom Fields, no Property Setters and no Custom DocPerm overrides in the inspected records.
- Task has no standard or custom assigned_to field, so there is no additional such field to synchronize for this site.
- System Settings.disable_document_sharing=0.

Current script hashes:

| Script | SHA-256 |
| --- | --- |
| Task/ToDo/Comment governance fence | 2b2db5b34ded559cb2d271473f362c58561bbeb25ac66332572a2ea6937b1419 |
| ABIT Task Assignment Share Guard | 368ecfff4de70d0778199a7dcca698bb07dff6aa90b7ba48fe92aabc7fc52642 |
| Sales Scheduler Queue Run | ad8b0deb7143c446ef54ce16b120418374a8c3a152612ea7eb70ba554145f166 |

## Remaining notification paths

Comment.after_insert invokes mention processing for its content. A future approved native DEV adapter must use controlled plain assignment text and verify exact actor/recipient names; it must not copy arbitrary rich-text mentions into an assignment comment.

Existing Document Follow records can produce delayed digest email containing Assigned/Shared/removal comments. Inspect the exact test Task's followers and applicable preferences again immediately before a native test. Do not remove subscriptions or alter user preferences to obtain a pass.

Document.run_method executes effective doc_events, Notification rules, Webhooks and Server Scripts. Installed custom application abit_ai_assistant 0.2.0 and HRMS 16.8.0 may contribute resolved hooks, controller extensions or monkey patches that ordinary DocType metadata does not expose. An unrelated repository, declared version or upstream source file alone cannot close this gap.

## Consolidated owner handoff

**Target application:** the existing Frappe/ERPNext application serving HTTPS erp.abit.ai.

**Required owner:** its existing ERP/bench administrator, using the normal authorized server/container route. The actual physical server, bench directory and bench site-folder name have not been verified by this investigation. The owner must select the already-running site's correct bench; no server/path is invented here.

Prepared collector: `scripts/collect-support-native-todo-hooks.py` in the Support DEV repository. Transfer that file through the existing authorized owner route into an approved temporary location on the actual ERP host. This is an inspection script, not an app/module installation.

From the correct existing bench, open a **new** owner console:

```bash
cd /ACTUAL/EXISTING/BENCH
bench --site ACTUAL_EXISTING_SITE_NAME console
```

In that console, execute the supplied file from its actual approved temporary path:

```python
exec(compile(open("/ACTUAL/APPROVED/TEMP/collect-support-native-todo-hooks.py", encoding="utf-8").read(), "collect-support-native-todo-hooks.py", "exec"))
```

Return only the JSON between BEGIN_SUPPORT_NATIVE_TODO_HOOK_REPORT and END_SUPPORT_NATIVE_TODO_HOOK_REPORT. The owner also confirms that this selected site is the one serving erp.abit.ai.

The collector opens a read-only database transaction through the framework API and rolls back its inspection connection. A new console is required so no existing administrator transaction is affected. It resolves existing metadata/callable definitions without invoking document lifecycle handlers, assignment methods, save/insert methods, scheduler jobs or transports. It does not install an app, restart a service, change permissions, change a notification flag, set another user or print configuration credentials/business rows. Source comments and non-allowlisted literal values are redacted; original source and code hashes remain available for provenance comparison.

Output includes actual host/site/driver identity, installed app repository revisions where Git metadata exists, hooks-file identity, relevant wildcard and per-Doctype doc_events, override/extend controller bindings, assignment/insert/save/share overrides, effective controller MRO/methods and sanitized relevant function bodies. Missing source, unresolved symbols or unsupported hook entry types appear as explicit errors. The script is prepared for owner execution; it has not been executed against the ERP bench in this session.

## Verification after the owner report

Review actual hook bodies and any transitive dispatch functions they call; reconcile the installed controller/source hashes against the pinned source and authorized local changes. Re-read the relevant native configuration/Project/follower proof for the exact isolated DEV scope. Until that report establishes the applicable behavior, the native notification gate stays closed.

A later authorized native acceptance journey must verify normal Task and ToDo permissions, exact allocated_to/assigned_by/reference/status, one Open ToDo, Task _assign, retained removal/history records, native DocShare and actual assignee access. Recheck asynchronous Notification Log/Email Queue/webhook dispatch outcomes using scoped read-only evidence. A successful HTTP response alone is not assignment or notification-safety acceptance.

No unverified suppression contract, native mutation or notification-setting change is included in this checkpoint.

## Primary pinned source

- [Frappe v16.17.2 ToDo controller](https://github.com/frappe/frappe/blob/02a0b635ab71c920130d2b8498e6feb9451ec118/frappe/desk/doctype/todo/todo.py) — SHA-256 151f9aedf615af511833db58bdea64f8aaae357a74387578b548c0ea91e31876
- [Assignment wrapper](https://github.com/frappe/frappe/blob/02a0b635ab71c920130d2b8498e6feb9451ec118/frappe/desk/form/assign_to.py) — SHA-256 6496b38ee43a1de5dc43528941194746d44e833789bc378535229eab40c431c2
- [Native REST routes](https://github.com/frappe/frappe/blob/02a0b635ab71c920130d2b8498e6feb9451ec118/frappe/api/v1.py)
- [Native sharing](https://github.com/frappe/frappe/blob/02a0b635ab71c920130d2b8498e6feb9451ec118/frappe/share.py) — SHA-256 dd4151e846e9f8b8e29fe87d74e26f4645fe82e8b8949c88521f2935f6cc3ac5
- [Document lifecycle and notifications](https://github.com/frappe/frappe/blob/02a0b635ab71c920130d2b8498e6feb9451ec118/frappe/model/document.py)
- [Comment controller](https://github.com/frappe/frappe/blob/02a0b635ab71c920130d2b8498e6feb9451ec118/frappe/core/doctype/comment/comment.py)
- [Document follow digest](https://github.com/frappe/frappe/blob/02a0b635ab71c920130d2b8498e6feb9451ec118/frappe/desk/form/document_follow.py)
- [Frappe hooks](https://github.com/frappe/frappe/blob/02a0b635ab71c920130d2b8498e6feb9451ec118/frappe/hooks.py)
- [ERPNext v16.16.0 hooks](https://github.com/frappe/erpnext/blob/4d5c665e222f299e8b3efc428d96256d678b21af/erpnext/hooks.py)
