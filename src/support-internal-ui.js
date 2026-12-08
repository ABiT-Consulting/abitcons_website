import { supportWorkspaceAccess, supportExternalTimeUrl } from "./support-staff-ui.js";

const escape = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const text = value => String(value ?? "").trim();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const stages = {
  creation: ["PENDING", "CREATING", "CREATED", "UNCERTAIN", "CONFLICT"],
  binding: ["PENDING", "BOUND", "FAILED"],
  assignment: ["PENDING", "CONFIRMED", "FAILED"],
  timer: ["NOT_REQUESTED", "PENDING", "STARTED", "UNCERTAIN"],
};
const retryLabels = { create: "Retry task creation", assignment: "Retry application link and assignment", start: "Retry timer start", reconcile: "Reconcile request" };
const blankState = () => ({
  authorized: false, identity: null, options: null, draft: null, submission: null, outcome: null,
  knownTaskId: null, loading: false, busy: false, unknown: false, notFound: false, error: "", notice: "", recoveryError: "",
});

export function canCreateSupportInternalTask(identity) {
  return supportWorkspaceAccess(identity).canCreateInternalTask && Boolean(text(identity?.erpUser));
}

export function internalApplicationsForProject(options, projectId) {
  const project = options?.projects?.find(item => item.id === projectId);
  return project ? (options.applications || []).filter(application =>
    !application.isSystem && application.state === "ACTIVE" && application.company === project.company &&
    Array.isArray(application.projectIds) && application.projectIds.includes(projectId)) : [];
}

export function canStartSupportInternalTask(identity, options, assignee) {
  return canCreateSupportInternalTask(identity) && options?.timerAvailable === true &&
    identity.capabilities.includes("staff:time:record") && assignee === identity.erpUser;
}

export function buildSupportInternalPayload(values, identity, options, requestId, start = false) {
  if (!canCreateSupportInternalTask(identity)) throw new Error("Internal task creation requires current Staff access.");
  if (options?.creationAvailable !== true) throw new Error(options?.unavailableReason || "Internal task creation is unavailable in this workspace.");
  if (!uuidPattern.test(requestId)) throw new Error("The request reference could not be verified. Reload before creating a task.");
  const subject = text(values.subject);
  const details = text(values.details);
  const projectId = text(values.projectId);
  const applicationId = text(values.applicationId);
  const priority = text(values.priority) || "Medium";
  const dueDate = text(values.dueDate) || null;
  const assignee = text(values.assignee) || identity.erpUser;
  if (subject.length < 4 || subject.length > 180) throw new Error("Subject must contain 4–180 characters.");
  if (details.length > 10000) throw new Error("Details must not exceed 10,000 characters.");
  if (!["Low", "Medium", "High", "Urgent"].includes(priority)) throw new Error("Select an available priority.");
  if (dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(Date.parse(dueDate)) || new Date(dueDate).toISOString().slice(0, 10) !== dueDate)) {
    throw new Error("Due date must be a valid date.");
  }
  if (!options.projects?.some(item => item.id === projectId)) throw new Error("Select a project available to your ERP account.");
  if (!internalApplicationsForProject(options, projectId).some(item => item.id === applicationId)) {
    throw new Error("Select an active application linked to this project.");
  }
  if (supportWorkspaceAccess(identity).isAdmin) {
    if (!options.assignees?.some(item => item.erpUser === assignee)) throw new Error("Select an eligible Staff or Admin assignee.");
  } else if (assignee !== identity.erpUser) {
    throw new Error("Your internal task must be assigned to your own ERP account.");
  }
  if (start && !canStartSupportInternalTask(identity, options, assignee)) {
    throw new Error("Timer start is unavailable for this assignment. Use Create Only.");
  }
  return { requestId, subject, details, projectId, applicationId, priority, dueDate, assignee, start: start === true };
}

function pendingCreationCanRetry(result, knownTaskId) {
  return !knownTaskId && result?.taskId === null && result.creation?.status === "PENDING" &&
    result.binding?.status === "PENDING" && result.assignment?.status === "PENDING" &&
    result.assignment.creatorAssigned !== true && ["NOT_REQUESTED", "PENDING"].includes(result.timer?.status) &&
    !result.timer.id && !result.timer.outcome && result.timer.verified !== true &&
    result.retryActions?.length === 1 && result.retryActions[0] === "create";
}

function verifiedOutcome(result, requestId, knownTaskId) {
  if (!result || result.requestId !== requestId || !Object.entries(stages).every(([key, allowed]) => allowed.includes(result[key]?.status)) ||
      !Array.isArray(result.retryActions) || result.retryActions.some(action => !Object.hasOwn(retryLabels, action)) ||
      (result.taskId !== null && (typeof result.taskId !== "string" || !result.taskId.trim())) ||
      (result.creation.status === "CREATED" && !result.taskId) || (knownTaskId && result.taskId !== knownTaskId) ||
      (result.retryActions.includes("create") && !pendingCreationCanRetry(result, knownTaskId)) ||
      (result.timer.outcome === "NOT_STARTED" && (result.timer.status !== "PENDING" || result.timer.verified !== true || result.timer.id))) {
    throw new Error("The task result could not be verified. Check the same request’s status before continuing.");
  }
  return result;
}

function internalRetryAllowed(state, action) {
  if (!state.outcome?.retryActions?.includes(action) || state.options?.creationAvailable !== true || state.unknown) return false;
  if (action === "create") {
    if (!pendingCreationCanRetry(state.outcome, state.knownTaskId) || !state.submission) return false;
    try {
      const checked = buildSupportInternalPayload(state.submission, state.identity, state.options,
        state.submission.requestId, state.submission.start);
      return Object.keys(checked).every(key => checked[key] === state.submission[key]);
    } catch { return false; }
  }
  if (action === "start") return canStartSupportInternalTask(state.identity, state.options, state.submission?.assignee);
  if (action === "assignment") return supportWorkspaceAccess(state.identity).isAdmin
    ? state.options.assignees.some(item => item.erpUser === state.submission?.assignee)
    : state.submission?.assignee === state.identity.erpUser;
  return action === "reconcile";
}

export function internalOutcomeFinished(outcome) {
  return outcome?.creation?.status === "CREATED" && outcome.binding?.status === "BOUND" &&
    outcome.assignment?.status === "CONFIRMED" && (["NOT_REQUESTED", "STARTED"].includes(outcome.timer?.status) ||
      outcome.timer?.status === "PENDING" && outcome.timer.outcome === "NOT_STARTED" && outcome.timer.verified === true && !outcome.timer.id);
}

export function createSupportInternalController({
  request, storage, onChange = () => {}, onAccessLost = () => {}, onOutcome = () => {},
  newRequestId = () => globalThis.crypto.randomUUID(),
}) {
  let state = blankState();
  let generation = 0;
  let session = "";
  let principal = "";
  let kind = "";
  const recoveryKey = user => "abit-support-internal-request:" + encodeURIComponent(user);
  const copy = value => value ? { ...value } : null;
  const snapshot = () => ({ ...state, draft: copy(state.draft), submission: copy(state.submission) });
  const publish = () => onChange(snapshot());
  const current = version => version === generation && state.authorized;
  const persist = () => {
    if (!state.submission) return;
    if (!storage?.setItem) throw new Error("This browser cannot preserve a submitted request. Session storage is required before creating an internal task.");
    storage.setItem(recoveryKey(principal), JSON.stringify({
      version: 1, erpUser: principal, payload: state.submission, taskId: state.knownTaskId,
    }));
  };
  const restore = () => {
    if (!storage?.getItem) return;
    try {
      const saved = JSON.parse(storage.getItem(recoveryKey(principal)) || "null");
      if (!saved) return;
      if (saved.version !== 1 || saved.erpUser !== principal || !uuidPattern.test(saved.payload?.requestId)) throw new Error("Invalid recovery data");
      const allowed = ["requestId", "subject", "details", "projectId", "applicationId", "priority", "dueDate", "assignee", "start"];
      if (Object.keys(saved.payload).some(key => !allowed.includes(key)) || allowed.some(key => !Object.hasOwn(saved.payload, key)) ||
          !["subject", "details", "projectId", "applicationId", "priority", "assignee"].every(key => typeof saved.payload[key] === "string") ||
          typeof saved.payload.start !== "boolean" || (saved.payload.dueDate !== null && typeof saved.payload.dueDate !== "string")) throw new Error("Invalid recovery payload");
      state.submission = copy(saved.payload);
      state.draft = copy(saved.payload);
      state.knownTaskId = typeof saved.taskId === "string" && saved.taskId.trim() ? saved.taskId : null;
      state.unknown = true;
      state.notice = "A submitted request was recovered. Check its status before continuing.";
    } catch {
      state.recoveryError = "Browser request recovery could not be verified. Do not recreate an uncertain task; check its request reference with support.";
    }
  };
  const deny = error => {
    controller.setIdentity(null, "");
    onAccessLost(error);
  };
  const rememberOutcome = result => {
    state.outcome = verifiedOutcome(result, state.submission.requestId, state.knownTaskId);
    state.knownTaskId = state.outcome.taskId || state.knownTaskId;
    state.unknown = false; state.notFound = false; state.error = ""; state.notice = "";
    try { persist(); } catch { state.notice = "The result is available, but browser recovery could not be refreshed. Keep this request reference."; }
    onOutcome(state.outcome);
  };
  const retainedOutcomeError = error => error?.message || (state.knownTaskId
    ? "The task exists, but a follow-up step needs attention."
    : "Task creation needs attention. Keep this request reference and use only its available retry action.");
  const retainErrorOutcome = error => {
    if (!error?.result) return false;
    try { rememberOutcome(error.result); return true; }
    catch { return false; }
  };
  const freshDraft = () => {
    const requestId = newRequestId();
    if (!uuidPattern.test(requestId)) throw new Error("This browser could not create a secure request reference.");
    return { requestId, subject: "", details: "", projectId: "", applicationId: "", priority: "Medium",
      dueDate: null, assignee: principal, start: false };
  };
  const checkOriginalPayload = () => {
    const payload = state.submission;
    const checked = buildSupportInternalPayload(payload, state.identity, state.options, payload.requestId, payload.start);
    if (Object.keys(checked).some(key => checked[key] !== payload[key])) throw new Error("The original request no longer matches current permissions or options. Its reference must be reconciled before any change.");
  };
  const controller = {
    getState: snapshot,
    setIdentity(identity, sessionKey) {
      const authorized = canCreateSupportInternalTask(identity) && Boolean(sessionKey);
      const nextPrincipal = authorized ? identity.erpUser : "";
      const nextKind = authorized ? supportWorkspaceAccess(identity).kind : "";
      const nextSession = authorized ? sessionKey : "";
      if (principal === nextPrincipal && kind === nextKind && session === nextSession && state.authorized === authorized) {
        const claimsChanged = JSON.stringify(state.identity?.capabilities) !== JSON.stringify(identity?.capabilities);
        state.identity = authorized ? identity : null;
        if (claimsChanged) publish();
        return authorized;
      }
      generation += 1;
      principal = nextPrincipal; kind = nextKind; session = nextSession;
      state = { ...blankState(), authorized, identity: authorized ? identity : null };
      if (authorized) restore();
      publish();
      return authorized;
    },
    async load() {
      if (!state.authorized || state.loading || state.busy) return false;
      const version = generation;
      let loaded = false;
      state.loading = true; state.error = "";
      publish();
      try {
        const options = await request("/api/support/internal-task-options");
        if (!current(version)) return false;
        if (!canCreateSupportInternalTask(options) || options.erpUser !== principal || supportWorkspaceAccess(options).kind !== kind) {
          throw Object.assign(new Error("Internal task permissions changed. Refresh your workspace."), { status: 403 });
        }
        if (!["projects", "applications", "assignees"].every(key => Array.isArray(options[key])) ||
            typeof options.timerAvailable !== "boolean" || typeof options.creationAvailable !== "boolean" ||
            (options.catalog && options.catalog.erpUser !== principal)) throw new Error("Internal task options could not be verified. Refresh and retry.");
        state.options = options;
        state.identity = { ...state.identity, roles: options.roles, capabilities: options.capabilities };
        if (!state.draft && !state.recoveryError) state.draft = freshDraft();
        loaded = true;
      } catch (error) {
        if (!current(version)) return false;
        if ([401, 403].includes(error?.status)) { deny(error); return false; }
        state.error = error?.message || "Internal task options could not be loaded.";
      } finally {
        if (current(version)) { state.loading = false; publish(); }
      }
      if (loaded && current(version) && state.submission) await controller.checkStatus();
      return loaded;
    },
    change(values) {
      if (!state.authorized || !state.draft || state.submission || state.loading || state.busy) return false;
      const projectChanged = values.projectId !== undefined && values.projectId !== state.draft.projectId;
      state.draft = { ...state.draft, ...values, requestId: state.draft.requestId,
        assignee: kind === "Admin" ? text(values.assignee ?? state.draft.assignee) : principal };
      if (projectChanged && !internalApplicationsForProject(state.options, state.draft.projectId).some(item => item.id === state.draft.applicationId)) {
        state.draft.applicationId = "";
      }
      publish();
      return true;
    },
    async submit(values, start = false) {
      if (!state.authorized || !state.options || !state.draft || state.submission || state.loading || state.busy || state.recoveryError) return false;
      try {
        state.draft = { ...state.draft, ...values, requestId: state.draft.requestId };
        state.submission = buildSupportInternalPayload(state.draft, state.identity, state.options, state.draft.requestId, start);
        state.draft = copy(state.submission);
        persist();
      } catch (error) {
        state.submission = null;
        state.error = error?.message || "The request could not be prepared safely.";
        publish();
        return false;
      }
      return controller.sendOriginal();
    },
    async sendOriginal() {
      if (!state.authorized || !state.submission || state.loading || state.busy || state.knownTaskId || state.outcome) return false;
      // This is callable only for the first persisted submission or after a
      // status read established that no durable record exists for the same key.
      if (state.unknown && !state.notFound) return false;
      try { checkOriginalPayload(); }
      catch (error) { state.error = error.message; publish(); return false; }
      const version = generation;
      state.busy = true; state.error = ""; state.notice = ""; state.notFound = false;
      publish();
      try {
        const result = await request("/api/support/internal-tasks", { method: "POST", payload: copy(state.submission) });
        if (!current(version)) return false;
        rememberOutcome(result);
        return true;
      } catch (error) {
        if (!current(version)) return false;
        const receipt = retainErrorOutcome(error);
        if (error?.status === 401 || (error?.status === 403 && !receipt)) { deny(error); return false; }
        if (receipt) { state.error = retainedOutcomeError(error); return false; }
        state.unknown = true;
        state.error = "Creation has not been confirmed. Check the status of this same request before retrying. " + (error?.message || "");
        return false;
      } finally {
        if (current(version)) { state.busy = false; publish(); }
      }
    },
    async checkStatus() {
      if (!state.authorized || !state.submission || state.loading || state.busy) return false;
      const version = generation;
      state.busy = true; state.error = ""; state.notice = "";
      publish();
      try {
        const result = await request("/api/support/internal-tasks/" + encodeURIComponent(state.submission.requestId));
        if (!current(version)) return false;
        rememberOutcome(result);
        return true;
      } catch (error) {
        if (!current(version)) return false;
        const receipt = retainErrorOutcome(error);
        if (error?.status === 401 || (error?.status === 403 && !receipt)) { deny(error); return false; }
        if (receipt) { state.error = retainedOutcomeError(error); return false; }
        state.unknown = true;
        if (error?.status === 404) {
          state.notFound = !state.knownTaskId;
          state.error = state.knownTaskId
            ? "A task ID was previously confirmed, but its request record is unavailable. Do not create another task; ask support to reconcile this request."
            : "No durable record was found for this request. You may retry the original submission with the same reference and unchanged details.";
        } else state.error = "Request status is unavailable. Keep this reference and check again; do not recreate the task.";
        return false;
      } finally {
        if (current(version)) { state.busy = false; publish(); }
      }
    },
    async retry(action) {
      if (!state.authorized || !state.submission || !state.outcome || state.loading || state.busy ||
          !internalRetryAllowed(state, action)) return false;
      const version = generation;
      state.busy = true; state.error = ""; state.notice = "";
      publish();
      try {
        const result = await request("/api/support/internal-tasks/" + encodeURIComponent(state.submission.requestId) + "/retry",
          { method: "POST", payload: { action } });
        if (!current(version)) return false;
        rememberOutcome(result);
        return true;
      } catch (error) {
        if (!current(version)) return false;
        const receipt = retainErrorOutcome(error);
        if (error?.status === 401 || (error?.status === 403 && !receipt)) { deny(error); return false; }
        if (receipt) { state.error = retainedOutcomeError(error); return false; }
        state.unknown = true;
        state.error = action === "create"
          ? "Task creation is not confirmed. The original request reference is retained. Check status before retrying."
          : "The " + (action === "start" ? "timer start" : action) + " result is not confirmed. The existing task and request reference are retained. Check status before retrying.";
        return false;
      } finally {
        if (current(version)) { state.busy = false; publish(); }
      }
    },
    newDraft() {
      if (!state.authorized || state.loading || state.busy || state.unknown || state.recoveryError || (state.submission && !internalOutcomeFinished(state.outcome))) return false;
      try {
        if (state.submission) storage?.removeItem?.(recoveryKey(principal));
        state = { ...blankState(), authorized: true, identity: state.identity, options: state.options, draft: freshDraft() };
        publish();
        return true;
      } catch {
        state.error = "The completed request could not be cleared safely. Keep its reference before starting another task.";
        publish();
        return false;
      }
    },
  };
  return controller;
}

const selectOptions = (rows, selected, valueKey, labelKey, placeholder) =>
  '<option value="">' + escape(placeholder) + "</option>" + rows.map(item =>
    '<option value="' + escape(item[valueKey]) + '"' + (item[valueKey] === selected ? " selected" : "") + ">" +
    escape(item[labelKey] || item[valueKey]) + "</option>").join("");
const stageLabel = value => text(value).toLowerCase().replace(/_/g, " ");

function renderSupportInternalTaskBody(state) {
  if (!state?.authorized) return "";
  const options = state.options;
  const externalUrl = supportWorkspaceAccess(state.identity).canRecordTime
    ? supportExternalTimeUrl(options?.externalTimeTracking) : "";
  const draft = state.draft;
  const busy = state.loading || state.busy;
  const disabled = condition => condition ? " disabled" : "";
  const outcome = state.outcome;
  let result = "";
  if (state.submission) {
    result = '<section class="sp-panel" aria-labelledby="support-internal-result"><div class="sp-panel-head"><div><h3 id="support-internal-result">' +
      (outcome?.creation.status === "CREATED" ? "Task created: " + escape(state.knownTaskId) : "Task creation is not yet confirmed") +
      "</h3><p>Request reference: " + escape(state.submission.requestId) + "</p>" +
      (state.knownTaskId && outcome?.creation.status !== "CREATED" ? "<p>Previously reported task ID: " + escape(state.knownTaskId) + "</p>" : "") +
      (outcome?.message ? "<p>" + escape(outcome.message) + "</p>" : "") + "</div></div>" +
      (outcome ? '<div class="sp-scroll"><table class="sp-table"><caption>Creation and follow-up results</caption><thead><tr><th scope="col">Stage</th><th scope="col">Status</th><th scope="col">Details</th></tr></thead><tbody>' +
        [["creation", "Task creation"], ["binding", "Application link"], ["assignment", "Assignment"], ["timer", "Timer"]].map(([key, label]) =>
          "<tr><td>" + label + "</td><td>" + escape(stageLabel(key === "timer" && outcome[key].outcome === "NOT_STARTED" ? "NOT_STARTED" : outcome[key].status)) + "</td><td>" + escape(outcome[key].error || "—") + "</td></tr>").join("") +
        "</tbody></table></div>" : "") +
      '<button type="button" class="sp-plain-btn" data-internal-status' + disabled(busy) + ">Check request status</button> " +
      (state.notFound && !state.knownTaskId ? '<button type="button" class="sp-plain-btn" data-internal-resubmit' +
        disabled(busy || options?.creationAvailable !== true) + ">Retry original submission</button> " : "") +
      (outcome?.retryActions || []).map(action => '<button type="button" class="sp-plain-btn" data-internal-retry="' + escape(action) + '"' +
        disabled(busy || !internalRetryAllowed(state, action)) + ">" + escape(retryLabels[action]) + "</button> ").join("") +
      (outcome?.retryActions?.includes("start") && !canStartSupportInternalTask(state.identity, options, state.submission.assignee)
        ? '<p class="support-field-hint" role="status">Timer start is unavailable for this assignment. The task and request reference are retained.</p>' : "") +
      (internalOutcomeFinished(outcome) && !state.unknown ? '<button type="button" class="sp-plain-btn" data-internal-new' + disabled(busy) + ">Create another internal task</button> " : "") +
      '<button type="button" class="sp-plain-btn" data-internal-my-tasks' + disabled(busy) + ">View My Tasks</button></section>";
  }
  let form = "";
  if (options && draft) {
    const applications = internalApplicationsForProject(options, draft.projectId);
    const isAdmin = supportWorkspaceAccess(state.identity).isAdmin;
    const canStart = canStartSupportInternalTask(state.identity, options, draft.assignee);
    const timerReason = options.timerAvailable !== true ? (externalUrl
      ? "Create the task here, then select the same ERP task in DevPulse to record time."
      : "Timer start is unavailable in this workspace. Use Create Only.") :
      draft.assignee !== state.identity.erpUser ? "A timer can be started only for a task assigned to your own account. Use Create Only." :
      "Timer start is not permitted for your current account. Use Create Only.";
    form = '<section class="sp-panel"><div class="sp-panel-head"><div><h3>Internal task details</h3><p>Internal tasks remain outside Client access.</p>' +
      (options.catalog ? "<p>Assignment catalog revision: " + escape(options.catalog.revision || "Unavailable") + " · " +
        escape(options.catalog.status) + " / " + escape(options.catalog.freshness) + "</p>" : "") +
      '</div></div><form class="support-ticket-form support-ticket-form--app" data-internal-task-form><fieldset' +
      disabled(busy || Boolean(state.submission) || options.creationAvailable !== true) + '><legend>Task details</legend><div class="support-form-grid">' +
      '<label>Subject<input name="subject" value="' + escape(draft.subject) + '" minlength="4" maxlength="180" required></label>' +
      '<label>Project<select name="projectId" required>' + selectOptions(options.projects, draft.projectId, "id", "name", "Select project") + "</select></label>" +
      '<label>Application<select name="applicationId" required>' + selectOptions(applications, draft.applicationId, "id", "name", "Select linked application") +
      "</select><span class=\"support-field-hint\">" + (!draft.projectId ? "Select a project first." : !applications.length ?
        "No active application is linked to this project. Ask an Admin to review the application register." : "Only active applications linked to this project are available.") +
      "</span></label>" +
      (isAdmin ? '<label>Assignee<select name="assignee" required>' + selectOptions(options.assignees, draft.assignee, "erpUser", "fullName", "Select assignee") + "</select></label>" :
        '<label>Assignee<input value="' + escape(state.identity.erpUser) + '" readonly><span class="support-field-hint">Assigned to your own ERP account.</span></label>') +
      '<label>Priority<select name="priority">' + ["Low", "Medium", "High", "Urgent"].map(priority =>
        '<option value="' + priority + '"' + (draft.priority === priority ? " selected" : "") + ">" + priority + "</option>").join("") + "</select></label>" +
      '<label>Due date<input type="date" name="dueDate" value="' + escape(draft.dueDate || "") + '"></label></div>' +
      '<label>Details<textarea name="details" maxlength="10000" rows="5">' + escape(draft.details) + "</textarea></label>" +
      (!state.submission ? '<button class="btn primary" type="submit" name="createAction" value="only">Create Only</button> ' +
        (canStart ? '<button class="btn primary" type="submit" name="createAction" value="start">Create &amp; Start</button>' :
          '<p class="support-field-hint" role="status">' + escape(timerReason) + "</p>") : "") +
      "</fieldset></form></section>";
  }
  return '<div class="support-view-heading"><div><p class="eyebrow">My work</p><h3>New Internal Task</h3></div>' +
    '<button type="button" class="sp-plain-btn" data-internal-refresh' + disabled(busy) + ">Refresh options</button></div>" +
    (busy ? '<p class="sp-empty" role="status" aria-live="polite">' + (state.loading ? "Loading internal task options…" : "Checking task request…") + "</p>" : "") +
    (state.error || state.recoveryError ? '<div class="support-alert is-error" role="alert">' + escape(state.error || state.recoveryError) + "</div>" : "") +
    (state.notice ? '<p class="support-alert" role="status">' + escape(state.notice) + "</p>" : "") +
    (options?.creationAvailable === false ? '<p class="support-alert" role="status">' +
      escape(options.unavailableReason || "Internal task creation is unavailable in this workspace.") + "</p>" : "") +
    (externalUrl ? '<p><a class="sp-plain-btn" href="' + externalUrl +
      '" target="_blank" rel="noopener noreferrer">Open DevPulse time tracking</a></p>' : "") +
    result + form;
}

export function renderSupportInternalTask(state) {
  if (!state?.authorized) return "";
  return '<div class="support-staff-screen" data-support-staff-screen="internal-task">' + renderSupportInternalTaskBody(state) + '</div>';
}
