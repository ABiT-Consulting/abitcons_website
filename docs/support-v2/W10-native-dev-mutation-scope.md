# Isolated native DEV mutation scope

## Scope of this checkpoint

The opt-in NATIVE_DEV runtime admits only reviewed internal Task creation, native
assignment add/remove, and Draft non-billable Timesheet creation. The final ERP
dispatch gate checks the server-minted operation, exact path and body, current
runtime/source identity, ERP site, canonical actor and assignee IDs, and exact
Project-to-Company pairs.

An existing Task needs an explicit reviewed Task/Project/Company entry. A Task
created by this private runtime can instead use its durable internal creation
request: exact native Task ID, creator, immutable payload hash, Project, Company,
and CREATED state. The receipt is re-read synchronously at dispatch. Normal
Project access, INTERNAL classification, imports, browser fields, copied JSON,
or a task title are insufficient provenance.

## Reviewed configuration

The private runtime's `nativeScope` has version 1; environment DEV; reviewed true;
reviewId, reviewedBy and expiresAt; exact applicationId, runtimeId and
sourceRevision; canonical HTTPS erpSite; nonempty approvedActorUserIds and
approvedAssigneeUserIds; projects containing exact projectId/company pairs; and
existingTasks containing exact taskId/projectId/company triples, possibly empty.

The scope expiry must exactly match the outer runtime and timer review expiry.
Absent, expired, malformed or mismatched scope fails startup. No actual native
scope values, account identifiers or business rows are configured by this
checkpoint. The currently activated application remains READ_ONLY_PREVIEW until
the separate installed scope and acceptance prerequisites are verified.

## Dispatch controls

- The operation proof is an in-process server capability, bound to the actual
  serialized body. User-supplied or copied proof objects fail verification.
- Current native Task/Project/Company and User authorization is checked before
  minting. Reassignment includes both the desired and all observed previous
  assignees in the reviewed recipient boundary.
- Assignment additions require notify = 0. The dispatch allowlist does not grant
  permission for real-recipient notifications.
- Every Timesheet row must target an approved exact Task/Project pair; the parent
  must have the authenticated canonical User, correct Company, docstatus 0, and
  non-billable rows. Existing immutable SaveIntent and full native readback
  requirements remain in force.
- Older Client Task/reply/upload and Admin Notification Log writes have no
  permitted DEV provenance and are denied before dispatch. Delegated Client
  creation adapters also pass the gate before invocation.
- Password login and native GET/readback are not business mutations and can
  proceed under their existing authorization. Ordinary hosting without this
  explicit DEV opt-in keeps its existing behavior.
- NATIVE_DEV refuses an ERP-disabled fallback. Expiry/shutdown admission and the
  real isolated ledger ownership guard remain independent required gates.

A denied in-flight operation retains its existing durable request or frozen
intent and native readback semantics. It is never reported as a native success;
no uncertain assignment is blindly restored.

## Prepared verification

Ten focused policy cases cover reviewed configuration, expiry, malformed pair
identifiers, capability forgery, exact payload/path, recipient suppression,
actor/recipient/previous-assignee boundaries, unrelated same-Project Tasks,
durable receipt tampering, and mixed/billable time rows.

Six synthetic service integration cases cover the internal create → assignment
readback → My Tasks → Start → Stop → one Draft time adapter path; old Client and
Admin mutations; delegated Client adapter denial; scope restrictions independent
of Admin rights; explicit versus unrelated existing Task assignment; and projected native ToDo
identities with an existing approved assignee.

These tests are prepared for Azure CI. No local tests/builds or native business
writes were run for this checkpoint. Synthetic integration does not satisfy
installed native workflow acceptance, authenticated Client regression, or
production/message approval gates.
