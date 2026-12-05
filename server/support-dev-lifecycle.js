import { randomUUID } from "node:crypto";
import { SharedTimeService } from "./vendor/devpulse/shared-time.mjs";
import { verifiedSupportCleanupOwnership } from "./support-dev-ledger-ownership.js";

const fail = (code, message) => { throw Object.assign(new Error(message), { status: 503, code }); };
const readJson = value => { try { return JSON.parse(value); } catch { fail("ISOLATED_DEV_CLOCK_UNREVIEWED", "Frozen timer selection cannot be inspected."); } };

/** Process-only cleanup. Never route this object, accept an actor, or send ERP time. */
export function createSupportDevLifecycle({ store, ownership, config } = {}) {
  if (!store?.db || ownership?.identity?.ownershipMode !== "ISOLATED_DEV") {
    fail("ISOLATED_DEV_LIFECYCLE_REQUIRED", "A verified isolated DEV ledger is required for lifecycle cleanup.");
  }
  const db = store.db, identity = ownership.identity;
  let admissionClosed = false, receipt = null;
  const assertOpen = () => {
    if (admissionClosed) fail("ISOLATED_DEV_QUIESCING", "This isolated DEV runtime is stopping; no new time mutation may begin.");
  };
  const has = table => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table));
  const assertCleanup = () => {
    const proof = ownership.assertCleanup();
    if (!verifiedSupportCleanupOwnership(proof, store) || proof.erpSite !== identity.erpSite ||
        proof.ledgerId !== identity.ledgerId || proof.writerId !== identity.writerId) {
      fail("ISOLATED_DEV_CLEANUP_UNVERIFIED", "The process does not hold this isolated ledger's real cleanup ownership.");
    }
  };
  const rows = () => ({
    single: db.prepare("SELECT * FROM sessions WHERE status='running' ORDER BY id").all(),
    shared: has("shared_sessions") ? db.prepare("SELECT * FROM shared_sessions WHERE status='running' ORDER BY id").all() : [],
  });
  const checkClock = (row, cutoffMs, segmentTable) => {
    if (!Number.isSafeInteger(row.active_since_ms) || row.active_since_ms < 0 || row.active_since_ms % 1000 ||
        !Number.isSafeInteger(row.elapsed_ms) || row.elapsed_ms < 0 || row.elapsed_ms % 1000 ||
        row.active_since_ms > cutoffMs) {
      fail("ISOLATED_DEV_CLOCK_UNREVIEWED", "A running timer has an invalid or future clock boundary; measured evidence is preserved.");
    }
    const latest = db.prepare("SELECT MAX(to_ms) AS last_ms FROM " + segmentTable + " WHERE session_id=?").get(row.id)?.last_ms;
    if (latest != null && (!Number.isSafeInteger(latest) || latest > row.active_since_ms)) {
      fail("ISOLATED_DEV_CLOCK_UNREVIEWED", "Existing measured segments conflict with the running clock boundary.");
    }
    if (has("support_timer_saves") && db.prepare("SELECT 1 FROM support_timer_saves WHERE session_id=?").get(row.id)) {
      fail("ISOLATED_DEV_ACTIVE_INTENT_CONFLICT", "A running clock already has a frozen SaveIntent; it requires review.");
    }
  };
  const inspect = (running, cutoffMs) => {
    for (const row of running.single) {
      const b = db.prepare("SELECT * FROM support_timer_bindings WHERE session_id=?").get(row.id);
      if (!b || b.erp_site !== identity.erpSite || b.erp_user !== row.user ||
          b.task_id !== row.task || b.project_id !== row.project ||
          !["SINGLE", "INDEPENDENT"].includes(b.mode) || !config.approvedDevUserIds.includes(row.user) ||
          !config.approvedDevProjectIds.includes(b.project_id) || !config.approvedDevCompanyIds.includes(b.company)) {
        fail("ISOLATED_DEV_CLOCK_SCOPE_UNVERIFIED", "A running clock lacks exact ownership in the approved isolated DEV scope.");
      }
      checkClock(row, cutoffMs, "segments");
    }
    for (const row of running.shared) {
      const b = db.prepare("SELECT * FROM support_multi_time_bindings WHERE session_id=?").get(row.id);
      const tasks = b ? readJson(b.tasks_json) : null, clocks = readJson(row.tasks_json);
      if (!b || b.mode !== "SHARED" || b.erp_site !== identity.erpSite || b.erp_user !== row.user ||
          !config.approvedDevUserIds.includes(row.user) || !config.approvedDevCompanyIds.includes(b.company) ||
          !Array.isArray(tasks) || !tasks.length || !Array.isArray(clocks) || clocks.length !== tasks.length ||
          tasks.some(task => !config.approvedDevProjectIds.includes(task.projectId) ||
            clocks.filter(clock => clock.task === task.taskId && clock.project === task.projectId).length !== 1)) {
        fail("ISOLATED_DEV_CLOCK_SCOPE_UNVERIFIED", "A shared clock lacks its exact frozen isolated DEV selection.");
      }
      checkClock(row, cutoffMs, "shared_segments");
    }
  };
  const quiesce = ({ reason, deadlineMs = null } = {}) => {
    admissionClosed = true;
    if (receipt) return receipt;
    let observedAtMs = null, cutoffMs = null;
    try {
      if (!["EXPIRY", "SHUTDOWN"].includes(reason) || deadlineMs !== null &&
          (!Number.isSafeInteger(deadlineMs) || deadlineMs < 0)) {
        fail("ISOLATED_DEV_LIFECYCLE_INPUT_INVALID", "A valid shutdown or expiry reason and optional server deadline are required.");
      }
      observedAtMs = store.now();
      if (!Number.isSafeInteger(observedAtMs) || observedAtMs < 0) {
        fail("ISOLATED_DEV_CLOCK_UNREVIEWED", "The authoritative server clock is unavailable.");
      }
      cutoffMs = Math.floor(observedAtMs / 1000) * 1000;
      assertCleanup();
      if (db.isTransaction) fail("ISOLATED_DEV_TRANSACTION_ACTIVE", "An unfinished local transaction must settle before cleanup.");
      const result = store.transaction(() => {
        assertCleanup();
        const running = rows();
        inspect(running, cutoffMs);
        const pausedSingleIds = [], pausedSharedIds = [];
        const facade = Object.create(store);
        facade.now = () => cutoffMs;
        // Both original vendor pause algorithms participate in this one outer
        // SQLite transaction. This is transaction composition, not authorization.
        facade.transaction = callback => callback();
        for (const row of running.single) {
          const paused = facade.pause(row.id, row.user);
          if (paused.missing || paused.invalid) fail("ISOLATED_DEV_PAUSE_FAILED", "The owned single clock could not be paused.");
          pausedSingleIds.push(row.id);
        }
        if (running.shared.length) {
          const unavailable = () => fail("ISOLATED_DEV_NATIVE_CALL_FORBIDDEN", "Lifecycle cleanup cannot call ERP.");
          const shared = new SharedTimeService({ store: facade, timer: { actives: () => [] },
            list: unavailable, get: unavailable, erp: unavailable });
          for (const row of running.shared) {
            shared.pause({ user: row.user }, row.id);
            pausedSharedIds.push(row.id);
          }
        }
        const remaining = rows();
        if (remaining.single.length || remaining.shared.length) fail("ISOLATED_DEV_PAUSE_INCOMPLETE", "Running clocks remain after cleanup.");
        const unchangedUnsettledIds = [
          ...db.prepare("SELECT id FROM sessions WHERE status IN ('syncing','needs_review') ORDER BY id").all().map(row => row.id),
          ...(has("shared_sessions") ? db.prepare("SELECT id FROM shared_sessions WHERE status IN ('syncing','needs_review') ORDER BY id").all().map(row => row.id) : []),
        ].sort();
        const value = { verified: true, admissionClosed: true, available: true, nativeWrites: 0,
          ...identity, nativeAcceptance: false, reason, observedAtMs, cutoffMs, deadlineMs,
          latenessMs: deadlineMs === null ? 0 : Math.max(0, observedAtMs - deadlineMs),
          auditId: randomUUID(), pausedSingleIds, pausedSharedIds, unchangedUnsettledIds, remainingRunning: 0 };
        db.exec(`
          CREATE TABLE IF NOT EXISTS support_dev_runtime_quiescence(
            audit_id TEXT PRIMARY KEY,receipt_json TEXT NOT NULL,cutoff_ms INTEGER NOT NULL);
          CREATE TRIGGER IF NOT EXISTS support_dev_quiescence_immutable BEFORE UPDATE ON support_dev_runtime_quiescence
            BEGIN SELECT RAISE(ABORT,'Runtime cleanup evidence is immutable'); END;
          CREATE TRIGGER IF NOT EXISTS support_dev_quiescence_preserve BEFORE DELETE ON support_dev_runtime_quiescence
            BEGIN SELECT RAISE(ABORT,'Runtime cleanup evidence is immutable'); END;`);
        db.prepare("INSERT INTO support_dev_runtime_quiescence VALUES(?,?,?)").run(
          value.auditId, JSON.stringify(value), cutoffMs);
        return value;
      });
      receipt = Object.freeze({ ...result,
        pausedSingleIds: Object.freeze(result.pausedSingleIds), pausedSharedIds: Object.freeze(result.pausedSharedIds),
        unchangedUnsettledIds: Object.freeze(result.unchangedUnsettledIds) });
      return receipt;
    } catch (error) {
      return Object.freeze({ verified: false, admissionClosed: true, available: true, nativeWrites: 0,
        ownershipMode: "ISOLATED_DEV", ledgerId: identity.ledgerId, runtimeId: identity.runtimeId,
        reason, observedAtMs, cutoffMs, errorCode: /^ISOLATED_DEV_[A-Z_]+$/.test(error.code || "") ?
          error.code : "ISOLATED_DEV_CLEANUP_FAILED", evidencePreserved: true });
    }
  };
  return Object.freeze({ assertOpen, quiesce, get admissionClosed() { return admissionClosed; } });
}
