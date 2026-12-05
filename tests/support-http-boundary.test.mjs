import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SUPPORT_LOGIN_MAX_LENGTH, SUPPORT_PASSWORD_MAX_LENGTH,
  parseSupportRequestUrl, resolveSupportStaticFile, serveSupportStatic,
  supportPublicBuildInfo, supportPublicHttpsRedirect, supportSigninCredentials, renderSupportPortalIndex,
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


test("S01 canonical routing resolves single/double encoding before the API boundary", () => {
  for (const path of ["/%61pi/_bootstrap.php", "/a%70i/_bootstrap.php", "/api%2f_bootstrap.php",
    "/%2561pi/_bootstrap.php", "/api%252f_bootstrap.php", "/%252561pi/_bootstrap.php"]) {
    const parsed = parseSupportRequestUrl({ url: path, headers: { host: "support.abit.ai" } });
    assert.equal(parsed.pathname, "/api/_bootstrap.php", path);
  }
  const unicode = parseSupportRequestUrl({ url: "/files/caf%C3%A9.png?q=%252F", headers: {} });
  assert.equal(unicode.pathname, "/files/caf%C3%A9.png");
  assert.equal(unicode.searchParams.get("q"), "%2F");
});

test("S01 static serving denies PHP/internal source regardless of encoded aliases", async t => {
  const { root } = fixture(t);
  mkdirSync(join(root, "api"));
  mkdirSync(join(root, "server"));
  writeFileSync(join(root, "api", "_bootstrap.php"), "<?php private-source-marker");
  writeFileSync(join(root, "server", "index.js"), "private-backend-marker");
  writeFileSync(join(root, "private.PHP"), "<?php private-source-marker");
  writeFileSync(join(root, "package.json"), '{"secret":"private-package-marker"}');
  const origin = await staticServer(t, root);
  for (const path of ["/api/_bootstrap.php", "/%61pi/_bootstrap.php", "/a%70i/_bootstrap.php",
    "/api%2f_bootstrap.php", "/%2561pi/_bootstrap.php", "/api%252f_bootstrap.php",
    "/%2573erver/index.js", "/server/index.js", "/private.PHP", "/private%252ePHP",
    "/package.json", "/%252eenv"]) {
    assert.equal(resolveSupportStaticFile(root, path).status, 404, path);
    for (const method of ["GET", "HEAD"]) {
      const result = await fetch(origin + path, { method });
      assert.equal(result.status, 404, path + " " + method);
      assert.doesNotMatch(await result.text(), /private-source-marker|private-backend-marker|private-package-marker/);
    }
  }
  assert.equal((await fetch(origin + "/assets/app.js")).status, 200);
});

test("R01 nested malformed escapes return controlled 400 and the next request remains healthy", async t => {
  const { root } = fixture(t), origin = await staticServer(t, root);
  for (const path of ["/%E0%A4%A", "/%25E0%25A4%25A", "/%2500", "/%255csecret",
    "/%25250a", "/%25252525252525252561"]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).code, "SUPPORT_REQUEST_PATH_INVALID");
    assert.equal((await fetch(origin + "/")).status, 200);
  }
});

test("R02 successful and error HTML responses prohibit framing without breaking assets", async t => {
  const { root } = fixture(t), origin = await staticServer(t, root);
  for (const pathname of ["/", "/career/", "/missing-document"]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await fetch(origin + pathname, { method, headers: { Accept: "text/html" } });
      assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'none'");
      assert.equal(response.headers.get("x-frame-options"), "DENY");
    }
  }
  assert.equal((await fetch(origin + "/assets/app.css")).status, 200);
});

test("B06 a safe cross-site document link upgrades HTTP but cannot upgrade an API or iframe", () => {
  const headers = { host: "support.abit.ai", "x-forwarded-proto": "http",
    "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
  assert.equal(redirectFor(publicRequest({ headers })).status, 308);
  for (const url of ["/api/support/overview", "/%2561pi/support/overview", "/server/index.js"]) {
    assert.equal(redirectFor(publicRequest({ headers, url })), null);
  }
  assert.equal(redirectFor(publicRequest({ headers: { ...headers, "sec-fetch-dest": "iframe" } })), null);
});


test("S01 canonical and aliased API prefixes preserve opaque slash, percent and Unicode identifiers", () => {
  for (const prefix of ["/api", "/%61pi", "/a%70i", "/%2561pi"]) {
    for (const id of ["TASK/123", "TASK%2F123", "TASK%AB", "کام/ٹاسک"]) {
      const encoded = encodeURIComponent(id);
      const parsed = parseSupportRequestUrl({ url: prefix + "/support/tasks/" + encoded + "/activity", headers: {} });
      assert.equal(parsed.pathname, "/api/support/tasks/" + encoded + "/activity");
      const match = parsed.pathname.match(/^\/api\/support\/tasks\/([^/]+)\/activity$/);
      assert.ok(match);
      assert.equal(decodeURIComponent(match[1]), id);
    }
  }
});


test("FE13 production Support serves its canonical metadata in source HTML while ordinary marketing stays unchanged", async t => {
  const { root } = fixture(t), source = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  writeFileSync(join(root, "index.html"), source);
  let reviewedOrigin = "https://support.abit.ai";
  const origin = await staticServer(t, root, html => renderSupportPortalIndex(html, reviewedOrigin));
  for (const target of ["https://support.abit.ai", "https://support.abitcons.com"]) {
    reviewedOrigin = target;
    const response = await fetch(origin + "/"); assert.equal(response.status, 200);
    const html = await response.text();
    assert.equal((html.match(/<link\b[^>]*rel="canonical"/g) || []).length, 1);
    assert.ok(html.includes('<link rel="canonical" href="' + target + '/">'));
    assert.ok(html.includes('<meta property="og:url" content="' + target + '/">'));
    assert.match(html, /<title>ABIT Care \| Support Portal<\/title>/);
    assert.match(html, /name="description" content="Sign in to ABIT Care/);
    assert.doesNotMatch(html, /<link rel="canonical" href="https:\/\/abitcons\.com\//);
    assert.equal(html.slice(html.indexOf("<body")), source.slice(source.indexOf("<body")), "Runtime metadata cannot rewrite application content");
    assert.equal(Number(response.headers.get("content-length")), Buffer.byteLength(html));
    const head = await fetch(origin + "/", { method: "HEAD" }); assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), response.headers.get("content-length")); assert.equal(await head.text(), "");
  }
  reviewedOrigin = "https://abitcons.com";
  assert.equal(await (await fetch(origin + "/")).text(), source);
  for (const bad of ["https://support.abit.ai.foreign.test", "http://support.abit.ai", "https://user@support.abit.ai", "https://support.abit.ai/path"])
    assert.equal(renderSupportPortalIndex(source, bad), source);
  assert.throws(() => renderSupportPortalIndex("<body>invalid entry</body>", "https://support.abit.ai"),
    rejectWith(503, "SUPPORT_INDEX_INVALID"));
});

test("S04 all eleven retired WordPress exports return valid 410 JSON for directory, index, encoded and HEAD requests", async t => {
  const publicDir = fileURLToPath(new URL("../public", import.meta.url)), origin = await staticServer(t, publicDir);
  const expected = { code: "SUPPORT_LEGACY_EXPORT_RETIRED", error: "This archived WordPress page export is no longer available." };
  for (const id of ["38817", "39087", "39488", "39492", "39493", "39494", "39495", "40487", "40549", "41032", "41035"]) {
    assert.deepEqual(JSON.parse(readFileSync(join(publicDir, "wp-json/wp/v2/pages", id, "index.html"), "utf8")), expected);
    for (const suffix of ["", "/", "/index.html?context=edit"]) {
      const response = await fetch(origin + "/wp-json/wp/v2/pages/" + id + suffix);
      assert.equal(response.status, 410); assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff"); assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("set-cookie"), null); assert.deepEqual(await response.json(), expected);
    }
    const head = await fetch(origin + "/wp-json/wp/v2/pages/" + id + "/index.html", { method: "HEAD" });
    assert.equal(head.status, 410); assert.equal(await head.text(), ""); assert.ok(Number(head.headers.get("content-length")) > 0);
  }
  const encoded = await fetch(origin + "/%77p-json/wp/v2/pages/%33%38%38%31%37/index.html");
  assert.equal(encoded.status, 410); assert.deepEqual(await encoded.json(), expected);
  assert.equal((await fetch(origin + "/wp-json/wp/v2/pages/999999/index.html")).status, 404);
  assert.equal((await fetch(origin + "/wp-json/wp/v2/pages/38817/index.html/more")).status, 404);
  const post = await fetch(origin + "/wp-json/wp/v2/pages/38817/", { method: "POST", body: "{}" });
  assert.equal(post.status, 405); assert.equal(post.headers.get("allow"), "GET, HEAD");
});

test("S03 the exact encoded article alias serves its existing document without a generic decoding fallback", async t => {
  const publicDir = fileURLToPath(new URL("../public", import.meta.url)), origin = await staticServer(t, publicDir);
  const slug = "does-your-business-need-application-development-hire-a-best-app-development-company";
  const disk = join(publicDir, slug + "%ef%bf%bc", "index.html");
  for (const escaped of ["%ef%bf%bc", "%EF%BF%BC", "%25ef%25bf%25bc"]) {
    const route = "/" + slug + escaped + "/index.html";
    assert.equal(resolveSupportStaticFile(publicDir, route).filePath, disk);
    const response = await fetch(origin + route); assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
    assert.match(await response.text(), /Does your Business need Application Development/);
  }
  const directory = await fetch(origin + "/" + slug + "%ef%bf%bc?from=blogs", { redirect: "manual" });
  assert.equal(directory.status, 308); assert.equal(decodeURIComponent(directory.headers.get("location")), "/" + slug + "\ufffc/?from=blogs");
  for (const route of ["/" + slug + "%ef%bf%bc-extra/index.html", "/" + slug + "%ef%bf%bc/other.html",
    "/not-this-article%ef%bf%bc/index.html", "/%61pi/_bootstrap.php"])
    assert.equal((await fetch(origin + route)).status, 404);
  const { root, base } = fixture(t), outside = join(base, "private-article"); mkdirSync(outside);
  writeFileSync(join(outside, "index.html"), "private"); symlinkSync(outside, join(root, slug + "%ef%bf%bc"), "dir");
  assert.equal(resolveSupportStaticFile(root, "/" + slug + "%ef%bf%bc/index.html").status, 404);
});
