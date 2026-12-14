import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { CLIENT_INTAKE_STORAGE_PREFIX, CLIENT_ATTACHMENT_RECOVERY_PREFIX, fingerprintClientTicket, createClientIntakeController } from "../src/support-client-intake.js";

const requestId = "11111111-1111-4111-8111-111111111111";
const nextId = "22222222-2222-4222-8222-222222222222";
const identity = { erpSite: "https://erp.example.test", erpUser: "client@example.test", customer: "CUSTOMER-A",
  accountKind: "Client", roles: ["Client"], capabilities: ["client:portal", "client:task:create", "client:task:reply"] };
const context = () => ({ identity: { ...identity }, sessionKey: "private-session-value" });
const payload = (patch = {}) => ({
  subject: "Support investigation", priority: "1", projectId: "PROJECT-A", message: "Please investigate the reported issue.",
  attachments: [{ fileName: "evidence.txt", contentType: "text/plain", contentBase64: Buffer.from("original file content").toString("base64") }],
  ...patch,
});
const complete = (id = requestId, taskId = "TASK-CREATED") => {
  const intake = { requestId: id, state: "COMPLETE", taskId, retryable: false };
  return { success: true, task: { id: taskId, erpTaskId: taskId, title: "Support investigation", stage: "Open", project: "Project A", updatedAt: "2026-12-02T10:00:00Z" },
    attachmentCount: 1, attachmentErrors: [], intake };
};
const completeStatus = (id = requestId, taskId = "TASK-CREATED") => {
  const result = complete(id, taskId);
  return { status: 200, data: { ...result.intake, result } };
};
const pending = (patch = {}) => ({ requestId, state: "PENDING_SYNC", taskId: null, retryable: false, ...patch });
const memoryStorage = () => {
  const records = new Map();
  return {
    records, get length() { return records.size; }, key: index => [...records.keys()][index] ?? null,
    getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value), removeItem: key => records.delete(key),
  };
};
const storedRecord = storage => JSON.parse([...storage.records.values()][0]);
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const makeController = ({ storage = memoryStorage(), getContext = context, request = async () => ({ status: 201, data: complete() }), newRequestId = () => requestId } = {}) =>
  ({ storage, controller: createClientIntakeController({ storage, getContext, request, newRequestId, cryptoProvider: webcrypto }) });

test("Ticket fingerprint includes every submitted field and actual attachment content hashes", async () => {
  const original = payload();
  const hash = await fingerprintClientTicket(original, { cryptoProvider: webcrypto });
  assert.match(hash, /^[a-f0-9]{64}$/);
  const reordered = { attachments: original.attachments, message: original.message, projectId: original.projectId, priority: original.priority, subject: original.subject };
  assert.equal(await fingerprintClientTicket(reordered, { cryptoProvider: webcrypto }), hash);
  for (const change of [
    { subject: "Edited subject" }, { message: "Edited details" }, { priority: "3" }, { projectId: "PROJECT-B" },
    { attachments: [{ ...original.attachments[0], contentBase64: Buffer.from("modified file content").toString("base64") }] },
    { attachments: [{ ...original.attachments[0], fileName: "renamed.txt" }] },
    { attachments: [{ ...original.attachments[0], contentType: "application/octet-stream" }] },
  ]) assert.notEqual(await fingerprintClientTicket(payload(change), { cryptoProvider: webcrypto }), hash);
  await assert.rejects(fingerprintClientTicket({ ...original, ignoredBusinessField: "must not be ignored" }, { cryptoProvider: webcrypto }), { code: "CLIENT_INTAKE_PAYLOAD_INVALID" });
});

test("The stable UUID and fingerprint are persisted and read back before POST without saving credentials or file payload", async () => {
  const storage = memoryStorage();
  const { controller } = makeController({ storage, request: async (path, options) => {
    assert.equal(path, "/api/support/tickets");
    assert.equal(options.method, "POST");
    assert.equal(storage.length, 1);
    const record = storedRecord(storage);
    assert.deepEqual(Object.keys(record).sort(), ["fingerprint", "knownTaskId", "requestId"]);
    assert.equal(record.requestId, requestId);
    assert.equal(record.knownTaskId, null);
    assert.deepEqual(options.payload, { ...payload(), requestId });
    assert.doesNotMatch([...storage.records.values()][0], /private-session-value|Support investigation|reported issue|evidence.txt|contentBase64|sessionToken/);
    assert.ok([...storage.records.keys()][0].startsWith(CLIENT_INTAKE_STORAGE_PREFIX));
    assert.doesNotMatch([...storage.records.keys()][0], /CUSTOMER-A|client@example|erp.example/);
    return { status: 201, data: complete() };
  } });
  const result = await controller.submit(payload());
  assert.equal(result.task.id, "TASK-CREATED");
  assert.equal(storedRecord(storage).knownTaskId, "TASK-CREATED");
  assert.equal(controller.acknowledge(result), result);
  assert.equal(storage.length, 0);
});

test("A lost success response recovers after reload through GET COMPLETE without another POST or UUID", async () => {
  const first = makeController({ request: async () => { throw new Error("Connection lost after submission"); } });
  await assert.rejects(first.controller.submit(payload()), { code: "CLIENT_INTAKE_PENDING" });
  const paths = [];
  const recovered = makeController({ storage: first.storage, newRequestId: () => { throw new Error("A new key is forbidden"); },
    request: async (path, options) => { paths.push([path, options.method]); return completeStatus(); } });
  const result = await recovered.controller.submit(payload());
  assert.deepEqual(paths, [["/api/support/ticket-intake/" + requestId, "GET"]]);
  assert.equal(result.task.id, "TASK-CREATED");
  recovered.controller.acknowledge(result);
  assert.equal(first.storage.length, 0);
});

test("A confirmed missing status only permits the identical original UUID and payload to be resent", async () => {
  const originalPosts = [];
  const first = makeController({ request: async (path, options) => { originalPosts.push(options.payload); throw new Error("Response lost"); } });
  await assert.rejects(first.controller.submit(payload()));
  const retryPosts = [];
  const recovered = makeController({ storage: first.storage, newRequestId: () => { throw new Error("Never generate another UUID"); },
    request: async (path, options) => {
      if (options.method === "GET") throw Object.assign(new Error("No record"), { status: 404 });
      retryPosts.push(options.payload);
      return { status: 201, data: complete() };
    } });
  const result = await recovered.controller.submit(payload());
  assert.deepEqual(retryPosts, originalPosts);
  assert.equal(storedRecord(first.storage).requestId, requestId);
  recovered.controller.acknowledge(result);
});

test("Pending status without an explicit retryable marker remains status-only", async () => {
  for (const retryable of [false, undefined]) {
    let posts = 0;
    const receipt = pending();
    if (retryable === undefined) delete receipt.retryable;
    const { controller, storage } = makeController({ request: async (path, options) => {
      if (options.method === "POST") {
        posts++;
        throw Object.assign(new Error("Ticket is still syncing"), { status: 503, intake: receipt });
      }
      return { status: 200, data: receipt };
    } });
    await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_PENDING" });
    assert.equal(posts, 1);
    await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_PENDING" });
    assert.equal(posts, 1);
    assert.equal(storedRecord(storage).requestId, requestId);
  }
});

test("An explicit user retry resumes the same pending request only when the server marks it retryable", async () => {
  const calls = [];
  const receipt = pending({ taskId: "TASK-CREATED", retryable: true });
  const { controller, storage } = makeController({ request: async (path, options) => {
    calls.push({ path, options });
    if (options.method === "GET") return { status: 200, data: receipt };
    if (calls.length === 1) throw Object.assign(new Error("Waiting for binding"), { status: 503, intake: receipt });
    return { status: 201, data: complete() };
  } });
  await assert.rejects(controller.submit(payload()));
  assert.equal(calls.length, 1);
  assert.equal(storedRecord(storage).knownTaskId, "TASK-CREATED");
  const result = await controller.submit(payload());
  assert.deepEqual(calls.map(call => call.options.method), ["POST", "GET", "POST"]);
  assert.deepEqual(calls[2].options.payload, calls[0].options.payload);
  controller.acknowledge(result);
});

test("Changed fields or attachment bytes cannot create a new request while the original is uncertain", async () => {
  let posts = 0;
  let missing = false;
  const { controller, storage } = makeController({ request: async (path, options) => {
    if (options.method === "POST") { posts++; throw new Error("Response lost"); }
    if (missing) throw Object.assign(new Error("No record"), { status: 404 });
    return { status: 200, data: pending({ retryable: true }) };
  } });
  await assert.rejects(controller.submit(payload()));
  const original = storedRecord(storage);
  await assert.rejects(controller.submit(payload({ subject: "Edited subject" })), { code: "CLIENT_INTAKE_PENDING" });
  await assert.rejects(controller.submit(payload({ attachments: [{ ...payload().attachments[0], contentBase64: Buffer.from("changed bytes").toString("base64") }] })), { code: "CLIENT_INTAKE_PENDING" });
  missing = true;
  await assert.rejects(controller.submit(payload({ priority: "3" })), { code: "CLIENT_INTAKE_PENDING" });
  assert.equal(posts, 1);
  assert.deepEqual(storedRecord(storage), original);
});

test("A different Client principal, ERP site or customer cannot silently issue another key or read the old receipt", async () => {
  const first = makeController({ request: async () => { throw Object.assign(new Error("Pending"), { status: 503, intake: pending({ taskId: "TASK-PRIVATE" }) }); } });
  await assert.rejects(first.controller.submit(payload()));
  for (const changed of [
    { erpUser: "another@example.test" }, { erpSite: "https://other-erp.example.test" }, { customer: "CUSTOMER-B" },
  ]) {
    let calls = 0;
    const other = makeController({ storage: first.storage, getContext: () => ({ ...context(), identity: { ...identity, ...changed } }),
      request: async () => { calls++; }, newRequestId: () => { throw new Error("A new key is forbidden"); } });
    await assert.rejects(other.controller.submit(payload()), error => {
      assert.equal(error.code, "CLIENT_INTAKE_OTHER_WORKSPACE_PENDING");
      assert.doesNotMatch(error.message, /TASK-PRIVATE|client@example.test|CUSTOMER-A/);
      return true;
    });
    assert.equal(calls, 0);
    assert.equal(storedRecord(first.storage).requestId, requestId);
  }
});

test("Session changes during a pending response keep recovery and never return success to the new session", async () => {
  let current = context();
  const sent = deferred();
  const response = deferred();
  const { controller, storage } = makeController({ getContext: () => current, request: async () => { sent.resolve(); return response.promise; } });
  const submitted = controller.submit(payload());
  await sent.promise;
  current = { ...context(), sessionKey: "replacement-session" };
  response.resolve({ status: 201, data: complete() });
  await assert.rejects(submitted, { code: "CLIENT_INTAKE_IDENTITY_CHANGED" });
  assert.equal(storedRecord(storage).requestId, requestId);
  assert.equal(storedRecord(storage).knownTaskId, "TASK-CREATED");
});

test("Completion acknowledgement checks the current Client again before allowing the existing form to reset", async () => {
  let current = context();
  const { controller, storage } = makeController({ getContext: () => current });
  const result = await controller.submit(payload());
  current = { ...context(), identity: { ...identity, customer: "CUSTOMER-B" } };
  assert.throws(() => controller.acknowledge(result), { code: "CLIENT_INTAKE_IDENTITY_CHANGED" });
  assert.equal(storage.length, 1);
  current = context();
  controller.acknowledge(result);
  assert.equal(storage.length, 0);
});

test("Malformed 201 success never clears recovery or produces an acknowledgement for a form reset", async () => {
  const variants = [
    result => ({ ...result, success: false }),
    result => ({ ...result, intake: undefined }),
    result => ({ ...result, intake: { ...result.intake, requestId: nextId } }),
    result => ({ ...result, task: { ...result.task, erpTaskId: "WRONG-TASK" } }),
    result => ({ ...result, attachmentCount: "1" }),
    result => ({ ...result, attachmentErrors: "not an array" }),
  ];
  for (const change of variants) {
    const bad = change(complete());
    const { controller, storage } = makeController({ request: async () => ({ status: 201, data: bad }) });
    await assert.rejects(controller.submit(payload()));
    assert.equal(storage.length, 1);
    assert.throws(() => controller.acknowledge(bad), { code: "CLIENT_INTAKE_SUCCESS_INVALID" });
    assert.equal(storedRecord(storage).requestId, requestId);
  }
});

test("HTTP 200, 202 or 204 from create cannot trigger the verified 201 success workflow", async () => {
  for (const status of [200, 202, 204]) {
    const data = complete();
    const { controller, storage } = makeController({ request: async () => ({ status, data }) });
    await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_PENDING" });
    assert.throws(() => controller.acknowledge(data), { code: "CLIENT_INTAKE_SUCCESS_INVALID" });
    assert.equal(storedRecord(storage).knownTaskId, "TASK-CREATED");
  }
});

test("Unavailable storage, failed persistence and failed readback prevent any network mutation", async () => {
  const unreadable = memoryStorage();
  unreadable.getItem = () => { throw new Error("Unavailable"); };
  const unwritable = memoryStorage();
  unwritable.setItem = () => { throw new Error("Full"); };
  const noReadback = memoryStorage();
  noReadback.setItem = () => {};
  for (const storage of [null, unreadable, unwritable, noReadback]) {
    let requests = 0;
    const { controller } = makeController({ storage, request: async () => { requests++; return { status: 201, data: complete() }; } });
    await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_STORAGE_UNAVAILABLE" });
    assert.equal(requests, 0);
  }
});

test("A known task ID and contradictory or missing status can never authorize another creation", async () => {
  let posts = 0;
  let wrongReceipt = false;
  const { controller, storage } = makeController({ request: async (path, options) => {
    if (options.method === "POST") { posts++; throw Object.assign(new Error("Pending binding"), { status: 503, intake: pending({ taskId: "TASK-CREATED" }) }); }
    if (wrongReceipt) return { status: 200, data: pending({ taskId: "ANOTHER-TASK", retryable: true }) };
    throw Object.assign(new Error("No record"), { status: 404 });
  } });
  await assert.rejects(controller.submit(payload()));
  await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_PENDING" });
  wrongReceipt = true;
  await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_RECEIPT_INVALID" });
  assert.equal(posts, 1);
  assert.equal(storedRecord(storage).knownTaskId, "TASK-CREATED");
});

test("Only explicit noncontradictory no-intent proof releases a rejected request for a corrected submission", async () => {
  let writes = 0;
  let keys = 0;
  const { controller, storage } = makeController({ newRequestId: () => keys++ ? nextId : requestId, request: async () => {
    writes++;
    if (writes === 1) throw Object.assign(new Error("Project must be corrected"), { status: 422, intakeRecorded: false });
    return { status: 201, data: complete(nextId, "TASK-CORRECTED") };
  } });
  await assert.rejects(controller.submit(payload()), { status: 422 });
  assert.equal(storage.length, 0);
  const result = await controller.submit(payload({ projectId: "PROJECT-CORRECTED" }));
  assert.equal(result.intake.requestId, nextId);
  controller.acknowledge(result);
  assert.equal(writes, 2);
  const contradictory = makeController({ request: async () => {
    throw Object.assign(new Error("Contradictory proof"), { status: 422, intakeRecorded: false, intake: pending() });
  } });
  await assert.rejects(contradictory.controller.submit(payload()), { code: "CLIENT_INTAKE_PENDING" });
  assert.equal(contradictory.storage.length, 1);
});

test("A completed earlier request with edited form is reported without submitting or resetting the edited details", async () => {
  let posts = 0;
  let keys = 0;
  const { controller, storage } = makeController({ newRequestId: () => keys++ ? nextId : requestId, request: async (path, options) => {
    if (options.method === "GET") return completeStatus();
    posts++;
    if (posts === 1) throw new Error("Lost success");
    return { status: 201, data: complete(nextId, "TASK-SECOND") };
  } });
  await assert.rejects(controller.submit(payload()));
  await assert.rejects(controller.submit(payload({ subject: "Edited subject" })), { code: "CLIENT_INTAKE_PREVIOUS_COMPLETE" });
  assert.equal(posts, 1);
  assert.equal(storage.length, 0);
  const result = await controller.submit(payload({ subject: "Edited subject" }));
  assert.equal(result.intake.requestId, nextId);
  controller.acknowledge(result);
  assert.equal(posts, 2);
});

test("accepted ERP ticket with pending attachment releases edited form without reposting the old request", async () => {
  let postCount = 0, next = 0;
  const accepted = pending({ taskId: "TASK-ACCEPTED", taskAccepted: true, retryable: true,
    attachmentRecoveryAvailable: false });
  const { controller, storage } = makeController({ newRequestId: () => next++ ? nextId : requestId,
    request: async (_path, options) => {
      if (options.method === "GET") return { status: 200, data: accepted };
      postCount++;
      if (postCount === 1) throw new Error("Original Task created but acknowledgement lost");
      return { status: 201, data: complete(nextId, "TASK-NEW") };
    },
  });
  await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_PENDING" });
  await assert.rejects(controller.submit(payload({subject:"A new support issue"})), {
    code:"CLIENT_INTAKE_PREVIOUS_ACCEPTED", taskId:"TASK-ACCEPTED"
  });
  assert.equal(postCount, 1, "No second POST for the original Task");
  assert.deepEqual(await controller.attachmentRecoveries(), [{requestId,taskId:"TASK-ACCEPTED"}]);
  assert.equal(storage.length, 1, "Only the attachment recovery reference remains");
  const created = await controller.submit(payload({subject:"A new support issue"}));
  controller.acknowledge(created);
  assert.equal(created.task.id, "TASK-NEW");
  assert.equal(postCount, 2);
  assert.deepEqual(await controller.attachmentRecoveries(), [{requestId,taskId:"TASK-ACCEPTED"}]);
});
test("unverified accepted marker cannot free a pending previous request", async () => {
  const {controller,storage}=makeController({request:async(_path,opts)=>opts.method==="GET"
    ? {status:200,data:pending({taskId:"TASK-UNKNOWN",taskAccepted:false,retryable:false})}
    : Promise.reject(Error("Unknown outcome"))});
  await assert.rejects(controller.submit(payload()),{code:"CLIENT_INTAKE_PENDING"});
  await assert.rejects(controller.submit(payload({subject:"Different issue"})),{code:"CLIENT_INTAKE_PENDING"});
  assert.equal(storage.length,1);
});

test("Concurrent submits are coalesced by refusing a second request while the original is running", async () => {
  const sent = deferred();
  const response = deferred();
  let posts = 0;
  const { controller, storage } = makeController({ request: async () => { posts++; sent.resolve(); return response.promise; } });
  const first = controller.submit(payload());
  await sent.promise;
  await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_BUSY" });
  response.resolve({ status: 201, data: complete() });
  const result = await first;
  controller.acknowledge(result);
  assert.equal(posts, 1);
  assert.equal(storage.length, 0);
});

test("Missing fresh Client scope or corrupted recovery fails closed without trusting cached role flags", async () => {
  for (const supplied of [
    null, { ...identity, customer: "" }, { ...identity, erpSite: "" },
    { ...identity, accountKind: "Staff", roles: ["Assignee"], isSupportAdmin: true },
    { ...identity, capabilities: ["client:portal"] },
  ]) {
    let requests = 0;
    const { controller, storage } = makeController({ getContext: () => ({ identity: supplied, sessionKey: "session" }),
      request: async () => { requests++; } });
    await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_IDENTITY_REQUIRED" });
    assert.equal(requests, 0);
    assert.equal(storage.length, 0);
  }
  const seeded = makeController({ request: async () => { throw new Error("Lost response"); } });
  await assert.rejects(seeded.controller.submit(payload()));
  seeded.storage.setItem(seeded.storage.key(0), "{corrupted");
  const next = makeController({ storage: seeded.storage, request: async () => { throw new Error("Must not reach network"); } });
  await assert.rejects(next.controller.submit(payload()), { code: "CLIENT_INTAKE_RECOVERY_INVALID" });
});

test("Failure to clear a proven completion retains recovery and blocks the form-reset acknowledgement", async () => {
  const storage = memoryStorage();
  storage.removeItem = () => {};
  const { controller } = makeController({ storage });
  const result = await controller.submit(payload());
  assert.throws(() => controller.acknowledge(result), { code: "CLIENT_INTAKE_STORAGE_UNAVAILABLE" });
  assert.equal(storedRecord(storage).knownTaskId, "TASK-CREATED");
});


test("Reset discards unacknowledged completion without deleting the durable recovery reference", async () => {
  const { controller, storage } = makeController();
  const result = await controller.submit(payload());
  controller.reset();
  assert.throws(() => controller.acknowledge(result), { code: "CLIENT_INTAKE_SUCCESS_INVALID" });
  assert.equal(storage.length, 1);
  assert.equal(storedRecord(storage).requestId, requestId);
  assert.equal(storedRecord(storage).knownTaskId, "TASK-CREATED");
});

test("Reset during payload hashing prevents dispatch even when the same Client and token return", async () => {
  let requests = 0;
  const { controller, storage } = makeController({ request: async () => { requests++; return { status: 201, data: complete() }; } });
  const submitted = controller.submit(payload());
  controller.reset();
  await assert.rejects(submitted, { code: "CLIENT_INTAKE_IDENTITY_CHANGED" });
  assert.equal(requests, 0);
  assert.equal(storage.length, 0);
});

test("Reset aborts the old transport and its late completion cannot unlock a newer recovery request", async () => {
  const firstSent = deferred(), firstResponse = deferred(), secondSent = deferred(), secondResponse = deferred();
  let oldSignal, requests = 0;
  const { controller, storage } = makeController({ request: async (_path, options) => {
    requests++;
    if (options.method === "POST") {
      oldSignal = options.signal;
      firstSent.resolve();
      // Deliberately ignore abort to prove generation checks, not cancellation alone.
      return firstResponse.promise;
    }
    secondSent.resolve();
    return secondResponse.promise;
  } });
  const first = controller.submit(payload());
  await firstSent.promise;
  controller.reset();
  assert.equal(oldSignal.aborted, true);
  const second = controller.submit(payload());
  await secondSent.promise;
  firstResponse.resolve({ status: 201, data: complete() });
  await assert.rejects(first, { code: "CLIENT_INTAKE_IDENTITY_CHANGED" });
  await assert.rejects(controller.submit(payload()), { code: "CLIENT_INTAKE_BUSY" });
  secondResponse.resolve(completeStatus());
  const recovered = await second;
  controller.acknowledge(recovered);
  assert.equal(requests, 2);
  assert.equal(storage.length, 0);
});

const attachmentCompletion = (available = true) => {
  const result=complete();result.intake.attachmentRecoveryAvailable=available;
  if(available){result.attachmentCount=0;result.attachmentErrors=["Attachment outcome is unconfirmed."];}
  return result;
};
test("partial attachment completion retains only scoped task/request metadata and later uses GET only",async()=>{
  const methods=[], storage=memoryStorage();let available=true;
  const {controller}=makeController({storage,request:async(path,options)=>{
    methods.push([path,options.method]);const result=attachmentCompletion(available);
    return options.method==="POST"?{status:201,data:result}:{status:200,data:{...result.intake,result}};
  }});
  const result=await controller.submit(payload());controller.acknowledge(result);
  assert.equal(storage.length,1);const [key,raw]=[...storage.records][0];
  assert.ok(key.startsWith(CLIENT_ATTACHMENT_RECOVERY_PREFIX));
  assert.deepEqual(JSON.parse(raw),[{requestId,taskId:"TASK-CREATED"}]);
  assert.doesNotMatch(key+raw,/private-session|CUSTOMER-A|client@example|contentBase64|evidence.txt|Support investigation|private\/files/);
  controller.reset();const refs=await controller.attachmentRecoveries();assert.equal(refs.length,1);
  await controller.checkAttachments(refs[0]);assert.equal((await controller.attachmentRecoveries()).length,1);
  available=false;await controller.checkAttachments(refs[0]);assert.deepEqual(await controller.attachmentRecoveries(),[]);
  assert.equal(storage.length,0);assert.deepEqual(methods.map(row=>row[1]),["POST","GET","GET"]);
});
test("attachment recovery cannot read a different Client user, company, site or unrecorded request",async()=>{
  const storage=memoryStorage(),first=makeController({storage,request:async()=>({status:201,data:attachmentCompletion()})});
  first.controller.acknowledge(await first.controller.submit(payload()));const [reference]=await first.controller.attachmentRecoveries();
  for(const patch of[{erpUser:"other@example.test"},{customer:"CUSTOMER-B"},{erpSite:"https://other.example.test"}]){
    const {controller}=makeController({storage,getContext:()=>({identity:{...identity,...patch},sessionKey:"different-session"}),
      request:async()=>assert.fail("a foreign scope must not make even a status request")});
    assert.deepEqual(await controller.attachmentRecoveries(),[]);
    await assert.rejects(controller.checkAttachments(reference),{code:"CLIENT_ATTACHMENT_RECOVERY_SCOPE"});
  }
  await assert.rejects(first.controller.checkAttachments({...reference,requestId:nextId}),{code:"CLIENT_ATTACHMENT_RECOVERY_SCOPE"});
});
test("unverified attachment status flags or foreign task proof preserve the recovery reference",async()=>{
  for(const patch of[{attachmentRecoveryAvailable:"true"},{attachmentRecoveryAvailable:undefined},{taskId:"OTHER-TASK"}]){
    let checking=false;const f=makeController({request:async()=>{
      const result=attachmentCompletion();return checking?{status:200,data:{...result.intake,...patch,result}}:{status:201,data:result};
    }});
    f.controller.acknowledge(await f.controller.submit(payload()));const [reference]=await f.controller.attachmentRecoveries();checking=true;
    await assert.rejects(f.controller.checkAttachments(reference));assert.equal((await f.controller.attachmentRecoveries()).length,1);
  }
});
test("an obsolete in-flight attachment check is aborted and cannot clear another session's reference",async()=>{
  const gate=deferred(),started=deferred();let checking=false,signal;
  const f=makeController({request:async(path,options)=>{
    if(checking){signal=options.signal;started.resolve();return gate.promise;}
    return{status:201,data:attachmentCompletion()};
  }});
  f.controller.acknowledge(await f.controller.submit(payload()));const [reference]=await f.controller.attachmentRecoveries();
  checking=true;const running=f.controller.checkAttachments(reference);await started.promise;f.controller.reset();assert.equal(signal.aborted,true);
  const result=attachmentCompletion(false);gate.resolve({status:200,data:{...result.intake,result}});
  await assert.rejects(running,{code:"CLIENT_INTAKE_IDENTITY_CHANGED"});assert.equal((await f.controller.attachmentRecoveries()).length,1);
});
