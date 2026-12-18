// Explicit local browser QA never supplies or substitutes an Azure build identity.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { validateCandidateCi } from "./package-support-candidate.mjs";

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const digest = value => createHash("sha256").update(value).digest("hex");
export function supportBrowserValidationMode({ localQa = false, environment = process.env,
  args = process.argv.slice(2), nodeVersion = process.version } = {}) {
  if (!localQa) return { provider: "azure", validationMode: "AZURE", ...validateCandidateCi(environment, nodeVersion) };
  assert.equal(localQa, true);
  assert.ok(args.includes("--local-qa"), "Local browser QA requires the explicit --local-qa flag.");
  for (const key of ["TF_BUILD", "BUILD_BUILDID", "BUILD_SOURCEVERSION", "BUILD_SOURCEBRANCH", "SYSTEM_DEFINITIONID"])
    assert.ok(!environment[key], "Local browser QA must not carry an Azure identity: " + key);
  assert.match(nodeVersion, /^v24\./, "Local browser QA requires the same Node24 runtime.");
  return { provider: "local", validationMode: "LOCAL", buildId: null, definitionId: null, nodeVersion };
}
export function supportBrowserChildEnvironment(environment = process.env) {
  // A synthetic browser needs OS runtime settings, never the backend's secrets.
  const allowed = ["PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR", "XDG_RUNTIME_DIR"];
  return Object.fromEntries(allowed.filter(key => typeof environment[key] === "string")
    .map(key => [key, environment[key]]));
}
export function supportBrowserRunContext({ localQa = false, root = sourceRoot } = {}) {
  const context = supportBrowserValidationMode({ localQa });
  if (!localQa) return { ...context, synthetic: true, nativeAcceptance: false };
  assert.equal(realpathSync(root), root);
  const git = args => execFileSync("git", args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  const exclusions = [":(exclude)node_modules", ":(exclude)dist", ":(exclude,glob)**/node_modules/**",
    ":(exclude,glob).env*", ":(exclude,glob)**/.env*", ":(exclude,glob)**/secrets/**"];
  const sourceCommit = git(["rev-parse", "HEAD"]).toString().trim();
  assert.match(sourceCommit, /^[a-f0-9]{40}$/);
  const difference = git(["diff", "--binary", "--no-ext-diff", "HEAD", "--", ".", ...exclusions]);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z", "--", ".", ...exclusions])
    .toString().split("\0").filter(Boolean).sort().map(path => {
      const file = join(root, path), stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 32 * 1024 * 1024);
      return { path, bytes: stat.size, sha256: digest(readFileSync(file)) };
    });
  return { ...context, sourceCommit, sourceBranch: git(["branch", "--show-current"]).toString().trim(),
    sourceDirty: difference.length > 0 || untracked.length > 0,
    sourceDirtySha256: digest(Buffer.concat([difference, Buffer.from(JSON.stringify(untracked))])),
    sourceHashExclusions: ["node_modules/**", "dist/**", "**/node_modules/**", ".env*", "**/.env*", "**/secrets/**"],
    synthetic: true, nativeAcceptance: false, nativeErpAcceptance: false,
    realCredentialsUsed: false, productionDeployed: false };
}
export function supportBrowserOutput(args, { localQa = false, root = sourceRoot } = {}) {
  const values = args.filter(value => value !== "--local-qa");
  assert.equal(values.length, 1, "Pass exactly one existing evidence directory.");
  const output = resolve(values[0]);
  assert.ok(lstatSync(output).isDirectory()); assert.equal(realpathSync(output), output);
  const allowed = localQa ? resolve(root, "..", "support-portal-dev", "logs")
    : resolve(process.env.BUILD_ARTIFACTSTAGINGDIRECTORY);
  assert.ok(output.startsWith(allowed + sep), "Browser evidence must remain in its authorized output tree.");
  assert.ok(!output.startsWith(root + sep), "Browser evidence cannot replace source files.");
  return output;
}
export function supportBrowserFixtureOrigin(value) {
  const url = new URL(value);
  assert.equal(url.protocol, "http:"); assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.origin, value); assert.ok(Number(url.port) > 1024);
  assert.ok(!url.username && !url.password && !url.search && !url.hash);
  return url.origin;
}
export function supportBrowserBundleEvidence(root = sourceRoot) {
  const dist = join(root, "dist"), index = readFileSync(join(dist, "index.html"));
  const assets = [...index.toString().matchAll(/(?:src|href)=["'](\/assets\/[^"']+\.(?:js|css))["']/g)].map(match => match[1]);
  assert.ok(assets.some(name => name.endsWith(".js")) && assets.some(name => name.endsWith(".css")));
  return ["index.html", ...new Set(assets.map(name => name.slice(1)))].map(path => {
    const file = resolve(dist, path); assert.ok(file.startsWith(dist + sep));
    assert.equal(realpathSync(file), file); const bytes = readFileSync(file);
    return { path: "dist/" + path, bytes: bytes.length, sha256: digest(bytes) };
  });
}
