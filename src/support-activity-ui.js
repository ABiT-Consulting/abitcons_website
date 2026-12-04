export function supportStaffActivityLabel(item, locale) {
  if (!item?.date) return "";
  const value = item.dateIso ? new Date(item.dateIso) : null;
  if (value && Number.isFinite(value.getTime())) return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Dubai", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
  }).format(value) + " (Dubai)";
  return String(item.date) + " (" + (item.dateTimeZone || "ERP timezone unavailable") + ")";
}
