const wholeSeconds = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
export const formatSupportTimerSeconds = value => {
  const seconds = wholeSeconds(value);
  return Math.floor(seconds / 3600) + "h " + Math.floor(seconds % 3600 / 60) + "m " + seconds % 60 + "s";
};
export const supportTimerDisplayKey = row => String(row.mode || "SINGLE") + ":" + String(row.id || "");

// A visual estimate between verified server responses. This module never saves
// duration, creates time entries, or mutates controller/server snapshots.
export function createSupportTimerDisplayClock({
  now = () => globalThis.performance.now(), schedule = callback => setInterval(callback, 1000),
  cancel = handle => clearInterval(handle), paint = () => {},
} = {}) {
  let identity = "", handle = null;
  const anchors = new Map();
  const stop = () => {
    if (handle !== null) cancel(handle);
    handle = null; anchors.clear(); identity = "";
  };
  const tick = () => {
    const current = now(), values = new Map();
    for (const [key, row] of anchors) {
      const added = row.running ? Math.max(0, Math.floor((current - row.receivedAt) / 1000)) : 0;
      values.set(key, Math.min(Number.MAX_SAFE_INTEGER, row.seconds + added));
    }
    paint(values);
  };
  const sync = ({ identity: nextIdentity, enabled, rows = [] }) => {
    if (!enabled || !nextIdentity) { stop(); return; }
    if (nextIdentity !== identity) { stop(); identity = nextIdentity; }
    const live = new Set(), receivedAt = now();
    for (const row of rows) {
      if (!row?.id || !Number.isSafeInteger(row.elapsedSeconds) || row.elapsedSeconds < 0) continue;
      const key = supportTimerDisplayKey(row);
      if (live.has(key)) continue;
      live.add(key);
      const signature = JSON.stringify([row.serverNow, row.elapsedSeconds, row.status, row.saveState, row.verified]);
      if (anchors.get(key)?.signature !== signature) anchors.set(key, {
        signature, seconds: row.elapsedSeconds, receivedAt,
        running: row.mode !== "MANUAL" && row.status === "running" && row.verified === true,
      });
    }
    for (const key of anchors.keys()) if (!live.has(key)) anchors.delete(key);
    const running = [...anchors.values()].some(row => row.running);
    if (running && handle === null) handle = schedule(tick);
    if (!running && handle !== null) { cancel(handle); handle = null; }
    tick();
  };
  return { sync, stop, tick };
}
