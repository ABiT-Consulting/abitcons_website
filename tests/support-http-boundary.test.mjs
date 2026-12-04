import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SUPPORT_LOGIN_MAX_LENGTH, SUPPORT_PASSWORD_MAX_LENGTH,
  parseSupportRequestUrl, resolveSupportStaticFile, serveSupportStatic,
  supportPublicBuildInfo, supportPublicHttpsRedirect, supportSigninCredentials,
} from "../server/support-http-boundary.js";

const credentials = (login, password = "correct horse battery staple") => ({ login, password });
const rejectWith = (status, code) => error => {
  assert.equal(error.status, status);
  assert.equal(error.code, code);
  return true;
};

test("signin retains canonical username/email behavior and exact password whitespace/Unicode", () => {
  for (const login of ["jamkamran", "Administrator", "user@example.test", "نام", "USER@EXAMPLE.TEST"]) {
    const password = "  exact Paßword — اردو  ";
    assert.deepEqual(supportSigninCredentials(credentials(" " + login + " ", password)), { login, password });
  }
  assert.equal(supportSigninCredentials({ username: "jamkamran", password: "p" }).login, "jamkamran");
  assert.equal(supportSigninCredentials({ email: "user@example.test", password: "p" }).login, "user@example.test");
});

test("missing, whitespace-only and non-string signin fields are rejected without coercion", () => {
  for (const body of [null, [], "", {}, { login: " \t", password: "p" },
    { login: "jamkamran", password: "" }, { login: 123, password: "p" },
    { login: ["jamkamran"], password: "p" }, { login: "jamkamran", password: {} }]) {
    assert.throws(() => supportSigninCredentials(body), rejectWith(422, "SUPPORT_SIGNIN_REQUIRED"));
  }
});

test("malformed email-like identifiers and identifier control characters have a bounded input error", () => {
  for (const login of ["qa@@invalid", "a@", "@b.test", "a @b.test", "a@b", "user\nname", "user\u0000name", "user\u007fname"]) {
    assert.throws(() => supportSigninCredentials(credentials(login)),
      rejectWith(422, "SUPPORT_SIGNIN_LOGIN_INVALID"));
  }
});

test("signin enforces documented identifier and password upper boundaries before upstream work", () => {
  const login = "u".repeat(SUPPORT_LOGIN_MAX_LENGTH);
  const password = "p".repeat(SUPPORT_PASSWORD_MAX_LENGTH);
  assert.deepEqual(supportSigninCredentials(credentials(login, password)), { login, password });
  assert.throws(() => supportSigninCredentials(credentials(login + "u")),
    rejectWith(422, "SUPPORT_SIGNIN_LOGIN_TOO_LONG"));
  assert.throws(() => supportSigninCredentials(credentials("jamkamran", password + "p")),
    rejectWith(422, "SUPPORT_SIGNIN_PASSWORD_TOO_LONG"));
  assert.throws(() => supportSigninCredentials(credentials(" ".repeat(4090) + "jamkamran")),
    rejectWith(422, "SUPPORT_SIGNIN_LOGIN_TOO_LONG"));
});

test("signin validation never embeds supplied credentials in its public error", () => {
  const password = "private-password-do-not-echo";
  try { supportSigninCredentials(credentials("private@@invalid", password)); }
  catch (error) {
    assert.equal(error.status, 422);
    assert.equal(error.message.includes(password), false);
    assert.equal(error.message.includes("private@@invalid"), false);
    return;
  }
  assert.fail("malformed identity should have been rejected");
});

test("request parser rejects malformed path encoding and encoded control characters as HTTP 400", () => {
  for (const url of ["/%ZZ", "/%E0%A4%A", "/%C3%28", "/%00", "/a%0Ab", "/a%0Db", "/a%09b", "/%5csecret"]) {
    assert.throws(() => parseSupportRequestUrl({ url, headers: { host: "support.abit.ai" } }),
      rejectWith(400, "SUPPORT_REQUEST_PATH_INVALID"));
  }
});

test("request parser preserves valid escaped paths and query values without interpreting them as another host", () => {
  const result = parseSupportRequestUrl({ url: "/files/caf%C3%A9.png?q=%252Fexample.test",
    headers: { host: "support.abit.ai" } });
  assert.equal(result.pathname, "/files/caf%C3%A9.png");
  assert.equal(result.searchParams.get("q"), "%2Fexample.test");
  assert.throws(() => parseSupportRequestUrl({ url: "/x\nInjected", headers: { host: "support.abit.ai" } }),
    rejectWith(400, "SUPPORT_REQUEST_URL_INVALID"));
  assert.throws(() => parseSupportRequestUrl({ url: "/", headers: { host: "bad host" } }),
    rejectWith(400, "SUPPORT_REQUEST_URL_INVALID"));
});

const restriction = { status: 403, code: "SUPPORT_PRODUCTION_ORIGIN_DENIED" };
const reviewed = { publicOrigin: "https://support.abit.ai", port: 18189, restriction };
const publicRequest = (overrides = {}) => ({
  method: "GET", url: "/?from=bookmark",
  socket: { remoteAddress: "127.0.0.1" },
  headers: { host: "support.abit.ai", "x-forwarded-proto": "http" },
  ...overrides,
});
const redirectFor = (request, options = reviewed) =>
  supportPublicHttpsRedirect(request, parseSupportRequestUrl(request), options);

test("reviewed public HTTP GET/HEAD upgrades to the fixed HTTPS origin without forwarding a write", () => {
  for (const method of ["GET", "HEAD"]) {
    const result = redirectFor(publicRequest({ method }));
    assert.equal(result.status, 308);
    assert.equal(result.headers.Location, "https://support.abit.ai/?from=bookmark");
    assert.equal(result.headers["Content-Length"], "0");
    assert.equal(result.headers["Cache-Control"], "no-store");
    assert.equal(result.headers["Set-Cookie"], undefined);
  }
  const proxy = publicRequest({ headers: { host: "127.0.0.1:18189",
    "x-forwarded-host": "support.abit.ai", "x-forwarded-proto": "http" } });
  assert.equal(redirectFor(proxy).status, 308);
});

test("HTTP upgrade cannot bypass API, mutation, CSRF, origin, host or trusted-proxy restrictions", () => {
  const rejected = [
    ...["POST", "PUT", "PATCH", "DELETE", "OPTIONS"].map(method => publicRequest({ method })),
    ...["/api", "/api/health", "/api%2fsupport%2ftime"].map(url => publicRequest({ url })),
    publicRequest({ socket: { remoteAddress: "203.0.113.1" } }),
    publicRequest({ headers: { host: "support.abit.ai.evil.test", "x-forwarded-proto": "http" } }),
    publicRequest({ headers: { host: "foreign.test", "x-forwarded-host": "support.abit.ai", "x-forwarded-proto": "http" } }),
    publicRequest({ headers: { host: "support.abit.ai", "x-forwarded-host": "foreign.test", "x-forwarded-proto": "http" } }),
    publicRequest({ headers: { host: "support.abit.ai", "x-forwarded-proto": "http,https" } }),
    publicRequest({ headers: { host: "support.abit.ai", "x-forwarded-proto": "https" } }),
    publicRequest({ headers: { host: "support.abit.ai", "x-forwarded-proto": "http", origin: "https://foreign.test" } }),
    publicRequest({ headers: { host: "support.abit.ai", "x-forwarded-proto": "http", "sec-fetch-site": "cross-site" } }),
  ];
  for (const request of rejected) assert.equal(redirectFor(request), null);
  assert.equal(redirectFor(publicRequest(), { ...reviewed, restriction: null }), null);
  assert.equal(redirectFor(publicRequest(), { ...reviewed,
    restriction: { status: 503, code: "SUPPORT_PRODUCTION_ADMISSION_CLOSED" } }), null);
  assert.equal(redirectFor(publicRequest(), { ...reviewed,
    restriction: { status: 403, code: "SUPPORT_PRODUCTION_CSRF_DENIED" } }), null);
  assert.equal(redirectFor(publicRequest(), { ...reviewed, publicOrigin: "http://support.abit.ai" }), null);
});

test("build metadata exposes only the verified revision/build allowlist", () => {
  const sourceRevision = "a".repeat(40);
  assert.deepEqual(supportPublicBuildInfo({
    sourceRevision, buildId: "10911", privateRoot: "/private",
    credential: "do-not-expose", runtimeId: "private-runtime",
  }), { application: "ABiT Support Portal", sourceRevision, buildId: "10911" });
  for (const identity of [null, {}, { sourceRevision: "unknown", buildId: "10911" },
    { sourceRevision, buildId: "not-verified" }]) assert.equal(supportPublicBuildInfo(identity), null);
});

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "support-http-boundary-"));
  const root = join(base, "dist");
  mkdirSync(root);
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Support root</title>");
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "assets", "app.js"), "export const ready = true;");
  writeFileSync(join(root, "assets", "app.css"), "body{color:black}");
  mkdirSync(join(root, "career"));
  writeFileSync(join(root, "career", "index.html"), "<!doctype html><title>Career page</title>");
  mkdirSync(join(root, "empty"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { base, root };
}

const mimeTypes = { ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
async function staticServer(t, root, renderIndex = null) {
  const server = createServer((request, response) => {
    try {
      serveSupportStatic(request, response, parseSupportRequestUrl(request), { publicDir: root, mimeTypes, renderIndex });
    } catch (error) {
      response.writeHead(error.status || 500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: error.message, code: error.code }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  return "http://127.0.0.1:" + server.address().port;
}

test("root and real assets serve their own bytes with correct content types", async t => {
  const { root } = fixture(t), origin = await staticServer(t, root, html => html.replace("Support root", "Verified preview"));
  const page = await fetch(origin + "/");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(await page.text(), /Verified preview/);
  const script = await fetch(origin + "/assets/app.js");
  assert.equal(script.status, 200);
  assert.equal(script.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(script.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await script.text(), "export const ready = true;");
});

test("real directory pages serve their own index and use a canonical trailing slash", async t => {
  const { root } = fixture(t), origin = await staticServer(t, root);
  const canonical = await fetch(origin + "/career?from=footer", { redirect: "manual" });
  assert.equal(canonical.status, 308);
  assert.equal(canonical.headers.get("location"), "/career/?from=footer");
  const page = await fetch(origin + "/career/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Career page/);
});

test("missing JS, CSS, image, build metadata and page URLs return true 404, never root HTML", async t => {
  const { root } = fixture(t), origin = await staticServer(t, root);
  for (const pathname of ["/assets/missing.js", "/assets/missing.css", "/missing.png",
    "/build-info.json", "/unknown-page", "/empty/"]) {
    const response = await fetch(origin + pathname, { headers: { Accept: "*/*" } });
    assert.equal(response.status, 404, pathname);
    assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await response.text(), "Not found.");
  }
});

test("unknown document navigation has a meaningful accessible 404 and a Support return link", async t => {
  const { root } = fixture(t), origin = await staticServer(t, root);
  const response = await fetch(origin + "/unknown-page", { headers: { Accept: "text/html" } });
  assert.equal(response.status, 404);
  const body = await response.text();
  assert.match(body, /<h1>Page not found<\/h1>/);
  assert.match(body, /href="\/#support-portal"/);
  assert.equal(body.includes(root), false);
});

test("HEAD and unsupported static methods do not stream content or replay a request", async t => {
  const { root } = fixture(t), origin = await staticServer(t, root);
  for (const path of ["/", "/assets/app.css", "/missing.css"]) {
    const response = await fetch(origin + path, { method: "HEAD" });
    assert.equal(response.status, path === "/missing.css" ? 404 : 200);
    assert.equal(await response.text(), "");
    assert.ok(Number(response.headers.get("content-length")) > 0);
  }
  const response = await fetch(origin + "/", { method: "POST", body: "should-not-be-served" });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET, HEAD");
  assert.equal(await response.text(), "");
});

test("malformed encoded paths produce a bounded HTTP 400 instead of a closed connection or fallback", async t => {
  const { root } = fixture(t), origin = await staticServer(t, root);
  for (const path of ["/%ZZ", "/%E0%A4%A", "/bad%00path"]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.code, "SUPPORT_REQUEST_PATH_INVALID");
    assert.equal(JSON.stringify(body).includes(root), false);
  }
  assert.equal((await fetch(origin + "/")).status, 200);
});

test("static resolution cannot escape through encoded traversal, a sibling-prefix path or a symlink", t => {
  const { base, root } = fixture(t);
  const outside = join(base, "dist-private");
  mkdirSync(outside);
  writeFileSync(join(outside, "private.txt"), "private");
  symlinkSync(outside, join(root, "outside"), "dir");
  assert.equal(resolveSupportStaticFile(root, "/%2e%2e/dist-private/private.txt").status, 404);
  assert.equal(resolveSupportStaticFile(root, "/outside/private.txt").status, 404);
  symlinkSync(join(outside, "private.txt"), join(root, "empty", "index.html"));
  assert.equal(resolveSupportStaticFile(root, "/empty/").status, 404);
  assert.equal(resolveSupportStaticFile(root, "/assets/app.css").status, 200);
});
