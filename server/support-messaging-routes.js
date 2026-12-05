const readSettingsBody = async request => {
  if (request.headers?.["content-encoding"] && request.headers["content-encoding"] !== "identity")
    throw Object.assign(new Error("Encoded settings bodies are not accepted."), { status: 415 });
  if (String(request.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase() !== "application/json")
    throw Object.assign(new Error("Use a JSON settings request."), { status: 415 });
  let size = 0; const chunks = [];
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > 4096) throw Object.assign(new Error("Settings request is too large."), { status: 413 });
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Invalid settings JSON."), { status: 400 }); }
};

export function createSupportMessagingRoutes({ service, sendJson }) {
  return async (request, response, url) => {
    const webhook = url.pathname === "/api/support/messaging/whatsapp";
    const readiness = url.pathname === "/api/support/admin/messaging";
    const settings = url.pathname === "/api/support/admin/messaging/settings";
    if (!webhook && !readiness && !settings) return false;
    const allowed = settings ? ["GET", "PUT"] : webhook ? ["POST"] : ["GET"];
    if (!allowed.includes(request.method)) {
      sendJson(response, 405, { error: "Method not allowed." }); return true;
    }
    if (!service.enabled) { sendJson(response, 503, { error: "ERP Support service is not configured." }); return true; }
    try {
      if (settings) {
        const get = typeof service.messagingSettings?.get === "function"
          ? value => service.messagingSettings.get(value)
          : typeof service.getMessagingSettings === "function" ? value => service.getMessagingSettings(value) : null;
        const update = typeof service.messagingSettings?.update === "function"
          ? (value, body) => service.messagingSettings.update(value, body)
          : typeof service.updateMessagingSettings === "function" ? (value, body) => service.updateMessagingSettings(value, body) : null;
        if (!get || !update) throw Object.assign(new Error("Messaging settings are not configured."), { status: 503 });
        if (typeof response.setHeader === "function") response.setHeader("Cache-Control", "no-store");
        if (request.method === "GET") sendJson(response, 200, await get(request));
        else {
          // Authenticate before consuming the bounded body; update rechecks current Admin authority.
          await get(request);
          sendJson(response, 200, await update(request, await readSettingsBody(request)));
        }
      } else if (readiness) sendJson(response, 200, await service.getMessagingState(request));
      else {
        if (!service.messagingReadiness().whatsappReady) {
          sendJson(response, 503, { error: "The reviewed Support WhatsApp ingress is not configured." }); return true;
        }
        if (request.headers?.["content-encoding"] && request.headers["content-encoding"] !== "identity") {
          sendJson(response, 415, { error: "Encoded webhook bodies are not accepted." }); return true;
        }
        let size = 0; const chunks = [];
        for await (const chunk of request) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += bytes.length;
          if (size > 256 * 1024) throw Object.assign(new Error("Webhook is too large."), { status: 413 });
          chunks.push(bytes);
        }
        const result = await service.receiveWhatsApp({ rawBody: Buffer.concat(chunks),
          signature: request.headers?.["x-hub-signature-256"] });
        sendJson(response, 200, result);
      }
    } catch (error) {
      const status = error.status || 500;
      sendJson(response, status, { error: status >= 500 ? "Support messaging requires verified configuration or ERP readback." : error.message,
        ...(settings && typeof error.code === "string" && /^SUPPORT_MESSAGING_[A-Z_]+$/.test(error.code) ? { code: error.code } : {}) });
    }
    return true;
  };
}
