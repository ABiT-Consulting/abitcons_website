import { readdir, readFile, writeFile, mkdir, lstat, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, join, relative, dirname } from "node:path";

const approved = new Set(["windows", "macos", "android", "ios-simulator", "pwa"]);
const arguments_ = process.argv.slice(2), values = {};
for (let i = 0; i < arguments_.length; i += 2) {
  if (!["--platform", "--artifacts", "--output", "--configuration", "--lock"].includes(arguments_[i]) ||
      !arguments_[i + 1] || arguments_[i + 1].startsWith("--") || values[arguments_[i]])
    throw new Error("Use --platform NAME --artifacts DIRECTORY --output FILE --configuration FILE [--lock FILE].");
  values[arguments_[i]] = arguments_[i + 1];
}
if (process.env.TF_BUILD !== "True" && process.env.TF_BUILD !== "true")
  throw new Error("Platform artifact evidence must be collected in Azure Pipelines.");
if (String(process.env.SYSTEM_DEFINITIONID) !== "194" ||
    process.env.BUILD_SOURCEBRANCH !== "refs/heads/dev/support-v2-w01-20261201" ||
    process.env.BUILD_REASON !== "Manual")
  throw new Error("Only the authorized manual Support DEV definition and branch are allowed.");
const platform = values["--platform"], output = resolve(values["--output"] || ".");
if (!approved.has(platform) || !values["--artifacts"] || !values["--configuration"] || !values["--output"])
  throw new Error("An exact platform, artifact directory, configuration and output are required.");
const configuration = JSON.parse(await readFile(resolve(values["--configuration"]), "utf8"));
if (configuration.reviewed !== false || configuration.origin !== "" ||
    configuration.environment !== "DEV" || configuration.applicationId !== "ai.abit.supportportal.dev")
  throw new Error("These artifact-only jobs require disabled, separate Support DEV configuration.");
const directory = resolve(values["--artifacts"]);
const artifacts = [];
async function scan(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Publish archives or regular files, not symbolic links.");
    if (entry.isDirectory()) { await scan(file); continue; }
    if (!entry.isFile()) throw new Error("Unexpected artifact type.");
    if (!/\.(exe|zip|apk|tar\.gz|json|webmanifest|js|mjs|png|html|css|xml|txt)$/.test(entry.name))
      throw new Error("Unexpected artifact extension.");
    const stat = await lstat(file);
    const bytes = await readFile(file);
    artifacts.push({ path: relative(directory, file).replaceAll("\\", "/"), bytes: stat.size,
      sha256: createHash("sha256").update(bytes).digest("hex") });
  }
}
await scan(directory);
const expected = { windows: /\.exe$/, macos: /\.zip$/, android: /\.apk$/,
  "ios-simulator": /\.tar\.gz$/, pwa: /sw\.js$/ }[platform];
if (!artifacts.some(file => expected.test(file.path))) throw new Error("Expected native/PWA artifact is missing.");
let dependencyLock = null;
if (values["--lock"]) {
  const lock = await readFile(resolve(values["--lock"]));
  dependencyLock = { generatedInAzure: true, sha256: createHash("sha256").update(lock).digest("hex") };
  await copyFile(resolve(values["--lock"]), join(directory, "desktop-package-lock.json"));
  artifacts.push({ path: "desktop-package-lock.json", bytes: lock.length, sha256: dependencyLock.sha256 });
}
const evidence = {
  schemaVersion: 1, platform, environment: "DEV-artifact-only", sourceCommit: process.env.BUILD_SOURCEVERSION,
  sourceBranch: process.env.BUILD_SOURCEBRANCH, buildId: process.env.BUILD_BUILDID,
  definitionId: process.env.SYSTEM_DEFINITIONID, buildReason: process.env.BUILD_REASON,
  nodeVersion: process.version, applicationId: configuration.applicationId,
  runtimeConfiguration: { reviewed: false, origin: "", state: "DISABLED_NO_APPROVED_DEV_ORIGIN" },
  dependencyLock, artifacts: artifacts.sort((a, b) => a.path.localeCompare(b.path)),
  signing: platform === "android" ? "ephemeral-debug-only" :
    platform === "ios-simulator" ? "simulator-code-signing-disabled" : "unsigned-no-release-identity",
  productionDeployed: false, distributedToCustomers: false,
  deviceAcceptance: "pending", installedWorkflowAcceptance: "pending", acceptanceT27: "pending", acceptanceT28: "pending",
};
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(evidence, null, 2) + "\n");
process.stdout.write(JSON.stringify({ platform, artifactCount: artifacts.length, sourceCommit: evidence.sourceCommit,
  buildId: evidence.buildId, runtimeConfiguration: evidence.runtimeConfiguration, deviceAcceptance: "pending" }) + "\n");
