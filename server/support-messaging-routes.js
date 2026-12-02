export function createSupportMessagingRoutes({ service, sendJson }) {
  return async (request, response, url) => {
    const webhook = url.pathname === "/api/support/messaging/whatsapp";
    const readiness = url.pathname === "/api/support/admin/messaging";
    if (!webhook && !readiness) return false;
    if (request.method !== (webhook ? "POST" : "GET")) {
      sendJson(response, 405, { error: "Method not allowed." }); return true;
    }
    if (!service.enabled) { sendJson(response, 503, { error: "ERP Support service is not configured." }); return true; }
    try {
      if (readiness) sendJson(response, 200, await service.getMessagingState(request));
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
      sendJson(response, status, { error: status >= 500 ? "Support messaging requires verified configuration or ERP readback." : error.message });
    }
    return true;
  };
}
