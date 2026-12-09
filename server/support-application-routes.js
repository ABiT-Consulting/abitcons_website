// Staff application governance. The JSON limit is intentionally smaller than
// Client attachment intake; neither route changes the existing Client form.
export async function readSupportApplicationBody(request) {
  if (String(request.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase() !== "application/json") {
    throw Object.assign(new Error("Use application/json for this request."), { status: 415 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > 65536) throw Object.assign(new Error("Application request is too large."), { status: 413 });
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 }); }
}

export function createSupportApplicationRoutes({ service, sendJson, readJsonBody = readSupportApplicationBody }) {
  return async (request, response, url) => {
    const collection = url.pathname === "/api/support/applications";
    const applicationMatch = url.pathname.match(/^\/api\/support\/applications\/([^/]+)$/);
    const taskMatch = url.pathname.match(/^\/api\/support\/tasks\/([^/]+)\/application$/);
    if (!collection && !applicationMatch && !taskMatch) return false;
    const allowed = collection ? ["GET", "POST"] : applicationMatch ? ["PATCH"] : ["GET", "PATCH"];
    if (!allowed.includes(request.method)) {
      sendJson(response, 405, { error: "Method not allowed." });
      return true;
    }
    if (!service.enabled) {
      sendJson(response, 503, { error: "ERP Support service is not configured." });
      return true;
    }
    try {
      if (collection && request.method === "GET") {
        sendJson(response, 200, await service.listApplications(request));
      } else if (collection) {
        sendJson(response, 201, await service.createApplication(request, await readJsonBody(request)));
      } else if (applicationMatch) {
        sendJson(response, 200, await service.updateApplication(request,
          decodeURIComponent(applicationMatch[1]), await readJsonBody(request)));
      } else if (request.method === "GET") {
        sendJson(response, 200, await service.getTaskApplication(request, decodeURIComponent(taskMatch[1])));
      } else {
        sendJson(response, 200, await service.updateTaskApplication(request,
          decodeURIComponent(taskMatch[1]), await readJsonBody(request)));
      }
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.status || 500;
      sendJson(response, status, { error: status >= 500 ? "Support application settings are temporarily unavailable."
        : error instanceof URIError ? "Invalid request path." : error.message });
    }
    return true;
  };
}
