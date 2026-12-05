import { supportWorkspaceAccess, supportExternalTimeUrl, renderSupportStaffPage, renderSupportStaffError, renderSupportStaffUnavailable } from "./support-staff-ui.js";
const esc = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const blank = () => ({ authorized: false, busy: false, options: null, text: "", channel: "text",
  recording: false, language: "en-US", pending: null, receipt: null, notExecuted: null, recoveryRequestId: "", error: "", notice: "", externalTimeTracking: null });
const notExecutedReasons = Object.freeze({
  PLANNING_EXPIRED: { title: "Planning expired", message: "Planning did not finish in time. No action was run. Start a new request when ready." },
  PLAN_VALIDATION_FAILED: { title: "Request was not run", message: "The proposed plan failed validation. Correct the request and start a new request." },
  PRE_EXECUTION_VALIDATION_FAILED: { title: "Request was not run", message: "The request failed validation before execution. Review the current task and use a new request or the manual controls." },
  PLANNING_FAILED: { title: "Request was not run", message: "The planner could not prepare this request. No action was run. Start a new request or use the manual controls." },
});
const verifiedNonexecution = (receipt, identity) => {
  const result = receipt?.result;
  if (!result || result.outcome !== "NOT_EXECUTED" && result.executionNotDispatched === undefined) return null;
  if (receipt.state !== "UNCERTAIN" || result.outcome !== "NOT_EXECUTED" || result.executionNotDispatched !== true ||
      result.verified === true || result.erpSite !== identity?.erpSite || result.erpUser !== identity?.erpUser ||
      result.requestId !== receipt.requestId || !Object.hasOwn(notExecutedReasons, result.reasonCode) ||
      typeof result.message !== "string" || !result.message.trim() || result.message.length > 500)
    throw new Error("The nonexecution outcome could not be verified. Keep the original request and check its receipt.");
  return { ...notExecutedReasons[result.reasonCode], reasonCode: result.reasonCode };
};
export function createSupportCommandController({ request, randomId = () => crypto.randomUUID(),
  onChange = () => {}, onAccessLost = () => {}, onResult = () => {} } = {}) {
  let identity = null, session = "", generation = 0, state = blank();
  const emit = () => onChange(structuredClone(state));
  const current = stamp => identity && stamp === generation;
  const clear = () => { generation++; identity = null; session = ""; state = blank(); emit(); };
  const setIdentity = (value, token) => {
    const access = supportWorkspaceAccess(value);
    if (!access.canRecordTime || !value?.erpUser || !value.erpSite || !token) { clear(); return false; }
    const external = supportExternalTimeUrl(value.externalTimeTracking) ? structuredClone(value.externalTimeTracking) : null;
    if (identity?.erpUser !== value.erpUser || identity?.erpSite !== value.erpSite ||
        identity?.admin !== access.isAdmin || session !== token) {
      clear(); identity = { erpUser: value.erpUser, erpSite: value.erpSite, admin: access.isAdmin }; session = token;
      state.authorized = true; state.externalTimeTracking = external; emit();
    } else if (supportExternalTimeUrl(state.externalTimeTracking) !== supportExternalTimeUrl(external)) {
      generation++; state.busy = false; state.externalTimeTracking = external; state.options = null; state.recording = false; emit();
    }
    return true;
  };
  const operation = async fn => {
    if (!identity || state.busy) return null;
    const stamp = generation; state.busy = true; state.error = ""; emit();
    try { return await fn(stamp); }
    catch (error) {
      if (current(stamp)) {
        state.error = error.message || "The command is not verified. Use the manual controls.";
        if ([401, 403].includes(error.status)) onAccessLost(error);
      }
      return null;
    } finally { if (current(stamp)) { state.busy = false; emit(); } }
  };
  const accept = (value, { expectedRequestId = state.pending?.requestId, recovered = false } = {}) => {
    if (!value || value.requestId !== expectedRequestId ||
        !["PLANNING", "PLANNED", "CLARIFY", "UNCERTAIN", "EXECUTING", "PENDING", "COMPLETED"].includes(value.state)) {
      throw new Error("The exact command receipt could not be verified.");
    }
    if (["PLANNED", "COMPLETED"].includes(value.state) && (!value.plan || !/^[a-f0-9]{64}$/.test(value.planHash || ""))) {
      throw new Error("The proposed command is incomplete.");
    }
    if ((recovered || state.pending?.recoveryOnly) && value.state === "CLARIFY" &&
        (value.plan?.action !== "CLARIFY" || typeof value.plan.question !== "string" ||
          !value.plan.question.trim() || value.plan.question.length > 500 || !/^[a-f0-9]{64}$/.test(value.planHash || ""))) {
      throw new Error("The saved clarification is incomplete.");
    }
    if (state.receipt?.planHash && (value.planHash !== state.receipt.planHash ||
        JSON.stringify(value.plan) !== JSON.stringify(state.receipt.plan))) {
      throw new Error("The reviewed command plan or hash changed. Check the original receipt.");
    }
    const notExecuted = verifiedNonexecution(value, identity);
    if (["EXECUTING", "PENDING"].includes(state.receipt?.state) && value.state === "UNCERTAIN" && !notExecuted)
      throw new Error("Execution remains unconfirmed. Keep the original request and check its receipt.");
    if (value.state === "COMPLETED") {
      const result = value.result;
      if (result?.erpSite !== identity.erpSite || result.erpUser !== identity.erpUser ||
          (value.plan.action === "REPORT" ? result.complete !== true : result.verified !== true)) {
        throw new Error("Native command success could not be verified.");
      }
    }
    // A lookup adopts only a verified existing receipt. It never reconstructs the
    // original prompt or admits another Interpret submission under this ID.
    if (recovered) state.pending = { requestId: expectedRequestId, recoveryOnly: true };
    if (value.state === "COMPLETED") onResult(value);
    state.receipt = value; state.notExecuted = notExecuted; emit(); return value;
  };
  const load = () => operation(async stamp => {
    const value = await request("/api/support/commands");
    if (!current(stamp)) return;
    if (value.erpSite !== identity.erpSite || value.erpUser !== identity.erpUser || value.manualFallback !== true) {
      throw new Error("Assistant permissions could not be verified.");
    }
    state.options = value;
    if (Object.hasOwn(value, "externalTimeTracking")) state.externalTimeTracking = supportExternalTimeUrl(value.externalTimeTracking) ? structuredClone(value.externalTimeTracking) : null;
    emit(); return value;
  });
  const setText = (text, channel = "text", { notify = true } = {}) => {
    if (!identity || state.busy || state.pending) return false;
    state.text = String(text || "").slice(0, 6000); state.channel = channel === "voice" ? "voice" : "text";
    if (notify) emit(); return true;
  };
  const setRecoveryText = value => {
    if (!identity || state.busy || state.pending) return false;
    state.recoveryRequestId = String(value || "").slice(0, 90); return true;
  };
  const lookupAfterFailure = async (stamp, requestId) => {
    try {
      const value = await request("/api/support/commands/requests/" + encodeURIComponent(requestId));
      if (!current(stamp)) return null;
      return accept(value, { expectedRequestId: requestId });
    } catch (error) {
      if (current(stamp) && [401, 403].includes(error.status)) throw error;
      return null;
    }
  };
  const interpret = (text = state.text, channel = state.channel) => operation(async stamp => {
    if (state.pending?.recoveryOnly) throw new Error("This saved request is open for status checks. Use New request for a different command.");
    if (state.options?.available !== true) throw new Error("The existing Support relay is not configured. Manual controls remain available.");
    if (!String(text || "").trim() || String(text).length > 6000) throw new Error("Enter or record a clear command.");
    if (state.pending && (state.pending.text !== text || state.pending.channel !== channel)) {
      throw new Error("Check the original command receipt before changing its details.");
    }
    state.text = text; state.channel = channel;
    state.pending ||= { requestId: randomId(), text, channel }; emit();
    let result;
    try { result = await request("/api/support/commands/interpret", { method: "POST", payload: state.pending }); }
    catch (error) {
      if (!current(stamp)) return;
      if (![401, 403].includes(error.status)) {
        const recovered = await lookupAfterFailure(stamp, state.pending.requestId);
        if (recovered) return recovered;
      }
      throw error;
    }
    if (!current(stamp)) return;
    return accept(result);
  });
  const execute = () => operation(async stamp => {
    const receipt = state.receipt;
    if (!receipt || receipt.state !== "PLANNED") throw new Error("Review a verified proposed command first.");
    state.receipt = { ...receipt, state: "EXECUTING" }; emit();
    let result;
    try {
      result = await request("/api/support/commands/execute", { method: "POST", payload: {
        requestId: receipt.requestId, planHash: receipt.planHash, confirmed: receipt.confirmationRequired === true } });
    } catch (error) {
      if (!current(stamp)) return;
      state.receipt = { ...receipt, state: "PENDING" }; state.notExecuted = null; emit();
      if (![401, 403].includes(error.status)) {
        const recovered = await lookupAfterFailure(stamp, receipt.requestId);
        if (recovered) return recovered;
      }
      throw error;
    }
    if (!current(stamp)) return;
    try { return accept(result); }
    catch (error) { state.receipt = { ...receipt, state: "PENDING" }; state.notExecuted = null; emit(); throw error; }
  });
  const checkStatus = () => operation(async stamp => {
    if (!state.pending) return null;
    const result = await request("/api/support/commands/requests/" + encodeURIComponent(state.pending.requestId));
    if (!current(stamp)) return; return accept(result);
  });
  const recoverRequest = requestId => operation(async stamp => {
    if (state.options?.available !== true) throw new Error("Saved request lookup is not available in this workspace. Refresh availability or use the manual controls.");
    const id = typeof requestId === "string" ? requestId.trim() : "";
    if (!/^[A-Za-z0-9_-]{12,90}$/.test(id)) throw new Error("Enter a valid Request ID of 12–90 letters, numbers, hyphens or underscores.");
    if (state.pending && state.pending.requestId !== id) {
      throw new Error("Check the current request before opening a different saved request.");
    }
    state.recoveryRequestId = id; emit();
    const result = await request("/api/support/commands/requests/" + encodeURIComponent(id));
    if (!current(stamp)) return;
    return accept(result, { expectedRequestId: id, recovered: !state.pending });
  });
  const newRequest = () => {
    if (!identity || state.busy || ["EXECUTING", "PENDING", "PLANNING"].includes(state.receipt?.state)) return false;
    state.pending = null; state.receipt = null; state.notExecuted = null; state.recoveryRequestId = ""; state.text = ""; state.error = ""; state.notice = ""; emit(); return true;
  };
  return Object.freeze({ setIdentity, clear, load, setText, interpret, execute, checkStatus, recoverRequest, newRequest,
    language: value => { if (!state.recording && ["en-US", "ur-PK"].includes(value)) { state.language = value; emit(); } },
    recording: value => { state.recording = Boolean(value); emit(); },
    speechError: text => { state.recording = false; state.error = String(text); emit(); },
    setRecoveryText, getState: () => structuredClone(state) });
}

// Reuses the DevPulse browser speech path with an explicit second tap to stop.
// Audio/transcripts stay transient; no recorder, transcript or token is persisted.
export function createSupportSpeechCapture({ Recognition, onState = () => {}, onText = () => {}, onError = () => {} } = {}) {
  let active = null, text = "", stopping = false, epoch = 0;
  const abort = () => { epoch++; const old = active; active = null; text = ""; stopping = false;
    if (old) { try { old.abort(); } catch {} } onState(false); };
  const toggle = language => {
    if (active) {
      try { stopping = true; active.stop(); }
      catch { abort(); onError("Speech recording could not stop normally. Use text or the manual controls."); }
      return;
    }
    if (typeof Recognition !== "function") { onError("Speech is unavailable on this device. Type your command or use the manual controls."); return; }
    if (!["en-US", "ur-PK"].includes(language)) { onError("Choose English or Urdu speech input."); return; }
    const stamp = ++epoch;
    try {
      const rec = new Recognition(); active = rec; text = ""; stopping = false;
      rec.lang = language; rec.continuous = true; rec.interimResults = false;
      rec.onstart = () => { if (stamp === epoch) onState(true); };
      rec.onresult = event => {
        if (stamp !== epoch) return;
        for (let index = event.resultIndex || 0; index < event.results.length; index++) {
          if (event.results[index].isFinal !== false) text += (text ? " " : "") + String(event.results[index][0]?.transcript || "");
        }
        if (text.length > 6000) { abort(); onError("Recorded command is too long. Type a shorter command."); }
      };
      rec.onerror = event => { if (stamp !== epoch) return; abort();
        const messages = { "not-allowed": "Microphone permission was denied. Use text or allow the microphone in device settings.",
          "audio-capture": "No microphone is available. Use text.", "network": "Speech recognition is unavailable. Use text.",
          "no-speech": "No speech was captured. Try again or type your command." };
        onError(messages[event.error] || "Speech recognition stopped. Use text or retry."); };
      rec.onend = () => {
        if (stamp !== epoch) return;
        const result = text.trim(), requested = stopping; active = null; text = ""; stopping = false; onState(false);
        if (result) onText(result, requested);
        else onError("No words captured. Type your command or try again.");
      };
      rec.start();
    } catch { abort(); onError("Speech input could not start. Use the manual controls."); }
  };
  return Object.freeze({ toggle, abort, supported: typeof Recognition === "function" });
}
const actionLabels = { REPORT: "Show time report", START: "Start timer", PAUSE: "Pause timer", RESUME: "Resume timer",
  STOP: "Stop and save time", SHARED_START: "Start shared timer", INDEPENDENT_START: "Start independent timer",
  MANUAL_TIME: "Record manual time", INTERNAL_CREATE: "Create internal task", ASSIGN: "Approve and assign", REASSIGN: "Reassign task" };
const details = values => "<dl>" + values.filter(([, value]) => value !== undefined && value !== null && value !== "")
  .map(([label, value]) => "<dt>" + esc(label) + "</dt><dd>" + esc(Array.isArray(value) ? value.join(", ") : value) + "</dd>").join("") + "</dl>";
const renderPlan = plan => details([["Action", actionLabels[plan.action] || plan.action], ["Task", plan.taskId],
  ["Tasks", plan.taskIds], ["Timer", plan.timerId], ["Assignee", plan.assignee], ["Project", plan.projectId],
  ["Application", plan.applicationId], ["Subject", plan.subject], ["Description", plan.description || plan.details],
  ["Activity", plan.activity], ["Minutes", plan.minutes], ["Ended at", plan.endedAt], ["Allocation weights", plan.weights],
  ["Start after creation", plan.start === undefined ? undefined : plan.start ? "Yes" : "No"], ["Reason", plan.reason],
  ["Report scope", plan.filters?.scope], ["From", plan.filters?.from], ["To", plan.filters?.to],
  ["Report users", plan.filters?.userIds], ["Report projects", plan.filters?.projectIds], ["Report tasks", plan.filters?.taskIds]]);
const renderResult = result => details([["Status", result.status || result.state], ["Task", result.taskId], ["Assignee", result.assignee],
  ["Recorded seconds", result.elapsedSeconds], ["Timesheet", result.timesheet],
  ["Report verified seconds", result.totals?.seconds], ["Report Draft seconds", result.totals?.draftSeconds],
  ["Report Submitted seconds", result.totals?.submittedSeconds], ["Report Pending seconds", result.totals?.pendingSeconds],
  ["Report Needs Review seconds", result.totals?.needsReviewSeconds]]);
export function renderSupportCommands(state) {
  if (!state?.authorized) return "";
  const busy = state.busy ? " disabled" : "", locked = state.pending ? " readonly" : "";
  const available = state.options?.available === true, receipt = state.receipt;
  const external = state.options?.externalTimeTracking || state.externalTimeTracking;
  const refresh = '<button type="button" class="sp-plain-btn" data-command-refresh' + busy + '>Refresh availability</button>';
  const error = renderSupportStaffError(state.error, "Your request couldn't be verified.");
  const composer = available && !state.pending?.recoveryOnly ? '<section class="sp-panel"><div><h2>What would you like to do?</h2>' +
    '<p>Write or record a request in English, Urdu or Roman Urdu. Review the proposed action before it runs.</p></div>' +
    '<form data-support-command-form><label class="support-staff-full-width">Your request<textarea name="text" maxlength="6000" rows="5" required' + busy + locked +
    ' placeholder="For example: show my time for this week">' + esc(state.text) + '</textarea></label>' +
    '<label>Speech language<select name="language"' + busy + '><option value="en-US">English</option>' +
    '<option value="ur-PK"' + (state.language === "ur-PK" ? " selected" : "") + '>Urdu</option></select></label>' +
    '<div class="support-staff-actions"><button class="sp-plain-btn" type="button" data-command-mic aria-pressed="' + Boolean(state.recording) + '"' +
    (state.pending ? " disabled" : busy) + '>' + (state.recording ? "Stop recording" : "Record voice") + '</button>' +
    '<button class="sp-plain-btn support-staff-primary" type="submit"' + (state.pending ? " disabled" : busy) +
    '>Interpret request</button></div></form>' +
    (state.recording ? '<div class="support-staff-notice" role="status">Recording. Tap Stop recording when finished.</div>' : '') + '</section>'
    : available ? "" : renderSupportStaffUnavailable({
      title: "Use your task and time tools directly",
      description: supportExternalTimeUrl(external)
        ? "The Support Assistant is not enabled in this workspace yet. Use My Tasks for task work and DevPulse for your existing time tracking."
        : "The Support Assistant is not enabled in this workspace yet. Use My Tasks, My Time and Time Reports to work directly in Support.",
      externalTimeTracking: external, actionLabel: "Open DevPulse",
      notes: ["Assigned Tasks, My Time and Time Reports use your current permissions.", "No command runs without your review.", "Your existing tasks and time entries are preserved."],
    });
  const recovery = state.pending || receipt ? '<section class="sp-panel"><div class="sp-panel-head"><div><h2>Request status</h2>' +
    '<p>' + (state.notExecuted ? 'No action was run. You can start a new request.' : 'Keep this request until its outcome is confirmed.') + '</p></div>' +
    (state.pending ? '<button type="button" class="sp-plain-btn" data-command-status' + busy + '>Check receipt</button>' : '') + '</div>' +
    (state.pending ? '<p class="support-staff-details">Request: ' + esc(state.pending.requestId) + '</p>' : '') +
    (receipt ? '<div><h3>' + esc(state.notExecuted?.title || (receipt.state === "UNCERTAIN" ? "Planning not confirmed" : receipt.state)) + '</h3>' +
      (state.notExecuted ? '<p role="status">' + esc(state.notExecuted.message) + '</p>' :
        receipt.plan?.action === "CLARIFY" ? '<p>' + esc(receipt.plan.question) + '</p>' :
        receipt.plan ? renderPlan(receipt.plan) : '<p>The planner has not returned a verified decision.</p>') +
      (receipt.state === "PLANNED" && available ? '<div class="support-staff-actions"><button type="button" class="sp-plain-btn support-staff-primary" data-command-execute' + busy + '>' +
        (receipt.confirmationRequired ? "Confirm and run this action" : "Show report") + '</button></div>' : '') +
      (receipt.state === "COMPLETED" ? '<p>Verified result</p>' + renderResult(receipt.result) : '') + '</div>' : '') +
    '<div class="support-staff-actions"><button type="button" class="sp-plain-btn" data-command-new' +
    (state.busy || ["EXECUTING", "PENDING", "PLANNING"].includes(receipt?.state) ? " disabled" : "") +
    '>New request</button></div></section>' : '';
  const lookup = available && !state.pending ? '<section class="sp-panel"><div><h2>Find a saved request</h2>' +
    '<p>Enter its Request ID to check the saved result.</p></div>' +
    '<form data-support-command-recovery-form><label class="support-staff-full-width">Request ID' +
    '<input name="requestId" type="text" required minlength="12" maxlength="90" pattern="(?:[A-Za-z0-9_]|-){12,90}" autocomplete="off" spellcheck="false" value="' +
    esc(state.recoveryRequestId || "") + '"' + busy + '></label><div class="support-staff-actions">' +
    '<button type="submit" class="sp-plain-btn"' + busy + '>Find request</button></div></form></section>' : "";
  return renderSupportStaffPage({ id: "assistant", title: "Support Assistant", eyebrow: "Work tools", iconName: "chat",
    description: "Review and confirm the actions you ask Support to take.", actions: refresh, body: error + composer + recovery + lookup });
}
