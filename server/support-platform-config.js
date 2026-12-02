import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { createRequire } from "node:module";
const { validateDevConfig, validateProductionConfig } = createRequire(import.meta.url)("../platforms/support-dev/runtime-policy.cjs");

/** Only trusted runtime settings choose the environment, origin and package identity. */
export function validateSupportPlatformConfiguration(value, {
  expectedEnvironment = "DEV", expectedOrigin = null, applicationId = null,
} = {}) {
  if (expectedEnvironment === "DEV") {
    const validated = validateDevConfig(value);
    if ((applicationId != null && applicationId !== validated.applicationId) ||
        (expectedOrigin != null && expectedOrigin !== validated.origin))
      throw new Error("DEV platform configuration does not match the trusted runtime.");
    return validated;
  }
  if (expectedEnvironment !== "PRODUCTION") throw new Error("Unknown Support platform environment.");
  return validateProductionConfig(value, { expectedOrigin, applicationId });
}

// A server-owned configuration reference; it never authorizes a production deployment.
// An absent or invalid candidate configuration leaves install controls disabled.
export function readSupportPlatformConfiguration(path = process.env.SUPPORT_PLATFORM_CONFIG_FILE ||
  process.env.SUPPORT_DEV_PLATFORM_CONFIG_FILE || "", options = {}) {
  if (!path) return null;
  try {
    if (!isAbsolute(path)) return null;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || (stat.mode & 0o077) !== 0 ||
        (typeof process.getuid === "function" && stat.uid !== process.getuid()) || realpathSync(path) !== path) return null;
    const value = JSON.parse(readFileSync(path, "utf8"));
    validateSupportPlatformConfiguration(value, options);
    return value;
  } catch { return null; }
}
