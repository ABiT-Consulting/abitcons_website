import { parseNativeDateTime } from "./support-native-time.js";
// Display metadata only. Native rows and authoritative time-ledger values remain
// unchanged; sub-millisecond creation fractions are not shown in the UI.
export function supportActivityDateMetadata(value, timeZone) {
  const nativeTimeZone = typeof timeZone === "string" && timeZone ? timeZone : null;
  const metadata = { dateTimeZone: nativeTimeZone, dateIso: null };
  if (typeof value !== "string" || !value) return metadata;
  try {
    if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
      const date = new Date(value);
      if (Number.isFinite(date.getTime())) metadata.dateIso = date.toISOString();
    } else if (nativeTimeZone) {
      const displayValue = value.replace(/\.(\d{3})\d{1,3}$/, ".$1");
      metadata.dateIso = new Date(parseNativeDateTime(displayValue, nativeTimeZone)).toISOString();
    }
  } catch { /* Ambiguous/invalid native local time must remain labelled, not guessed. */ }
  return metadata;
}
