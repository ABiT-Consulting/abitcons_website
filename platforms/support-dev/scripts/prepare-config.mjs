import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const { validateDevConfig, validateProductionConfig } = createRequire(import.meta.url)("../runtime-policy.cjs");
import { validateInternalDistribution } from "./internal-distribution.mjs";
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const platforms = new Set(["desktop", "android", "ios", "pwa"]);
const write = async (path, text, options = {}) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, options);
};
const readTarget = async (root, relative) => {
  try { return await readFile(join(root, relative), "utf8"); }
  catch { return readFile(join(sourceRoot, relative), "utf8"); }
};
const xml = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");

async function prepareConfiguration({ validated, platform, targetRoot = sourceRoot, distributionReview = null }) {
  if (!platforms.has(platform)) throw new Error("Choose desktop, android, ios or pwa.");
  const production = validated.environment === "PRODUCTION";
  const internal = distributionReview === null ? null : validateInternalDistribution(distributionReview, {
    schemaVersion: validated.schemaVersion, environment: validated.environment, reviewed: validated.reviewed,
    applicationId: validated.applicationId, origin: validated.origin, startPath: validated.startPath,
    externalOrigins: [...validated.externalOrigins], reviewId: validated.reviewId, reviewedBy: validated.reviewedBy,
    expiresAt: validated.expiresAt,
  });
  const output = { schemaVersion: validated.schemaVersion, environment: validated.environment,
    reviewed: validated.reviewed, applicationId: validated.applicationId, origin: validated.origin,
    startPath: validated.startPath, externalOrigins: [...validated.externalOrigins] };
  if (production) Object.assign(output, {
    reviewId: validated.reviewId, reviewedBy: validated.reviewedBy, expiresAt: validated.expiresAt,
  });
  const root = resolve(targetRoot), json = JSON.stringify(output, null, 2) + "\n";
  const basePath = production ? "/support-app/" : "/support-dev/";
  const productName = production ? "ABiT Support Portal" : "ABiT Support Portal DEV";
  const profile = { schemaVersion: 1, environment: validated.environment, applicationId: validated.applicationId,
    origin: validated.origin, configurationSha256: createHash("sha256").update(json).digest("hex"),
    basePath, productName, reviewId: production ? validated.reviewId : null };
  if (internal && platform === "android") Object.assign(profile, {version:internal.version, versionCode:internal.androidVersionCode});
  let destination;
  if (platform === "desktop") {
    destination = join(root, "desktop", "configuration.json");
    await write(destination, json, { mode: 0o600 });
    await write(join(root, "desktop", "build-profile.cjs"),
      '"use strict";\nmodule.exports = Object.freeze(' + JSON.stringify(profile, null, 2) + ");\n");
    await copyFile(join(sourceRoot, "runtime-policy.cjs"), join(root, "desktop", "runtime-policy.cjs"));
    const metadata = JSON.parse(await readTarget(root, "desktop/package.json"));
    metadata.name = production ? "abit-support-portal" : "abit-support-portal-dev";
    if (internal) metadata.version = internal.version;
    metadata.supportPackageIdentity = { schemaVersion: 1, environment: validated.environment,
      applicationId: validated.applicationId };
    metadata.build.appId = validated.applicationId; metadata.build.productName = productName;
    metadata.build.files = [...new Set([...metadata.build.files, "build-profile.cjs"])];
    const artifact = production ? "ABiT-Support" : "ABiT-Support-DEV";
    metadata.build.win.artifactName = artifact + "-$" + "{version}-$" + "{arch}.$" + "{ext}";
    metadata.build.mac.artifactName = artifact + "-$" + "{version}-$" + "{arch}.$" + "{ext}";
    if (production) metadata.build.nsis.artifactName = artifact + "-$" + "{version}-$" + "{arch}.$" + "{ext}";
    metadata.build.forceCodeSigning = production && !internal;
    delete metadata.build.mac.sign;
    if (internal) {
      metadata.build.mac.sign = "./sign-internal.cjs";
      if (root !== sourceRoot) await copyFile(join(sourceRoot, "desktop/sign-internal.cjs"), join(root, "desktop/sign-internal.cjs"));
    }
    if (production && !internal) {
      delete metadata.build.mac.identity; // Signing identity comes only from the approved build keychain/secret reference.
      metadata.build.mac.hardenedRuntime = true;
    } else { metadata.build.mac.identity = internal ? "-" : null; delete metadata.build.mac.hardenedRuntime; }
    metadata.build.publish = null;
    await write(join(root, "desktop", "package.json"), JSON.stringify(metadata, null, 2) + "\n");
    // Keep the recovered, committed native dependency tree. Preparation changes only package identity metadata.
    const lock = JSON.parse(await readTarget(root, "desktop/package-lock.json"));
    if (lock.lockfileVersion !== 3 || !lock.packages?.[""] ||
        JSON.stringify(lock.packages[""].devDependencies) !== JSON.stringify(metadata.devDependencies))
      throw new Error("Committed desktop dependency lock differs from the exact package dependencies.");
    lock.name = metadata.name; lock.version = metadata.version;
    lock.packages[""].name = metadata.name; lock.packages[""].version = metadata.version;
    await write(join(root, "desktop", "package-lock.json"), JSON.stringify(lock, null, 2) + "\n");
  } else if (platform === "android") {
    destination = join(root, "android", "app", "src", "main", "assets", "configuration.json");
    await write(destination, json, { mode: 0o600 });
    await write(join(root, "android", "support-build-profile.json"), JSON.stringify(profile, null, 2) + "\n");
  } else if (platform === "ios") {
    destination = join(root, "ios", "SupportPortalDev", "configuration.json");
    await write(destination, json, { mode: 0o600 });
    const host = new URL(validated.origin).hostname;
    if (!/^[a-zA-Z0-9.:[\]-]+$/.test(host)) throw new Error("Hostname is not safe for native metadata.");
    const info = await readTarget(root, "ios/SupportPortalDev/Info.plist");
    const matcher = /<key>WKAppBoundDomains<\/key><array>[\s\S]*?<\/array>/;
    if (!matcher.test(info)) throw new Error("Expected app-bound domain metadata is missing.");
    const updatedInfo = info.replace(matcher, "<key>WKAppBoundDomains</key><array><string>" + xml(host) + "</string></array>")
      .replace(/<key>CFBundleDisplayName<\/key><string>[^<]*<\/string>/,
        "<key>CFBundleDisplayName</key><string>" + (production ? "Support" : "Support DEV") + "</string>");
    await write(join(root, "ios", "SupportPortalDev", "Info.plist"), updatedInfo);
    const quote = value => JSON.stringify(value).replaceAll("\\/", "/");
    await write(join(root, "ios", "SupportPortalDev", "SupportBuildProfile.swift"),
      "import Foundation\n\n// Generated before compilation; configuration.json cannot select another package identity.\n" +
      "enum SupportBuildProfile {\n" +
      ["environment", "applicationId", "origin", "configurationSha256", "productName"].map(key =>
        "    static let " + key + " = " + quote(profile[key]) + "\n").join("") + "}\n");
    const project = await readTarget(root, "ios/SupportPortalDev.xcodeproj/project.pbxproj");
    if (!project.includes("SupportBuildProfile.swift")) throw new Error("The native project must compile the package profile.");
    const product = production ? "SupportPortal" : "SupportPortalDev";
    await write(join(root, "ios", "SupportPortalDev.xcodeproj", "project.pbxproj"),
      project.replace(/PRODUCT_BUNDLE_IDENTIFIER = [^;]+;/g, "PRODUCT_BUNDLE_IDENTIFIER = " + validated.applicationId + ";")
        .replace(/PRODUCT_NAME = [^;]+;/g, "PRODUCT_NAME = " + product + ";")
        .replace(/path = SupportPortal(?:Dev)?\.app;/g, "path = " + product + ".app;"));
    const schemePath = "ios/SupportPortalDev.xcodeproj/xcshareddata/xcschemes/SupportPortalDev.xcscheme";
    const scheme = await readTarget(root, schemePath);
    await write(join(root, schemePath), scheme.replace(/BuildableName="SupportPortal(?:Dev)?\.app"/g,
      'BuildableName="' + product + '.app"'));
  } else {
    destination = join(root, "pwa", "manifest.webmanifest");
    await write(destination, JSON.stringify({
      id: basePath.slice(0, -1), name: productName, short_name: production ? "Support" : "Support DEV",
      start_url: validated.startPath, scope: "/", display: "standalone",
      background_color: "#ffffff", theme_color: "#0b3c68",
      icons: [{ src: basePath + "icon-192.png", sizes: "192x192", type: "image/png" },
        { src: basePath + "icon-512.png", sizes: "512x512", type: "image/png" }],
    }, null, 2) + "\n");
    await write(join(root, "pwa", "configuration.json"), json, { mode: 0o600 });
    await write(join(root, "pwa", "build-profile.json"), JSON.stringify(profile, null, 2) + "\n");
    await write(join(root, "pwa", "build-profile.mjs"),
      "export default Object.freeze(" + JSON.stringify(profile, null, 2) + ");\n");
    const worker = await readFile(join(sourceRoot, "pwa", "sw.js"), "utf8");
    const neutralWorker = worker.replaceAll("/support-app/", "/support-dev/")
      .replaceAll("abit-support-portal-production-static-", "abit-support-portal-dev-static-");
    await write(join(root, "pwa", "sw.js"), production ? neutralWorker.replaceAll("/support-dev/", "/support-app/")
      .replaceAll("abit-support-portal-dev-static-", "abit-support-portal-production-static-") : neutralWorker);
    const page = await readTarget(root, "pwa/unconfigured.html");
    await write(join(root, "pwa", "unconfigured.html"),
      page.replaceAll("Support DEV", production ? "Support" : "Support DEV"));
  }
  return Object.freeze({ platform, destination, applicationId: validated.applicationId, environment: validated.environment,
    origin: validated.origin, startUrl: validated.startUrl, configurationSha256: profile.configurationSha256,
    productionRelease: false, signingPerformed: false, installedWorkflowVerified: false });
}

/** Existing DEV API remains explicit and cannot be used to prepare a production binary. */
export async function prepareDevConfiguration({ config, platform, targetRoot = sourceRoot } = {}) {
  return prepareConfiguration({ validated: validateDevConfig(config), platform, targetRoot });
}
/** Trusted release inputs independently bind origin and package identity; no deployment or signing is performed. */
export async function prepareProductionConfiguration({ config, platform, targetRoot = sourceRoot,
  expectedOrigin, applicationId, distributionReview = null } = {}) {
  return prepareConfiguration({ validated: validateProductionConfig(config, { expectedOrigin, applicationId }),
    platform, targetRoot, distributionReview });
}
async function main() {
  const args = process.argv.slice(2), allowed = new Set([
    "--config", "--platform", "--root", "--environment", "--expected-origin", "--application-id", "--distribution-review"]), values = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!allowed.has(args[i]) || !args[i + 1] || args[i + 1].startsWith("--") || values[args[i]])
      throw new Error("Use --config FILE --platform NAME [--root DIRECTORY] [--environment DEV|PRODUCTION].");
    values[args[i]] = args[i + 1];
  }
  if (!values["--config"] || !values["--platform"]) throw new Error("A reviewed configuration file and platform are required.");
  const raw = await readFile(resolve(values["--config"]), "utf8");
  if (Buffer.byteLength(raw) > 32768) throw new Error("Configuration is too large.");
  const environment = values["--environment"] || "DEV";
  if (!["DEV", "PRODUCTION"].includes(environment)) throw new Error("Explicit environment is invalid.");
  if (environment === "DEV" && (values["--expected-origin"] || values["--application-id"] || values["--distribution-review"]))
    throw new Error("DEV identity is fixed; production inputs require the explicit production entry.");
  const input = { config: JSON.parse(raw), platform: values["--platform"],
    targetRoot: values["--root"] ? resolve(values["--root"]) : sourceRoot };
  const result = environment === "DEV" ? await prepareDevConfiguration(input) :
    await prepareProductionConfiguration({ ...input, expectedOrigin: values["--expected-origin"],
      applicationId: values["--application-id"],
      distributionReview: values["--distribution-review"] ? JSON.parse(await readFile(resolve(values["--distribution-review"]), "utf8")) : null });
  process.stdout.write(JSON.stringify(result) + "\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => { process.stderr.write("Support package configuration validation failed. No environment fallback is permitted.\n"); process.exitCode = 1; });
}
