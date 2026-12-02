import { supportWorkspaceAccess } from "./support-staff-ui.js";
const esc = value => String(value ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
const fail = message => { throw new Error(message); };

// Both workspaces accept only a freshly verified identity. A stale async result
// cannot cross account/site/session changes, and a pending command keeps its ID.
export function createSupportOperationsController({ request, onChange = () => {}, onAccessLost = () => {},
  onVerified = () => {}, randomId = () => globalThis.crypto.randomUUID() }) {
  let identity = null, token = "", generation = 0;
  let state = { authorized: false, admin: false, busy: false, error: "", notice: "", options: null,
    taskId: "", assignment: null, assignmentCommand: null, time: null, startCommand: null };
  const emit = () => onChange(copy(state));
  const access = () => supportWorkspaceAccess(identity);
  const capture = () => {
    if (!state.authorized || !token) fail("Sign in to the staff workspace.");
    return generation;
  };
  const current = stamp => stamp === generation && state.authorized;
  const operation = async (admin, action) => {
    const stamp = capture();
    if (admin && !state.admin) fail("Admin permission is required.");
    if (state.busy) return null;
    state.busy = true; state.error = ""; emit();
    try {
      const result = await action(stamp);
      return current(stamp) ? result : null;
    } catch (error) {
      if (!current(stamp)) return null;
      state.error = error.message || "The operation could not be verified.";
      if ([401,403].includes(error.status)) onAccessLost(error);
      return null;
    } finally { if (current(stamp)) { state.busy = false; emit(); } }
  };
  const setIdentity = (value, sessionToken) => {
    const next = supportWorkspaceAccess(value);
    const valid = next.isStaff && value?.erpUser && value?.erpSite && sessionToken;
    const same = valid && identity?.erpUser === value.erpUser && identity?.erpSite === value.erpSite &&
      next.kind === access().kind && token === sessionToken;
    if (!same) {
      generation++; identity = valid ? { ...value } : null; token = valid ? sessionToken : "";
      state = { authorized: Boolean(valid), admin: Boolean(valid && next.isAdmin), busy: false, error: "",
        notice: "", options: null, taskId: "", assignment: null, assignmentCommand: null, time: null, startCommand: null };
      emit();
    }
    return Boolean(valid);
  };
  const loadAssignments = () => operation(true, async stamp => {
    const result = await request("/api/support/admin/assignment-options");
    if (!current(stamp)) return;
    if (result.erpUser !== identity.erpUser || result.erpSite !== identity.erpSite || result.complete !== true ||
        !Array.isArray(result.tasks) || !Array.isArray(result.assignees)) fail("The assignment workspace could not be verified.");
    state.options = result; emit(); return result;
  });
  const selectTask = taskId => operation(true, async stamp => {
    const id = String(taskId || "").trim();
    if (!id) fail("Choose or enter an ERP Task ID.");
    if (state.assignmentCommand && state.assignmentCommand.taskId !== id &&
        state.assignmentCommand.state !== "VERIFIED") fail("Reconcile the existing assignment before selecting another task.");
    const result = await request("/api/support/tasks/" + encodeURIComponent(id) + "/assignment");
    if (!current(stamp)) return;
    if (result.taskId !== id || !/^[a-f0-9]{64}$/.test(result.version)) fail("A current native assignment version is required.");
    state.taskId = id; state.assignment = result; state.notice = "";
    if (state.assignmentCommand?.state === "VERIFIED") state.assignmentCommand = null;
    emit(); return result;
  });
  const acceptAssignment = result => {
    if (result?.verified !== true || result.state !== "VERIFIED" || !result.nativeToDoId || !result.eventId ||
        result.requestId !== state.assignmentCommand?.payload.requestId || !/^[a-f0-9]{64}$/.test(result.version) ||
        result.taskId !== state.assignmentCommand?.taskId || result.assignee !== state.assignmentCommand?.payload.assignee) {
      fail("Assignment is pending exact native ERP verification.");
    }
    state.assignmentCommand.state = "VERIFIED";
    state.assignment = { ...state.assignment, ...result, approved: true,
      nativeAssignments: [{ id: result.nativeToDoId, assignee: result.assignee }] };
    state.notice = "Assignment verified in ERP. Task: " + result.taskId + " · Assignee: " + result.assignee;
    onVerified({ kind: "assignment", result }); emit(); return result;
  };
  const assign = values => operation(true, async stamp => {
    if (state.options?.writesAvailable !== true || !state.assignment) fail("Verified native assignment is not available.");
    if (state.assignmentCommand && state.assignmentCommand.state !== "VERIFIED") fail("Check the pending assignment before sending another command.");
    const assignee = String(values.assignee || "");
    if (!state.options.assignees.some(row => row.erpUser === assignee)) fail("Choose an eligible current Assignee.");
    const action = values.action === "REASSIGN" ? "REASSIGN" : "ASSIGN", reason = String(values.reason || "").trim();
    if (action === "REASSIGN" && reason.length < 3) fail("Enter a reason for reassignment.");
    const payload = { requestId: randomId(), assignee, action, expectedVersion: state.assignment.version, reason };
    state.assignmentCommand = { taskId: state.taskId, payload, state: "PENDING" }; emit();
    try {
      const result = await request("/api/support/tasks/" + encodeURIComponent(state.taskId) + "/assignment",
        { method: "POST", payload });
      if (!current(stamp)) return;
      return acceptAssignment(result);
    } catch (error) {
      if (!current(stamp)) return;
      if (error.assignment?.requestId === payload.requestId) state.assignmentCommand.receipt = error.assignment;
      if (error.status >= 400 && error.status < 500 && !error.assignment) {
        state.assignmentCommand = null;
        state.assignment = null; // A stale version must be re-read, never resubmitted.
      }
      throw error;
    }
  });
  const reconcileAssignment = () => operation(true, async stamp => {
    const pending = state.assignmentCommand;
    if (!pending || pending.state === "VERIFIED") return;
    const result = await request("/api/support/admin/assignment-requests/" + encodeURIComponent(pending.payload.requestId));
    if (!current(stamp)) return;
    return acceptAssignment(result);
  });
  const resumeAssignment = () => operation(true, async stamp => {
    const pending = state.assignmentCommand;
    if (!pending || pending.state === "VERIFIED") return;
    const result = await request("/api/support/tasks/" + encodeURIComponent(pending.taskId) + "/assignment",
      { method: "POST", payload: pending.payload });
    if (!current(stamp)) return;
    return acceptAssignment(result);
  });
  const loadTime = () => operation(false, async stamp => {
    const result = await request("/api/support/time");
    if (!current(stamp)) return;
    if (result.erpUser !== identity.erpUser || result.erpSite !== identity.erpSite ||
        !Array.isArray(result.active) || !Array.isArray(result.history)) fail("Time tracking identity could not be verified.");
    state.time = result; emit(); return result;
  });
  const startTime = values => operation(false, async stamp => {
    if (state.time?.available !== true || state.time?.catalog?.status !== "complete" || state.time?.catalog?.readOnly) {
      fail("The authoritative timer and complete assignment catalog are required.");
    }
    const task = state.time.catalog.tasks.find(row => row.id === values.taskId && row.canStart === true);
    if (!task) fail("Choose an approved, currently assigned Task.");
    const payload = { taskId: task.id, applicationId: task.application?.id, activity: String(values.activity || ""),
      description: String(values.description || "").trim() };
    if (!payload.applicationId || !payload.activity || !payload.description) fail("Application, activity and description are required.");
    if (state.startCommand && JSON.stringify(state.startCommand.input) !== JSON.stringify(payload)) {
      fail("Reconcile the existing timer Start before changing its details.");
    }
    if (!state.startCommand) state.startCommand = { input: payload, requestId: randomId() };
    emit();
    const result = await request("/api/support/time", { method: "POST",
      payload: { ...payload, requestId: state.startCommand.requestId } });
    if (!current(stamp)) return;
    if (result?.verified !== true || !result?.id || result.erpUser !== identity.erpUser || result.erpSite !== identity.erpSite ||
        result.taskId !== payload.taskId || !["running","paused"].includes(result.status)) fail("Timer Start is not verified.");
    state.startCommand = null; state.time.active = [result]; state.notice = "Timer started."; emit(); return result;
  });
  const timerAction = (id, action) => operation(false, async stamp => {
    if (!["pause","resume","stop","reconcile"].includes(action)) fail("Invalid timer action.");
    if (![...(state.time?.active || []), ...(state.time?.history || [])].some(row => row.id === id)) fail("Timer is unavailable.");
    const result = await request("/api/support/time/" + encodeURIComponent(id) + "/" + action,
      { method: "POST", payload: {} });
    if (!current(stamp)) return;
    if (result?.id !== id || result.erpUser !== identity.erpUser || result.erpSite !== identity.erpSite) fail("Timer response identity is invalid.");
    if (result.status === "completed" && !(result.verified === true && result.saveState === "VERIFIED" && result.timesheet)) {
      fail("ERP time has not been verified.");
    }
    state.time.active = state.time.active.filter(row => row.id !== id);
    state.time.history = state.time.history.filter(row => row.id !== id);
    if (["running","paused","syncing","needs_review"].includes(result.status)) state.time.active.push(result);
    else state.time.history.unshift(result);
    state.notice = result.status === "completed" ? "Draft non-billable ERP time verified: " + result.timesheet
      : result.status === "needs_review" ? "Elapsed time retained. Native ERP confirmation is pending."
      : result.status === "discarded" ? "Zero elapsed seconds; no ERP time entry was created." : "Timer " + result.status + ".";
    if (result.status === "completed") onVerified({ kind: "time", result });
    emit(); return result;
  });
  return { setIdentity, getState: () => copy(state), loadAssignments, selectTask, assign, reconcileAssignment,
    loadTime, startTime, timerAction, resumeAssignment };
}

export function renderSupportAssignments(state) {
  if (!state?.authorized || !state.admin) return "";
  const busy = state.busy ? " disabled" : "";
  const options = state.options;
  const locked = !options?.writesAvailable || !state.assignment || state.assignmentCommand?.state === "PENDING";
  return '<section class="sp-panel"><div class="sp-panel-head"><h2>Approve and Assign</h2><button type="button" class="sp-plain-btn" data-assignment-refresh'+busy+'>Refresh</button></div>' +
    (state.error ? '<p role="alert">'+esc(state.error)+'</p>' : '') +
    (state.notice ? '<p role="status">'+esc(state.notice)+'</p>' : '') +
    (options && !options.writesAvailable ? '<p role="status">Native assignment is not enabled for this environment.</p>' : '') +
    '<form data-assignment-select><label>ERP Task ID<input name="taskId" list="support-assignment-task-list" value="'+esc(state.taskId)+'" required'+busy+'></label><datalist id="support-assignment-task-list">'+
    (options?.tasks || []).map(row=>'<option value="'+esc(row.id)+'">'+esc(row.title+' · '+row.approvalState)+'</option>').join('')+
    '</datalist><button type="submit" class="sp-plain-btn"'+busy+'>Read current assignment</button></form>'+
    (state.assignment ? '<p>State: '+esc(state.assignment.state)+' · Current assignee: '+esc((state.assignment.nativeAssignments || []).map(row=>row.assignee).join(', ') || 'Unassigned')+'</p>' : '')+
    '<form data-assignment-command><label>Assignee<select name="assignee" required'+(locked ? ' disabled' : busy)+'><option value="">Choose assignee</option>'+
    (options?.assignees || []).map(row=>'<option value="'+esc(row.erpUser)+'">'+esc(row.fullName || row.erpUser)+'</option>').join('')+
    '</select></label><label>Action<select name="action"'+(locked?' disabled':busy)+'><option value="ASSIGN">Approve and Assign</option><option value="REASSIGN">Reassign</option></select></label>'+
    '<label>Reason (required for reassignment)<input name="reason" maxlength="1000"'+(locked?' disabled':busy)+'></label>'+
    '<button type="submit" class="sp-plain-btn"'+(locked?' disabled':busy)+'>Verify assignment in ERP</button></form>'+
    (state.assignmentCommand?.state === "PENDING" ? '<p role="status">Assignment pending verification. Request: '+esc(state.assignmentCommand.payload.requestId)+'</p><button type="button" class="sp-plain-btn" data-assignment-reconcile'+busy+'>Check native result</button> <button type="button" class="sp-plain-btn" data-assignment-resume'+busy+'>Resume same command</button>' : '')+'</section>';
}

export function renderSupportTime(state) {
  if (!state?.authorized) return "";
  const time = state.time, busy = state.busy ? " disabled" : "";
  const tasks = time?.catalog?.tasks || [];
  const duration = value => Math.floor((value || 0)/3600)+'h '+Math.floor((value || 0)%3600/60)+'m '+Math.floor((value || 0)%60)+'s';
  const rows = [...(time?.active || []),...(time?.history || [])].filter((row,index,all)=>all.findIndex(other=>other.id===row.id)===index);
  return '<section class="sp-panel"><div class="sp-panel-head"><h2>My Time</h2><button class="sp-plain-btn" type="button" data-time-refresh'+busy+'>Refresh server time</button></div>'+
    (state.error?'<p role="alert">'+esc(state.error)+'</p>':'')+(state.notice?'<p role="status">'+esc(state.notice)+'</p>':'')+
    (time?.available===false?'<p role="status">Authoritative DevPulse time tracking is not available for this environment.</p>':'')+
    '<form data-time-start><label>Assigned task<select name="taskId" required'+(time?.available ? busy:' disabled')+'><option value="">Choose task</option>'+
    tasks.filter(row=>row.canStart).map(row=>'<option value="'+esc(row.id)+'">'+esc(row.title+' · '+row.id)+'</option>').join('')+'</select></label>'+
    '<label>Activity<select name="activity" required'+(time?.available?busy:' disabled')+'>'+
    (time?.activities || []).map(row=>'<option value="'+esc(row.name)+'">'+esc(row.name)+'</option>').join('')+'</select></label>'+
    '<label>Description<input name="description" required maxlength="1000"'+(time?.available?busy:' disabled')+'></label>'+
    '<button class="sp-plain-btn" type="submit"'+(time?.available?busy:' disabled')+'>'+(state.startCommand?'Retry same Start':'Start')+'</button></form>'+
    rows.map(row=>'<article class="sp-panel"><strong>'+esc(row.taskId)+'</strong><p>'+esc(row.status)+' · '+duration(row.elapsedSeconds)+' · '+esc(row.saveState)+'</p>'+
      (row.timesheet?'<p>ERP Timesheet: '+esc(row.timesheet)+'</p>':'')+
      (row.status==='running'?'<button class="sp-plain-btn" type="button" data-time-action="pause" data-time-id="'+esc(row.id)+'"'+busy+'>Pause</button> ':'')+
      (row.status==='paused'?'<button class="sp-plain-btn" type="button" data-time-action="resume" data-time-id="'+esc(row.id)+'"'+busy+'>Resume</button> ':'')+
      (['running','paused'].includes(row.status)?'<button class="sp-plain-btn" type="button" data-time-action="stop" data-time-id="'+esc(row.id)+'"'+busy+'>Stop and save</button>':'')+
      (['syncing','needs_review'].includes(row.status)?'<button class="sp-plain-btn" type="button" data-time-action="reconcile" data-time-id="'+esc(row.id)+'"'+busy+'>Verify ERP result</button>':'')+'</article>').join('')+'</section>';
}
