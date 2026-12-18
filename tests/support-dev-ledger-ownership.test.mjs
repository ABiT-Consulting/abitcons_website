import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync,
  symlinkSync, linkSync, renameSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { acquireIsolatedDevLedger, verifiedSupportWriterOwnership } from "../server/support-dev-ledger-ownership.js";
import { configuredDevPulseFactory } from "../server/support-devpulse-config.js";
import { TimeSessionStore } from "../server/vendor/devpulse/time-session-store.mjs";

const SITE = "https://isolated-dev.fixture.test", USER = "engineer@fixture.test", COMPANY = "Fixture Company";
const NOW = Date.UTC(2026, 11, 2, 12), REVISION = "1".repeat(40);
const CTX = { erpSite: SITE, erpUser: USER };
const moduleUrl = new URL("../server/support-dev-ledger-ownership.js", import.meta.url).href;
const storeUrl = new URL("../server/vendor/devpulse/time-session-store.mjs", import.meta.url).href;
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "support-isolated-ledger-"));
  const storageRoot = join(root, "owned-ledger");
  mkdirSync(storageRoot, { mode: 0o700 });
  const config = { version: 1, environment: "DEV", ownershipMode: "ISOLATED_DEV", erpSite: SITE,
    ledgerId: "fixture-ledger", writerId: "fixture-writer", ledgerPath: join(storageRoot, "timelog.sqlite"),
    approvedDevProjectIds: ["PROJECT-DEV"], approvedDevUserIds: [USER], approvedDevCompanyIds: [COMPANY],
    nativeTimeSchema: { timeZone: "Asia/Dubai", hoursPrecision: 3, revision: "fixture-native-schema" },
    isolatedDev: { version: 1, reviewed: true, reviewId: "fixture-review", reviewedBy: "fixture-owner",
      expiresAt: "2099-01-01T00:00:00Z", storageRoot, applicationId: "fixture-app",
      runtimeId: "fixture-runtime", sourceRevision: REVISION, createIfMissing: true } };
  const runtimeIdentity = { environment: "DEV", applicationId: "fixture-app", runtimeId: "fixture-runtime", sourceRevision: REVISION };
  const configPath = join(root, "config.json"), handles = [];
  const writeConfig = () => writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  writeConfig();
  const acquire = options => {
    const lease = acquireIsolatedDevLedger({ config, runtimeIdentity, now: () => NOW, ...options });
    handles.push(lease);
    return lease;
  };
  const attach = lease => {
    const store = new TimeSessionStore(lease.ledgerPath, { now: () => NOW });
    handles.push({ close: () => { if (store.db.isOpen) store.db.close(); } });
    lease.attach(store);
    return store;
  };
  t.after(() => {
    for (const handle of handles.reverse()) handle.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, config, runtimeIdentity, configPath, storageRoot, writeConfig, acquire, attach, handles };
}
const providersFor = (config, state = {}) => ({
  validate: async (scope, values) => ({ verified: true, erpSite: SITE, erpUser: scope.erpUser,
    approved: true, taskId: values.taskId, projectId: values.projectId, company: state.company || COMPANY,
    taskStatus: "Working", assignment: { name: "TODO-DEV", reference_type: "Task",
      reference_name: values.taskId, allocated_to: scope.erpUser, status: "Open" },
    employee: { name: "EMP-DEV", user_id: scope.erpUser, company: state.company || COMPANY },
    application: { applicationId: values.applicationId, name: "Fixture application", category: "WEB" } }),
  listActivities: async () => ({ complete: true, activities: [{ name: "Development" }] }),
  readNativeTimeSchema: async () => ({ verified: true, reviewed: true, erpSite: SITE, ...config.nativeTimeSchema }),
  createTimesheet: async () => { throw new Error("These initialization tests must never dispatch native time."); },
  readTimesheet: async () => { throw new Error("These initialization tests must never read native business data."); },
});
const startInput = { ...CTX, requestId: "dev-init-request-001", taskId: "TASK-DEV", projectId: "PROJECT-DEV",
  applicationId: "APP-DEV", activity: "Development", description: "Synthetic initialization evidence" };

test("isolated DEV creates private provenance and reuses the actual DevPulse store without a handoff receipt", t => {
  const f = fixture(t), lease = f.acquire(), store = f.attach(lease), proof = lease.assertWriter(CTX);
  assert.equal(proof.previousWriterFenced, false);
  assert.equal(proof.ownershipMode, "ISOLATED_DEV");
  assert.equal(verifiedSupportWriterOwnership(proof), true);
  assert.equal(lease.identity.nativeAcceptance, false);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS total FROM sessions").get().total, 0);
  assert.equal(store.db.prepare("SELECT source_revision FROM support_isolated_dev_starts").get().source_revision, REVISION);
  assert.throws(() => store.db.exec("UPDATE support_isolated_dev_ledger SET scope_sha256='forged'"), /immutable/);
  assert.throws(() => store.db.exec("DELETE FROM support_isolated_dev_starts"), /immutable/);
  assert.throws(() => lease.assertWriter({ ...CTX, erpUser: "other@fixture.test" }), { code: "ISOLATED_DEV_ACTOR_OUTSIDE_SCOPE" });
  assert.throws(() => lease.assertWriter({ ...CTX, erpSite: "https://other.fixture.test" }), { code: "ISOLATED_DEV_ACTOR_OUTSIDE_SCOPE" });
});
test("isolated proof cannot be forged, serialized or reused after its real owner closes", t => {
  const f = fixture(t), lease = f.acquire(), store = f.attach(lease), proof = lease.assertWriter(CTX);
  assert.equal(verifiedSupportWriterOwnership(JSON.parse(JSON.stringify(proof))), false);
  assert.equal(verifiedSupportWriterOwnership({ ...proof, previousWriterFenced: true }), false);
  assert.equal(verifiedSupportWriterOwnership({ verified: true, exclusive: true, previousWriterFenced: true,
    ownershipMode: "UNKNOWN" }), false);
  assert.equal(verifiedSupportWriterOwnership({ verified: true, exclusive: true, previousWriterFenced: true }), true);
  store.db.close(); lease.close();
  assert.equal(verifiedSupportWriterOwnership(proof), false);
});
test("missing review, source, native record scope or initialization permission creates no ledger", t => {
  const f = fixture(t), original = structuredClone(f.config);
  const invalid = [
    v => { v.environment = "PRODUCTION"; },
    v => { v.isolatedDev.reviewed = false; },
    v => { v.isolatedDev.sourceRevision = "2".repeat(40); },
    v => { v.isolatedDev.expiresAt = "2025-01-01T00:00:00Z"; },
    v => { v.approvedDevUserIds = []; },
    v => { v.approvedDevCompanyIds = []; },
    v => { v.approvedDevProjectIds.push("PROJECT-DEV"); },
    v => { v.isolatedDev.createIfMissing = false; },
  ];
  for (const mutate of invalid) {
    const config = structuredClone(original); mutate(config);
    assert.throws(() => f.acquire({ config }), { status: 503 });
    assert.deepEqual(readdirSync(f.storageRoot), []);
  }
});
test("an existing arbitrary database is preserved and can never be adopted by isolated initialization", t => {
  const f = fixture(t), db = new DatabaseSync(f.config.ledgerPath);
  db.exec("CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES('preserve')");
  db.close(); chmodSync(f.config.ledgerPath, 0o600);
  const before = readFileSync(f.config.ledgerPath);
  assert.throws(() => f.acquire(), { code: "ISOLATED_DEV_EXISTING_LEDGER" });
  assert.deepEqual(readFileSync(f.config.ledgerPath), before);
  assert.equal(existsSync(join(f.storageRoot, ".support-dev-owner.sqlite")), false);
});
test("private directory, source path, symbolic links and unrelated files are enforced before initialization", t => {
  const f = fixture(t);
  chmodSync(f.storageRoot, 0o755);
  assert.throws(() => f.acquire(), { code: "ISOLATED_DEV_PATH_UNSAFE" });
  chmodSync(f.storageRoot, 0o700);
  writeFileSync(join(f.storageRoot, "unrelated.txt"), "preserve", { mode: 0o600 });
  assert.throws(() => f.acquire(), { code: "ISOLATED_DEV_DIRECTORY_CHANGED" });
  rmSync(join(f.storageRoot, "unrelated.txt"));
  const target = join(f.root, "unrelated.sqlite");
  writeFileSync(target, "preserve", { mode: 0o600 });
  symlinkSync(target, f.config.ledgerPath + "-wal");
  assert.throws(() => f.acquire(), { code: "ISOLATED_DEV_PATH_UNSAFE" });
  assert.equal(readFileSync(target, "utf8"), "preserve");
});
test("a second owner is rejected in-process while the first remains usable", t => {
  const f = fixture(t), lease = f.acquire(), store = f.attach(lease);
  assert.throws(() => f.acquire(), { code: "ISOLATED_DEV_WRITER_BUSY" });
  assert.equal(verifiedSupportWriterOwnership(lease.assertWriter(CTX)), true);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS total FROM sessions").get().total, 0);
});
test("a real competing child process cannot acquire an active isolated DEV ledger", t => {
  const f = fixture(t), lease = f.acquire(); f.attach(lease);
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import {readFileSync} from 'node:fs';
    import {acquireIsolatedDevLedger} from ${JSON.stringify(moduleUrl)};
    const input=JSON.parse(readFileSync(0,'utf8'));
    try { const lease=acquireIsolatedDevLedger({...input,now:()=>${NOW}}); lease.close(); process.stdout.write('unexpected-owner'); }
    catch(error) { process.stdout.write(error.code || error.message); }
  `], { input: JSON.stringify({ config: f.config, runtimeIdentity: f.runtimeIdentity }), encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "ISOLATED_DEV_WRITER_BUSY");
  assert.equal(verifiedSupportWriterOwnership(lease.assertWriter(CTX)), true);
});
test("clean close and restart preserve DevPulse sessions and exact immutable scope", t => {
  const f = fixture(t), first = f.acquire(), initialStore = f.attach(first);
  const session = initialStore.start({ user: USER, project: "PROJECT-DEV", task: "TASK-DEV",
    activity: "Development", description: "Persist this synthetic DEV session" });
  const id = initialStore.actives(USER)[0].id;
  assert.ok(session);
  initialStore.db.close(); first.close();
  const second = f.acquire(), reopenedStore = f.attach(second);
  assert.equal(reopenedStore.get(id, USER).task, "TASK-DEV");
  assert.equal(reopenedStore.db.prepare("SELECT COUNT(*) AS total FROM support_isolated_dev_starts").get().total, 2);
  assert.equal(second.identity.provenanceId, first.identity.provenanceId);
  reopenedStore.db.close(); second.close();
  const foreign = structuredClone(f.config); foreign.approvedDevProjectIds = ["FOREIGN-PROJECT"];
  assert.throws(() => f.acquire({ config: foreign }), { code: "ISOLATED_DEV_SCOPE_CHANGED" });
});
test("a real killed owner releases the OS lock without dummy services or deleting saved sessions", async t => {
  const f = fixture(t);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import {readFileSync} from 'node:fs';
    import {acquireIsolatedDevLedger} from ${JSON.stringify(moduleUrl)};
    import {TimeSessionStore} from ${JSON.stringify(storeUrl)};
    const input=JSON.parse(process.env.ISOLATED_DEV_FIXTURE);
    const lease=acquireIsolatedDevLedger({...input,now:()=>${NOW}});
    const store=new TimeSessionStore(lease.ledgerPath,{now:()=>${NOW}});
    lease.attach(store);
    store.start({user:${JSON.stringify(USER)},project:'PROJECT-DEV',task:'TASK-CRASH',activity:'Development'});
    process.stdout.write(JSON.stringify({ready:true,id:store.actives(${JSON.stringify(USER)})[0].id})+'\\n');
    process.stdin.resume();
  `], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env,
    ISOLATED_DEV_FIXTURE: JSON.stringify({ config: f.config, runtimeIdentity: f.runtimeIdentity }) } });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  let readyBuffer = "", errors = "";
  child.stderr.setEncoding("utf8"); child.stderr.on("data", value => { errors += value; });
  const ready = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("DEV child lock startup timed out: " + errors)); }, 10000);
    child.once("error", error => { clearTimeout(timeout); reject(error); });
    child.once("exit", code => { if (!readyBuffer.includes("\n")) { clearTimeout(timeout); reject(new Error("DEV child exited " + code + ": " + errors)); } });
    child.stdout.setEncoding("utf8"); child.stdout.on("data", value => {
      readyBuffer += value;
      if (readyBuffer.includes("\n")) { clearTimeout(timeout); resolve(JSON.parse(readyBuffer.split("\n")[0])); }
    });
  });
  assert.equal(ready.ready, true);
  assert.throws(() => f.acquire(), { code: "ISOLATED_DEV_WRITER_BUSY" });
  const exited = once(child, "exit"); child.kill("SIGKILL"); await exited;
  const recovered = f.acquire(), store = f.attach(recovered);
  assert.equal(store.get(ready.id, USER).task, "TASK-CRASH");
  assert.equal(verifiedSupportWriterOwnership(recovered.assertWriter(CTX)), true);
});
test("interrupted initialization resumes only from matching staged provenance", t => {
  const f = fixture(t), first = f.acquire();
  first.close(); // Provenance exists before the vendor store's first migration.
  const stage = f.config.ledgerPath + ".initializing";
  renameSync(f.config.ledgerPath, stage);
  const resumed = f.acquire(), store = f.attach(resumed);
  assert.equal(existsSync(stage), false);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS total FROM sessions").get().total, 0);
});
test("interrupted two-link publication recovers the exact same file without replacing data", t => {
  const f = fixture(t), first = f.acquire(); first.close();
  linkSync(f.config.ledgerPath, f.config.ledgerPath + ".initializing");
  const recovered = f.acquire(); f.attach(recovered);
  assert.equal(existsSync(f.config.ledgerPath + ".initializing"), false);
  assert.equal(recovered.identity.provenanceId, first.identity.provenanceId);
});
test("unproven interrupted files remain preserved for explicit owner review", t => {
  const f = fixture(t), owner = join(f.storageRoot, ".support-dev-owner.sqlite");
  writeFileSync(owner, "", { mode: 0o600 });
  assert.throws(() => f.acquire());
  assert.equal(existsSync(f.config.ledgerPath), false);
  assert.equal(readFileSync(owner).length, 0);
});
test("current review expiry, directory changes and config revocation invalidate minted writer proof", t => {
  const f = fixture(t);
  let clock = NOW, approved = true;
  const lease = f.acquire({ now: () => clock, assertConfig: () => { if (!approved) throw new Error("Review revoked"); } });
  f.attach(lease);
  const proof = lease.assertWriter(CTX);
  approved = false;
  assert.equal(verifiedSupportWriterOwnership(proof), false);
  approved = true; clock = Date.UTC(2100, 0, 1);
  assert.equal(verifiedSupportWriterOwnership(proof), false);
  clock = NOW;
  writeFileSync(join(f.storageRoot, "unexpected.txt"), "preserve", { mode: 0o600 });
  assert.equal(verifiedSupportWriterOwnership(proof), false);
});
test("configured isolated DEV factory attaches the common writer and actual vendor timer without stopping any service", async t => {
  const f = fixture(t), state = {};
  const factory = configuredDevPulseFactory(f.configPath, { runtimeIdentity: f.runtimeIdentity, now: () => NOW,
    pidStopped: () => { throw new Error("No previous live PID is involved in fresh DEV initialization."); },
    serviceStopped: () => { throw new Error("No previous live service is involved in fresh DEV initialization."); } });
  const timer = factory({ erpSite: SITE, providers: providersFor(f.config, state) });
  f.handles.push(timer);
  assert.equal(timer.available, true, timer.configurationFailureCode);
  assert.equal(timer.multiTime.available, true);
  assert.equal((await timer.nativeWriter.assertOwnership(CTX)).previousWriterFenced, false);
  assert.equal((await timer.nativeWriter.readSchema(CTX)).timeZone, "Asia/Dubai");
  state.company = "Foreign Company";
  await assert.rejects(() => timer.start(startInput), { status: 503 });
  state.company = COMPANY;
  await timer.start(startInput);
  assert.equal((await timer.status(CTX)).active.length, 1);
  await assert.rejects(() => timer.nativeWriter.assertOwnership({ ...CTX, erpUser: "foreign@fixture.test" }), { status: 503 });
  f.config.writerId = "changed-runtime"; f.writeConfig();
  await assert.rejects(() => timer.nativeWriter.assertOwnership(CTX), { status: 503 });
});
test("configured isolated mode requires supplied exact runtime identity and retains explicit unavailability", t => {
  const f = fixture(t);
  const timer = configuredDevPulseFactory(f.configPath)({ erpSite: SITE, providers: providersFor(f.config) });
  assert.equal(timer.available, false);
  assert.equal(timer.configurationFailureCode, "ISOLATED_DEV_SCOPE_INVALID");
  assert.deepEqual(readdirSync(f.storageRoot), []);
});

// An independently reviewed legacy handoff still cannot bypass the isolated lock.
test("legacy handoff mode cannot open a provenance-bound isolated ledger", async t => {
  const f = fixture(t), timer = configuredDevPulseFactory(f.configPath, {
    runtimeIdentity: f.runtimeIdentity, now: () => NOW,
  })({ erpSite: SITE, providers: providersFor(f.config) });
  f.handles.push(timer);
  assert.equal(timer.available, true, timer.configurationFailureCode);
  const legacy = { ...f.config, ownershipMode: "EXISTING_LEDGER_HANDOFF", fenceReceiptFile: join(f.root, "synthetic-fence.json") };
  const receipt = { version: 1, environment: "DEV", erpSite: SITE, ledgerId: legacy.ledgerId,
    writerId: legacy.writerId, ledgerPath: legacy.ledgerPath, exclusive: true, previousWriterFenced: true,
    reviewId: "fixture-only", reviewedBy: "synthetic-owner", expiresAt: "2099-01-01T00:00:00Z",
    previousWriterPids: [12345], previousWriterServiceUnits: ["synthetic-fixture.service"] };
  const attempt = configuredDevPulseFactory(f.configPath, { now: () => NOW,
    readJson: path => structuredClone(path === f.configPath ? legacy : receipt),
    pidStopped: () => true, serviceStopped: () => true,
  })({ erpSite: SITE, providers: providersFor(f.config) });
  assert.equal(attempt.available, false);
  assert.equal(attempt.configurationFailureCode, "ISOLATED_DEV_MODE_REQUIRED");
  assert.equal(verifiedSupportWriterOwnership(await timer.nativeWriter.assertOwnership(CTX)), true);
});

const identityPolicy = { version: 1, revision: "installed-identity-v1", doctype: "Timesheet",
  userField: "user", userFieldType: "Link", userOptions: "User", userReadOnly: true,
  employeeField: "employee", employeeFieldType: "Link", employeeOptions: "Employee", employeeRequired: false,
  companyField: "company", companyFieldType: "Link", companyOptions: "Company" };
test("isolated factory rechecks the exact installed identity revision and Employee requirement", async t => {
  const f = fixture(t); f.config.nativeTimeSchema.identity = identityPolicy; f.writeConfig();
  const nativeSchema = structuredClone(f.config.nativeTimeSchema);
  const providers = providersFor(f.config);
  providers.readNativeTimeSchema = async () => ({ verified: true, reviewed: true, erpSite: SITE, ...nativeSchema });
  const timer = configuredDevPulseFactory(f.configPath, { runtimeIdentity: f.runtimeIdentity, now: () => NOW })({ erpSite: SITE, providers });
  f.handles.push(timer); assert.equal(timer.available, true, timer.configurationFailureCode);
  assert.equal((await timer.nativeWriter.readSchema(CTX)).identity.revision, identityPolicy.revision);
  nativeSchema.identity.revision = "unreviewed-new-identity";
  await assert.rejects(() => timer.nativeWriter.readSchema(CTX), { status: 503 });
  nativeSchema.identity.revision = identityPolicy.revision; nativeSchema.identity.employeeRequired = true;
  await assert.rejects(() => timer.nativeWriter.readSchema(CTX), { status: 503 });
});
test("isolated ledger provenance binds the reviewed native identity policy independently of timezone revision", t => {
  const f = fixture(t); f.config.nativeTimeSchema.identity = identityPolicy;
  const first = f.acquire(); first.close();
  const changed = structuredClone(f.config); changed.nativeTimeSchema.identity.revision = "another-installed-identity";
  assert.throws(() => f.acquire({ config: changed }), { code: "ISOLATED_DEV_SCOPE_CHANGED" });
});

test("loopback DEV required ownership mode rejects legacy config before path or supervisor access", t => {
  const f = fixture(t);
  for (const mode of [undefined, "EXISTING_LEDGER_HANDOFF"]) {
    const config = { ...f.config, ownershipMode: mode, ledgerPath: join(f.root, "unavailable-existing-ledger.sqlite"),
      fenceReceiptFile: join(f.root, "must-not-read-fence.json") };
    const reads = [];
    const timer = configuredDevPulseFactory(f.configPath, { requiredOwnershipMode: "ISOLATED_DEV",
      runtimeIdentity: f.runtimeIdentity, now: () => NOW,
      readJson: path => { reads.push(path); assert.equal(path, f.configPath); return config; },
      pidStopped: () => assert.fail("A loopback DEV entrypoint must not inspect a legacy writer PID."),
      serviceStopped: () => assert.fail("A loopback DEV entrypoint must not inspect a legacy supervisor."),
    })({ erpSite: SITE, providers: providersFor(f.config) });
    assert.equal(timer.available, false);
    assert.equal(timer.configurationFailureCode, "ISOLATED_DEV_MODE_REQUIRED");
    assert.deepEqual(reads, [f.configPath]);
    assert.deepEqual(readdirSync(f.storageRoot), []);
  }
});

test("isolated timer cannot attach when its expiry differs from the reviewed DEV runtime deadline",t=>{
  const f=fixture(t),expiry=Date.parse(f.config.isolatedDev.expiresAt);
  for(const candidate of [expiry-1000,expiry+1000,NaN]){
    const timer=configuredDevPulseFactory(f.configPath,{runtimeIdentity:f.runtimeIdentity,now:()=>NOW,
      requiredOwnershipMode:"ISOLATED_DEV",runtimeExpiresAtMs:candidate})({erpSite:SITE,providers:providersFor(f.config)});
    assert.equal(timer.available,false);
    assert.equal(timer.configurationFailureCode,"ISOLATED_DEV_EXPIRY_MISMATCH");
    assert.deepEqual(readdirSync(f.storageRoot),[]);
  }
  const timer=configuredDevPulseFactory(f.configPath,{runtimeIdentity:f.runtimeIdentity,now:()=>NOW,
    requiredOwnershipMode:"ISOLATED_DEV",runtimeExpiresAtMs:expiry})({erpSite:SITE,providers:providersFor(f.config)});
  f.handles.push(timer);assert.equal(timer.available,true,timer.configurationFailureCode);
});
