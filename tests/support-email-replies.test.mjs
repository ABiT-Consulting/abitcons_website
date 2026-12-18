import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createSupportEmailReplies, createSupportEmailInboxConsumer, extractSupportEmailCommand } from "../server/support-email-replies.js";

const SITE = "https://email-erp.test", ADMIN = "admin@email.test", TOKEN = "AbCd".repeat(12);
const scope = { reviewed: true, application: "support", accountId: "support-email", inboxId: "support-replies",
  folder: "Support Replies", consumerId: "support-v2-only", ingressRef: "test/support/ingress",
  replyDomain: "replies.example.test", replyLocalPart: "support-reply" };
const sha = raw => createHash("sha256").update(raw).digest("hex");
const message = extra => ({ messageId: "<inbound-1@email.test>", from: ADMIN,
  envelopeTo: "support-reply+" + TOKEN + "@replies.example.test", inReplyTo: "<outbound-1@email.test>",
  references: ["<outbound-1@email.test>"], subject: "Re: Support ticket", textBody: "assign to Kamran",
  headers: { "Auto-Submitted": "no" }, ...extra });
function fixture(options = {}) {
  const state = { calls: [], ingressCalls: [], senderCalls: [], proofHook: null, senderHook: null };
  const commands = { receive: async input => {
    state.calls.push(input);
    return { replyId: "reply-" + input.messageId, state: input.text ? "VERIFIED" : "REJECTED" };
  } };
  const providers = {
    verifyIngress: async request => {
      state.ingressCalls.push(request);
      const proof = { verified: true, ...scope, erpSite: SITE, bodySha256: sha(request.rawMessage),
        senderAuthenticated: true, authenticatedSender: ADMIN, message: JSON.parse(request.rawMessage.toString()) };
      return state.proofHook ? state.proofHook(proof) : proof;
    },
    resolveSender: async request => {
      state.senderCalls.push(request);
      return state.senderHook ? state.senderHook(request) : { verified: true, ...request, erpUser: ADMIN };
    },
    ...options.providers,
  };
  const handler = createSupportEmailReplies({ erpSite: SITE, commands, scope: { ...scope, ...options.scope }, providers });
  return { state, handler, providers, receive: extra => handler.receive({ rawMessage: Buffer.from(JSON.stringify(message(extra))),
    transportContext: { trustedRoute: "synthetic-only" } }) };
}

test("email parser extracts newest authored command and removes quoted history and signature", () => {
  for (const body of [
    "assign to Kamran\n\nOn Tue, Someone wrote:\n> assign to Other",
    "assign to Kamran\n\n-- \nOld signature assign to Other",
    "assign to Kamran\nThanks,\nAdmin",
    "assign to Kamran\n-----Original Message-----\nFrom: Other\nassign to Other",
    "assign to Kamran\nFrom: Other\nassign to Other",
  ]) assert.equal(extractSupportEmailCommand({ textBody: body, from: ADMIN }).text, "assign to Kamran");
  assert.equal(extractSupportEmailCommand({ textBody: "> assign to Kamran", from: ADMIN }).text, "");
  assert.equal(extractSupportEmailCommand({ textBody: "On Tue, Someone wrote:\nassign to Kamran", from: ADMIN }).text, "");
});

test("forwarded commands, bounce, automated reply and self ACK cannot assign", () => {
  for (const extra of [
    { subject: "Fwd: ticket" }, { subject: "FW: ticket" }, { hasForwardedAttachment: true },
    { textBody: "---------- Forwarded message ---------\nassign to Kamran" },
    { headers: { "Auto-Submitted": "auto-replied" } }, { headers: { "X-Support-Ack": "1" } },
    { headers: { "Return-Path": "<>" } }, { headers: { "Precedence": "bulk" } },
    { headers: { "List-ID": "<list@example.test>" } }, { headers: { "Content-Type": "multipart/report; report-type=delivery-status" } },
    { from: "mailer-daemon@example.test" }, { headers: { "X-Auto-Response-Suppress": "All" } },
  ]) assert.equal(extractSupportEmailCommand({ textBody: "assign to Kamran", from: ADMIN, ...extra }).text, "");
  assert.equal(extractSupportEmailCommand({ textBody: undefined, from: ADMIN }).reason, "PLAIN_TEXT_REQUIRED");
});

test("forged duplicate security headers are rejected rather than picking one", () => {
  assert.throws(() => extractSupportEmailCommand({ textBody: "assign to Kamran",
    headers: { "Auto-Submitted": "no", "auto-submitted": "auto-generated" } }), error => error.status === 422);
  assert.throws(() => extractSupportEmailCommand({ textBody: "assign to Kamran",
    headers: { From: "admin@example.test\nX-Other: forged" } }), error => error.status === 422);
});

test("trusted exact raw ingress, authenticated sender, recipient token and thread enter common command", async () => {
  const f = fixture(), result = await f.receive();
  assert.equal(result.state, "VERIFIED"); assert.equal(f.state.calls.length, 1);
  assert.deepEqual(f.state.calls[0], { authenticated: true, application: "support", erpSite: SITE,
    channel: "email", accountId: scope.accountId, messageId: "<inbound-1@email.test>", senderId: ADMIN, erpUser: ADMIN,
    quotedMessageId: "<outbound-1@email.test>", replyToken: TOKEN, text: "assign to Kamran" });
  assert.equal(f.state.ingressCalls[0].reference, scope.ingressRef);
  assert.equal(f.state.ingressCalls[0].folder, "Support Replies");
});

test("Authentication-Results/From supplied by an email do not substitute for ingress authentication", async () => {
  const f = fixture();
  for (const wrong of [{ verified: false }, { senderAuthenticated: false }, { bodySha256: "0".repeat(64) },
    { erpSite: "https://other.test" }, { accountId: "other" }, { folder: "INBOX" },
    { consumerId: "hafilat" }, { application: "hafilat" }]) {
    f.state.proofHook = proof => ({ ...proof, ...wrong });
    await assert.rejects(f.receive({ headers: { "Authentication-Results": "spf=pass; dkim=pass; dmarc=pass" } }),
      error => error.status === 401);
  }
  assert.equal(f.state.calls.length, 0);
});

test("authenticated sender must match canonical author and current ERP mapping", async () => {
  const f = fixture();
  await assert.rejects(f.receive({ from: "forged@email.test" }), error => error.status === 403);
  f.state.senderHook = request => ({ verified: true, ...request, senderId: "other@email.test", erpUser: ADMIN });
  await assert.rejects(f.receive(), error => error.status === 403);
  assert.equal(f.state.calls.length, 0);
});

test("Reply-To token namespace, exact message IDs and matching thread headers are mandatory", async () => {
  const f = fixture();
  for (const bad of [
    { envelopeTo: "support-reply+" + TOKEN + "@hafilat.test" },
    { envelopeTo: "hafilat+" + TOKEN + "@replies.example.test" },
    { envelopeTo: "support-reply+short@replies.example.test" },
    { messageId: "not-message-id" }, { inReplyTo: ["<one@email.test>", "<two@email.test>"] },
    { inReplyTo: "<one@email.test>", references: ["<two@email.test>"] },
  ]) await assert.rejects(f.receive(bad), error => [403, 409, 422].includes(error.status));
  assert.equal(f.state.calls.length, 0);
});

test("References-only correlation uses exact last ID and never subject/most-recent fallback", async () => {
  const f = fixture();
  await f.receive({ inReplyTo: undefined, references: ["<older@email.test>", "<outbound-1@email.test>"] });
  assert.equal(f.state.calls[0].quotedMessageId, "<outbound-1@email.test>");
  await f.receive({ messageId: "<other@email.test>", inReplyTo: undefined, references: [], subject: "TASK-VERY-IMPORTANT" });
  assert.equal(f.state.calls[1].quotedMessageId, null);
});

test("HTML-only, old quote and auto-generated messages reach no authored assignment command", async () => {
  const f = fixture();
  for (const extra of [
    { textBody: undefined, htmlBody: "<p>assign to Kamran</p>" },
    { textBody: "> assign to Kamran" }, { headers: { "Auto-Submitted": "auto-replied" } },
    { subject: "Fwd: task" },
  ]) assert.equal((await f.receive(extra)).state, "REJECTED");
  assert.equal(f.state.calls.every(c => c.text === ""), true);
});

test("unreviewed/default/fallback mailbox configuration is refused", () => {
  for (const bad of [{ reviewed: false }, { application: "hafilat" }, { folder: "" }, { inboxId: "" },
    { consumerId: "" }, { ingressRef: "" }])
    assert.throws(() => fixture({ scope: bad }), error => error.status === 503);
});

function inboxFixture(t, options = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const state = { now: 1000, uidValidity: 20, records: [], delivered: [], business: new Set(),
    inspectHook: null, pageHook: null, handleHook: null, seenMutations: 0 };
  const proof = () => ({ verified: true, ...scope, erpSite: SITE });
  const providers = {
    inspectMailbox: async request => state.inspectHook ? state.inspectHook(request) :
      ({ ...proof(), uidValidity: state.uidValidity }),
    listPage: async request => {
      if (state.pageHook) return state.pageHook(request);
      const all = state.records.filter(r => r.uid > request.afterUid);
      return { ...proof(), uidValidity: state.uidValidity, complete: true,
        messages: all.slice(0, request.pageSize), hasMore: all.length > request.pageSize };
    },
  };
  const handler = { receive: async input => {
    const id = input.rawMessage.toString();
    state.delivered.push(id);
    if (state.handleHook) return state.handleHook(input, id);
    state.business.add(id);
    return { replyId: "reply-" + id, state: "VERIFIED" };
  } };
  const make = () => createSupportEmailInboxConsumer({ db, erpSite: SITE, scope, providers, handler,
    clock: () => state.now, leaseMs: options.leaseMs || 1000 });
  const record = (uid, id = "mail-" + uid) => ({ uid, rawMessage: Buffer.from(id), transportContext: { synthetic: true } });
  return { db, state, providers, handler, make, consumer: make(), record };
}

test("full backlog pagination reads all 501 messages in ascending order without latest-N cap", async t => {
  const f = inboxFixture(t); f.state.records = Array.from({ length: 501 }, (_, n) => f.record(n + 1));
  const result = await f.consumer.run();
  assert.equal(result.state, "CAUGHT_UP"); assert.equal(result.processed, 501);
  assert.equal(result.pages, 6); assert.equal(result.lastUid, 501);
  assert.equal(f.state.business.size, 501); assert.equal(f.state.delivered[0], "mail-1");
  assert.equal(f.state.delivered.at(-1), "mail-501"); assert.equal(f.state.seenMutations, 0);
});

test("bounded batch keeps explicit backlog and next invocation resumes durable cursor", async t => {
  const f = inboxFixture(t); f.state.records = Array.from({ length: 25 }, (_, n) => f.record(n + 1));
  const first = await f.consumer.run({ pageSize: 10, maxPages: 1 });
  assert.equal(first.state, "BACKLOG_PENDING"); assert.equal(first.lastUid, 10);
  const second = await f.make().run({ pageSize: 10, maxPages: 2 });
  assert.equal(second.state, "CAUGHT_UP"); assert.equal(second.processed, 15);
  assert.equal(f.state.delivered.length, 25); assert.equal(f.state.business.size, 25);
});

test("UIDVALIDITY reset rescans from zero while global business command dedupe remains independent", async t => {
  const f = inboxFixture(t); f.state.records = [f.record(40, "stable-message-id")];
  await f.consumer.run(); f.state.uidValidity = 21; f.state.records = [f.record(1, "stable-message-id"), f.record(2, "new-id")];
  const result = await f.make().run();
  assert.equal(result.uidValidity, 21); assert.equal(result.lastUid, 2);
  assert.deepEqual(f.state.delivered, ["stable-message-id", "stable-message-id", "new-id"]);
  assert.equal(f.state.business.size, 2);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM support_email_ingest_receipts").get().n, 3);
  // Actual W07/native dedupe is verified by common command tests, not this cursor fixture.
});

test("incomplete page, changed UIDVALIDITY and wrong folder cannot advance or ingest", async t => {
  const f = inboxFixture(t); f.state.records = [f.record(1)];
  f.state.inspectHook = () => ({ verified: true, ...scope, erpSite: SITE, folder: "INBOX", uidValidity: 20 });
  await assert.rejects(f.consumer.run(), error => error.status === 503);
  f.state.inspectHook = null;
  for (const changed of [{ complete: false }, { uidValidity: 99 }, { folder: "Hafilat Approvals" }]) {
    f.state.pageHook = () => ({ verified: true, ...scope, erpSite: SITE, uidValidity: 20,
      complete: true, messages: f.state.records, hasMore: false, ...changed });
    await assert.rejects(f.consumer.run(), error => error.status === 503);
  }
  assert.equal(f.consumer.status().lastUid, 0); assert.equal(f.state.delivered.length, 0);
});

test("nonascending or duplicate UID page is rejected before any message processes", async t => {
  const f = inboxFixture(t);
  for (const records of [[f.record(2), f.record(1)], [f.record(1), f.record(1)]]) {
    f.state.records = records;
    await assert.rejects(f.consumer.run(), error => error.status === 503);
  }
  assert.equal(f.consumer.status().lastUid, 0); assert.equal(f.state.delivered.length, 0);
});

test("transient failure leaves cursor at last durably ingested UID and restart recovers tail", async t => {
  const f = inboxFixture(t); f.state.records = [f.record(1), f.record(2), f.record(3)];
  f.state.handleHook = async (_input, id) => {
    if (id === "mail-2") throw Object.assign(new Error("temporary ingress failure"), { status: 503 });
    f.state.business.add(id); return { replyId: "reply-" + id, state: "VERIFIED" };
  };
  await assert.rejects(f.consumer.run(), error => error.status === 503);
  assert.equal(f.consumer.status().lastUid, 1);
  f.state.handleHook = null;
  assert.equal((await f.make().run()).processed, 2); assert.equal(f.state.business.size, 3);
});

test("poison forged message is quarantined with hash and later valid backlog still runs", async t => {
  const f = inboxFixture(t); f.state.records = [f.record(1), f.record(2)];
  f.state.handleHook = async (_input, id) => {
    if (id === "mail-1") throw Object.assign(new Error("forged sender"), { status: 401 });
    f.state.business.add(id); return { replyId: "reply-" + id, state: "VERIFIED" };
  };
  assert.equal((await f.consumer.run()).processed, 2);
  assert.equal(f.state.business.size, 1);
  const rows = f.db.prepare("SELECT outcome,body_hash FROM support_email_ingest_receipts ORDER BY uid").all();
  assert.equal(rows[0].outcome, "QUARANTINED_401"); assert.equal(rows[1].outcome, "VERIFIED");
  assert.equal(Object.keys(rows[0]).includes("raw_body"), false);
});

test("lease expiry after durable command but before cursor update replays safely on recovery", async t => {
  const f = inboxFixture(t); f.state.records = [f.record(1)];
  f.state.handleHook = async (_input, id) => {
    f.state.business.add(id); f.state.now += 1001; return { replyId: "reply-" + id, state: "VERIFIED" };
  };
  await assert.rejects(f.consumer.run(), error => error.status === 409);
  assert.equal(f.consumer.status().lastUid, 0); assert.equal(f.state.business.size, 1);
  f.state.handleHook = null;
  assert.equal((await f.make().run()).lastUid, 1);
  assert.equal(f.state.business.size, 1); assert.equal(f.state.delivered.length, 2);
});

test("two consumers cannot hold the same scoped inbox lease concurrently", async t => {
  const f = inboxFixture(t); f.state.records = [];
  let release, started;
  const wait = new Promise(resolve => { release = resolve; });
  const began = new Promise(resolve => { started = resolve; });
  f.state.pageHook = async () => { started(); await wait; return {
    verified: true, ...scope, erpSite: SITE, uidValidity: 20, complete: true, messages: [], hasMore: false,
  }; };
  const first = f.consumer.run(); await began;
  const second = await f.make().run();
  assert.equal(second.state, "BUSY"); release(); assert.equal((await first).state, "CAUGHT_UP");
});

test("same scoped inbox folder cannot silently gain a second consumer identity", t => {
  const f = inboxFixture(t);
  assert.throws(() => createSupportEmailInboxConsumer({ db: f.db, erpSite: SITE,
    scope: { ...scope, consumerId: "different-consumer" }, handler: f.handler, providers: f.providers,
    clock: () => f.state.now }), error => error.status === 409);
});
