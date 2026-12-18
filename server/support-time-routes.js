import { readSupportApplicationBody } from "./support-application-routes.js";
export function createSupportTimeRoutes({ service, sendJson, readJsonBody = readSupportApplicationBody }) {
  return async (request, response, url) => {
    const collection = url.pathname === "/api/support/time";
    const mode = url.pathname.match(/^\/api\/support\/time\/(shared|independent|manual)$/);
    const multiAction = url.pathname.match(/^\/api\/support\/time\/(shared|manual)\/([^/]+)\/(pause|resume|stop|reconcile|retry)$/);
    const action = url.pathname.match(/^\/api\/support\/time\/([^/]+)\/(pause|resume|stop|reconcile)$/);
    if (!collection && !action && !mode && !multiAction) return false;
    if (!(collection ? ["GET","POST"] : ["POST"]).includes(request.method)) {
      sendJson(response, 405, { error: "Method not allowed." }); return true;
    }
    if (!service.enabled) { sendJson(response, 503, { error: "ERP Support service is not configured." }); return true; }
    try {
      await service.authorizeTime(request);
      const result = mode ? await service.multiTimeCommand(request, mode[1], await readJsonBody(request))
        : multiAction ? await service.multiTimeAction(request, multiAction[1], decodeURIComponent(multiAction[2]), multiAction[3], await readJsonBody(request))
        : collection ? request.method === "GET" ? await service.getTimeState(request)
        : await service.startTime(request, await readJsonBody(request))
        : await service.timeAction(request, decodeURIComponent(action[1]), action[2], await readJsonBody(request));
      sendJson(response, 200, result);
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.status || 500;
      sendJson(response, status, { error: status >= 500 ? "Time tracking is unavailable or requires native ERP verification."
        : error instanceof URIError ? "Invalid timer path." : error.message,
        ...(error.timer ? { timer: error.timer } : {}), ...(error.manual ? { manual: error.manual } : {}) });
    }
    return true;
  };
}
