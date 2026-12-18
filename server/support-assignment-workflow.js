import { createHash, randomUUID } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";

const fail = (message, status = 422) => Object.assign(new Error(message), { status });
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const canonical = (value, label, max = 140) => {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) throw fail("Invalid " + label + ".");
  return value;
};
const id = value => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{12,128}$/.test(value)) {
    throw fail("A stable assignment request ID of 12–128 letters, digits, underscores or hyphens is required.");
  }
  return value;
};
let sequence = 0;
function transaction(db, action) {
  const name = "support_assignment_" + (++sequence);
  db.exec("SAVEPOINT " + name);
  try {
    const result = action();
    if (result?.then) throw fail("Assignment commit must be synchronous.", 503);
    db.exec("RELEASE SAVEPOINT " + name);
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT " + name);
    db.exec("RELEASE SAVEPOINT " + name);
    throw error;
  }
}

/** Candidate-store migration only. This does not inspect or alter native ERP schema.
 * W06's original ticket identity, rows, indexes and immutable-identity trigger survive.
 * Unknown columns, foreign-key dependencies and unknown approval constraints fail closed.
 */
export function migrateSupportTicketApproval(db) {
  return transaction(db, () => {
    const original = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='support_client_tickets'").get();
    if (!original) throw fail("Initialize the existing Client intake store before the assignment workflow.", 503);
    const columns = db.prepare("PRAGMA table_info(support_client_tickets)").all().map(row => row.name);
    const expected = ["erp_site", "ticket_id", "request_id", "erp_task_id", "creator", "customer", "company",
      "project_id", "approval_state", "revision", "event_id", "created_ms"];
    if (JSON.stringify(columns) !== JSON.stringify(expected)) {
      throw fail("Unknown Client ticket schema; reviewed approval migration is required.", 503);
    }
    const known = /CHECK\s*\(\s*approval_state\s*=\s*'PENDING_REVIEW'\s*\)/i;
    const migrated = /CHECK\s*\(\s*approval_state\s+IN\s*\(\s*'PENDING_REVIEW'\s*,\s*'APPROVED'\s*\)\s*\)/i;
    if (migrated.test(original.sql)) return { changed: false };
    if (!known.test(original.sql)) throw fail("Unknown Client approval constraint; reviewed migration is required.", 503);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    for (const table of tables) {
      const quoted = '"' + table.name.replaceAll('"', '""') + '"';
      if (db.prepare("PRAGMA foreign_key_list(" + quoted + ")").all()
        .some(row => row.table === "support_client_tickets")) {
        throw fail("Client ticket foreign-key dependencies require a reviewed migration.", 503);
      }
    }
    const objects = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='support_client_tickets' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name").all();
    const before = db.prepare("SELECT * FROM support_client_tickets ORDER BY erp_site,ticket_id").all();
    const replacement = original.sql.replace(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["\x60]?support_client_tickets["\x60]?/i,
      "CREATE TABLE support_client_tickets_w07_migration")
      .replace(known, "CHECK(approval_state IN ('PENDING_REVIEW','APPROVED'))");
    if (replacement === original.sql || !replacement.includes("support_client_tickets_w07_migration")) {
      throw fail("Client approval migration shape was not verified.", 503);
    }
    db.exec(replacement);
    db.exec("INSERT INTO support_client_tickets_w07_migration(" + expected.join(",") + ") SELECT " +
      expected.join(",") + " FROM support_client_tickets");
    db.exec("DROP TABLE support_client_tickets");
    db.exec("ALTER TABLE support_client_tickets_w07_migration RENAME TO support_client_tickets");
    for (const object of objects) db.exec(object.sql);
    const after = db.prepare("SELECT * FROM support_client_tickets ORDER BY erp_site,ticket_id").all();
    if (JSON.stringify(before) !== JSON.stringify(after)) throw fail("Client approval migration reconciliation failed.", 503);
    return { changed: true, preservedRows: after.length };
  });
}

function inputValue(input) {
  const allowed = new Set(["requestId", "taskId", "assignee", "action", "expectedVersion", "reason", "channel"]);
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !allowed.has(key))) throw fail("Unsupported assignment command fields.");
  const action = input.action ?? "ASSIGN";
  if (!["ASSIGN", "REASSIGN"].includes(action)) throw fail("Use ASSIGN or explicit REASSIGN.");
  const channel = input.channel ?? "PORTAL";
  if (!["PORTAL", "WHATSAPP", "EMAIL"].includes(channel)) throw fail("Invalid assignment channel.");
  if (typeof input.expectedVersion !== "string" || !/^[a-f0-9]{64}$/.test(input.expectedVersion)) {
    throw fail("A fresh assignment version is required.", 409);
  }
  const reason = input.reason === undefined ? "" : input.reason;
  if (typeof reason !== "string" || reason !== reason.trim() || reason.length > 1000 ||
      /[\u0000-\u001f\u007f]/.test(reason) || (action === "REASSIGN" && reason.length < 3)) {
    throw fail("Explicit reassignment requires a reason of 3–1000 characters.");
  }
  return Object.freeze({
    requestId: id(input.requestId), taskId: canonical(input.taskId, "ERP Task ID"),
    assignee: canonical(input.assignee, "ERP assignee"), action,
    expectedVersion: input.expectedVersion, reason, channel,
  });
}

/** One command for every channel; native provider results are never treated as success
 * without complete, exact open-ToDo readback. No Task creation or time-writing API exists here.
 */
export function createAssignmentWorkflow({
  db, erpSite: configuredSite, providers, clock = Date.now, leaseMs = 120000,
}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (!db || !providers || ["authorize", "readAssignments", "addAssignment", "removeAssignment"]
    .some(name => typeof providers[name] !== "function")) {
    throw fail("Fresh native authorization, assignment readback and native assignment providers are required.", 503);
  }
  if (typeof clock !== "function" || !Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > 900000) {
    throw fail("Invalid assignment lease configuration.");
  }
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw fail("A valid server clock is required.", 503);
    return value;
  };
  transaction(db, () => {
    migrateSupportTicketApproval(db);
    db.exec([
      "CREATE TABLE IF NOT EXISTS support_assignment_schema(singleton INTEGER PRIMARY KEY CHECK(singleton=1),version INTEGER NOT NULL);",
      "INSERT OR IGNORE INTO support_assignment_schema(singleton,version) VALUES(1,1);",
    ].join("\n"));
    if (db.prepare("SELECT version FROM support_assignment_schema WHERE singleton=1").get()?.version !== 1) {
      throw fail("Unsupported assignment schema; reviewed migration is required.", 503);
    }
    db.exec([
      "CREATE TABLE IF NOT EXISTS support_assignment_states(",
      " erp_site TEXT NOT NULL,task_id TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),",
      " phase TEXT NOT NULL DEFAULT 'READY' CHECK(phase IN ('READY','PENDING','VERIFIED','LOST')),",
      " assignee TEXT,native_todo_id TEXT,event_id TEXT,active_request TEXT,updated_ms INTEGER NOT NULL,",
      " PRIMARY KEY(erp_site,task_id),CHECK(phase!='VERIFIED' OR (assignee IS NOT NULL AND native_todo_id IS NOT NULL AND event_id IS NOT NULL))",
      ");",
      "CREATE TABLE IF NOT EXISTS support_assignment_commands(",
      " erp_site TEXT NOT NULL,request_id TEXT NOT NULL,task_id TEXT NOT NULL,actor TEXT NOT NULL,",
      " payload_hash TEXT NOT NULL,payload_json TEXT NOT NULL,baseline_json TEXT NOT NULL,",
      " state TEXT NOT NULL CHECK(state IN ('PENDING','VERIFIED','CONFLICT')),",
      " add_dispatched INTEGER NOT NULL DEFAULT 0 CHECK(add_dispatched IN (0,1)),",
      " remove_dispatched INTEGER NOT NULL DEFAULT 0 CHECK(remove_dispatched IN (0,1)),",
      " native_todo_id TEXT,event_id TEXT,error_code TEXT,lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,",
      " created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,PRIMARY KEY(erp_site,request_id)",
      ");",
      "CREATE TABLE IF NOT EXISTS support_assignment_time_boundaries(",
      " erp_site TEXT NOT NULL,request_id TEXT NOT NULL,task_id TEXT NOT NULL,actor TEXT NOT NULL,",
      " previous_assignee TEXT NOT NULL,to_do_ids_json TEXT NOT NULL,boundary_ms INTEGER NOT NULL,",
      " boundary_basis TEXT NOT NULL CHECK(boundary_basis='AUTHORIZED_PRE_REMOVE'),receipt_json TEXT,created_ms INTEGER NOT NULL,",
      " PRIMARY KEY(erp_site,request_id)",
      ");",
      "CREATE TRIGGER IF NOT EXISTS support_assignment_boundary_immutable BEFORE UPDATE ON support_assignment_time_boundaries",
      " WHEN OLD.erp_site!=NEW.erp_site OR OLD.request_id!=NEW.request_id OR OLD.task_id!=NEW.task_id OR OLD.actor!=NEW.actor",
      " OR OLD.previous_assignee!=NEW.previous_assignee OR OLD.to_do_ids_json!=NEW.to_do_ids_json OR OLD.boundary_ms!=NEW.boundary_ms",
      " OR OLD.boundary_basis!=NEW.boundary_basis OR (OLD.receipt_json IS NOT NULL AND OLD.receipt_json IS NOT NEW.receipt_json)",
      " BEGIN SELECT RAISE(ABORT,'Assignment time boundary and receipt are immutable'); END;",
      "CREATE TABLE IF NOT EXISTS support_assignment_recoveries(",
      " erp_site TEXT NOT NULL,request_id TEXT NOT NULL,task_id TEXT NOT NULL,actor TEXT NOT NULL,",
      " intent_hash TEXT NOT NULL,native_outcome TEXT NOT NULL CHECK(native_outcome IN ('REJECTED','CANCELLED')),",
      " source_id TEXT NOT NULL,source_revision TEXT NOT NULL,proof_json TEXT NOT NULL,readback_json TEXT NOT NULL,",
      " created_ms INTEGER NOT NULL,PRIMARY KEY(erp_site,request_id)",
      ");",
      "CREATE TRIGGER IF NOT EXISTS support_assignment_recovery_immutable BEFORE UPDATE ON support_assignment_recoveries",
      " BEGIN SELECT RAISE(ABORT,'Native assignment outcome evidence is immutable'); END;",
      "CREATE TRIGGER IF NOT EXISTS support_assignment_recovery_no_delete BEFORE DELETE ON support_assignment_recoveries",
      " BEGIN SELECT RAISE(ABORT,'Native assignment outcome evidence must be retained'); END;",
      "CREATE TABLE IF NOT EXISTS support_assignment_events(",
      " erp_site TEXT NOT NULL,event_id TEXT NOT NULL,task_id TEXT NOT NULL,state_revision INTEGER NOT NULL,",
      " actor TEXT NOT NULL,assignee TEXT NOT NULL,previous_assignee TEXT,native_todo_id TEXT NOT NULL,",
      " request_id TEXT NOT NULL,channel TEXT NOT NULL,reason TEXT NOT NULL,created_ms INTEGER NOT NULL,",
      " PRIMARY KEY(erp_site,event_id),UNIQUE(erp_site,task_id,state_revision)",
      ");",
      "CREATE TABLE IF NOT EXISTS support_assignment_audit(",
      " id INTEGER PRIMARY KEY AUTOINCREMENT,erp_site TEXT NOT NULL,task_id TEXT NOT NULL,request_id TEXT,",
      " actor TEXT NOT NULL,event TEXT NOT NULL,details_json TEXT NOT NULL,created_ms INTEGER NOT NULL",
      ");",
      "CREATE INDEX IF NOT EXISTS idx_support_assignment_pending ON support_assignment_commands(erp_site,state,updated_ms);",
      "CREATE TRIGGER IF NOT EXISTS support_assignment_command_identity BEFORE UPDATE ON support_assignment_commands",
      " WHEN OLD.erp_site!=NEW.erp_site OR OLD.request_id!=NEW.request_id OR OLD.task_id!=NEW.task_id OR OLD.actor!=NEW.actor",
      " OR OLD.payload_hash!=NEW.payload_hash OR OLD.payload_json!=NEW.payload_json OR OLD.baseline_json!=NEW.baseline_json",
      " OR NEW.add_dispatched<OLD.add_dispatched OR NEW.remove_dispatched<OLD.remove_dispatched",
      " OR (OLD.native_todo_id IS NOT NULL AND OLD.native_todo_id IS NOT NEW.native_todo_id)",
      " OR (OLD.event_id IS NOT NULL AND OLD.event_id IS NOT NEW.event_id)",
      " BEGIN SELECT RAISE(ABORT,'Assignment intent and native receipts are immutable'); END;",
    ].join("\n"));
  });
  const user = ctx => {
    if (!ctx?.erpUser) throw fail("An authenticated Admin identity is required.", 401);
    if (ctx.erpSite !== undefined && normalizeErpSite(ctx.erpSite) !== erpSite) {
      throw fail("ERP session site does not match this assignment.", 403);
    }
    return canonical(ctx.erpUser, "ERP user");
  };
  const state = taskId => db.prepare("SELECT * FROM support_assignment_states WHERE erp_site=? AND task_id=?")
    .get(erpSite, taskId) || null;
  const command = requestId => db.prepare("SELECT * FROM support_assignment_commands WHERE erp_site=? AND request_id=?")
    .get(erpSite, requestId) || null;
  const ticket = taskId => db.prepare("SELECT * FROM support_client_tickets WHERE erp_site=? AND erp_task_id=?")
    .get(erpSite, taskId) || null;
  const audit = (taskId, requestId, actor, event, details = {}) => db.prepare(
    "INSERT INTO support_assignment_audit(erp_site,task_id,request_id,actor,event,details_json,created_ms) VALUES(?,?,?,?,?,?,?)")
    .run(erpSite, taskId, requestId, actor, event, JSON.stringify(details), now());
  const ensureState = taskId => {
    db.prepare("INSERT OR IGNORE INTO support_assignment_states(erp_site,task_id,updated_ms) VALUES(?,?,?)")
      .run(erpSite, taskId, now());
    return state(taskId);
  };
  const setState = (row, patch) => {
    const values = { ...patch, revision: row.revision + 1, updated_ms: now() };
    const keys = Object.keys(values);
    const result = db.prepare("UPDATE support_assignment_states SET " + keys.map(key => key + "=?").join(",") +
      " WHERE erp_site=? AND task_id=? AND revision=?").run(...keys.map(key => values[key]), erpSite, row.task_id, row.revision);
    if (result.changes !== 1) throw fail("Assignment state changed; refresh the task.", 409);
    return state(row.task_id);
  };
  const setCommand = (row, patch) => {
    const values = { ...patch, updated_ms: now() };
    const keys = Object.keys(values);
    db.prepare("UPDATE support_assignment_commands SET " + keys.map(key => key + "=?").join(",") +
      " WHERE erp_site=? AND request_id=?").run(...keys.map(key => values[key]), erpSite, row.request_id);
    return command(row.request_id);
  };
  const gateTicket = taskId => {
    db.prepare("UPDATE support_client_tickets SET approval_state='PENDING_REVIEW',revision=revision+1 " +
      "WHERE erp_site=? AND erp_task_id=? AND approval_state!='PENDING_REVIEW'").run(erpSite, taskId);
  };
  const scope = (ctx, value, stage) => ({
    erpSite, actor: user(ctx), taskId: value.taskId, requestId: value.requestId ?? null,
    assignee: value.assignee ?? null, action: value.action ?? null, channel: value.channel ?? null,
    reason: value.reason ?? "", stage,
  });
  async function authorize(ctx, value, stage) {
    const actor = user(ctx);
    const args = scope(ctx, value, stage);
    const proof = await providers.authorize(ctx, args);
    if (user(ctx) !== actor || proof?.verified !== true || proof.erpUser !== actor || proof.isAdmin !== true ||
        (args.assignee && (proof.assignee !== args.assignee || proof.eligible !== true))) {
      throw fail("Current Admin authority or exact eligible assignee was not verified.", 403);
    }
    return actor;
  }
  async function readNative(ctx, value, stage, { includeTask = false } = {}) {
    const actor = await authorize(ctx, value, stage);
    const proof = await providers.readAssignments(ctx, scope(ctx, value, stage));
    if (user(ctx) !== actor || proof?.verified !== true || proof.complete !== true ||
        proof.erpSite !== erpSite || proof.taskId !== value.taskId || !Array.isArray(proof.assignments)) {
      throw fail("Complete native assignment readback was not verified.", 503);
    }
    const names = new Set();
    const records = proof.assignments.map(item => {
      const name = canonical(item?.name, "native ToDo ID");
      if (names.has(name) || item.reference_type !== "Task" || item.reference_name !== value.taskId || item.status !== "Open") {
        throw fail("Native assignment readback has conflicting task, status or ToDo identity.", 503);
      }
      names.add(name);
      return { name, allocated_to: canonical(item.allocated_to, "native ERP assignee"),
        reference_type: "Task", reference_name: value.taskId, status: "Open" };
    }).sort((a, b) => a.name.localeCompare(b.name));
    // The title is display-only and comes from the same authorized exact-Task
    // proof as the ToDo readback. It never changes assignment identity/version.
    return includeTask ? { records, taskTitle: typeof proof.taskTitle === "string" ? proof.taskTitle.trim() : "" } : records;
  }
  const exact = (records, assignee) => records.length === 1 && records[0].allocated_to === assignee;
  const version = (row, records) => {
    const t = ticket(row.task_id);
    return hash({ erpSite, taskId: row.task_id, revision: row.revision, phase: row.phase,
      nativeAssignments: records, ticketRevision: t?.revision ?? null, approvalState: t?.approval_state ?? null });
  };
  const outcomeAdapterAvailable = () => providers.assignmentOutcomesReviewed === true &&
    typeof providers.readAssignmentOutcome === "function";
  const recovered = requestId => db.prepare(
    "SELECT * FROM support_assignment_recoveries WHERE erp_site=? AND request_id=?").get(erpSite, requestId) || null;
  const dispatchedOperations = row => ["add", "remove"].filter(stage => row[stage + "_dispatched"] === 1)
    .map(stage => ({ stage, idempotencyKey: "assignment:" + erpSite + ":" + row.request_id + ":" + stage }));
  const pendingReceipt = (row, records) => {
    const payload = JSON.parse(row.payload_json), operations = dispatchedOperations(row), boundary = timeBoundary(row.request_id);
    return {
      requestId: row.request_id, taskId: row.task_id, state: row.state === "CONFLICT" ? "CONFLICT" : "PENDING",
      verified: false, assignee: payload.assignee, retryable: row.state === "PENDING", errorCode: row.error_code || null,
      intent: { action: payload.action, expectedVersion: payload.expectedVersion, reason: payload.reason, channel: payload.channel },
      recovery: {
        actor: row.actor, dispatchedStages: operations.map(item => item.stage),
        canResume: row.state === "PENDING" && operations.length === 0 && payload.channel === "PORTAL",
        outcomeSourceAvailable: outcomeAdapterAvailable(),
        code: operations.length ? "NATIVE_OPERATION_OUTCOME_REQUIRED" : "ORIGINAL_COMMAND_CAN_RESUME",
        originalAssignments: JSON.parse(row.baseline_json).map(item => ({ id: item.name, assignee: item.allocated_to })),
        ...(records ? { nativeAssignments: records.map(item => ({ id: item.name, assignee: item.allocated_to })),
          nativeReadbackVerified: true } : {}),
        ...(boundary ? { timeBoundary: { boundaryMs: boundary.boundary_ms,
          receiptVerified: Boolean(boundary.receipt_json), frozenIntervalsRetained: true, oldAssignmentRemainsFenced: true } } : {}),
        requiredEvidence: operations.length ? [
          "Complete open native ToDo readback for the original desired assignee, with the previous assignment removed.",
          "Alternatively, an authoritative final native operation journal proving every dispatched operation rejected or cancelled without effect and unable to run later, plus the exact original native assignments.",
        ] : [],
        nextAction: operations.length
          ? "Check the native result. If it is uncertain, an authorized ERP operator must verify the original request outcome; do not resend native operations or restore an old assignment blindly."
          : payload.channel === "PORTAL" ? "Resume this original unchanged command after resolving its recorded prerequisite."
            : "Resume the original request through its authorized channel, or check its native result here.",
      },
    };
  };
  const pending = (row, message = "Native assignment is pending exact readback. No success notification has been emitted.", records) => {
    const error = fail(message, 503);
    error.assignment = pendingReceipt(row, records);
    return error;
  };
  const recoveredReceipt = (row, records) => {
    const outcome = recovered(row.request_id), current = state(row.task_id);
    if (!outcome || outcome.intent_hash !== row.payload_hash) throw pending(row);
    return { requestId: row.request_id, taskId: row.task_id, assignee: JSON.parse(row.payload_json).assignee,
      state: "CANCELLED", verified: false, outcomeVerified: true, nativeOutcome: outcome.native_outcome,
      outcomeEvidence: { sourceId: outcome.source_id, revision: outcome.source_revision },
      version: version(current, records), currentState: current.phase,
      nativeAssignments: records.map(item => ({ id: item.name, assignee: item.allocated_to })),
      frozenIntervalsRetained: true, oldAssignmentRemainsFenced: Boolean(timeBoundary(row.request_id)),
      nextAction: "Read the current assignment and issue a fresh reviewed command. Stop retained time; a frozen interval cannot resume and its old ToDo stays ineligible for a new timer.",
    };
  };
  const markLost = (row, actor) => transaction(db, () => {
    const latest = state(row.task_id);
    if (latest?.phase === "VERIFIED") {
      setState(latest, { phase: "LOST" });
      gateTicket(row.task_id);
      audit(row.task_id, null, actor, "NATIVE_ASSIGNMENT_LOST");
    }
  });
  function verifiedReceipt(row, records) {
    const current = state(row.task_id);
    const payload = JSON.parse(row.payload_json);
    if (row.state !== "VERIFIED" || !exact(records, payload.assignee) ||
        records[0].name !== row.native_todo_id || current?.phase !== "VERIFIED" ||
        current.event_id !== row.event_id || current.native_todo_id !== row.native_todo_id) {
      if (current?.phase === "VERIFIED" && (!exact(records, current.assignee) ||
        records[0].name !== current.native_todo_id)) markLost(current, row.actor);
      throw pending(row, "The original assignment is no longer current. Refresh the task and use an explicit reviewed command.");
    }
    return {
      requestId: row.request_id, taskId: row.task_id, state: "VERIFIED", verified: true,
      assignee: payload.assignee, nativeToDoId: row.native_todo_id, eventId: row.event_id,
      version: version(current, records),
    };
  }
  const owned = (requestId, token) => {
    const row = command(requestId);
    return Boolean(row && row.state === "PENDING" && row.lease_token === token &&
      row.lease_until > now() && state(row.task_id)?.active_request === requestId);
  };
  function claim(row) {
    return transaction(db, () => {
      row = command(row.request_id);
      if (row.state !== "PENDING") return null;
      if (row.lease_token && row.lease_until > now()) return null;
      if (state(row.task_id)?.active_request !== row.request_id) throw fail("Assignment command no longer owns this task.", 409);
      const token = randomUUID();
      setCommand(row, { lease_token: token, lease_until: now() + leaseMs });
      audit(row.task_id, row.request_id, row.actor, "COMMAND_CLAIMED");
      return token;
    });
  }
  const change = (requestId, token, patch, event) => transaction(db, () => {
    if (!owned(requestId, token)) throw fail("Assignment claim expired; reconcile this same command.", 409);
    const row = setCommand(command(requestId), { ...patch, lease_until: now() + leaseMs });
    audit(row.task_id, requestId, row.actor, event);
    return row;
  });
  const release = (requestId, token) => {
    if (!token) return;
    transaction(db, () => {
      const row = command(requestId);
      if (row?.lease_token === token) setCommand(row, { lease_token: null, lease_until: 0 });
    });
  };
  function guardObserved(row, records) {
    const payload = JSON.parse(row.payload_json), baseline = JSON.parse(row.baseline_json);
    const original = new Map(baseline.map(item => [item.name, item.allocated_to]));
    if (records.filter(item => item.allocated_to === payload.assignee).length > 1 ||
        records.some(item => item.allocated_to !== payload.assignee && original.get(item.name) !== item.allocated_to)) {
      throw pending(row, "Unexpected concurrent native assignments require review. Existing collaborators were preserved.");
    }
  }
  const timeBoundary = requestId => db.prepare(
    "SELECT * FROM support_assignment_time_boundaries WHERE erp_site=? AND request_id=?").get(erpSite, requestId) || null;
  const previousAssignments = row => {
    const payload = JSON.parse(row.payload_json);
    return JSON.parse(row.baseline_json).filter(item => item.allocated_to !== payload.assignee);
  };
  async function freezePreviousTime(ctx, requestId, token, records) {
    let row = command(requestId);
    const payload = JSON.parse(row.payload_json), previous = previousAssignments(row);
    if (payload.action !== "REASSIGN" || !previous.length) {
      // A previously verified native ToDo disappeared outside this workflow.
      // Poll time cannot establish its historical cutoff, even when restoring
      // the same user. Retain the command for a reviewed native-audit resolution.
      const current = state(row.task_id);
      if (payload.action === "REASSIGN" && current?.assignee && !JSON.parse(row.baseline_json).length) {
        change(requestId, token, { error_code: "HISTORICAL_ASSIGNMENT_BOUNDARY_REQUIRED" }, "EXTERNAL_BOUNDARY_REVIEW_REQUIRED");
        throw pending(command(requestId), "The prior native assignment was removed outside this workflow. Its audited time boundary is required before reassignment.");
      }
      return;
    }
    if (previous.length !== 1) throw pending(row, "An exact original assignment is required for the timer boundary.");
    let boundary = timeBoundary(requestId);
    if (!boundary) {
      if (row.add_dispatched || row.remove_dispatched || !records.some(item => item.name === previous[0].name &&
          item.allocated_to === previous[0].allocated_to)) {
        change(requestId, token, { error_code: "HISTORICAL_ASSIGNMENT_BOUNDARY_REQUIRED" }, "EXTERNAL_BOUNDARY_REVIEW_REQUIRED");
        throw pending(command(requestId), "Native assignment changed before a durable timer boundary. Exact native history requires review.");
      }
      transaction(db, () => {
        if (!owned(requestId, token)) throw fail("Assignment claim expired before the timer boundary.", 409);
        db.prepare("INSERT OR IGNORE INTO support_assignment_time_boundaries(erp_site,request_id,task_id,actor," +
          "previous_assignee,to_do_ids_json,boundary_ms,boundary_basis,created_ms) VALUES(?,?,?,?,?,?,?,?,?)")
          .run(erpSite, requestId, row.task_id, row.actor, previous[0].allocated_to,
            JSON.stringify(previous.map(item => item.name).sort()), Math.floor(now() / 1000) * 1000,
            "AUTHORIZED_PRE_REMOVE", now());
        audit(row.task_id, requestId, row.actor, "ASSIGNMENT_TIME_BOUNDARY_RECORDED");
      });
      boundary = timeBoundary(requestId);
    }
    if (typeof providers.freezeAssignmentTime !== "function") {
      change(requestId, token, { error_code: "AUTHORITATIVE_TIMER_BOUNDARY_UNAVAILABLE" }, "TIME_BOUNDARY_PENDING");
      throw pending(command(requestId), "The authoritative timer ledger must verify the reassignment boundary before native mutation.");
    }
    await authorize(ctx, payload, "freeze-time");
    const value = { ...scope(ctx, payload, "freeze-time"),
      previousAssignee: boundary.previous_assignee, toDoIds: JSON.parse(boundary.to_do_ids_json),
      boundaryMs: boundary.boundary_ms, boundaryBasis: boundary.boundary_basis };
    let proof;
    try { proof = await providers.freezeAssignmentTime(ctx, value); }
    catch (error) {
      if (owned(requestId, token)) change(requestId, token, { error_code: "ASSIGNMENT_TIME_BOUNDARY_PENDING" }, "TIME_BOUNDARY_PENDING");
      throw error;
    }
    if (proof?.verified !== true || proof.complete !== true || proof.erpSite !== erpSite ||
        proof.requestId !== requestId || proof.taskId !== row.task_id || proof.previousAssignee !== value.previousAssignee ||
        proof.boundaryMs !== value.boundaryMs || typeof proof.ledgerId !== "string" || !proof.ledgerId ||
        typeof proof.receiptId !== "string" || !proof.receiptId || !Array.isArray(proof.frozenSessionIds) ||
        proof.frozenSessionIds.some(item => typeof item !== "string" || !item) ||
        new Set(proof.frozenSessionIds).size !== proof.frozenSessionIds.length) {
      change(requestId, token, { error_code: "ASSIGNMENT_TIME_BOUNDARY_PENDING" }, "TIME_BOUNDARY_PENDING");
      throw pending(command(requestId), "The same timer ledger did not verify all affected clocks. No assignment success can be emitted.");
    }
    await authorize(ctx, payload, "freeze-time-commit");
    transaction(db, () => {
      if (!owned(requestId, token)) throw fail("Assignment claim expired after the timer boundary. Reconcile this command.", 409);
      const existing = timeBoundary(requestId);
      const receipt = JSON.stringify(proof);
      if (existing.receipt_json && existing.receipt_json !== receipt) throw fail("Timer boundary receipt changed; review is required.", 409);
      if (!existing.receipt_json) db.prepare(
        "UPDATE support_assignment_time_boundaries SET receipt_json=? WHERE erp_site=? AND request_id=?")
        .run(receipt, erpSite, requestId);
      audit(row.task_id, requestId, row.actor, "ASSIGNMENT_TIME_BOUNDARY_VERIFIED", {
        receiptId: proof.receiptId, boundaryMs: proof.boundaryMs, ledgerId: proof.ledgerId });
    });
  }
  async function finalize(ctx, requestId, token) {
    let row = command(requestId);
    const payload = JSON.parse(row.payload_json);
    let records = await readNative(ctx, payload, "verify");
    guardObserved(row, records);
    if (!owned(requestId, token) || !exact(records, payload.assignee)) return false;
    await freezePreviousTime(ctx, requestId, token, records);
    // Revalidate current authority after the awaited readback. No cached role can
    // commit approval or release an AssignmentVerified event.
    await authorize(ctx, payload, "commit");
    records = await readNative(ctx, payload, "commit-readback");
    guardObserved(row, records);
    if (!owned(requestId, token) || !exact(records, payload.assignee)) return false;
    transaction(db, () => {
      row = command(requestId);
      if (!owned(requestId, token)) throw fail("Assignment claim expired; reconcile the existing command.", 409);
      const current = state(row.task_id), nextRevision = current.revision + 1;
      const eventId = "assignment:" + hash([erpSite, row.task_id, nextRevision, records[0].name, payload.assignee]);
      const previous = current.assignee || JSON.parse(row.baseline_json)
        .find(item => item.allocated_to !== payload.assignee)?.allocated_to || null;
      db.prepare("INSERT INTO support_assignment_events(erp_site,event_id,task_id,state_revision,actor,assignee," +
        "previous_assignee,native_todo_id,request_id,channel,reason,created_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(erpSite, eventId, row.task_id, nextRevision, row.actor, payload.assignee, previous,
          records[0].name, requestId, payload.channel, payload.reason, now());
      db.prepare("UPDATE support_client_tickets SET approval_state='APPROVED',revision=revision+1 " +
        "WHERE erp_site=? AND erp_task_id=? AND approval_state!='APPROVED'").run(erpSite, row.task_id);
      setState(current, { phase: "VERIFIED", assignee: payload.assignee, native_todo_id: records[0].name,
        event_id: eventId, active_request: null });
      setCommand(row, { state: "VERIFIED", native_todo_id: records[0].name, event_id: eventId,
        error_code: null, lease_token: null, lease_until: 0 });
      audit(row.task_id, requestId, row.actor, "ASSIGNMENT_VERIFIED", {
        eventId, nativeToDoId: records[0].name, previousAssignee: previous, assignee: payload.assignee,
      });
    });
    return records;
  }
  // A native absence or HTTP rejection is not a cancellation receipt. Only a reviewed,
  // final native journal can prove that every dispatched call had no effect and cannot
  // execute later. This hook never dispatches, restores, removes or retries a ToDo.
  async function reconcileRejectedOutcome(ctx, requestId, token, records) {
    let row = command(requestId);
    const operations = dispatchedOperations(row), payload = JSON.parse(row.payload_json);
    if (!operations.length || !outcomeAdapterAvailable()) return;
    const baseline = JSON.parse(row.baseline_json);
    if (JSON.stringify(records) !== JSON.stringify(baseline)) return;
    const recoveryScope = { ...payload, assignee: null };
    const args = { ...scope(ctx, payload, "native-outcome"), intentHash: row.payload_hash,
      baselineHash: hash(baseline), operations };
    const normalizeOutcome = proof => {
      if (proof?.verified !== true || proof.complete !== true || proof.final !== true ||
          proof.noFurtherWrites !== true || proof.erpSite !== erpSite || proof.requestId !== requestId ||
          proof.taskId !== row.task_id || proof.actor !== row.actor || proof.intentHash !== row.payload_hash ||
          proof.baselineHash !== args.baselineHash || !["REJECTED", "CANCELLED"].includes(proof.outcome) ||
          !Array.isArray(proof.operations) || proof.operations.length !== operations.length) {
        throw fail("Authoritative final native assignment outcome was not verified.", 503);
      }
      const seen = new Set();
      const exactOperations = proof.operations.map(item => {
        const expected = operations.find(value => value.stage === item?.stage);
        if (!expected || seen.has(item.stage) || item.idempotencyKey !== expected.idempotencyKey ||
            item.final !== true || item.effect !== "NONE" || !["REJECTED", "CANCELLED"].includes(item.outcome)) {
          throw fail("Every dispatched native operation needs exact terminal no-effect evidence.", 503);
        }
        seen.add(item.stage);
        return { ...expected, final: true, effect: "NONE", outcome: item.outcome,
          sourceId: canonical(item.sourceId, "native operation evidence ID", 200) };
      }).sort((a, b) => a.stage.localeCompare(b.stage));
      return { verified: true, complete: true, final: true, noFurtherWrites: true,
        erpSite, requestId, taskId: row.task_id, actor: row.actor, intentHash: row.payload_hash,
        baselineHash: args.baselineHash, outcome: proof.outcome,
        sourceId: canonical(proof.sourceId, "native outcome source ID", 200),
        revision: canonical(proof.revision, "native outcome revision", 200), operations: exactOperations };
    };
    let proof, fresh;
    try {
      await authorize(ctx, recoveryScope, "native-outcome");
      proof = normalizeOutcome(await providers.readAssignmentOutcome(ctx, args));
      if (user(ctx) !== row.actor) throw fail("Original Admin identity changed during native outcome verification.", 403);
      fresh = await readNative(ctx, recoveryScope, "native-outcome-readback");
      if (JSON.stringify(fresh) !== JSON.stringify(baseline)) return fresh;
      const repeat = normalizeOutcome(await providers.readAssignmentOutcome(ctx, args));
      if (user(ctx) !== row.actor) throw fail("Original Admin identity changed during native outcome verification.", 403);
      if (JSON.stringify(proof) !== JSON.stringify(repeat)) throw fail("Native outcome evidence changed during reconciliation.", 503);
      await authorize(ctx, recoveryScope, "native-outcome-commit");
      fresh = await readNative(ctx, recoveryScope, "native-outcome-commit-readback");
      if (JSON.stringify(fresh) !== JSON.stringify(baseline)) return fresh;
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
      if (owned(requestId, token)) change(requestId, token, { error_code: "NATIVE_OUTCOME_UNVERIFIED" }, "NATIVE_OUTCOME_REVIEW_REQUIRED");
      throw pending(command(requestId), "The native operation outcome remains unverified. Keep the original request and retained time; no assignment was restored or retried.", fresh || records);
    }
    transaction(db, () => {
      if (!owned(requestId, token)) throw fail("Assignment claim expired before native outcome reconciliation.", 409);
      row = command(requestId);
      db.prepare("INSERT INTO support_assignment_recoveries(erp_site,request_id,task_id,actor,intent_hash," +
        "native_outcome,source_id,source_revision,proof_json,readback_json,created_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .run(erpSite, requestId, row.task_id, row.actor, row.payload_hash, proof.outcome, proof.sourceId,
          proof.revision, JSON.stringify(proof), JSON.stringify(fresh), now());
      // Keep the prior receipt, approval gate, dispatch flags and every timer fence.
      // Releasing this lock is not an assignment or a permission to restart old time.
      setState(state(row.task_id), { phase: "LOST", active_request: null });
      gateTicket(row.task_id);
      setCommand(row, { state: "CONFLICT", error_code: "NATIVE_" + proof.outcome, lease_token: null, lease_until: 0 });
      audit(row.task_id, requestId, row.actor, "NATIVE_OUTCOME_VERIFIED", {
        outcome: proof.outcome, sourceId: proof.sourceId, revision: proof.revision });
    });
  }
  async function process(ctx, requestId, token, readOnly) {
    let row = command(requestId);
    const payload = JSON.parse(row.payload_json);
    let records = await readNative(ctx, readOnly ? { ...payload, assignee: null } : payload,
      readOnly ? "reconcile" : "before-write");
    guardObserved(row, records);
    if (!owned(requestId, token)) return records;
    if (exact(records, payload.assignee)) { return await finalize(ctx, requestId, token) || records; }
    if (readOnly) return await reconcileRejectedOutcome(ctx, requestId, token, records) || records;
    await freezePreviousTime(ctx, requestId, token, records);
    // Provider calls await native authority. Refresh the exact native set before
    // any mutation; the durable timer fence already denies stale Start/Resume.
    records = await readNative(ctx, payload, "after-time-boundary");
    guardObserved(row, records);
    if (!owned(requestId, token)) return;
    if (!records.some(item => item.allocated_to === payload.assignee)) {
      if (row.add_dispatched) return records; // An uncertain write is never automatically repeated.
      await authorize(ctx, payload, "add");
      row = change(requestId, token, { add_dispatched: 1, error_code: "ADD_UNCERTAIN" }, "NATIVE_ADD_DISPATCHED");
      try {
        await providers.addAssignment(ctx, { ...scope(ctx, payload, "add"), expectedNativeAssignments: records,
          idempotencyKey: "assignment:" + erpSite + ":" + requestId + ":add" });
      } catch (error) {
        if (error?.status === 401 || error?.status === 403) throw error;
      }
      if (!owned(requestId, token)) return;
      records = await readNative(ctx, payload, "after-add");
      guardObserved(row, records);
    }
    if (!records.some(item => item.allocated_to === payload.assignee)) return records;
    const old = records.filter(item => item.allocated_to !== payload.assignee);
    row = command(requestId);
    if (old.length) {
      if (payload.action !== "REASSIGN") throw pending(row, "Explicit reassignment is required; current native assignments were preserved.");
      if (row.remove_dispatched) return records;
      await authorize(ctx, payload, "remove");
      row = change(requestId, token, { remove_dispatched: 1, error_code: "REMOVE_UNCERTAIN" }, "NATIVE_REMOVE_DISPATCHED");
      try {
        await providers.removeAssignment(ctx, {
          ...scope(ctx, payload, "remove"), previousAssignee: old[0].allocated_to,
          toDoIds: old.map(item => item.name), expectedNativeAssignments: records,
          idempotencyKey: "assignment:" + erpSite + ":" + requestId + ":remove",
        });
      } catch (error) {
        if (error?.status === 401 || error?.status === 403) throw error;
      }
      if (!owned(requestId, token)) return;
    }
    return await finalize(ctx, requestId, token) || records;
  }
  async function complete(ctx, row, readOnly) {
    if (user(ctx) !== row.actor) throw fail("Assignment command is not available to this actor.", 404);
    const payload = JSON.parse(row.payload_json);
    if (row.state === "VERIFIED") return verifiedReceipt(row, await readNative(ctx, payload, "repeat-verify"));
    if (recovered(row.request_id)) return recoveredReceipt(row, await readNative(ctx, { ...payload, assignee: null }, "outcome-repeat-readback"));
    if (row.state !== "PENDING") throw pending(row);
    const token = claim(row);
    if (!token) throw pending(command(row.request_id), "This task already has an active assignment command. Refresh this same command.");
    try {
      const records = await process(ctx, row.request_id, token, readOnly);
      row = command(row.request_id);
      if (recovered(row.request_id)) return recoveredReceipt(row, await readNative(ctx, { ...payload, assignee: null }, "outcome-response-readback"));
      if (row.state === "VERIFIED") {
        return verifiedReceipt(row, await readNative(ctx, payload, "response-verify"));
      }
      throw pending(row, undefined, records);
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
      if (error?.assignment) throw error;
      const current = command(row.request_id);
      if (current?.state === "PENDING") throw pending(current);
      throw error;
    } finally { release(row.request_id, token); }
  }
  async function execute(ctx, supplied) {
    const actor = user(ctx), payload = inputValue(supplied);
    await authorize(ctx, payload, "command");
    let existing = command(payload.requestId);
    if (existing) {
      if (existing.actor !== actor || existing.payload_hash !== hash(payload)) {
        throw fail("This assignment request ID belongs to another actor or payload.", 409);
      }
      return complete(ctx, existing, false);
    }
    const records = await readNative(ctx, payload, "claim");
    await authorize(ctx, payload, "claim-commit");
    let duplicate = false;
    const row = transaction(db, () => {
      existing = command(payload.requestId);
      if (existing) {
        if (existing.actor !== actor || existing.payload_hash !== hash(payload)) throw fail("Assignment request ID conflict.", 409);
        return existing;
      }
      const current = ensureState(payload.taskId);
      if (current.active_request) throw fail("Another assignment command is pending for this task. Reconcile it before another action.", 409);
      duplicate = current.phase === "VERIFIED" && exact(records, payload.assignee) &&
        current.assignee === payload.assignee && current.native_todo_id === records[0].name &&
        (!ticket(payload.taskId) || ticket(payload.taskId).approval_state === "APPROVED");
      if (!duplicate && payload.expectedVersion !== version(current, records)) {
        throw fail("Task or native assignments changed. Refresh before approving or reassigning.", 409);
      }
      const people = new Set(records.map(item => item.allocated_to));
      if (!duplicate && (people.size > 1 || records.length > 1)) {
        throw fail("Multiple native assignees or duplicate ToDos require explicit scoped review; existing collaborators were preserved.", 409);
      }
      if (!duplicate && payload.action === "ASSIGN" &&
          (records.some(item => item.allocated_to !== payload.assignee) ||
            (current.assignee && (!exact(records, payload.assignee) || current.assignee !== payload.assignee)))) {
        throw fail("Use explicit REASSIGN with a reason and a fresh version for a different or lost assignment.", 409);
      }
      const timestamp = now();
      db.prepare("INSERT INTO support_assignment_commands(erp_site,request_id,task_id,actor,payload_hash,payload_json," +
        "baseline_json,state,native_todo_id,event_id,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(erpSite, payload.requestId, payload.taskId, actor, hash(payload), JSON.stringify(payload),
          JSON.stringify(records), duplicate ? "VERIFIED" : "PENDING",
          duplicate ? current.native_todo_id : null, duplicate ? current.event_id : null, timestamp, timestamp);
      if (!duplicate) {
        setState(current, { phase: "PENDING", active_request: payload.requestId });
        gateTicket(payload.taskId);
      }
      audit(payload.taskId, payload.requestId, actor, duplicate ? "CURRENT_ASSIGNMENT_REUSED" : "ASSIGNMENT_INTENT_RECORDED",
        { action: payload.action, target: payload.assignee, channel: payload.channel });
      return command(payload.requestId);
    });
    return complete(ctx, row, false);
  }
  async function status(ctx, taskId) {
    const value = { taskId: canonical(taskId, "ERP Task ID") };
    const actor = user(ctx), { records, taskTitle } = await readNative(ctx, value, "status", { includeTask: true });
    let current = transaction(db, () => ensureState(taskId));
    if (current.phase === "VERIFIED" && (!exact(records, current.assignee) || records[0].name !== current.native_todo_id)) {
      markLost(current, actor);
      current = state(taskId);
    }
    const t = ticket(taskId);
    return {
      taskId, ...(taskTitle ? { taskTitle } : {}), version: version(current, records), state: current.phase,
      approved: t ? t.approval_state === "APPROVED" : current.phase === "VERIFIED",
      assignee: current.assignee, nativeAssignments: records.map(item => ({ id: item.name, assignee: item.allocated_to })),
      pendingRequestId: current.active_request,
      ...(current.active_request && command(current.active_request)?.actor === actor
        ? { pendingCommand: pendingReceipt(command(current.active_request), records) } : {}),
      ...(current.active_request && command(current.active_request)?.actor !== actor
        ? { recoveryOwner: command(current.active_request)?.actor } : {}),
      ...(current.phase === "VERIFIED" ? { eventId: current.event_id } : {}),
    };
  }
  async function commandStatus(ctx, requestId) {
    const actor = user(ctx), row = command(id(requestId));
    if (!row || row.actor !== actor) throw fail("Assignment command is not available to this actor.", 404);
    // Reading/reconciling a rejected request needs a fresh original Admin, not a
    // still-eligible target. Any successful assignment still rechecks the target
    // in finalize; recovery never grants the rejected target permission.
    await authorize(ctx, { ...JSON.parse(row.payload_json), assignee: null }, "command-status");
    return complete(ctx, row, true);
  }
  const isTaskPending = taskId => ["PENDING", "LOST"].includes(state(taskId)?.phase);
  const events = ({ limit = 50, offset = 0 } = {}) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
      throw fail("Invalid assignment event page.");
    }
    return db.prepare("SELECT event_id AS eventId,task_id AS taskId,actor,assignee,previous_assignee AS previousAssignee," +
      "native_todo_id AS nativeToDoId,request_id AS requestId,channel,reason,created_ms AS createdMs " +
      "FROM support_assignment_events WHERE erp_site=? ORDER BY created_ms,event_id LIMIT ? OFFSET ?").all(erpSite, limit, offset);
  };
  return Object.freeze({ erpSite, schemaVersion: 1, execute, status, commandStatus, isTaskPending, events });
}
