import { readFile } from "node:fs/promises";
if (!["True", "true"].includes(process.env.TF_BUILD) ||
    process.env.SYSTEM_DEFINITIONID !== "194" ||
    process.env.BUILD_SOURCEBRANCH !== "refs/heads/dev/support-v2-w01-20261201" ||
    process.env.BUILD_REASON !== "Manual")
  throw new Error("Only manual Azure Support DEV definition 194 on its isolated branch may package candidates.");
for (const relative of ["configuration.example.json", "desktop/configuration.json",
  "android/app/src/main/assets/configuration.json", "ios/SupportPortalDev/configuration.json"]) {
  const configuration = JSON.parse(await readFile(new URL("../" + relative, import.meta.url), "utf8"));
  if (configuration.reviewed !== false || configuration.origin !== "" || configuration.environment !== "DEV" ||
      configuration.applicationId !== "ai.abit.supportportal.dev" ||
      !Array.isArray(configuration.externalOrigins) || configuration.externalOrigins.length)
    throw new Error("Artifact-only builds must retain disabled DEV configuration with no destination.");
}
process.stdout.write("Verified isolated artifact-only Azure build; runtime remains disabled.\n");
