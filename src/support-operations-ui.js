import { supportWorkspaceAccess, supportExternalTimeUrl, supportTaskCatalogActionable, renderSupportStaffPage, renderSupportStaffError, renderSupportStaffUnavailable } from "./support-staff-ui.js";
import { formatSupportTimerSeconds, supportTimerDisplayKey } from "./support-timer-display.js";
const esc = value => String(value ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
const fail = message => { throw new Error(message); };
const timeRepresentationReviewMessage = row => row?.status === "needs_review" && row.saveState === "NOT_REQUESTED" &&
  row.verified === false && ["SINGLE", "INDEPENDENT"].includes(row.mode) &&
  (row.timesheet == null || row.timesheet === "") && typeof row.endedAt === "string" &&
  /^\d{4}-\d{2}-\d{2}T/.test(row.endedAt) && Number.isFinite(Date.parse(row.endedAt)) &&
  ["NATIVE_INTERVAL_LIMIT_EXCEEDED", "NATIVE_INTERVAL_REVIEW_REQUIRED"].includes(row.errorCode)
    ? row.errorCode === "NATIVE_INTERVAL_LIMIT_EXCEEDED"
      ? "Time retained; too many recorded intervals for one native save. No ERP write was sent. Review this timer."
      : "Time retained; the recorded intervals need review before a native save. No ERP write was sent. Review this timer."
    : "";
const timeRepresentationReviewNotice = row => {
  const message = timeRepresentationReviewMessage(row);
  return message ? '<p role="status" data-time-representation-review>'+esc(message)+'</p>' : "";
};
const assignmentHandoffMessage = row => !row.assignmentBoundary ? "" :
  row.assignmentBoundary.requiresReview === true
    ? "Time retained at an assignment handoff. Review the assignment boundary before saving; this interval cannot resume."
    : row.status === "paused"
      ? "Time retained at an assignment handoff. Choose Stop and save before starting a new session on an eligible assignment. This interval cannot resume."
      : "Time retained at an assignment handoff. Verify the ERP result before starting a new session on an eligible assignment.";
const assignmentHandoffNotice = row => {
  const message = assignmentHandoffMessage(row);
  return message ? '<p role="status" data-time-assignment-handoff>'+esc(message)+'</p>' : "";
};


const timeSnapshotKey = time => JSON.stringify([time?.available, time?.multi?.available,
  [...(time?.active || []), ...(time?.history || []), ...(time?.multi?.active || []), ...(time?.multi?.history || [])]
    .map(row => [row.mode || "SINGLE", row.id, row.status, row.saveState, row.verified, row.timesheet || null])
    .sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]);

export function supportTimeNeedsRefresh(state) {
  return Boolean(state?.authorized && (state.startCommand || state.multiCommand || state.manualCommand ||
    [...(state.time?.active || []), ...(state.time?.history || []), ...(state.time?.multi?.active || []),
      ...(state.time?.multi?.history || [])].some(row => ["running", "paused", "syncing", "needs_review"].includes(row.status))));
}

// Both workspaces accept only a freshly verified identity. A stale async result
// cannot cross account/site/session changes, and a pending command keeps its ID.
export function createSupportOperationsController({ request, onChange = () => {}, onAccessLost = () => {},
  onVerified = () => {}, randomId = () => globalThis.crypto.randomUUID(),
  scheduleReadTimeout = (callback, milliseconds) => setTimeout(callback, milliseconds),
  cancelReadTimeout = handle => clearTimeout(handle) }) {
  let identity = null, token = "", generation = 0, operationRevision = 0, timeRefresh = null;
  let state = { authorized: false, admin: false, busy: false, error: "", notice: "", options: null,
    taskId: "", assignment: null, assignmentCommand: null, time: null, selectedTimeTaskId: "", startCommand: null, multiCommand: null, manualCommand: null, manualDraft: null, timeDrafts: {}, externalTimeTracking: null, timeRefreshError: "", timeSyncNotice: "" };
  const emit = (meta = {}) => onChange(copy(state), meta);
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
    operationRevision++; state.busy = true; state.error = ""; state.notice = "";
    state.timeRefreshError = ""; state.timeSyncNotice = ""; emit();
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
      timeRefresh?.controller.abort(); timeRefresh = null; operationRevision++;
      generation++; identity = valid ? { ...value } : null; token = valid ? sessionToken : "";
      state = { authorized: Boolean(valid), admin: Boolean(valid && next.isAdmin), busy: false, error: "",
        notice: "", options: null, taskId: "", assignment: null, assignmentCommand: null, time: null, selectedTimeTaskId: "", startCommand: null, multiCommand: null, manualCommand: null, manualDraft: null, timeDrafts: {}, externalTimeTracking: null, timeRefreshError: "", timeSyncNotice: "" };
      state.externalTimeTracking = valid && supportExternalTimeUrl(value.externalTimeTracking) ? copy(value.externalTimeTracking) : null;
      emit();
    } else {
      const external = supportExternalTimeUrl(value.externalTimeTracking) ? copy(value.externalTimeTracking) : null;
      if (supportExternalTimeUrl(state.externalTimeTracking) !== supportExternalTimeUrl(external)) {
        timeRefresh?.controller.abort(); timeRefresh = null; operationRevision++;
        generation++; state.busy = false; identity = { ...value }; state.externalTimeTracking = external;
        // Keep same-account receipts visible while fresh availability is checked.
        if (state.time) state.time = { ...state.time, available: false, externalTimeTracking: external,
          ...(state.time.multi ? { multi: { ...state.time.multi, available: false } } : {}) };
        emit();
      }
    }
    return Boolean(valid);
  };
  const draftLocked = kind => kind === "SINGLE" ? Boolean(state.startCommand) : kind === "MANUAL"
    ? Boolean(state.manualCommand) : Boolean(state.multiCommand);
  const setTimeDraft = (kind, values) => {
    if (!state.authorized || !access().canRecordTime || state.busy || draftLocked(kind) ||
        !["SINGLE", "SHARED", "INDEPENDENT", "MANUAL"].includes(kind) || !values || typeof values !== "object") return false;
    const draft = {};
    for (const key of ["taskId", "activity", "description", "minutes", "endedAt"])
      if (Object.hasOwn(values, key)) draft[key] = String(values[key] ?? "").slice(0, key === "description" ? 6000 : 200);
    if (Array.isArray(values.tasks)) draft.tasks = values.tasks.slice(0, 20000).map(row => ({
      taskId: String(row?.taskId || "").slice(0, 200), weight: String(row?.weight ?? "1").slice(0, 20) }));
    if (values.weights && typeof values.weights === "object" && !Array.isArray(values.weights))
      draft.weights = Object.fromEntries(Object.entries(values.weights).slice(0, 20000)
        .filter(([key]) => key.length <= 200 && !/[\u0000-\u001f]/.test(key))
        .map(([key, value]) => [key, String(value ?? "").slice(0, 20)]));
    state.timeDrafts[kind] = draft;
    if (kind === "MANUAL") state.manualDraft = copy(draft);
    return true; // Keystrokes must not repaint their own focused field.
  };
  const clearTimeDraft = kind => {
    delete state.timeDrafts[kind];
    if (kind === "MANUAL") state.manualDraft = null;
    emit({ clearDrafts: [kind] });
  };
  const loadAssignments = () => operation(true, async stamp => {
    const result = await request("/api/support/admin/assignment-options");
    if (!current(stamp)) return;
    if (result.erpUser !== identity.erpUser || result.erpSite !== identity.erpSite || result.complete !== true ||
        !Array.isArray(result.tasks) || !Array.isArray(result.assignees)) fail("The assignment workspace could not be verified.");
    state.options = result; emit(); return result;
  });
  const assignmentTerminal = value => ["VERIFIED", "CANCELLED"].includes(value?.state);
  const retainAssignmentReceipt = receipt => {
    const pending = state.assignmentCommand;
    if (receipt && pending && receipt.requestId === pending.payload.requestId && receipt.taskId === pending.taskId &&
        (receipt.assignee === undefined || receipt.assignee === pending.payload.assignee)) {
      pending.receipt = copy(receipt);
    }
  };
  const recoverAssignmentCommand = result => {
    const receipt = result.pendingCommand;
    if (!receipt) return;
    if (receipt.requestId !== result.pendingRequestId || receipt.taskId !== result.taskId || receipt.state !== "PENDING" ||
        receipt.verified !== false || !receipt.assignee || receipt.recovery?.actor !== identity.erpUser ||
        !["ASSIGN", "REASSIGN"].includes(receipt.intent?.action) ||
        !/^[a-f0-9]{64}$/.test(receipt.intent.expectedVersion) ||
        !["PORTAL", "WHATSAPP", "EMAIL"].includes(receipt.intent.channel) || typeof receipt.intent.reason !== "string") {
      fail("The original pending assignment could not be verified for this Admin.");
    }
    state.assignmentCommand = { taskId: result.taskId, state: "PENDING", receipt: copy(receipt),
      payload: { requestId: receipt.requestId, assignee: receipt.assignee, action: receipt.intent.action,
        expectedVersion: receipt.intent.expectedVersion, reason: receipt.intent.reason } };
  };
  const selectTask = taskId => operation(true, async stamp => {
    const id = String(taskId || "").trim();
    if (!id) fail("Choose or enter an ERP Task ID.");
    if (state.assignmentCommand && state.assignmentCommand.taskId !== id &&
        !assignmentTerminal(state.assignmentCommand)) fail("Reconcile the existing assignment before selecting another task.");
    const result = await request("/api/support/tasks/" + encodeURIComponent(id) + "/assignment");
    if (!current(stamp)) return;
    if (result.taskId !== id || !/^[a-f0-9]{64}$/.test(result.version)) fail("A current native assignment version is required.");
    state.taskId = id; state.assignment = result; state.notice = "";
    if (assignmentTerminal(state.assignmentCommand)) state.assignmentCommand = null;
    recoverAssignmentCommand(result);
    emit(); return result;
  });
  // A row action owns its exact task context. Loading another row cannot discard
  // an uncertain command or reuse the previous row's native assignment version.
  const openAssignmentTask = taskId => operation(true, async stamp => {
    const id = String(taskId || "").trim();
    if (!id) fail("Choose a task from the task list.");
    if (state.assignmentCommand && state.assignmentCommand.taskId !== id &&
        !assignmentTerminal(state.assignmentCommand))
      fail("Reconcile the existing assignment before selecting another task.");
    if (assignmentTerminal(state.assignmentCommand)) state.assignmentCommand = null;
    state.taskId = id; state.assignment = null; state.options = null; state.notice = ""; emit();
    const [options, assignment] = await Promise.all([
      request("/api/support/admin/assignment-options"),
      request("/api/support/tasks/" + encodeURIComponent(id) + "/assignment"),
    ]);
    if (!current(stamp)) return;
    if (options.erpUser !== identity.erpUser || options.erpSite !== identity.erpSite ||
        options.complete !== true || !Array.isArray(options.tasks) || !Array.isArray(options.assignees))
      fail("The assignment workspace could not be verified.");
    if (assignment.taskId !== id || !/^[a-f0-9]{64}$/.test(assignment.version) ||
        !Array.isArray(assignment.nativeAssignments) ||
        assignment.nativeAssignments.some(row => typeof row?.assignee !== "string" || !row.assignee))
      fail("A current native assignment version is required.");
    recoverAssignmentCommand(assignment);
    state.options = options; state.assignment = assignment; emit();
    return assignment;
  });
  const acceptAssignment = result => {
    if (result?.state === "CANCELLED") {
      const pending = state.assignmentCommand;
      if (result.verified !== false || result.outcomeVerified !== true ||
          result.requestId !== pending?.payload.requestId || result.taskId !== pending?.taskId ||
          result.assignee !== pending?.payload.assignee || !["REJECTED", "CANCELLED"].includes(result.nativeOutcome) ||
          !result.outcomeEvidence?.sourceId || !result.outcomeEvidence.revision ||
          !/^[a-f0-9]{64}$/.test(result.version) || result.frozenIntervalsRetained !== true) {
        fail("The native cancellation outcome could not be verified.");
      }
      pending.state = "CANCELLED"; pending.receipt = copy(result);
      state.assignment = null;
      state.notice = "Original native request " + result.nativeOutcome.toLowerCase() + " with verified no-effect evidence. " +
        "No assignment success was recorded. Read the current assignment before a fresh command; retained time and old assignment fences remain.";
      emit(); return result;
    }
    retainAssignmentReceipt(result);
    if (result?.verified !== true || result.state !== "VERIFIED" || !result.nativeToDoId || !result.eventId ||
        result.requestId !== state.assignmentCommand?.payload.requestId || !/^[a-f0-9]{64}$/.test(result.version) ||
        result.taskId !== state.assignmentCommand?.taskId || result.assignee !== state.assignmentCommand?.payload.assignee) {
      fail("Assignment is pending exact native ERP verification.");
    }
    state.assignmentCommand.state = "VERIFIED";
    state.assignment = { ...state.assignment, ...result, approved: true,
      pendingRequestId: null, pendingCommand: undefined, recoveryOwner: undefined,
      nativeAssignments: [{ id: result.nativeToDoId, assignee: result.assignee }] };
    state.notice = "Assignment verified in ERP. Task: " + result.taskId + " · Assignee: " + result.assignee;
    onVerified({ kind: "assignment", result }); emit(); return result;
  };
  const assign = values => operation(true, async stamp => {
    if (state.options?.writesAvailable !== true || !state.assignment) fail("Verified native assignment is not available.");
    if (state.assignmentCommand && !assignmentTerminal(state.assignmentCommand)) fail("Check the pending assignment before sending another command.");
    if (state.assignment.pendingRequestId) fail("The existing request must be reconciled by its original Admin before another command.");
    const assignee = String(values.assignee || "");
    if (!state.options.assignees.some(row => row.erpUser === assignee)) fail("Choose an eligible current Assignee.");
    const action = values.action === "REASSIGN" ? "REASSIGN" : "ASSIGN", reason = String(values.reason || "").trim();
    if (action === "REASSIGN" && reason.length < 3) fail("Enter a reason for reassignment.");
    if (state.options.reassignmentAvailable === false && (action === "REASSIGN" ||
        state.assignment.nativeAssignments?.some(row => row.assignee !== assignee)))
      fail(state.options.reassignmentUnavailableReason || "A verified timer handoff is required before reassignment.");
    const payload = { requestId: randomId(), assignee, action, expectedVersion: state.assignment.version, reason };
    state.assignmentCommand = { taskId: state.taskId, payload, state: "PENDING" }; emit();
    try {
      const result = await request("/api/support/tasks/" + encodeURIComponent(state.taskId) + "/assignment",
        { method: "POST", payload });
      if (!current(stamp)) return;
      return acceptAssignment(result);
    } catch (error) {
      if (!current(stamp)) return;
      retainAssignmentReceipt(error.assignment);
      if (error.status >= 400 && error.status < 500 && !error.assignment) {
        state.assignmentCommand = null;
        state.assignment = null; // A stale version must be re-read, never resubmitted.
      }
      throw error;
    }
  });
  const reconcileAssignment = () => operation(true, async stamp => {
    const pending = state.assignmentCommand;
    if (!pending || assignmentTerminal(pending)) return;
    try {
      const result = await request("/api/support/admin/assignment-requests/" + encodeURIComponent(pending.payload.requestId));
      if (!current(stamp)) return;
      return acceptAssignment(result);
    } catch (error) {
      if (!current(stamp)) return;
      retainAssignmentReceipt(error.assignment);
      throw error;
    }
  });
  const resumeAssignment = () => operation(true, async stamp => {
    const pending = state.assignmentCommand;
    if (!pending || assignmentTerminal(pending)) return;
    if (pending.receipt?.recovery?.canResume === false) {
      fail("This command cannot be resent here. Check its native result and follow the recorded recovery action.");
    }
    try {
      const result = await request("/api/support/tasks/" + encodeURIComponent(pending.taskId) + "/assignment",
        { method: "POST", payload: pending.payload });
      if (!current(stamp)) return;
      return acceptAssignment(result);
    } catch (error) {
      if (!current(stamp)) return;
      retainAssignmentReceipt(error.assignment);
      throw error;
    }
  });
  const readTime = async (stamp, options = {}) => {
    const result = await request("/api/support/time", options.signal ? { signal: options.signal } : {});
    if (!current(stamp) || options.isCurrent && !options.isCurrent()) return;
    const previousState = timeSnapshotKey(state.time);
    if (result.erpUser !== identity.erpUser || result.erpSite !== identity.erpSite ||
        !Array.isArray(result.active) || !Array.isArray(result.history)) fail("Time tracking identity could not be verified.");
    if (result.multi?.available === true && (result.multi.erpUser !== identity.erpUser ||
        result.multi.erpSite !== identity.erpSite || result.multi.complete !== true ||
        !Array.isArray(result.multi.active) || !Array.isArray(result.multi.history))) {
      fail("The shared time workspace identity could not be verified.");
    }
    if (result.available !== true && state.time) {
      // An unavailable response is not proof that a previously retained request disappeared.
      const retain = (fresh, prior) => [...(fresh || []), ...(prior || [])]
        .filter((row, index, all) => all.findIndex(other => other.id === row.id) === index);
      result.active = retain(result.active, state.time.active);
      result.history = retain(result.history, state.time.history);
      if (state.time.multi) result.multi = { ...state.time.multi, ...(result.multi || {}), available: false,
        active: retain(result.multi?.active, state.time.multi.active),
        history: retain(result.multi?.history, state.time.multi.history) };
    }
    state.time = result;
    if (state.selectedTimeTaskId && (!supportTaskCatalogActionable(result.catalog) ||
        !result.catalog.tasks.some(row => row.id === state.selectedTimeTaskId && row.canStart === true && row.available !== false))) {
      state.selectedTimeTaskId = "";
      if (!options.background || !state.error)
        state.notice = "The previously selected task is no longer eligible for a new timer. Choose a currently assigned task.";
    }
    state.timeRefreshError = "";
    if (options.background && previousState !== timeSnapshotKey(result)) {
      if (!state.error && /^(?:Timer (?:started|paused|running)|Independent timer started|Shared timer (?:running|paused))\.$/.test(state.notice))
        state.notice = "";
      const retained = [...result.active, ...result.history, ...(result.multi?.active || []), ...(result.multi?.history || [])];
      const pending = retained.some(row => ["syncing", "needs_review"].includes(row.status) && !timeRepresentationReviewMessage(row));
      const reviewMessage = retained.map(timeRepresentationReviewMessage).find(Boolean);
      state.timeSyncNotice = result.available !== true ? "Time tracking availability could not be verified. Existing drafts are retained and new actions are disabled."
        : pending ? "The server reports time awaiting ERP verification. Use Verify ERP result for the retained record."
        : reviewMessage || "Timer state refreshed from the server.";
    }
    emit({ background: options.background === true }); return result;
  };

  // Status reads neither replay nor reconcile a time command. They preserve
  // newer action outcomes and use one transport for simultaneous focus/polls.
  const refreshTime = () => {
    if (!state.authorized || !access().canRecordTime || state.busy) return Promise.resolve(null);
    if (timeRefresh) return timeRefresh.promise;
    const stamp = capture(), revision = operationRevision, controller = new AbortController();
    const work = { controller, promise: null };
    timeRefresh = work;
    const valid = () => current(stamp) && timeRefresh === work && !controller.signal.aborted &&
      !state.busy && operationRevision === revision;
    let timeout;
    const deadline = new Promise((resolve,reject) => {
      timeout = scheduleReadTimeout(() => {
        const error = Object.assign(new Error("Time status refresh timed out."), { code: "SUPPORT_TIME_READ_TIMEOUT" });
        reject(error); controller.abort(error);
      }, 15000);
    });
    work.promise = Promise.race([readTime(stamp, { background: true, signal: controller.signal, isCurrent: valid }), deadline])
      .catch(error => {
        if (!current(stamp) || operationRevision !== revision || state.busy || timeRefresh !== work) return null;
        if ([401,403].includes(error?.status)) { onAccessLost(error); return null; }
        state.timeRefreshError = "Time status could not be refreshed. The last shown state may be out of date. Select Refresh server time to retry.";
        emit({ background: true }); return null;
      }).finally(() => { cancelReadTimeout(timeout); if (timeRefresh === work) timeRefresh = null; });
    return work.promise;
  };

  const loadTime = () => timeRefresh?.promise || operation(false, readTime);
  // A manual entry may be submitted long after the idle form first loaded.
  // Verify the clock/catalog again before creating any request identity. This
  // read never replays a pending command and a late result cannot admit a POST.
  const readManualTime = async stamp => {
    const controller = new AbortController();
    let timeout;
    const deadline = new Promise((resolve, reject) => {
      timeout = scheduleReadTimeout(() => {
        const error = Object.assign(new Error("Current server time could not be verified. Your manual entry is retained; retry."),
          { code: "SUPPORT_MANUAL_TIME_READ_TIMEOUT" });
        reject(error); controller.abort(error);
      }, 15000);
    });
    try {
      return await Promise.race([readTime(stamp, { background: true, signal: controller.signal,
        isCurrent: () => current(stamp) && !controller.signal.aborted }), deadline]);
    } finally { cancelReadTimeout(timeout); }
  };
  const selectTimeTask = requestedId => {
    if (timeRefresh) {
      const stamp = generation;
      return timeRefresh.promise.then(() => current(stamp) ? selectTimeTask(requestedId) : null);
    }
    if (state.busy) {
      state.notice = "A time request is still being verified. Your selected task has not changed; wait for that result before choosing another task.";
      emit(); return Promise.resolve(null);
    }
    return operation(false, async stamp => {
      if (!access().canRecordTime) fail("Your current account cannot record time.");
      const taskId = String(requestedId || "").trim();
      if (!taskId) fail("Choose an assigned task to track time.");
      if (state.startCommand && state.startCommand.input.taskId !== taskId) {
        fail("Reconcile the existing timer Start before selecting another task.");
      }
      const time = await readTime(stamp);
      if (!current(stamp)) return;
      if (time.available !== true || !supportTaskCatalogActionable(time.catalog)) fail("Refresh the timer and assigned-task list before selecting work.");
      const row = time.catalog.tasks.find(item => (item.id === taskId || item.erpTaskId === taskId) &&
        item.canStart === true && item.available !== false && item.application?.id);
      if (!row) fail("This task is no longer eligible for time tracking in your current assignment list.");
      state.selectedTimeTaskId = row.id;
      state.timeDrafts.SINGLE = { ...(state.timeDrafts.SINGLE || {}), taskId: row.id };
      state.notice = "Selected task: " + (row.title || row.id) + " (" + row.id + "). Enter the activity and work description, then select Start.";
      emit({ selectTimeTaskId: row.id }); return copy(row);
    });
  };
  // A status code alone never proves that Start did not happen. Only the
  // authoritative writer's exact pre-start conflict proof releases a new form.
  // Once a response was uncertain, a later rejection cannot erase that history.
  const startWasRejected = (error, pending, mode) => {
    const proof = error?.timer;
    if (pending?.uncertain || error?.status !== 409 || !proof || proof.schemaVersion !== 1 ||
        proof.outcome !== "NOT_STARTED" || proof.reason !== "ACTIVE_TIMER_CONFLICT" || proof.verified !== true ||
        proof.erpSite !== identity.erpSite || proof.erpUser !== identity.erpUser || proof.requestId !== pending.requestId ||
        proof.mode !== mode || proof.id || proof.status || mode === "MANUAL") return false;
    return mode === "SHARED"
      ? JSON.stringify(proof.tasks) === JSON.stringify(pending.input.tasks)
      : proof.taskId === pending.input.taskId && proof.applicationId === pending.input.applicationId;
  };
  const startTime = values => operation(false, async stamp => {
    if (state.time?.available !== true || !supportTaskCatalogActionable(state.time?.catalog)) {
      fail("The authoritative timer and a fresh assigned-task list are required.");
    }
    const task = state.time.catalog.tasks.find(row => row.id === values.taskId && row.canStart === true && row.available !== false);
    if (!task) fail("Choose an approved, currently assigned Task.");
    const payload = { taskId: task.id, applicationId: task.application?.id, activity: String(values.activity || ""),
      description: String(values.description || "").trim() };
    if (!payload.applicationId || !payload.activity || !payload.description) fail("Application, activity and description are required.");
    if (payload.description.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(payload.description)) {
      fail("Use a timer description of 1–1000 characters.");
    }
    if (!state.time.activities.some(item => item.name === payload.activity)) fail("Choose a configured activity.");
    if (state.startCommand && JSON.stringify(state.startCommand.input) !== JSON.stringify(payload)) {
      fail("Reconcile the existing timer Start before changing its details.");
    }
    if (!state.startCommand) state.startCommand = { input: payload, requestId: randomId() };
    const pending = copy(state.startCommand);
    emit();
    try {
      const result = await request("/api/support/time", { method: "POST",
        payload: { ...payload, requestId: pending.requestId } });
      if (!current(stamp)) return;
      if (result?.verified !== true || !result?.id || result.erpUser !== identity.erpUser || result.erpSite !== identity.erpSite ||
          result.taskId !== payload.taskId || !["running","paused"].includes(result.status)) fail("Timer Start is not verified.");
      state.startCommand = null; state.time.active = [result]; state.notice = "Timer started.";
      clearTimeDraft("SINGLE"); return result;
    } catch (error) {
      if (!current(stamp)) return;
      if (startWasRejected(error, pending, "SINGLE")) state.startCommand = null;
      else if (state.startCommand) state.startCommand.uncertain = true;
      throw error;
    }
  });
  const timerAction = (id, action) => operation(false, async stamp => {
    if (!["pause","resume","stop","reconcile"].includes(action)) fail("Invalid timer action.");
    if (action !== "reconcile" && state.time?.available !== true) fail("Only retained-request verification is available while time tracking is unavailable.");
    const known = [...(state.time?.active || []), ...(state.time?.history || [])].find(row => row.id === id);
    if (!known) fail("Timer is unavailable.");
    if (timeRepresentationReviewMessage(known)) fail(timeRepresentationReviewMessage(known));
    if (action === "resume" && known.assignmentBoundary) fail(assignmentHandoffMessage(known));
    if (action === "stop" && ["syncing","needs_review"].includes(known.status) && known.saveState !== "PENDING") {
      fail("The original save may have been dispatched. Use Verify ERP result before another action.");
    }
    let result;
    try {
      result = await request("/api/support/time/" + encodeURIComponent(id) + "/" + action,
        { method: "POST", payload: {} });
    } catch (error) {
      if (!current(stamp)) return;
      const retained = error.timer;
      if (retained && ![401,403].includes(error.status)) {
        const sameBinding = ["taskId","projectId","applicationId","company","activity","mode","requestId"]
          .every(key => known[key] == null || retained[key] === known[key]);
        const oldTime = Date.parse(known.serverNow || ""), receiptTime = Date.parse(retained.serverNow || "");
        if (retained.id === id && retained.erpUser === identity.erpUser && retained.erpSite === identity.erpSite &&
            sameBinding && retained.verified === false && !retained.timesheet &&
            ["syncing","needs_review"].includes(retained.status) &&
            (["PENDING","DISPATCHED","UNCERTAIN"].includes(retained.saveState) || timeRepresentationReviewMessage(retained)) &&
            Number.isSafeInteger(retained.elapsedSeconds) && retained.elapsedSeconds >= 0 &&
            !(Number.isFinite(oldTime) && (!Number.isFinite(receiptTime) || receiptTime < oldTime))) {
          state.time.active = state.time.active.filter(row => row.id !== id);
          state.time.history = state.time.history.filter(row => row.id !== id);
          state.time.active.push(copy(retained));
          state.notice = timeRepresentationReviewMessage(retained) || (retained.saveState === "PENDING"
            ? "Elapsed time retained. Save has not been dispatched; retry the same save when its prerequisite is restored."
            : "Elapsed time retained. Native ERP confirmation is pending.");
        } else {
          state.notice = "The retained timer receipt could not be verified. Refresh server time before continuing.";
        }
      }
      throw error;
    }
    if (!current(stamp)) return;
    if (result?.id !== id || result.erpUser !== identity.erpUser || result.erpSite !== identity.erpSite) fail("Timer response identity is invalid.");
    if (result.status === "completed" && !(result.verified === true && result.saveState === "VERIFIED" && result.timesheet)) {
      fail("ERP time has not been verified.");
    }
    state.time.active = state.time.active.filter(row => row.id !== id);
    state.time.history = state.time.history.filter(row => row.id !== id);
    if (["running","paused","syncing","needs_review"].includes(result.status)) state.time.active.push(result);
    else state.time.history.unshift(result);
    state.notice = timeRepresentationReviewMessage(result) || (result.status === "completed" ? "Draft non-billable ERP time verified: " + result.timesheet
      : result.status === "needs_review" ? "Elapsed time retained. Native ERP confirmation is pending."
      : result.status === "discarded" ? "Zero elapsed seconds; no ERP time entry was created." : "Timer " + result.status + ".");
    if (result.status === "completed") onVerified({ kind: "time", result });
    emit(); return result;
  });
  const multiCatalog = () => {
    const time = state.time;
    if (time?.available !== true || time?.multi?.available !== true ||
        !supportTaskCatalogActionable(time.catalog) ||
        !Array.isArray(time.catalog?.tasks)) fail("Refresh the timer and assigned-task list before recording time.");
    return time.catalog.tasks;
  };
  const multiPayload = (kind, values, { checkManualInterval = true } = {}) => {
    const catalog = multiCatalog();
    const description = String(values.description || "").trim(), activity = String(values.activity || "");
    if (!state.time.activities.some(item => item.name === activity)) fail("Choose a configured activity.");
    if (description.length < (kind === "MANUAL" ? 5 : 1) ||
        description.length > (kind === "MANUAL" ? 500 : 1000) ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(description)) fail("Enter a valid description of the actual work.");
    if (kind === "INDEPENDENT") {
      const task = catalog.find(item => item.id === values.taskId && item.canStart === true && item.available !== false);
      if (!task?.projectId || !task.application?.id) fail("Choose an approved currently assigned Task.");
      // Project attribution is derived from the native Task by the server.
      return { taskId: task.id, applicationId: task.application.id, activity, description };
    }
    if (kind === "MANUAL" && state.time.multi.manualAvailable !== true) {
      fail("Manual time is awaiting verified historical assignment and ERP overlap configuration.");
    }
    if (!Array.isArray(values.tasks) || values.tasks.length < (kind === "MANUAL" ? 1 : 2) || values.tasks.length > 8) {
      fail(kind === "MANUAL" ? "Choose 1–8 tasks for manual time." : "Choose 2–8 tasks for shared time.");
    }
    const ids = new Set(), companies = new Set();
    const tasks = values.tasks.map(selection => {
      const selectedId = typeof selection === "string" ? selection : selection?.taskId;
      if (ids.has(selectedId)) fail("Each selected Task must be unique.");
      ids.add(selectedId);
      const task = catalog.find(item => item.id === selectedId);
      if (!task?.projectId || !task.company || !task.application?.id || task.available === false ||
          (kind !== "MANUAL" && task.canStart !== true)) fail("Every selection must have a verified project, application and assignment.");
      const weight = typeof selection === "string" || selection?.weight === undefined ? 1 : Number(selection.weight);
      if (!Number.isInteger(weight) || weight < 1 || weight > 100) fail("Effort weights must be integers from 1 to 100.");
      companies.add(task.company);
      return { taskId: task.id, projectId: task.projectId, applicationId: task.application.id, weight };
    });
    if (companies.size !== 1) fail("Choose tasks from one ERP Company.");
    const payload = { tasks, activity, description };
    if (kind === "MANUAL") {
      const minutes = Number(values.minutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 720) fail("Report 1–720 total minutes.");
      let endedAt = String(values.endedAt || "");
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(endedAt)) endedAt += "+04:00";
      if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(endedAt) || !Number.isFinite(Date.parse(endedAt))) {
        fail("Enter a valid work end time in Dubai time.");
      }
      const toMs = Math.floor(Date.parse(endedAt) / 1000) * 1000;
      if (checkManualInterval) {
        const serverNow = Date.parse(state.time.serverNow || state.time.multi.serverNow || "");
        if (!Number.isFinite(serverNow)) fail("Current server time could not be verified. Your manual entry is retained; retry.");
        if (toMs > serverNow || toMs - minutes * 60000 < serverNow - 31 * 86400000)
          fail("The whole manual interval must fall within the prior 31 days.");
      }
      Object.assign(payload, { minutes, endedAt: new Date(toMs).toISOString() });
    }
    return payload;
  };
  const currentMultiProof = (result, expected) => {
    if (!result?.id || result.erpUser !== identity.erpUser || result.erpSite !== identity.erpSite ||
        result.mode !== expected.kind || (expected.requestId && result.requestId !== expected.requestId) ||
        (expected.id && result.id !== expected.id) ||
        !["running","paused","syncing","needs_review","completed","discarded"].includes(result.status) ||
        !Number.isSafeInteger(result.elapsedSeconds) || result.elapsedSeconds < 0) {
      fail("The multi-task timer identity or state could not be verified.");
    }
    if (expected.input?.tasks) {
      const wanted = expected.input.tasks;
      if (!Array.isArray(result.tasks) || result.tasks.length !== wanted.length ||
          result.tasks.some((task, index) => task.taskId !== wanted[index].taskId ||
            task.projectId !== wanted[index].projectId || task.applicationId !== wanted[index].applicationId ||
            task.weight !== wanted[index].weight)) fail("The frozen task selection could not be verified.");
    }
    if (expected.kind === "MANUAL" && ["running", "paused", "discarded"].includes(result.status))
      fail("Manual time requires a verified native completion or a retained pending receipt.");
    if (result.status === "completed" && !(result.verified === true && result.saveState === "VERIFIED" && result.timesheet)) {
      fail("ERP time has not been verified.");
    }
    if (["running","paused"].includes(result.status) && result.verified !== true) fail("The native timer Start is not verified.");
    return result;
  };
  const acceptMulti = (result, expected) => {
    currentMultiProof(result, expected);
    const multi = state.time.multi;
    // A manual validation receipt and its later SaveIntent use the same request
    // identity. Replace the retained request when native proof becomes available.
    multi.active = multi.active.filter(row => row.id !== result.id && row.requestId !== result.requestId);
    multi.history = multi.history.filter(row => row.id !== result.id && row.requestId !== result.requestId);
    if (["running","paused","syncing","needs_review"].includes(result.status)) multi.active.push(result);
    else multi.history.unshift(result);
    state.notice = result.status === "completed" ? "Draft non-billable ERP time verified: " + result.timesheet
      : result.mode === "MANUAL" && result.saveState === "NOT_RECORDED" ? "Manual request retained. Historical assignment validation is pending."
      : result.status === "needs_review" || result.status === "syncing" ? "Exact time is retained. ERP confirmation is pending."
      : result.status === "discarded" ? "Zero elapsed seconds; no ERP row was created."
      : "Shared timer " + result.status + ".";
    if (result.status === "completed") onVerified({ kind: "time", result });
    emit(); return result;
  };
  const submitMulti = (kind, values) => operation(false, async stamp => {
    const submitted = copy(values);
    let input = multiPayload(kind, submitted, { checkManualInterval: kind !== "MANUAL" });
    const commandKey = kind === "MANUAL" ? "manualCommand" : "multiCommand";
    if (kind === "MANUAL" && !state.manualCommand) {
      await readManualTime(stamp);
      if (!current(stamp)) return;
      input = multiPayload(kind, submitted);
    }
    if (state[commandKey] && (state[commandKey].kind !== kind ||
        JSON.stringify(state[commandKey].input) !== JSON.stringify(input))) {
      fail("Reconcile the existing time request before changing its selection or details.");
    }
    if (!state[commandKey]) state[commandKey] = { kind, input, requestId: randomId(), state: "PENDING" };
    const pending = copy(state[commandKey]);
    emit();
    const path = "/api/support/time/" + (kind === "SHARED" ? "shared" : kind === "MANUAL" ? "manual" : "independent");
    try {
      const result = await request(path, { method: "POST", payload: { ...input, requestId: pending.requestId } });
      if (!current(stamp)) return;
      if (kind === "INDEPENDENT") {
        if (!result?.id || result.mode !== "INDEPENDENT" || result.erpUser !== identity.erpUser ||
            result.erpSite !== identity.erpSite || result.taskId !== input.taskId ||
            result.verified !== true || !["running","paused"].includes(result.status)) fail("Independent timer Start is not verified.");
        state.time.active = state.time.active.filter(row => row.id !== result.id);
        state.time.active.push(result);
        state.notice = "Independent timer started.";
        state[commandKey] = null; clearTimeDraft(kind); return result;
      }
      const accepted = acceptMulti(result, pending);
      if (kind === "MANUAL" ? result.status === "completed" : ["running","paused","completed","discarded"].includes(result.status)) {
        state[commandKey] = null;
        clearTimeDraft(kind);
      } else state[commandKey].receipt = result;
      emit(); return accepted;
    } catch (error) {
      if (!current(stamp)) return;
      if (error.manual?.persisted && error.manual.requestId === pending.requestId && error.manual.result) {
        // A durable manual intake is retained even when validation rejected it.
        state[commandKey].uncertain = true;
        acceptMulti(error.manual.result, pending);
        state[commandKey].receipt = error.manual.result;
      } else if (startWasRejected(error, pending, kind)) {
        state[commandKey] = null;
      } else {
        state[commandKey].uncertain = true;
        if (error.timer?.id && error.timer.mode === kind && error.timer.requestId === pending.requestId) {
          acceptMulti(error.timer, pending);
          state[commandKey].receipt = error.timer;
        }
      }
      throw error;
    }
  });
  const startShared = values => submitMulti("SHARED", values);
  const startIndependent = values => submitMulti("INDEPENDENT", values);
  const saveManual = values => {
    if (state.authorized && !state.busy && !state.manualCommand) {
      // Preserve the user's Dubai wall-clock text; normalized UTC belongs only to the immutable command.
      setTimeDraft("MANUAL", values);
      state.manualDraft = copy(values);
    }
    return submitMulti("MANUAL", values);
  };
  const multiAction = (kind, id, action) => operation(false, async stamp => {
    if (!["SHARED","MANUAL"].includes(kind) || !["pause","resume","stop","reconcile"].includes(action) ||
        kind === "MANUAL" && action !== "reconcile") fail("Invalid multi-task time action.");
    if (action !== "reconcile" && (state.time?.available !== true || state.time?.multi?.available !== true)) {
      fail("Only retained-request verification is available while time tracking is unavailable.");
    }
    const rows = [...(state.time?.multi?.active || []), ...(state.time?.multi?.history || [])];
    const known = rows.find(row => row.mode === kind && (kind === "MANUAL" ? row.requestId === id : row.id === id));
    if (!known) fail("The time record is not available to this account.");
    if (action === "resume" && known.assignmentBoundary) fail(assignmentHandoffMessage(known));
    const path = "/api/support/time/" + (kind === "SHARED" ? "shared" : "manual") + "/" + encodeURIComponent(id) + "/" + action;
    try {
      const result = await request(path, { method: "POST", payload: {} });
      if (!current(stamp)) return;
      const expected = { kind, requestId: known.requestId, ...(kind === "SHARED" ? { id: known.id } : {}) };
      const accepted = acceptMulti(result, expected);
      const commandKey = kind === "MANUAL" ? "manualCommand" : "multiCommand";
      if (state[commandKey]?.requestId === result.requestId &&
          (kind === "MANUAL" ? result.status === "completed" : ["completed","discarded"].includes(result.status))) {
        state[commandKey] = null;
        clearTimeDraft(kind);
      }
      emit(); return accepted;
    } catch (error) {
      if (!current(stamp)) return;
      if (error.timer?.id === known.id) acceptMulti(error.timer, { kind, requestId: known.requestId, id: known.id });
      throw error;
    }
  });
  const retryMulti = kind => {
    const pending = kind === "MANUAL" ? state.manualCommand : state.multiCommand || state.manualCommand;
    if (!pending) return Promise.resolve(null);
    return submitMulti(pending.kind, pending.input);
  };
  return { setIdentity, setTimeDraft, getState: () => copy(state), loadAssignments, selectTask, openAssignmentTask, assign, reconcileAssignment,
    loadTime, refreshTime, selectTimeTask, startTime, timerAction, resumeAssignment, startShared, startIndependent, saveManual, multiAction, retryMulti };
}

const renderAssignmentRecovery = (pending, busy) => {
  if (!pending || pending.state !== "PENDING") return "";
  const receipt = pending.receipt, recovery = receipt?.recovery;
  const labels = rows => (rows || []).map(row => row.id + " · " + row.assignee).join(", ") || "Unassigned";
  return '<div data-assignment-recovery><p role="status">Assignment pending verification. Request: '+esc(pending.payload.requestId)+'</p>'+
    '<p>Original requested assignee: '+esc(pending.payload.assignee)+'</p>'+
    (recovery ? '<p>Recovery owner: '+esc(recovery.actor)+' · Channel: '+esc(receipt.intent?.channel)+'</p>'+
      '<p>Original native assignments: '+esc(labels(recovery.originalAssignments))+'</p>'+
      (recovery.nativeReadbackVerified ? '<p>Latest verified open native assignments: '+esc(labels(recovery.nativeAssignments))+'</p>' : '')+
      '<p>Dispatched native stages: '+esc(recovery.dispatchedStages?.join(', ') || 'None')+'</p>'+
      (recovery.timeBoundary ? '<p>Time is retained at the original cutoff. Frozen intervals cannot resume, and the original assignment stays fenced.</p>' : '')+
      '<p>'+esc(recovery.nextAction)+'</p>'+
      (recovery.requiredEvidence?.length ? '<p>Required native evidence:</p><ul>'+recovery.requiredEvidence.map(value=>'<li>'+esc(value)+'</li>').join('')+'</ul>' : '')+
      (recovery.dispatchedStages?.length && !recovery.outcomeSourceAvailable
        ? '<p role="status">Automatic cancellation is unavailable: the authoritative native operation journal has not been verified. An unchanged ToDo or an error response does not prove cancellation.</p>' : '') : '')+
    '<button type="button" class="sp-plain-btn" data-assignment-reconcile'+busy+'>Check native result</button>'+
    (recovery?.canResume === false ? '' : ' <button type="button" class="sp-plain-btn" data-assignment-resume'+busy+'>Resume same command</button>')+'</div>';
};

function renderSupportAssignmentsContent(state) {
  if (!state?.authorized || !state.admin) return "";
  const busy = state.busy ? " disabled" : "";
  const options = state.options;
  const locked = !options?.writesAvailable || !state.assignment || state.assignmentCommand?.state === "PENDING" || Boolean(state.assignment?.pendingRequestId);
  return '<section class="sp-panel"><div class="sp-panel-head"><h2>Choose a task</h2><button type="button" class="sp-plain-btn" data-assignment-refresh'+busy+'>Refresh</button></div>' +
    renderSupportStaffError(state.error) +
    (state.notice ? '<p role="status">'+esc(state.notice)+'</p>' : '') +
    (options && !options.writesAvailable ? '<p role="status">Native assignment is not enabled for this environment.</p>' : '') +
    (options?.reassignmentUnavailableReason ? '<p role="status">'+esc(options.reassignmentUnavailableReason)+'</p>' : '') +
    '<form data-assignment-select><label>ERP Task ID<input name="taskId" list="support-assignment-task-list" value="'+esc(state.taskId)+'" required'+busy+'></label><datalist id="support-assignment-task-list">'+
    (options?.tasks || []).map(row=>'<option value="'+esc(row.id)+'">'+esc(row.title+' · '+row.approvalState)+'</option>').join('')+
    '</datalist><button type="submit" class="sp-plain-btn"'+busy+'>Read current assignment</button></form>'+
    (state.assignment ? '<p>State: '+esc(state.assignment.state)+' · Current assignee: '+esc((state.assignment.nativeAssignments || []).map(row=>row.assignee).join(', ') || 'Unassigned')+'</p>' : '')+
    (state.assignment?.recoveryOwner ? '<p role="status">Pending request '+esc(state.assignment.pendingRequestId)+' must be reconciled by its original Admin: '+esc(state.assignment.recoveryOwner)+'.</p>' : '')+
    '<form data-assignment-command><label>Assignee<select name="assignee" required'+(locked ? ' disabled' : busy)+'><option value="">Choose assignee</option>'+
    (options?.assignees || []).map(row=>'<option value="'+esc(row.erpUser)+'">'+esc(row.fullName || row.erpUser)+'</option>').join('')+
    '</select></label><label>Action<select name="action"'+(locked?' disabled':busy)+'><option value="ASSIGN">Approve and Assign</option><option value="REASSIGN"'+(options?.reassignmentAvailable===false?' disabled':'')+'>Reassign</option></select></label>'+
    '<label>Reason (required for reassignment)<input name="reason" maxlength="1000"'+(locked?' disabled':busy)+'></label>'+
    '<button type="submit" class="sp-plain-btn"'+(locked?' disabled':busy)+'>Verify assignment in ERP</button></form>'+
    renderAssignmentRecovery(state.assignmentCommand, busy)+'</section>';
}

// The task is fixed by the row action; it is never editable inside this form.
export function renderSupportAssignmentDialog(state) {
  if (!state?.authorized || !state.admin) return "";
  const options = state.options, assignment = state.assignment;
  const task = options?.tasks?.find(row => String(row.id || row.erpTaskId) === state.taskId);
  const currentAssignments = assignment?.nativeAssignments || [];
  const pending = state.assignmentCommand?.state === "PENDING" ? state.assignmentCommand : null;
  const reassign = pending ? pending.payload.action === "REASSIGN" : currentAssignments.length > 0;
  const action = reassign ? "REASSIGN" : "ASSIGN";
  const locked = state.busy || !state.taskId || !options?.writesAvailable || !assignment ||
    Boolean(pending || assignment.pendingRequestId) || (reassign && options.reassignmentAvailable === false);
  const disabled = locked ? " disabled" : "";
  const recipient = pending?.payload.assignee || "";
  const reason = pending?.payload.reason || "";
  const label = reassign ? "Reassign task" : assignment?.approved === false ? "Approve and assign" : "Assign task";
  const title = assignment?.taskId === state.taskId && typeof assignment.taskTitle === "string" && assignment.taskTitle.trim()
    ? assignment.taskTitle.trim() : task?.title || state.taskId || "Selected task";
  return '<section class="support-assignment-editor" data-assignment-task-context>' +
    '<div class="sp-panel-head"><div><h3>'+esc(title)+'</h3><p>'+esc(state.taskId)+'</p></div>' +
    '<button type="button" class="sp-plain-btn" data-assignment-refresh'+(state.busy?' disabled':'')+'>Refresh</button></div>' +
    renderSupportStaffError(state.error) +
    (state.notice ? '<p role="status">'+esc(state.notice)+'</p>' : '') +
    (state.busy && !assignment ? '<p role="status" data-assignment-loading>Loading the current assignment and eligible team members…</p>' : '') +
    (options && !options.writesAvailable ? '<p role="status">Assignment is not enabled for this workspace.</p>' : '') +
    (reassign && options?.reassignmentUnavailableReason ? '<p role="status">'+esc(options.reassignmentUnavailableReason)+'</p>' : '') +
    (assignment ? '<p>Current assignee: <strong>'+esc(currentAssignments.map(row=>row.assignee).join(', ') || 'Unassigned')+'</strong></p>' : '') +
    (assignment?.recoveryOwner ? '<p role="status">This task has a pending request owned by '+esc(assignment.recoveryOwner)+'. It must be verified before another assignment.</p>' : '') +
    '<form data-assignment-command><input type="hidden" name="action" value="'+action+'">' +
    '<label>Assignee<select name="assignee" required'+disabled+'><option value="">Choose assignee</option>' +
    (options?.assignees || []).map(row=>'<option value="'+esc(row.erpUser)+'"'+(row.erpUser===recipient?' selected':'')+'>'+esc(row.fullName && row.fullName!==row.erpUser ? row.fullName+' — '+row.erpUser : row.erpUser)+'</option>').join('') +
    '</select></label><label>'+ (reassign ? 'Reason for reassignment' : 'Assignment note (optional)') +
    '<input name="reason" maxlength="1000" value="'+esc(reason)+'"'+(reassign?' required minlength="3"':'')+disabled+'></label>' +
    '<button type="submit" class="btn primary"'+disabled+'>'+label+'</button></form>' +
    renderAssignmentRecovery(pending, state.busy?' disabled':'')+'</section>';
}

function renderSupportTimeContent(state) {
  if (!state?.authorized) return "";
  const time = state.time, busy = state.busy ? " disabled" : "";
  const tasks = time?.catalog?.tasks || [];
  const canStart = time?.available === true && supportTaskCatalogActionable(time.catalog);
  const draft = state.startCommand?.input || state.timeDrafts?.SINGLE || {};
  const fieldsDisabled = !canStart || state.busy || state.startCommand ? " disabled" : "";
  const duration = value => formatSupportTimerSeconds(value);
  const rows = [...(time?.active || []),...(time?.history || [])].filter((row,index,all)=>all.findIndex(other=>other.id===row.id)===index);
  return '<section class="sp-panel"><div class="sp-panel-head"><h2>Task timer</h2><button class="sp-plain-btn" type="button" data-time-refresh'+busy+'>Refresh server time</button></div>'+
    '<div data-time-operation-feedback>'+renderSupportStaffError(state.error)+(state.notice?'<p role="status">'+esc(state.notice)+'</p>':'')+
    (state.timeRefreshError?'<p role="status">'+esc(state.timeRefreshError)+'</p>':'')+
    (state.timeSyncNotice?'<p role="status">'+esc(state.timeSyncNotice)+'</p>':'')+
    (time?.available===false?'<p role="status">Time tracking is not available in this workspace.</p>':'')+'</div>'+
    '<form data-time-start><label>Assigned task<select name="taskId" required'+fieldsDisabled+'><option value="">Choose task</option>'+
    tasks.filter(row=>row.canStart && row.available !== false).map(row=>'<option value="'+esc(row.id)+'"'+(row.id === (draft.taskId ?? state.selectedTimeTaskId) ? ' selected' : '')+'>'+esc(row.title+' · '+row.id)+'</option>').join('')+'</select></label>'+
    '<label>Activity<select name="activity" required'+fieldsDisabled+'>'+
    (time?.activities || []).map(row=>'<option value="'+esc(row.name)+'"'+(row.name === draft.activity ? ' selected' : '')+'>'+esc(row.name)+'</option>').join('')+'</select></label>'+
    '<label>Description<input name="description" value="'+esc(draft.description || '')+'" required maxlength="1000"'+fieldsDisabled+'></label>'+
    '<button class="sp-plain-btn" type="submit"'+(canStart?busy:' disabled')+'>'+(state.startCommand?'Retry same Start':'Start')+'</button></form>'+
    '<div data-time-single-records>'+rows.map(row=>'<article class="sp-panel"><strong>'+esc(row.taskId)+'</strong><p>'+esc(row.status)+' · <span data-support-timer-display="'+esc(supportTimerDisplayKey(row))+'">'+duration(row.elapsedSeconds)+'</span> · '+esc(row.saveState)+'</p>'+
      (row.timesheet?'<p>ERP Timesheet: '+esc(row.timesheet)+'</p>':'')+
      (timeRepresentationReviewNotice(row) || assignmentHandoffNotice(row))+
      (row.status==='running'?'<button class="sp-plain-btn" type="button" data-time-action="pause" data-time-id="'+esc(row.id)+'"'+busy+'>Pause</button> ':'')+
      (row.status==='paused'&&!row.assignmentBoundary?'<button class="sp-plain-btn" type="button" data-time-action="resume" data-time-id="'+esc(row.id)+'"'+busy+'>Resume</button> ':'')+
      (['running','paused'].includes(row.status)?'<button class="sp-plain-btn" type="button" data-time-action="stop" data-time-id="'+esc(row.id)+'"'+busy+'>Stop and save</button>':'')+
      (['syncing','needs_review'].includes(row.status)&&!timeRepresentationReviewMessage(row)?'<button class="sp-plain-btn" type="button" data-time-action="reconcile" data-time-id="'+esc(row.id)+'"'+busy+'>Verify ERP result</button>':'')+
      (['syncing','needs_review'].includes(row.status)&&row.saveState==='PENDING'?'<button class="sp-plain-btn" type="button" data-time-action="stop" data-time-id="'+esc(row.id)+'"'+busy+'>Retry same save</button>':'')+'</article>').join('')+'</div></section>'+renderSupportMultiTime(state);
}


export function renderSupportMultiTime(state) {
  if (!state?.authorized || !state.time?.multi) return "";
  const time = state.time, multi = time.multi, pending = state.multiCommand, manualPending = state.manualCommand;
  const available = time.available === true && multi.available === true &&
    supportTaskCatalogActionable(time.catalog);
  const disabled = state.busy || !available || pending ? " disabled" : "";
  const manualDisabled = disabled || manualPending || multi.manualAvailable !== true ? " disabled" : "";
  const allTasks = time.catalog?.tasks || [];
  const live = allTasks.filter(task => task.canStart && task.available !== false && task.application?.id && task.projectId);
  const historical = allTasks.filter(task => task.available !== false && task.application?.id && task.projectId);
  const draft = state.manualDraft || state.timeDrafts?.MANUAL || {};
  const sharedDraft = pending?.kind === "SHARED" ? pending.input : state.timeDrafts?.SHARED || {};
  const independentDraft = pending?.kind === "INDEPENDENT" ? pending.input : state.timeDrafts?.INDEPENDENT || {};
  const activity = (locked, selected = "") => '<label>Activity<select name="activity" required'+locked+'>'+
    (time.activities || []).map(row=>'<option value="'+esc(row.name)+'"'+(row.name===selected?' selected':'')+'>'+esc(row.name)+'</option>').join("")+'</select></label>';
  const picker = (tasks, locked, selections = [], weights = {}) => {
    const selected = new Map((Array.isArray(selections) ? selections : []).map(row =>
      typeof row === "string" ? [row, 1] : [row?.taskId, row?.weight ?? 1]));
    return '<label>Tasks<select name="taskIds" multiple size="6" required'+locked+'>'+
      tasks.map(task=>'<option value="'+esc(task.id)+'"'+(selected.has(task.id)?' selected':'')+'>'+esc(task.title+' · '+task.id+' · '+task.company)+'</option>').join("")+
      '</select></label><p>Select tasks in one ERP Company. Every task has an equal share unless you set effort weights.</p>'+
      '<details><summary>Effort weights</summary>'+
      tasks.map(task=>'<label>'+esc(task.id)+'<input type="number" name="'+esc("weight:"+task.id)+'" min="1" max="100" step="1" value="'+esc(Object.hasOwn(weights, task.id) ? weights[task.id] : selected.get(task.id) ?? 1)+'"'+locked+'></label>').join("")+'</details>';
  };
  const description = (locked, maximum, value = "") => '<label>Work description<input name="description" value="'+esc(value)+'" required maxlength="'+maximum+'"'+locked+'></label>';
  const fmt = raw => {
    const seconds = Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
    return Math.floor(seconds/3600)+'h '+Math.floor(seconds%3600/60)+'m '+seconds%60+'s';
  };
  const buttons = row => {
    const locked = state.busy ? " disabled" : "";
    const button = (action, label) => '<button class="sp-plain-btn" type="button" data-multi-kind="'+esc(row.mode)+
      '" data-multi-id="'+esc(row.mode==="MANUAL"?row.requestId:row.id)+'" data-multi-action="'+action+'"'+locked+'>'+label+'</button> ';
    if (row.mode === "MANUAL") return ["syncing","needs_review"].includes(row.status)
      ? button("reconcile", row.saveState==="NOT_RECORDED" ? "Check retained request" : "Verify ERP result") : "";
    return (row.status==="running" ? button("pause","Pause") : "")+
      (row.status==="paused" && !row.assignmentBoundary ? button("resume","Resume") : "")+
      (["running","paused"].includes(row.status) ? button("stop","Stop and save") : "")+
      (["syncing","needs_review"].includes(row.status) ? button("reconcile","Verify ERP result") : "")+
      (["syncing","needs_review"].includes(row.status) && row.saveState==="PENDING" ? button("stop","Retry same save") : "");
  };
  const rows = [...(multi.active || []),...(multi.history || [])]
    .filter((row,index,all)=>all.findIndex(other=>other.id===row.id)===index);
  return '<section class="sp-panel"><h2>Shared and independent time</h2><div data-time-multi-feedback>'+
    (!available ? '<p role="status">Shared time is not available for this environment yet.</p>' : "")+
    (pending ? '<p role="status">Time request retained: '+esc(pending.requestId)+'. Its selection and details stay fixed while it is being verified.</p>'+
      '<button class="sp-plain-btn" type="button" data-time-multi-retry="'+esc(pending.kind)+'"'+
      (state.busy || !available || pending.kind==="MANUAL" && !multi.manualAvailable ? " disabled" : "")+'>Retry original request</button>' : "")+
    '</div><h3>Shared timer</h3><form data-time-shared-start>'+picker(live,disabled,sharedDraft.tasks,sharedDraft.weights)+activity(disabled,sharedDraft.activity)+description(disabled,1000,sharedDraft.description)+
    '<button class="sp-plain-btn" type="submit"'+disabled+'>Start shared timer</button></form>'+
    '<h3>Independent timer</h3><p>Track up to eight assigned tasks independently. Finish shared or single time before switching modes.</p>'+
    '<form data-time-independent-start><label>Assigned task<select name="taskId" required'+disabled+'><option value="">Choose task</option>'+
    live.map(task=>'<option value="'+esc(task.id)+'"'+(task.id===independentDraft.taskId?' selected':'')+'>'+esc(task.title+' · '+task.id)+'</option>').join("")+
    '</select></label>'+activity(disabled,independentDraft.activity)+description(disabled,1000,independentDraft.description)+
    '<button class="sp-plain-btn" type="submit"'+disabled+'>Start independent timer</button></form>'+
    '<h3>Manual time</h3><div data-time-manual-feedback>'+
    (manualPending ? '<p role="status">Manual request retained: '+esc(manualPending.requestId)+'.</p>'+
      '<button class="sp-plain-btn" type="button" data-time-multi-retry="MANUAL"'+
      (state.busy || !available || multi.manualAvailable !== true ? " disabled" : "")+'>Retry original manual request</button>' : "")+
    (multi.manualAvailable !== true ? '<p role="status">Manual time is awaiting verified assignment history and existing ERP time checks.</p>' : "")+
    '</div><form data-time-manual-save>'+picker(historical,manualDisabled,draft.tasks || [],draft.weights)+activity(manualDisabled,draft.activity)+
    '<label>Total minutes<input type="number" name="minutes" value="'+esc(draft.minutes ?? '')+'" min="1" max="720" step="1" required'+manualDisabled+'></label>'+
    '<label>Work ended (Dubai time)<input type="datetime-local" name="endedAt" value="'+esc(draft.endedAt || '')+'" required'+manualDisabled+'></label>'+
    description(manualDisabled,500,draft.description)+'<button class="sp-plain-btn" type="submit"'+manualDisabled+'>Record manual time</button></form>'+
    '<div data-time-multi-records>'+rows.map(row=>{
      const nativeVerified = row.status==="completed" && row.verified===true && row.saveState==="VERIFIED" && row.timesheet;
      const heading = row.mode==="MANUAL" ? "Manual time" : "Shared timer";
      const status = row.status==="completed" && !nativeVerified ? "ERP confirmation pending" : row.status;
      return '<article class="sp-panel"><h3>'+heading+'</h3><p>'+esc(status)+' · '+
        (row.mode==="MANUAL" ? "Reported duration: " : "Measured duration: ")+'<span data-support-timer-display="'+esc(supportTimerDisplayKey(row))+'">'+fmt(row.elapsedSeconds)+'</span></p>'+
        '<p>'+esc((row.tasks || []).map(task=>task.taskId).join(", "))+'</p>'+
        (row.saveState==="NOT_RECORDED" ? '<p role="status">Retained request awaiting assignment validation. ERP time has not been recorded.</p>' : "")+
        (row.errorCode ? '<p role="status">'+esc(row.errorCode)+'</p>' : "")+
        assignmentHandoffNotice(row)+
        (nativeVerified ? '<p>Verified Draft non-billable ERP Timesheet: '+esc(row.timesheet)+'</p>' : "")+
        (Array.isArray(row.allocation) ? '<table><thead><tr><th>Task</th><th>Allocated time</th></tr></thead><tbody>'+
          row.allocation.map(item=>'<tr><td>'+esc(item.task)+'</td><td>'+fmt(item.seconds)+'</td></tr>').join("")+'</tbody></table>' : "")+
        buttons(row)+'</article>';
    }).join("")+'</div></section>';
}

export function renderSupportAssignments(state) {
  if (!state?.authorized || !state.admin) return "";
  return renderSupportStaffPage({ id: "assignments", title: "Approve & Assign", eyebrow: "Administration", iconName: "tasks",
    description: "Review a ticket and assign the work to an eligible team member.", body: renderSupportAssignmentsContent(state) });
}

function renderRetainedTimeRecovery(state) {
  const singles = [...(state.time?.active || []), ...(state.time?.history || [])];
  const multis = [...(state.time?.multi?.active || []), ...(state.time?.multi?.history || [])];
  const commands = [["Timer Start", state.startCommand], ["Time request", state.multiCommand], ["Manual request", state.manualCommand]]
    .filter(([, command]) => command);
  if (!commands.length && !singles.length && !multis.length) return "";
  const locked = state.busy ? " disabled" : "";
  const requests = commands.map(([label, command]) => '<p>' + label + ' retained: <strong>' + esc(command.requestId) +
    '</strong>. Its original selection stays fixed while the outcome is checked.</p>').join("");
  const rows = [...singles.map(row => ({ row, multi: false })), ...multis.map(row => ({ row, multi: true }))];
  const records = rows.filter(({ row, multi }, index, all) => all.findIndex(other => other.multi === multi && other.row.id === row.id) === index)
    .map(({ row, multi }) => {
      const canReconcile = ["syncing", "needs_review"].includes(row.status) && !timeRepresentationReviewMessage(row) && Boolean(row.id) &&
        (!multi || ["SHARED", "MANUAL"].includes(row.mode) && (row.mode !== "MANUAL" || row.requestId));
      const attrs = multi ? 'data-multi-kind="' + esc(row.mode) + '" data-multi-id="' +
        esc(row.mode === "MANUAL" ? row.requestId : row.id) + '" data-multi-action="reconcile"'
        : 'data-time-id="' + esc(row.id) + '" data-time-action="reconcile"';
      return '<article class="sp-panel"><h3>' + esc(row.taskId || row.mode || "Time record") +
        '</h3><p>Retained reference: ' + esc(row.requestId || row.id) + '</p><p>Last recorded state: ' +
        esc(row.status) + ' · ' + esc(row.saveState || "Confirmation pending") + '</p>' +
        timeRepresentationReviewNotice(row) +
        (row.timesheet && row.verified === true && row.saveState === "VERIFIED" ? '<p>Verified ERP Timesheet: ' + esc(row.timesheet) + '</p>' : '') +
        (canReconcile ? '<button type="button" class="sp-plain-btn" ' + attrs + locked + '>Verify retained result</button>' : '') + '</article>';
    }).join("");
  return '<section class="sp-panel" data-time-retained-recovery><div class="sp-panel-head"><h2>Retained time requests</h2>' +
    '<button type="button" class="sp-plain-btn" data-time-refresh' + locked + '>Check retained requests</button></div>' +
    '<p>These references are preserved from this account. Check their outcome before creating replacement time entries. New timers and resubmissions are unavailable here.</p>' +
    requests + records + '</section>';
}

export function renderSupportTime(state) {
  if (!state?.authorized) return "";
  const external = state.time?.externalTimeTracking || state.externalTimeTracking;
  const externalUrl = supportExternalTimeUrl(external);
  const heading = { id: "time", title: "My Time", eyebrow: "My work", iconName: "clock",
    description: "Keep work time connected to the right task and application." };
  const retained = renderRetainedTimeRecovery(state);
  if (externalUrl) return renderSupportStaffPage({ ...heading,
    body: renderSupportStaffError(state.error, "Time tracking status couldn't be refreshed.") +
      renderSupportStaffUnavailable({ title: "Continue your time tracking in DevPulse",
        description: "Your existing DevPulse session and timers continue there. Select the same ERP task to record time. In-portal timers are not enabled for this release.",
        externalTimeTracking: external, actionLabel: "Open DevPulse time tracking",
        notes: ["Keep your active timers running in DevPulse.", "Record work against the same ERP task.", "Create internal tasks here, then continue time tracking there."] }) + retained });
  if (state.time?.available !== true) return renderSupportStaffPage({ ...heading,
    actions: '<button type="button" class="sp-plain-btn" data-time-refresh' + (state.busy ? ' disabled' : '') + '>Refresh time tools</button>',
    body: renderSupportStaffError(state.error, "Time tracking couldn't be refreshed.") +
      (state.busy && !state.time ? '<section class="sp-panel"><p class="sp-empty" role="status">Loading time tools…</p></section>'
        : renderSupportStaffUnavailable({ title: "Time tracking isn't available here yet",
          description: "Continue managing your assigned tasks in Support. Your administrator can confirm the time-tracking tools available to you.",
          notes: ["Existing work records are preserved.", "New in-portal timers are not started while time tracking is unavailable."] })) + retained });
  return renderSupportStaffPage({ ...heading, body: renderSupportTimeContent(state) });
}

/** Refresh server-derived records without replacing any existing input node.
 * New eligibility may disable/remove stale select options; draft text and focus
 * remain attached to the same controls. No business action is dispatched here. */
export function patchSupportTimeReadView(view, state, { clearDrafts = [], selectTimeTaskId = "" } = {}) {
  if (!view?.querySelector("[data-time-start]") || !state?.authorized) return false;
  const template = view.ownerDocument.createElement("template");
  template.innerHTML = renderSupportTimeContent(state);
  for (const selector of ["[data-time-operation-feedback]", "[data-time-single-records]", "[data-time-multi-records]", "[data-time-multi-feedback]", "[data-time-manual-feedback]"]) {
    const current = view.querySelector(selector), next = template.content.querySelector(selector);
    if (current) current.replaceChildren(...(next ? [...next.childNodes] : []));
  }
  const forms = [["[data-time-start]", "SINGLE"], ["[data-time-shared-start]", "SHARED"],
    ["[data-time-independent-start]", "INDEPENDENT"], ["[data-time-manual-save]", "MANUAL"]];
  // Catalog/availability changes may add or remove controls. Rebuild from the retained draft then.
  for (const [selector] of forms) {
    const form = view.querySelector(selector), fresh = template.content.querySelector(selector);
    if (Boolean(form) !== Boolean(fresh)) return false;
    if (form && JSON.stringify([...form.elements].map(item => [item.tagName, item.name, item.type])) !==
        JSON.stringify([...fresh.elements].map(item => [item.tagName, item.name, item.type]))) return false;
  }
  for (const [selector, kind] of forms) {
    const form = view.querySelector(selector), fresh = template.content.querySelector(selector);
    if (!form) continue;
    const clear = clearDrafts.includes(kind);
    const draft = kind === "SINGLE" ? state.startCommand?.input || state.timeDrafts?.SINGLE || {}
      : kind === "MANUAL" ? state.manualDraft || state.timeDrafts?.MANUAL || {}
      : state.multiCommand?.kind === kind ? state.multiCommand.input : state.timeDrafts?.[kind] || {};
    for (const control of form.elements) {
      const candidate = fresh ? [...fresh.elements].find(item => item.tagName === control.tagName &&
        item.name === control.name && item.type === control.type) : null;
      control.disabled = candidate ? candidate.disabled : true;
      if (control.tagName === "BUTTON" && candidate) control.textContent = candidate.textContent;
      if (control.tagName === "SELECT" && candidate && (clear || control.innerHTML !== candidate.innerHTML)) {
        const hasDraft = control.name === "taskIds" ? Array.isArray(draft.tasks) : Object.hasOwn(draft, control.name);
        const desired = control.name === "taskIds" ? (draft.tasks || []).map(row => typeof row === "string" ? row : row.taskId) : [draft[control.name]];
        const selected = new Set(!clear && hasDraft ? desired : [...(clear ? candidate.selectedOptions : control.selectedOptions)].map(option => option.value));
        control.replaceChildren(...[...candidate.options].map(option => option.cloneNode(true)));
        for (const option of control.options) option.selected = selected.has(option.value) && !option.disabled;
        if (!control.multiple && ![...control.options].some(option => option.selected)) control.value = "";
      }
      if (clear && candidate && ["INPUT", "TEXTAREA"].includes(control.tagName)) control.value = candidate.value;
      if (kind === "SINGLE" && selectTimeTaskId && control.name === "taskId") control.value = selectTimeTaskId;
    }
  }
  view.querySelectorAll("[data-time-refresh]").forEach(button => { button.disabled = state.busy; });
  return true;
}
