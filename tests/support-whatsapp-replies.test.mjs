import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createSupportWhatsAppReplies, verifySupportWhatsAppSignature } from "../server/support-whatsapp-replies.js";

const SITE = "https://wa-erp.test", SECRET = "synthetic-webhook-key-not-a-live-credential";
const account = { reviewed: true, application: "support", accountId: "support-wa",
  wabaId: "waba-support", phoneNumberId: "phone-support", webhookSecretRef: "test/support/hmac" };
function envelope(message = {}, scope = {}) {
  return { object: "whatsapp_business_account", entry: [{ id: scope.wabaId || account.wabaId, changes: [
    { field: "messages", value: { metadata: { phone_number_id: scope.phoneNumberId || account.phoneNumberId },
      messages: [{ id: "wamid-inbound", from: "971500000001", type: "text", text: { body: "assign to Kamran" },
        context: { id: "wamid-sent" }, ...message }] } },
  ] }] };
}
function encoded(body) {
  const rawBody = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  return { rawBody, signature: "sha256=" + createHmac("sha256", SECRET).update(rawBody).digest("hex") };
}
function fixture(options = {}) {
  const state = { calls: [], secretLookups: [], senderLookups: [], receipts: [], secret: SECRET, senderHook: null };
  const commands = { receive: async input => { state.calls.push(input); return { replyId: "reply-" + input.messageId, state: "VERIFIED" }; } };
  const providers = {
    resolveSecret: async input => { state.secretLookups.push(input); return state.secret; },
    resolveSender: async scope => {
      state.senderLookups.push(scope);
      return state.senderHook ? state.senderHook(scope) : { verified: true, ...scope, erpUser: "admin@wa.test" };
    },
    recordReceipt: async input => { state.receipts.push(input); return { verified: true }; },
    ...options.providers,
  };
  const handler = createSupportWhatsAppReplies({ erpSite: SITE, commands, account: { ...account, ...options.account },
    providers, maximumBytes: options.maximumBytes || 256 * 1024 });
  return { handler, state, providers, commands };
}

test("Hafilat-compatible raw HMAC uses exact bytes and constant-time comparison", () => {
  const valid = encoded(envelope());
  assert.equal(verifySupportWhatsAppSignature(valid.rawBody, valid.signature, SECRET), true);
  for (const signature of [undefined, "sha1=abc", "sha256=zz", valid.signature.replace(/.$/, value => value === "0" ? "1" : "0")])
    assert.equal(verifySupportWhatsAppSignature(valid.rawBody, signature, SECRET), false);
  assert.equal(verifySupportWhatsAppSignature(Buffer.concat([valid.rawBody, Buffer.from(" ")]), valid.signature, SECRET), false);
  assert.equal(verifySupportWhatsAppSignature(valid.rawBody, valid.signature, "other"), false);
});

test("unsigned or malformed body never maps a sender or executes a command", async () => {
  const f = fixture();
  await assert.rejects(f.handler.receive({ rawBody: Buffer.from("{}"), signature: "sha256=" + "0".repeat(64) }), error => error.status === 401);
  await assert.rejects(f.handler.receive(encoded("{not-json")), error => error.status === 400);
  await assert.rejects(f.handler.receive(encoded({ object: "unexpected", entry: [] })), error => error.status === 400);
  assert.equal(f.state.senderLookups.length, 0); assert.equal(f.state.calls.length, 0);
});

test("verified exact Support account and sender bind the shared command boundary", async () => {
  const f = fixture(), result = await f.handler.receive(encoded(envelope()));
  assert.equal(result.processed, 1); assert.equal(f.state.calls.length, 1);
  assert.deepEqual(f.state.calls[0], { authenticated: true, application: "support", erpSite: SITE,
    channel: "whatsapp", accountId: "support-wa", erpUser: "admin@wa.test", messageId: "wamid-inbound",
    senderId: "971500000001", quotedMessageId: "wamid-sent", text: "assign to Kamran" });
  assert.deepEqual(f.state.secretLookups[0], { application: "support", erpSite: SITE,
    accountId: "support-wa", reference: "test/support/hmac", purpose: "whatsapp-webhook-hmac" });
  assert.equal(JSON.stringify(result).includes(SECRET), false);
});

test("Hafilat and foreign provider scopes remain untouched, even in a mixed signed envelope", async () => {
  const f = fixture(), body = envelope();
  body.entry.unshift(...envelope({ id: "hafilat-inbound" }, { wabaId: "hafilat-waba", phoneNumberId: "hafilat-phone" }).entry);
  const result = await f.handler.receive(encoded(body));
  assert.equal(result.processed, 1); assert.equal(result.ignoredScopes, 1);
  assert.equal(f.state.calls.some(c => c.messageId === "hafilat-inbound"), false);
  const foreign = await f.handler.receive(encoded(envelope({}, { phoneNumberId: "wrong-phone" })));
  assert.equal(foreign.processed, 0); assert.equal(foreign.ignoredScopes, 1);
});

test("matching namespace with unknown content fails before processing a partial batch", async () => {
  const f = fixture(), body = envelope();
  body.entry[0].changes.push({ field: "unexpected", value: { metadata: { phone_number_id: account.phoneNumberId } } });
  await assert.rejects(f.handler.receive(encoded(body)), error => error.status === 400);
  assert.equal(f.state.calls.length, 0);
});

test("unverified sender or sender/account identity mismatch never reaches W07", async () => {
  const f = fixture();
  for (const wrong of [{ verified: false }, { erpSite: "https://other.test" }, { accountId: "other" },
    { channel: "email" }, { senderId: "971500000002" }, { erpUser: "" }]) {
    f.state.senderHook = scope => ({ verified: true, ...scope, erpUser: "admin@wa.test", ...wrong });
    await assert.rejects(f.handler.receive(encoded(envelope())), error => error.status === 403);
  }
  assert.equal(f.state.calls.length, 0);
});

test("missing quote is passed as missing without newest-message fallback", async () => {
  const f = fixture();
  await f.handler.receive(encoded(envelope({ context: undefined })));
  assert.equal(f.state.calls[0].quotedMessageId, null);
});

test("forwarded text, media and reactions cannot become assignment text", async () => {
  const f = fixture();
  for (const extra of [
    { context: { id: "wamid-sent", forwarded: true } },
    { context: { id: "wamid-sent", frequently_forwarded: true } },
    { type: "image", image: { caption: "assign to Kamran" } },
    { type: "reaction", reaction: { emoji: "assign to Kamran" } },
  ]) await f.handler.receive(encoded(envelope(extra)));
  assert.equal(f.state.calls.every(c => c.text === ""), true);
});

test("duplicate IDs in one provider batch dedupe only identical content", async () => {
  const f = fixture(), body = envelope(), messages = body.entry[0].changes[0].value.messages;
  messages.push(structuredClone(messages[0]));
  assert.equal((await f.handler.receive(encoded(body))).processed, 1);
  messages[1].text.body = "assign to Other";
  await assert.rejects(f.handler.receive(encoded(body)), error => error.status === 409);
  assert.equal(f.state.calls.length, 1);
});

test("bounded body and invalid sender identities reject before business processing", async () => {
  const f = fixture({ maximumBytes: 1024 });
  await assert.rejects(f.handler.receive(encoded(envelope({ text: { body: "x".repeat(1500) } }))), error => error.status === 413);
  await assert.rejects(f.handler.receive(encoded(envelope({ from: "invalid contact" }))), error => error.status === 422);
  assert.equal(f.state.calls.length, 0);
});

test("only authenticated exact Support receipt scope enters outbound receipt adapter", async () => {
  const f = fixture(), body = envelope();
  const value = body.entry[0].changes[0].value;
  delete value.messages;
  value.statuses = [{ id: "sent-provider-1", status: "delivered", recipient_id: "971500000001" }];
  const result = await f.handler.receive(encoded(body));
  assert.equal(result.routedReceipts, 1); assert.equal(result.processed, 0);
  assert.deepEqual(f.state.receipts[0], { authenticated: true, application: "support", erpSite: SITE,
    accountId: "support-wa", channel: "whatsapp", providerId: "sent-provider-1", status: "delivered", recipientId: "971500000001" });
});

test("settings cannot activate a generic/unreviewed Hafilat route or omit authorized secret reference", () => {
  for (const bad of [{ reviewed: false }, { application: "hafilat" }, { webhookSecretRef: "" }, { phoneNumberId: "" }])
    assert.throws(() => fixture({ account: bad }), error => error.status === 503);
});
