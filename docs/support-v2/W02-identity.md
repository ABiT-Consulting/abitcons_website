# W02 — canonical Support identity

This implementation belongs to the isolated Support DEV candidate in
`ABiT-Consulting/abitcons_website`. It does not establish that this checkout,
its session database, or its configured ERP integration is the currently
deployed Support backend. W01 deployed source/schema and authenticated Client
baseline acceptance remain open.

## Resolution boundary

`server/support-identity.js` resolves a current, password-verified ERP principal
from a freshly fetched User record. The caller supplies the exact canonical
ERP user ID as `expectedErpUser`. The record must match that ID and be enabled.
Guest, a missing/mismatched User, an invalid enrollment, and conflicting
account mappings fail with HTTP 403.

Username/email normalization still belongs to the existing password login
flow. A username, email local part, browser role flag, or requested role is
never a substitute for the canonical identity.

Optional server-managed enrollment has this shape:

```json
{
  "erpUser": "canonical-user@example.test",
  "accountKind": "Staff",
  "enabled": true
}
```

The caller obtains it from its trusted, ERP-site-qualified enrollment store.
Do not construct this object from request JSON or local browser storage.
An explicit disabled enrollment denies access, including for an Admin.

The optional configured ERP account-kind field defaults to
`custom_support_account_kind`; supported values are exactly `Client` and
`Staff`. This field is optional in the candidate and no live ERP field has
been created by this module. A different configured field must be an explicit
`custom_...` field. Unknown values and conflicts with stored enrollment deny
access.

## Account kind, roles and capabilities

| Verified account | Product roles | Capabilities |
| --- | --- | --- |
| Existing enabled Client with Support enabled and a valid customer | Client | `client:portal`, `client:task:create`, `client:task:reply` |
| Explicit enabled Staff with ERP Support enabled | Assignee | `staff:tasks:read`, `staff:task:create`, `staff:time:record` |
| Existing enabled User with Support Admin flag | Admin, Assignee | All Staff capabilities plus `admin:manage`, `admin:task:notify` |

There is no Team Lead product role. Capabilities describe permitted operation
categories; they do not claim that later task-creation or timer work packages
are complete.

Existing Client customer/login/name/email values and Client intake capability
remain compatible. A missing customer never implies Staff. Explicit Client
kind plus the Admin flag is invalid. A legacy Admin flag plus a nonempty
customer is ambiguous and requires a reviewed Staff enrollment before access
is granted.

For compatibility with the existing session columns, Staff principals use
`__SUPPORT_STAFF__` and Admin principals use `__SUPPORT_ADMIN__` as the
legacy customer value. These sentinels do not grant permission. The server
uses current account kind and capabilities. Client records cannot use these
reserved customer values.

## Revocation

The service must resolve current identity and enrollment before every
protected command. Removing the Admin flag retains Assignee access when the
user still has enabled Staff enrollment and ERP Support remains enabled.
The refreshed identity loses both Admin capabilities. Disabling the ERP
account, Support enrollment, or the stored enrollment denies access.

An existing Admin whose ERP Support flag is zero remains supported while the
Admin flag is active, preserving the prior explicit Admin enrollment
behavior. Removing Admin in that case denies access until the user is
explicitly enrolled for ordinary Staff access.

Do not serialize an old identity and treat it as current authorization.
`hasCapability` and `requireCapability` consume the freshly resolved identity,
not arbitrary browser-supplied objects.

## Validation and remaining acceptance

`tests/support-identity.test.mjs` adds synthetic behavioral cases for legacy
Client compatibility, Staff-only permissions, Admin inheritance, revocation,
disabled/Guest/mismatched identities, missing enrollment, contradictory
mappings, exact canonical IDs, forged browser flags and immutable issued
capabilities.

Tests must execute in Azure definition 194 with the integrated service and
UI changes. The pure resolver alone does not prove authenticated native ERP
workflows, deployed enrollment compatibility, or unchanged live Client
screens. Those claims require the relevant integration and W01/W15 evidence.
