import { readSupportApplicationBody } from "./support-application-routes.js";

export function createSupportReportRoutes({ service, sendJson, readJsonBody = readSupportApplicationBody }) {
  return async (request, response, url) => {
    const query = url.pathname === "/api/support/time-reports/query";
    const exportFile = url.pathname === "/api/support/time-reports/export";
    const readiness = url.pathname === "/api/support/time-reports";
    if (!query && !exportFile && !readiness) return false;
    if (request.method !== (readiness ? "GET" : "POST")) {
      sendJson(response, 405, { error: "Method not allowed." }); return true;
    }
    if (!service.enabled) { sendJson(response, 503, { error: "ERP Support service is not configured." }); return true; }
    try {
      await service.authorizeTime(request);
      if (readiness) sendJson(response, 200, await service.getReportOptions(request));
      else {
        const body = await readJsonBody(request);
        if (query) sendJson(response, 200, await service.queryTimeReport(request, body));
        else {
          const result = await service.exportTimeReport(request, body);
          response.writeHead(200, { "content-type": result.contentType,
            "content-disposition": 'attachment; filename="' + result.fileName + '"',
            "cache-control": "private, no-store", "x-content-type-options": "nosniff",
            "x-support-report-hash": result.reportHash });
          response.end(result.content);
        }
      }
    } catch (error) {
      const status = error.status || 500;
      sendJson(response, status, { error: status >= 500
        ? "A complete authorized time report is unavailable. Native time, Employee and pending-ledger evidence must all be verified."
        : error.message, complete: false });
    }
    return true;
  };
}
