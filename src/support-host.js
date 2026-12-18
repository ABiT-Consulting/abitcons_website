export const SUPPORT_DEV_META_NAME = "abit-support-dev-runtime";
export const SUPPORT_DEV_META_VALUE = "verified-loopback";
/** Dedicated hosts retain their existing behavior. Only the reviewed loopback HTML opts DEV in. */
export function isVerifiedLoopbackSupportHost(hostname, documentRoot) {
  return new Set(["127.0.0.1", "localhost"]).has(String(hostname || "").toLowerCase()) &&
    documentRoot?.querySelector?.('meta[name="' + SUPPORT_DEV_META_NAME + '"]')?.getAttribute("content") === SUPPORT_DEV_META_VALUE;
}
export function isSupportPortalHost(hostname, documentRoot) {
  return new Set(["support.abitcons.com", "support.abit.ai"]).has(String(hostname || "").toLowerCase()) ||
    isVerifiedLoopbackSupportHost(hostname, documentRoot);
}
