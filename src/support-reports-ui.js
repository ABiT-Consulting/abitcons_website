import { supportWorkspaceAccess, supportExternalTimeUrl, renderSupportStaffPage, renderSupportStaffError, renderSupportStaffUnavailable } from "./support-staff-ui.js";
const esc = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const list = value => [...new Set(String(value || "").split(",").map(item => item.trim()).filter(Boolean))];
const clone = value => structuredClone(value);
const failure = message => { throw new Error(message); };
const validationFailure = (message, fields) => { throw Object.assign(new Error(message), { validationFields: fields }); };
const validCalendarDate = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const seconds = value => Number.isFinite(value) ? Number(value.toFixed(6)) + " s" : "Unavailable";

export function createSupportReportsController({ request, download, onChange = () => {},
  onAccessLost = () => {}, onDownload = () => {} } = {}) {
  let identity = null, token = "", generation = 0;
  let state = { authorized: false, admin: false, busy: false, options: null, report: null, error: "", validationError: null, filters: null, externalTimeTracking: null };
  const emit = () => onChange(clone(state));
  const current = stamp => identity && stamp === generation;
  const clear = () => { generation++; identity = null; token = "";
    state = { authorized: false, admin: false, busy: false, options: null, report: null, error: "", validationError: null, filters: null, externalTimeTracking: null }; emit(); };
  const setIdentity = (value, sessionToken) => {
    const access = supportWorkspaceAccess(value);
    if (!access.canRecordTime || !value?.erpSite || !value.erpUser || !sessionToken) { clear(); return false; }
    const external = supportExternalTimeUrl(value.externalTimeTracking) ? clone(value.externalTimeTracking) : null;
    if (identity?.erpSite !== value.erpSite || identity?.erpUser !== value.erpUser ||
        identity?.isAdmin !== access.isAdmin || token !== sessionToken) {
      clear(); identity = { erpSite: value.erpSite, erpUser: value.erpUser, isAdmin: access.isAdmin }; token = sessionToken;
      state.authorized = true; state.admin = access.isAdmin; state.externalTimeTracking = external; emit();
    } else if (supportExternalTimeUrl(state.externalTimeTracking) !== supportExternalTimeUrl(external)) {
      generation++; state.busy = false; state.externalTimeTracking = external; state.options = null; state.report = null; emit();
    }
    return true;
  };
  const operation = async fn => {
    if (!identity || state.busy) return null;
    const stamp = generation; state.busy = true; state.error = ""; state.validationError = null; emit();
    try { return await fn(stamp); }
    catch (error) { if (current(stamp)) {
      if (Array.isArray(error.validationFields)) state.validationError = { message: error.message, fields: error.validationFields };
      else state.error = error.message || "Report could not be verified.";
      if ([401, 403].includes(error.status)) { state.report = null; onAccessLost(error); } } return null; }
    finally { if (current(stamp)) { state.busy = false; emit(); } }
  };
  const load = () => operation(async stamp => {
    const value = await request("/api/support/time-reports");
    if (!current(stamp)) return;
    if (value.erpUser !== identity.erpUser || value.erpSite !== identity.erpSite || !Array.isArray(value.scopes) ||
        value.scopes.some(scope => scope === "TEAM" && !identity.isAdmin)) failure("Report identity could not be verified.");
    state.options = value;
    if (value.available !== true) state.report = null;
    if (Object.hasOwn(value, "externalTimeTracking")) state.externalTimeTracking = supportExternalTimeUrl(value.externalTimeTracking) ? clone(value.externalTimeTracking) : null;
    emit(); return value;
  });
  const normalize = input => {
    const filters = { scope: input.scope === "TEAM" ? "TEAM" : "OWN", from: String(input.from || ""), to: String(input.to || "") };
    if (filters.scope === "TEAM" && !identity?.isAdmin) failure("Team reports require current Admin access.");
    for (const key of ["userIds", "projectIds", "taskIds", "applicationIds", "categories", "states"]) {
      filters[key] = [...new Set(Array.isArray(input[key]) ? input[key] : list(input[key]))].sort();
    }
    // Retain the entered range and filters so validation never silently resets the form.
    state.filters = clone(filters);
    const invalidDates = ["from", "to"].filter(key => !validCalendarDate(filters[key]));
    if (invalidDates.length) validationFailure("Choose valid From and To calendar dates.", invalidDates);
    if (filters.from > filters.to) validationFailure("From date must be on or before To date.", ["from", "to"]);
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
    state.report = clone(result); state.filters = clone(result.filters); state.error = ""; state.validationError = null; emit(); return true;
  };
  const exportReport = format => operation(async stamp => {
    const report = state.report;
    if (!report || !["CSV", "PDF"].includes(format)) failure("Load a complete report before exporting.");
    const result = await download("/api/support/time-reports/export", { reportId: report.reportId, reportHash: report.reportHash, format });
    if (!current(stamp)) return;
    if (result.reportHash !== report.reportHash || !result.blob) failure("Export does not match the displayed report.");
    const saved = await onDownload(result.blob, "support-time-" + report.filters.from + "-" + report.filters.to + "." + format.toLowerCase());
    if (!current(stamp)) return;
    return saved?.state !== "canceled";
  });
  return Object.freeze({ setIdentity, clear, load, query, acceptReport, exportReport, getState: () => clone(state) });
}

export function renderSupportReports(state) {
  if (!state?.authorized) return "";
  const busy = state.busy ? " disabled" : "";
  const refresh = '<button type="button" class="sp-plain-btn" data-time-report-refresh' + busy + '>Refresh reports</button>';
  const heading = { id: "reports", title: "Time Reports", eyebrow: "Work insights", iconName: "clock",
    description: "Review time by task, project and application.", actions: refresh };
  const external = state.options?.externalTimeTracking || state.externalTimeTracking;
  const externalUrl = supportExternalTimeUrl(external);
  const validation = state.validationError;
  const error = (validation ? '<div class="support-staff-notice support-staff-notice--error" role="alert" id="support-report-validation"><strong>' +
    esc(validation.message) + '</strong></div>' : "") + renderSupportStaffError(state.error, "Your report couldn't be refreshed.");
  if (state.options?.available !== true) {
    const body = error + (state.busy && !state.options && !externalUrl
      ? '<section class="sp-panel"><p class="sp-empty" role="status" aria-live="polite">Loading report options…</p></section>'
      : renderSupportStaffUnavailable({
        title: externalUrl ? "Your time reports are in DevPulse" : state.options ? "Time reports aren't available here yet" : "Load your report options",
        description: externalUrl
          ? "View your existing time entries and reports in DevPulse. Reporting in Support will appear here when it is connected."
          : state.options ? "Time reports have not been enabled for this workspace. Use My Tasks to continue working, or ask your administrator about reporting access."
          : "Refresh reports to check which reporting options are available to your account.",
        externalTimeTracking: external, actionLabel: "Open DevPulse",
        notes: [externalUrl ? "Your existing time entries stay in DevPulse." : "Your time entries remain linked to their tasks and projects.", "Use the same ERP task and project references.", "No totals are shown until a complete report is available."],
      }));
    return renderSupportStaffPage({ ...heading, body });
  }
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
  const filter = state.filters || { scope: "OWN", from: today, to: today };
  const input = (name, label, type = "text", hint = "") => '<label>' + esc(label) +
    '<input name="' + name + '" type="' + type + '" value="' +
    esc(Array.isArray(filter[name]) ? filter[name].join(", ") : filter[name] || "") + '"' +
    (type === "date" ? " required" : "") +
    (validation?.fields?.includes(name) ? ' aria-invalid="true" aria-describedby="support-report-validation"' :
      hint ? ' aria-describedby="report-' + name + '-hint"' : "") + busy + '>' +
    (hint ? '<small id="report-' + name + '-hint">' + esc(hint) + '</small>' : "") + '</label>';
  const primary = '<div class="support-staff-form-grid"><label>Report scope<select name="scope"' + busy + '>' +
    '<option value="OWN"' + (filter.scope === "OWN" ? " selected" : "") + '>My time</option>' +
    (state.admin ? '<option value="TEAM"' + (filter.scope === "TEAM" ? " selected" : "") + '>Team time</option>' : "") +
    '</select></label>' + input("from", "From · Dubai time", "date") + input("to", "To · Dubai time", "date") + '</div>';
  const advanced = '<details><summary>Filter by task, project or application</summary><div class="support-staff-form-grid">' +
    (state.admin ? input("userIds", "ERP users", "text", "Optional exact user IDs, separated by commas") : "") +
    input("projectIds", "Projects", "text", "Optional exact IDs, separated by commas") +
    input("taskIds", "Tasks", "text", "Optional exact IDs, separated by commas") +
    input("applicationIds", "Applications", "text", "Optional application IDs, separated by commas") +
    '<label>Application category<select name="categories"' + busy + '><option value="">All categories</option>' +
    (state.options.categories || []).map(category => '<option value="' + esc(category) + '"' +
      ((filter.categories || []).includes(category) ? " selected" : "") + '>' + esc(category) + '</option>').join("") +
    '</select></label><label>Time state<select name="states"' + busy + '><option value="">All states</option>' +
    ["DRAFT", "SUBMITTED", "PENDING", "NEEDS_REVIEW"].map(value => '<option value="' + value + '"' +
      ((filter.states || []).includes(value) ? " selected" : "") + '>' + value.replaceAll("_", " ") + '</option>').join("") +
    '</select></label></div></details>';
  const form = '<section class="sp-panel"><div class="sp-panel-head"><div><h2>Report filters</h2>' +
    '<p>Choose a date range, then narrow the results if needed.</p></div><span class="support-staff-badge">Asia/Dubai</span></div>' +
    '<form data-time-report-query class="support-staff-form">' + primary + advanced +
    '<div class="support-staff-actions"><button type="submit" class="sp-plain-btn support-staff-primary"' +
    busy + '>Show report</button></div></form></section>';
  const report = state.report;
  let body = "";
  if (report) {
    const total = report.totals;
    const metrics = [["Recorded Draft", total.draftSeconds], ["Submitted", total.submittedSeconds],
      ["Pending", total.pendingSeconds], ["Needs Review", total.needsReviewSeconds]]
      .map(([label, value]) => '<div class="support-staff-metric"><span>' + label + '</span><strong>' + esc(seconds(value)) + '</strong></div>').join("");
    body = '<section class="sp-panel"><div class="sp-panel-head"><div><h2>Verified report</h2><p>' +
      esc(report.filters.from) + ' to ' + esc(report.filters.to) + ' · Asia/Dubai</p></div><div class="support-staff-actions">' +
      '<button type="button" class="sp-plain-btn" data-time-report-export="CSV"' + busy + '>Export CSV</button>' +
      '<button type="button" class="sp-plain-btn" data-time-report-export="PDF"' + busy + '>Export PDF</button></div></div>' +
      '<div class="support-staff-metrics">' + metrics + '</div>' +
      (report.entries.length ? '<div class="support-table-wrap"><table class="support-table"><thead><tr><th scope="col">User / Company</th><th scope="col">Project / Task</th>' +
        '<th scope="col">Application / Category</th><th scope="col">Draft</th><th scope="col">Submitted</th><th scope="col">Pending</th><th scope="col">Needs Review</th></tr></thead><tbody>' +
        report.entries.map(row => '<tr><td>' + esc(row.erpUser) + '<small>' + esc(row.company) + '</small></td><td>' + esc(row.projectId) +
          '<small>' + esc(row.taskId) + '</small></td><td>' + esc(row.application?.name || "Unclassified") + '<small>' +
          esc(row.application?.category || "—") + '</small></td><td>' + esc(seconds(row.draftSeconds)) + '</td><td>' +
          esc(seconds(row.submittedSeconds)) + '</td><td>' + esc(seconds(row.pendingSeconds)) + '</td><td>' +
          esc(seconds(row.needsReviewSeconds)) + '</td></tr>').join("") + '</tbody></table></div>'
        : '<p class="sp-empty">No time matches these verified filters.</p>') +
      (report.hasUnvalidatedTime ? '<div class="support-staff-notice support-staff-notice--warning" role="status"><strong>Some time entries need verification</strong><p>' +
        esc(report.exceptions?.length || 0) + ' request(s) are still awaiting validation.</p><details><summary>View affected requests</summary><ul>' +
        (report.exceptions || []).map(item => '<li>' + esc(item.erpUser) + ' · ' + esc(item.requestId) + ' · reported ' +
          esc(seconds(item.reportedSeconds)) + ' · ' + esc(item.errorCode) + '</li>').join("") + '</ul></details></div>' : "") +
      '<details class="support-staff-details"><summary>Report details</summary><p>Generated ' + esc(report.generatedAt) +
      '</p><p>Native verified total: ' + esc(seconds(total.seconds)) + ' · ERP stored conversion: ' + esc(seconds(total.erpStoredSeconds)) +
      ' · Rounding difference: ' + esc(seconds(total.erpRoundingDifferenceSeconds)) + '</p><p>Report reference: ' + esc(report.reportHash) + '</p></details></section>';
  } else body = '<section class="sp-panel"><p class="sp-empty">Choose your filters and select Show report to view verified time.</p></section>';
  return renderSupportStaffPage({ ...heading, body: error + form + body });
}
