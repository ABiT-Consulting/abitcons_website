/** Read-only lost-acknowledgement recovery for an already dispatched Client Task.
 * Never POST, never infer identity from subject alone, never select from an
 * incomplete/ambiguous result. A missing proof leaves the intake UNCERTAIN.
 */
const required = x => typeof x === "string" && x.length > 0 && x === x.trim();
const missing = reason => Object.assign(new Error("Exact native Task readback unavailable: " + reason), { status: 503, code: "CLIENT_TASK_READBACK_UNVERIFIED" });
const MAX_WINDOW_MS = 120000;
const PAGE_SIZE = 250;
function localTimestamp(ms, timezone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const part = name => parts.find(x => x.type === name)?.value;
  return [part("year"),part("month"),part("day")].join("-") + " " +
    [part("hour"),part("minute"),part("second")].join(":");
}
function offsetMinutes(ms, timezone) {
  const label = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, timeZoneName: "shortOffset",
  }).formatToParts(new Date(ms)).find(x => x.type === "timeZoneName")?.value;
  if (label === "GMT") return 0;
  const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(label || "");
  if (!match) throw missing("timezone offset");
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] || 0));
}
function epochFromLocal(value, timezone, referenceMs) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value || ""))
    throw missing("Task creation timestamp");
  const wall = Date.parse(value.replace(" ", "T") + "Z");
  if (!Number.isFinite(wall)) throw missing("creation time");
  const guessed = wall - offsetMinutes(referenceMs, timezone) * 60000;
  if (offsetMinutes(guessed, timezone) !== offsetMinutes(referenceMs, timezone))
    throw missing("ambiguous timezone transition");
  if (localTimestamp(guessed, timezone) !== value.slice(0,19))
    throw missing("inconsistent timezone");
  return guessed;
}
export async function resolveExistingClientTaskByReadback({ value, read, erpSite }) {
  if (typeof read !== "function" || !required(erpSite) || !required(value?.creator) ||
      !required(value?.customer) || !required(value?.company) || !required(value?.projectId) ||
      !required(value?.requestId) || !Number.isSafeInteger(value?.createdAtMs) ||
      !required(value?.payload?.subject) || !required(value?.payload?.message) ||
      !required(value?.payload?.priority)) throw missing("request scope");
  const settings = (await read("/api/resource/System%20Settings/System%20Settings"))?.data;
  const timezone = settings?.time_zone;
  if (!required(timezone)) throw missing("site timezone");
  try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); }
  catch { throw missing("invalid timezone"); }
  const actor = (await read("/api/method/frappe.auth.get_logged_user"))?.message;
  if (!required(actor) || actor === "Guest") throw missing("native API principal");
  const windowStart = value.createdAtMs - MAX_WINDOW_MS;
  const windowEnd = value.createdAtMs + MAX_WINDOW_MS;
  const fields = ["name", "creation"];
  const filters = [
    ["project", "=", value.projectId],
    ["subject", "=", value.payload.subject],
    ["priority", "=", value.payload.priority],
    ["owner", "=", actor],
    ["creation", ">=", localTimestamp(windowStart, timezone)],
    ["creation", "<=", localTimestamp(windowEnd, timezone)],
  ];
  const matches = [];
  let complete = false;
  for (let start = 0; start < 2500; start += PAGE_SIZE) {
    const query = new URLSearchParams({
      fields: JSON.stringify(fields), filters: JSON.stringify(filters),
      order_by: "creation desc", limit_start: String(start),
      limit_page_length: String(PAGE_SIZE),
    });
    const page = (await read("/api/resource/Task?" + query))?.data;
    if (!Array.isArray(page) || page.length > PAGE_SIZE ||
        page.some(x => !required(x?.name) || !required(x?.creation)))
      throw missing("Task list incomplete");
    for (const candidate of page) {
      const ms = epochFromLocal(candidate.creation, timezone, value.createdAtMs);
      if (ms < windowStart || ms > windowEnd) throw missing("Task query scope");
      const task = (await read("/api/resource/Task/" + encodeURIComponent(candidate.name)))?.data;
      if (!task || task.name !== candidate.name || task.project !== value.projectId ||
          task.subject !== value.payload.subject || task.priority !== value.payload.priority ||
          task.owner !== actor || !required(task.creation))
        throw missing("Task changed during readback");
      if (task.description === value.payload.message &&
          Math.abs(epochFromLocal(task.creation, timezone, value.createdAtMs) - value.createdAtMs) <= MAX_WINDOW_MS) {
        if (!required(task.status) || !required(task.modified)) throw missing("Task receipt fields");
        matches.push(task);
        if (matches.length > 1) throw missing("ambiguous duplicate Tasks");
      }
    }
    if (page.length < PAGE_SIZE) { complete = true; break; }
  }
  if (!complete || matches.length !== 1) throw missing("zero or incomplete unique Task match");
  const task = matches[0];
  return { verified: true, taskId: task.name, requestId: value.requestId,
    creator: value.creator, customer: value.customer, erpSite };
}
