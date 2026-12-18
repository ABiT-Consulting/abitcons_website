import { normalizeErpSite } from "./support-work-items.js";

const channels = new Set(["whatsapp", "email"]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const enabled = value => value === true || value === 1 || value === "1";
const failure = (code, message, status = 503) => Object.assign(new Error(message), { code, status });
const identifier = (value, maximum = 140) => typeof value === "string" && value.length > 0 &&
  value.length <= maximum && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const erpUserId = value => identifier(value) && value.toLowerCase() !== "guest";

function canonicalContact(channel, value) {
  if (typeof value !== "string" || value.length > 320 || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  if (channel === "email") {
    const address = value.trim().toLowerCase();
    // A single unquoted mailbox only: never pass lists, groups, comments or
    // address literals into the SMTP envelope / reverse-identity resolver.
    return /^[^<>,;:"\\()[\]\s@]+@[^<>,;:"\\()[\]\s@]+\.[^<>,;:"\\()[\]\s@]+$/u.test(address) ? address : null;
  }
  // Formatting may be removed; a missing country prefix is never inferred.
  if (!/^[+0-9 ().-]+$/u.test(value)) return null;
  let number = value.replace(/[ ().-]/gu, "");
  if (number.startsWith("00")) number = "+" + number.slice(2);
  if (!number.startsWith("+")) number = "+" + number;
  return /^\+[1-9][0-9]{5,14}$/u.test(number) ? number.slice(1) : null;
}

/**
 * Resolve a current ERP contact within a trusted, complete Staff directory.
 * listEligibleStaff must verify enrollment/roles and return only eligible Staff.
 * readUser must read the named site's User projection (name/enabled/mobile_no/email).
 * Neither callback may obtain eligibility or contact data from browser claims.
 *
 * Each resolve reads again: there is no directory/contact cache. Callers must
 * compare the result with their immutable prepared recipient before dispatch.
 */
export function createSupportErpNotificationContacts({
  erpSite: configuredSite, accountIds, listEligibleStaff, readUser,
} = {}) {
  let erpSite;
  try { erpSite = normalizeErpSite(configuredSite); } catch { /* Fail with the scoped configuration error below. */ }
  if (!erpSite || erpSite !== configuredSite || !erpSite.startsWith("https://") ||
      !record(accountIds) || Object.keys(accountIds).length === 0 ||
      Object.keys(accountIds).some(channel => !channels.has(channel) || !identifier(accountIds[channel], 500)) ||
      typeof listEligibleStaff !== "function" || typeof readUser !== "function") {
    throw failure("SUPPORT_CONTACT_CONFIGURATION_INVALID", "An exact ERP site, account scope and trusted contact readers are required.");
  }
  const accounts = Object.freeze({ ...accountIds });
  const requestScope = Object.freeze({ application: "support", erpSite });

  async function resolve(scope) {
    if (!record(scope) || scope.application !== undefined && scope.application !== "support" ||
        scope.erpSite !== undefined && scope.erpSite !== erpSite ||
        !channels.has(scope.channel) || !Object.hasOwn(accounts, scope.channel) ||
        scope.accountId !== accounts[scope.channel] ||
        scope.erpUser !== undefined && !erpUserId(scope.erpUser) ||
        scope.erpUser === undefined && scope.senderId === undefined) {
      throw failure("SUPPORT_CONTACT_SCOPE_INVALID", "The ERP contact request is outside its configured account scope.", 403);
    }
    const { channel, accountId, erpUser } = scope;
    const sender = scope.senderId === undefined ? undefined : canonicalContact(channel, scope.senderId);
    if (sender === null) {
      throw failure("SUPPORT_CONTACT_SCOPE_INVALID", "The message contact is not a canonical address.", 403);
    }

    let directory;
    try { directory = await listEligibleStaff(requestScope); }
    catch { throw failure("SUPPORT_CONTACT_DIRECTORY_UNVERIFIED", "The complete current Staff directory could not be verified."); }
    if (!record(directory) || directory.application !== "support" || directory.erpSite !== erpSite ||
        directory.verified !== true || directory.complete !== true || !Array.isArray(directory.staff) ||
        directory.staff.length > 10000) {
      throw failure("SUPPORT_CONTACT_DIRECTORY_UNVERIFIED", "The complete current Staff directory could not be verified.");
    }
    const seen = new Set();
    const staff = directory.staff.map(row => {
      if (!record(row) || !erpUserId(row.erpUser) || seen.has(row.erpUser) || row.active !== true ||
          typeof row.isAdmin !== "boolean" || row.isAssignee !== true ||
          row.accountKind !== undefined && row.accountKind !== "Staff") {
        throw failure("SUPPORT_CONTACT_DIRECTORY_UNVERIFIED", "The verified Staff directory has conflicting membership.");
      }
      seen.add(row.erpUser);
      return Object.freeze({ erpUser: row.erpUser });
    });
    if (erpUser !== undefined && !seen.has(erpUser)) {
      throw failure("SUPPORT_CONTACT_INELIGIBLE", "The requested User is not an eligible Support Staff member.", 403);
    }

    // Bound reads even when the complete directory has hundreds of people.
    // Every worker settles before returning an error; no detached reads remain.
    const contacts = new Array(staff.length);
    let next = 0, readFailure = null;
    await Promise.all(Array.from({ length: Math.min(4, staff.length) }, async () => {
      while (!readFailure) {
        const index = next++;
        if (index >= staff.length) return;
        const member = staff[index];
        let doc;
        try { doc = await readUser(Object.freeze({ erpSite, erpUser: member.erpUser })); }
        catch {
          readFailure ||= failure("SUPPORT_CONTACT_IDENTITY_UNAVAILABLE", "A current native User identity could not be verified.");
          return;
        }
        if (!record(doc) || doc.name !== member.erpUser ||
            doc.erpSite !== undefined && doc.erpSite !== erpSite ||
            doc.doctype !== undefined && doc.doctype !== "User") {
          readFailure ||= failure("SUPPORT_CONTACT_IDENTITY_CHANGED", "The native User identity does not match its requested ERP scope.", 409);
          return;
        }
        const active = enabled(doc.enabled);
        contacts[index] = Object.freeze({ erpUser: member.erpUser, active,
          recipient: active ? canonicalContact(channel, channel === "whatsapp" ? doc.mobile_no : doc.email) : null });
      }
    }));
    if (readFailure) throw readFailure;

    let recipient = sender;
    if (erpUser !== undefined) {
      const target = contacts.find(row => row.erpUser === erpUser);
      if (!target.active) {
        throw failure("SUPPORT_CONTACT_DISABLED", "The requested ERP User is disabled.", 403);
      }
      if (!target.recipient) {
        throw failure("SUPPORT_CONTACT_INVALID", "The requested ERP User has no valid contact for this channel.", 422);
      }
      if (sender !== undefined && sender !== target.recipient) {
        throw failure("SUPPORT_CONTACT_SCOPE_INVALID", "The message contact no longer matches the requested ERP User.", 403);
      }
      recipient = target.recipient;
    }
    const matches = contacts.filter(row => row.active && row.recipient && row.recipient === recipient);
    if (matches.length > 1) {
      throw failure("SUPPORT_CONTACT_AMBIGUOUS", "The current contact belongs to multiple eligible ERP Users.", 409);
    }
    if (matches.length !== 1) {
      throw failure("SUPPORT_CONTACT_UNMAPPED", "The message contact has no current eligible ERP User mapping.", 403);
    }
    return Object.freeze({ verified: true, application: "support", erpSite, channel, accountId,
      erpUser: matches[0].erpUser, recipient, senderId: recipient });
  }

  return Object.freeze({ resolve });
}
