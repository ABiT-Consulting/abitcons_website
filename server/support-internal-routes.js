import { readSupportApplicationBody } from "./support-application-routes.js";

export function createSupportInternalRoutes({ service, sendJson, readJsonBody = readSupportApplicationBody }) {
  return async (request, response, url) => {
    const options = url.pathname === "/api/support/internal-task-options";
    const collection = url.pathname === "/api/support/internal-tasks";
    const match = url.pathname.match(/^\/api\/support\/internal-tasks\/([^/]+)(\/retry)?$/);
    if (!options && !collection && !match) return false;
    const method = options || (match && !match[2]) ? "GET" : "POST";
    if (request.method !== method) {
      sendJson(response, 405, { error: "Method not allowed." });
      return true;
    }
    if (!service.enabled) {
      sendJson(response, 503, { error: "ERP Support service is not configured." });
      return true;
    }
    try {
      if (options) sendJson(response, 200, await service.getInternalTaskOptions(request));
      else if (collection) {
        const result = await service.createInternalTask(request, await readJsonBody(request));
        sendJson(response, result.creation?.status === "CREATED" ? 201 : 202, result);
      } else if (match[2]) {
        sendJson(response, 200, await service.retryInternalTask(request, decodeURIComponent(match[1]),
          await readJsonBody(request)));
      } else sendJson(response, 200, await service.getInternalTaskRequest(request, decodeURIComponent(match[1])));
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.status || 500;
      sendJson(response, status, { error: status >= 500 ? "Internal task operation requires verification."
        : error instanceof URIError ? "Invalid request path." : error.message,
        ...(error.result ? { result: error.result } : {}) });
    }
    return true;
  };
}
