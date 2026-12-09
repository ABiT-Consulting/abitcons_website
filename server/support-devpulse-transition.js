// Read-only compatibility for the retired DevPulse origin after the verified
// sole-writer handoff. Never forwards a request, reads a session or replays a write.
const LEGACY_HOST = "devpulse.abit.ai";
const TARGET_ORIGIN = "https://support.abit.ai";
const loopback = value => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(value);

export function supportDevPulseTransitionResponse(request, {
  enabled = false, publicOrigin,
} = {}) {
  if (!enabled || publicOrigin !== TARGET_ORIGIN) return null;
  const host = String(request.headers?.host || "").toLowerCase();
  const forwardedHost = String(request.headers?.["x-forwarded-host"] || "").toLowerCase();
  if (host !== LEGACY_HOST && forwardedHost !== LEGACY_HOST) return null;
  const base = {
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
  const json = (status, value) => ({
    status, headers: { ...base, "Content-Type": "application/json; charset=utf-8" },
    body: request.method === "HEAD" ? "" : JSON.stringify(value),
  });
  if (forwardedHost && forwardedHost !== LEGACY_HOST ||
      !loopback(request.socket?.remoteAddress) ||
      String(request.headers?.["x-forwarded-proto"] || "").toLowerCase() !== "https" ||
      request.headers?.origin && request.headers.origin !== "https://" + LEGACY_HOST) {
    return json(403, { error: "This retired origin requires its existing HTTPS route.",
      code: "DEVPULSE_TRANSITION_ORIGIN_DENIED" });
  }
  const destination = TARGET_ORIGIN + "/#support-portal";
  let pathname;
  try { pathname = new URL(request.url || "/", "https://" + LEGACY_HOST).pathname; }
  catch { return json(400, { error: "Invalid request.", code: "DEVPULSE_TRANSITION_REQUEST_INVALID" }); }
  if (!["GET", "HEAD"].includes(request.method) || pathname === "/api" || pathname.startsWith("/api/")) {
    return json(410, {
      error: "Time tracking has moved to Support Portal. Open Support to continue; this request was not executed.",
      code: "DEVPULSE_TIME_MOVED", location: destination, requestExecuted: false,
    });
  }
  return { status: 302, headers: { ...base, Location: destination,
    "Content-Type": "text/plain; charset=utf-8" },
    body: request.method === "HEAD" ? "" : "Time tracking is now in Support Portal." };
}
