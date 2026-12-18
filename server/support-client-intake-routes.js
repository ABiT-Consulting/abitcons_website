// W06 preserves the visible Client form and the existing verified 201 response.
// Pending ERP synchronization must use the non-2xx error path: the old Client
// form resets after success, so 202 would incorrectly discard its draft.
const JSON_LIMIT = 70 * 1024 * 1024; // Five 10 MiB files encoded as base64 plus JSON.
export async function readSupportClientIntakeBody(request) {
  if (String(request?.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase() !== "application/json") {
    throw Object.assign(new Error("Use application/json for this request."), { status: 415 });
  }
  const declared = request.headers?.["content-length"];
  if (declared !== undefined && (!/^\d+$/.test(String(declared)) || Number(declared) > JSON_LIMIT)) {
    throw Object.assign(new Error("Support request is too large."), { status: 413 });
  }
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > JSON_LIMIT) throw Object.assign(new Error("Support request is too large."), { status: 413 });
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 }); }
}

export function createSupportClientIntakeRoutes({ service, sendJson, readJsonBody = readSupportClientIntakeBody }) {
  return async (request, response, url) => {
    const collection = url.pathname === "/api/support/tickets";
    const own = url.pathname.match(/^\/api\/support\/ticket-intake\/([^/]+)$/);
    const exceptions = url.pathname === "/api/support/admin/ticket-intake";
    if (!collection && !own && !exceptions) return false;
    if (request.method !== (collection ? "POST" : "GET")) {
      sendJson(response, 405, { error: "Method not allowed." });
      return true;
    }
    if (!service.enabled) {
      sendJson(response, 503, { error: "ERP Support service is not configured." });
      return true;
    }
    try {
      // Authenticate before accepting the attachment body; role and scope are
      // checked again in the service before every native mutation.
      if (collection) {
        await service.authorizeClientIntake(request);
        const result = await service.createTask(request, await readJsonBody(request));
        if (result?.success !== true || result.intake?.state !== "COMPLETE" ||
            !result.task?.erpTaskId || result.task.id !== result.task.erpTaskId ||
            result.intake.taskId !== result.task.erpTaskId) {
          throw Object.assign(new Error("The existing support request requires verification."), { status: 503 });
        }
        sendJson(response, 201, result);
      } else if (own) {
        sendJson(response, 200, await service.getClientIntake(request, decodeURIComponent(own[1])));
      } else {
        const limit = url.searchParams.get("limit"), offset = url.searchParams.get("offset");
        sendJson(response, 200, await service.getClientIntakeExceptions(request, {
          ...(limit === null ? {} : { limit: Number(limit) }),
          ...(offset === null ? {} : { offset: Number(offset) }),
        }));
      }
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.status || 500;
      const authorizedReceipt = status !== 401 && status !== 403 && error.intake && typeof error.intake === "object";
      sendJson(response, status, {
        error: status >= 500 ? "This support request is awaiting ERP verification. Please retry the same request."
          : error instanceof URIError ? "Invalid request path." : error.message,
        ...(authorizedReceipt ? { intake: error.intake } : {}),
        ...(status !== 401 && status !== 403 && error.intakeRecorded === false ? { intakeRecorded: false } : {}),
      });
    }
    return true;
  };
}
