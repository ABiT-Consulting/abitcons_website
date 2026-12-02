const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const cache = new Map();
function formatter(timeZone) {
  if (typeof timeZone !== "string" || !timeZone || timeZone.length > 100) fail(503, "NATIVE_TIMEZONE_UNVERIFIED", "The native ERP timezone is unavailable.");
  let value = cache.get(timeZone);
  if (!value) {
    try { value = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }); value.format(new Date(0)); }
    catch { fail(503, "NATIVE_TIMEZONE_INVALID", "The native ERP timezone is invalid."); }
    if (cache.size > 30) cache.clear();
    cache.set(timeZone, value);
  }
  return value;
}
export function formatNativeDateTime(utcMs, timeZone) {
  if (!Number.isSafeInteger(utcMs)) fail(422, "INVALID_UTC_TIMESTAMP", "A valid UTC timestamp is required.");
  return formatter(timeZone).format(new Date(utcMs)).replace("T", " ");
}
function offsetAt(utcMs, timeZone) {
  const fields = Object.fromEntries(formatter(timeZone).formatToParts(new Date(utcMs))
    .filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
  return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second) -
    Math.floor(utcMs / 1000) * 1000;
}
/**
 * Convert a naive ERP datetime using the VERIFIED native IANA site timezone.
 * Reject nonexistent and ambiguous local times unless an independently verified
 * UTC timestamp (e.g. an exact native SaveIntent proof) disambiguates the value.
 */
export function parseNativeDateTime(value, timeZone, { expectedUtcMs } = {}) {
  const match = typeof value === "string" &&
    value.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/);
  if (!match) fail(422, "NATIVE_DATETIME_INVALID", "A complete native ERP datetime is required.");
  const numbers = match.slice(1, 7).map(Number);
  const [year, month, day, hour, minute, second] = numbers;
  const fraction = match[7] || "";
  if (fraction.length > 3 && /[1-9]/.test(fraction.slice(3))) {
    fail(422, "NATIVE_DATETIME_PRECISION", "Sub-millisecond native time requires a reviewed precision mapping.");
  }
  const millis = Number(fraction.padEnd(3, "0").slice(0, 3));
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const roundtrip = new Date(wall);
  if (year < 100 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59 ||
      roundtrip.getUTCFullYear() !== year || roundtrip.getUTCMonth() !== month - 1 || roundtrip.getUTCDate() !== day) {
    fail(422, "NATIVE_DATETIME_INVALID", "The native ERP datetime is not a valid calendar time.");
  }
  const canonical = match.slice(1, 4).join("-") + " " + match.slice(4, 7).join(":");
  if (expectedUtcMs !== undefined) {
    if (!Number.isSafeInteger(expectedUtcMs) || ((expectedUtcMs % 1000) + 1000) % 1000 !== millis ||
        formatNativeDateTime(expectedUtcMs, timeZone) !== canonical) {
      fail(422, "NATIVE_UTC_PROOF_MISMATCH", "The frozen UTC proof does not match native ERP datetime fields.");
    }
    return expectedUtcMs;
  }
  const offsets = new Set([-48, -24, 0, 24, 48].map(hours => offsetAt(wall + hours * 3600000, timeZone)));
  const candidates = [...offsets].map(offset => wall - offset).filter(candidate =>
    formatNativeDateTime(candidate, timeZone) === canonical);
  const unique = [...new Set(candidates)];
  if (!unique.length) fail(422, "NATIVE_DATETIME_NONEXISTENT", "The native local time falls in a daylight-saving gap.");
  if (unique.length !== 1) fail(422, "NATIVE_DATETIME_AMBIGUOUS", "The native local time is ambiguous; exact UTC evidence is required.");
  return unique[0];
}
