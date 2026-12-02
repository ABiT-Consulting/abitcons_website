import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { createExistingSupportRelay } from "./support-report-intents.js";

// References the existing central relay credential; never copies it or changes permissions.
const TOKEN_REFERENCE = "/srv/abit-dev-linux/relay-runtime/secrets/relay.token";
export function configuredSupportRelayFactory(path = process.env.SUPPORT_RELAY_CONFIG_FILE || "", checks = {}) {
  if (!path) return null;
  const expectedEnvironment = checks.expectedEnvironment ?? "DEV";
  if (!["DEV", "PRODUCTION"].includes(expectedEnvironment)) return null;
  const readConfig = checks.readConfig || (file => {
    if (!isAbsolute(file)) throw new Error("Private absolute reference required.");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) || stat.size > 65536) throw new Error("Private regular reference required.");
    return JSON.parse(readFileSync(file, "utf8"));
  });
  return ({ erpSite }) => {
    try {
      const value = readConfig(path);
      if (value.version !== 1 || value.environment !== expectedEnvironment || value.reviewed !== true ||
          value.erpSite !== erpSite || value.namespace !== "abit:support" ||
          value.relayUrl !== "http://127.0.0.1:8810/chatgpt-relay" || value.tokenReference !== TOKEN_REFERENCE ||
          typeof value.reviewId !== "string" || !value.reviewId.trim() ||
          !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= (checks.now || Date.now)()) return null;
      const relay = createExistingSupportRelay({ erpSite, projectId: value.projectId, relayUrl: value.relayUrl,
        readToken: checks.readToken || (() => readFileSync(TOKEN_REFERENCE, "utf8").trim()),
        ...(checks.fetchImpl ? { fetchImpl: checks.fetchImpl } : {}) });
      return Object.freeze({ ...relay, available: true, async plan(scope, input) {
        const fresh = readConfig(path);
        if (JSON.stringify(fresh) !== JSON.stringify(value) || Date.parse(fresh.expiresAt) <= (checks.now || Date.now)()) {
          throw Object.assign(new Error("Support relay configuration changed; manual controls remain available."), { status: 503 });
        }
        return relay.plan(scope, input);
      } });
    } catch { return null; }
  };
}
