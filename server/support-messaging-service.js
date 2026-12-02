import { createHash } from "node:crypto";
import { normalizeErpSite } from "./support-work-items.js";
import { createSupportMessageCommands } from "./support-message-commands.js";
import { createSupportWhatsAppReplies } from "./support-whatsapp-replies.js";
import { createSupportEmailReplies, createSupportEmailInboxConsumer } from "./support-email-replies.js";

const fail = (message, status = 422) => Object.assign(new Error(message), { status });
const canonical = (value, max = 500) => typeof value === "string" && value.length > 0 &&
  value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
const senderHash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Single trusted server composition for W06 -> W07 -> W08/W09.
 * It exposes authenticated raw channel entry points, never the common receive
 * method or an HTTP-supplied actor/authority flag.
 */
export function createSupportMessagingService({
  db, erpSite: configuredSite, assignment, identity, transport = {}, clock = Date.now,
  onAssignmentVerified = null, leaseMs = 120000, clarificationMs = 300000,
} = {}) {
  const erpSite = normalizeErpSite(configuredSite);
  if (!db || !assignment || ["execute", "commandStatus", "status"].some(key => typeof assignment[key] !== "function") ||
      !identity || ["verifyAdmin", "resolveSender", "resolveAssignee", "createContext"].some(key => typeof identity[key] !== "function"))
    throw fail("Verified identity and the existing W07 assignment workflow are required.", 503);
  const reviewed = transport.reviewed === true;
  const whatsappSettings = reviewed && transport.whatsapp?.reviewed === true ? transport.whatsapp : null;
  const emailSettings = reviewed && transport.email?.reviewed === true ? transport.email : null;
  const configuredChannel = channel => channel === "whatsapp" ? whatsappSettings : channel === "email" ? emailSettings : null;
  async function trustedContext(scope) {
    if (scope?.erpSite !== erpSite || !canonical(scope.erpUser, 140) ||
        !["WHATSAPP", "EMAIL"].includes(scope.channel)) throw fail("Message command context is invalid.", 403);
    const proof = await identity.verifyAdmin({ ...scope, channel: scope.channel.toLowerCase() });
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser ||
        proof.active !== true || proof.isAdmin !== true) throw fail("Current message Admin authority is unavailable.", 403);
    const ctx = await identity.createContext({ erpSite, erpUser: scope.erpUser,
      channel: scope.channel, messageId: scope.messageId, accountId: scope.accountId,
      senderHash: scope.senderHash, source: "SUPPORT_MESSAGE" });
    if (ctx?.erpSite !== erpSite || ctx.erpUser !== scope.erpUser)
      throw fail("Server-owned assignment context did not preserve the authenticated identity.", 403);
    return ctx;
  }
  const routeDelivery = async (method, scope) => {
    const settings = configuredChannel(scope.channel);
    if (!reviewed || !settings || typeof transport[method] !== "function")
      throw fail("Reviewed Support transport adapter is unavailable.", 503);
    return transport[method]({ ...scope, application: "support", accountId: settings.accountId });
  };
  const messages = createSupportMessageCommands({
    db, erpSite, clock, leaseMs, clarificationMs,
    providers: {
      dispatchEnabled: reviewed && transport.dispatchEnabled === true,
      verifyAdmin: scope => identity.verifyAdmin(scope),
      resolveAssignee: async (scope, query) => identity.resolveAssignee(await trustedContext(scope), query),
      executeAssignment: async (scope, input) => {
        const ctx = await trustedContext(scope);
        const result = await assignment.execute(ctx, input);
        if (result?.verified === true && result.state === "VERIFIED" && typeof onAssignmentVerified === "function")
          await onAssignmentVerified(result);
        return result;
      },
      commandStatus: async (scope, requestId) => {
        const result = await assignment.commandStatus(await trustedContext(scope), requestId);
        if (result?.verified === true && result.state === "VERIFIED" && typeof onAssignmentVerified === "function")
          await onAssignmentVerified(result);
        return result;
      },
      verifyAssignmentEvent: async scope => {
        if (typeof identity.verifyAssignmentEvent !== "function")
          throw fail("Current native assignment event verification is unavailable.", 503);
        return identity.verifyAssignmentEvent(scope);
      },
      verifyRecipient: async scope => {
        if (typeof identity.verifyRecipient !== "function") throw fail("Current recipient eligibility is unavailable.", 503);
        return identity.verifyRecipient(scope);
      },
      prepareDelivery: scope => routeDelivery("prepareDelivery", scope),
      sendDelivery: scope => routeDelivery("sendDelivery", scope),
      reconcileDelivery: scope => routeDelivery("reconcileDelivery", scope),
    },
  });
  const metaConfigured = whatsappSettings && ["wabaId", "phoneNumberId", "webhookSecretRef"]
    .every(key => canonical(whatsappSettings[key], 300));
  const whatsapp = metaConfigured ? createSupportWhatsAppReplies({
    erpSite, commands: messages, account: whatsappSettings,
    providers: {
      resolveSecret: scope => {
        if (typeof transport.resolveSecret !== "function") throw fail("Authorized webhook secret resolver is unavailable.", 503);
        return transport.resolveSecret(scope);
      },
      resolveSender: scope => identity.resolveSender(scope),
      ...(typeof transport.recordWhatsAppReceipt === "function" ? {
        recordReceipt: scope => transport.recordWhatsAppReceipt(scope),
      } : {}),
    },
  }) : null;
  const email = emailSettings ? createSupportEmailReplies({
    erpSite, commands: messages, scope: emailSettings,
    providers: {
      verifyIngress: scope => {
        if (typeof transport.verifyEmailIngress !== "function") throw fail("Trusted email ingress is unavailable.", 503);
        return transport.verifyEmailIngress(scope);
      },
      resolveSender: scope => identity.resolveSender(scope),
    },
  }) : null;
  const inbox = email && transport.inbox?.reviewed === true ? createSupportEmailInboxConsumer({
    db, erpSite, scope: emailSettings, handler: email, clock, leaseMs,
    providers: {
      inspectMailbox: scope => {
        if (typeof transport.inbox.inspectMailbox !== "function") throw fail("Approved inbox reader is unavailable.", 503);
        return transport.inbox.inspectMailbox(scope);
      },
      listPage: scope => {
        if (typeof transport.inbox.listPage !== "function") throw fail("Approved complete inbox pager is unavailable.", 503);
        return transport.inbox.listPage(scope);
      },
    },
  }) : null;
  /**
   * W06 after-receipt hook. Required input comes from the server-owned durable
   * outbound adapter, not a webhook/body claiming a Task or recipient. Call only
   * after W06 has persisted its ACCEPTED/DELIVERED proof in the same database.
   */
  async function registerTicketCreatedReceipt(input) {
    if (!input || !canonical(input.deliveryId) || !canonical(input.providerMessageId) ||
        !canonical(input.senderId, 320) || !/^[a-f0-9]{64}$/.test(input.expectedVersion || ""))
      throw fail("Exact persisted TicketCreated receipt metadata is required.");
    let row;
    try {
      row = db.prepare("SELECT d.*,e.payload_json,e.ticket_id,e.task_id FROM support_ticket_notification_deliveries d " +
        "JOIN support_ticket_notification_events e ON e.erp_site=d.erp_site AND e.event_id=d.event_id " +
        "WHERE d.erp_site=? AND d.delivery_id=?").get(erpSite, input.deliveryId);
    } catch { throw fail("The existing W06 notification ledger is unavailable.", 503); }
    if (!row || !["ACCEPTED", "DELIVERED"].includes(row.status) || row.provider_id !== input.providerMessageId)
      throw fail("TicketCreated provider receipt has not been durably verified.", 409);
    const settings = configuredChannel(row.channel);
    if (!settings) throw fail("Support channel account has not been reviewed.", 503);
    const payload = JSON.parse(row.payload_json);
    if (payload.origin !== "CLIENT_TICKET" || payload.taskId !== row.task_id || payload.ticketId !== row.ticket_id)
      throw fail("TicketCreated payload identity is inconsistent.", 409);
    const ticket = db.prepare("SELECT erp_task_id,customer,company,project_id FROM support_client_tickets WHERE erp_site=? AND ticket_id=?")
      .get(erpSite, row.ticket_id);
    if (!ticket || ticket.erp_task_id !== row.task_id || ticket.customer !== payload.customer ||
        ticket.company !== payload.company || ticket.project_id !== payload.projectId)
      throw fail("Accepted original Support ticket identity is unverified.", 409);
    const sender = await identity.resolveSender({ application: "support", erpSite, channel: row.channel,
      accountId: settings.accountId, senderId: input.senderId });
    if (sender?.verified !== true || sender.erpSite !== erpSite || sender.channel !== row.channel ||
        sender.accountId !== settings.accountId || sender.senderId !== input.senderId || sender.erpUser !== row.erp_user)
      throw fail("The sent alert contact does not map to its original Admin recipient.", 403);
    const ctx = await trustedContext({ erpSite, erpUser: row.erp_user, channel: row.channel.toUpperCase(),
      messageId: row.provider_id, accountId: settings.accountId, senderHash: senderHash(input.senderId) });
    const current = await assignment.status(ctx, row.task_id);
    if (current?.taskId !== row.task_id || current.version !== input.expectedVersion)
      throw fail("The sent alert's assignment version changed before reply activation.", 409);
    // Reconfirm the exact recipient after awaited native status read.
    const fresh = await identity.verifyAdmin({ erpSite, erpUser: row.erp_user, channel: row.channel,
      accountId: settings.accountId, senderHash: senderHash(input.senderId) });
    if (fresh?.verified !== true || fresh.erpSite !== erpSite || fresh.erpUser !== row.erp_user ||
        fresh.active !== true || fresh.isAdmin !== true) throw fail("Alert recipient is no longer an active Admin.", 403);
    return messages.registerAlert({ verified: true, application: "support", erpSite, channel: row.channel,
      accountId: settings.accountId, providerMessageId: row.provider_id, senderId: input.senderId, erpUser: row.erp_user,
      ticketId: row.ticket_id, taskId: row.task_id, expectedVersion: input.expectedVersion,
      expiresMs: input.expiresMs, ...(row.channel === "email" ? { replyToken: input.replyToken } : {}) });
  }
  async function receiveRelayWhatsApp(proof) {
    if (!reviewed || !whatsappSettings || whatsappSettings.relayInboxReviewed !== true ||
        typeof transport.isVerifiedRelayReply !== "function" || !transport.isVerifiedRelayReply(proof) ||
        proof?.source !== "ABIT_RELAY_LOOKUP" || proof.received !== true || proof.application !== "support" ||
        proof.erpSite !== erpSite || proof.accountId !== whatsappSettings.accountId)
      throw fail("An exact server-minted ABiT relay reply proof is required.", 403);
    const sender = await identity.resolveSender({ application: "support", erpSite, channel: "whatsapp",
      accountId: whatsappSettings.accountId, senderId: proof.senderId });
    if (sender?.verified !== true || sender.erpSite !== erpSite || sender.channel !== "whatsapp" ||
        sender.accountId !== whatsappSettings.accountId || sender.senderId !== proof.senderId ||
        sender.erpUser !== proof.erpUser || !transport.isVerifiedRelayReply(proof))
      throw fail("The authenticated relay sender mapping changed.", 403);
    return messages.receive({ authenticated: true, application: "support", erpSite, channel: "whatsapp",
      accountId: whatsappSettings.accountId, erpUser: sender.erpUser, senderId: proof.senderId,
      messageId: proof.messageId, quotedMessageId: proof.quotedMessageId, text: proof.text });
  }

  const unavailable = channel => { throw fail("The reviewed Support " + channel + " adapter is not configured.", 503); };
  return Object.freeze({
    configuration: () => Object.freeze({
      application: "support", erpSite,
      whatsappReady: Boolean(whatsapp && typeof transport.resolveSecret === "function" ||
        whatsappSettings?.relayInboxReviewed && typeof transport.isVerifiedRelayReply === "function"),
      metaWebhookReady: Boolean(whatsapp && typeof transport.resolveSecret === "function"),
      relayInboxReady: Boolean(whatsappSettings?.relayInboxReviewed && typeof transport.isVerifiedRelayReply === "function"),
      emailReady: Boolean(email && typeof transport.verifyEmailIngress === "function"),
      inboxReady: Boolean(inbox && typeof transport.inbox.inspectMailbox === "function" && typeof transport.inbox.listPage === "function"),
      dispatchEnabled: reviewed && transport.dispatchEnabled === true,
      nativeAcceptanceVerified: false,
    }),
    receiveWhatsApp: input => whatsapp ? whatsapp.receive(input) : unavailable("WhatsApp"),
    receiveEmail: input => email ? email.receive(input) : unavailable("email"),
    runInbox: options => inbox ? inbox.run(options) : unavailable("inbox"),
    registerTicketCreatedReceipt, receiveRelayWhatsApp,
    enqueueAssignmentEvent: input => messages.enqueueAssignmentEvent(input),
    processAssignmentEvents: options => messages.processAssignmentEvents(options),
    processReplies: options => messages.processReplies(options),
    processDeliveries: options => messages.processDeliveries(options),
    dispatchDelivery: id => messages.dispatch(id),
    replyStatus: id => messages.status(id),
  });
}
