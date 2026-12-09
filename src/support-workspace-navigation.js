// View state is navigation only. Callers still resolve every view through the
// current server-verified capability set before rendering any protected content.
export function parseSupportWorkspaceRoute(hash) {
  const value = typeof hash === "string" ? hash : "";
  if (!value.startsWith("#support-portal")) return { code: "", tab: "" };
  const match = /^#support-portal(?:\/([^?]*))?(?:\?([^#]*))?$/.exec(value);
  if (!match) return { code: "", tab: "" };
  let code = "";
  try { code = decodeURIComponent(match[1] || "").trim(); } catch { return { code: "", tab: "" }; }
  if (/[\u0000-\u001f\u007f]/u.test(code)) return { code: "", tab: "" };
  const tabs = new URLSearchParams(match[2] || "").getAll("view");
  const tab = tabs.length === 1 && /^[a-z][a-z-]{0,39}$/.test(tabs[0]) ? tabs[0] : "";
  return { code, tab };
}
export function supportWorkspaceHash(code, tab = "") {
  return "#support-portal" + (code ? "/" + encodeURIComponent(code) : "") +
    (tab ? "?view=" + encodeURIComponent(tab) : "");
}
