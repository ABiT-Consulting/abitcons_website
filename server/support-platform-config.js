import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { createRequire } from "node:module";
const { validateDevConfig } = createRequire(import.meta.url)("../platforms/support-dev/runtime-policy.cjs");

// This is a reviewed non-secret DEV runtime document; never accept it over HTTP.
// An absent or invalid candidate configuration leaves install controls disabled.
export function readSupportPlatformConfiguration(path = process.env.SUPPORT_DEV_PLATFORM_CONFIG_FILE || "") {
  if (!path) return null;
  try {
    if (!isAbsolute(path)) return null;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || (stat.mode & 0o077) !== 0 ||
        (typeof process.getuid === "function" && stat.uid !== process.getuid()) || realpathSync(path) !== path) return null;
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (value.reviewed !== true || value.environment !== "DEV" || value.applicationId !== "ai.abit.supportportal.dev") return null;
    validateDevConfig(value);
    return value;
  } catch { return null; }
}
