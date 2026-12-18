const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const valid = value => typeof value === "string" && value.length > 0 && value.length <= 500 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const absent = value => value == null || value === "";
const employeeId = value => absent(value) ? null : value;

/** Effective installed metadata, not a UI preference or a missing Employee guess. */
export function normalizeSupportTimeIdentityPolicy(policy) {
  if (policy == null) return null;
  if (policy.version !== 1 || !valid(policy.revision) || policy.doctype !== "Timesheet" ||
      policy.userField !== "user" || policy.userFieldType !== "Link" || policy.userOptions !== "User" ||
      typeof policy.userReadOnly !== "boolean" ||
      policy.employeeField !== "employee" || policy.employeeFieldType !== "Link" || policy.employeeOptions !== "Employee" ||
      typeof policy.employeeRequired !== "boolean" ||
      policy.companyField !== "company" || policy.companyFieldType !== "Link" || policy.companyOptions !== "Company") {
    fail(503, "The installed native user and Employee identity mapping has not been reviewed.");
  }
  return Object.freeze({ version: 1, revision: policy.revision, doctype: "Timesheet",
    userField: "user", userFieldType: "Link", userOptions: "User", userReadOnly: policy.userReadOnly,
    employeeField: "employee", employeeFieldType: "Link", employeeOptions: "Employee",
    employeeRequired: policy.employeeRequired, companyField: "company", companyFieldType: "Link", companyOptions: "Company" });
}

/** Return a frozen identity from a complete exact native lookup, or strict legacy proof. */
export function resolveSupportTimeIdentity(scope, proof, nativeSchema) {
  if (!valid(scope?.erpSite) || !valid(scope.erpUser) || proof?.verified !== true ||
      proof.erpSite !== scope.erpSite || proof.erpUser !== scope.erpUser || !valid(proof.company)) {
    fail(403, "Current canonical User and exact Project Company must be verified.");
  }
  const policy = normalizeSupportTimeIdentityPolicy(nativeSchema?.identity);
  if (policy && nativeSchema?.erpSite !== scope.erpSite) fail(503, "Native identity policy belongs to another ERP site.");
  let employee = proof.employee;
  if (policy) {
    const lookup = proof.employeeLookup;
    if (lookup?.verified !== true || lookup.complete !== true || !Array.isArray(lookup.matches) || lookup.matches.length > 1 ||
        lookup.matches.some(value => !value || typeof value !== "object" || !valid(value.name))) {
      fail(422, "A complete unambiguous native User-to-Employee lookup is required.");
    }
    employee = lookup.matches[0] || null;
    if (!employee && (policy.employeeRequired || proof.employee != null) ||
        employee && (!proof.employee || proof.employee.name !== employee.name ||
          proof.employee.user_id !== employee.user_id || proof.employee.company !== employee.company)) {
      fail(422, "The Employee lookup and selected native identity do not agree.");
    }
  }
  if (!employee) {
    if (!policy || policy.employeeRequired) fail(422, "The reviewed native mapping requires exactly one linked Employee.");
  } else if (!valid(employee.name) || employee.user_id !== scope.erpUser || employee.company !== proof.company) {
    fail(422, "The linked Employee must match the exact canonical User and Project Company.");
  }
  return Object.freeze({ version: 1, mode: policy ? "USER" : "EMPLOYEE_LEGACY", erpSite: scope.erpSite,
    user: scope.erpUser, company: proof.company, employee: employee?.name || null,
    policyRevision: policy?.revision || null });
}

/** Exact native ownership; never derive it from owner, descriptions or today's assignment. */
export function matchesSupportTimesheetOwner(doc, { user, company, employee = null, identityPolicy = null,
  allowLegacyEmployee = false } = {}) {
  if (!doc || !valid(user) || !valid(company) || doc.company !== company ||
      employeeId(doc.employee) !== employeeId(employee) || employee != null && !valid(employee)) return false;
  let policy;
  try { policy = normalizeSupportTimeIdentityPolicy(identityPolicy); } catch { return false; }
  if ((!policy || policy.employeeRequired) && !valid(employee)) return false;
  if (!absent(doc.user)) return valid(doc.user) && doc.user === user;
  return allowLegacyEmployee === true && valid(employee);
}

/**
 * The existing two Support binding tables originally made Employee NOT NULL.
 * Preserve every row, column, trigger and index in one transactional schema
 * migration; real SQL NULL is required for reviewed Employee-free identities.
 */
export function allowNullableSupportEmployee(db, table) {
  if (!["support_timer_bindings", "support_multi_time_bindings"].includes(table)) {
    fail(500, "Unsupported Support binding migration.");
  }
  const quote = value => '"' + value.replaceAll('"', '""') + '"';
  const columns = db.prepare("PRAGMA table_info(" + quote(table) + ")").all();
  const employee = columns.find(column => column.name === "employee");
  if (!employee || !employee.notnull) return;
  const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table)?.sql;
  const clause = /\bemployee\s+TEXT\s+NOT\s+NULL\b/ig;
  if (!schema || [...schema.matchAll(clause)].length !== 1 ||
      db.prepare("PRAGMA table_xinfo(" + quote(table) + ")").all().some(column => column.hidden)) {
    fail(503, "The existing Employee binding schema needs reviewed migration.");
  }
  for (const other of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    const references = db.prepare("PRAGMA foreign_key_list(" + quote(other.name) + ")").all();
    if (references.some(reference => reference.table === table) || other.name === table && references.length) {
      fail(503, "The Employee binding has external relationships requiring reviewed migration.");
    }
  }
  const temporary = table + "__optional_employee_v1";
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(temporary)) {
    fail(503, "An incomplete Employee binding migration requires review.");
  }
  const header = new RegExp(String.raw`^CREATE TABLE(?: IF NOT EXISTS)?\s+"?${table}"?\s*\(`, "i");
  if (!header.test(schema)) fail(503, "The Employee binding schema identity is unexpected.");
  const replacement = schema.replace(header, "CREATE TABLE " + quote(temporary) + "(")
    .replace(clause, "employee TEXT");
  const referencesTable = sql => new RegExp("\\b" + table + "\\b", "i").test(sql || "");
  const dependents = db.prepare("SELECT name,type,tbl_name,sql FROM sqlite_schema WHERE type IN ('index','trigger','view') AND sql IS NOT NULL ORDER BY type,name").all()
    .filter(item => item.tbl_name === table || referencesTable(item.sql));
  if (dependents.some(item => item.type === "view")) fail(503, "Employee bindings referenced by views require reviewed migration.");
  const names = columns.map(column => quote(column.name)).join(",");
  const point = "support_employee_nullable_" + table;
  db.exec("SAVEPOINT " + point);
  try {
    const before = db.prepare("SELECT COUNT(*) AS count FROM " + quote(table)).get().count;
    db.exec(replacement);
    db.exec("INSERT INTO " + quote(temporary) + "(" + names + ") SELECT " + names + " FROM " + quote(table));
    if (db.prepare("SELECT COUNT(*) AS count FROM " + quote(temporary)).get().count !== before) {
      fail(503, "Employee binding migration did not preserve every existing row.");
    }
    for (const dependent of dependents.filter(item => item.type === "trigger" && item.tbl_name !== table)) {
      db.exec("DROP TRIGGER " + quote(dependent.name));
    }
    db.exec("DROP TABLE " + quote(table));
    db.exec("ALTER TABLE " + quote(temporary) + " RENAME TO " + quote(table));
    for (const dependent of dependents) db.exec(dependent.sql);
    db.exec("RELEASE SAVEPOINT " + point);
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT " + point); db.exec("RELEASE SAVEPOINT " + point); throw error;
  }
}
