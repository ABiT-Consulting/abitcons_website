/**
 * Candidate persistence adapter for Support WorkItem authorization.
 * This module proves no claim about the production database engine.
 * Only trusted server/operator code may write mappings or reviewed allowlists.
 */
const ORIGINS = new Set(["CLIENT_TICKET", "INTERNAL", "LEGACY_REVIEWED", "ERP_IMPORT"]);
const COLUMNS = "erp_site, erp_task_id, origin, customer_visible, originating_support_ticket, revision, created_at, updated_at";
let transactionId = 0;

function failure(message, status = 422) {
  const error = new Error(message);
  error.status = status;
  return error;
}
function identifier(value, label) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() ||
      value.length > 140 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw failure(`Invalid ${label}.`);
  }
  return value;
}
export function normalizeErpSite(value) {
  let url;
  try { url = new URL(value); } catch { throw failure("Invalid ERP site."); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || /%2f|%5c/i.test(url.pathname)) {
    throw failure("Invalid ERP site.");
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}
function fromRow(row) {
  if (!row) return null;
  return Object.freeze({
    erpSite: row.erp_site,
    erpTaskId: row.erp_task_id,
    origin: row.origin,
    customerVisible: row.customer_visible === 1,
    originatingSupportTicket: row.originating_support_ticket,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}
function mappingPayload(record) {
  return {
    erpSite: record.erpSite,
    erpTaskId: record.erpTaskId,
    origin: record.origin,
    customerVisible: record.customerVisible,
    originatingSupportTicket: record.originatingSupportTicket,
  };
}
function equalPayload(left, right) {
  return Boolean(left && right) &&
    JSON.stringify(mappingPayload(left)) === JSON.stringify(mappingPayload(right));
}
function validatedRecord(input, erpSite) {
  if (!input || typeof input !== "object") throw failure("WorkItem mapping is required.");
  if (input.erpSite !== undefined && normalizeErpSite(input.erpSite) !== erpSite) {
    throw failure("WorkItem belongs to a different ERP site.");
  }
  const erpTaskId = identifier(input.erpTaskId, "ERP Task ID");
  const origin = input.origin ?? "ERP_IMPORT";
  if (!ORIGINS.has(origin)) throw failure("Invalid WorkItem origin.");
  const customerVisible = input.customerVisible ?? false;
  if (typeof customerVisible !== "boolean") throw failure("Visibility must be explicit boolean.");
  const originatingSupportTicket = input.originatingSupportTicket == null
    ? null : identifier(input.originatingSupportTicket, "originating SupportTicket ID");
  if (origin === "INTERNAL" && (customerVisible || originatingSupportTicket !== null)) {
    throw failure("Internal work cannot be client-visible or originate from a SupportTicket.");
  }
  if (origin === "ERP_IMPORT" && (customerVisible || originatingSupportTicket !== null)) {
    throw failure("Unreviewed ERP imports must remain private without an originating SupportTicket.");
  }
  return { erpSite, erpTaskId, origin, customerVisible, originatingSupportTicket };
}
function auditContext({ actor, reason } = {}) {
  identifier(actor, "audit actor");
  if (typeof reason !== "string" || !reason.trim() || reason.length > 1000) {
    throw failure("An audit reason is required.");
  }
  return { actor, reason: reason.trim() };
}
function atomic(db, action) {
  const savepoint = "support_work_item_" + (++transactionId);
  db.exec("SAVEPOINT " + savepoint);
  try {
    const result = action();
    db.exec("RELEASE SAVEPOINT " + savepoint);
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT " + savepoint);
    db.exec("RELEASE SAVEPOINT " + savepoint);
    throw error;
  }
}

/** Unknown, corrupt and wrong-site mappings never confer Client visibility. */
export function classifyTask(record) {
  let known = false;
  try {
    known = Boolean(record && ORIGINS.has(record.origin) &&
      identifier(record.erpTaskId, "ERP Task ID") &&
      normalizeErpSite(record.erpSite) === record.erpSite &&
      Number.isInteger(record.revision) && record.revision > 0);
  } catch { /* Fail private. */ }
  const customerVisible = known && record.customerVisible === true &&
    ["CLIENT_TICKET", "LEGACY_REVIEWED"].includes(record.origin);
  return Object.freeze({
    known,
    origin: known ? record.origin : "ERP_IMPORT",
    customerVisible,
  });
}
export function canClientAccessTask(record, { erpSite, customer, projectCustomer } = {}) {
  if (!classifyTask(record).customerVisible ||
      typeof customer !== "string" || !customer.trim() ||
      typeof projectCustomer !== "string" || customer !== projectCustomer) return false;
  if (erpSite !== undefined) {
    try { if (normalizeErpSite(erpSite) !== record.erpSite) return false; }
    catch { return false; }
  }
  return true;
}
export function assertClientTaskAccess(record, scope) {
  if (!canClientAccessTask(record, scope)) throw failure("Task not found.", 404);
  return record;
}
export function canEmitClientIntakeAlert(record) {
  return classifyTask(record).customerVisible && record.origin === "CLIENT_TICKET";
}

export function createWorkItemRegistry({ db, erpSite: configuredSite }) {
  const erpSite = normalizeErpSite(configuredSite);
  atomic(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS support_work_item_schema (
        singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
        version INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO support_work_item_schema(singleton, version) VALUES(1, 1);
    `);
    if (db.prepare("SELECT version FROM support_work_item_schema WHERE singleton=1").get()?.version !== 1) {
      throw failure("Unsupported WorkItem schema version; reviewed migration required.", 503);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS support_work_items (
        erp_site TEXT NOT NULL,
        erp_task_id TEXT NOT NULL,
        origin TEXT NOT NULL CHECK(origin IN ('CLIENT_TICKET','INTERNAL','LEGACY_REVIEWED','ERP_IMPORT')),
        customer_visible INTEGER NOT NULL CHECK(customer_visible IN (0,1)),
        originating_support_ticket TEXT,
        revision INTEGER NOT NULL CHECK(revision > 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(erp_site, erp_task_id),
        CHECK(origin NOT IN ('INTERNAL','ERP_IMPORT') OR
          (customer_visible=0 AND originating_support_ticket IS NULL))
      );
      CREATE TABLE IF NOT EXISTS support_work_item_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        erp_site TEXT NOT NULL,
        erp_task_id TEXT NOT NULL,
        event TEXT NOT NULL,
        actor TEXT NOT NULL,
        reason TEXT NOT NULL,
        before_json TEXT,
        after_json TEXT NOT NULL,
        review_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_support_work_item_audit_identity
        ON support_work_item_audit(erp_site, erp_task_id, id);
      CREATE TABLE IF NOT EXISTS support_work_item_reviews (
        erp_site TEXT NOT NULL,
        review_id TEXT NOT NULL,
        records_json TEXT NOT NULL,
        reviewed_by TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('ACTIVE','ROLLED_BACK')),
        created_at TEXT NOT NULL,
        rolled_back_at TEXT,
        rollback_by TEXT,
        PRIMARY KEY(erp_site, review_id)
      );
      CREATE TABLE IF NOT EXISTS support_work_item_review_members (
        erp_site TEXT NOT NULL,
        review_id TEXT NOT NULL,
        erp_task_id TEXT NOT NULL,
        before_json TEXT,
        after_json TEXT NOT NULL,
        PRIMARY KEY(erp_site, review_id, erp_task_id)
      );
    `);
  });
  const selectOne = db.prepare(`SELECT ${COLUMNS} FROM support_work_items WHERE erp_site=? AND erp_task_id=?`);
  const get = (taskId) => fromRow(selectOne.get(erpSite, identifier(taskId, "ERP Task ID")));
  const getMany = (taskIds) => {
    if (!Array.isArray(taskIds)) throw failure("ERP Task IDs must be an array.");
    const ids = [...new Set(taskIds.map(id => identifier(id, "ERP Task ID")))];
    const result = new Map();
    for (let offset = 0; offset < ids.length; offset += 400) {
      const batch = ids.slice(offset, offset + 400);
      const statement = db.prepare(`SELECT ${COLUMNS} FROM support_work_items WHERE erp_site=? AND erp_task_id IN (${batch.map(() => "?").join(",")})`);
      for (const row of statement.all(erpSite, ...batch)) result.set(row.erp_task_id, fromRow(row));
    }
    return result;
  };
  const write = (payload, before, context, event, reviewId = null) => {
    const now = new Date().toISOString();
    const revision = (before?.revision || 0) + 1;
    db.prepare(`
      INSERT INTO support_work_items
        (erp_site,erp_task_id,origin,customer_visible,originating_support_ticket,revision,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(erp_site,erp_task_id) DO UPDATE SET
        origin=excluded.origin, customer_visible=excluded.customer_visible,
        originating_support_ticket=excluded.originating_support_ticket,
        revision=excluded.revision, updated_at=excluded.updated_at
    `).run(erpSite, payload.erpTaskId, payload.origin, payload.customerVisible ? 1 : 0,
      payload.originatingSupportTicket, revision, before?.createdAt || now, now);
    const after = get(payload.erpTaskId);
    db.prepare(`
      INSERT INTO support_work_item_audit
        (erp_site,erp_task_id,event,actor,reason,before_json,after_json,review_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)
    `).run(erpSite, payload.erpTaskId, event, context.actor, context.reason,
      before ? JSON.stringify(before) : null, JSON.stringify(after), reviewId, now);
    return after;
  };
  const record = (input, options = {}) => {
    const payload = validatedRecord(input, erpSite);
    const context = auditContext(options);
    return atomic(db, () => {
      const before = get(payload.erpTaskId);
      if (!before && payload.origin === "LEGACY_REVIEWED") {
        throw failure("New legacy visibility requires a reviewed allowlist.", 409);
      }
      if (options.expectedRevision !== undefined && options.expectedRevision !== (before?.revision || 0)) {
        throw failure("WorkItem changed; review the current mapping.", 409);
      }
      if (before && before.origin !== payload.origin) {
        throw failure("WorkItem origin is immutable outside reviewed reconciliation.", 409);
      }
      if (before && before.originatingSupportTicket !== payload.originatingSupportTicket) {
        throw failure("Originating SupportTicket identity cannot be replaced.", 409);
      }
      if (equalPayload(before, payload)) return before;
      return write(payload, before, context, "MAPPING_RECORDED");
    });
  };
  const reviewById = (reviewId) => db.prepare(
    "SELECT * FROM support_work_item_reviews WHERE erp_site=? AND review_id=?"
  ).get(erpSite, reviewId);
  const reviewMembers = (reviewId) => db.prepare(
    "SELECT * FROM support_work_item_review_members WHERE erp_site=? AND review_id=? ORDER BY erp_task_id"
  ).all(erpSite, reviewId);
  const importReviewedLegacy = (records, { reviewId, reviewedBy } = {}) => {
    identifier(reviewId, "review ID");
    identifier(reviewedBy, "reviewer");
    if (!Array.isArray(records) || !records.length) throw failure("A non-empty reviewed legacy allowlist is required.");
    const seen = new Set();
    const payloads = records.map(input => {
      if (!input || typeof input !== "object" ||
          (input.origin !== undefined && input.origin !== "LEGACY_REVIEWED") ||
          (input.customerVisible !== undefined && input.customerVisible !== true) ||
          input.originatingSupportTicket != null) {
        throw failure("Reviewed legacy entries must be explicitly client-visible legacy ERP tasks.");
      }
      const payload = validatedRecord({ ...input, origin: "LEGACY_REVIEWED", customerVisible: true }, erpSite);
      if (seen.has(payload.erpTaskId)) throw failure("Duplicate ERP Task ID in reviewed allowlist.", 409);
      seen.add(payload.erpTaskId);
      return payload;
    }).sort((a, b) => a.erpTaskId < b.erpTaskId ? -1 : a.erpTaskId > b.erpTaskId ? 1 : 0);
    const canonicalRecords = JSON.stringify(payloads);
    return atomic(db, () => {
      const priorReview = reviewById(reviewId);
      if (priorReview) {
        if (priorReview.records_json !== canonicalRecords || priorReview.reviewed_by !== reviewedBy ||
            priorReview.status !== "ACTIVE") {
          throw failure("Review ID was already used; review a new immutable allowlist.", 409);
        }
        return { reviewId, status: "ACTIVE", replayed: true, count: payloads.length };
      }
      // Validate every conflict before adding a review or any visible mapping.
      const previous = payloads.map(payload => {
        const before = get(payload.erpTaskId);
        if (before && !["ERP_IMPORT", "LEGACY_REVIEWED"].includes(before.origin)) {
          throw failure("Reviewed allowlist conflicts with an existing WorkItem origin.", 409);
        }
        if (before?.origin === "LEGACY_REVIEWED" && !equalPayload(before, payload)) {
          throw failure("Reviewed allowlist conflicts with an existing visibility decision.", 409);
        }
        return before;
      });
      db.prepare(`
        INSERT INTO support_work_item_reviews
          (erp_site,review_id,records_json,reviewed_by,status,created_at)
        VALUES(?,?,?,?,'ACTIVE',?)
      `).run(erpSite, reviewId, canonicalRecords, reviewedBy, new Date().toISOString());
      let changed = 0;
      payloads.forEach((payload, index) => {
        const before = previous[index];
        const after = equalPayload(before, payload) ? before : write(
          payload, before, { actor: reviewedBy, reason: "Reviewed legacy Client baseline" }, "LEGACY_REVIEWED", reviewId
        );
        if (after !== before) changed++;
        db.prepare(`
          INSERT INTO support_work_item_review_members
            (erp_site,review_id,erp_task_id,before_json,after_json) VALUES(?,?,?,?,?)
        `).run(erpSite, reviewId, payload.erpTaskId, before ? JSON.stringify(before) : null, JSON.stringify(after));
      });
      return { reviewId, status: "ACTIVE", replayed: false, count: payloads.length, changed };
    });
  };
  const rollbackReview = (reviewId, { reviewedBy, reason } = {}) => {
    identifier(reviewId, "review ID");
    const context = auditContext({ actor: reviewedBy, reason });
    return atomic(db, () => {
      const review = reviewById(reviewId);
      if (!review) throw failure("Review not found.", 404);
      if (review.status === "ROLLED_BACK") return { reviewId, status: "ROLLED_BACK", replayed: true, changed: 0 };
      const changedMembers = reviewMembers(reviewId).map(row => ({
        taskId: row.erp_task_id,
        before: row.before_json ? JSON.parse(row.before_json) : null,
        after: JSON.parse(row.after_json),
      })).filter(member => !equalPayload(member.before, member.after));
      for (const member of changedMembers) {
        const current = get(member.taskId);
        if (!current || current.revision !== member.after.revision || !equalPayload(current, member.after)) {
          throw failure("WorkItem changed after review; reconcile it before rollback.", 409);
        }
      }
      for (const member of changedMembers) {
        const current = get(member.taskId);
        // Retain the canonical ERP identity and every audit event on rollback.
        const payload = member.before ? mappingPayload(member.before) : {
          erpSite, erpTaskId: member.taskId, origin: "ERP_IMPORT",
          customerVisible: false, originatingSupportTicket: null,
        };
        write(payload, current, context, "REVIEW_ROLLBACK", reviewId);
      }
      db.prepare(`
        UPDATE support_work_item_reviews SET status='ROLLED_BACK',rolled_back_at=?,rollback_by=?
        WHERE erp_site=? AND review_id=?
      `).run(new Date().toISOString(), reviewedBy, erpSite, reviewId);
      return { reviewId, status: "ROLLED_BACK", replayed: false, changed: changedMembers.length };
    });
  };
  const audit = (taskId) => db.prepare(
    "SELECT id,event,actor,reason,before_json,after_json,review_id,created_at FROM support_work_item_audit WHERE erp_site=? AND erp_task_id=? ORDER BY id"
  ).all(erpSite, identifier(taskId, "ERP Task ID")).map(row => ({
    id: row.id, event: row.event, actor: row.actor, reason: row.reason,
    before: row.before_json ? JSON.parse(row.before_json) : null,
    after: JSON.parse(row.after_json), reviewId: row.review_id, createdAt: row.created_at,
  }));
  return Object.freeze({ erpSite, schemaVersion: 1, get, getMany, record, importReviewedLegacy, rollbackReview, audit });
}
