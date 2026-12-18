import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, lstat, realpath } from "node:fs/promises";
import { isAbsolute, resolve, join } from "node:path";

const fail = (message, status = 503) => Object.assign(new Error(message), { status });
const TYPES = Object.freeze({
  "windows-x64": { platform: "windows", architecture: "x64", extension: ".exe", type: "application/vnd.microsoft.portable-executable" },
  android: { platform: "android", architecture: "universal", extension: ".apk", type: "application/vnd.android.package-archive" },
  "mac-arm64": { platform: "macos", architecture: "arm64", extension: ".zip", type: "application/zip" },
  "mac-x64": { platform: "macos", architecture: "x64", extension: ".zip", type: "application/zip" },
});
const MANIFEST_KEYS = new Set(["schemaVersion", "environment", "applicationId", "origin", "reviewed",
  "reviewId", "reviewedBy", "entries"]);
const ENTRY_KEYS = new Set(["id", "version", "fileName", "bytes", "sha256", "packageKind", "buildId",
  "sourceRevision", "configurationSha256", "signing", "notarized", "signerSha256"]);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const shortText = value => typeof value === "string" && value === value.trim() && value.length > 0 &&
  value.length <= 180 && !/[\u0000-\u001f\u007f]/.test(value);
const object = value => value && typeof value === "object" && !Array.isArray(value);
const plainKeys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.has(key));
const owned = stat => stat.uid === 0 || typeof process.getuid === "function" && stat.uid === process.getuid();
const fingerprint = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.mode, stat.uid].join(":");
const pathValid = value => typeof value === "string" && isAbsolute(value) && resolve(value) === value;

/** A deployment-owned inventory, never a caller-supplied URL or filesystem path. */
export function validateSupportDownloadManifest(value, { expectedOrigin, applicationId } = {}) {
  if (!plainKeys(value, MANIFEST_KEYS) || value.schemaVersion !== 1 || value.environment !== "PRODUCTION" ||
      value.reviewed !== true || value.applicationId !== applicationId || applicationId !== "ai.abit.supportportal" ||
      value.origin !== expectedOrigin || expectedOrigin !== "https://support.abit.ai" ||
      !shortText(value.reviewId) || !shortText(value.reviewedBy) ||
      !Array.isArray(value.entries) || value.entries.length > Object.keys(TYPES).length)
    throw fail("The reviewed Support app download inventory is unavailable.");
  const ids = new Set(), files = new Set();
  const entries = value.entries.map(entry => {
    const type = Object.hasOwn(TYPES, entry?.id) ? TYPES[entry.id] : null;
    if (!plainKeys(entry, ENTRY_KEYS) || !type || ids.has(entry.id) || files.has(entry.fileName) ||
        !/^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/i.test(entry.version || "") ||
        typeof entry.fileName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,160}$/.test(entry.fileName) ||
        !entry.fileName.endsWith(type.extension) || /(?:^|[-_.])(dev|debug|simulator)(?:[-_.]|$)/i.test(entry.fileName) ||
        entry.packageKind !== "release" || !Number.isSafeInteger(entry.bytes) || entry.bytes < 4 ||
        entry.bytes > 512 * 1024 * 1024 || !digest(entry.sha256) || !digest(entry.configurationSha256) ||
        !/^[a-f0-9]{40}$/.test(entry.sourceRevision || "") || !/^[1-9][0-9]{0,12}$/.test(String(entry.buildId || "")) ||
        !["signed", "unsigned-internal"].includes(entry.signing) ||
        entry.signing === "signed" && !digest(entry.signerSha256) ||
        entry.signing !== "signed" && entry.signerSha256 != null ||
        entry.id === "android" && entry.signing !== "signed" ||
        typeof entry.notarized !== "boolean" || entry.notarized && (type.platform !== "macos" || entry.signing !== "signed"))
      throw fail("A Support installer does not match its reviewed production package.");
    ids.add(entry.id); files.add(entry.fileName);
    return Object.freeze({ ...entry, ...type });
  });
  return Object.freeze({ ...value, entries: Object.freeze(entries) });
}

/** Read-only, fixed-root release files. Hashing is bounded and runs asynchronously. */
export function createSupportDownloadCatalog({ manifestFile = null, downloadRoot = null,
  expectedOrigin = null, applicationId = null, expectedEnvironment = "DEV" } = {}) {
  const hashes = new Map();
  const enabled = expectedEnvironment === "PRODUCTION" && Boolean(manifestFile && downloadRoot);
  async function inventory() {
    if (!enabled) return null;
    if (!pathValid(manifestFile) || !pathValid(downloadRoot)) throw fail("Support downloads are not installed.");
    const [manifestStat, rootStat, actualManifest, actualRoot] = await Promise.all([
      lstat(manifestFile), lstat(downloadRoot), realpath(manifestFile), realpath(downloadRoot),
    ]);
    if (!manifestStat.isFile() || manifestStat.isSymbolicLink() || manifestStat.nlink !== 1 ||
        !owned(manifestStat) || (manifestStat.mode & 0o227) !== 0 || manifestStat.size > 65536 ||
        actualManifest !== manifestFile || !rootStat.isDirectory() || rootStat.isSymbolicLink() ||
        !owned(rootStat) || (rootStat.mode & 0o022) !== 0 || actualRoot !== downloadRoot)
      throw fail("Support download references are outside their reviewed release.");
    const handle = await open(manifestFile, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const current = await handle.stat();
      if (current.dev !== manifestStat.dev || current.ino !== manifestStat.ino || current.size !== manifestStat.size)
        throw fail("The Support download inventory changed during verification.");
      const value = JSON.parse(await handle.readFile("utf8"));
      return validateSupportDownloadManifest(value, { expectedOrigin, applicationId });
    } finally { await handle.close(); }
  }
  async function verifiedFile(entry) {
    const filename = join(downloadRoot, entry.fileName);
    if (await realpath(filename) !== filename) throw fail("The Support installer is outside its reviewed release.");
    const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== 1n ||
          !(before.uid === 0n || typeof process.getuid === "function" && before.uid === BigInt(process.getuid())) ||
          (before.mode & 0o222n) !== 0n || before.size !== BigInt(entry.bytes))
        throw fail("The Support installer differs from its reviewed release.");
      const key = fingerprint(before), saved = hashes.get(filename);
      if (!saved || saved.key !== key || saved.sha256 !== entry.sha256) {
        const sha = createHash("sha256"), buffer = Buffer.allocUnsafe(256 * 1024);
        let position = 0, magic = null;
        while (position < entry.bytes) {
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, entry.bytes - position), position);
          if (!bytesRead) throw fail("The Support installer ended before its reviewed size.");
          if (position === 0) magic = buffer.subarray(0, Math.min(4, bytesRead)).toString("hex");
          sha.update(buffer.subarray(0, bytesRead)); position += bytesRead;
        }
        const expectedMagic = entry.id === "windows-x64" ? "4d5a" : "504b0304";
        if (!magic?.startsWith(expectedMagic) || sha.digest("hex") !== entry.sha256 ||
            fingerprint(await handle.stat({ bigint: true })) !== key)
          throw fail("The Support installer failed its release checksum.");
        hashes.set(filename, { key, sha256: entry.sha256 });
      }
      return handle;
    } catch (failure) { await handle.close(); throw failure; }
  }
  const publicEntry = entry => ({
    id: entry.id, platform: entry.platform, architecture: entry.architecture, version: entry.version,
    fileName: entry.fileName, bytes: entry.bytes, sha256: entry.sha256, packageKind: entry.packageKind,
    signing: entry.signing, notarized: entry.notarized, signerSha256: entry.signerSha256 || null,
    sourceRevision: entry.sourceRevision, buildId: String(entry.buildId),
    url: "/api/support/platforms/downloads/" + entry.id,
  });
  async function getState() {
    try {
      const manifest = await inventory();
      if (!manifest) return Object.freeze({ available: false, reason: "PACKAGES_NOT_PUBLISHED", entries: [] });
      const entries = await Promise.all(manifest.entries.map(async entry => {
        try {
          const handle = await verifiedFile(entry); await handle.close();
          return Object.freeze({ ...publicEntry(entry), available: true, reason: null });
        } catch {
          return Object.freeze({ ...publicEntry(entry), available: false, url: null, reason: "PACKAGE_VERIFICATION_REQUIRED" });
        }
      }));
      return Object.freeze({ available: entries.some(entry => entry.available), reason: null,
        origin: manifest.origin, applicationId: manifest.applicationId, entries: Object.freeze(entries) });
    } catch {
      return Object.freeze({ available: false, reason: "DOWNLOAD_INVENTORY_VERIFICATION_REQUIRED", entries: [] });
    }
  }
  async function openDownload(id) {
    if (!Object.hasOwn(TYPES, id)) throw fail("Support installer not found.", 404);
    const manifest = await inventory(), entry = manifest?.entries.find(value => value.id === id);
    if (!entry) throw fail("This Support installer has not been published.", 404);
    const handle = await verifiedFile(entry);
    return {
      status: 200, handle,
      headers: {
        "Content-Type": entry.type, "Content-Length": String(entry.bytes),
        "Content-Disposition": 'attachment; filename="' + entry.fileName + '"',
        "ETag": '"sha256-' + entry.sha256 + '"', "Cache-Control": "private, no-store",
        "Vary": "Authorization, Cookie", "X-Content-Type-Options": "nosniff", "Accept-Ranges": "none",
      },
    };
  }
  return Object.freeze({ getState, openDownload });
}
