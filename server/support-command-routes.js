import { readSupportApplicationBody } from "./support-application-routes.js";
export function createSupportCommandRoutes({ service, sendJson, readJsonBody = readSupportApplicationBody }) {
  return async (request, response, url) => {
    const base = url.pathname === "/api/support/commands";
    const action = url.pathname.match(/^\/api\/support\/commands\/(interpret|execute)$/);
    const status = url.pathname.match(/^\/api\/support\/commands\/requests\/([A-Za-z0-9_-]{12,90})$/);
    if (!base && !action && !status) return false;
    if (request.method !== (action ? "POST" : "GET")) { sendJson(response, 405, { error: "Method not allowed." }); return true; }
    if (!service.enabled) { sendJson(response, 503, { error: "ERP Support service is not configured.", manualFallback: true }); return true; }
    try {
      await service.authorizeTime(request);
      const value = base ? await service.getCommandOptions(request) : status ? await service.getCommandStatus(request, status[1])
        : action[1] === "interpret" ? await service.interpretCommand(request, await readJsonBody(request))
        : await service.executeCommand(request, await readJsonBody(request));
      sendJson(response, 200, value);
    } catch (error) {
      const status = error.status || 500;
      sendJson(response, status, { error: status >= 500 ? "The command could not be verified. Check its status or use the manual controls."
        : error.message, manualFallback: true });
    }
    return true;
  };
}
