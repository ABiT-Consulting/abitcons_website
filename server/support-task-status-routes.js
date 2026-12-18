import { readSupportJsonBody } from "./support-http-boundary.js";
import { supportTaskStatusPublicError } from "./support-task-status.js";

const fail = (status, message, code) => {
  throw Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
};
export async function readSupportTaskStatusBody(request) {
  if (String(request.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase() !== "application/json") {
    fail(415, "Use application/json for this request.");
  }
  return readSupportJsonBody(request, { maxBytes: 8192 });
}
function listOptions(url) {
  if ([...url.searchParams.keys()].some(key => !["limit", "cursor"].includes(key)) ||
      url.searchParams.getAll("limit").length > 1 || url.searchParams.getAll("cursor").length > 1) {
    fail(422, "The status request query is invalid.", "TASK_STATUS_INPUT_INVALID");
  }
  const rawLimit = url.searchParams.get("limit");
  const cursor = url.searchParams.get("cursor") || null;
  if (rawLimit !== null && (!/^(?:[1-9][0-9]?|100)$/.test(rawLimit)) ||
      cursor !== null && (cursor.length > 1024 || /[\u0000-\u0020\u007f]/u.test(cursor))) {
    fail(422, "The status request query is invalid.", "TASK_STATUS_INPUT_INVALID");
  }
  return { limit: rawLimit === null ? 50 : Number(rawLimit), cursor };
}
const boundaryError = error => {
  const known = supportTaskStatusPublicError(error);
  if (known) return known;
  if (error?.code === "SUPPORT_ROLE_CHANGED" && error.status === 409) {
    return { status: 409, error: "Support access changed. Refresh your workspace.", code: error.code };
  }
  if (error?.code === "SUPPORT_IDENTITY_VERIFICATION_UNAVAILABLE" && error.status === 503) {
    return { status: 503, error: "Support identity verification is temporarily unavailable.", code: error.code };
  }
  if (error instanceof URIError) return { status: 400, error: "Invalid request path." };
  if (error?.status === 401) return { status: 401, error: "Please sign in to access the support portal." };
  if (error?.status === 403) return { status: 403, error: "This account is not permitted to change Task status." };
  if (error?.code === "SUPPORT_REQUEST_JSON_INVALID") return { status: 400, error: "Request body must be valid UTF-8 JSON." };
  if (error?.code === "SUPPORT_REQUEST_BODY_INTERRUPTED") return { status: 400, error: "Request body was interrupted." };
  if (error?.status === 413) return { status: 413, error: "Task status request is too large." };
  if (error?.status === 415) return { status: 415, error: "Use application/json for this request." };
  return { status: 503, error: "Task status is temporarily unavailable." };
};

// This handler never treats a visible control or caller-supplied actor as
// authorization. The current Staff capability is checked before decoding IDs
// or reading any mutation bytes; the service rechecks exact Task scope.
export function createSupportTaskStatusRoutes({ service, sendJson, readJsonBody = readSupportTaskStatusBody }) {
  return async (request, response, url) => {
    const task = url.pathname.match(/^\/api\/support\/tasks\/([^/]+)\/status$/);
    const receipt = url.pathname.match(/^\/api\/support\/task-status\/requests\/([^/]+)$/);
    const collection = url.pathname === "/api/support/task-status/requests";
    if (!task && !receipt && !collection) return false;
    if (!["GET", ...(task ? ["POST"] : [])].includes(request.method)) {
      sendJson(response, 405, { error: "Method not allowed." }); return true;
    }
    if (!service.enabled || typeof service.authorizeTaskStatus !== "function") {
      sendJson(response, 503, { error: "Task status is not configured." }); return true;
    }
    try {
      await service.authorizeTaskStatus(request);
      if (collection) {
        sendJson(response, 200, await service.listTaskStatusRequests(request, listOptions(url)));
      } else if (receipt) {
        sendJson(response, 200, await service.getTaskStatusRequest(request, decodeURIComponent(receipt[1])));
      } else if (request.method === "GET") {
        sendJson(response, 200, await service.getTaskStatusOptions(request, decodeURIComponent(task[1])));
      } else {
        const taskId = decodeURIComponent(task[1]);
        const result = await service.changeTaskStatus(request, taskId, await readJsonBody(request));
        if (!result || result.receipt?.version !== 1 || !Number.isInteger(result.httpStatus)) {
          fail(503, "Task status result could not be verified.");
        }
        if (result.httpStatus === 200 || result.httpStatus === 202) {
          sendJson(response, result.httpStatus, { receipt: result.receipt,
            ...(result.httpStatus === 202 ? { code: "TASK_STATUS_AWAITING_READBACK" } : {}) });
        } else {
          const safe = supportTaskStatusPublicError({ code: result.code, status: result.httpStatus });
          if (!safe) fail(503, "Task status result could not be verified.");
          sendJson(response, safe.status, { error: safe.error, code: safe.code, receipt: result.receipt });
        }
      }
    } catch (error) {
      const { status, ...body } = boundaryError(error);
      sendJson(response, status, body);
    }
    return true;
  };
}
