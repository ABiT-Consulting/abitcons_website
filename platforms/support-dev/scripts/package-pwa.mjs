import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
const { validateProductionConfig } = createRequire(import.meta.url)("../runtime-policy.cjs");
if (!["True", "true"].includes(process.env.TF_BUILD) || process.env.SYSTEM_DEFINITIONID !== "194" ||
    process.env.BUILD_SOURCEBRANCH !== "refs/heads/dev/support-v2-w01-20261201" || process.env.BUILD_REASON !== "Manual")
  throw new Error("Only the authorized manual Azure Support pipeline may package this candidate.");
const base = resolve(dirname(fileURLToPath(import.meta.url)), ".."), args = process.argv.slice(2);
const target = args.shift(), values = {};
if (!target || target.startsWith("--")) throw new Error("An Azure artifact directory is required.");
for (let i = 0; i < args.length; i += 2) {
  if (!["--environment", "--expected-origin", "--application-id"].includes(args[i]) ||
      !args[i + 1] || args[i + 1].startsWith("--") || values[args[i]])
    throw new Error("Use DESTINATION [--environment DEV|PRODUCTION --expected-origin ORIGIN --application-id ID].");
  values[args[i]] = args[i + 1];
}
const environment = values["--environment"] || "DEV", production = environment === "PRODUCTION";
if (!["DEV", "PRODUCTION"].includes(environment)) throw new Error("Invalid package environment.");
const destination = resolve(target), pwa = join(base, "pwa");
const configurationPath = production ? join(pwa, "configuration.json") : join(base, "configuration.example.json");
const configurationBytes = await readFile(configurationPath), configuration = JSON.parse(configurationBytes.toString("utf8"));
if (production) validateProductionConfig(configuration, {
  expectedOrigin: values["--expected-origin"], applicationId: values["--application-id"],
});
else if (values["--expected-origin"] || values["--application-id"] || configuration.reviewed !== false ||
    configuration.origin !== "" || configuration.environment !== "DEV" ||
    configuration.applicationId !== "ai.abit.supportportal.dev")
  throw new Error("Default artifact-only configuration must remain disabled DEV.");
const profile = JSON.parse(await readFile(join(pwa, "dist", "build-profile.json"), "utf8"));
const bootstrap = await readFile(join(pwa, "dist", "bootstrap.js"));
if (profile.schemaVersion !== 1 || profile.environment !== environment ||
    profile.applicationId !== configuration.applicationId || profile.origin !== configuration.origin ||
    profile.basePath !== (production ? "/support-app/" : "/support-dev/") ||
    profile.bootstrapSha256 !== createHash("sha256").update(bootstrap).digest("hex") ||
    (production && profile.configurationSha256 !== createHash("sha256").update(configurationBytes).digest("hex")))
  throw new Error("Compiled PWA output does not match the separately prepared package profile.");
const assets = ["manifest.webmanifest", "sw.js", "icon-192.png", "icon-512.png", "unconfigured.html"];
const assetsSha256 = {};
for (const name of assets) assetsSha256[name] = createHash("sha256").update(await readFile(join(pwa, name))).digest("hex");
const manifest = JSON.parse(await readFile(join(pwa, "manifest.webmanifest"), "utf8"));
if (manifest.id !== (production ? "/support-app" : "/support-dev"))
  throw new Error("PWA manifest belongs to another package environment.");
await mkdir(destination, { recursive: true });
for (const name of assets) await copyFile(join(pwa, name), join(destination, name));
await copyFile(join(pwa, "dist", "bootstrap.js"), join(destination, "bootstrap.js"));
await copyFile(configurationPath, join(destination, "configuration.json"));
await writeFile(join(destination, "build-profile.json"), JSON.stringify({ ...profile, assetsSha256 }, null, 2) + "\n");
process.stdout.write(JSON.stringify({ environment, applicationId: profile.applicationId,
  configuration: production ? "REVIEWED_PRODUCTION_PACKAGE_ONLY" : "DISABLED_DEV",
  productionDeployed: false, installedWorkflowVerified: false }) + "\n");
