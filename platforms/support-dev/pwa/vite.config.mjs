import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import profile from "./build-profile.mjs";
const { validatePackagedConfig } = createRequire(import.meta.url)("../runtime-policy.cjs");
const directory = dirname(fileURLToPath(import.meta.url));
if (!["DEV", "PRODUCTION"].includes(profile.environment) ||
    profile.applicationId === "ai.abit.supportportal.dev" && profile.environment !== "DEV")
  throw new Error("Explicit PWA build identity is required.");
if (profile.environment === "PRODUCTION" || profile.origin) {
  const bytes = readFileSync(resolve(directory, "configuration.json"));
  if (createHash("sha256").update(bytes).digest("hex") !== profile.configurationSha256)
    throw new Error("PWA configuration does not match the prepared build profile.");
  validatePackagedConfig(JSON.parse(bytes.toString("utf8")), profile);
}
export default defineConfig({
  root: directory, publicDir: false, base: profile.environment === "PRODUCTION" ? "/support-app/" : "/support-dev/",
  plugins: [{
    name: "support-package-profile",
    generateBundle(_options, bundle) {
      const entry = bundle["bootstrap.js"];
      if (!entry || entry.type !== "chunk") throw new Error("Expected Support PWA entry is missing.");
      this.emitFile({ type: "asset", fileName: "build-profile.json",
        source: JSON.stringify({ ...profile,
          bootstrapSha256: createHash("sha256").update(entry.code).digest("hex") }, null, 2) + "\n" });
    },
  }],
  build: { outDir: resolve(directory, "dist"), emptyOutDir: true, sourcemap: false,
    lib: { entry: resolve(directory, "bootstrap.mjs"), formats: ["es"], fileName: () => "bootstrap.js" } },
});
