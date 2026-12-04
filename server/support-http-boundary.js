import { createReadStream, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const SUPPORT_LOGIN_MAX_LENGTH = 254;
export const SUPPORT_PASSWORD_MAX_LENGTH = 1024;
const controlCharacters = /[\u0000-\u001f\u007f]/u;
const emailAddress = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const loopback = address => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);
const boundaryError = (status, code, message) => Object.assign(new Error(message), { status, code });

/** Validate shape and bounds before any ERP/Odoo lookup; never alter password bytes. */
export function supportSigninCredentials(body) {
  const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const suppliedLogin = input.login ?? input.username ?? input.email;
  const password = input.password;
  if (typeof suppliedLogin !== "string" || typeof password !== "string" ||
      !suppliedLogin.trim() || !password) {
    throw boundaryError(422, "SUPPORT_SIGNIN_REQUIRED", "Username and password are required.");
  }
  // Check the supplied value as well as its trimmed form: whitespace padding must
  // not turn an unbounded request into a short identifier.
  if (suppliedLogin.length > SUPPORT_LOGIN_MAX_LENGTH) {
    throw boundaryError(422, "SUPPORT_SIGNIN_LOGIN_TOO_LONG",
      "Username or email must be " + SUPPORT_LOGIN_MAX_LENGTH + " characters or fewer.");
  }
  if (password.length > SUPPORT_PASSWORD_MAX_LENGTH) {
    throw boundaryError(422, "SUPPORT_SIGNIN_PASSWORD_TOO_LONG",
      "Password must be " + SUPPORT_PASSWORD_MAX_LENGTH + " characters or fewer.");
  }
  const login = suppliedLogin.trim();
  if (controlCharacters.test(suppliedLogin) || (login.includes("@") && !emailAddress.test(login))) {
    throw boundaryError(422, "SUPPORT_SIGNIN_LOGIN_INVALID", "Enter a valid username or email address.");
  }
  return { login, password };
}

/** Parse only the request target; no host, path or credential is echoed in errors. */
export function parseSupportRequestUrl(request) {
  const target = request.url || "/";
  if (typeof target !== "string" || controlCharacters.test(target)) {
    throw boundaryError(400, "SUPPORT_REQUEST_URL_INVALID", "The request URL is invalid.");
  }
  let url;
  try {
    url = new URL(target, "http://" + (request.headers?.host || "localhost"));
  } catch {
    throw boundaryError(400, "SUPPORT_REQUEST_URL_INVALID", "The request URL is invalid.");
  }
  decodeSupportPathname(url.pathname);
  return url;
}

export function decodeSupportPathname(pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch {
    throw boundaryError(400, "SUPPORT_REQUEST_PATH_INVALID", "The request path contains invalid encoding.");
  }
  if (!decoded.startsWith("/") || controlCharacters.test(decoded) || decoded.includes("\\")) {
    throw boundaryError(400, "SUPPORT_REQUEST_PATH_INVALID", "The request path is invalid.");
  }
  return decoded;
}

/**
 * Only public read navigation may upgrade the exact reviewed origin. The caller
 * first runs the production guard and passes its denial. API requests, mutations,
 * foreign origins and untrusted proxy hops keep the original rejection.
 */
export function supportPublicHttpsRedirect(request, requestUrl, {
  publicOrigin, port, restriction,
} = {}) {
  if (restriction?.status !== 403 || restriction.code !== "SUPPORT_PRODUCTION_ORIGIN_DENIED" ||
      !["GET", "HEAD"].includes(request.method) || !loopback(request.socket?.remoteAddress)) return null;
  let origin;
  try { origin = new URL(publicOrigin); } catch { return null; }
  if (origin.protocol !== "https:" || origin.origin !== publicOrigin ||
      origin.pathname !== "/" || origin.search || origin.hash || origin.username || origin.password) return null;
  const host = String(request.headers?.host || "").toLowerCase();
  const forwardedHost = String(request.headers?.["x-forwarded-host"] || "").toLowerCase();
  const proto = String(request.headers?.["x-forwarded-proto"] || "").toLowerCase();
  const localHost = ["127.0.0.1:" + port, "localhost:" + port].includes(host);
  if (proto !== "http" || (forwardedHost && forwardedHost !== origin.host) ||
      (forwardedHost || host) !== origin.host || (host !== origin.host && !localHost) ||
      (request.headers?.origin && request.headers.origin !== publicOrigin) ||
      request.headers?.["sec-fetch-site"] === "cross-site") return null;
  const pathname = decodeSupportPathname(requestUrl.pathname);
  if (pathname === "/api" || pathname.startsWith("/api/")) return null;
  return {
    status: 308,
    headers: {
      Location: publicOrigin + requestUrl.pathname + requestUrl.search,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Length": "0",
    },
  };
}

/** Only fields already verified by the runtime candidate manifest are public. */
export function supportPublicBuildInfo(identity) {
  if (!identity || !/^[a-f0-9]{40}$/.test(identity.sourceRevision || "") ||
      !/^\d+$/.test(String(identity.buildId || ""))) return null;
  return Object.freeze({
    application: "ABiT Support Portal",
    sourceRevision: identity.sourceRevision,
    buildId: String(identity.buildId),
  });
}

const inside = (path, root) => {
  const remainder = relative(root, path);
  return remainder === "" || (!isAbsolute(remainder) && remainder !== ".." && !remainder.startsWith(".." + sep));
};
const missing = () => ({ status: 404 });
const inaccessibleFile = error => {
  if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(error?.code)) return missing();
  throw boundaryError(500, "SUPPORT_STATIC_READ_FAILED", "The requested page could not be read.");
};

/** Resolve an existing file or its own directory index, never the root SPA fallback. */
export function resolveSupportStaticFile(publicDir, encodedPathname) {
  const pathname = decodeSupportPathname(encodedPathname);
  const lexicalRoot = resolve(publicDir);
  let path = resolve(lexicalRoot, "." + pathname);
  if (!inside(path, lexicalRoot)) return missing();
  try {
    const root = realpathSync(lexicalRoot);
    path = realpathSync(path);
    if (!inside(path, root)) return missing();
    let stat = statSync(path);
    const directory = stat.isDirectory();
    if (directory) {
      path = realpathSync(join(path, "index.html"));
      if (!inside(path, root)) return missing();
      stat = statSync(path);
    }
    if (!stat.isFile()) return missing();
    return { status: 200, filePath: path, size: stat.size,
      rootIndex: path === join(root, "index.html"),
      needsTrailingSlash: directory && !encodedPathname.endsWith("/") };
  } catch (error) { return inaccessibleFile(error); }
}

const notFoundHtml = '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Page not found | ABiT Support</title></head><body>' +
  '<main><h1>Page not found</h1><p>The page you requested is not available.</p>' +
  '<p><a href="/#support-portal">Return to Support Portal</a></p></main></body></html>';

export function serveSupportStatic(request, response, requestUrl, {
  publicDir, mimeTypes, renderIndex = null,
}) {
  if (!["GET", "HEAD"].includes(request.method || "")) {
    response.writeHead(405, { Allow: "GET, HEAD", "Cache-Control": "no-store", "Content-Length": "0" });
    response.end();
    return;
  }
  const file = resolveSupportStaticFile(publicDir, requestUrl.pathname);
  if (file.status !== 200) {
    const html = String(request.headers?.accept || "").includes("text/html");
    const body = html ? notFoundHtml : "Not found.";
    response.writeHead(404, {
      "Content-Type": html ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Content-Length": Buffer.byteLength(body),
    });
    response.end(request.method === "HEAD" ? undefined : body);
    return;
  }
  if (file.needsTrailingSlash) {
    response.writeHead(308, {
      Location: requestUrl.pathname + "/" + requestUrl.search,
      "Cache-Control": "no-store", "Content-Length": "0",
    });
    response.end();
    return;
  }
  const rendered = file.rootIndex && renderIndex ? renderIndex(readFileSync(file.filePath, "utf8")) : null;
  const extension = extname(file.filePath).toLowerCase();
  response.writeHead(200, {
    "Content-Type": mimeTypes[extension] || "application/octet-stream",
    "Content-Length": rendered === null ? file.size : Buffer.byteLength(rendered),
    "X-Content-Type-Options": "nosniff",
    ...(extension === ".html" ? { "Cache-Control": "no-store" } : {}),
  });
  if (request.method === "HEAD") { response.end(); return; }
  if (rendered !== null) { response.end(rendered); return; }
  const stream = createReadStream(file.filePath);
  stream.on("error", () => response.destroy());
  response.on("close", () => stream.destroy());
  stream.pipe(response);
}
