const fail = (message, status = 503) => { throw Object.assign(new Error(message), { status }); };
const docstatus = value => (typeof value === "number" || typeof value === "string" && value.trim() !== "") ? Number(value) : NaN;
const exact = value => typeof value === "string" && value && value === value.trim() && value.length <= 180 &&
  !/[\u0000-\u001f\u007f]/u.test(value);

/**
 * Read actual ERP Timesheet rows, completely paged and scoped to the exact
 * Employee linked to this canonical ERP user. No Task-wide totals or local
 * timer ledger totals are substituted for native time.
 */
export function createSupportOwnTimeReader({ erpSite, providers, pageSize = 100, maxPages = 200 } = {}) {
  if (typeof erpSite !== "string" || !["authorize", "listTimesheetsPage", "readTimesheet"].every(name =>
    typeof providers?.[name] === "function") || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000 ||
    !Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 1000) throw new Error("Invalid native own-time reader configuration.");
  return async scope => {
    if (scope?.erpSite !== erpSite || !exact(scope.erpUser) || !Array.isArray(scope.taskIds) ||
        scope.taskIds.length > 10000 || scope.taskIds.some(id => !exact(id)) ||
        new Set(scope.taskIds).size !== scope.taskIds.length) fail("Invalid own-time identity or Task scope.", 401);
    const proof = await providers.authorize(scope);
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser ||
        !exact(proof.employee?.name) || proof.employee.user_id !== scope.erpUser || !exact(proof.employee.company)) {
      fail("Exact native Employee attribution is unavailable.");
    }
    const employee = proof.employee.name;
    const ids = new Set(), records = [];
    let finished = false, total = null;
    for (let page = 0; page < maxPages; page++) {
      const result = await providers.listTimesheetsPage(scope, { employee, offset: page * pageSize, limit: pageSize,
        docstatuses: [0, 1], orderBy: "name asc" });
      if (!Array.isArray(result?.rows) || result.rows.length > pageSize) fail("Native own-time page is incomplete.");
      if (result.total != null) {
        if (!Number.isSafeInteger(result.total) || result.total < 0 || total !== null && total !== result.total) {
          fail("Native own-time pagination changed during the read.");
        }
        total = result.total;
      }
      for (const row of result.rows) {
        if (!exact(row?.name) || ids.has(row.name) || row.employee !== employee || ![0, 1].includes(docstatus(row.docstatus))) {
          fail("Native own-time page returned inconsistent identity or duplicate records.");
        }
        ids.add(row.name); records.push(row.name);
      }
      if (result.rows.length < pageSize) { finished = true; break; }
    }
    if (!finished || total !== null && records.length !== total) fail("Native own-time pagination is incomplete.");
    const values = new Map(scope.taskIds.map(id => [id, 0]));
    let drafts = 0, submitted = 0, cancelledDuringRead = 0;
    for (const id of records) {
      const doc = await providers.readTimesheet(scope, id);
      if (doc?.name !== id || doc.employee !== employee || ![0, 1, 2].includes(docstatus(doc.docstatus)) ||
          !Array.isArray(doc.time_logs)) fail("Native own-time record could not be verified.");
      if (docstatus(doc.docstatus) === 2) { cancelledDuringRead++; continue; }
      if (docstatus(doc.docstatus) === 0) drafts++; else submitted++;
      const childIds = new Set();
      for (const line of doc.time_logs) {
        if (line.name) {
          if (!exact(line.name) || childIds.has(line.name)) fail("Native own-time detail is duplicated.");
          childIds.add(line.name);
        }
        if (!values.has(line.task)) continue;
        const hours = typeof line.hours === "number" || typeof line.hours === "string" && line.hours.trim() !== ""
          ? Number(line.hours) : NaN;
        if (!Number.isFinite(hours) || hours < 0) fail("Native own-time detail has invalid hours.");
        values.set(line.task, values.get(line.task) + hours * 3600);
      }
    }
    // Recheck the canonical identity after all native reads, before disclosure.
    const final = await providers.authorize(scope);
    if (final?.verified !== true || final.erpSite !== erpSite || final.erpUser !== scope.erpUser ||
        final.employee?.name !== employee || final.employee.user_id !== scope.erpUser || final.employee.company !== proof.employee.company) {
      fail("Native own-time identity changed during the read.", 403);
    }
    return { erpSite, erpUser: scope.erpUser, complete: true,
      entries: [...values].map(([erpTaskId, seconds]) => ({ erpTaskId, seconds })),
      native: { documents: records.length, drafts, submitted, cancelledDuringRead } };
  };
}
