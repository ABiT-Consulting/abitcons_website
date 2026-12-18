import { readSupportApplicationBody } from "./support-application-routes.js";

export function createSupportAssignmentRoutes({ service, sendJson, readJsonBody = readSupportApplicationBody }) {
  return async (request, response, url) => {
    const options = url.pathname === "/api/support/admin/assignment-options";
    const task = url.pathname.match(/^\/api\/support\/tasks\/([^/]+)\/assignment$/);
    const receipt = url.pathname.match(/^\/api\/support\/admin\/assignment-requests\/([^/]+)$/);
    if (!options && !task && !receipt) return false;
    if (!["GET", ...(task ? ["POST"] : [])].includes(request.method)) {
      sendJson(response, 405, { error: "Method not allowed." }); return true;
    }
    if (!service.enabled) {
      sendJson(response, 503, { error: "ERP Support service is not configured." }); return true;
    }
    try {
      // Authorize before reading a mutation body, including direct task IDs.
      await service.authorizeAssignment(request);
      if (options) sendJson(response, 200, await service.getAssignmentOptions(request));
      else if (receipt) sendJson(response, 200, await service.getAssignmentRequest(request, decodeURIComponent(receipt[1])));
      else if (request.method === "GET") sendJson(response, 200, await service.getAssignmentState(request, decodeURIComponent(task[1])));
      else {
        const result = await service.assignTask(request, decodeURIComponent(task[1]), await readJsonBody(request));
        if (result?.verified !== true || result.state !== "VERIFIED" || !result.nativeToDoId || !result.eventId) {
          sendJson(response, 503, { error: "Assignment is pending native ERP verification.", assignment: result });
        } else sendJson(response, 200, result);
      }
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.status || 500;
      sendJson(response, status, { error: status >= 500 ? "Assignment is pending native ERP verification."
        : error instanceof URIError ? "Invalid request path." : error.message,
        ...(error.assignment ? { assignment: error.assignment } : {}) });
    }
    return true;
  };
}
