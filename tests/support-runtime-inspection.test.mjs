import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { collectRuntimeEvidence, writeEvidenceFile } from "../scripts/inspect-support-runtime.mjs";

const script = fileURLToPath(new URL("../scripts/inspect-support-runtime.mjs", import.meta.url));
const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const nullPath = process.platform === "win32" ? "NUL" : "/dev/null";

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "support-runtime-fixture-"));
  const root = join(directory, "runtime");
  mkdirSync(root);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, root };
}

function cleanEnv() {
  const env = { PATH: process.env.PATH || "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: nullPath, GIT_CONFIG_COUNT: "0" };
  for (const key of ["SystemRoot", "SYSTEMROOT", "WINDIR", "TMPDIR", "TMP", "TEMP"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function git(root, args) {
  const result = spawnSync("git", ["-c", "core.hooksPath=" + nullPath, "-C", root, ...args], {
    encoding: "utf8", env: cleanEnv(), timeout: 15000,
  });
  assert.equal(result.status, 0, "Synthetic fixture Git command failed: " + (result.stderr || result.error?.code || ""));
  return result.stdout.trim();
}

test("collector requires an explicit root and CLI never defaults to its working directory", async (t) => {
  const { root } = fixture(t);
  await assert.rejects(collectRuntimeEvidence(), { code: "EXPLICIT_ROOT_REQUIRED" });
  const result = spawnSync(process.execPath, [script], { cwd: root, env: cleanEnv(), encoding: "utf8", timeout: 15000 });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.equal(JSON.parse(result.stderr).error, "EXPLICIT_ROOT_REQUIRED");
  assert.deepEqual(readdirSync(root), []);
});

test("missing default databases are reported without creating data directories or files", async (t) => {
  const { root } = fixture(t);
  const evidence = await collectRuntimeEvidence({ root });
  assert.deepEqual(evidence.databases.map((item) => item.status), ["missing", "missing"]);
  assert.equal(evidence.git.status, "no-git-metadata");
  assert.equal(evidence.provenance.activeHostBindingVerified, false);
  assert.equal(evidence.provenance.activeProcessVerified, false);
  assert.equal(evidence.provenance.effectiveConfigurationVerified, false);
  assert.equal(evidence.provenance.deployedSourceVerified, false);
  assert.deepEqual(readdirSync(root), []);
});

test("SQLite schema inspection preserves database bytes and never returns rows or SQL literals", async (t) => {
  const { root } = fixture(t);
  const database = join(root, "schema.sqlite");
  const db = new DatabaseSync(database);
  try {
    db.exec(
      "CREATE TABLE customers (id INTEGER PRIMARY KEY);" +
      "CREATE TABLE sessions (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id)," +
      " token TEXT NOT NULL DEFAULT 'schema-secret-value');" +
      "CREATE INDEX token_index ON sessions(token) WHERE token <> 'index-secret-value';" +
      "CREATE VIEW secret_view AS SELECT 'view-secret-value' AS value;" +
      "INSERT INTO sessions(id, token) VALUES (1, 'business-row-secret');"
    );
  } finally { db.close(); }
  const beforeBytes = readFileSync(database);
  const beforeDirectory = readdirSync(root);
  const evidence = await collectRuntimeEvidence({ root, databases: ["schema.sqlite"] });
  const schema = evidence.databases[0];
  assert.equal(schema.status, "schema-only");
  assert.equal(schema.readOnly, true);
  assert.equal(schema.queryOnly, true);
  assert.equal(schema.businessRowsRead, false);
  assert.equal(schema.bytesUnchangedDuringInspection, true);
  assert.equal(schema.beforeSha256, schema.afterSha256);
  assert.deepEqual(readFileSync(database), beforeBytes);
  assert.deepEqual(readdirSync(root), beforeDirectory);
  const sessions = schema.objects.find((item) => item.type === "table" && item.name === "sessions");
  const token = sessions.columns.find((column) => column.name === "token");
  assert.equal(token.default, "[REDACTED]");
  assert.equal(token.hasDefault, true);
  assert.equal(token.notNull, true);
  assert.deepEqual(sessions.foreignKeys, [{ table: "customers", from: "customer_id", to: "id", onUpdate: "NO ACTION", onDelete: "NO ACTION" }]);
  assert.match(sessions.sqlSha256, /^[a-f0-9]{64}$/);
  const serialized = JSON.stringify(evidence);
  for (const secret of ["schema-secret-value", "index-secret-value", "view-secret-value", "business-row-secret"]) {
    assert.equal(serialized.includes(secret), false);
  }
});

test("WAL databases are skipped without creating or modifying SQLite sidecars", async (t) => {
  const { root } = fixture(t);
  const database = join(root, "wal.sqlite");
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE fixture (id INTEGER); INSERT INTO fixture VALUES (1);");
    const paths = readdirSync(root).sort();
    const hashes = Object.fromEntries(paths.map((path) => [path, digest(join(root, path))]));
    const evidence = await collectRuntimeEvidence({ root, databases: [database] });
    assert.equal(evidence.databases[0].status, "journal-or-wal-not-inspected");
    assert.deepEqual(readdirSync(root).sort(), paths);
    for (const path of paths) assert.equal(digest(join(root, path)), hashes[path]);
  } finally { db.close(); }
});

test("config declarations expose keys and safe hints without loading or printing credentials", async (t) => {
  const { root } = fixture(t);
  const sentinel = "SUPPORT_COLLECTOR_FIXTURE_SENTINEL";
  const original = process.env[sentinel];
  writeFileSync(join(root, ".env"), [
    "ERPNEXT_SUPPORT_URL=https://fixture-user:fixture-password@erp.example.test/private/query-secret?token=query-secret",
    "ERPNEXT_SUPPORT_API_KEY=private-api-key",
    "ERPNEXT_SUPPORT_API_SECRET=private-api-secret",
    "SUPPORT_SESSION_DB=data/support-erp.sqlite",
    "SQLITE_PATH=$DYNAMIC_DB/private.sqlite",
    "PORT=8140",
    sentinel + "=must-not-enter-process-env",
  ].join("\n"));
  writeFileSync(join(root, ".env.production"), "SECRET_KEY=production-secret-value\nVITE_GA_MEASUREMENT_ID=private-analytics-value\n");
  const evidence = await collectRuntimeEvidence({ root });
  assert.equal(process.env[sentinel], original);
  const declared = evidence.configuration.files.find((item) => item.path === ".env");
  assert.ok(declared.keys.includes("ERPNEXT_SUPPORT_API_SECRET"));
  assert.deepEqual(declared.hints, [
    { key: "ERPNEXT_SUPPORT_URL", kind: "origin-only", value: "https://erp.example.test" },
    { key: "SUPPORT_SESSION_DB", kind: "declared-database-path", value: "data/support-erp.sqlite" },
    { key: "PORT", kind: "declared-port", value: 8140 },
  ]);
  assert.match(evidence.configuration.classification, /not effective runtime configuration/);
  const serialized = JSON.stringify(evidence);
  for (const secret of ["fixture-user", "fixture-password", "query-secret", "private-api-key", "private-api-secret",
    "must-not-enter-process-env", "production-secret-value", "private-analytics-value", "$DYNAMIC_DB"]) {
    assert.equal(serialized.includes(secret), false, "Evidence must omit fixture secret");
  }
});

test("HTML at build-info.json is never accepted as build metadata", async (t) => {
  const { root } = fixture(t);
  writeFileSync(join(root, "build-info.json"), "<!doctype html><title>Marketing shell</title>");
  const evidence = await collectRuntimeEvidence({ root });
  assert.equal(evidence.buildMetadata[0].status, "html-not-build-metadata");
  assert.equal(evidence.buildMetadata[0].metadata, undefined);
  assert.equal(evidence.provenance.deployedSourceVerified, false);
});

test("JSON build declarations expose only validated build fields and prove no deployment", async (t) => {
  const { root } = fixture(t);
  writeFileSync(join(root, "build-info.json"), JSON.stringify({
    commit: "a".repeat(40), buildId: 42, builtAt: "2026-12-01T00:00:00Z",
    token: "build-secret-value", revision: "invalid-commit-secret",
  }));
  const evidence = await collectRuntimeEvidence({ root });
  assert.deepEqual(evidence.buildMetadata[0].metadata, {
    commit: "a".repeat(40), buildId: 42, builtAt: "2026-12-01T00:00:00Z",
  });
  assert.equal(evidence.buildMetadata[0].activeDeploymentVerified, false);
  assert.equal(JSON.stringify(evidence).includes("build-secret-value"), false);
  assert.equal(JSON.stringify(evidence).includes("invalid-commit-secret"), false);
});

test("Git HEAD, branch and dirty files are read without index refresh or executing configured helpers", async (t) => {
  const { root } = fixture(t);
  const available = spawnSync("git", ["--version"], { encoding: "utf8", env: cleanEnv() });
  if (available.error?.code === "ENOENT") return t.skip("Git is required for this synthetic Git fixture.");
  git(root, ["-c", "init.templateDir=", "init", "-q", "-b", "fixture-branch"]);
  writeFileSync(join(root, "tracked.txt"), "original\n");
  writeFileSync(join(root, ".gitattributes"), "tracked.txt filter=probe\n");
  git(root, ["add", "tracked.txt", ".gitattributes"]);
  git(root, ["-c", "user.name=Support Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "Synthetic fixture"]);
  const head = git(root, ["rev-parse", "HEAD"]);
  const marker = join(root, "helper-was-executed");
  const quote = (value) => "'" + value.replace(/'/g, "'\\''") + "'";
  const helper = quote(process.execPath) + " -e " + quote("require('node:fs').writeFileSync(" + JSON.stringify(marker) + ",'unexpected')");
  git(root, ["config", "filter.probe.clean", helper]);
  git(root, ["config", "filter.probe.required", "true"]);
  git(root, ["config", "core.fsmonitor", helper]);
  writeFileSync(join(root, "tracked.txt"), "modified\n");
  writeFileSync(join(root, "untracked.txt"), "new\n");
  const indexBefore = digest(join(root, ".git/index"));
  const evidence = await collectRuntimeEvidence({ root });
  assert.equal(evidence.git.status, "repository");
  assert.equal(evidence.git.head, head);
  assert.equal(evidence.git.branch, "fixture-branch");
  assert.equal(evidence.git.worktreeStatusVerified, true);
  assert.ok(evidence.git.worktreeStatus.some((item) => item.path === "tracked.txt" && item.status === " M"));
  assert.ok(evidence.git.worktreeStatus.some((item) => item.path === "untracked.txt" && item.status === "??"));
  assert.equal(evidence.git.remoteUrlsCollected, false);
  assert.equal(digest(join(root, ".git/index")), indexBefore);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(join(root, ".git/index.lock")), false);
});

test("symlinked config and source directories are skipped", { skip: process.platform === "win32" }, async (t) => {
  const { directory, root } = fixture(t);
  const outside = join(directory, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, ".env"), "SECRET=external-secret-value\n");
  writeFileSync(join(outside, "index.js"), "external-source-secret");
  mkdirSync(join(outside, "api"));
  writeFileSync(join(outside, "api/index.php"), "external-source-secret");
  writeFileSync(join(outside, "build-info.json"), JSON.stringify({ commit: "b".repeat(40) }));
  writeFileSync(join(outside, "support-erp.sqlite"), "outside-database");
  symlinkSync(outside, join(root, "public"), "dir");
  symlinkSync(outside, join(root, "dist"), "dir");
  symlinkSync(outside, join(root, "data"), "dir");
  symlinkSync(join(outside, ".env"), join(root, ".env"));
  symlinkSync(outside, join(root, "server"), "dir");
  const evidence = await collectRuntimeEvidence({ root });
  assert.equal(evidence.configuration.files.find((item) => item.path === ".env").status, "symlink-skipped");
  assert.equal(evidence.codeAndStatic.files.find((item) => item.path === "server").status, "symlink-skipped");
  assert.equal(evidence.codeAndStatic.files.find((item) => item.path === "public/api").status, "symlink-skipped");
  assert.equal(evidence.buildMetadata.find((item) => item.path === "public/build-info.json").status, "symlink-skipped");
  assert.equal(evidence.buildMetadata.find((item) => item.path === "dist/build-info.json").status, "symlink-skipped");
  assert.equal(evidence.codeAndStatic.files.find((item) => item.path === "dist").status, "symlink-skipped");
  assert.equal(evidence.databases[0].status, "symlink-skipped");
  assert.equal(JSON.stringify(evidence).includes("external-secret-value"), false);
});

test("evidence output is exclusive, outside the inspected runtime, and rejects symlinked parent escape", async (t) => {
  const { directory, root } = fixture(t);
  const evidence = await collectRuntimeEvidence({ root });
  assert.throws(() => writeEvidenceFile(join(root, "evidence.json"), evidence), { code: "OUTPUT_INSIDE_RUNTIME" });
  assert.equal(existsSync(join(root, "evidence.json")), false);
  const output = join(directory, "evidence.json");
  assert.equal(writeEvidenceFile(output, evidence), output);
  assert.equal(JSON.parse(readFileSync(output, "utf8")).inspectedRoot, evidence.inspectedRoot);
  assert.throws(() => writeEvidenceFile(output, evidence), { code: "OUTPUT_NOT_WRITTEN" });
  if (process.platform !== "win32") {
    symlinkSync(root, join(directory, "runtime-link"), "dir");
    assert.throws(() => writeEvidenceFile(join(directory, "runtime-link/escaped.json"), evidence), { code: "OUTPUT_INSIDE_RUNTIME" });
    assert.equal(existsSync(join(root, "escaped.json")), false);
  }
});

test("CLI emits only JSON to stdout and hashes code without importing application startup", async (t) => {
  const { root } = fixture(t);
  mkdirSync(join(root, "server"));
  writeFileSync(join(root, "server/index.js"), "throw new Error('Application startup must never be imported');\n");
  const result = spawnSync(process.execPath, [script, "--root", root], {
    cwd: root, encoding: "utf8", env: cleanEnv(), timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.safety.appImported, false);
  assert.equal(evidence.safety.appStarted, false);
  assert.equal(evidence.safety.networkRequests, false);
  assert.equal(evidence.databases[0].status, "missing");
  assert.equal(evidence.codeAndStatic.files.find((item) => item.path === "server/index.js").sha256, digest(join(root, "server/index.js")));
  assert.equal(existsSync(join(root, "data")), false);
});
