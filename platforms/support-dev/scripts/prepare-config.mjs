import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { validateDevConfig } = require("../runtime-policy.cjs");
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const platforms = new Set(["desktop", "android", "ios", "pwa"]);

export async function prepareDevConfiguration({ config, platform, targetRoot = sourceRoot } = {}) {
  if (!platforms.has(platform)) throw new Error("Choose desktop, android, ios or pwa.");
  const validated = validateDevConfig(config);
  const output = { schemaVersion: validated.schemaVersion, environment: validated.environment,
    reviewed: validated.reviewed, applicationId: validated.applicationId, origin: validated.origin,
    startPath: validated.startPath, externalOrigins: [...validated.externalOrigins] };
  const root = resolve(targetRoot), json = JSON.stringify(output, null, 2) + "\n";
  let destination;
  if (platform === "desktop") {
    destination = join(root, "desktop", "configuration.json");
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, json, { mode: 0o600 });
    await copyFile(join(sourceRoot, "runtime-policy.cjs"), join(root, "desktop", "runtime-policy.cjs"));
  } else if (platform === "android") {
    destination = join(root, "android", "app", "src", "main", "assets", "configuration.json");
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, json, { mode: 0o600 });
  } else if (platform === "ios") {
    destination = join(root, "ios", "SupportPortalDev", "configuration.json");
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, json, { mode: 0o600 });
    const info = join(root, "ios", "SupportPortalDev", "Info.plist");
    let source;
    try { source = await readFile(info, "utf8"); }
    catch { source = await readFile(join(sourceRoot, "ios", "SupportPortalDev", "Info.plist"), "utf8"); }
    const host = new URL(validated.origin).hostname;
    if (!/^[a-zA-Z0-9.:[\]-]+$/.test(host)) throw new Error("DEV hostname is not safe for native metadata.");
    const matcher = /<key>WKAppBoundDomains<\/key><array>[\s\S]*?<\/array>/;
    if (!matcher.test(source)) throw new Error("Expected app-bound domain metadata is missing.");
    await writeFile(info, source.replace(matcher, "<key>WKAppBoundDomains</key><array><string>" + host + "</string></array>"));
  } else {
    destination = join(root, "pwa", "manifest.webmanifest");
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, JSON.stringify({
      id: "/support-dev", name: "ABiT Support Portal DEV", short_name: "Support DEV",
      start_url: validated.startPath, scope: "/", display: "standalone",
      background_color: "#ffffff", theme_color: "#0b3c68",
      icons: [{ src: "/support-dev/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/support-dev/icon-512.png", sizes: "512x512", type: "image/png" }],
    }, null, 2) + "\n");
    await writeFile(join(root, "pwa", "configuration.json"), json, { mode: 0o600 });
  }
  return Object.freeze({ platform, destination, applicationId: validated.applicationId,
    origin: validated.origin, startUrl: validated.startUrl, productionRelease: false });
}
async function main() {
  const args = process.argv.slice(2), allowed = new Set(["--config", "--platform", "--root"]), values = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!allowed.has(args[i]) || !args[i + 1] || args[i + 1].startsWith("--") || values[args[i]])
      throw new Error("Use --config FILE --platform NAME [--root DIRECTORY].");
    values[args[i]] = args[i + 1];
  }
  if (!values["--config"] || !values["--platform"]) throw new Error("A reviewed configuration file and platform are required.");
  const raw = await readFile(resolve(values["--config"]), "utf8");
  if (Buffer.byteLength(raw) > 32768) throw new Error("Configuration is too large.");
  const result = await prepareDevConfiguration({ config: JSON.parse(raw), platform: values["--platform"],
    targetRoot: values["--root"] ? resolve(values["--root"]) : sourceRoot });
  process.stdout.write(JSON.stringify(result) + "\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => { process.stderr.write("Support DEV configuration validation failed. No production fallback is permitted.\n"); process.exitCode = 1; });
}
