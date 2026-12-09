import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";

const TYPE = "abit-support-email+jws";
const DIGEST_MODE = "REMOVE_ATTESTATION_HEADER_FIELD_CRLF_V1";
const maximumHeaderBytes = 65536;
const maximumAttestationBytes = 16384;
const fail = (message, status = 401) => {
  throw Object.assign(new Error(message), { status, code: "SUPPORT_EMAIL_GATEWAY_UNVERIFIED" });
};
const id = (value, maximum = 500) => typeof value === "string" && value.length > 0 &&
  value.length <= maximum && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const hash = value => createHash("sha256").update(value).digest("hex");
const httpsSite = value => {
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value; }
  catch { return false; }
};
const address = (value, preserveCase = false) => {
  if (!id(value, 320) || !/^[^<>,;:\s@]+@[^<>,;:\s@]+\.[^<>,;:\s@]+$/.test(value))
    fail("A signed single authenticated mailbox and exact envelope recipient are required.");
  return preserveCase ? value : value.toLowerCase();
};
const headerNameValid = value => typeof value === "string" && /^x-[a-z0-9-]{3,80}$/i.test(value) &&
  !["x-auto-response-suppress", "x-support-ack"].includes(value.toLowerCase());
const timeText = value => typeof value === "string" && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isSafeInteger(Date.parse(value)) && Date.parse(value) >= 0;
const freeze = value => {
  if (record(value) || Array.isArray(value)) { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};

/** Pure structure validation; it reads no key, database, mailbox or endpoint. */
export function validateSupportEmailGatewaySettings(settings) {
  const gateway = settings?.gateway;
  if (!gateway) return null;
  const keys = ["provider", "reviewed", "reviewId", "reviewedBy", "expiresAt", "keyId",
    "publicKeyRef", "publicKeySha256", "issuer", "audience", "headerName",
    "permittedAuthenticationMethods", "maximumAgeMs", "maxClockSkewMs"];
  if (!exact(gateway, keys) || gateway.provider !== "SIGNED_JWS_ED25519" || gateway.reviewed !== true ||
      !["reviewId", "reviewedBy", "keyId", "publicKeyRef", "issuer", "audience"].every(key => id(gateway[key])) ||
      !timeText(gateway.expiresAt) || !digest(gateway.publicKeySha256) || !headerNameValid(gateway.headerName) ||
      !Number.isSafeInteger(gateway.maximumAgeMs) || gateway.maximumAgeMs < 1000 ||
      gateway.maximumAgeMs > 24 * 60 * 60 * 1000 ||
      gateway.maxClockSkewMs !== undefined && (!Number.isSafeInteger(gateway.maxClockSkewMs) ||
        gateway.maxClockSkewMs < 0 || gateway.maxClockSkewMs > 300000 ||
        gateway.maxClockSkewMs > gateway.maximumAgeMs) ||
      !Array.isArray(gateway.permittedAuthenticationMethods) ||
      gateway.permittedAuthenticationMethods.length < 1 || gateway.permittedAuthenticationMethods.length > 20 ||
      !gateway.permittedAuthenticationMethods.every(method => id(method, 100)) ||
      new Set(gateway.permittedAuthenticationMethods).size !== gateway.permittedAuthenticationMethods.length)
    fail("An explicit reviewed, pinned Ed25519 Support gateway contract is required.", 503);
  if (!["accountId", "inboxId", "folder", "consumerId", "ingressRef"].every(key => id(settings[key])) ||
      !/^[a-zA-Z0-9._-]+$/.test(settings.replyLocalPart || "") ||
      !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(settings.replyDomain || ""))
    fail("The gateway requires the exact Support mailbox, consumer and reply namespace.", 503);
  return gateway;
}

/**
 * Gateway digest contract:
 *  - the stored MIME header block uses CRLF and is at most 64 KiB;
 *  - there is exactly one configured attestation header field;
 *  - remove that complete physical field, including its continuation lines and
 *    final CRLF, and hash every remaining byte without any normalization;
 *  - preserve the other headers, header/body separator and body exactly;
 *  - continuation chunks of the compact JWS may be folded only between its
 *    ASCII token characters; horizontal whitespace is allowed at chunk edges,
 *    never inside a chunk. Unfolding concatenates those chunks without a space.
 *
 * The signer must strip any sender-supplied copy of this reserved header before
 * signing, add its own one field, and arrange that downstream delivery does not
 * modify the remaining MIME bytes. This is a proposed explicit gateway contract,
 * not evidence that an existing mailbox or Hafilat endpoint already implements it.
 */
export function extractSupportEmailGatewayAttestation(rawMessage, headerName) {
  if (!Buffer.isBuffer(rawMessage) || !rawMessage.length || rawMessage.length > 1024 * 1024 ||
      !headerNameValid(headerName))
    fail("Exact bounded raw MIME and the configured attestation header are required.", 422);
  const separator = rawMessage.indexOf(Buffer.from("\r\n\r\n"));
  if (separator < 0 || separator > maximumHeaderBytes)
    fail("Signed gateway MIME requires one bounded CRLF header block.", 422);
  const fields = [];
  let current = null, offset = 0;
  while (offset < separator + 2) {
    const end = rawMessage.indexOf(Buffer.from("\r\n"), offset);
    if (end < offset || end > separator) fail("Gateway MIME header framing is invalid.", 422);
    const line = rawMessage.subarray(offset, end);
    if (!line.length || line.includes(0) || line.includes(10) || line.includes(13))
      fail("Gateway MIME contains ambiguous header framing.", 422);
    if (line[0] === 32 || line[0] === 9) {
      if (!current) fail("A gateway MIME continuation has no header field.", 422);
      current.lines.push(line);
      current.end = end + 2;
    } else {
      const colon = line.indexOf(58);
      const name = colon > 0 ? line.subarray(0, colon).toString("ascii") : "";
      if (colon < 1 || !/^[A-Za-z0-9-]{1,100}$/.test(name) ||
          line.subarray(0, colon).some(value => value > 127))
        fail("Gateway MIME contains an invalid header field name.", 422);
      current = { name: name.toLowerCase(), start: offset, end: end + 2,
        lines: [line.subarray(colon + 1)] };
      fields.push(current);
    }
    offset = end + 2;
  }
  const matches = fields.filter(field => field.name === headerName.toLowerCase());
  if (matches.length !== 1) fail("Exactly one signed Support gateway attestation is required.");
  const field = matches[0], chunks = [];
  for (const bytes of field.lines) {
    if (bytes.some(value => value > 127)) fail("The signed gateway envelope is not ASCII.");
    const chunk = bytes.toString("ascii").replace(/^[ \t]+|[ \t]+$/g, "");
    if (!/^[A-Za-z0-9_.-]*$/.test(chunk)) fail("Gateway attestation folding or encoding is ambiguous.");
    chunks.push(chunk);
  }
  const compactJws = chunks.join("");
  if (!compactJws.length || compactJws.length > maximumAttestationBytes)
    fail("The signed gateway envelope exceeds its bound.");
  const signedMime = Buffer.concat([rawMessage.subarray(0, field.start), rawMessage.subarray(field.end)]);
  return Object.freeze({ compactJws, mimeSha256: hash(signedMime), bodySha256: hash(rawMessage),
    digestMode: DIGEST_MODE });
}

function decoded(segment, maximum) {
  if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment) ||
      segment.length > Math.ceil(maximum * 4 / 3) + 2)
    fail("The gateway JWS uses an invalid or excessive base64url segment.");
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.length > maximum || bytes.toString("base64url") !== segment)
    fail("The gateway JWS encoding is not canonical.");
  return bytes;
}
function decodedJson(segment, maximum) {
  const bytes = decoded(segment, maximum);
  const text = bytes.toString("utf8");
  let value;
  try { value = JSON.parse(text); } catch { fail("The signed gateway JSON is invalid."); }
  // Minimal UTF-8 JSON disallows duplicate keys, noncanonical escapes, whitespace
  // ambiguity and invalid UTF-8. The gateway signs these exact compact segments.
  if (!record(value) || Buffer.from(text, "utf8").compare(bytes) !== 0 || JSON.stringify(value) !== text)
    fail("The gateway requires unambiguous minimal UTF-8 JSON objects.");
  return value;
}

/**
 * Config-selected independent sender authentication. The private config selects
 * this provider and pins the exact PEM bytes/kid/issuer/audience/auth methods.
 * The gateway, not an email author, owns the Ed25519 private key. It must:
 *  1. independently authenticate the exact sender mailbox using an approved
 *     method; From, SPF/DKIM/DMARC strings or Authentication-Results alone are
 *     insufficient evidence of that individual mailbox's authority;
 *  2. bind the real SMTP envelope recipient, raw MIME digest, environment, ERP
 *     site, account, inbox, folder, consumer and ingress reference;
 *  3. issue a unique unpredictable jti (at least 128 bits of entropy), current
 *     iat/nbf/exp integer Unix seconds, no broader lifetime than maximumAgeMs;
 *  4. preserve this exact attestation on redelivery. Never reuse a jti for a
 *     different message, mailbox, signature/key or scope.
 *
 * Protected JWS header: {alg:"EdDSA",kid:<configured>,typ:"abit-support-email+jws"}.
 * Claims v1: iss,aud,jti,iat,nbf,exp,environment,application:"support",erpSite,
 * accountId,inboxId,folder,consumerId,ingressRef,digestMode,mimeSha256,
 * senderAuthenticated:true,authenticatedSender,envelopeTo,authenticationMethod.
 *
 * No runtime endpoint, gateway deployment, sender mapping or acceptance is
 * invented here. The existing command workflow must still verify the Admin's
 * ERP authority, reply token, thread and exact assignment before any native write.
 */
export function createSupportEmailGatewayVerifier({
  db, settings, erpSite, environment = "DEV", resolveSecret,
  checkConfiguration = () => {}, clock = Date.now,
} = {}) {
  const supplied = validateSupportEmailGatewaySettings(settings);
  if (!supplied) return null;
  if (!db?.prepare || !db?.exec || db.isOpen !== true || !httpsSite(erpSite) ||
      !["DEV", "PRODUCTION"].includes(environment) || typeof resolveSecret !== "function" ||
      typeof checkConfiguration !== "function" || typeof clock !== "function")
    fail("The signed gateway needs its existing private database and exact runtime configuration.", 503);
  const gateway = freeze(JSON.parse(JSON.stringify(supplied)));
  const scope = Object.freeze({ application: "support", erpSite, accountId: settings.accountId,
    inboxId: settings.inboxId, folder: settings.folder, consumerId: settings.consumerId });
  const replyDomain = settings.replyDomain.toLowerCase(), replyPrefix = settings.replyLocalPart.toLowerCase() + "+";
  const reference = settings.ingressRef;
  const scopeSha256 = hash(JSON.stringify({ environment, ...scope, reference }));
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) fail("The gateway verifier clock is invalid.", 503);
    return value;
  };
  const check = () => {
    checkConfiguration();
    if (Date.parse(gateway.expiresAt) <= now()) fail("The signed gateway owner review has expired.", 503);
    if (db.isOpen !== true) fail("The durable gateway replay store is unavailable.", 503);
  };
  check();
  let replayReady = false;
  const remember = ({ claims, jws, rawHash, verifiedMs }) => {
    if (!replayReady) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS support_email_gateway_receipts(
          environment TEXT NOT NULL,erp_site TEXT NOT NULL,issuer TEXT NOT NULL,audience TEXT NOT NULL,
          proof_id TEXT NOT NULL,scope_sha256 TEXT NOT NULL,mime_sha256 TEXT NOT NULL,body_sha256 TEXT NOT NULL,
          claims_sha256 TEXT NOT NULL,attestation_sha256 TEXT NOT NULL,key_id TEXT NOT NULL,
          issued_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,verified_ms INTEGER NOT NULL,
          PRIMARY KEY(environment,erp_site,issuer,audience,proof_id));
        CREATE TRIGGER IF NOT EXISTS support_email_gateway_receipts_immutable
          BEFORE UPDATE ON support_email_gateway_receipts BEGIN SELECT RAISE(ABORT,'Gateway replay receipts are immutable'); END;
      `);
      replayReady = true;
    }
    const identity = [environment, erpSite, gateway.issuer, gateway.audience, claims.jti];
    const values = [scopeSha256, claims.mimeSha256, rawHash, hash(JSON.stringify(claims)), hash(jws),
      gateway.keyId, claims.iat * 1000, claims.exp * 1000];
    db.prepare("INSERT OR IGNORE INTO support_email_gateway_receipts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(...identity, ...values, verifiedMs);
    const retained = db.prepare("SELECT scope_sha256,mime_sha256,body_sha256,claims_sha256,attestation_sha256,key_id," +
      "issued_ms,expires_ms FROM support_email_gateway_receipts WHERE environment=? AND erp_site=? AND issuer=? AND audience=? AND proof_id=?")
      .get(...identity);
    if (!retained || JSON.stringify(Object.values(retained)) !== JSON.stringify(values))
      fail("The gateway replay identity was already bound to different bytes, scope, claims or key.", 409);
  };
  return Object.freeze({
    reviewed: true, reference, authenticatesSender: true,
    async verify(input) {
      check();
      if (!input || input.reference !== reference || Object.keys(scope).some(key => input[key] !== scope[key]) ||
          !Buffer.isBuffer(input.rawMessage) || !digest(input.bodySha256))
        fail("The exact Support gateway request and raw-message digest are required.", 403);
      const rawMessage = Buffer.from(input.rawMessage), evidence = extractSupportEmailGatewayAttestation(rawMessage, gateway.headerName);
      if (input.bodySha256 !== evidence.bodySha256) fail("The parsed and signed raw MIME bytes differ.", 409);
      const parts = evidence.compactJws.split(".");
      if (parts.length !== 3) fail("A compact signed gateway JWS is required.");
      const header = decodedJson(parts[0], 2048);
      if (!exact(header, ["alg", "kid", "typ"]) || header.alg !== "EdDSA" ||
          header.kid !== gateway.keyId || header.typ !== TYPE)
        fail("The gateway signing algorithm, key identity or envelope type differs from the pinned contract.");
      const claims = decodedJson(parts[1], 10000), signature = decoded(parts[2], 64);
      if (signature.length !== 64) fail("The Ed25519 gateway signature is invalid.");
      const keyValue = await resolveSecret(gateway.publicKeyRef);
      check();
      const keyBytes = typeof keyValue === "string" ? Buffer.from(keyValue, "utf8") :
        Buffer.isBuffer(keyValue) ? Buffer.from(keyValue) : null;
      if (!keyBytes || keyBytes.length > 8192 || hash(keyBytes) !== gateway.publicKeySha256 ||
          !/^-----BEGIN PUBLIC KEY-----\r?\n[\s\S]+-----END PUBLIC KEY-----\s*$/.test(keyBytes.toString("ascii")))
        fail("The gateway public-key reference differs from its exact reviewed PEM digest.", 503);
      let publicKey;
      try { publicKey = createPublicKey({ key: keyBytes, format: "pem", type: "spki" }); }
      catch { fail("The pinned gateway public key cannot be parsed.", 503); }
      if (publicKey.asymmetricKeyType !== "ed25519" ||
          !verifySignature(null, Buffer.from(parts[0] + "." + parts[1], "ascii"), publicKey, signature))
        fail("The gateway attestation signature could not be authenticated.");
      const claimKeys = ["v", "iss", "aud", "jti", "iat", "nbf", "exp", "environment", "application", "erpSite",
        "accountId", "inboxId", "folder", "consumerId", "ingressRef", "digestMode", "mimeSha256",
        "senderAuthenticated", "authenticatedSender", "envelopeTo", "authenticationMethod"];
      if (!exact(claims, claimKeys) || claims.v !== 1 || claims.iss !== gateway.issuer || claims.aud !== gateway.audience ||
          !/^[A-Za-z0-9_-]{22,128}$/.test(claims.jti || "") || claims.environment !== environment ||
          Object.keys(scope).some(key => claims[key] !== scope[key]) || claims.ingressRef !== reference ||
          claims.digestMode !== DIGEST_MODE || claims.mimeSha256 !== evidence.mimeSha256 ||
          claims.senderAuthenticated !== true || !gateway.permittedAuthenticationMethods.includes(claims.authenticationMethod))
        fail("Authenticated gateway claims do not match the exact Support message and recipient scope.", 403);
      const currentMs = now(), skew = gateway.maxClockSkewMs ?? Math.min(30000, gateway.maximumAgeMs);
      if (![claims.iat, claims.nbf, claims.exp].every(value => Number.isSafeInteger(value) && value >= 0 &&
            Number.isSafeInteger(value * 1000)) ||
          claims.nbf > claims.iat || claims.exp <= claims.iat || claims.iat * 1000 > currentMs + skew ||
          claims.nbf * 1000 > currentMs + skew || currentMs - claims.iat * 1000 > gateway.maximumAgeMs ||
          claims.exp * 1000 <= currentMs || (claims.exp - claims.iat) * 1000 > gateway.maximumAgeMs)
        fail("The signed gateway event is stale, future-dated or outside its reviewed lifetime.");
      const authenticatedSender = address(claims.authenticatedSender);
      if (authenticatedSender !== address(input.parsedFrom))
        fail("The independently authenticated sender does not match the authored mailbox.", 403);
      const envelopeTo = address(claims.envelopeTo, true), at = envelopeTo.lastIndexOf("@");
      const local = envelopeTo.slice(0, at), domain = envelopeTo.slice(at + 1).toLowerCase();
      if (domain !== replyDomain || !local.toLowerCase().startsWith(replyPrefix) ||
          !/^[A-Za-z0-9_-]{32,128}$/.test(local.slice(replyPrefix.length)))
        fail("The signed real envelope recipient is outside the exact Support reply namespace.", 403);
      check();
      remember({ claims, jws: evidence.compactJws, rawHash: evidence.bodySha256, verifiedMs: currentMs });
      return Object.freeze({ verified: true, ...scope, bodySha256: evidence.bodySha256,
        senderAuthenticated: true, authenticatedSender, envelopeTo,
        authenticationMethod: claims.authenticationMethod, proofId: claims.jti });
    },
  });
}
