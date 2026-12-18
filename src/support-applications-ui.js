import { supportWorkspaceAccess } from "./support-staff-ui.js";

const escape = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const text = value => String(value ?? "").trim();
const initialState = () => ({
  authorized: false, catalog: null, loading: false, saving: false,
  draft: null, editingId: null, error: "", notice: "", needsReload: false,
});

export function canManageSupportApplications(identity) {
  return supportWorkspaceAccess(identity).isAdmin && Boolean(text(identity?.erpUser));
}

export function applicationProjectsForCompany(catalog, company) {
  return (catalog?.projects || []).filter(project => project.company === company);
}

export function buildSupportApplicationRequest(values, catalog, existing = null) {
  if (existing?.isSystem) throw new Error("The system application is read-only.");
  const code = text(existing?.code ?? values.code);
  const company = text(existing?.company ?? values.company);
  const name = text(values.name);
  const category = text(values.category);
  const owner = text(values.owner);
  const reason = text(values.reason);
  const projectIds = [...new Set(Array.isArray(values.projectIds) ? values.projectIds.map(text) : [])];
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(code)) throw new Error("Code must contain 2–64 uppercase letters, numbers or underscores and start with a letter.");
  if (!name || name.length > 180) throw new Error("Application name must contain 1–180 characters.");
  if (!catalog?.categories?.some(item => item.id === category)) throw new Error("Select an available category.");
  if (!catalog?.owners?.some(item => item.erpUser === owner)) throw new Error("Select an eligible Staff or Admin owner.");
  if (!catalog?.companies?.some(item => item.id === company)) throw new Error("Select an available company.");
  if (!reason || reason.length > 1000) throw new Error("Change reason must contain 1–1000 characters.");
  const projects = new Set(applicationProjectsForCompany(catalog, company).map(item => item.id));
  if (!projectIds.length || projectIds.length > 200 || projectIds.some(id => !projects.has(id))) {
    throw new Error("Select 1–200 projects belonging to this application’s company.");
  }
  const payload = { name, category, owner, projectIds, reason };
  if (existing) {
    if (!["ACTIVE", "ARCHIVED"].includes(values.state)) throw new Error("Select Active or Archived.");
    if (!Number.isSafeInteger(values.expectedRevision) || values.expectedRevision < 1) throw new Error("Reload this application before editing.");
    payload.state = values.state;
    payload.expectedRevision = values.expectedRevision;
    return { path: "/api/support/applications/" + encodeURIComponent(existing.id), method: "PATCH", payload };
  }
  return { path: "/api/support/applications", method: "POST", payload: { code, ...payload, company } };
}

const validateCatalog = catalog => {
  if (!catalog || !["applications", "categories", "owners", "companies", "projects"].every(key => Array.isArray(catalog[key]))) {
    throw new Error("Application catalog could not be verified. Refresh and retry.");
  }
  return catalog;
};

// Identity comes only from the current verified overview. The session key is used
// for invalidation, never rendered or included in application payloads.
export function createSupportApplicationsController({ request, onChange = () => {}, onAccessLost = () => {} }) {
  let state = initialState();
  let principal = "";
  let session = "";
  let generation = 0;
  const snapshot = () => ({
    ...state, draft: state.draft ? { ...state.draft, projectIds: [...state.draft.projectIds] } : null,
  });
  const publish = () => onChange(snapshot());
  const current = version => version === generation && state.authorized;
  const deny = error => {
    controller.setIdentity(null, "");
    onAccessLost(error);
  };
  const controller = {
    getState: snapshot,
    setIdentity(identity, sessionKey) {
      const authorized = canManageSupportApplications(identity) && Boolean(sessionKey);
      const nextPrincipal = authorized ? identity.erpUser : "";
      const nextSession = authorized ? sessionKey : "";
      if (principal === nextPrincipal && session === nextSession && state.authorized === authorized) return authorized;
      generation += 1;
      principal = nextPrincipal;
      session = nextSession;
      state = { ...initialState(), authorized };
      publish();
      return authorized;
    },
    async load() {
      if (!state.authorized || state.loading || state.saving) return false;
      const version = generation;
      state.loading = true;
      state.error = "";
      publish();
      try {
        const catalog = await request("/api/support/applications");
        if (!current(version)) return false;
        if (!canManageSupportApplications(catalog) || catalog.erpUser !== principal) {
          throw Object.assign(new Error("Application identity changed. Refreshing your workspace."), { status: 403 });
        }
        state.catalog = validateCatalog(catalog);
        return true;
      } catch (error) {
        if (!current(version)) return false;
        if ([401, 403].includes(error?.status)) { deny(error); return false; }
        state.error = error?.message || "Applications could not be loaded.";
        return false;
      } finally {
        if (current(version)) { state.loading = false; publish(); }
      }
    },
    create() {
      if (!state.authorized || !state.catalog || state.loading || state.saving || state.draft) return false;
      state.editingId = null;
      state.draft = { code: "", name: "", category: "", owner: "", company: "", projectIds: [], reason: "" };
      state.error = ""; state.notice = ""; state.needsReload = false;
      publish();
      return true;
    },
    edit(id, archive = false) {
      if (!state.authorized || state.loading || state.saving || state.draft) return false;
      const application = state.catalog?.applications.find(item => item.id === id);
      if (!application || application.isSystem) return false;
      state.editingId = application.id;
      state.draft = { code: application.code, name: application.name, category: application.category,
        owner: application.owner, company: application.company, projectIds: [...application.projectIds],
        state: archive ? "ARCHIVED" : application.state, expectedRevision: application.revision, reason: "" };
      state.error = ""; state.notice = ""; state.needsReload = false;
      publish();
      return true;
    },
    changeCompany(values) {
      if (!state.authorized || !state.draft || state.editingId || state.loading || state.saving || state.needsReload) return false;
      const projects = new Set(applicationProjectsForCompany(state.catalog, values.company).map(item => item.id));
      state.draft = { ...state.draft, ...values, projectIds: (Array.isArray(values.projectIds) ? values.projectIds : []).filter(id => projects.has(id)) };
      publish();
      return true;
    },
    cancel() {
      if (!state.authorized || state.loading || state.saving) return false;
      const refresh = state.needsReload;
      state.draft = null; state.editingId = null; state.needsReload = false; state.error = "";
      publish();
      if (refresh) return controller.load();
      return true;
    },
    async reload() {
      if (!state.authorized || state.loading || state.saving) return false;
      state.draft = null; state.editingId = null; state.needsReload = false; state.error = ""; state.notice = "";
      return controller.load();
    },
    async save(values) {
      if (!state.authorized || !state.draft || !state.catalog || state.loading || state.saving || state.needsReload) return false;
      const existing = state.editingId ? state.catalog.applications.find(item => item.id === state.editingId) : null;
      if (state.editingId && !existing) { state.error = "This application is no longer available. Reload the catalog."; state.needsReload = true; publish(); return false; }
      // The revision is captured when editing starts, never read from form fields.
      state.draft = { ...state.draft, ...values, expectedRevision: state.draft.expectedRevision,
        projectIds: Array.isArray(values.projectIds) ? values.projectIds : [],
        ...(existing ? { code: existing.code, company: existing.company } : {}) };
      let operation;
      try { operation = buildSupportApplicationRequest(state.draft, state.catalog, existing); }
      catch (error) { state.error = error.message; publish(); return false; }
      const version = generation;
      state.saving = true; state.error = ""; state.notice = "";
      publish();
      try {
        const result = await request(operation.path, { method: operation.method, payload: operation.payload });
        if (!current(version)) return false;
        const application = result?.application;
        if (!application?.id || !Number.isSafeInteger(application.revision) || application.revision < 1) throw new Error("The saved application response could not be verified.");
        state.catalog = { ...state.catalog, applications: [
          ...state.catalog.applications.filter(item => item.id !== application.id), application,
        ] };
        state.draft = null; state.editingId = null;
        state.notice = "Application " + application.code + " saved. Revision " + application.revision + ".";
        return true;
      } catch (error) {
        if (!current(version)) return false;
        if ([401, 403].includes(error?.status)) { deny(error); return false; }
        if (error?.status === 409) {
          state.needsReload = true;
          state.error = "The application changed or its code is already in use. Your draft has not been applied. Reload the latest catalog before editing again.";
        } else if (!error?.status || error.status >= 500) {
          state.needsReload = true;
          state.error = "The save could not be confirmed. Reload the catalog and check the application before making another change.";
        } else {
          state.error = error?.message || "Application could not be saved.";
        }
        return false;
      } finally {
        if (current(version)) { state.saving = false; publish(); }
      }
    },
  };
  return controller;
}

const options = (rows, value, key = "id", label = "name", placeholder = "Select") =>
  '<option value="">' + escape(placeholder) + "</option>" +
  (value && !rows.some(row => row[key] === value) ? '<option value="' + escape(value) + '" selected disabled>Unavailable: ' + escape(value) + "</option>" : "") +
  rows.map(row => '<option value="' + escape(row[key]) + '"' + (row[key] === value ? " selected" : "") + ">" + escape(row[label] || row[key]) + "</option>").join("");
const catalogName = (rows, id, key = "id", label = "name") => rows.find(row => row[key] === id)?.[label] || id || "—";

function renderSupportApplicationsBody(state) {
  if (!state?.authorized) return "";
  const catalog = state.catalog || { applications: [], categories: [], owners: [], companies: [], projects: [] };
  const busy = state.loading || state.saving;
  const blocked = busy || Boolean(state.draft);
  const disable = condition => condition ? " disabled" : "";
  const rows = catalog.applications.map(application => {
    const actions = application.isSystem ? "<span>System · read-only</span>" :
      '<button type="button" class="sp-plain-btn" data-application-edit="' + escape(application.id) + '"' + disable(blocked) + '>Edit</button>' +
      (application.state === "ACTIVE" ? ' <button type="button" class="sp-plain-btn" data-application-archive="' + escape(application.id) + '"' + disable(blocked) + '>Archive</button>' : "");
    return "<tr><td><strong>" + escape(application.code) + "</strong><br><small>" + escape(application.id) +
      "</small></td><td>" + escape(application.name) + "<br><small>" +
      escape((application.projectIds || []).map(id => catalogName(catalog.projects, id)).join(", ") || "No linked projects") +
      "</small></td><td>" + escape(catalogName(catalog.categories, application.category)) +
      "</td><td>" + escape(catalogName(catalog.owners, application.owner, "erpUser", "fullName")) +
      "</td><td>" + escape(catalogName(catalog.companies, application.company)) +
      "</td><td>" + escape(application.state) + "</td><td>" + escape(application.revision) +
      "</td><td>" + actions + "</td></tr>";
  }).join("");
  const draft = state.draft;
  let form = "";
  if (draft) {
    const editing = Boolean(state.editingId);
    const projects = applicationProjectsForCompany(catalog, draft.company);
    form = '<section class="sp-panel" aria-labelledby="support-application-editor-title"><div class="sp-panel-head"><div><h3 id="support-application-editor-title">' +
      (editing ? "Edit application" : "New application") + "</h3>" +
      (editing ? "<p>ID: " + escape(state.editingId) + " · Revision: " + escape(draft.expectedRevision) + " · Code and company are fixed.</p>" : "<p>Choose the company, eligible owner and linked projects.</p>") +
      '</div></div><form class="support-ticket-form support-ticket-form--app" data-application-form>' +
      '<fieldset' + disable(busy || state.needsReload) + '><legend>Application details</legend><div class="support-form-grid">' +
      '<label>Code<input name="code" value="' + escape(draft.code) + '" maxlength="64" pattern="[A-Z][A-Z0-9_]{1,63}" required' + (editing ? " readonly" : ' placeholder="SUPPORT_PORTAL"') + "></label>" +
      '<label>Name<input name="name" value="' + escape(draft.name) + '" maxlength="180" required></label>' +
      '<label>Category<select name="category" required>' + options(catalog.categories, draft.category, "id", "name", "Select category") + "</select></label>" +
      '<label>Owner<select name="owner" required>' + options(catalog.owners, draft.owner, "erpUser", "fullName", "Select Staff or Admin") + "</select></label>" +
      (editing ? '<label>Company<input value="' + escape(catalogName(catalog.companies, draft.company)) + '" readonly></label>' :
        '<label>Company<select name="company" required>' + options(catalog.companies, draft.company, "id", "name", "Select company") + "</select></label>") +
      (editing ? '<label>State<select name="state" required><option value="ACTIVE"' + (draft.state === "ACTIVE" ? " selected" : "") + '>Active</option><option value="ARCHIVED"' + (draft.state === "ARCHIVED" ? " selected" : "") + ">Archived</option></select></label>" : "") +
      '</div><label>Linked projects<select name="projectIds" multiple size="5" required aria-describedby="support-application-project-hint">' +
      projects.map(project => '<option value="' + escape(project.id) + '"' + (draft.projectIds.includes(project.id) ? " selected" : "") + ">" + escape(project.name || project.id) + "</option>").join("") +
      '</select><span class="support-field-hint" id="support-application-project-hint">' +
      (!draft.company ? "Select a company to see its projects." : !projects.length ? "This company has no available projects. A linked project is required." : "Select at least one project. Only this company’s projects are available.") +
      '</span></label><label>Change reason<textarea name="reason" maxlength="1000" rows="3" required>' + escape(draft.reason) + "</textarea></label>" +
      '<button class="btn primary" type="submit">' + (state.saving ? "Saving…" : editing ? "Save application" : "Create application") + "</button></fieldset>" +
      '<button type="button" class="sp-plain-btn" data-application-cancel' + disable(busy) + ">Cancel</button></form></section>";
  }
  const countLabel = state.catalog ? catalog.applications.length + " applications" :
    state.loading ? "Loading applications…" : "Applications not loaded";
  return '<div class="support-view-heading"><div><p class="eyebrow">Administration</p><h3>Applications</h3></div><span role="status" aria-live="polite">' +
    escape(countLabel) + '</span></div><section class="sp-panel"><div class="sp-panel-head"><div><h3>Application register</h3><p>Active and archived applications with their linked projects.</p></div><div>' +
    '<button type="button" class="sp-plain-btn" data-application-refresh' + disable(blocked) + '>Refresh</button> ' +
    '<button type="button" class="sp-plain-btn" data-application-new' + disable(blocked || !state.catalog) + '>New application</button></div></div>' +
    (busy ? '<p class="sp-empty" role="status" aria-live="polite">' + (state.saving ? "Saving application…" : "Loading applications…") + "</p>" : "") +
    (state.error ? '<div class="support-alert is-error" role="alert">' + escape(state.error) + "</div>" : "") +
    (state.needsReload ? '<button type="button" class="sp-plain-btn" data-application-reload' + disable(busy) + ">Discard draft and reload latest catalog</button>" : "") +
    (state.notice ? '<p class="support-alert" role="status" aria-live="polite">' + escape(state.notice) + "</p>" : "") +
    (state.catalog ? '<div class="sp-scroll"><table class="sp-table"><caption>Application register, including archived entries</caption><thead><tr><th scope="col">Code / ID</th><th scope="col">Application / projects</th><th scope="col">Category</th><th scope="col">Owner</th><th scope="col">Company</th><th scope="col">State</th><th scope="col">Revision</th><th scope="col">Actions</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="8">No applications are registered.</td></tr>') + "</tbody></table></div>" : "") +
    "</section>" + form;
}

export function renderSupportApplications(state) {
  if (!state?.authorized) return "";
  return '<div class="support-staff-screen" data-support-staff-screen="applications">' + renderSupportApplicationsBody(state) + '</div>';
}
