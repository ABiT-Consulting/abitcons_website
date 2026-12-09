import { Agent } from "undici";

const unavailable = message => Object.assign(new Error(message), { status: 503 });

/**
 * Keep ERP hostname resolution and certificate verification, but use IPv4 for
 * this transport only. On the verified host, Node's 250 ms family race abandoned
 * usable IPv4 connections before trying an unreachable IPv6 route. A finite
 * connect timeout and the caller's complete-request AbortSignal remain in force.
 * This layer never retries an HTTP request, including password or mutation POSTs.
 */
export function createSupportErpTransport({ erpSite, fetchImpl, dispatcherFactory = options => new Agent(options) } = {}) {
  let site;
  try { site = new URL(erpSite); } catch { throw unavailable("The ERP transport origin is invalid."); }
  if (!["https:", "http:"].includes(site.protocol) || site.username || site.password ||
      site.search || site.hash || typeof dispatcherFactory !== "function" ||
      fetchImpl !== undefined && typeof fetchImpl !== "function")
    throw unavailable("The ERP transport configuration is invalid.");
  let dispatcher = null, closed = false;
  const fetchErp = async (input, options = {}) => {
    if (closed) throw unavailable("The ERP transport is closed.");
    let target;
    try { target = new URL(String(input)); } catch { throw unavailable("The ERP request URL is invalid."); }
    if (target.origin !== site.origin || target.username || target.password || target.hash ||
        Object.hasOwn(options, "dispatcher") ||
        options.redirect !== undefined && !["error", "manual"].includes(options.redirect))
      throw unavailable("The ERP request is outside its configured transport.");
    if (!options.signal || typeof options.signal.throwIfAborted !== "function")
      throw unavailable("ERP requests require a bounded cancellation signal.");
    options.signal.throwIfAborted();
    dispatcher ??= dispatcherFactory({
      connectTimeout: 10_000,
      autoSelectFamily: false,
      connect: { family: 4 },
    });
    // Resolve global fetch at dispatch time so existing isolated ERP fixtures
    // retain their own transport. Never replace the process-wide dispatcher.
    return (fetchImpl || globalThis.fetch)(target.href, {
      ...options, redirect: options.redirect || "error", dispatcher,
    });
  };
  const close = () => {
    if (closed) return;
    closed = true;
    // Service shutdown is synchronous. Stop new calls immediately and schedule
    // socket destruction with its completion error consumed; do not claim drain.
    if (dispatcher) dispatcher.destroy(() => {});
  };
  return Object.freeze({ fetch: fetchErp, close });
}
