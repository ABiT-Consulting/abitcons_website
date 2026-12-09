import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSupportPlatformConfiguration } from "../server/support-platform-config.js";
import { createSupportPlatformService } from "../server/support-platforms.js";

test("candidate install configuration is disabled unless an owner-only reviewed DEV document is valid", t => {
  const dir = mkdtempSync(join(tmpdir(), "support-platform-config-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "reviewed.json");
  const value = { schemaVersion: 1, reviewed: true, environment: "DEV", applicationId: "ai.abit.supportportal.dev",
    origin: "https://support-dev.fixture.test", startPath: "/#support-portal", externalOrigins: [] };
  assert.equal(readSupportPlatformConfiguration(""), null);
  assert.equal(readSupportPlatformConfiguration("relative.json"), null);
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  const configured = readSupportPlatformConfiguration(path);
  assert.equal(configured.origin, value.origin);
  assert.equal("startUrl" in configured, false);
  assert.doesNotThrow(() => createSupportPlatformService({ rootDir: dir, erpSite: "https://erp.fixture.test",
    configuration: configured, authorizeStaff: async () => ({}) }));
  chmodSync(path, 0o640); assert.equal(readSupportPlatformConfiguration(path), null); chmodSync(path, 0o600);
  const link = join(dir, "link.json"); symlinkSync(path, link); assert.equal(readSupportPlatformConfiguration(link), null);
  for (const bad of [{ ...value, origin: "https://support.abit.ai" }, { ...value, reviewed: false },
    { ...value, environment: "PROD" }, { ...value, apiToken: "synthetic-forbidden" }]) {
    writeFileSync(path, JSON.stringify(bad)); assert.equal(readSupportPlatformConfiguration(path), null);
  }
  writeFileSync(path, "{"); assert.equal(readSupportPlatformConfiguration(path), null);
});
