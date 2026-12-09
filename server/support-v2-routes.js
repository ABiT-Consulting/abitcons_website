import { supportPersonalReadOptions } from "./support-assignment-catalog.js";
import { createSupportSpeechRoutes } from "./support-speech.js";
import { createSupportPlatformRoutes } from "./support-platforms.js";
import { createSupportCommandRoutes } from "./support-command-routes.js";
import { createSupportReportRoutes } from "./support-report-routes.js";
import { createSupportMessagingRoutes } from "./support-messaging-routes.js";
import { createSupportTimeRoutes } from "./support-time-routes.js";
import { createSupportAssignmentRoutes } from "./support-assignment-routes.js";
import { createSupportTaskStatusRoutes } from "./support-task-status-routes.js";
import { createSupportClientIntakeRoutes } from "./support-client-intake-routes.js";
import { createSupportInternalRoutes } from "./support-internal-routes.js";
import { createSupportApplicationRoutes } from "./support-application-routes.js";
// Only these server-classified workspace outcomes are part of the browser
// recovery contract. Never expose arbitrary upstream codes or error metadata.
const workspaceErrorStatuses = new Map([
  ["SUPPORT_ROLE_CHANGED", 409],
  ["SUPPORT_IDENTITY_VERIFICATION_UNAVAILABLE", 503],
]);
export function supportWorkspaceErrorFields(error) {
  return workspaceErrorStatuses.has(error?.code) && workspaceErrorStatuses.get(error.code) === error.status
    ? { code: error.code } : {};
}

// All route responses pass through the same authenticated service policy.
// No file-system path, ERP credential or upstream File URL is sent to the client.
export function createSupportV2Routes({ service, sendJson, readJsonBody }) {
  const speechRoutes = service.speech ? createSupportSpeechRoutes({ service: service.speech, sendJson }) : null;
  const platformRoutes = service.platforms ? createSupportPlatformRoutes({ service: service.platforms, sendJson }) : null;
  const commandRoutes = createSupportCommandRoutes({ service, sendJson, readJsonBody });
  const reportRoutes = createSupportReportRoutes({ service, sendJson, readJsonBody });
  const messagingRoutes = createSupportMessagingRoutes({ service, sendJson });
  const timeRoutes = createSupportTimeRoutes({ service, sendJson, readJsonBody });
  const assignmentRoutes = createSupportAssignmentRoutes({ service, sendJson, readJsonBody });
  const taskStatusRoutes = createSupportTaskStatusRoutes({ service, sendJson, readJsonBody });
  const clientIntakeRoutes = createSupportClientIntakeRoutes({ service, sendJson, readJsonBody });
  const applicationRoutes = createSupportApplicationRoutes({ service, sendJson, readJsonBody });
  const internalRoutes = createSupportInternalRoutes({ service, sendJson, readJsonBody });
  const isReadRoute = path => path === "/api/support/my-tasks" || path === "/api/support/tasks" ||
    path === "/api/support/tasks/export" || /^\/api\/support\/tasks\/[^/]+(?:\/attachments(?:\/[^/]+\/content)?)?$/.test(path);
  return async (request, response, url) => {
    if (speechRoutes && await speechRoutes(request, response, url)) return true;
    if (!speechRoutes && ["/api/support/speech", "/api/support/speech/transcribe"].includes(url.pathname)) {
      sendJson(response, 503, { error: "Support speech is not configured. Use text." }); return true;
    }
    if (platformRoutes && await platformRoutes(request, response, url)) return true;
    if (!platformRoutes && (url.pathname === "/api/support/platforms" || url.pathname.startsWith("/support-dev/"))) {
      sendJson(response, 503, { error: "Support installation is not configured." }); return true;
    }
    if (await clientIntakeRoutes(request, response, url)) return true;
    if (await assignmentRoutes(request, response, url)) return true;
    if (await taskStatusRoutes(request, response, url)) return true;
    if (await timeRoutes(request, response, url)) return true;
    if (await reportRoutes(request, response, url)) return true;
    if (await commandRoutes(request, response, url)) return true;
    if (await messagingRoutes(request, response, url)) return true;
    if (await internalRoutes(request, response, url)) return true;
    if (await applicationRoutes(request, response, url)) return true;
    if (!isReadRoute(url.pathname)) return false;
    if (request.method !== "GET") {
      sendJson(response, 405, { error: "Method not allowed." });
      return true;
    }
    if (!service.enabled) {
      sendJson(response, 503, { error: "ERP Support service is not configured." });
      return true;
    }
    try {
      const options = { query: url.searchParams.get("q") || "" };
      if (url.pathname === "/api/support/my-tasks") {
        sendJson(response, 200, await service.myTasks(request, supportPersonalReadOptions(url)));
      } else if (url.pathname === "/api/support/tasks") {
        sendJson(response, 200, await service.taskList(request, options));
      } else if (url.pathname === "/api/support/tasks/export") {
        const file = await service.exportTasks(request, options);
        response.writeHead(200, { "content-type": file.contentType,
          "content-disposition": 'attachment; filename="support-tasks.csv"',
          "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
        response.end(file.content);
      } else {
        const match = url.pathname.match(/^\/api\/support\/tasks\/([^/]+)(?:\/attachments(?:\/([^/]+)\/content)?)?$/);
        const taskId = decodeURIComponent(match[1]);
        if (match[2]) {
          const file = await service.downloadAttachment(request, taskId, decodeURIComponent(match[2]));
          response.writeHead(200, { "content-type": "application/octet-stream",
            "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.fileName),
            "cache-control": "private, no-store", "x-content-type-options": "nosniff",
            "content-security-policy": "sandbox" });
          response.end(file.bytes);
        } else if (url.pathname.endsWith("/attachments")) {
          sendJson(response, 200, await service.getTaskAttachments(request, taskId));
        } else {
          sendJson(response, 200, await service.getTask(request, taskId));
        }
      }
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.status || 500;
      sendJson(response, status, { error: status >= 500 ? "Support service is temporarily unavailable."
        : error instanceof URIError ? "Invalid request path." : error.message,
        ...supportWorkspaceErrorFields(error) });
    }
    return true;
  };
}
