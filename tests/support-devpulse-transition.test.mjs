import test from "node:test";
import assert from "node:assert/strict";
import { supportDevPulseTransitionResponse } from "../server/support-devpulse-transition.js";

const mode = { enabled: true, publicOrigin: "https://support.abit.ai" };
const request = (overrides = {}) => ({
  method: "GET", url: "/timelog?token=must-not-forward",
  socket: { remoteAddress: "127.0.0.1" },
  headers: { host: "devpulse.abit.ai", "x-forwarded-proto": "https" },
  ...overrides,
});

test("retired DevPulse navigation is read-only and does not forward query/session data", () => {
  const res = supportDevPulseTransitionResponse(request(), mode);
  assert.equal(res.status, 302);
  assert.equal(res.headers.Location, "https://support.abit.ai/#support-portal");
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers["Referrer-Policy"], "no-referrer");
  assert.equal(res.headers["Set-Cookie"], undefined);
  assert.equal(JSON.stringify(res).includes("must-not-forward"), false);
  const head = supportDevPulseTransitionResponse(request({ method: "HEAD" }), mode);
  assert.equal(head.status, 302); assert.equal(head.body, "");
});

test("every old write and timer API fails explicitly without redirect/replay", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const res = supportDevPulseTransitionResponse(request({ method, url: "/api/timelog/start" }), mode);
    assert.equal(res.status, 410); assert.equal(res.headers.Location, undefined);
    assert.equal(JSON.parse(res.body).requestExecuted, false);
    assert.equal(JSON.parse(res.body).code, "DEVPULSE_TIME_MOVED");
  }
  for (const url of ["/api", "/api/timelog/state", "/api/account"]) {
    assert.equal(supportDevPulseTransitionResponse(request({ url }), mode).status, 410);
  }
  assert.equal(supportDevPulseTransitionResponse(request({ method: "HEAD", url: "/api/timelog/state" }), mode).body, "");
});

test("migration handler cannot broaden the Support origin or non-handoff modes", () => {
  assert.equal(supportDevPulseTransitionResponse(request(), { ...mode, enabled: false }), null);
  assert.equal(supportDevPulseTransitionResponse(request(), { ...mode, publicOrigin: "https://foreign.test" }), null);
  for (const host of ["support.abit.ai", "devpulse.abit.ai.evil.test", "devpulse.abit.ai,evil.test"]) {
    assert.equal(supportDevPulseTransitionResponse(request({ headers: { host, "x-forwarded-proto": "https" } }), mode), null);
  }
  for (const altered of [
    { socket: { remoteAddress: "203.0.113.5" } },
    { headers: { host: "devpulse.abit.ai", "x-forwarded-proto": "http" } },
    { headers: { host: "devpulse.abit.ai", "x-forwarded-proto": "https", origin: "https://foreign.test" } },
  ]) assert.equal(supportDevPulseTransitionResponse(request(altered), mode).status, 403);
});


test("a legacy actual Host cannot bypass retirement using a conflicting forwarded Host", () => {
  const response = supportDevPulseTransitionResponse({ method: "POST", url: "/api/support/time/start",
    headers: { host: "devpulse.abit.ai", "x-forwarded-host": "support.abit.ai", "x-forwarded-proto": "https",
      origin: "https://support.abit.ai" }, socket: { remoteAddress: "127.0.0.1" } },
    { enabled: true, publicOrigin: "https://support.abit.ai" });
  assert.equal(response.status, 403);
  assert.equal(JSON.parse(response.body).code, "DEVPULSE_TRANSITION_ORIGIN_DENIED");
  assert.equal(response.headers.Location, undefined);
});
