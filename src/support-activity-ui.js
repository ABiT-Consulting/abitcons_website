export function supportStaffActivityLabel(item, locale) {
  if (!item?.date) return "";
  const value = item.dateIso ? new Date(item.dateIso) : null;
  if (value && Number.isFinite(value.getTime())) return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Dubai", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
  }).format(value) + " (Dubai)";
  return String(item.date) + " (" + (item.dateTimeZone || "ERP timezone unavailable") + ")";
}


const attachmentLimit = 10 * 1024 * 1024;
const attachmentId = value => typeof value === "string" && value.length > 0 && value.length <= 140 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
export function supportTaskAttachmentPath(taskId, fileId) {
  if (!attachmentId(taskId) || fileId !== undefined && !attachmentId(fileId))
    throw new Error("The task attachment reference is invalid.");
  return "/api/support/tasks/" + encodeURIComponent(taskId) + "/attachments" +
    (fileId === undefined ? "" : "/" + encodeURIComponent(fileId) + "/content");
}
export function verifiedSupportTaskAttachments(value, taskId) {
  supportTaskAttachmentPath(taskId);
  if (!Array.isArray(value?.attachments) || value.attachments.length > 20_000)
    throw new Error("The attachment list could not be verified. Refresh the task.");
  const ids = new Set();
  return value.attachments.map(file => {
    if (!attachmentId(file?.id) || ids.has(file.id) || typeof file.fileName !== "string" || !file.fileName ||
        file.fileName.length > 1024 || /[\u0000-\u001f\u007f]/.test(file.fileName) ||
        !Number.isSafeInteger(file.size) || file.size < 0 || file.downloadUrl !== supportTaskAttachmentPath(taskId, file.id))
      throw new Error("The attachment list could not be verified. Refresh the task.");
    ids.add(file.id);
    return Object.freeze({ id: file.id, fileName: file.fileName, size: file.size,
      downloadUrl: supportTaskAttachmentPath(taskId, file.id) });
  });
}
export async function downloadSupportTaskAttachment({ taskId, attachment, fetchContent, saveDownload, signal } = {}) {
  const [file] = verifiedSupportTaskAttachments({ attachments: [attachment] }, taskId);
  const current = () => { if (signal?.aborted) throw new DOMException("Attachment download cancelled.", "AbortError"); };
  current();
  if (typeof fetchContent !== "function" || typeof saveDownload !== "function") throw new Error("Attachment downloading is unavailable.");
  const response = await fetchContent(file.downloadUrl, { signal });
  current();
  if (!response?.ok) {
    const value = await response?.json?.().catch(() => ({}));
    throw Object.assign(new Error(response?.status === 404 ? "This attachment is no longer available to your account. Refresh the file list."
      : value?.error || "The attachment could not be downloaded."), { status: response?.status });
  }
  if (response.redirected || response.headers.get("content-type")?.split(";")[0].trim() !== "application/octet-stream" ||
      response.headers.get("content-disposition") !== "attachment; filename*=UTF-8''" + encodeURIComponent(file.fileName))
    throw new Error("The attachment response changed. Refresh the file list before downloading again.");
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > attachmentLimit)) {
    await response.body?.cancel(); throw new Error("Attachments must be 10 MB or smaller.");
  }
  const reader = response.body?.getReader?.();
  let bytes;
  if (reader) {
    const chunks = []; let size = 0;
    const abort = () => { void reader.cancel().catch(() => {}); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      while (true) {
        current(); const part = await reader.read(); current(); if (part.done) break;
        size += part.value.byteLength;
        if (size > attachmentLimit) { await reader.cancel(); throw new Error("Attachments must be 10 MB or smaller."); }
        chunks.push(part.value);
      }
      if (length !== null && Number(length) !== size) throw new Error("The attachment download was incomplete. Try again.");
      bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    } finally { signal?.removeEventListener("abort", abort); reader.releaseLock(); }
  } else {
    bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > attachmentLimit) throw new Error("Attachments must be 10 MB or smaller.");
    if (length !== null && Number(length) !== bytes.byteLength) throw new Error("The attachment download was incomplete. Try again.");
  }
  current();
  if (file.size > 0 && bytes.byteLength !== file.size)
    throw new Error("The attachment changed since the file list was loaded. Refresh the file list before downloading again.");
  return saveDownload({ bytes, fileName: file.fileName, mimeType: "application/octet-stream", signal });
}

/** ERP Date fields are calendar days, not midnight instants in the browser zone. */
export function supportDateLabel(value, { locale, empty = "", timeZone } = {}) {
  if (!value) return empty;
  const civil = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(civil ? value + "T00:00:00Z" : value);
  if (!Number.isFinite(date.getTime()) || civil && date.toISOString().slice(0, 10) !== value) return empty;
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric",
    ...(civil ? { timeZone: "UTC" } : timeZone ? { timeZone } : {}) }).format(date);
}
