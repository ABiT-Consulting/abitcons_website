import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
const directory = dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  root: directory, publicDir: false, base: "/support-dev/",
  build: { outDir: resolve(directory, "dist"), emptyOutDir: true, sourcemap: false,
    lib: { entry: resolve(directory, "bootstrap.mjs"), formats: ["es"], fileName: () => "bootstrap.js" } },
});
