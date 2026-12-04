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
  const temporary = error?.code === "SUPPORT_CONNECTION_INTERRUPTED" ||
    [408, 429, 500, 502, 503, 504].includes(error?.status);
  if (!temporary) return null;
  return {
    message: "Workspace refresh could not finish. Showing the last loaded data" +
      (lastSyncedLabel ? " (" + lastSyncedLabel + ")" : "") +
      ". It may be out of date; retry now or wait for the next automatic refresh.",
    diagnostic: error?.code === "SUPPORT_CONNECTION_INTERRUPTED"
      ? error.code + " · " + error.requestMethod + " " + error.requestPath + " · " + error.attempts + " attempts"
      : "Support refresh returned HTTP " + error.status + ".",
  };
}

// A background refresh must not erase a failed ticket/task/time action.
export function canReplaceSupportActionAlert({ silent, currentSource, currentIsError }) {
  return !silent || currentSource === "workspace" || !currentIsError;
}
