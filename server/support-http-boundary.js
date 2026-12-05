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

/** Decode UTF-8 once, enforce bytes, and let the caller send a complete error response. */
export function readSupportJsonBody(request, { maxBytes = 1_000_000 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError("A positive byte limit is required.");
  return new Promise((resolveJson, reject) => {
    let chunks = [], size = 0, settled = false;
    const fail = (status, code, message) => {
      if (settled) return;
      settled = true;
      chunks = [];
      reject(boundaryError(status, code, message));
      // Do not destroy the socket before the handler has written its 400/413.
      // Discard subsequent data without retaining any of the rejected payload.
      request.resume?.();
    };
    request.on("data", chunk => {
      if (settled) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.byteLength;
      if (size > maxBytes) {
        fail(413, "SUPPORT_REQUEST_BODY_TOO_LARGE", "Request body is too large.");
        return;
      }
      chunks.push(bytes);
    });
    request.on("end", () => {
      if (settled) return;
      try {
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
        const value = raw ? JSON.parse(raw) : {};
        settled = true; chunks = [];
        resolveJson(value);
      } catch {
        fail(400, "SUPPORT_REQUEST_JSON_INVALID", "Request body must be valid UTF-8 JSON.");
      }
    });
    request.on("aborted", () => fail(400, "SUPPORT_REQUEST_BODY_INTERRUPTED", "The request body was interrupted."));
    request.on("error", () => fail(400, "SUPPORT_REQUEST_BODY_INTERRUPTED", "The request body was interrupted."));
    const declared = request.headers?.["content-length"];
    if (typeof declared === "string" && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
      fail(413, "SUPPORT_REQUEST_BODY_TOO_LARGE", "Request body is too large.");
    }
  });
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
  // Normalize the reserved routing prefix before evaluating API boundaries.
  // Preserve opaque API identifiers: route handlers intentionally decode each
  // parameter once (a Task may legitimately contain "/" or a literal "%2F").
  const separator = url.pathname.indexOf("/", 1);
  const prefix = separator < 0 ? url.pathname : url.pathname.slice(0, separator);
  const normalizedPrefix = decodeSupportPathname(prefix);
  if (normalizedPrefix === "/api") {
    decodeSupportPathname(url.pathname, { recursive: false });
    url.pathname = "/api" + (separator < 0 ? "" : url.pathname.slice(separator));
  } else {
    const pathname = decodeSupportPathname(url.pathname);
    url.pathname = pathname.split("/").map(segment => encodeURIComponent(segment)).join("/");
  }
  return url;
}

export function decodeSupportPathname(pathname, { recursive = true } = {}) {
  if (typeof pathname !== "string") {
    throw boundaryError(400, "SUPPORT_REQUEST_PATH_INVALID", "The request path is invalid.");
  }
  let decoded = pathname;
  for (let depth = 0; depth < 8; depth += 1) {
    try { decoded = decodeURIComponent(decoded); }
    catch {
      throw boundaryError(400, "SUPPORT_REQUEST_PATH_INVALID", "The request path contains invalid encoding.");
    }
    if (!decoded.startsWith("/") || controlCharacters.test(decoded) || decoded.includes("\\")) {
      throw boundaryError(400, "SUPPORT_REQUEST_PATH_INVALID", "The request path is invalid.");
    }
    if (!recursive || !/%[a-f0-9]{2}/i.test(decoded)) return decoded;
  }
  throw boundaryError(400, "SUPPORT_REQUEST_PATH_INVALID", "The request path contains excessive encoding.");
}

// Defense in depth: bundled server sources are never public static content,
// even when a reverse proxy or caller reaches the static handler directly.
export function isSupportPrivatePath(pathname) {
  if (typeof pathname === "string" && (pathname.toLowerCase() === "/api" || pathname.toLowerCase().startsWith("/api/"))) return true;
  const path = decodeSupportPathname(pathname);
  const segments = path.toLowerCase().split("/").filter(Boolean);
  return segments.some(segment => segment.startsWith(".")) ||
    ["api", "server", "src", "tests", "scripts", "node_modules", "configuration", "docs", "platforms"].includes(segments[0]) ||
    segments.some(segment => /\.(?:php\d*|phtml|phar|py|sh|ps1|cjs|mjs|sqlite(?:3)?|db|env|map)(?:\.|$)/i.test(segment)) ||
    segments.some(segment => ["package.json", "package-lock.json", "agents.md"].includes(segment));
}

export function isSupportPublicNavigation(request, pathname) {
  return request.method === "GET" &&
    request.headers?.["sec-fetch-mode"] === "navigate" &&
    request.headers?.["sec-fetch-dest"] === "document" &&
    !isSupportPrivatePath(pathname);
}

export const SUPPORT_FRAME_HEADERS = Object.freeze({
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
});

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
      (request.headers?.["sec-fetch-site"] === "cross-site" && !isSupportPublicNavigation(request, requestUrl.pathname))) return null;
  if (requestUrl.pathname.toLowerCase() === "/api" || requestUrl.pathname.toLowerCase().startsWith("/api/")) return null;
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

/** Metadata for a reviewed dedicated Support runtime; ordinary website HTML stays intact. */
export function renderSupportPortalIndex(html, publicOrigin) {
  let origin;
  try { origin = new URL(publicOrigin); } catch { return html; }
  if (origin.protocol !== "https:" || origin.origin !== publicOrigin ||
      !["support.abit.ai", "support.abitcons.com"].includes(origin.hostname)) return html;
  if (typeof html !== "string" || !/<head\b[^>]*>[\s\S]*?<\/head>/i.test(html))
    throw boundaryError(503, "SUPPORT_INDEX_INVALID", "The Support entry page is unavailable.");
  const title = "ABIT Care | Support Portal";
  const description = "Sign in to ABIT Care to manage support tasks, conversations and work time.";
  return html.replace(/(<head\b[^>]*>)([\s\S]*?)(<\/head>)/i, (_all, open, head, close) => {
    const stripped = head.replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, "")
      .replace(/<link\b(?=[^>]*\brel\s*=\s*["']canonical["'])[^>]*>/gi, "")
      .replace(/<meta\b(?=[^>]*\b(?:name|property)\s*=\s*["'](?:description|keywords|og:title|og:description|og:url|og:site_name|twitter:title|twitter:description)["'])[^>]*>/gi, "");
    return open + stripped + '\n<title>' + title + '</title>\n<link rel="canonical" href="' + origin.origin + '/">\n' +
      '<meta name="description" content="' + description + '">\n' +
      '<meta property="og:title" content="' + title + '">\n' +
      '<meta property="og:description" content="' + description + '">\n' +
      '<meta property="og:url" content="' + origin.origin + '/">\n' +
      '<meta property="og:site_name" content="ABIT Care">\n' +
      '<meta name="twitter:title" content="' + title + '">\n' +
      '<meta name="twitter:description" content="' + description + '">\n' + close;
  });
}

const retiredWordPressPageIds = new Set(["38817", "39087", "39488", "39492", "39493", "39494",
  "39495", "40487", "40549", "41032", "41035"]);
const retiredArchiveBody = JSON.stringify({ code: "SUPPORT_LEGACY_EXPORT_RETIRED",
  error: "This archived WordPress page export is no longer available." });
const isRetiredWordPressPage = pathname => {
  const match = /^\/wp-json\/wp\/v2\/pages\/(\d+)(?:\/(?:index\.html)?)?$/.exec(decodeSupportPathname(pathname));
  return Boolean(match && retiredWordPressPageIds.has(match[1]));
};
// The legacy export stored literal percent escapes in this one directory name.
// Keep the compatibility mapping exact; never fall back to arbitrary encoded paths.
const legacyArticleSlug = "does-your-business-need-application-development-hire-a-best-app-development-company";
const legacyArticleDiskPath = "/" + legacyArticleSlug + "%ef%bf%bc";
const resolveLegacyArticlePath = pathname => {
  const source = "/" + legacyArticleSlug + "\ufffc";
  return pathname === source || pathname === source + "/" || pathname === source + "/index.html"
    ? legacyArticleDiskPath + pathname.slice(source.length) : pathname;
};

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
  if (isSupportPrivatePath(encodedPathname)) return missing();
  const lexicalRoot = resolve(publicDir);
  let path = resolve(lexicalRoot, "." + resolveLegacyArticlePath(pathname));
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
  if (isRetiredWordPressPage(requestUrl.pathname)) {
    response.writeHead(410, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff", "Content-Length": Buffer.byteLength(retiredArchiveBody) });
    response.end(request.method === "HEAD" ? undefined : retiredArchiveBody);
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
      ...(html ? SUPPORT_FRAME_HEADERS : {}),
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
    ...(extension === ".html" ? { "Cache-Control": "no-store", ...SUPPORT_FRAME_HEADERS } : {}),
  });
  if (request.method === "HEAD") { response.end(); return; }
  if (rendered !== null) { response.end(rendered); return; }
  const stream = createReadStream(file.filePath);
  stream.on("error", () => response.destroy());
  response.on("close", () => stream.destroy());
  stream.pipe(response);
}
