# W10/W11 — native User ownership and optional Employee

This is candidate implementation and source/schema evidence. Native ERP acceptance still requires an approved Project, Company, permitted User context and exact created-record readback.

## Verified native schema and controller

Authorized read-only inspection of erp.abit.ai on 2026-12-02 found Timesheet.user as Link User (read_only 1, required 0), Employee as Link Employee (required 0), Company as Link Company and time_logs as Table Timesheet Detail. Complete relevant Custom Field and Property Setter pages were empty. The adapter re-reads effective metadata, applies exact property overrides, rejects ambiguous fields and unsupported User defaults/fetches or conditional Employee requirements, and hashes all effective identity fields and overrides in schema.identity.revision. The existing timezone/precision revision remains unchanged for frozen-intent compatibility.

Official ERPNext v16.16.0 resolves to commit 4d5c665e222f299e8b3efc428d96256d678b21af. Its Timesheet controller derives from Document; validate does not invoke set_user or set_employee_name, and neither method exists in that class. The controller reads self.user for overlap checking and does not overwrite it during validation. Source SHA256: 05c8c8058fcde7d6710b6e19d572d0d45a1f8c6426429d776c4e45e78ae15c68.

Source: https://github.com/frappe/erpnext/blob/4d5c665e222f299e8b3efc428d96256d678b21af/erpnext/projects/doctype/timesheet/timesheet.py

A read-only UI field is not proof of native write authorization. Installed hooks, permissions and customizations can differ. Every native save must still read back the exact authenticated canonical User, Company, optional Employee, Draft/non-billable lifecycle and complete frozen rows before success.

## Exact ownership rules

New bodies always contain user equal to the currently authenticated canonical ERP User. A complete exact User-to-Employee lookup may yield zero only when the effective schema says Employee is optional. An existing Employee must be unique, active and linked to that exact User and the current timed Project Company. Inactive, multiple, foreign-user or wrong-Company mappings are rejected; none becomes an Employee-free fallback. No placeholder Employee or Company is created.

The native adapter rechecks each Task's actual Project and that Project's Company before dispatch. The sole writer passes immutable original SaveIntent context. Previously frozen Employee-only bodies may remain byte-for-byte unchanged only with the saved original User, exact linked Employee, session identity and matching body hash. Missing User without that legacy evidence is rejected. The writer's native receipt still rejects conflicting User values.

## Permission-checked parent reads

The authorized installed principal returned 403 for direct Timesheet Detail resource reads. That restriction is preserved. The supported Timesheet parent resource accepts child-table filters, including a Timesheet Detail Project filter. An authorized PROJ-0189 parent query returned 20 distinct native parent IDs in a complete requested page of 100; this list alone is not workflow acceptance or ownership coverage.

Own time, reports and overlap checks use canonical User and linked Employee parent-query paths. Identical native IDs across those paths are counted once; inconsistent identities, repeated page IDs, incomplete pages or changing native readback fail closed. SaveIntent correlation uses the permission-checked parent resource with a child-description filter, then reads the full native parent and matches the exact correlation line. The marker locates candidates; it never establishes User ownership.

Ownership coverage reads fully paged parent metadata and complete native time_logs in the requested Task/Project scope. Date-only reports inspect the complete available Draft/Submitted parent corpus before filtering full native rows, so missing time endpoints cannot disappear through a date predicate. Native User or an exact native Employee link establishes identity. The explicitly reviewed read-only original DevPulse adapter can additionally prove blank-link legacy records by exact stored native ID, source/site/ledger identity, all native rows and stable rereads; see W10-legacy-DevPulse-read-provenance.md. Owner fields, free text and today's assignment never establish identity. Each relevant row's actual Project Company must match the Timesheet Company. Blank/conflicting ownership, missing/invalid intervals or inconsistent scope make coverage incomplete. A zero is verified only after that scope is completely reconciled. Coverage is checked again before returning totals or overlap clearance.

## Acceptance still open

Ruman's missing Employee mapping alone is not a blocker on this optional-Employee schema. Native test scope must separately honor actual ERP User/Company permissions. The observed Ruman Company permission and PROJ-0189 Company differ; no permission change or alternate identity is authorized by this candidate code. The integration owner must resolve the exact approved context before claiming a native journey.

No production release or real-recipient message is authorized by these changes. Client screens and workflows are unchanged. Prepared integration cases cover Employee-free internal create/assignment/Start/Stop, canonical User readback, mapping and effective-metadata denials, native User overwrite/missing-User outcomes, parent-only lost-response recovery, User/Employee overlap deduplication and unresolved legacy coverage. Azure results must be attached separately.

Protected native evidence:
- /srv/abit-dev-linux/tmp/support-portal-native-dev-20261202/timesheet-identity-effective-metadata.json
- /srv/abit-dev-linux/tmp/support-portal-native-dev-20261202/erpnext-16.16-timesheet-controller-review.json
- /srv/abit-dev-linux/tmp/support-portal-native-dev-20261202/timesheet-parent-coverage-read.json
