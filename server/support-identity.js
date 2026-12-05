const trim = (value) => String(value ?? "").trim();
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const enabled = (value) => value === true || value === 1 || value === "1";

const denied = (message) => {
  const error = new Error(message);
  error.status = 403;
  error.code = "SUPPORT_ACCESS_DENIED";
  return error;
};

export const SUPPORT_CAPABILITIES = Object.freeze({
  CLIENT_PORTAL: "client:portal",
  CLIENT_CREATE: "client:task:create",
  CLIENT_REPLY: "client:task:reply",
  STAFF_TASKS: "staff:tasks:read",
  STAFF_CREATE: "staff:task:create",
  STAFF_STATUS: "staff:task:status",
  OWN_TIME: "staff:time:record",
  ADMIN: "admin:manage",
  ADMIN_NOTIFY: "admin:task:notify",
});

const CLIENT_CAPABILITIES = Object.freeze([
  SUPPORT_CAPABILITIES.CLIENT_PORTAL,
  SUPPORT_CAPABILITIES.CLIENT_CREATE,
  SUPPORT_CAPABILITIES.CLIENT_REPLY,
]);
const STAFF_CAPABILITIES = Object.freeze([
  SUPPORT_CAPABILITIES.STAFF_TASKS,
  SUPPORT_CAPABILITIES.STAFF_CREATE,
  SUPPORT_CAPABILITIES.STAFF_STATUS,
  SUPPORT_CAPABILITIES.OWN_TIME,
]);
const ADMIN_CAPABILITIES = Object.freeze([
  ...STAFF_CAPABILITIES,
  SUPPORT_CAPABILITIES.ADMIN,
  SUPPORT_CAPABILITIES.ADMIN_NOTIFY,
]);
const KNOWN_CAPABILITIES = new Set(Object.values(SUPPORT_CAPABILITIES));
const RESERVED_CUSTOMERS = new Set(["__SUPPORT_ADMIN__", "__SUPPORT_STAFF__"]);

const accountKind = (value) => {
  const kind = trim(value);
  if (!kind) return "";
  if (kind !== "Client" && kind !== "Staff") {
    throw denied("The support account kind is not recognized.");
  }
  return kind;
};

/**
 * Resolve only a freshly verified, enabled ERP principal.
 *
 * enrollment must come from the server's site-qualified enrollment store.
 * Neither this argument nor doc may be supplied from browser role claims.
 * The caller must re-fetch ERP identity and enrollment before each command.
 */
export function resolveSupportIdentity(doc, {
  expectedErpUser,
  enrollment,
  accountKindField = "custom_support_account_kind",
  assigneeCheckboxRequired = false,
} = {}) {
  const expected = trim(expectedErpUser);
  if (typeof expectedErpUser !== "string" || expectedErpUser !== expected ||
      !expected || /[\u0000-\u001f\u007f]/.test(expected) ||
      expected.toLowerCase() === "guest" || !record(doc) ||
      doc.name !== expected || !enabled(doc.enabled)) {
    throw denied("The authenticated ERP account could not be verified.");
  }
  if (!/^custom_[a-zA-Z0-9_]+$/.test(accountKindField)) {
    throw denied("The support account kind field is not configured safely.");
  }

  if (typeof assigneeCheckboxRequired !== "boolean" ||
      (assigneeCheckboxRequired && (!Object.hasOwn(doc, "custom_support_assignee") ||
        ![null, false, true, 0, 1, "0", "1"].includes(doc.custom_support_assignee)))) {
    throw Object.assign(new Error("The current ERP Assignee checkbox could not be verified."), {
      status: 503, code: "SUPPORT_ASSIGNEE_FIELD_UNAVAILABLE",
    });
  }

  const documentKind = accountKind(doc[accountKindField]);
  let enrollmentKind = "";
  if (enrollment !== undefined && enrollment !== null) {
    if (!record(enrollment) || enrollment.erpUser !== expected ||
        !enabled(enrollment.enabled)) {
      throw denied("The support account enrollment is disabled or invalid.");
    }
    enrollmentKind = accountKind(enrollment.accountKind);
    if (!enrollmentKind) throw denied("The support account enrollment has no account kind.");
  }
  if (documentKind && enrollmentKind && documentKind !== enrollmentKind) {
    throw denied("The support account mappings conflict.");
  }

  const isSupportAdmin = enabled(doc.custom_support_admin);
  const supportEnabled = enabled(doc.custom_support_portal_enabled);
  // The optional field is authoritative only after a reviewed, site-bound
  // schema/backfill rollout. Legacy deployments retain their existing model.
  const isSupportAssignee = assigneeCheckboxRequired && enabled(doc.custom_support_assignee);
  const customer = trim(doc.custom_support_customer);
  let kind = enrollmentKind || documentKind;

  if (isSupportAdmin) {
    if (kind === "Client") throw denied("A Client account cannot have Support Admin access.");
    // A legacy customer mapping and Admin flag are ambiguous unless a reviewed
    // server enrollment explicitly establishes the principal as Staff.
    if (customer && enrollmentKind !== "Staff") {
      throw denied("The Support Admin account has a conflicting customer mapping.");
    }
    kind = "Staff";
  } else if (isSupportAssignee) {
    if (kind === "Client" || (customer && enrollmentKind !== "Staff")) {
      throw denied("The Assignee account has a conflicting Client mapping.");
    }
    // A verified Assignee checkbox is explicit Staff enrollment. The existing
    // Support Portal Enabled flag continues to govern the Client contract.
    kind = "Staff";
  } else {
    if (assigneeCheckboxRequired && kind === "Staff") {
      throw denied("This ERP user is not enabled as a Support Assignee.");
    }
    if (!supportEnabled) throw denied("This ERP user is not enabled for the support portal.");
    // Existing enrolled customer users keep their original Client contract.
    // A missing customer never turns an unprovisioned account into Staff.
    if (!kind) {
      if (!customer) throw denied("No support customer or Staff enrollment is assigned to this ERP user.");
      kind = "Client";
    }
  }

  if (kind === "Client" && (!customer || RESERVED_CUSTOMERS.has(customer))) {
    throw denied("No valid support customer is assigned to this ERP user.");
  }
  const roles = Object.freeze(kind === "Client"
    ? ["Client"]
    : isSupportAdmin ? ["Admin", "Assignee"] : ["Assignee"]);
  const capabilities = kind === "Client"
    ? CLIENT_CAPABILITIES
    : isSupportAdmin ? ADMIN_CAPABILITIES : STAFF_CAPABILITIES;

  return Object.freeze({
    erpUser: expected,
    login: trim(doc.username) || expected,
    fullName: trim(doc.full_name) || trim(doc.first_name) || trim(doc.username) || expected,
    email: trim(doc.custom_support_email) || trim(doc.email) || expected,
    customer: kind === "Client" ? customer : isSupportAdmin ? "__SUPPORT_ADMIN__" : "__SUPPORT_STAFF__",
    isSupportAdmin,
    accountKind: kind,
    roles,
    capabilities,
  });
}

// These helpers consume the current server-resolved identity, never request
// payloads, cached browser flags, or an identity serialized by the caller.
export function hasCapability(identity, capability) {
  return KNOWN_CAPABILITIES.has(capability) &&
    Array.isArray(identity?.capabilities) &&
    identity.capabilities.includes(capability);
}

export function requireCapability(identity, capability) {
  if (!hasCapability(identity, capability)) {
    throw denied("This account is not permitted to perform this support action.");
  }
  return identity;
}
