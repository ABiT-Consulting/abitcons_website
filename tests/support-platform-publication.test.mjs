import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const helper = fileURLToPath(new URL("../scripts/publish-support-platforms-11003.py", import.meta.url));
const fixture = fileURLToPath(new URL("./support-platform-publication-fixtures.py", import.meta.url));
const cases = [
  ["pins", "pins exact source, artifact IDs and twelve publication files"],
  ["ci", "requires the exact successful build, four jobs and authenticated download proof"],
  ["archive_inventory", "admits only known smoke evidence and rejects unsafe or extra archive members"],
  ["archive_receipt", "rejects changed archive identity before opening inputs"],
  ["configuration", "requires the production identity and sole official ERP external origin"],
  ["exact_assets", "refuses mixed versions, sources, hashes and smoke-file publication"],
  ["native_smoke", "binds native-engine proof to exact bytes, isolated startup and denied downloads"],
  ["multidex", "inspects bounded DEX members and rejects unsafe APK inventories"],
  ["approval", "requires separate exact approval and forbids runtime activation or native writes"],
  ["approval_time", "rejects expired, future, overlong and timezone-free approval windows"],
  ["receipt_binding", "requires the immutable receipt and preserves pending device acceptance"],
  ["json", "rejects ambiguous duplicate JSON keys and nonfinite evidence"],
  ["file_custody", "rejects symlinks, hardlinks, oversized evidence and mutable sealed inputs"],
  ["exclusive", "writes exclusively without replacing existing files or following symlinks"],
  ["nonroot", "rejects non-root apply before reading inputs or writing assets"],
  ["read_modes", "inspection and approval preparation remain write-free and unapproved"],
];
for (const [scenario, title] of cases) {
  test("11003 native publication: " + title, { timeout: 20000 }, async () => {
    const result = await exec("python3", ["-B", fixture, helper, scenario], {
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    assert.deepEqual(JSON.parse(result.stdout.trim()), {
      case: scenario, passed: true, nativeWrites: 0, servicesChanged: false,
    });
  });
}

