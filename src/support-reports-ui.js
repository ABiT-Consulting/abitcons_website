import { supportWorkspaceAccess } from "./support-staff-ui.js";
const esc = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const list = value => [...new Set(String(value || "").split(",").map(item => item.trim()).filter(Boolean))];
const clone = value => structuredClone(value);
const failure = message => { throw new Error(message); };
const seconds = value => Number.isFinite(value) ? Number(value.toFixed(6)) + " s" : "Unavailable";

export function createSupportReportsController({ request, download, onChange = () => {},
  onAccessLost = () => {}, onDownload = () => {} } = {}) {
  let identity = null, token = "", generation = 0;
  let state = { authorized: false, admin: false, busy: false, options: null, report: null, error: "", filters: null };
  const emit = () => onChange(clone(state));
  const current = stamp => identity && stamp === generation;
  const clear = () => { generation++; identity = null; token = "";
    state = { authorized: false, admin: false, busy: false, options: null, report: null, error: "", filters: null }; emit(); };
  const setIdentity = (value, sessionToken) => {
    const access = supportWorkspaceAccess(value);
    if (!access.canRecordTime || !value?.erpSite || !value.erpUser || !sessionToken) { clear(); return false; }
    if (identity?.erpSite !== value.erpSite || identity?.erpUser !== value.erpUser ||
        identity?.isAdmin !== access.isAdmin || token !== sessionToken) {
      clear(); identity = { erpSite: value.erpSite, erpUser: value.erpUser, isAdmin: access.isAdmin }; token = sessionToken;
      state.authorized = true; state.admin = access.isAdmin; emit();
    }
    return true;
  };
  const operation = async fn => {
    if (!identity || state.busy) return null;
    const stamp = generation; state.busy = true; state.error = ""; emit();
    try { return await fn(stamp); }
    catch (error) { if (current(stamp)) { state.error = error.message || "Report could not be verified.";
      if ([401, 403].includes(error.status)) { state.report = null; onAccessLost(error); } } return null; }
    finally { if (current(stamp)) { state.busy = false; emit(); } }
  };
  const load = () => operation(async stamp => {
    const value = await request("/api/support/time-reports");
    if (!current(stamp)) return;
    if (value.erpUser !== identity.erpUser || value.erpSite !== identity.erpSite || !Array.isArray(value.scopes) ||
        value.scopes.some(scope => scope === "TEAM" && !identity.isAdmin)) failure("Report identity could not be verified.");
    state.options = value; emit(); return value;
  });
  const normalize = input => {
    const filters = { scope: input.scope === "TEAM" ? "TEAM" : "OWN", from: String(input.from || ""), to: String(input.to || "") };
    if (filters.scope === "TEAM" && !identity?.isAdmin) failure("Team reports require current Admin access.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(filters.from) || !/^\d{4}-\d{2}-\d{2}$/.test(filters.to)) failure("Choose valid From and To dates.");
    for (const key of ["userIds", "projectIds", "taskIds", "applicationIds", "categories", "states"]) {
      filters[key] = [...new Set(Array.isArray(input[key]) ? input[key] : list(input[key]))].sort();
    }
    return filters;
  };
  const query = input => operation(async stamp => {
    state.report = null;
    if (state.options?.available !== true) failure("Complete native and pending-ledger reporting is unavailable.");
    const filters = normalize(input); state.filters = filters; emit();
    const result = await request("/api/support/time-reports/query", { method: "POST", payload: filters });
    if (!current(stamp)) return;
    if (result.complete !== true || result.erpSite !== identity.erpSite || result.erpUser !== identity.erpUser ||
        result.reportScope !== filters.scope || !result.reportId || !/^[a-f0-9]{64}$/.test(result.reportHash || "") ||
        !Array.isArray(result.entries) || !result.totals ||
        Object.entries(filters).some(([key, value]) => JSON.stringify(result.filters?.[key]) !== JSON.stringify(value))) {
      failure("The report scope, filters or completeness could not be verified.");
    }
    state.report = result; emit(); return result;
  });
  const acceptReport = result => {
    if (!identity || result?.complete !== true || result.erpSite !== identity.erpSite || result.erpUser !== identity.erpUser ||
        !Array.isArray(result.entries) || !result.totals || !result.reportId || !/^[a-f0-9]{64}$/.test(result.reportHash || "") ||
        !result.filters || result.reportScope !== result.filters.scope ||
        result.reportScope === "TEAM" && !identity.isAdmin ||
        !identity.isAdmin && [...result.entries, ...(result.exceptions || [])].some(row => row.erpUser !== identity.erpUser)) return false;
    state.report = clone(result); state.filters = clone(result.filters); state.error = ""; emit(); return true;
  };
  const exportReport = format => operation(async stamp => {
    const report = state.report;
    if (!report || !["CSV", "PDF"].includes(format)) failure("Load a complete report before exporting.");
    const result = await download("/api/support/time-reports/export", { reportId: report.reportId, reportHash: report.reportHash, format });
    if (!current(stamp)) return;
    if (result.reportHash !== report.reportHash || !result.blob) failure("Export does not match the displayed report.");
    onDownload(result.blob, "support-time-" + report.filters.from + "-" + report.filters.to + "." + format.toLowerCase());
    return true;
  });
  return Object.freeze({ setIdentity, clear, load, query, acceptReport, exportReport, getState: () => clone(state) });
}

export function renderSupportReports(state) {
  if (!state?.authorized) return "";
  const busy = state.busy ? " disabled" : "";
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
  const filter = state.filters || { scope: "OWN", from: today, to: today };
  const input = (name, label, type = "text", hint = "") => '<label>' + esc(label) +
    '<input name="' + name + '" type="' + type + '" value="' + esc(Array.isArray(filter[name]) ? filter[name].join(", ") : filter[name] || "") +
    '"' + (type === "date" ? " required" : "") + busy + '>' + (hint ? '<small>' + esc(hint) + '</small>' : "") + '</label>';
  const form = '<form data-time-report-query class="support-form"><label>Scope<select name="scope"' + busy + '>' +
    '<option value="OWN"' + (filter.scope === "OWN" ? " selected" : "") + '>My time</option>' +
    (state.admin ? '<option value="TEAM"' + (filter.scope === "TEAM" ? " selected" : "") + '>Team time</option>' : "") +
    '</select></label>' + input("from", "From (Dubai)", "date") + input("to", "To (Dubai)", "date") +
    (state.admin ? input("userIds", "ERP users", "text", "Optional exact user IDs, separated by commas") : "") +
    input("projectIds", "Projects", "text", "Optional exact IDs, separated by commas") +
    input("taskIds", "Tasks", "text", "Optional exact IDs, separated by commas") +
    input("applicationIds", "Applications", "text", "Optional application IDs, separated by commas") +
    '<label>Category<select name="categories"' + busy + '><option value="">All categories</option>' +
    (state.options?.categories || []).map(category => '<option value="' + esc(category) + '"' +
      ((filter.categories || []).includes(category) ? " selected" : "") + '>' + esc(category) + '</option>').join("") +
    '</select></label><label>State<select name="states"' + busy + '><option value="">All states</option>' +
    ["DRAFT", "SUBMITTED", "PENDING", "NEEDS_REVIEW"].map(value => '<option value="' + value + '"' +
      ((filter.states || []).includes(value) ? " selected" : "") + '>' + value.replaceAll("_", " ") + '</option>').join("") +
    '</select></label><button type="submit" class="button button--primary"' +
    (state.options?.available !== true ? " disabled" : busy) + '>Show report</button></form>';
  const report = state.report;
  let body = "";
  if (report) {
    const total = report.totals;
    body = '<section><h4>Verified report</h4><p>' + esc(report.filters.from) + ' to ' + esc(report.filters.to) +
      ' · Asia/Dubai · Generated ' + esc(report.generatedAt) + '</p><p>Recorded Draft: <strong>' + esc(seconds(total.draftSeconds)) +
      '</strong> · Submitted: <strong>' + esc(seconds(total.submittedSeconds)) +
      '</strong> · Pending: <strong>' + esc(seconds(total.pendingSeconds)) + '</strong> · Needs Review: <strong>' +
      esc(seconds(total.needsReviewSeconds)) + '</strong></p><p>Native verified total: ' + esc(seconds(total.seconds)) +
      ' · ERP stored conversion: ' + esc(seconds(total.erpStoredSeconds)) + ' · Rounding difference: ' +
      esc(seconds(total.erpRoundingDifferenceSeconds)) + '</p><div class="support-actions">' +
      '<button type="button" data-time-report-export="CSV"' + busy + '>Export CSV</button>' +
      '<button type="button" data-time-report-export="PDF"' + busy + '>Export PDF</button></div>' +
      '<div class="support-table-wrap"><table class="support-table"><thead><tr><th>User / Company</th><th>Project / Task</th>' +
      '<th>Application / Category</th><th>Draft</th><th>Submitted</th><th>Pending</th><th>Needs Review</th></tr></thead><tbody>' +
      report.entries.map(row => '<tr><td>' + esc(row.erpUser) + '<br>' + esc(row.company) + '</td><td>' + esc(row.projectId) +
        '<br>' + esc(row.taskId) + '</td><td>' + esc(row.application.name) + '<br>' + esc(row.application.category) + '</td><td>' +
        esc(seconds(row.draftSeconds)) + '</td><td>' + esc(seconds(row.submittedSeconds)) + '</td><td>' +
        esc(seconds(row.pendingSeconds)) + '</td><td>' + esc(seconds(row.needsReviewSeconds)) + '</td></tr>').join("") +
      '</tbody></table></div>' + (!report.entries.length ? '<p>No time matches these verified filters.</p>' : "") +
      (report.hasUnvalidatedTime ? '<p role="status">Requests awaiting validation: ' + esc(report.exceptions?.length || 0) + '</p><ul>' + (report.exceptions || []).map(item => '<li>' + esc(item.erpUser) + ' · ' + esc(item.requestId) + ' · reported ' + esc(seconds(item.reportedSeconds)) + ' · ' + esc(item.errorCode) + '</li>').join('') + '</ul>' : '') +
      '<small>Report reference: ' + esc(report.reportHash) + '</small></section>';
  }
  return '<div class="support-card"><h3>Time reports</h3><p>Review your own time' +
    (state.admin ? ' or authorized team time' : '') + ' by task, project and application.</p>' +
    '<button type="button" data-time-report-refresh' + busy + '>Refresh options</button>' +
    (state.error ? '<p role="alert">' + esc(state.error) + '</p>' : "") +
    (state.options && state.options.available !== true ? '<p role="status">Native time and pending-ledger reporting is awaiting configuration. Totals are unavailable.</p>' : "") +
    form + body + '</div>';
}
