import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
if (!["True", "true"].includes(process.env.TF_BUILD) || process.env.SYSTEM_DEFINITIONID !== "194" ||
    process.env.BUILD_SOURCEBRANCH !== "refs/heads/dev/support-v2-w01-20261201" || process.env.BUILD_REASON !== "Manual")
  throw new Error("Only the manual isolated Azure DEV pipeline may package this candidate.");
const base = resolve(dirname(fileURLToPath(import.meta.url)), ".."), target = process.argv[2];
if (!target) throw new Error("An Azure artifact directory is required.");
const destination = resolve(target), pwa = join(base, "pwa");
const configuration = JSON.parse(await readFile(join(base, "configuration.example.json"), "utf8"));
if (configuration.reviewed !== false || configuration.origin !== "") throw new Error("The artifact configuration must remain disabled.");
await mkdir(destination, { recursive: true });
for (const name of ["manifest.webmanifest", "sw.js", "icon-192.png", "icon-512.png", "unconfigured.html"])
  await copyFile(join(pwa, name), join(destination, name));
await copyFile(join(pwa, "dist/bootstrap.js"), join(destination, "bootstrap.js"));
await copyFile(join(base, "configuration.example.json"), join(destination, "configuration.json"));
process.stdout.write("Packaged disabled PWA manifest, bundled Staff bootstrap, worker, icons and configuration page.\n");
