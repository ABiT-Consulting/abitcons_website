import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { validateProductionConfig } = createRequire(import.meta.url)("../runtime-policy.cjs");
export const SUPPORT_ORIGIN = "https://support.abit.ai";
export const SUPPORT_APPLICATION_ID = "ai.abit.supportportal";
export function validateInternalDistribution(input, configuration, now = Date.now()) {
  const keys = ["schemaVersion","channel","reviewed","applicationId","origin","reviewId","reviewedBy","expiresAt",
    "version","androidVersionCode","windowsSigning","macosSigning","macosNotarized","androidSigning","iosDistribution"];
  if (!input || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key)) ||
      keys.some(key => !Object.hasOwn(input,key)) || input.schemaVersion !== 1 || input.channel !== "INTERNAL" ||
      input.reviewed !== true || input.applicationId !== SUPPORT_APPLICATION_ID || input.origin !== SUPPORT_ORIGIN ||
      input.windowsSigning !== "unsigned-internal" || input.macosSigning !== "unsigned-internal" ||
      input.macosNotarized !== false || input.androidSigning !== "stable-support-key" || input.iosDistribution !== "PWA" ||
      !/^[1-9]\d{0,3}[.]\d{1,4}[.]\d{1,4}$/.test(input.version || "") ||
      !Number.isSafeInteger(input.androidVersionCode) || input.androidVersionCode < 1 || input.androidVersionCode > 2100000000 ||
      ![input.reviewId,input.reviewedBy].every(value => typeof value === "string" && value === value.trim() &&
        value.length > 0 && value.length <= 180 && !/[\u0000-\u001f\u007f]/.test(value)) ||
      !Number.isFinite(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt) <= now) {
    throw new Error("A current, exact Support INTERNAL distribution review is required.");
  }
  const config = validateProductionConfig(configuration, {
    expectedOrigin: SUPPORT_ORIGIN, applicationId: SUPPORT_APPLICATION_ID, now,
  });
  if (config.reviewId !== input.reviewId || config.reviewedBy !== input.reviewedBy ||
      config.expiresAt !== new Date(Date.parse(input.expiresAt)).toISOString() ||
      config.startPath !== "/#support-portal" || config.externalOrigins.length !== 1 ||
      config.externalOrigins[0] !== "https://erp.abit.ai") {
    throw new Error("Internal distribution and fixed Support package review differ.");
  }
  return Object.freeze({ ...input });
}
export function assertInternalDistributionCi(env = process.env, platform = "desktop") {
  const definition = "194";
  if (!["True","true"].includes(env.TF_BUILD) || env.SYSTEM_DEFINITIONID !== definition ||
      env.BUILD_SOURCEBRANCH !== "refs/heads/dev/support-v2-w01-20261201" || env.BUILD_REASON !== "Manual" ||
      env.SUPPORT_INTERNAL_DISTRIBUTION !== "true" || !/^[a-f0-9]{40}$/.test(env.BUILD_SOURCEVERSION || "") ||
      !/^\d+$/.test(env.BUILD_BUILDID || "")) throw new Error("Only the exact reviewed manual Azure package lane is allowed.");

}
async function main() {
  const [platform] = process.argv.slice(2);
  if (!["desktop","pwa","android"].includes(platform)) throw new Error("Explicit packaging platform required.");
  assertInternalDistributionCi(process.env,platform);
  const configuration = JSON.parse(await readFile(new URL("../configuration.production.json",import.meta.url)));
  const review = JSON.parse(await readFile(new URL("../internal-distribution.json",import.meta.url)));
  const result = validateInternalDistribution(review,configuration);
  console.log(JSON.stringify({channel:result.channel,platform,origin:result.origin,applicationId:result.applicationId,
    reviewId:result.reviewId,version:result.version,productionDeployed:false}));
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  main().catch(() => { console.error("Support INTERNAL packaging admission failed."); process.exitCode=1; });
