/** DEV-only HTTP admission and timer cleanup. It cannot authorize a native write. */
export function createSupportDevRuntimeLifecycle({ runtime, service, server, closeStores,
  onClosed, onBlocked, now = Date.now, timers = globalThis } = {}) {
  let stopping = false, closed = false, httpClosed = false, activeRequests = 0;
  let receipt = null, expiryTimer = null, forceTimer = null, holdTimer = null;
  const block = error => {
    receipt = { ...(receipt || {}), verified: false, admissionClosed: true,
      errorCode: error?.code || receipt?.errorCode || "SUPPORT_DEV_CLEANUP_UNVERIFIED", evidencePreserved: true };
    // Keep the real ownership handle alive for operator review; no silent exit/release.
    if (!holdTimer) holdTimer = timers.setInterval(() => {}, 60000);
    onBlocked?.(receipt);
  };
  const finalize = () => {
    if (closed || !stopping || !httpClosed || activeRequests || receipt?.verified !== true) return;
    try {
      closeStores();
      closed = true;
      if (forceTimer) timers.clearTimeout(forceTimer);
      if (holdTimer) timers.clearInterval(holdTimer);
      onClosed?.(receipt);
    } catch (error) { block(error); }
  };
  const stop = (reason = "SHUTDOWN") => {
    if (stopping) return receipt;
    stopping = true;
    if (expiryTimer) timers.clearTimeout(expiryTimer);
    try {
      if (runtime.publicIdentity.mode === "READ_ONLY_PREVIEW") {
        receipt = { verified: true, admissionClosed: true, available: false, nativeWrites: 0,
          reason, previewOnly: true, nativeAcceptance: false };
      } else {
        receipt = service.quiesceRuntime(reason, reason === "EXPIRY" ? runtime.expiresAtMs : undefined);
        if (receipt?.verified !== true || receipt?.admissionClosed !== true || receipt?.nativeWrites !== 0)
          block({ code: receipt?.errorCode || "SUPPORT_DEV_CLEANUP_UNVERIFIED" });
      }
    } catch (error) { block(error); }
    server.close(() => { httpClosed = true; finalize(); });
    server.closeIdleConnections?.();
    forceTimer = timers.setTimeout(() => {
      // Connection drain does not cancel an already-dispatched native request.
      // Stores remain held until every tracked async handler has settled.
      server.closeAllConnections?.();
      finalize();
    }, 5000);
    forceTimer?.unref?.();
    finalize();
    return receipt;
  };
  const armExpiry = () => {
    const remaining = runtime.expiresAtMs - now();
    if (remaining <= 0) { stop("EXPIRY"); return; }
    expiryTimer = timers.setTimeout(armExpiry, Math.min(remaining, 2147483647));
    expiryTimer?.unref?.();
  };
  return Object.freeze({
    start: armExpiry,
    stop,
    beginRequest() {
      if (!stopping && now() >= runtime.expiresAtMs) stop("EXPIRY");
      if (stopping) return false;
      activeRequests++;
      return true;
    },
    endRequest() {
      if (activeRequests <= 0) throw Error("DEV request accounting underflow");
      activeRequests--;
      finalize();
    },
    get stopping() { return stopping; },
    get receipt() { return receipt; },
  });
}
