import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createServer, request as httpRequest } from "node:http";
import { readSupportJsonBody } from "../server/support-http-boundary.js";

const stream = chunks => { const value = Readable.from(chunks, { autoDestroy: false }); value.headers = {}; return value; };
const sample = { login: "نام", password: "  عربی اردو 🔐  ", reply: "مرحبا — کام مکمل ✅" };

test("B05 valid Urdu Arabic emoji and password whitespace survive every incoming UTF-8 split", async () => {
  const bytes = Buffer.from(JSON.stringify(sample));
  for (let i = 1; i < bytes.length; i++) {
    assert.deepEqual(await readSupportJsonBody(stream([bytes.subarray(0, i), bytes.subarray(i)])), sample);
  }
  assert.deepEqual(await readSupportJsonBody(stream([...bytes].map(value => Buffer.from([value])))), sample);
});

test("B05 invalid UTF-8, truncated JSON and interrupted bodies have bounded safe errors", async () => {
  for (const bytes of [Buffer.from([0x7b,0x22,0x78,0x22,0x3a,0x22,0xc3,0x28,0x22,0x7d]), Buffer.from('{"x":')]) {
    await assert.rejects(readSupportJsonBody(stream([bytes])), { status: 400, code: "SUPPORT_REQUEST_JSON_INVALID" });
  }
  const interrupted = new Readable({ read() {} });
  const result = readSupportJsonBody(interrupted);
  interrupted.emit("aborted");
  await assert.rejects(result, { status: 400, code: "SUPPORT_REQUEST_BODY_INTERRUPTED" });
  assert.deepEqual(await readSupportJsonBody(stream([])), {});
});

test("B08 size boundaries count actual UTF-8 bytes and reject one extra byte without destroying the request", async () => {
  const bytes = Buffer.from(JSON.stringify(sample));
  assert.ok(bytes.length > JSON.stringify(sample).length);
  assert.deepEqual(await readSupportJsonBody(stream([bytes]), { maxBytes: bytes.length }), sample);
  const oversized = stream([bytes.subarray(0, 4), bytes.subarray(4)]);
  let destroyed = false;
  oversized.destroy = () => { destroyed = true; return oversized; };
  await assert.rejects(readSupportJsonBody(oversized, { maxBytes: bytes.length - 1 }),
    { status: 413, code: "SUPPORT_REQUEST_BODY_TOO_LARGE" });
  assert.equal(destroyed, false);
  const declared = new Readable({ read() {} });
  declared.headers = { "content-length": "1001" };
  await assert.rejects(readSupportJsonBody(declared, { maxBytes: 1000 }), { status: 413 });
});

async function server(t) {
  const app = createServer(async (request, response) => {
    try {
      const value = await readSupportJsonBody(request, { maxBytes: 96 });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    } catch (error) {
      response.writeHead(error.status || 500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: error.code, error: error.message }));
    }
  });
  await new Promise(resolve => app.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { app.closeAllConnections(); app.close(resolve); }));
  return app.address().port;
}
function send(port, chunks, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, method: "POST", path: "/api/signin",
      headers: { "Content-Type": "application/json", ...headers } }, response => {
      const parts = [];
      response.on("data", chunk => parts.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(parts).toString("utf8")) }));
      response.on("error", reject);
    });
    request.on("error", reject);
    for (const chunk of chunks) request.write(chunk);
    request.end();
  });
}

test("B05/B08 real HTTP Unicode streams and oversized declared/chunked requests return complete responses", async t => {
  const port = await server(t);
  const value = { text: "اردو العربية 😀" }, bytes = Buffer.from(JSON.stringify(value));
  const valid = await send(port, [...bytes].map(value => Buffer.from([value])));
  assert.deepEqual(valid, { status: 200, body: value });
  const huge = Buffer.from(JSON.stringify({ text: "😀".repeat(100) }));
  for (const headers of [{}, { "Content-Length": String(huge.length) }]) {
    const response = await send(port, [huge.subarray(0, 7), huge.subarray(7)], headers);
    assert.equal(response.status, 413);
    assert.equal(response.body.code, "SUPPORT_REQUEST_BODY_TOO_LARGE");
  }
  assert.deepEqual(await send(port, [bytes]), { status: 200, body: value });
});
