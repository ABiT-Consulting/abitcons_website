import { mapSupportReads } from "./support-read-concurrency.js";
import { createHash } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";
import { requireCapability, hasCapability, SUPPORT_CAPABILITIES as CAP } from "./support-identity.js";

// Adapted from the preserved DevPulse AssignmentCatalog/TimeChoicesCache.
// This read model owns no timer, assignment writer or time ledger.
export const SUPPORT_ASSIGNMENT_CATALOG_SCHEMA = "support-personal-catalog-v1";
const TASK_FIELDS = ["name", "subject", "description", "project", "status", "priority",
  "exp_end_date", "modified"];
const PROJECT_FIELDS = ["name", "project_name", "company", "status", "is_active", "modified"];
const ASSIGNMENT_FIELDS = ["name", "reference_type", "reference_name", "allocated_to", "status"];
const ORIGINS = new Set(["CLIENT_TICKET", "INTERNAL", "LEGACY_REVIEWED", "ERP_IMPORT"]);
const closed = value => ["completed", "closed", "cancelled", "canceled", "hold", "on hold", "on-hold"]
  .includes(String(value || "").trim().toLowerCase());
const canonical = value => typeof value === "string" && Boolean(value.trim()) &&
  value === value.trim() && value.length <= 140 && !/[\u0000-\u001f\u007f]/.test(value);
const text = value => typeof value === "string" ? value : "";
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const freeze = value => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
const failure = (message, status = 503) => Object.assign(new Error(message),
  { status, code: "SUPPORT_CATALOG_UNAVAILABLE" });

// Presentation-scope identity excludes only read timestamps and time totals.
// Native assignment identities are supplied as the seed, so revoke/reassign
// changes invalidate display totals even when a Task itself was not modified.
export function supportAssignmentScopeRevision(catalog, seed = null) {
  const ignored = new Set(["verifiedAt", "fetchedAt", "generatedAt", "ownTimeSeconds", "ownTimeStatus"]);
  const stable = (value, depth = 0) => Array.isArray(value) ? value.map(item => stable(item, depth + 1))
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort()
      .filter(key => !ignored.has(key) && (depth > 0 || !["revision", "assignmentScopeRevision"].includes(key)))
      .map(key => [key, stable(value[key], depth + 1)])) : value;
  return hash([seed, stable(catalog)]);
}

export function supportPersonalReadOptions(url) {
  const values = url.searchParams.getAll("include_time");
  if (!values.length) return { includeOwnTime: true };
  if (values.length !== 1 || !["0", "1"].includes(values[0]) ||
      [...url.searchParams.keys()].some(key => key !== "include_time")) {
    throw Object.assign(new Error("Invalid assigned-task time option."), { status: 422 });
  }
  return { includeOwnTime: values[0] === "1" };
}

// A completely paged fresh read can contain individually unavailable references.
// It grants actions only on its verified rows; it never grants missing rows.
export function supportAssignmentRowsActionable(catalog) {
  return ((catalog?.status === "complete" && catalog.complete === true) ||
    (catalog?.status === "partial" && catalog.complete === false)) &&
    catalog.freshness === "fresh" && catalog.readOnly === false;
}

function verifiedScope(identity, erpSite) {
  requireCapability(identity, CAP.STAFF_TASKS);
  const roles = identity?.roles;
  if (identity.accountKind !== "Staff" || !canonical(identity.erpUser) ||
      identity.erpUser.toLowerCase() === "guest" || !Array.isArray(roles) ||
      !roles.includes("Assignee") || roles.some(role => !["Assignee", "Admin"].includes(role)) ||
      roles.includes("Admin") !== hasCapability(identity, CAP.ADMIN) ||
      hasCapability(identity, CAP.CLIENT_PORTAL)) {
    throw failure("A verified Support Assignee identity is required.", 403);
  }
  const site = identity.erpSite ?? identity.erp_site;
  if (site !== undefined) {
    let verifiedSite;
    try { verifiedSite = normalizeErpSite(site); }
    catch { throw failure("The Support identity has an invalid ERP site.", 403); }
    if (verifiedSite !== erpSite) throw failure("The Support identity belongs to a different ERP site.", 403);
  }
  return { erpSite, erpUser: identity.erpUser,
    key: hash([erpSite, identity.erpUser, [...new Set(roles)].sort(),
      [...new Set(identity.capabilities)].sort()]) };
}

/**
 * listPage(doctype, {fields, filters, orderBy, start, limit}) returns a raw ERP
 * array or throws. It must never turn a malformed response into an empty page.
 * Local getWorkItem/getPrimary/getApplication callbacks are synchronous.
 * Optional readOwnTime({erpSite,erpUser,taskIds}) returns a verified, scoped
 * {erpSite,erpUser,entries:[{erpTaskId,seconds}]} read model, never another ledger.
 */
export function createSupportAssignmentCatalog({
  erpSite: configuredSite, listPage, getWorkItem = () => null,
  getPrimary = () => null, getApplication = () => null, resolveTimeApplication = () => null, readOwnTime,
  now = () => Date.now(), pageSize = 500, maxPages = 400,
  ttlMs = 15000, staleMs = 900000, maxEntries = 100,
} = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (typeof listPage !== "function" || [getWorkItem, getPrimary, getApplication, resolveTimeApplication, now]
    .some(callback => typeof callback !== "function") ||
    (readOwnTime !== undefined && typeof readOwnTime !== "function")) {
    throw new TypeError("Verified catalog read adapters are required.");
  }
  if (![pageSize, maxPages, maxEntries].every(value => Number.isInteger(value) && value > 0) ||
      pageSize > 1000 || maxPages > 10000 || !Number.isFinite(ttlMs) || ttlMs < 0 ||
      !Number.isFinite(staleMs) || staleMs < ttlMs) {
    throw new TypeError("Invalid catalog paging/cache limits.");
  }
  const entries = new Map();
  let generation = 0;

  const allPages = async (doctype, fields, filters) => {
    const byId = new Map();
    for (let page = 0; page < maxPages; page++) {
      const rows = await listPage(doctype, { fields, filters, orderBy: "name asc",
        start: page * pageSize, limit: pageSize });
      if (!Array.isArray(rows) || rows.length > pageSize) {
        throw failure("ERP catalog returned an invalid page.");
      }
      let added = 0;
      for (const row of rows) {
        if (!row || typeof row !== "object" || Array.isArray(row) || !canonical(row.name)) {
          throw failure("ERP catalog returned an invalid record identity.");
        }
        if (byId.has(row.name)) {
          if (JSON.stringify(byId.get(row.name)) !== JSON.stringify(row)) {
            throw failure("ERP catalog changed while paging. Refresh before continuing.");
          }
        } else {
          byId.set(row.name, row);
          added++;
        }
      }
      if (page > 0 && rows.length && added === 0) {
        throw failure("ERP catalog pagination did not advance.");
      }
      if (rows.length < pageSize) return [...byId.values()];
    }
    throw failure("ERP catalog exceeds the configured paging safety limit; no complete result was verified.");
  };

  // Reuse DevPulse's byte-aware batching; record count alone does not protect
  // Frappe's request-line limit when IDs contain long or multibyte characters.
  const byIds = async (doctype, fields, ids) => {
    const fits = batch => Buffer.byteLength("/api/resource/" + encodeURIComponent(doctype) + "?" +
      new URLSearchParams({ fields: JSON.stringify(fields),
        filters: JSON.stringify([["name", "in", batch]]), order_by: "name asc",
        limit_start: String(maxPages * pageSize), limit_page_length: String(pageSize) }).toString(), "utf8") < 3500;
    const batches = [];
    let pending = [];
    for (const id of ids) {
      if (pending.length >= 70 || !fits([...pending, id])) {
        if (pending.length) batches.push(pending);
        pending = [];
      }
      if (!fits([id])) throw failure("An ERP catalog identifier exceeds the supported request size.");
      pending.push(id);
    }
    if (pending.length) batches.push(pending);
    const rows = new Map();
    const pages = await mapSupportReads(batches, batch => allPages(doctype, fields, [["name", "in", batch]]));
    for (let index = 0; index < batches.length; index++) {
      const wanted = new Set(batches[index]);
      for (const row of pages[index]) {
        if (wanted.has(row.name)) rows.set(row.name, row);
      }
    }
    return rows;
  };

  const ownTime = async (scope, taskIds) => {
    if (!readOwnTime) return { values: new Map(), status: "unavailable" };
    try {
      const result = await readOwnTime({ erpSite, erpUser: scope.erpUser, taskIds: [...taskIds] });
      if (!result || result.erpSite !== erpSite || result.erpUser !== scope.erpUser ||
          !Array.isArray(result.entries)) throw failure("Unverified own-time scope.");
      const wanted = new Set(taskIds), values = new Map();
      for (const entry of result.entries) {
        if (!entry || !wanted.has(entry.erpTaskId) || values.has(entry.erpTaskId) ||
            !Number.isFinite(entry.seconds) || entry.seconds < 0) {
          throw failure("Unverified own-time attribution.");
        }
        values.set(entry.erpTaskId, entry.seconds);
      }
      return { values, status: "verified" };
    } catch {
      // Missing time evidence cannot manufacture zero or another user's total.
      return { values: new Map(), status: "unavailable" };
    }
  };

  const load = async (identity, scope, includeOwnTime) => {
    const rawAssignments = await allPages("ToDo", ASSIGNMENT_FIELDS, [
      ["allocated_to", "=", scope.erpUser], ["status", "=", "Open"],
      ["reference_type", "in", ["Task", "Project"]],
    ]);
    const assignments = rawAssignments.filter(row => row.allocated_to === scope.erpUser &&
      row.status === "Open" && ["Task", "Project"].includes(row.reference_type));
    for (const row of assignments) {
      if (!canonical(row.reference_name)) throw failure("An assigned ERP reference is invalid.");
    }
    const taskIds = [...new Set(assignments.filter(row => row.reference_type === "Task")
      .map(row => row.reference_name))].sort();
    const directProjects = new Set(assignments.filter(row => row.reference_type === "Project")
      .map(row => row.reference_name));
    const taskRows = await byIds("Task", TASK_FIELDS, taskIds);
    const projectIds = new Set(directProjects);
    const unlinkedTaskIds = [];
    for (const task of taskRows.values()) {
      if (task.project === undefined || task.project === null || task.project === "") {
        unlinkedTaskIds.push(task.name);
      } else if (!canonical(task.project)) {
        throw failure("An assigned task has an invalid ERP Project identity.");
      } else projectIds.add(task.project);
    }
    const projectRows = await byIds("Project", PROJECT_FIELDS, [...projectIds].sort());
    const missingTaskIds = taskIds.filter(id => !taskRows.has(id));
    const missingProjectIds = [...projectIds].filter(id => !projectRows.has(id)).sort();
    // A filtered native list does not prove a reference was deleted: it may be
    // inaccessible to the configured ERP reader. Keep that uncertainty local
    // to the affected rows instead of turning a partial list into a global outage.
    const notices = [];
    const notice = (code, scope, count, message) => {
      if (!count) return;
      const existing = notices.find(value => value.code === code);
      if (existing) existing.count += count;
      else notices.push({ code, severity: "warning", scope, count, message });
    };
    notice("ASSIGNED_TASKS_UNAVAILABLE", "TASKS", missingTaskIds.length,
      "Some assigned task references are unavailable in the current ERP read scope. Available tasks are shown; an Admin can review access or stale assignments.");
    notice("ASSIGNED_PROJECTS_UNAVAILABLE", "PROJECTS", missingProjectIds.length,
      "Some assigned project references are unavailable in the current ERP read scope. Work requiring those projects remains unavailable.");
    notice("TASKS_WITHOUT_PROJECT", "TASKS", unlinkedTaskIds.length,
      "Some assigned tasks have no ERP Project. Those tasks need a project before work can be recorded.");

    const projects = [...projectRows.values()].map(project => {
      if (project.company && !canonical(project.company)) {
        throw failure("An assigned project has an invalid ERP Company identity.");
      }
      return { id: project.name, name: text(project.project_name) || project.name,
        title: text(project.project_name) || project.name, company: text(project.company),
        status: text(project.status), isActive: project.is_active === "Yes",
        directlyAssigned: directProjects.has(project.name),
        canCreate: project.is_active === "Yes" && !closed(project.status) &&
          canonical(project.company) && hasCapability(identity, CAP.STAFF_CREATE) };
    }).sort((a, b) => a.id.localeCompare(b.id));
    const projectMap = new Map(projects.map(project => [project.id, project]));
    // Eligibility/options reads need current assignments, not a complete historical
    // time report. The full personal list still requests verified own-time totals.
    const time = includeOwnTime ? await ownTime(scope, [...taskRows.keys()].sort())
      : { values: new Map(), status: "unavailable" };
    const tasks = [...taskRows.values()].map(task => {
      const project = projectMap.get(task.project);
      const workItem = getWorkItem(task.name);
      if (workItem && (workItem.erpSite !== erpSite || workItem.erpTaskId !== task.name ||
          !ORIGINS.has(workItem.origin))) throw failure("WorkItem scope could not be verified.");
      const origin = workItem?.origin || "ERP_IMPORT";
      const storedPrimary = getPrimary(task.name);
      const primary = storedPrimary || (project?.company ? resolveTimeApplication({
        erpTaskId: task.name, origin, company: project.company, projectId: task.project,
      }) : null);
      let application = null, applicationStatus = "unmapped";
      if (primary) {
        if (primary.erpSite !== erpSite || primary.erpTaskId !== task.name) {
          throw failure("Application attribution scope could not be verified.");
        }
        const record = getApplication(primary.applicationId);
        if (!project) {
          applicationStatus = "scope_unverified";
        } else if (primary.origin !== origin || primary.projectId !== task.project || primary.company !== project.company) {
          applicationStatus = "scope_changed";
          notice("APPLICATION_SCOPE_REVIEW", "APPLICATIONS", 1,
            "Some assigned tasks have application mappings that require review. Unaffected tasks remain available.");
        } else if (!record || record.erpSite !== erpSite || record.id !== primary.applicationId) {
          applicationStatus = "unavailable";
          notice("APPLICATION_UNAVAILABLE", "APPLICATIONS", 1,
            "Some assigned task applications could not be verified. Work on those tasks remains unavailable.");
        } else {
          application = { id: record.id, code: record.code, name: record.name,
            category: record.category, state: record.state, revision: record.revision };
          applicationStatus = record.state === "ACTIVE" &&
            (record.isSystem || (record.company === project.company &&
              Array.isArray(record.projectIds) && record.projectIds.includes(task.project))) &&
            !(origin === "INTERNAL" && record.isSystem) ? "mapped" : "ineligible";
        }
      }
      const unavailableReason = !task.project ? "An ERP Project is required for this task." :
        !project ? "ERP Project is unavailable in the current read scope." :
        !project.isActive || closed(project.status) ? "ERP Project is inactive or closed." :
        closed(task.status) ? "Task is closed or on hold." :
        /^(pending review|pending approval)$/i.test(task.status || "") ? "Task approval is pending." :
        !task.status ? "Task status could not be verified." :
        !project.company ? "ERP Company is unavailable." :
        applicationStatus !== "mapped" ? "An eligible application mapping is required." :
        !hasCapability(identity, CAP.OWN_TIME) ? "Own-time recording is not permitted." : "";
      return { id: task.name, erpTaskId: task.name, title: text(task.subject) || task.name,
        projectId: text(task.project), projectName: project?.name || text(task.project),
        company: project?.company || "", description: text(task.description),
        application, applicationStatus, primaryRevision: primary?.revision ?? null, origin, source: origin,
        status: text(task.status), priority: text(task.priority) || "Medium",
        dueDate: task.exp_end_date == null ? null : text(task.exp_end_date),
        updatedAt: text(task.modified), available: Boolean(project?.company), assignedTo: scope.erpUser,
        ownTimeSeconds: time.values.has(task.name) ? time.values.get(task.name) : null,
        ownTimeStatus: time.values.has(task.name) ? "verified" : "unavailable",
        canStart: !unavailableReason, unavailableReason };
    }).sort((a, b) => a.id.localeCompare(b.id));
    const complete = notices.length === 0;
    const value = { erpSite, erpUser: scope.erpUser, schemaVersion: SUPPORT_ASSIGNMENT_CATALOG_SCHEMA,
      status: complete ? "complete" : "partial", complete, freshness: "fresh",
      readOnly: false, verifiedAt: now(), tasks, projects, missingTaskIds, missingProjectIds,
      unlinkedTaskIds: unlinkedTaskIds.sort(), errors: [], notices, ownTimeStatus: time.status,
      counts: { assignedTasks: taskIds.length, readableTasks: tasks.length,
        availableTasks: tasks.filter(task => task.available).length, projects: projects.length,
        missingTasks: missingTaskIds.length, missingProjects: missingProjectIds.length } };
    value.assignmentScopeRevision = supportAssignmentScopeRevision(value, [scope.key,
      assignments.map(row => [row.name, row.reference_type, row.reference_name]).sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b)))]);
    value.revision = hash([scope.key,
      assignments.map(row => [row.name, row.reference_type, row.reference_name]).sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))), tasks, projects,
      value.status, missingTaskIds, missingProjectIds, value.unlinkedTaskIds, notices]);
    return freeze(value);
  };

  const errorResult = (scope, message) => freeze({ erpSite, erpUser: scope.erpUser,
    schemaVersion: SUPPORT_ASSIGNMENT_CATALOG_SCHEMA, revision: null, status: "error", complete: false,
    freshness: "unavailable", readOnly: true, verifiedAt: null, tasks: [], projects: [],
    missingTaskIds: [], missingProjectIds: [], unlinkedTaskIds: [], notices: [], ownTimeStatus: "unavailable",
    counts: { assignedTasks: null, readableTasks: 0, availableTasks: 0, projects: 0, missingTasks: null, missingProjects: null },
    errors: [message] });
  const readonly = (value, freshness, refreshFailed = false) => freeze({ ...value,
    freshness, readOnly: true, ...(refreshFailed ? { status: "incomplete", complete: false } : {}),
    tasks: value.tasks.map(task => ({ ...task, canStart: false,
      unavailableReason: "Refresh current assignments before starting work." })),
    projects: value.projects.map(project => ({ ...project, canCreate: false })),
    errors: refreshFailed ? [...value.errors, "ERP refresh failed. Previous results are read-only."] : value.errors });

  const invalidate = erpUser => {
    generation++;
    if (erpUser === undefined) entries.clear();
    else {
      if (!canonical(erpUser)) throw new TypeError("An exact ERP user is required.");
      for (const [key, entry] of entries) if (entry.erpUser === erpUser) entries.delete(key);
    }
  };
  const read = async (identity, { fresh = true, allowStale = true, includeOwnTime = true } = {}) => {
    let scope;
    try { scope = verifiedScope(identity, erpSite); }
    catch (error) {
      if (canonical(identity?.erpUser)) invalidate(identity.erpUser);
      throw error;
    }
    const cacheKey = scope.key + (includeOwnTime ? ":time" : ":assignments");
    const existing = entries.get(cacheKey);
    if (existing?.pending) {
      const value = await existing.pending;
      return !allowStale && value.freshness === "stale" ? errorResult(scope,
        "ERP assignments could not be verified. Refresh before continuing.") : value;
    }
    const snapshot = existing?.snapshot;
    if (!fresh && snapshot && now() - snapshot.verifiedAt < ttlMs) return readonly(snapshot, "cached");
    if (entries.size >= maxEntries && !entries.has(cacheKey)) {
      generation++;
      entries.clear();
    }
    const epoch = generation;
    const entry = { erpUser: scope.erpUser, snapshot, pending: null };
    entries.set(cacheKey, entry);
    const pending = load(identity, scope, includeOwnTime).then(value => {
      if (generation !== epoch || entries.get(cacheKey) !== entry) {
        return errorResult(scope, "Assignments changed while loading. Refresh before continuing.");
      }
      entry.snapshot = value;
      return value;
    }).catch(error => {
      if (error?.status === 401 || error?.status === 403) {
        entries.delete(cacheKey);
        throw failure("ERP denied access to verify the assignment catalog.", error.status);
      }
      if (generation !== epoch || entries.get(cacheKey) !== entry) {
        return errorResult(scope, "Assignments changed while loading. Refresh before continuing.");
      }
      if (allowStale && snapshot && now() - snapshot.verifiedAt <= staleMs) {
        return readonly(snapshot, "stale", true);
      }
      return errorResult(scope, error?.code === "SUPPORT_CATALOG_UNAVAILABLE" ? error.message :
        "ERP assignments could not be verified. Refresh before continuing.");
    }).finally(() => {
      if (entries.get(cacheKey) === entry) entry.pending = null;
    });
    entry.pending = pending;
    return pending;
  };
  return Object.freeze({ read, invalidate });
}
