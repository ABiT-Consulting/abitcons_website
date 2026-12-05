import { normalizeSupportTimeIdentityPolicy } from "./support-time-identity.js";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fsyncSync, linkSync, lstatSync, openSync,
  readdirSync, realpathSync, statfsSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const proofs = new WeakMap();
const cleanupProofs = new WeakMap();
const fail = (code, message) => { throw Object.assign(new Error(message), { status: 503, code }); };
const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const ids = value => Array.isArray(value) && value.length > 0 && value.every(id) &&
  new Set(value).size === value.length;
const revision = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const hash = value => createHash("sha256").update(value).digest("hex");
const identity = stat => [stat.dev, stat.ino, stat.uid].join(":");
const localFileSystems = new Set([0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630]);
const fileStat = path => {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0 || stat.nlink !== 1 || realpathSync(path) !== path) {
    fail("ISOLATED_DEV_PATH_UNSAFE", "An owned private regular file without links is required.");
  }
  return stat;
};
const createPrivate = path => {
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  closeSync(fd);
};
const syncPath = path => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
};
const ownerSchema = `
  CREATE TABLE support_isolated_dev_owner(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), provenance_id TEXT NOT NULL,
    scope_json TEXT NOT NULL, scope_sha256 TEXT NOT NULL, created_source_revision TEXT NOT NULL,
    created_review_id TEXT NOT NULL, created_reviewed_by TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TRIGGER support_isolated_dev_owner_immutable BEFORE UPDATE ON support_isolated_dev_owner
    BEGIN SELECT RAISE(ABORT,'DEV owner identity is immutable'); END;
  CREATE TRIGGER support_isolated_dev_owner_preserve BEFORE DELETE ON support_isolated_dev_owner
    BEGIN SELECT RAISE(ABORT,'DEV owner identity is immutable'); END;`;
const ledgerSchema = `
  CREATE TABLE support_isolated_dev_ledger(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), provenance_id TEXT NOT NULL,
    scope_json TEXT NOT NULL, scope_sha256 TEXT NOT NULL, created_source_revision TEXT NOT NULL,
    created_review_id TEXT NOT NULL, created_reviewed_by TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TRIGGER support_isolated_dev_ledger_immutable BEFORE UPDATE ON support_isolated_dev_ledger
    BEGIN SELECT RAISE(ABORT,'DEV ledger identity is immutable'); END;
  CREATE TRIGGER support_isolated_dev_ledger_preserve BEFORE DELETE ON support_isolated_dev_ledger
    BEGIN SELECT RAISE(ABORT,'DEV ledger identity is immutable'); END;
  CREATE TABLE support_isolated_dev_starts(
    start_id TEXT PRIMARY KEY, source_revision TEXT NOT NULL, runtime_id TEXT NOT NULL,
    review_id TEXT NOT NULL, reviewed_by TEXT NOT NULL, pid INTEGER NOT NULL, started_at TEXT NOT NULL);
  CREATE TRIGGER support_isolated_dev_starts_immutable BEFORE UPDATE ON support_isolated_dev_starts
    BEGIN SELECT RAISE(ABORT,'DEV start evidence is immutable'); END;
  CREATE TRIGGER support_isolated_dev_starts_preserve BEFORE DELETE ON support_isolated_dev_starts
    BEGIN SELECT RAISE(ABORT,'DEV start evidence is immutable'); END;`;
const insertMarker = (db, table, marker) => db.prepare(
  "INSERT INTO " + table + " VALUES(1,?,?,?,?,?,?,?)").run(marker.provenance_id,
  marker.scope_json, marker.scope_sha256, marker.created_source_revision, marker.created_review_id,
  marker.created_reviewed_by, marker.created_at);
const readMarker = (db, table) => {
  const rows = db.prepare("SELECT * FROM " + table).all();
  if (rows.length !== 1 || rows[0].singleton !== 1) {
    fail("ISOLATED_DEV_PROVENANCE_MISSING", "The isolated DEV provenance marker is missing or ambiguous.");
  }
  return rows[0];
};
const sameMarker = (actual, expected) => ["provenance_id", "scope_json", "scope_sha256",
  "created_source_revision", "created_review_id", "created_reviewed_by", "created_at"]
  .every(key => actual[key] === expected[key]);

/**
 * Accept an existing fenced-writer proof or a proof minted by a currently held
 * local isolated-DEV lock. JSON, configuration fields and browser input cannot
 * manufacture the isolated proof. This does not relax the live handoff branch.
 */
export function verifiedSupportWriterOwnership(proof) {
  if (proof?.verified !== true || proof.exclusive !== true) return false;
  if (proof.ownershipMode === "ISOLATED_DEV") {
    const check = proofs.get(proof);
    if (!check || proof.previousWriterFenced !== false || proof.isolatedDevInitializationVerified !== true) return false;
    try { check(); return true; } catch { return false; }
  }
  return (proof.ownershipMode == null || proof.ownershipMode === "EXISTING_LEDGER_HANDOFF") &&
    proof.previousWriterFenced === true;
}

/** A cleanup-only capability is never accepted as normal native write authority. */
export function verifiedSupportCleanupOwnership(proof, store) {
  const value = proof && cleanupProofs.get(proof);
  if (!value || proof.purpose !== "PAUSE_ONLY" || proof.ownershipMode !== "ISOLATED_DEV" ||
      proof.verified !== true || proof.exclusive !== true || value.db !== store?.db) return false;
  try { value.verify(); return true; } catch { return false; }
}

/** Optional final synchronous guard, configured only for the isolated DEV writer. */
export function assertSupportLocalTimeMutation(providers, scope, expected) {
  if (typeof providers?.assertLocalWriter !== "function") return;
  const proof = providers.assertLocalWriter(scope);
  if (proof?.then || !verifiedSupportWriterOwnership(proof) || proof.erpSite !== expected.erpSite ||
      expected.ledgerId && proof.ledgerId !== expected.ledgerId || expected.writerId && proof.writerId !== expected.writerId) {
    fail("ISOLATED_DEV_LOCAL_WRITER_UNVERIFIED", "Current local writer admission is not verified.");
  }
}

/**
 * Own only a new, private DEV ledger or a previous ledger created by this module.
 * A separate SQLite connection holds an actual OS-backed exclusive transaction
 * for the entire owner's lifetime. It is never the live DevPulse connection.
 */
export function acquireIsolatedDevLedger({ config, runtimeIdentity, now = Date.now, assertConfig = () => {} } = {}) {
  config = config == null ? null : JSON.parse(JSON.stringify(config));
  const review = config?.isolatedDev;
  if (process.platform !== "linux" || typeof process.getuid !== "function" ||
      config?.version !== 1 || config.environment !== "DEV" || config.ownershipMode !== "ISOLATED_DEV" ||
      !id(config.erpSite) || !id(config.ledgerId) || !id(config.writerId) ||
      !ids(config.approvedDevProjectIds) || !ids(config.approvedDevUserIds) || !ids(config.approvedDevCompanyIds) ||
      !config.nativeTimeSchema || !id(config.nativeTimeSchema.timeZone) ||
      !Number.isInteger(config.nativeTimeSchema.hoursPrecision) || config.nativeTimeSchema.hoursPrecision < 0 ||
      config.nativeTimeSchema.hoursPrecision > 9 || !id(config.nativeTimeSchema.revision) ||
      review?.version !== 1 || review.reviewed !== true || !id(review.reviewId) || !id(review.reviewedBy) ||
      !id(review.applicationId) || !id(review.runtimeId) || !revision(review.sourceRevision) ||
      typeof review.createIfMissing !== "boolean" || !Number.isFinite(Date.parse(review.expiresAt)) ||
      Date.parse(review.expiresAt) <= now() || runtimeIdentity?.environment !== "DEV" ||
      runtimeIdentity.applicationId !== review.applicationId || runtimeIdentity.runtimeId !== review.runtimeId ||
      runtimeIdentity.sourceRevision !== review.sourceRevision) {
    fail("ISOLATED_DEV_SCOPE_INVALID", "An exact reviewed DEV runtime, source, native schema and record scope is required.");
  }
  const root = review.storageRoot, ledgerPath = config.ledgerPath;
  if (!isAbsolute(root || "") || !isAbsolute(ledgerPath || "") || resolve(root) !== root ||
      realpathSync(root) !== root || resolve(ledgerPath) !== ledgerPath || dirname(ledgerPath) !== root ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.sqlite$/.test(basename(ledgerPath))) {
    fail("ISOLATED_DEV_PATH_UNSAFE", "The new ledger must be a direct child of its exact approved private directory.");
  }
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || rootStat.uid !== process.getuid() ||
      (rootStat.mode & 0o777) !== 0o700 || !localFileSystems.has(statfsSync(root).type >>> 0)) {
    fail("ISOLATED_DEV_PATH_UNSAFE", "The isolated ledger requires an owned mode-0700 directory on supported local Linux storage.");
  }
  const ownerPath = join(root, ".support-dev-owner.sqlite"), stagingPath = ledgerPath + ".initializing";
  const expectedFiles = new Set([basename(ownerPath), basename(ownerPath) + "-journal",
    basename(ledgerPath), basename(ledgerPath) + "-journal", basename(ledgerPath) + "-wal",
    basename(ledgerPath) + "-shm", basename(stagingPath), basename(stagingPath) + "-journal"]);
  const assertDirectory = () => {
    const stat = lstatSync(root);
    if (identity(stat) !== identity(rootStat) || (stat.mode & 0o777) !== 0o700 || realpathSync(root) !== root ||
        readdirSync(root).some(name => !expectedFiles.has(name))) {
      fail("ISOLATED_DEV_DIRECTORY_CHANGED", "The private DEV ledger directory changed or contains unrelated files.");
    }
    for (const name of readdirSync(root)) {
      const path = join(root, name), item = lstatSync(path);
      const interruptedPublication = [ledgerPath, stagingPath].includes(path) &&
        item.nlink === 2 && existsSync(ledgerPath) && existsSync(stagingPath);
      if (!item.isFile() || item.isSymbolicLink() || item.uid !== process.getuid() ||
          (item.mode & 0o077) !== 0 || item.nlink !== 1 && !interruptedPublication || realpathSync(path) !== path) {
        fail("ISOLATED_DEV_PATH_UNSAFE", "Every DEV ledger and journal file must remain owned and private without symbolic links.");
      }
    }
  };
  assertDirectory();
  if (!existsSync(ownerPath) && (existsSync(ledgerPath) || existsSync(stagingPath) ||
      readdirSync(root).length !== 0)) {
    fail("ISOLATED_DEV_EXISTING_LEDGER", "An existing ledger cannot be adopted as a first-time isolated DEV ledger.");
  }
  const scope = { version: 1, environment: "DEV", erpSite: config.erpSite,
    ledgerId: config.ledgerId, writerId: config.writerId, ledgerPath, storageRoot: root,
    applicationId: review.applicationId, runtimeId: review.runtimeId,
    approvedDevProjectIds: [...config.approvedDevProjectIds].sort(),
    approvedDevUserIds: [...config.approvedDevUserIds].sort(),
    approvedDevCompanyIds: [...config.approvedDevCompanyIds].sort(),
    nativeTimeSchema: { timeZone: config.nativeTimeSchema.timeZone,
      hoursPrecision: config.nativeTimeSchema.hoursPrecision, revision: config.nativeTimeSchema.revision,
      ...(config.nativeTimeSchema.identity ? { identity: normalizeSupportTimeIdentityPolicy(config.nativeTimeSchema.identity) } : {}) } };
  const scopeJson = JSON.stringify(scope), scopeHash = hash(scopeJson);
  const runtime = Object.freeze({ ...runtimeIdentity });
  let lock = null, attachedDb = null, closed = false, marker, ownerStat, ledgerStat;
  const close = () => {
    if (closed) return;
    closed = true;
    if (lock) { try { if (lock.isTransaction) lock.exec("ROLLBACK"); } finally { lock.close(); } }
  };
  try {
    assertConfig();
    const fresh = !existsSync(ownerPath);
    if (fresh) {
      if (!review.createIfMissing) fail("ISOLATED_DEV_INITIALIZATION_DISABLED", "First-time DEV ledger initialization is not enabled.");
      createPrivate(ownerPath);
    }
    ownerStat = fileStat(ownerPath);
    lock = new DatabaseSync(ownerPath);
    lock.exec("PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;");
    if (fresh) {
      marker = { provenance_id: randomUUID(), scope_json: scopeJson, scope_sha256: scopeHash,
        created_source_revision: runtime.sourceRevision, created_review_id: review.reviewId,
        created_reviewed_by: review.reviewedBy, created_at: new Date(now()).toISOString() };
      lock.exec(ownerSchema);
      insertMarker(lock, "support_isolated_dev_owner", marker);
      // EXCLUSIVE locking mode retains the OS lock across this durable commit.
      lock.exec("COMMIT; BEGIN EXCLUSIVE;");
      syncPath(root);
    } else {
      marker = readMarker(lock, "support_isolated_dev_owner");
      if (marker.scope_json !== scopeJson || marker.scope_sha256 !== scopeHash ||
          !revision(marker.created_source_revision) || !id(marker.provenance_id)) {
        fail("ISOLATED_DEV_SCOPE_CHANGED", "Existing isolated DEV provenance does not match the reviewed runtime and record scope.");
      }
    }
    const checkMarkerFile = path => {
      fileStat(path);
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        if (!sameMarker(readMarker(db, "support_isolated_dev_ledger"), marker)) {
          fail("ISOLATED_DEV_PROVENANCE_MISMATCH", "The isolated ledger and owner provenance do not match.");
        }
      } finally { db.close(); }
    };
    if (!existsSync(ledgerPath)) {
      if (!review.createIfMissing) fail("ISOLATED_DEV_INITIALIZATION_DISABLED", "The reviewed isolated DEV ledger is not initialized.");
      if (!existsSync(stagingPath)) {
        createPrivate(stagingPath);
        const db = new DatabaseSync(stagingPath);
        try {
          db.exec("PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;");
          db.exec(ledgerSchema);
          insertMarker(db, "support_isolated_dev_ledger", marker);
          db.exec("COMMIT");
        } finally { db.close(); }
      }
      checkMarkerFile(stagingPath);
      syncPath(stagingPath);
      // link() publishes without overwriting any existing destination.
      linkSync(stagingPath, ledgerPath);
      unlinkSync(stagingPath);
      syncPath(root);
    } else if (existsSync(stagingPath)) {
      // An interrupted publish is recoverable only when both names are the
      // identical two-link file with our verified marker. Never delete unknown data.
      const staged = lstatSync(stagingPath), published = lstatSync(ledgerPath);
      if (!staged.isFile() || !published.isFile() || staged.isSymbolicLink() || published.isSymbolicLink() ||
          identity(staged) !== identity(published) || staged.nlink !== 2 || published.nlink !== 2 ||
          staged.uid !== process.getuid() || (staged.mode & 0o077) !== 0) {
        fail("ISOLATED_DEV_INITIALIZATION_INCOMPLETE", "An ambiguous DEV initialization artifact requires owner review.");
      }
      const db = new DatabaseSync(ledgerPath, { readOnly: true });
      try {
        if (!sameMarker(readMarker(db, "support_isolated_dev_ledger"), marker)) {
          fail("ISOLATED_DEV_PROVENANCE_MISMATCH", "Interrupted DEV initialization provenance does not match.");
        }
      } finally { db.close(); }
      unlinkSync(stagingPath);
      syncPath(root);
    }
    checkMarkerFile(ledgerPath);
    ledgerStat = fileStat(ledgerPath);
    const assertLease = () => {
      if (closed || !lock?.isTransaction || !lock.isOpen ||
          lock.prepare("PRAGMA locking_mode").get().locking_mode !== "exclusive") {
        fail("ISOLATED_DEV_LOCK_LOST", "The isolated DEV writer no longer owns its exclusive operating-system lock.");
      }
      assertDirectory();
      if (identity(fileStat(ownerPath)) !== identity(ownerStat) || identity(fileStat(ledgerPath)) !== identity(ledgerStat) ||
          !sameMarker(readMarker(lock, "support_isolated_dev_owner"), marker) ||
          attachedDb && !sameMarker(readMarker(attachedDb, "support_isolated_dev_ledger"), marker)) {
        fail("ISOLATED_DEV_IDENTITY_CHANGED", "The reviewed DEV ownership, source or ledger identity has changed.");
      }
    };
    const assertCurrent = () => {
      assertLease();
      assertConfig();
      if (Date.parse(review.expiresAt) <= now()) {
        fail("ISOLATED_DEV_IDENTITY_CHANGED", "The reviewed DEV write authority has expired.");
      }
    };
    const attach = store => {
      assertCurrent();
      if (attachedDb || !store?.db ||
          store.db.prepare("PRAGMA database_list").all().find(item => item.name === "main")?.file !== ledgerPath) {
        fail("ISOLATED_DEV_STORE_MISMATCH", "Exactly the reviewed DevPulse ledger connection must attach once.");
      }
      if (!sameMarker(readMarker(store.db, "support_isolated_dev_ledger"), marker)) {
        fail("ISOLATED_DEV_PROVENANCE_MISMATCH", "The DevPulse store is not this initialized isolated DEV ledger.");
      }
      attachedDb = store.db;
      attachedDb.prepare("INSERT INTO support_isolated_dev_starts VALUES(?,?,?,?,?,?,?)").run(
        randomUUID(), runtime.sourceRevision, runtime.runtimeId, review.reviewId, review.reviewedBy,
        process.pid, new Date(now()).toISOString());
    };
    const assertWriter = scope => {
      assertCurrent();
      if (!attachedDb) fail("ISOLATED_DEV_STORE_MISSING", "The reviewed DevPulse store is not attached.");
      if (scope?.erpSite !== config.erpSite || !config.approvedDevUserIds.includes(scope.erpUser)) {
        fail("ISOLATED_DEV_ACTOR_OUTSIDE_SCOPE", "This actor is outside the reviewed DEV timer scope.");
      }
      const proof = Object.freeze({ verified: true, exclusive: true, previousWriterFenced: false,
        ownershipMode: "ISOLATED_DEV", isolatedDevInitializationVerified: true,
        erpSite: config.erpSite, ledgerId: config.ledgerId, writerId: config.writerId,
        runtimeId: runtime.runtimeId, sourceRevision: runtime.sourceRevision, provenanceId: marker.provenance_id });
      proofs.set(proof, assertCurrent);
      return proof;
    };
    const assertCleanup = () => {
      // Expiry or config revocation removes ordinary write authority. It does
      // not prevent the still-exclusive process from pausing its own clocks.
      // This separate capability never grants native dispatch or new time work.
      assertLease();
      if (!attachedDb?.isOpen) fail("ISOLATED_DEV_STORE_MISSING", "The owned isolated store is not attached.");
      const proof = Object.freeze({ verified: true, exclusive: true, previousWriterFenced: false,
        ownershipMode: "ISOLATED_DEV", purpose: "PAUSE_ONLY", erpSite: config.erpSite,
        ledgerId: config.ledgerId, writerId: config.writerId, runtimeId: runtime.runtimeId,
        sourceRevision: runtime.sourceRevision });
      cleanupProofs.set(proof, { verify: assertLease, db: attachedDb });
      return proof;
    };
    assertCurrent();
    return Object.freeze({ ledgerPath, attach, assertWriter, assertCleanup, close,
      identity: Object.freeze({ ownershipMode: "ISOLATED_DEV", ledgerId: config.ledgerId,
        writerId: config.writerId, erpSite: config.erpSite, runtimeId: runtime.runtimeId,
        sourceRevision: runtime.sourceRevision, createdSourceRevision: marker.created_source_revision,
        provenanceId: marker.provenance_id, nativeAcceptance: false }) });
  } catch (error) {
    close();
    if (error.errcode === 5 || error.code === "SQLITE_BUSY" || /database is locked/i.test(error.message)) {
      fail("ISOLATED_DEV_WRITER_BUSY", "Another process owns this isolated DEV ledger.");
    }
    throw error;
  }
}
