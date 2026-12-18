export const SUPPORT_PERSONAL_READ_TIMEOUT_MS = 15000;
export const SUPPORT_PERSONAL_TOTALS_TIMEOUT_MS = 45000;
export const SUPPORT_OVERVIEW_TIMEOUT_MS = 30000;

// Only the documented read option can reuse the existing overview PHP fallback.
// Unknown query routes and all mutation paths retain their previous behavior.
export function supportApiFallbackRouteKey(path, method = "GET") {
  return String(method).toUpperCase() === "GET" && /^\/api\/support\/overview\?include_time=[01]$/.test(path)
    ? "/api/support/overview" : path;
}
const cancellationReason = signal => signal?.reason ?? new DOMException("The request was cancelled.", "AbortError");

/**
 * Bound the Staff-only personal catalog, including retries and response parsing.
 * The caller owns the session signal: a read deadline must never abort it or turn
 * a mutation into a retry. A late response cannot complete an already timed-out read.
 */
export async function withSupportPersonalReadDeadline(path, requestOptions, read, {
  schedule = (callback, milliseconds) => setTimeout(callback, milliseconds),
  cancel = timer => clearTimeout(timer),
} = {}) {
  const method = String(requestOptions?.method || "GET").toUpperCase();
  const route = String(path).split("?")[0];
  const overview = method === "GET" && route === "/api/support/overview";
  if (method !== "GET" || (!overview && route !== "/api/support/my-tasks")) return read(requestOptions);
  const totalsOnly = path === "/api/support/my-tasks?include_time=1";
  const deadlineMs = overview ? SUPPORT_OVERVIEW_TIMEOUT_MS : totalsOnly ? SUPPORT_PERSONAL_TOTALS_TIMEOUT_MS : SUPPORT_PERSONAL_READ_TIMEOUT_MS;
  const callerSignal = requestOptions?.signal;
  if (callerSignal?.aborted) throw cancellationReason(callerSignal);
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    let settled = false, timer = null;
    const finish = (handler, value) => {
      if (settled) return false;
      settled = true;
      if (timer !== null) cancel(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
      handler(value);
      return true;
    };
    const onCallerAbort = () => {
      const reason = cancellationReason(callerSignal);
      if (finish(reject, reason)) controller.abort(reason);
    };
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
    if (callerSignal?.aborted) { onCallerAbort(); return; }
    timer = schedule(() => {
      const error = Object.assign(new Error(overview ? "Dashboard verification timed out. Retry loading your dashboard." : totalsOnly
        ? "Recorded time took too long to load. Your assigned tasks remain available. Select Refresh to retry."
        : "Your assigned tasks took too long to load. Select Refresh to retry. Your signed-in session has been retained."), {
        code: "SUPPORT_READ_TIMEOUT", requestPath: route, requestMethod: "GET",
        deadlineMs, retryable: true,
      });
      // Reject with the actionable read error before cancelling its transport.
      // The session coordinator still owns its original, un-aborted signal.
      if (finish(reject, error)) controller.abort(error);
    }, deadlineMs);
    const options = { ...requestOptions, signal: controller.signal };
    Promise.resolve().then(() => settled ? undefined : read(options))
      .then(value => finish(resolve, value), error => finish(reject, error));
  });
}

// Retry only reads. A rejected fetch is a connection failure, not evidence that
// the account/backend process stopped. Mutation outcomes must be reconciled.
export async function requestSupportApiResponse(path, requestOptions, {
  baseUrl = "", fetcher = globalThis.fetch,
  wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
} = {}) {
  const method = String(requestOptions?.method || "GET").toUpperCase();
  const readOnlyReport = method === "POST" && path === "/api/support/time-reports/query";
  const attempts = method === "GET" ? 2 : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    // A cancelled deadline/session must not start the next read after backoff.
    if (requestOptions?.signal?.aborted) throw cancellationReason(requestOptions.signal);
    let response;
    try {
      response = await fetcher(baseUrl + path, requestOptions);
    } catch (cause) {
      if (cause?.name === "AbortError" || requestOptions?.signal?.aborted) throw cause;
      if (attempt < attempts) { await wait(350); continue; }
      const message = method === "GET"
        ? "The connection to Support was interrupted. Please check your connection and refresh."
        : readOnlyReport ? "The report could not finish loading because the connection was interrupted. Your records were not changed. Retry the report."
        : ["/api/signin", "/api/social-auth"].includes(path)
          ? "The sign-in connection was interrupted. Please check your connection and try signing in again."
          : "The connection to Support was interrupted before the result was confirmed. Check the request status before submitting again.";
      throw Object.assign(new Error(message), { code: "SUPPORT_CONNECTION_INTERRUPTED",
        requestPath: String(path).split("?")[0], requestMethod: method, attempts: attempt, retryable: method === "GET" || readOnlyReport });
    }
    if (attempt < attempts && [502, 503, 504].includes(response.status)) {
      await response.body?.cancel?.().catch(() => {});
      await wait(350);
      continue;
    }
    return response;
  }
}

export function supportWorkspaceRefreshFeedback(error, lastSyncedLabel = "") {
  const temporary = ["SUPPORT_CONNECTION_INTERRUPTED", "SUPPORT_READ_TIMEOUT"].includes(error?.code) ||
    [408, 429, 500, 502, 503, 504].includes(error?.status);
  if (!temporary) return null;
  return {
    message: "Workspace refresh could not finish. Showing the last loaded data" +
      (lastSyncedLabel ? " (" + lastSyncedLabel + ")" : "") +
      ". It may be out of date; retry now or wait for the next automatic refresh.",
    diagnostic: error?.code === "SUPPORT_READ_TIMEOUT"
      ? error.code + " · " + error.requestMethod + " " + error.requestPath + " · " + error.deadlineMs + " ms read limit"
      : error?.code === "SUPPORT_CONNECTION_INTERRUPTED"
      ? error.code + " · " + error.requestMethod + " " + error.requestPath + " · " + error.attempts + " attempts"
      : "Support refresh returned HTTP " + error.status + ".",
  };
}

// A background refresh must not erase progress, success or failure of a user action.
export function canReplaceSupportActionAlert({ silent, currentSource, currentIsError }) {
  return !silent || currentSource !== "action";
}
