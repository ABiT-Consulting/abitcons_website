export const SUPPORT_DEV_META_NAME = "abit-support-dev-runtime";
export const SUPPORT_DEV_META_VALUE = "verified-loopback";
/** Dedicated hosts retain their existing behavior. Only the reviewed loopback HTML opts DEV in. */
export function isSupportPortalHost(hostname, documentRoot) {
  const host = String(hostname || "").toLowerCase();
  if (new Set(["support.abitcons.com", "support.abit.ai"]).has(host)) return true;
  return new Set(["127.0.0.1", "localhost"]).has(host) &&
    documentRoot?.querySelector?.('meta[name="' + SUPPORT_DEV_META_NAME + '"]')?.getAttribute("content") === SUPPORT_DEV_META_VALUE;
}
