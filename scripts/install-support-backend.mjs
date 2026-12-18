import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { hostname } from "node:os";
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { verifySupportCandidate } from "./package-support-candidate.mjs";
import { reviewSupportTimerIntegration } from "../server/support-external-devpulse.js";
import { validateClientIntakeRecoveryReceipt } from "./support-v2-migration.mjs";

const plans = new WeakMap();
const hash = value => createHash("sha256").update(value).digest("hex");
const fail = (message, code = "SUPPORT_BACKEND_INSTALL_REVIEW_REQUIRED") => {
  throw Object.assign(new Error(message), { code });
};
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const httpsOrigin = value => {
  try { const u = new URL(value); return u.protocol === "https:" && value === u.origin && !u.username && !u.password; }
  catch { return false; }
};
const inside = (path, root) => path === root || path.startsWith(root + sep);
const quote = value => '"' + String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%") + '"';
function canonical(path, { directory = false, privateMode = false } = {}) {
  if (!isAbsolute(path || "") || /[\u0000-\u001f\u007f]/u.test(path) ||
      resolve(path) !== path || realpathSync(path) !== path)
    fail("An existing canonical absolute deployment path is required.");
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
      privateMode && (stat.mode & 0o077) !== 0)
    fail("Deployment paths must be regular, non-symbolic and private where required.");
  return stat;
}
function readPrivate(path) {
  const stat = canonical(path, { privateMode: true });
  if (stat.size > 65536) fail("The private deployment configuration exceeds its bound.");
  const bytes = readFileSync(path);
  return { bytes, value: JSON.parse(bytes.toString("utf8")), stat };
}
function readUnit(path) {
  if (!existsSync(path)) return null;
  canonical(path);
  const bytes = readFileSync(path);
  if (bytes.length > 65536) fail("Existing service definition exceeds its bound.");
  return bytes;
}
function identityOfConfig(value, artifact, { requireApproval = false } = {}) {
  if (value.version !== 1 || value.environment !== "PRODUCTION" || value.applicationId !== "ai.abit.supportportal" ||
      value.reviewed !== true || value.host?.platform !== "linux" || value.host.hostname !== hostname() ||
      value.sourceRevision !== artifact.sourceCommit || value.artifactDigest !== artifact.contentDigest ||
      !id(value.releaseId) || !id(value.runtimeId) || !httpsOrigin(value.publicOrigin) || value.bindHost !== "127.0.0.1" || !Number.isInteger(value.port) ||
      value.port < 1024 || value.port > 65535 || !Number.isFinite(Date.parse(value.expiresAt)) ||
      Date.parse(value.expiresAt) <= Date.now())
    fail("The exact reviewed Linux host, release source, artifact and runtime configuration must agree.");
  const approval = value.approval;
  const approved = Boolean(approval?.releaseId === value.releaseId && approval.sourceRevision === value.sourceRevision &&
    approval.artifactDigest === value.artifactDigest && approval.hostname === value.host.hostname &&
    approval.publicOrigin === value.publicOrigin && id(approval.approvedBy) &&
    Number.isFinite(Date.parse(approval.approvedAt)) && Date.parse(approval.approvedAt) <= Date.now() &&
    approval.rollbackVerified === true && digest(approval.acceptanceEvidenceSha256) && digest(approval.rollbackEvidenceSha256));
  if (requireApproval && !approved)
    fail("A final approval bound to this release/host and accepted rollback evidence is required.");
  return { approved };
}

/**
 * Read-only preparation for the complete Node backend artifact. This never
 * imports server/index.js, opens application databases, installs a service or
 * edits a website/proxy. An existing frontend-only IIS ZIP is not an input.
 */
export function planSupportBackendInstall({ releaseRoot, configurationPath } = {}) {
  if (process.platform !== "linux") fail("The implemented backend service adapter is Linux/systemd; another verified host requires its own adapter.");
  canonical(releaseRoot, { directory: true });
  const artifact = verifySupportCandidate(releaseRoot);
  const config = readPrivate(configurationPath), value = config.value, deployment = value.deployment;
  const approval = identityOfConfig(value, artifact);
  const timerIntegration = reviewSupportTimerIntegration(value);
  if (!deployment || !/^[A-Za-z_][A-Za-z0-9_.@-]{0,100}$/.test(deployment.serviceUser || "") ||
      !/^[A-Za-z_][A-Za-z0-9_.@-]{0,100}$/.test(deployment.serviceGroup || "") ||
      !/^abit-support-backend(?:-[a-z0-9_-]+)?\.service$/.test(value.host.serviceName || "") ||
      !digest(deployment.nodeSha256) || !digest(deployment.environmentSha256) ||
      typeof deployment.allowNewService !== "boolean" || typeof deployment.enableOnBoot !== "boolean" || !deployment.rollback)
    fail("A reviewed dedicated Support backend service, executable, environment reference and rollback plan are required.");
  const serviceUid = Number(execFileSync("id", ["-u", deployment.serviceUser], { encoding: "utf8", timeout: 3000 }).trim());
  if (!Number.isSafeInteger(serviceUid) || serviceUid === 0 || config.stat.uid !== serviceUid)
    fail("The production configuration must be owned by the exact non-root runtime account.");
  canonical(deployment.nodeExecutable);
  if (hash(readFileSync(deployment.nodeExecutable)) !== deployment.nodeSha256 ||
      !/^v24\./.test(execFileSync(deployment.nodeExecutable, ["--version"], { encoding: "utf8", timeout: 5000 }).trim()))
    fail("The installed Node24 executable differs from its reviewed identity.");
  const envStat = canonical(value.configurationReferences?.environmentFile, { privateMode: true });
  if (envStat.size > 65536) fail("The reviewed service environment exceeds its bound.");
  const envBytes = readFileSync(value.configurationReferences?.environmentFile);
  if (envStat.uid !== serviceUid || hash(envBytes) !== deployment.environmentSha256)
    fail("The exact service-owned environment reference differs from its reviewed identity.");
  const envAllowed = new Set(["ERPNEXT_SUPPORT_URL", "ERPNEXT_SUPPORT_API_KEY", "ERPNEXT_SUPPORT_API_SECRET",
    "ERPNEXT_URL", "ERPNEXT_API_KEY", "ERPNEXT_API_SECRET", "SUPPORT_INTERNAL_CREATE_ENABLED",
    "SUPPORT_ASSIGNMENT_WRITES_ENABLED", "SUPPORT_SESSION_TTL_HOURS", "SESSION_TTL_HOURS"]);
  const envSeen = new Set();
  for (const raw of envBytes.toString("utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const pair = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!pair || !envAllowed.has(pair[1]) || envSeen.has(pair[1]))
      fail("The production environment contains duplicate, indirect or unsupported overrides; use reviewed configuration references.");
    envSeen.add(pair[1]);
  }
  const stateStat = canonical(value.stateRoot, { directory: true, privateMode: true });
  const ledgerStat = timerIntegration.ownsTimerWriter
    ? canonical(deployment.ledgerRoot, { directory: true, privateMode: true }) : null;
  if (stateStat.uid !== serviceUid || ledgerStat && (ledgerStat.uid !== serviceUid || inside(deployment.ledgerRoot, releaseRoot)) ||
      inside(value.stateRoot, releaseRoot) || inside(configurationPath, releaseRoot) ||
      inside(value.configurationReferences?.environmentFile, releaseRoot))
    fail("Private state, ledger and configuration must belong to the service account outside the immutable artifact.");
  canonical(deployment.evidenceDirectory, { directory: true, privateMode: true });
  const serviceDirectory = "/etc/systemd/system";
  canonical(serviceDirectory, { directory: true });
  const servicePath = join(serviceDirectory, value.host.serviceName), previous = readUnit(servicePath);
  if (previous ? hash(previous) !== deployment.expectedCurrentUnitSha256 :
      !deployment.allowNewService || deployment.expectedCurrentUnitSha256 !== null)
    fail("The current service definition differs from the reviewed replacement/new-service decision.");
  const bridge = deployment.bridge;
  if (bridge?.reviewed !== true || !digest(bridge.currentRoutingEvidenceSha256) ||
      bridge.publicOrigin !== value.publicOrigin || bridge.upstream !== "http://127.0.0.1:" + value.port ||
      bridge.frontendArtifactDigest !== artifact.contentDigest || bridge.apiPathPrefix !== "/api/" ||
      bridge.forwardedHost !== new URL(value.publicOrigin).host || bridge.forwardedProto !== "https" ||
      bridge.applicationMode !== "OWNER_MANAGED_EXISTING_ROUTE" || bridge.clientBaselineAccepted !== true)
    fail("The existing frontend/API bridge must have its exact reviewed routing, matching frontend and Client baseline.");
  const rollback = deployment.rollback;
  if (!digest(rollback.evidenceSha256) || value.approval?.rollbackEvidenceSha256 && rollback.evidenceSha256 !== value.approval.rollbackEvidenceSha256 ||
      rollback.restoreBusinessData !== false || rollback.nativeReconciliationRequired !== true ||
      !["RESTORE_PRIOR_UNIT_STOPPED", "REMOVE_NEW_UNIT_STOPPED"].includes(rollback.action) ||
      (previous ? rollback.action !== "RESTORE_PRIOR_UNIT_STOPPED" : rollback.action !== "REMOVE_NEW_UNIT_STOPPED"))
    fail("Rollback must preserve data and native outcomes, and leave writer restart gated on reconciliation.");
  const clientIntakeSchemaRecovery = validateClientIntakeRecoveryReceipt({
    receipt: rollback.clientIntakeSchemaCompatibility,
    candidate: { sourceRevision: artifact.sourceCommit, buildId: artifact.buildId, artifactDigest: artifact.contentDigest },
  });
  const service = [
    "[Unit]", "Description=ABiT Support backend " + value.releaseId,
    "After=network-online.target", "Wants=network-online.target", "StartLimitIntervalSec=60", "StartLimitBurst=3", "",
    "[Service]", "Type=simple", "User=" + deployment.serviceUser, "Group=" + deployment.serviceGroup,
    // WorkingDirectory and EnvironmentFile are scalar paths: surrounding quotes
    // are literal path bytes. Escape specifiers; retain quoting on list values.
    "WorkingDirectory=" + releaseRoot.replace(/%/g, "%%"),
    "EnvironmentFile=" + value.configurationReferences.environmentFile.replace(/%/g, "%%"),
    "Environment=" + quote("NODE_ENV=production"),
    "Environment=" + quote("SUPPORT_PRODUCTION_RUNTIME_CONFIG_FILE=" + configurationPath),
    "ExecStart=" + quote(deployment.nodeExecutable) + " " + quote(join(releaseRoot, "server/index.js")),
    "Restart=on-failure", "RestartSec=5", "UMask=0077", "NoNewPrivileges=true", "PrivateTmp=true",
    "ProtectSystem=strict", "ReadWritePaths=" + quote(value.stateRoot) +
      (timerIntegration.ownsTimerWriter ? " " + quote(deployment.ledgerRoot) : ""),
    // A blocked native outcome must retain its owner until an operator resolves it.
    "TimeoutStopSec=infinity", "KillSignal=SIGTERM", "",
    "[Install]", "WantedBy=multi-user.target", "",
  ].join("\n");
  const plan = Object.freeze({
    version: 1, action: "REVIEW_ONLY", releaseId: value.releaseId, sourceRevision: artifact.sourceCommit,
    artifactDigest: artifact.contentDigest, buildId: String(artifact.buildId), hostname: value.host.hostname,
    serviceName: value.host.serviceName, servicePath, serviceSha256: hash(service), service,
    bridge: Object.freeze({ ...bridge }), approvalRequired: true, approvalReady: approval.approved,
    productionDeployed: false, nativeAcceptance: "pending",
    timerMode: timerIntegration.mode, ownsTimerWriter: timerIntegration.ownsTimerWriter,
    rollback: Object.freeze({ ...rollback }), clientIntakeSchemaRecovery,
  });
  plans.set(plan, { releaseRoot, configurationPath, configSha256: hash(config.bytes), artifact, previous,
    service, value, deployment });
  return plan;
}

/**
 * Apply only a locally prepared plan and an explicit exact release approval.
 * Called by the eventual approved Azure release/operator, never by source build.
 * This installs the backend service; existing DNS/frontend/proxy routes are
 * owner-managed and are never overwritten by this installer.
 */
export async function applySupportBackendInstall(plan, { approvedReleaseId } = {}) {
  const privatePlan = plans.get(plan);
  if (!privatePlan || approvedReleaseId !== plan.releaseId || process.getuid?.() !== 0)
    fail("Activation requires this process's verified plan, exact release approval and the authorized service administrator.");
  const { releaseRoot, configurationPath, configSha256, previous, service, value, deployment } = privatePlan;
  const config = readPrivate(configurationPath);
  const artifact = verifySupportCandidate(releaseRoot);
  identityOfConfig(config.value, artifact, { requireApproval: true });
  if (hash(config.bytes) !== configSha256 || artifact.contentDigest !== plan.artifactDigest ||
      (readUnit(plan.servicePath)?.toString("base64") ?? null) !== (previous?.toString("base64") ?? null))
    fail("The release, configuration or service changed after planning.");
  const clientIntakeSchemaRecovery = validateClientIntakeRecoveryReceipt({
    receipt: config.value.deployment?.rollback?.clientIntakeSchemaCompatibility,
    candidate: { sourceRevision: artifact.sourceCommit, buildId: artifact.buildId, artifactDigest: artifact.contentDigest },
  });
  const lockPath = join(deployment.evidenceDirectory, ".support-install-" + plan.serviceName + ".lock");
  const nonce = randomUUID(), lockBytes = JSON.stringify({ pid: process.pid, nonce, releaseId: plan.releaseId });
  writeFileSync(lockPath, lockBytes, { flag: "wx", mode: 0o600 });
  const receiptPath = join(deployment.evidenceDirectory, "support-install-" + nonce + ".json");
  const backupPath = previous ? join(deployment.evidenceDirectory, "support-unit-" + nonce + ".previous") : null;
  let preflightComplete = false;
  const receipt = { version: 1, releaseId: plan.releaseId, sourceRevision: plan.sourceRevision,
    artifactDigest: plan.artifactDigest, hostname: plan.hostname, serviceName: plan.serviceName,
    configurationSha256: configSha256, previousUnitSha256: previous ? hash(previous) : null,
    newUnitSha256: plan.serviceSha256, previousUnitEnabled: null, enableOnBoot: deployment.enableOnBoot,
    clientIntakeSchemaRecovery, backupPath, startedAt: new Date().toISOString(),
    stage: "PREPARED", productionVerified: false, businessDataRestored: false, nativeReconciliationRequired: true };
  const persist = () => {
    const temp = receiptPath + ".next";
    writeFileSync(temp, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, receiptPath);
  };
  const systemctl = args => execFileSync("systemctl", args, { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
  try {
    receipt.previousUnitEnabled = execFileSync("systemctl", ["show", "--property=UnitFileState", "--value", plan.serviceName],
      { encoding: "utf8", timeout: 3000 }).trim();
    preflightComplete = true;
    if (previous) writeFileSync(backupPath, previous, { flag: "wx", mode: 0o600 });
    persist();
    if (previous) systemctl(["stop", plan.serviceName]);
    const active = systemctl(["show", "--property=ActiveState", "--value", plan.serviceName]).trim();
    if (!["inactive", "failed", ""].includes(active)) fail("The prior backend has not quiesced; state and ownership must be preserved.");
    if ((readUnit(plan.servicePath)?.toString("base64") ?? null) !== (previous?.toString("base64") ?? null))
      fail("The service changed during quiescence.");
    const tempUnit = plan.servicePath + ".support-" + nonce;
    writeFileSync(tempUnit, service, { flag: "wx", mode: 0o644 });
    renameSync(tempUnit, plan.servicePath);
    receipt.stage = "UNIT_INSTALLED";
    persist();
    systemctl(["daemon-reload"]);
    systemctl(["start", plan.serviceName]);
    receipt.stage = "STARTED_UNVERIFIED";
    persist();
    const healthDeadline = Date.now() + 30000;
    let exactHealth = false;
    while (Date.now() < healthDeadline && !exactHealth) {
      try {
        const response = await fetch("http://127.0.0.1:" + value.port + "/api/health", {
          redirect: "error", signal: AbortSignal.timeout(3000) });
        const text = await response.text();
        const health = text.length <= 32768 ? JSON.parse(text) : null;
        exactHealth = response.ok && health?.ok === true && health.runtime?.environment === "PRODUCTION" &&
          health.runtime.releaseId === plan.releaseId && health.runtime.sourceRevision === plan.sourceRevision &&
          String(health.runtime.buildId) === plan.buildId;
      } catch { /* Read-only startup probe may be retried; no native operation is replayed. */ }
      if (!exactHealth) await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!exactHealth || systemctl(["show", "--property=ActiveState", "--value", plan.serviceName]).trim() !== "active")
      fail("The started process did not prove the exact approved backend release.", "SUPPORT_BACKEND_HEALTH_UNVERIFIED");
    if (deployment.enableOnBoot) systemctl(["enable", plan.serviceName]);
    receipt.stage = "BACKEND_IDENTITY_VERIFIED";
    receipt.backendIdentityVerifiedAt = new Date().toISOString();
    // Public route, authenticated Client/native workflows and observation remain
    // separate release evidence. A successful backend start cannot mark them done.
    receipt.publicRouteAccepted = false;
    receipt.nativeWorkflowAccepted = false;
    persist();
    return Object.freeze({ ...receipt, receiptPath, activationPerformed: true });
  } catch (error) {
    receipt.stage = preflightComplete ? "OPERATOR_RECONCILIATION_REQUIRED" : "PREFLIGHT_FAILED";
    receipt.nativeReconciliationRequired = preflightComplete;
    receipt.errorCode = error.code || (preflightComplete ? "SUPPORT_BACKEND_ACTIVATION_FAILED" : "SUPPORT_BACKEND_PREFLIGHT_FAILED");
    receipt.finishedAt = new Date().toISOString();
    persist();
    // Never restore database files, restart the old writer or replay native saves
    // from an ambiguous installation result. The receipt and exact old unit remain.
    throw Object.assign(new Error((preflightComplete ? "Backend activation requires reviewed recovery" :
      "Backend preflight failed before activation") + "; preserved receipt: " + receiptPath),
      { code: receipt.errorCode, receiptPath });
  } finally {
    if (existsSync(lockPath) && readFileSync(lockPath, "utf8") === lockBytes) unlinkSync(lockPath);
  }
}

export function restoreSupportBackendUnit({ receiptPath, approvedReleaseId, reconciliationPath } = {}) {
  if (process.platform !== "linux" || process.getuid?.() !== 0)
    fail("Service recovery requires the authorized Linux administrator.");
  const receipt = readPrivate(receiptPath).value, reconciliation = readPrivate(reconciliationPath).value;
  if (receipt.releaseId !== approvedReleaseId || receipt.hostname !== hostname() ||
      !/^abit-support-backend(?:-[a-z0-9_-]+)?\.service$/.test(receipt.serviceName || "") ||
      reconciliation.verified !== true || reconciliation.releaseId !== receipt.releaseId ||
      reconciliation.hostname !== hostname() || reconciliation.nativeUnknownOutcomes !== 0 ||
      reconciliation.runningTimers !== 0 || !reconciliation.reviewedBy ||
      Date.parse(reconciliation.reviewedAt) < Date.parse(receipt.startedAt) ||
      !Number.isFinite(Date.parse(reconciliation.reviewedAt)) ||
      Date.parse(reconciliation.reviewedAt) > Date.now() ||
      !digest(reconciliation.evidenceSha256))
    fail("Recovery requires current exact native/active-work reconciliation, not just a prior deployment approval.");
  const servicePath = join("/etc/systemd/system", receipt.serviceName);
  const current = readUnit(servicePath);
  if (!current || hash(current) !== receipt.newUnitSha256)
    fail("The current service changed; recovery will not overwrite it.");
  const command = args => execFileSync("systemctl", args, { encoding: "utf8", timeout: 30000 });
  const stoppedIdentity = () => ({
    active: command(["show", "--property=ActiveState", "--value", receipt.serviceName]).trim(),
    inactiveSince: command(["show", "--property=InactiveEnterTimestampMonotonic", "--value", receipt.serviceName]).trim(),
    bootId: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
  });
  const stopped = stoppedIdentity();
  if (!["inactive", "failed"].includes(stopped.active) ||
      !/^[1-9][0-9]*$/.test(stopped.inactiveSince) ||
      reconciliation.serviceStopped !== true || reconciliation.serviceName !== receipt.serviceName ||
      reconciliation.serviceInactiveEnterTimestampMonotonic !== stopped.inactiveSince ||
      reconciliation.bootId !== stopped.bootId)
    fail("Stop the current writer, then reconcile native outcomes for its exact stopped service/boot before restoring the unit.");
  if (JSON.stringify(stoppedIdentity()) !== JSON.stringify(stopped))
    fail("The service state changed after reconciliation; recovery must be reviewed again.");
  if (receipt.enableOnBoot && !["enabled", "enabled-runtime"].includes(receipt.previousUnitEnabled))
    command(["disable", receipt.serviceName]);
  if (receipt.previousUnitSha256) {
    const previous = readUnit(receipt.backupPath);
    if (!previous || hash(previous) !== receipt.previousUnitSha256)
      fail("The retained prior service definition does not match its recovery evidence.");
    const temp = servicePath + ".restore-" + randomUUID();
    writeFileSync(temp, previous, { flag: "wx", mode: 0o644 });
    renameSync(temp, servicePath);
  } else {
    if (hash(readUnit(servicePath)) !== receipt.newUnitSha256) fail("The service changed during recovery.");
    unlinkSync(servicePath);
  }
  command(["daemon-reload"]);
  return { restoredDefinition: true, serviceName: receipt.serviceName, serviceStarted: false,
    businessDataRestored: false, nativeWrites: 0, reviewedRestartRequired: true,
    requiredSchemaVersion: 2, priorRestartAllowed: false };
}

async function cli() {
  const args = process.argv.slice(2), action = args.shift() || "plan", flags = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!["--release", "--config", "--approve-release", "--receipt", "--reconciliation"].includes(args[i]) ||
        !args[i + 1] || flags[args[i]]) fail("Use plan|activate --release DIRECTORY --config PRIVATE_JSON, or restore-unit --receipt PRIVATE_RECEIPT --reconciliation PRIVATE_JSON --approve-release ID.");
    flags[args[i]] = args[i + 1];
  }
  if (action === "restore-unit") {
    console.log(JSON.stringify(restoreSupportBackendUnit({ receiptPath: flags["--receipt"],
      reconciliationPath: flags["--reconciliation"], approvedReleaseId: flags["--approve-release"] }), null, 2));
    return;
  }
  if (!["plan", "activate"].includes(action)) fail("The deployment action is not supported.");
  const plan = planSupportBackendInstall({ releaseRoot: flags["--release"], configurationPath: flags["--config"] });
  console.log(JSON.stringify(action === "plan" ? plan :
    await applySupportBackendInstall(plan, { approvedReleaseId: flags["--approve-release"] }), null, 2));
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  cli().catch(error => { console.error(error.message); process.exitCode = 1; });
