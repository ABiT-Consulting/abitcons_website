#!/usr/bin/env node
// Read-only W01 evidence. This does not establish an active deployment binding.
import {
  constants, existsSync, fstatSync, lstatSync, openSync, closeSync, readSync,
  readFileSync, readdirSync, realpathSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { hostname } from "node:os";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 5000;
const CONFIG_FILES = [".env", ".env.local", ".env.production", ".env.production.local"];
const ORIGIN_KEYS = new Set(["ERPNEXT_SUPPORT_URL", "ERPNEXT_URL", "ABIT_TASK_PORTAL_BRIDGE_URL"]);
const DATABASE_KEYS = new Set(["SUPPORT_SESSION_DB", "SQLITE_PATH"]);
const CODE_FILES = ["package.json", "package-lock.json", "index.html", "build-info.json"];
const CODE_DIRECTORIES = ["server", "src", "dist", "public/api"];
const SKIP_NAMES = new Set([".git", "node_modules", "data", "uploads", "sessions"]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const safeError = (error) => /^[A-Z0-9_]+$/.test(String(error?.code || ""))
  ? error.code : "INSPECTION_UNAVAILABLE";
const within = (root, target) => {
  const part = relative(root, target);
  return part === "" || (!isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep));
};
const fail = (code, publicMessage) => Object.assign(new Error(publicMessage), { code, publicMessage });
const hasSymlinkComponent = (path) => {
  try {
    const actual = realpathSync(path);
    const requested = resolve(path);
    return process.platform === "win32" ? actual.toLowerCase() !== requested.toLowerCase() : actual !== requested;
  } catch { return true; }
};

function fileState(path) {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || hasSymlinkComponent(path)) return { status: "symlink-skipped" };
    if (!stat.isFile()) return { status: "not-regular-file" };
    if (stat.size > MAX_FILE_BYTES) return { status: "size-limit", bytes: stat.size };
    return { status: "available", bytes: stat.size };
  } catch (error) {
    return { status: error?.code === "ENOENT" ? "missing" : "unavailable", errorCode: safeError(error) };
  }
}

function hashFile(path) {
  const state = fileState(path);
  if (state.status !== "available") return state;
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const before = fstatSync(fd);
    if (!before.isFile() || before.size > MAX_FILE_BYTES) return { status: "not-inspected" };
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    let count;
    while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
    const after = fstatSync(fd);
    return {
      status: "hashed", bytes: before.size, sha256: hash.digest("hex"),
      stableDuringRead: before.size === after.size && before.mtimeMs === after.mtimeMs,
    };
  } catch (error) {
    return { status: "unavailable", errorCode: safeError(error) };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readSmallText(path) {
  const state = fileState(path);
  if (state.status !== "available") return state;
  if (state.bytes > 1024 * 1024) return { status: "size-limit" };
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { status: "not-regular-file" };
    if (stat.size > 1024 * 1024) return { status: "size-limit" };
    return { status: "read", text: readFileSync(fd, "utf8") };
  } catch (error) {
    return { status: "unavailable", errorCode: safeError(error) };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function codeInventory(root) {
  const files = [];
  let truncated = false;
  const inspect = (path, depth = 0) => {
    if (files.length >= MAX_FILES || depth > 20) { truncated = true; return; }
    const label = relative(root, path).split(sep).join("/");
    let stat;
    try { stat = lstatSync(path); } catch { return; }
    if (stat.isSymbolicLink() || hasSymlinkComponent(path)) { files.push({ path: label, status: "symlink-skipped" }); return; }
    if (stat.isDirectory()) {
      let entries;
      try { entries = readdirSync(path).sort(); } catch { files.push({ path: label, status: "unreadable-directory" }); return; }
      for (const entry of entries) {
        if (SKIP_NAMES.has(entry) || entry.startsWith(".env")) continue;
        inspect(join(path, entry), depth + 1);
      }
    } else if (stat.isFile()) files.push({ path: label, ...hashFile(path) });
  };
  for (const path of [...CODE_FILES, ...CODE_DIRECTORIES]) inspect(join(root, path));
  return { selection: [...CODE_FILES, ...CODE_DIRECTORIES], maxFileBytes: MAX_FILE_BYTES, truncated, files };
}

function declaredConfiguration(root) {
  return {
    classification: "config-file declarations only; not effective runtime configuration",
    appEnvironmentLoaded: false,
    files: CONFIG_FILES.map((path) => {
      const input = readSmallText(join(root, path));
      if (input.status !== "read") return { path, ...input };
      const keys = new Set();
      const hints = [];
      for (const line of input.text.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (!match) continue;
        const [, key] = match;
        keys.add(key);
        let value = match[2].trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
        else value = value.replace(/\s+#.*$/, "").trim();
        if (/[$\x60%\r\n]/.test(value)) continue;
        if (ORIGIN_KEYS.has(key)) {
          try {
            const url = new URL(value);
            if (["https:", "http:"].includes(url.protocol)) hints.push({ key, kind: "origin-only", value: url.origin });
          } catch {}
        } else if (DATABASE_KEYS.has(key) && value.length <= 512 &&
          /^[A-Za-z0-9_./\\: -]+\.(?:sqlite3?|db)$/i.test(value)) {
          hints.push({ key, kind: "declared-database-path", value });
        } else if (key === "PORT" && /^\d{1,5}$/.test(value) && Number(value) > 0 && Number(value) <= 65535) {
          hints.push({ key, kind: "declared-port", value: Number(value) });
        }
      }
      return { path, status: "read", keys: [...keys].sort(), hints };
    }),
  };
}

function buildMetadata(root) {
  return ["build-info.json", "dist/build-info.json", "public/build-info.json"].map((path) => {
    const input = readSmallText(join(root, path));
    if (input.status !== "read") return { path, ...input };
    if (/^\s*</.test(input.text)) return { path, status: "html-not-build-metadata" };
    let parsed;
    try { parsed = JSON.parse(input.text); } catch { return { path, status: "invalid-json" }; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { path, status: "not-json-object" };
    const metadata = {};
    for (const key of ["commit", "sha", "sourceVersion", "revision"]) {
      if (/^[a-f0-9]{7,64}$/i.test(String(parsed[key] || ""))) metadata[key] = parsed[key];
    }
    for (const key of ["buildId", "buildNumber"]) {
      if (/^\d{1,20}(?:[.-]\d{1,20})*$/.test(String(parsed[key] || ""))) metadata[key] = parsed[key];
    }
    for (const key of ["builtAt", "timestamp"]) {
      if (typeof parsed[key] === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(parsed[key])) metadata[key] = parsed[key];
    }
    return {
      path, status: Object.keys(metadata).length ? "declared-json-metadata" : "no-recognized-build-metadata",
      metadata, activeDeploymentVerified: false,
    };
  });
}

function gitMetadata(root) {
  const nullPath = process.platform === "win32" ? "NUL" : "/dev/null";
  const env = {
    PATH: process.env.PATH || "", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0",
    GIT_NO_LAZY_FETCH: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: nullPath,
    GIT_CONFIG_COUNT: "0", GIT_CEILING_DIRECTORIES: dirname(root),
  };
  for (const key of ["SystemRoot", "SYSTEMROOT", "WINDIR"]) if (process.env[key]) env[key] = process.env[key];
  const base = ["--no-optional-locks", "--no-pager", "-c", "core.fsmonitor=false",
    "-c", "core.untrackedCache=false", "-c", "core.hooksPath=" + nullPath, "-C", root];
  const run = (args, extra = []) => spawnSync("git", [...base, ...extra, ...args], {
    encoding: "utf8", timeout: 15000, maxBuffer: 2 * 1024 * 1024, env, windowsHide: true,
  });
  const top = run(["rev-parse", "--show-toplevel"]);
  if (top.error?.code === "ENOENT") return { status: "git-unavailable" };
  if (top.status !== 0) return { status: "no-git-metadata" };
  try {
    if (realpathSync(top.stdout.trim()) !== root) return { status: "ancestor-repository-skipped" };
  } catch { return { status: "git-root-unverified" }; }
  const config = run(["config", "--null", "--name-only", "--get-regexp",
    "^(filter\\..*\\.(clean|smudge|process|required)|remote\\..*\\.promisor|extensions\\.partialclone)$"]);
  if (config.error || ![0, 1].includes(config.status)) return { status: "git-config-inspection-unavailable" };
  const disable = [];
  for (const key of config.stdout.split("\0").filter(Boolean)) {
    disable.push("-c", key + (/\.(required|promisor)$/i.test(key) ? "=false" : "="));
  }
  const head = run(["rev-parse", "--verify", "HEAD"], disable);
  const branch = run(["symbolic-ref", "--quiet", "--short", "HEAD"], disable);
  const status = run(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=all"], disable);
  const entries = [];
  if (status.status === 0) {
    const chunks = status.stdout.split("\0");
    for (let i = 0; i < chunks.length; i++) {
      if (!chunks[i]) continue;
      const item = { status: chunks[i].slice(0, 2), path: chunks[i].slice(3) };
      if (/[RC]/.test(item.status)) item.originalPath = chunks[++i] || "";
      entries.push(item);
    }
  }
  return {
    status: "repository", head: head.status === 0 && /^[a-f0-9]{40,64}$/.test(head.stdout.trim()) ? head.stdout.trim() : null,
    branch: branch.status === 0 ? branch.stdout.trim() : null,
    worktreeStatus: status.status === 0 ? entries : null,
    worktreeStatusVerified: status.status === 0,
    remoteUrlsCollected: false, optionalLocks: false, filtersDisabled: true,
  };
}

async function databaseSchema(path) {
  const state = fileState(path);
  if (state.status !== "available") return { path, ...state };
  const before = hashFile(path);
  if (before.status !== "hashed") return { path, ...before };
  let fd;
  let header;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    header = Buffer.alloc(100);
    readSync(fd, header, 0, header.length, 0);
  } catch (error) { return { path, status: "unavailable", errorCode: safeError(error) }; }
  finally { if (fd !== undefined) closeSync(fd); }
  if (header.subarray(0, 16).toString("binary") !== "SQLite format 3\u0000") return { path, status: "not-sqlite", sha256: before.sha256 };
  // Read-only SQLite can create WAL shared-memory files. Never open such a live DB.
  if (header[18] === 2 || header[19] === 2 || ["-wal", "-shm", "-journal"].some((suffix) => existsSync(path + suffix))) {
    return { path, status: "journal-or-wal-not-inspected", sha256: before.sha256,
      requiredAction: "Provide a consistent offline SQLite snapshot; this collector will not create one." };
  }
  let db;
  let result;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
    const objects = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name").all().map((row) => {
      const object = { type: row.type, name: row.name, table: row.tbl_name, sqlSha256: row.sql === null ? null : sha256(row.sql) };
      if (row.type === "table") {
        const quoted = "'" + row.name.replace(/'/g, "''") + "'";
        object.columns = db.prepare("PRAGMA table_xinfo(" + quoted + ")").all().map((column) => ({
          position: column.cid, name: column.name, type: column.type, notNull: Boolean(column.notnull),
          primaryKeyPosition: column.pk, hidden: column.hidden,
          hasDefault: column.dflt_value !== null, default: column.dflt_value === null ? null : "[REDACTED]",
        }));
        object.foreignKeys = db.prepare("PRAGMA foreign_key_list(" + quoted + ")").all().map((key) => ({
          table: key.table, from: key.from, to: key.to, onUpdate: key.on_update, onDelete: key.on_delete,
        }));
      }
      return object;
    });
    result = { status: "schema-only", readOnly: true, queryOnly: true, businessRowsRead: false, objects };
  } catch (error) { result = { status: "schema-unavailable", errorCode: safeError(error) }; }
  finally { if (db) db.close(); }
  const after = hashFile(path);
  return {
    path, ...result, beforeSha256: before.sha256, afterSha256: after.sha256 || null,
    bytesUnchangedDuringInspection: after.status === "hashed" && before.sha256 === after.sha256,
    consistencyNote: "No application lock was acquired; concurrent external writes cannot be excluded.",
  };
}

export async function collectRuntimeEvidence({ root, databases = [] } = {}) {
  if (typeof root !== "string" || !root.trim()) throw fail("EXPLICIT_ROOT_REQUIRED", "Provide --root with the directory to inspect.");
  let inspectedRoot;
  try {
    inspectedRoot = realpathSync(resolve(root));
    if (!lstatSync(inspectedRoot).isDirectory()) throw new Error();
  } catch { throw fail("ROOT_UNAVAILABLE", "The explicit root must be an existing readable directory."); }
  if (!Array.isArray(databases) || databases.some((value) => typeof value !== "string" || !value.trim())) {
    throw fail("INVALID_DATABASE_PATH", "Database arguments must be nonempty paths.");
  }
  const databasePaths = [...new Set((databases.length ? databases : ["data/support-erp.sqlite", "data/abitcons.sqlite"])
    .map((path) => resolve(inspectedRoot, path)))];
  return {
    formatVersion: 1, collectedAt: new Date().toISOString(), inspectedRoot,
    collectorRuntime: { hostname: hostname(), nodeVersion: process.version, platform: process.platform, architecture: process.arch },
    provenance: {
      activeHostBindingVerified: false, activeProcessVerified: false, effectiveConfigurationVerified: false,
      deployedSourceVerified: false,
      statement: "Directory evidence only. Collector runtime is not proof of the application's runtime, active host binding, deployment or effective configuration.",
    },
    safety: { appImported: false, appStarted: false, appEnvironmentLoaded: false, networkRequests: false, databaseBusinessRowsRead: false },
    codeAndStatic: codeInventory(inspectedRoot), git: gitMetadata(inspectedRoot),
    configuration: declaredConfiguration(inspectedRoot), buildMetadata: buildMetadata(inspectedRoot),
    databases: await Promise.all(databasePaths.map(databaseSchema)),
  };
}

export function writeEvidenceFile(path, evidence) {
  let output;
  try { output = join(realpathSync(dirname(resolve(path))), basename(path)); }
  catch { throw fail("OUTPUT_PARENT_UNAVAILABLE", "The evidence output directory must already exist."); }
  if (within(evidence.inspectedRoot, output)) throw fail("OUTPUT_INSIDE_RUNTIME", "Evidence output must be outside the inspected root.");
  try { writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n", { encoding: "utf8", flag: "wx", mode: 0o600 }); }
  catch { throw fail("OUTPUT_NOT_WRITTEN", "Evidence output must be a new writable file outside the inspected root."); }
  return output;
}

function argumentsFrom(argv) {
  const options = { databases: [] };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (!["--root", "--database", "--output"].includes(arg) || !argv[index + 1] || argv[index + 1].startsWith("--")) {
      throw fail("INVALID_ARGUMENT", "Use --root <directory>, optional --database <path> (repeatable), and optional --output <new-file>.");
    }
    const value = argv[++index];
    if (arg === "--database") options.databases.push(value);
    else if (options[arg.slice(2)] !== undefined) throw fail("DUPLICATE_ARGUMENT", "Root and output arguments may only be supplied once.");
    else options[arg.slice(2)] = value;
  }
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = argumentsFrom(process.argv.slice(2));
    const evidence = await collectRuntimeEvidence(options);
    if (options.output) writeEvidenceFile(options.output, evidence);
    process.stdout.write(JSON.stringify(evidence, null, 2) + "\n");
  } catch (error) {
    process.stderr.write(JSON.stringify({ error: safeError(error), message: error.publicMessage || "Inspection could not be completed; no application was started." }) + "\n");
    process.exitCode = 2;
  }
}
