import { readFileSync } from "node:fs";
import { normalizeErpSite } from "./support-work-items.js";

const denyConfiguration = () => Object.assign(new Error("Support enrollment configuration could not be verified."), { status: 503 });
const flag = value => value === true || value === 1 || value === "1";

// This is the candidate's existing SQLite adapter, not an assertion about the live database.
// Reviewed operator configuration is never accepted from an HTTP request.
export function createSupportEnrollmentStore({ db, erpSite, manifestPath = "" }) {
  const site = normalizeErpSite(erpSite);
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_principal_enrollments (
      erp_site TEXT NOT NULL, erp_user TEXT NOT NULL, account_kind TEXT NOT NULL,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), source TEXT NOT NULL,
      review_id TEXT NOT NULL, PRIMARY KEY(erp_site,erp_user)
    );
    CREATE TABLE IF NOT EXISTS support_principal_audit (
      id INTEGER PRIMARY KEY, erp_site TEXT NOT NULL, erp_user TEXT NOT NULL,
      previous_json TEXT, current_json TEXT NOT NULL, actor TEXT NOT NULL,
      reason TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  const find = db.prepare("SELECT * FROM support_principal_enrollments WHERE erp_site=? AND erp_user=?");
  const put = db.prepare(`INSERT INTO support_principal_enrollments
    (erp_site,erp_user,account_kind,enabled,source,review_id) VALUES (?,?,?,?,?,?)
    ON CONFLICT(erp_site,erp_user) DO UPDATE SET account_kind=excluded.account_kind,
      enabled=excluded.enabled,source=excluded.source,review_id=excluded.review_id`);
  const audit = db.prepare(`INSERT INTO support_principal_audit
    (erp_site,erp_user,previous_json,current_json,actor,reason) VALUES (?,?,?,?,?,?)`);
  const persist = (user, next, actor, reason) => {
    const old = find.get(site, user);
    if (old && old.account_kind === next.accountKind && old.enabled === Number(next.enabled) &&
        old.source === next.source && old.review_id === next.reviewId) return;
    db.exec("BEGIN IMMEDIATE");
    try {
      put.run(site, user, next.accountKind, Number(next.enabled), next.source, next.reviewId);
      audit.run(site, user, old ? JSON.stringify(old) : null, JSON.stringify(next), actor, reason);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  const manifest = () => {
    if (!manifestPath) return null;
    try {
      const value = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (value.version !== 1 || normalizeErpSite(value.erpSite) !== site ||
          typeof value.reviewId !== "string" || !value.reviewId.trim() ||
          typeof value.reviewedBy !== "string" || !value.reviewedBy.trim() ||
          !Array.isArray(value.principals)) throw denyConfiguration();
      const entries = new Map();
      for (const entry of value.principals) {
        if (!entry || typeof entry.erpUser !== "string" || !entry.erpUser.trim() ||
            entry.erpUser !== entry.erpUser.trim() || entry.erpUser.toLowerCase() === "guest" ||
            /[\u0000-\u001f\u007f]/.test(entry.erpUser) || entries.has(entry.erpUser) ||
            !["Client", "Staff"].includes(entry.accountKind) || typeof entry.enabled !== "boolean") throw denyConfiguration();
        entries.set(entry.erpUser, entry);
      }
      return { ...value, entries };
    } catch { throw denyConfiguration(); }
  };
  return {
    get(erpUser, verifiedDocument) {
      if (typeof erpUser !== "string" || !erpUser.trim() || erpUser !== erpUser.trim() ||
          /[\u0000-\u001f\u007f]/.test(erpUser) || erpUser.toLowerCase() === "guest") {
        throw Object.assign(new Error("Support identity could not be verified."), { status: 403 });
      }
      const configuration = manifest();
      const explicit = configuration?.entries.get(erpUser);
      if (explicit) {
        persist(erpUser, { ...explicit, source: "review-manifest", reviewId: configuration.reviewId },
          configuration.reviewedBy, "Reviewed Support enrollment configuration");
        return { erpUser, accountKind: explicit.accountKind, enabled: explicit.enabled };
      }
      let existing = find.get(site, erpUser);
      if (existing?.source === "review-manifest") {
        // Removing a principal or its configuration revokes access, never resurrects a cached grant.
        persist(erpUser, { accountKind: existing.account_kind, enabled: false,
          source: "review-manifest", reviewId: configuration?.reviewId || "configuration-removed" },
          "configuration", "Principal no longer present in current reviewed configuration");
        return { erpUser, accountKind: existing.account_kind, enabled: false };
      }
      if (!existing && verifiedDocument?.name === erpUser && flag(verifiedDocument.enabled) &&
          flag(verifiedDocument.custom_support_admin) &&
          !String(verifiedDocument.custom_support_customer || "").trim() &&
          [undefined, null, "", "Staff"].includes(verifiedDocument.custom_support_account_kind)) {
        // Existing verified Support Admin is an explicit Staff enrollment, not a username heuristic.
        persist(erpUser, { accountKind: "Staff", enabled: true, source: "verified-erp-admin",
          reviewId: "verified-existing-admin" }, erpUser, "Preserve verified Admin membership as Staff");
        existing = find.get(site, erpUser);
      }
      return existing ? { erpUser, accountKind: existing.account_kind, enabled: existing.enabled === 1 } : undefined;
    },
  };
}

export function loadReviewedVisibilityManifest(path, erpSite) {
  if (!path) return null;
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (value.version !== 1 || normalizeErpSite(value.erpSite) !== normalizeErpSite(erpSite) ||
        typeof value.reviewId !== "string" || !value.reviewId.trim() ||
        typeof value.reviewedBy !== "string" || !value.reviewedBy.trim() ||
        !Array.isArray(value.records)) throw denyConfiguration();
    return value;
  } catch { throw Object.assign(new Error("Reviewed Client visibility configuration could not be verified."), { status: 503 }); }
}
