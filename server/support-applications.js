import { randomUUID } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";

export const APPLICATION_CATEGORIES = Object.freeze([
  "WEB", "WINDOWS_EXE", "ANDROID_APK", "MACOS", "IOS", "PWA", "INTEGRATION", "OTHER",
]);
export const UNCLASSIFIED_APPLICATION_ID = "system:unclassified";
const ORIGINS = new Set(["CLIENT_TICKET", "INTERNAL", "LEGACY_REVIEWED", "ERP_IMPORT"]);
const STATES = new Set(["ACTIVE", "ARCHIVED"]);
let transactionCounter = 0;
const error = (message, status = 422) => Object.assign(new Error(message), { status });
const canonical = (value, label, max = 140) => {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) throw error("Invalid " + label + ".");
  return value;
};
const context = ({ actor, reason } = {}) => ({
  actor: canonical(actor, "audit actor"),
  reason: canonical(reason, "audit reason", 1000),
});
const revision = value => {
  if (!Number.isInteger(value) || value < 1) throw error("A current expected revision is required.");
  return value;
};
const projectIds = value => {
  if (!Array.isArray(value) || value.length < 1 || value.length > 200) {
    throw error("An application requires between 1 and 200 project mappings.");
  }
  const result = value.map(id => canonical(id, "ERP Project ID"));
  if (new Set(result).size !== result.length) throw error("Duplicate project mapping.", 409);
  return result.sort();
};
function transaction(db, action) {
  const savepoint = "support_application_" + (++transactionCounter);
  db.exec("SAVEPOINT " + savepoint);
  try {
    const result = action();
    db.exec("RELEASE SAVEPOINT " + savepoint);
    return result;
  } catch (failure) {
    db.exec("ROLLBACK TO SAVEPOINT " + savepoint);
    db.exec("RELEASE SAVEPOINT " + savepoint);
    throw failure;
  }
}
const assertKeys = (input, allowed) => {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !allowed.includes(key))) throw error("Unsupported application fields.");
};
function mutableFields(value) {
  return {
    name: canonical(value.name, "application name", 180),
    category: APPLICATION_CATEGORIES.includes(value.category) ? value.category
      : (() => { throw error("Invalid application category."); })(),
    owner: canonical(value.owner, "application owner"),
    state: STATES.has(value.state) ? value.state
      : (() => { throw error("Invalid application state."); })(),
    projectIds: projectIds(value.projectIds),
  };
}
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/**
 * DEV candidate SQLite adapter. The service supplies freshly authorized actors
 * and verifies native ERP Company, User and Project records before any write.
 */
export function createApplicationRegistry({ db, erpSite: configuredSite }) {
  const erpSite = normalizeErpSite(configuredSite);
  transaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS support_application_schema (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO support_application_schema(singleton,version) VALUES(1,1);
    `);
    if (db.prepare("SELECT version FROM support_application_schema WHERE singleton=1").get()?.version !== 1) {
      throw error("Unsupported application schema version; reviewed migration required.", 503);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS support_applications (
        erp_site TEXT NOT NULL, app_id TEXT NOT NULL, code TEXT NOT NULL,
        name TEXT NOT NULL, category TEXT NOT NULL CHECK(category IN
          ('WEB','WINDOWS_EXE','ANDROID_APK','MACOS','IOS','PWA','INTEGRATION','OTHER')),
        owner TEXT NOT NULL, erp_company TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('ACTIVE','ARCHIVED')),
        is_system INTEGER NOT NULL CHECK(is_system IN (0,1)),
        revision INTEGER NOT NULL CHECK(revision>0),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(erp_site,app_id), UNIQUE(erp_site,code),
        CHECK(is_system=0 OR (app_id='system:unclassified' AND code='UNCLASSIFIED'
          AND name='Unclassified' AND category='OTHER' AND owner='system'
          AND erp_company='' AND state='ACTIVE' AND revision=1))
      );
      CREATE TABLE IF NOT EXISTS support_application_projects (
        erp_site TEXT NOT NULL, app_id TEXT NOT NULL, project_id TEXT NOT NULL,
        PRIMARY KEY(erp_site,app_id,project_id)
      );
      CREATE INDEX IF NOT EXISTS idx_support_application_project_lookup
        ON support_application_projects(erp_site,project_id,app_id);
      CREATE TABLE IF NOT EXISTS support_work_item_applications (
        erp_site TEXT NOT NULL, erp_task_id TEXT NOT NULL,
        origin TEXT NOT NULL CHECK(origin IN ('CLIENT_TICKET','INTERNAL','LEGACY_REVIEWED','ERP_IMPORT')),
        erp_company TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision>0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(erp_site,erp_task_id),
        CHECK(origin!='INTERNAL' OR app_id!='system:unclassified')
      );
      CREATE TABLE IF NOT EXISTS support_application_time_snapshots (
        erp_site TEXT NOT NULL, entry_id TEXT NOT NULL, erp_task_id TEXT NOT NULL,
        app_id TEXT NOT NULL, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(erp_site,entry_id)
      );
      CREATE TABLE IF NOT EXISTS support_application_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, erp_site TEXT NOT NULL,
        app_id TEXT, erp_task_id TEXT, entry_id TEXT, event TEXT NOT NULL,
        actor TEXT NOT NULL, reason TEXT NOT NULL, before_json TEXT,
        after_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_support_application_audit_app
        ON support_application_audit(erp_site,app_id,id);
      CREATE INDEX IF NOT EXISTS idx_support_application_audit_task
        ON support_application_audit(erp_site,erp_task_id,id);
      CREATE TRIGGER IF NOT EXISTS support_system_application_no_update
        BEFORE UPDATE ON support_applications WHEN OLD.is_system=1
        BEGIN SELECT RAISE(ABORT,'System application is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS support_system_application_no_delete
        BEFORE DELETE ON support_applications WHEN OLD.is_system=1
        BEGIN SELECT RAISE(ABORT,'System application is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS support_application_identity_immutable
        BEFORE UPDATE ON support_applications
        WHEN OLD.erp_site!=NEW.erp_site OR OLD.app_id!=NEW.app_id OR
          OLD.code!=NEW.code OR OLD.erp_company!=NEW.erp_company
        BEGIN SELECT RAISE(ABORT,'Application identity is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS support_primary_scope_immutable
        BEFORE UPDATE ON support_work_item_applications
        WHEN OLD.erp_site!=NEW.erp_site OR OLD.erp_task_id!=NEW.erp_task_id OR
          OLD.origin!=NEW.origin OR OLD.erp_company!=NEW.erp_company OR OLD.project_id!=NEW.project_id
        BEGIN SELECT RAISE(ABORT,'WorkItem application scope is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS support_application_snapshot_no_update
        BEFORE UPDATE ON support_application_time_snapshots
        BEGIN SELECT RAISE(ABORT,'Historical application snapshot is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS support_application_snapshot_no_delete
        BEFORE DELETE ON support_application_time_snapshots
        BEGIN SELECT RAISE(ABORT,'Historical application snapshot is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS support_application_snapshot_no_replace
        BEFORE INSERT ON support_application_time_snapshots
        WHEN EXISTS(SELECT 1 FROM support_application_time_snapshots
          WHERE erp_site=NEW.erp_site AND entry_id=NEW.entry_id)
        BEGIN SELECT RAISE(ABORT,'Historical application snapshot identity already exists'); END;
    `);
    const now = new Date().toISOString();
    db.prepare(`INSERT OR IGNORE INTO support_applications
      (erp_site,app_id,code,name,category,owner,erp_company,state,is_system,revision,created_at,updated_at)
      VALUES(?,?,'UNCLASSIFIED','Unclassified','OTHER','system','','ACTIVE',1,1,?,?)`
    ).run(erpSite, UNCLASSIFIED_APPLICATION_ID, now, now);
    const reserved = db.prepare("SELECT app_id,is_system FROM support_applications WHERE erp_site=? AND code='UNCLASSIFIED'").get(erpSite);
    if (!reserved || reserved.app_id !== UNCLASSIFIED_APPLICATION_ID || reserved.is_system !== 1) {
      throw error("Reserved Unclassified application could not be verified.", 503);
    }
  });

  const mapApplication = (row, projects) => row ? Object.freeze({
    erpSite: row.erp_site, id: row.app_id, code: row.code, name: row.name,
    category: row.category, owner: row.owner, company: row.erp_company, state: row.state,
    projectIds: Object.freeze(projects), isSystem: row.is_system === 1,
    revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at,
  }) : null;
  const getApplication = id => {
    canonical(id, "application ID");
    const row = db.prepare("SELECT * FROM support_applications WHERE erp_site=? AND app_id=?").get(erpSite, id);
    const projects = row ? db.prepare(
      "SELECT project_id FROM support_application_projects WHERE erp_site=? AND app_id=? ORDER BY project_id"
    ).all(erpSite, id).map(row => row.project_id) : [];
    return mapApplication(row, projects);
  };
  const listApplications = ({ includeArchived = false, includeSystem = false, company, projectId } = {}) => {
    if (company !== undefined) canonical(company, "ERP Company");
    if (projectId !== undefined) canonical(projectId, "ERP Project ID");
    const rows = db.prepare("SELECT * FROM support_applications WHERE erp_site=? ORDER BY code,app_id").all(erpSite);
    const mappings = new Map();
    for (const row of db.prepare(
      "SELECT app_id,project_id FROM support_application_projects WHERE erp_site=? ORDER BY project_id"
    ).all(erpSite)) {
      if (!mappings.has(row.app_id)) mappings.set(row.app_id, []);
      mappings.get(row.app_id).push(row.project_id);
    }
    return rows.filter(row => (includeArchived || row.state === "ACTIVE") && (includeSystem || row.is_system === 0) &&
      (company === undefined || row.erp_company === company) &&
      (projectId === undefined || (mappings.get(row.app_id) || []).includes(projectId)))
      .map(row => mapApplication(row, mappings.get(row.app_id) || []));
  };
  const writeAudit = ({ applicationId = null, erpTaskId = null, entryId = null, event, actor, reason, before = null, after }) => {
    db.prepare(`INSERT INTO support_application_audit
      (erp_site,app_id,erp_task_id,entry_id,event,actor,reason,before_json,after_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(erpSite, applicationId, erpTaskId, entryId, event, actor, reason,
      before ? JSON.stringify(before) : null, JSON.stringify(after), new Date().toISOString());
  };
  const replaceProjects = (id, projects) => {
    db.prepare("DELETE FROM support_application_projects WHERE erp_site=? AND app_id=?").run(erpSite, id);
    const insert = db.prepare("INSERT INTO support_application_projects(erp_site,app_id,project_id) VALUES(?,?,?)");
    for (const project of projects) insert.run(erpSite, id, project);
  };
  const createApplication = (input, options) => {
    assertKeys(input, ["id", "code", "name", "category", "owner", "company", "projectIds", "state"]);
    const audit = context(options);
    const id = input.id === undefined ? randomUUID() : canonical(input.id, "application ID");
    const code = canonical(input.code, "application code", 64).toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(code)) throw error("Invalid application code.");
    if (id === UNCLASSIFIED_APPLICATION_ID || code === "UNCLASSIFIED") throw error("Unclassified is reserved.", 409);
    const company = canonical(input.company, "ERP Company");
    const fields = mutableFields({ ...input, state: input.state ?? "ACTIVE" });
    return transaction(db, () => {
      if (getApplication(id) || db.prepare("SELECT 1 FROM support_applications WHERE erp_site=? AND code=?").get(erpSite, code)) {
        throw error("Application identity or code already exists.", 409);
      }
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO support_applications
        (erp_site,app_id,code,name,category,owner,erp_company,state,is_system,revision,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,0,1,?,?)`).run(erpSite, id, code, fields.name, fields.category, fields.owner,
        company, fields.state, now, now);
      replaceProjects(id, fields.projectIds);
      const after = getApplication(id);
      writeAudit({ applicationId: id, event: "APPLICATION_CREATED", ...audit, after });
      return after;
    });
  };
  const updateApplication = (id, patch, options) => {
    canonical(id, "application ID");
    assertKeys(patch, ["name", "category", "owner", "state", "projectIds"]);
    const audit = context(options);
    const expected = revision(options?.expectedRevision);
    return transaction(db, () => {
      const before = getApplication(id);
      if (!before) throw error("Application not found.", 404);
      if (before.isSystem) throw error("System application is read-only.", 403);
      if (before.revision !== expected) throw error("Application changed; refresh before editing.", 409);
      const fields = mutableFields({ ...before, ...patch });
      if (same(mutableFields(before), fields)) return before;
      db.prepare(`UPDATE support_applications SET name=?,category=?,owner=?,state=?,revision=?,updated_at=?
        WHERE erp_site=? AND app_id=?`).run(fields.name, fields.category, fields.owner, fields.state,
        before.revision + 1, new Date().toISOString(), erpSite, id);
      replaceProjects(id, fields.projectIds);
      const after = getApplication(id);
      writeAudit({ applicationId: id, event: "APPLICATION_UPDATED", ...audit, before, after });
      return after;
    });
  };
  const getPrimary = erpTaskId => {
    canonical(erpTaskId, "ERP Task ID");
    const row = db.prepare("SELECT * FROM support_work_item_applications WHERE erp_site=? AND erp_task_id=?").get(erpSite, erpTaskId);
    return row ? Object.freeze({
      erpSite: row.erp_site, erpTaskId: row.erp_task_id, origin: row.origin,
      company: row.erp_company, projectId: row.project_id, applicationId: row.app_id,
      revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at,
    }) : null;
  };
  const eligible = (application, scope) => Boolean(application && application.state === "ACTIVE" &&
    (application.isSystem ? scope.origin !== "INTERNAL"
      : application.company === scope.company && application.projectIds.includes(scope.projectId)));
  const assignPrimary = (input, options) => {
    assertKeys(input, ["erpTaskId", "origin", "company", "projectId", "applicationId"]);
    const scope = {
      erpTaskId: canonical(input.erpTaskId, "ERP Task ID"),
      origin: ORIGINS.has(input.origin) ? input.origin : (() => { throw error("Invalid WorkItem origin."); })(),
      company: canonical(input.company, "ERP Company"),
      projectId: canonical(input.projectId, "ERP Project ID"),
    };
    const audit = context(options);
    const expected = options?.expectedRevision;
    if (expected !== undefined && (!Number.isInteger(expected) || expected < 0)) {
      throw error("A non-negative expected primary revision is required.");
    }
    if (input.applicationId !== undefined) canonical(input.applicationId, "application ID");
    if (scope.origin === "INTERNAL" && (!input.applicationId || input.applicationId === UNCLASSIFIED_APPLICATION_ID)) {
      throw error("Internal work requires an explicit active application.");
    }
    return transaction(db, () => {
      const before = getPrimary(scope.erpTaskId);
      if (before && (before.origin !== scope.origin || before.company !== scope.company || before.projectId !== scope.projectId)) {
        throw error("WorkItem application scope cannot be changed.", 409);
      }
      const candidates = input.applicationId === undefined ? listApplications({
        company: scope.company, projectId: scope.projectId,
      }) : [];
      const applicationId = input.applicationId ?? (candidates.length === 1 ? candidates[0].id : UNCLASSIFIED_APPLICATION_ID);
      const application = getApplication(applicationId);
      if (!eligible(application, scope)) throw error("Application is not active for this WorkItem scope.", 409);
      if (before && before.applicationId === applicationId) {
        if (expected !== undefined && expected !== before.revision) {
          throw error("Primary application changed; refresh before editing.", 409);
        }
        return before;
      }
      if (before && expected === undefined) throw error("A current expected revision is required.");
      if (before && expected !== before.revision) {
        throw error("Primary application changed; refresh before editing.", 409);
      }
      if (!before && expected !== undefined && expected !== 0) {
        throw error("Primary application changed; refresh before editing.", 409);
      }
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO support_work_item_applications
        (erp_site,erp_task_id,origin,erp_company,project_id,app_id,revision,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(erp_site,erp_task_id) DO UPDATE SET
          app_id=excluded.app_id,revision=excluded.revision,updated_at=excluded.updated_at`).run(
        erpSite, scope.erpTaskId, scope.origin, scope.company, scope.projectId, applicationId,
        (before?.revision || 0) + 1, before?.createdAt || now, now);
      const after = getPrimary(scope.erpTaskId);
      writeAudit({ applicationId, erpTaskId: scope.erpTaskId, event: "PRIMARY_APPLICATION_ASSIGNED", ...audit, before, after });
      return after;
    });
  };
  const timeScope = input => {
    assertKeys(input, ["erpTaskId", "origin", "company", "projectId"]);
    return { erpTaskId: canonical(input.erpTaskId, "ERP Task ID"),
      origin: ORIGINS.has(input.origin) ? input.origin : (() => { throw error("Invalid WorkItem origin."); })(),
      company: canonical(input.company, "ERP Company"), projectId: canonical(input.projectId, "ERP Project ID") };
  };
  // Read-only selection: a sole eligible application can be shown before first
  // time recording. Existing mappings always take precedence, including errors.
  const resolveTimeApplication = input => {
    const scope = timeScope(input), before = getPrimary(scope.erpTaskId);
    if (before) {
      if (before.erpSite !== erpSite || before.origin !== scope.origin ||
          before.company !== scope.company || before.projectId !== scope.projectId) return null;
      const application = getApplication(before.applicationId);
      return application && !application.isSystem && eligible(application, scope) ? before : null;
    }
    const choices = listApplications({ company: scope.company, projectId: scope.projectId })
      .filter(application => !application.isSystem && eligible(application, scope));
    if (choices.length !== 1) return null;
    return Object.freeze({ erpSite, ...scope, applicationId: choices[0].id,
      revision: 0, selection: "SOLE_ELIGIBLE_DEFAULT" });
  };
  // Only a freshly authorized explicit time action calls this helper. No GET
  // writes, arbitrary application choice or historical attribution rewrite.
  const ensureTimeApplication = (input, options) => {
    const scope = timeScope(input), auditContext = context(options);
    const expectedApplicationId = canonical(options?.expectedApplicationId, "expected application ID");
    return transaction(db, () => {
      const selected = resolveTimeApplication(scope);
      if (!selected || selected.applicationId !== expectedApplicationId)
        throw error("The Task application changed or needs an explicit Admin selection.", 409);
      const existing = getPrimary(scope.erpTaskId);
      if (existing) return existing;
      return assignPrimary({ ...scope, applicationId: selected.applicationId },
        { ...auditContext, expectedRevision: 0 });
    });
  };
  const getTimeSnapshot = entryId => {
    canonical(entryId, "time entry ID");
    const row = db.prepare("SELECT snapshot_json FROM support_application_time_snapshots WHERE erp_site=? AND entry_id=?").get(erpSite, entryId);
    return row ? Object.freeze(JSON.parse(row.snapshot_json)) : null;
  };
  const snapshotTime = (input, options) => {
    assertKeys(input, ["entryId", "erpTaskId", "expectedPrimaryRevision"]);
    const entryId = canonical(input.entryId, "time entry ID");
    const erpTaskId = canonical(input.erpTaskId, "ERP Task ID");
    const audit = context(options);
    if (input.expectedPrimaryRevision !== undefined) revision(input.expectedPrimaryRevision);
    return transaction(db, () => {
      const existing = getTimeSnapshot(entryId);
      if (existing) {
        if (existing.erpTaskId !== erpTaskId || (input.expectedPrimaryRevision !== undefined &&
            existing.primaryRevision !== input.expectedPrimaryRevision)) {
          throw error("Time entry already has a different immutable application attribution.", 409);
        }
        return existing;
      }
      const primary = getPrimary(erpTaskId);
      if (!primary) throw error("WorkItem requires an application attribution before recording time.", 409);
      if (input.expectedPrimaryRevision !== undefined && primary.revision !== input.expectedPrimaryRevision) {
        throw error("Primary application changed before time attribution.", 409);
      }
      const application = getApplication(primary.applicationId);
      if (!eligible(application, primary)) throw error("Application mapping is no longer eligible for new time.", 409);
      const now = new Date().toISOString();
      const snapshot = {
        erpSite, entryId, erpTaskId, origin: primary.origin, company: primary.company, projectId: primary.projectId,
        applicationId: application.id, applicationCode: application.code, applicationName: application.name,
        category: application.category, owner: application.owner, applicationState: application.state,
        applicationRevision: application.revision, primaryRevision: primary.revision,
        capturedAt: now, createdBy: audit.actor,
      };
      db.prepare(`INSERT INTO support_application_time_snapshots
        (erp_site,entry_id,erp_task_id,app_id,snapshot_json,created_at) VALUES(?,?,?,?,?,?)`
      ).run(erpSite, entryId, erpTaskId, application.id, JSON.stringify(snapshot), now);
      writeAudit({ applicationId: application.id, erpTaskId, entryId, event: "TIME_ATTRIBUTION_SNAPSHOTTED", ...audit, after: snapshot });
      return Object.freeze(snapshot);
    });
  };
  const audit = ({ applicationId, erpTaskId, entryId } = {}) => {
    const filters = ["erp_site=?"];
    const values = [erpSite];
    for (const [value, column, label] of [
      [applicationId, "app_id", "application ID"], [erpTaskId, "erp_task_id", "ERP Task ID"], [entryId, "entry_id", "time entry ID"],
    ]) if (value !== undefined) { filters.push(column + "=?"); values.push(canonical(value, label)); }
    return db.prepare("SELECT * FROM support_application_audit WHERE " + filters.join(" AND ") + " ORDER BY id")
      .all(...values).map(row => ({
        id: row.id, applicationId: row.app_id, erpTaskId: row.erp_task_id, entryId: row.entry_id,
        event: row.event, actor: row.actor, reason: row.reason,
        before: row.before_json ? JSON.parse(row.before_json) : null,
        after: JSON.parse(row.after_json), createdAt: row.created_at,
      }));
  };
  return Object.freeze({
    erpSite, schemaVersion: 1, createApplication, updateApplication, getApplication, listApplications,
    assignPrimary, getPrimary, resolveTimeApplication, ensureTimeApplication, snapshotTime, getTimeSnapshot, audit,
  });
}
