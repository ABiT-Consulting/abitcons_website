import { DatabaseSync } from "node:sqlite";
import { randomUUID, createHash } from "node:crypto";
import { hostname } from "node:os";
import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, lstatSync, openSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { SharedTimeService } from "./vendor/devpulse/shared-time.mjs";

const fail = (code, message) => { throw Object.assign(new Error(message), { status: 503, code }); };
const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const ids = value => Array.isArray(value) && value.length > 0 && value.every(id) && new Set(value).size === value.length;
const inode = stat => [stat.dev, stat.ino, stat.uid].join(":");
const localFileSystems = new Set([0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630]);
const cleanupProofs = new WeakMap();
function privateFile(path) {
  if (!isAbsolute(path || "") || resolve(path) !== path || realpathSync(path) !== path)
    fail("PRODUCTION_LEDGER_PATH_UNSAFE", "Production state must use a canonical absolute path.");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o077))
    fail("PRODUCTION_LEDGER_PATH_UNSAFE", "The production ledger and lease require private owned regular files.");
  return stat;
}
function privateJson(path) {
  if (privateFile(path).size > 65536) fail("PRODUCTION_LEDGER_CONFIG_INVALID", "The handoff receipt exceeds its bound.");
  return JSON.parse(readFileSync(path, "utf8"));
}
const processStopped = pid => {
  try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; }
};
export function supportProductionProcessIdentityStopped(identity, { read = path => readFileSync(path, "utf8") } = {}) {
  if (!Number.isInteger(identity?.pid) || identity.pid <= 1 ||
      typeof identity.startTicks !== "string" || !/^[1-9][0-9]*$/.test(identity.startTicks) ||
      typeof identity.bootId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(identity.bootId)) return false;
  try {
    const currentBoot = read("/proc/sys/kernel/random/boot_id").trim();
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(currentBoot)) return false;
    if (currentBoot !== identity.bootId) return true;
    let stat;
    try { stat = read("/proc/" + identity.pid + "/stat"); }
    catch (error) { return error.code === "ENOENT" || error.code === "ESRCH"; }
    const end = stat.lastIndexOf(")");
    const startTicks = end > 0 ? stat.slice(end + 2).trim().split(/\s+/)[19] : null;
    return /^[1-9][0-9]*$/.test(startTicks || "") && startTicks !== identity.startTicks;
  } catch { return false; }
}

export const isSupportStoppedUnitState = ({ loadState, activeState } = {}) =>
  ["loaded", "masked"].includes(loadState) && ["inactive", "failed"].includes(activeState);
const unitStopped = unit => {
  const read = property => execFileSync("systemctl", ["show", "--property=" + property, "--value", unit],
    { encoding: "utf8", timeout: 3000 }).trim();
  return isSupportStoppedUnitState({ loadState: read("LoadState"), activeState: read("ActiveState") });
};

/**
 * The owner database holds an actual SQLite EXCLUSIVE transaction for the
 * process lifetime. All participating Support writers use its one fixed path.
 * The old DevPulse service must separately be proven stopped on this same host.
 * No timer database is created, overwritten or silently adopted by this method.
 */
export function acquireProductionLedger({ config, runtimeIdentity, now = Date.now,
  assertConfig = () => {}, readJson = privateJson, pidStopped = processStopped, serviceStopped = unitStopped } = {}) {
  const review = config?.production;
  if (process.platform !== "linux" || typeof process.getuid !== "function" ||
      config?.version !== 1 || config.environment !== "PRODUCTION" || config.ownershipMode !== "PRODUCTION_HANDOFF" ||
      !id(config.erpSite) || !id(config.ledgerId) || !id(config.writerId) ||
      !ids(config.approvedProjectIds) || !ids(config.approvedCompanyIds) ||
      config.approvedUserIds !== undefined && !ids(config.approvedUserIds) ||
      review?.version !== 1 || review.reviewed !== true || !id(review.reviewId) || !id(review.reviewedBy) ||
      review.hostname !== hostname() || review.applicationId !== "ai.abit.supportportal" ||
      !id(review.runtimeId) || !/^[a-f0-9]{40}$/.test(review.sourceRevision || "") ||
      !Number.isFinite(Date.parse(review.expiresAt)) || Date.parse(review.expiresAt) <= now() ||
      typeof review.initializeOwnerLock !== "boolean" ||
      runtimeIdentity?.environment !== "PRODUCTION" || runtimeIdentity.applicationId !== review.applicationId ||
      runtimeIdentity.runtimeId !== review.runtimeId || runtimeIdentity.sourceRevision !== review.sourceRevision)
    fail("PRODUCTION_LEDGER_SCOPE_INVALID", "Exact production runtime, source, host and approved record scope are required.");
  const root = review.storageRoot, ledgerPath = config.ledgerPath;
  if (!isAbsolute(root || "") || resolve(root) !== root || realpathSync(root) !== root ||
      !isAbsolute(ledgerPath || "") || dirname(ledgerPath) !== root || resolve(ledgerPath) !== ledgerPath)
    fail("PRODUCTION_LEDGER_PATH_UNSAFE", "The authoritative ledger must be in its reviewed canonical local directory.");
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || rootStat.uid !== process.getuid() ||
      (rootStat.mode & 0o777) !== 0o700 || !localFileSystems.has(statfsSync(root).type >>> 0))
    fail("PRODUCTION_LEDGER_PATH_UNSAFE", "The production ledger requires owned mode-0700 supported local Linux storage.");
  const ledgerStat = privateFile(ledgerPath);
  const ownerPath = join(root, ".support-production-owner.sqlite");
  const scope = { version: 1, environment: "PRODUCTION", erpSite: config.erpSite, hostname: review.hostname,
    applicationId: review.applicationId, ledgerId: config.ledgerId, writerId: config.writerId, ledgerPath,
    ledgerIdentity: inode(ledgerStat) };
  const scopeJson = JSON.stringify(scope);
  const scopeSha256 = createHash("sha256").update(scopeJson).digest("hex");
  const fenceSnapshot = JSON.stringify(readJson(config.fenceReceiptFile));
  const verifyFence = ({ authority = true } = {}) => {
    const receipt = readJson(config.fenceReceiptFile);
    if (JSON.stringify(receipt) !== fenceSnapshot || receipt.version !== 1 || receipt.environment !== "PRODUCTION" ||
        receipt.erpSite !== config.erpSite || receipt.hostname !== hostname() ||
        receipt.ledgerId !== config.ledgerId || receipt.ledgerPath !== ledgerPath || receipt.writerId !== config.writerId ||
        receipt.ledgerIdentity !== inode(ledgerStat) || receipt.exclusive !== true || receipt.previousWriterFenced !== true ||
        !id(receipt.reviewId) || !id(receipt.reviewedBy) ||
        !Number.isFinite(Date.parse(receipt.expiresAt)) || authority && Date.parse(receipt.expiresAt) <= now() ||
        !Array.isArray(receipt.previousWriterPids) || !receipt.previousWriterPids.length ||
        !receipt.previousWriterPids.every(pid => Number.isInteger(pid) && pid > 1) ||
        (receipt.previousWriterIdentities === undefined
          ? !receipt.previousWriterPids.every(pidStopped)
          : !Array.isArray(receipt.previousWriterIdentities) ||
            receipt.previousWriterIdentities.length !== receipt.previousWriterPids.length ||
            new Set(receipt.previousWriterIdentities.map(item => item?.pid)).size !== receipt.previousWriterPids.length ||
            !receipt.previousWriterIdentities.every(item => receipt.previousWriterPids.includes(item?.pid) &&
              supportProductionProcessIdentityStopped(item))) ||
        !Array.isArray(receipt.previousWriterServiceUnits) || !receipt.previousWriterServiceUnits.length ||
        !receipt.previousWriterServiceUnits.every(unit => typeof unit === "string" &&
          /^[A-Za-z0-9_@.:-]+\.service$/.test(unit) && serviceStopped(unit)))
      fail("PRODUCTION_WRITER_HANDOFF_UNVERIFIED", "The exact previous writer and supervisors are not verifiably fenced.");
  };
  let owner = null, ownerStat = null, storeDb = null, closed = false;
  const close = () => {
    if (closed) return;
    if (storeDb?.isOpen) fail("PRODUCTION_LEDGER_CLOSE_BLOCKED", "Close the attached ledger before releasing its production lease.");
    if (owner?.isOpen) {
      if (owner.isTransaction) owner.exec("ROLLBACK");
      owner.close();
    }
    closed = true;
  };
  try {
    assertConfig();
    verifyFence();
    // Inspect only; production migrations are a separate reviewed release step.
    const original = new DatabaseSync(ledgerPath, { readOnly: true });
    try {
      if (original.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='support_isolated_dev_ledger'").get())
        fail("PRODUCTION_DEV_LEDGER_REJECTED", "An isolated DEV ledger cannot be promoted into the production writer.");
      for (const table of ["sessions", "segments"])
        if (!original.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
          fail("PRODUCTION_LEDGER_SCHEMA_UNVERIFIED", "The reviewed authoritative DevPulse ledger schema is missing.");
    } finally { original.close(); }
    const fresh = !existsSync(ownerPath);
    if (fresh) {
      if (!review.initializeOwnerLock)
        fail("PRODUCTION_OWNER_INITIALIZATION_REQUIRED", "The reviewed production owner lock has not been initialized.");
      const fd = openSync(ownerPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      closeSync(fd);
    }
    ownerStat = privateFile(ownerPath);
    owner = new DatabaseSync(ownerPath);
    owner.exec("PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;");
    if (fresh) {
      owner.exec("CREATE TABLE support_production_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),scope_json TEXT NOT NULL,scope_sha256 TEXT NOT NULL);" +
        "CREATE TRIGGER support_production_owner_immutable BEFORE UPDATE ON support_production_owner BEGIN SELECT RAISE(ABORT,'Production owner is immutable'); END;" +
        "CREATE TRIGGER support_production_owner_preserve BEFORE DELETE ON support_production_owner BEGIN SELECT RAISE(ABORT,'Production owner is immutable'); END;");
      owner.prepare("INSERT INTO support_production_owner VALUES(1,?,?)").run(scopeJson, scopeSha256);
      owner.exec("COMMIT; BEGIN EXCLUSIVE;");
    }
    const marker = owner.prepare("SELECT * FROM support_production_owner").all();
    if (marker.length !== 1 || marker[0].singleton !== 1 || marker[0].scope_json !== scopeJson ||
        marker[0].scope_sha256 !== scopeSha256)
      fail("PRODUCTION_LEDGER_OWNER_CHANGED", "The production lease identity does not match this authoritative ledger.");
    const assertLease = () => {
      if (closed || !owner?.isOpen || !owner.isTransaction ||
          owner.prepare("PRAGMA locking_mode").get().locking_mode !== "exclusive" ||
          inode(lstatSync(root)) !== inode(rootStat) || realpathSync(root) !== root ||
          (lstatSync(root).mode & 0o777) !== 0o700 ||
          inode(privateFile(ownerPath)) !== inode(ownerStat) || inode(privateFile(ledgerPath)) !== inode(ledgerStat))
        fail("PRODUCTION_LEDGER_LOCK_LOST", "The production writer's actual lifetime lease or ledger identity has changed.");
      const row = owner.prepare("SELECT * FROM support_production_owner WHERE singleton=1").get();
      if (row?.scope_json !== scopeJson || row?.scope_sha256 !== scopeSha256)
        fail("PRODUCTION_LEDGER_OWNER_CHANGED", "The production ledger marker changed.");
    };
    const assertCurrent = () => {
      assertLease();
      assertConfig();
      if (Date.parse(review.expiresAt) <= now())
        fail("PRODUCTION_LEDGER_AUTHORITY_EXPIRED", "The reviewed production writer authority has expired.");
      verifyFence();
    };
    const attach = store => {
      assertCurrent();
      if (storeDb || !store?.db || !store.db.isOpen ||
          realpathSync(store.db.prepare("PRAGMA database_list").all().find(row => row.name === "main")?.file || "") !== ledgerPath)
        fail("PRODUCTION_LEDGER_STORE_MISMATCH", "Only this exact production ledger connection may attach once.");
      storeDb = store.db;
    };
    const assertWriter = actor => {
      assertCurrent();
      if (!storeDb?.isOpen || actor?.erpSite !== config.erpSite || !id(actor.erpUser) ||
          config.approvedUserIds && !config.approvedUserIds.includes(actor.erpUser))
        fail("PRODUCTION_LEDGER_ACTOR_DENIED", "The production ledger is unavailable for this current actor.");
      return Object.freeze({ verified: true, exclusive: true, previousWriterFenced: true,
        ownershipMode: "EXISTING_LEDGER_HANDOFF", environment: "PRODUCTION", productionLease: true,
        erpSite: config.erpSite, ledgerId: config.ledgerId, writerId: config.writerId,
        runtimeId: review.runtimeId, sourceRevision: review.sourceRevision });
    };
    const assertCleanup = () => {
      assertLease();
      verifyFence({ authority: false });
      if (!storeDb?.isOpen) fail("PRODUCTION_LEDGER_STORE_MISSING", "The attached production store is closed.");
      const proof = Object.freeze({ purpose: "PAUSE_ONLY", environment: "PRODUCTION", verified: true,
        exclusive: true, erpSite: config.erpSite, ledgerId: config.ledgerId, writerId: config.writerId });
      cleanupProofs.set(proof, { db: storeDb, verify: assertLease });
      return proof;
    };
    return Object.freeze({ ledgerPath, attach, assertWriter, assertCleanup, close,
      identity: Object.freeze({ environment: "PRODUCTION", ownershipMode: "PRODUCTION_HANDOFF",
        erpSite: config.erpSite, ledgerId: config.ledgerId, writerId: config.writerId,
        runtimeId: review.runtimeId, sourceRevision: review.sourceRevision, nativeAcceptance: false }) });
  } catch (error) {
    close();
    if (error.errcode === 5 || error.code === "SQLITE_BUSY" || /database is locked/i.test(error.message))
      fail("PRODUCTION_WRITER_BUSY", "Another process owns this production ledger.");
    throw error;
  }
}

export function createSupportProductionLifecycle({ store, ownership, config } = {}) {
  if (!store?.db || ownership?.identity?.ownershipMode !== "PRODUCTION_HANDOFF")
    fail("PRODUCTION_LIFECYCLE_UNVERIFIED", "The actual production owner and ledger are required.");
  const db = store.db, identity = ownership.identity;
  let admissionClosed = false, receipt = null;
  const has = table => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table));
  const parse = value => { try { return JSON.parse(value); } catch { fail("PRODUCTION_CLOCK_UNVERIFIED", "Frozen timer selection is unreadable."); } };
  const assertCleanup = () => {
    const proof = ownership.assertCleanup(), value = cleanupProofs.get(proof);
    if (!value || value.db !== db || proof.erpSite !== identity.erpSite ||
        proof.ledgerId !== identity.ledgerId || proof.writerId !== identity.writerId)
      fail("PRODUCTION_CLEANUP_UNVERIFIED", "This process does not hold the exact production cleanup capability.");
    value.verify();
  };
  const running = () => ({
    single: db.prepare("SELECT * FROM sessions WHERE status='running' ORDER BY id").all(),
    shared: has("shared_sessions") ? db.prepare("SELECT * FROM shared_sessions WHERE status='running' ORDER BY id").all() : [],
  });
  const clock = (row, cutoffMs, table) => {
    if (!Number.isSafeInteger(row.active_since_ms) || row.active_since_ms < 0 || row.active_since_ms % 1000 ||
        !Number.isSafeInteger(row.elapsed_ms) || row.elapsed_ms < 0 || row.elapsed_ms % 1000 || row.active_since_ms > cutoffMs)
      fail("PRODUCTION_CLOCK_UNVERIFIED", "A running timer has an invalid or future clock boundary.");
    const prior = db.prepare("SELECT MAX(to_ms) AS last_ms FROM " + table + " WHERE session_id=?").get(row.id)?.last_ms;
    if (prior != null && (!Number.isSafeInteger(prior) || prior > row.active_since_ms) ||
        has("support_timer_saves") && db.prepare("SELECT 1 FROM support_timer_saves WHERE session_id=?").get(row.id))
      fail("PRODUCTION_CLOCK_UNVERIFIED", "Measured segments or frozen save intent conflict with the running clock.");
  };
  const inspect = (rows, cutoffMs) => {
    for (const row of rows.single) {
      const binding = db.prepare("SELECT * FROM support_timer_bindings WHERE session_id=?").get(row.id);
      if (!binding || binding.erp_site !== identity.erpSite || binding.erp_user !== row.user ||
          binding.task_id !== row.task || binding.project_id !== row.project ||
          !["SINGLE", "INDEPENDENT"].includes(binding.mode) ||
          !config.approvedProjectIds.includes(binding.project_id) || !config.approvedCompanyIds.includes(binding.company) ||
          config.approvedUserIds && !config.approvedUserIds.includes(row.user))
        fail("PRODUCTION_CLOCK_SCOPE_UNVERIFIED", "An active timer lacks its migrated production ownership binding.");
      clock(row, cutoffMs, "segments");
    }
    for (const row of rows.shared) {
      const binding = db.prepare("SELECT * FROM support_multi_time_bindings WHERE session_id=?").get(row.id);
      const tasks = binding ? parse(binding.tasks_json) : null, clocks = parse(row.tasks_json);
      if (!binding || binding.mode !== "SHARED" || binding.erp_site !== identity.erpSite ||
          binding.erp_user !== row.user || !config.approvedCompanyIds.includes(binding.company) ||
          config.approvedUserIds && !config.approvedUserIds.includes(row.user) ||
          !Array.isArray(tasks) || !tasks.length || !Array.isArray(clocks) || tasks.length !== clocks.length ||
          tasks.some(task => !config.approvedProjectIds.includes(task.projectId) ||
            clocks.filter(clock => clock.task === task.taskId && clock.project === task.projectId).length !== 1))
        fail("PRODUCTION_CLOCK_SCOPE_UNVERIFIED", "An active shared timer lacks its exact migrated selection.");
      clock(row, cutoffMs, "shared_segments");
    }
  };
  return Object.freeze({
    assertOpen() {
      if (admissionClosed) fail("PRODUCTION_QUIESCING", "Production time mutation admission is closed.");
    },
    quiesce({ reason, deadlineMs = null } = {}) {
      admissionClosed = true;
      if (receipt) return receipt;
      let observedAtMs = null, cutoffMs = null;
      try {
        if (!["SHUTDOWN", "EXPIRY"].includes(reason) ||
            deadlineMs !== null && (!Number.isSafeInteger(deadlineMs) || deadlineMs < 0))
          fail("PRODUCTION_LIFECYCLE_INPUT_INVALID", "A valid shutdown/expiry boundary is required.");
        observedAtMs = store.now();
        if (!Number.isSafeInteger(observedAtMs) || observedAtMs < 0)
          fail("PRODUCTION_CLOCK_UNVERIFIED", "The authoritative clock is unavailable.");
        cutoffMs = Math.floor(observedAtMs / 1000) * 1000;
        assertCleanup();
        if (db.isTransaction) fail("PRODUCTION_TRANSACTION_ACTIVE", "The current ledger transaction must settle before cleanup.");
        receipt = store.transaction(() => {
          assertCleanup();
          const rows = running();
          inspect(rows, cutoffMs);
          const facade = Object.create(store);
          facade.now = () => cutoffMs;
          facade.transaction = callback => callback();
          const pausedSingleIds = [], pausedSharedIds = [];
          for (const row of rows.single) {
            const value = facade.pause(row.id, row.user);
            if (value.missing || value.invalid) fail("PRODUCTION_PAUSE_FAILED", "The exact active timer could not be paused.");
            pausedSingleIds.push(row.id);
          }
          if (rows.shared.length) {
            const blocked = () => fail("PRODUCTION_NATIVE_CALL_FORBIDDEN", "Shutdown never dispatches native ERP time.");
            const shared = new SharedTimeService({ store: facade, timer: { actives: () => [] },
              list: blocked, get: blocked, erp: blocked });
            for (const row of rows.shared) { shared.pause({ user: row.user }, row.id); pausedSharedIds.push(row.id); }
          }
          const remaining = running();
          if (remaining.single.length || remaining.shared.length) fail("PRODUCTION_PAUSE_INCOMPLETE", "Active timers remain.");
          const unchangedUnsettledIds = [
            ...db.prepare("SELECT id FROM sessions WHERE status IN ('syncing','needs_review') ORDER BY id").all().map(row => row.id),
            ...(has("shared_sessions") ? db.prepare("SELECT id FROM shared_sessions WHERE status IN ('syncing','needs_review') ORDER BY id").all().map(row => row.id) : []),
          ].sort();
          const value = { verified: true, admissionClosed: true, available: true, nativeWrites: 0, ...identity,
            reason, observedAtMs, cutoffMs, deadlineMs, remainingRunning: 0, pausedSingleIds, pausedSharedIds,
            unchangedUnsettledIds, auditId: randomUUID() };
          db.exec("CREATE TABLE IF NOT EXISTS support_production_quiescence(audit_id TEXT PRIMARY KEY,receipt_json TEXT NOT NULL);" +
            "CREATE TRIGGER IF NOT EXISTS support_production_quiescence_immutable BEFORE UPDATE ON support_production_quiescence BEGIN SELECT RAISE(ABORT,'Cleanup evidence is immutable'); END;" +
            "CREATE TRIGGER IF NOT EXISTS support_production_quiescence_preserve BEFORE DELETE ON support_production_quiescence BEGIN SELECT RAISE(ABORT,'Cleanup evidence is immutable'); END;");
          db.prepare("INSERT INTO support_production_quiescence VALUES(?,?)").run(value.auditId, JSON.stringify(value));
          return Object.freeze(value);
        });
        return receipt;
      } catch (error) {
        return Object.freeze({ verified: false, admissionClosed: true, available: true, nativeWrites: 0,
          ...identity, reason, observedAtMs, cutoffMs, evidencePreserved: true,
          errorCode: /^PRODUCTION_[A-Z_]+$/.test(error.code || "") ? error.code : "PRODUCTION_CLEANUP_FAILED" });
      }
    },
    get admissionClosed() { return admissionClosed; },
  });
}
