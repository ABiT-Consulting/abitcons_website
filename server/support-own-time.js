const fail = (message, status = 503) => { throw Object.assign(new Error(message), { status }); };
const docstatus = value => (typeof value === "number" || typeof value === "string" && value.trim() !== "") ? Number(value) : NaN;
const exact = value => typeof value === "string" && value && value === value.trim() && value.length <= 180 &&
  !/[\u0000-\u001f\u007f]/u.test(value);

/** Fully paged native Employee-scoped own totals. Never substitute Task-wide totals. */
export function createSupportOwnTimeReader({ erpSite, providers, pageSize = 100, maxPages = 200 } = {}) {
  if (typeof erpSite !== "string" || !["authorize", "listTimesheetsPage", "readTimesheet"].every(name =>
    typeof providers?.[name] === "function") || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000 ||
    !Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 1000) throw new Error("Invalid native own-time reader configuration.");
  const employeesOf = (proof, scope, status = 503) => {
    const employees = Array.isArray(proof?.employees) ? proof.employees : proof?.employee ? [proof.employee] : [];
    if (proof?.verified !== true || proof.erpSite !== erpSite || proof.erpUser !== scope.erpUser || !employees.length ||
        employees.some(row => !exact(row.name) || row.user_id !== scope.erpUser || !exact(row.company)) ||
        new Set(employees.map(row => row.name)).size !== employees.length) {
      fail("Exact complete native Employee attribution is unavailable.", status);
    }
    return [...employees].sort((a, b) => a.name.localeCompare(b.name));
  };
  const fingerprint = rows => JSON.stringify(rows.map(row => [row.name, row.user_id, row.company]));
  return async scope => {
    if (scope?.erpSite !== erpSite || !exact(scope.erpUser) || !Array.isArray(scope.taskIds) ||
        scope.taskIds.length > 10000 || scope.taskIds.some(id => !exact(id)) ||
        new Set(scope.taskIds).size !== scope.taskIds.length) fail("Invalid own-time identity or Task scope.", 401);
    const employees = employeesOf(await providers.authorize(scope), scope);
    const ids = new Set(), records = [], employeeMap = new Map(employees.map(row => [row.name, row]));
    for (const mapped of employees) {
      let finished = false, total = null, count = 0;
      for (let page = 0; page < maxPages; page++) {
        const result = await providers.listTimesheetsPage(scope, { employee: mapped.name, offset: page * pageSize, limit: pageSize,
          docstatuses: [0, 1], orderBy: "name asc" });
        if (!Array.isArray(result?.rows) || result.rows.length > pageSize) fail("Native own-time page is incomplete.");
        if (result.total != null) {
          if (!Number.isSafeInteger(result.total) || result.total < 0 || total !== null && total !== result.total) {
            fail("Native own-time pagination changed during the read.");
          }
          total = result.total;
        }
        for (const row of result.rows) {
          if (!exact(row?.name) || ids.has(row.name) || row.employee !== mapped.name ||
              row.company !== mapped.company || ![0, 1].includes(docstatus(row.docstatus))) {
            fail("Native own-time page returned inconsistent identity, company or duplicate records.");
          }
          ids.add(row.name); records.push({ name: row.name, employee: row.employee }); count++;
        }
        if (result.rows.length < pageSize) { finished = true; break; }
      }
      if (!finished || total !== null && count !== total) fail("Native own-time pagination is incomplete.");
    }
    const values = new Map(scope.taskIds.map(id => [id, 0]));
    let drafts = 0, submitted = 0, cancelledDuringRead = 0;
    for (const row of records) {
      const doc = await providers.readTimesheet(scope, row.name), employee = employeeMap.get(row.employee);
      if (doc?.name !== row.name || doc.employee !== row.employee || doc.company !== employee.company ||
          ![0, 1, 2].includes(docstatus(doc.docstatus)) || !Array.isArray(doc.time_logs)) fail("Native own-time record could not be verified.");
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
    const final = employeesOf(await providers.authorize(scope), scope, 403);
    if (fingerprint(final) !== fingerprint(employees)) fail("Native own-time Employee mapping changed during the read.", 403);
    return { erpSite, erpUser: scope.erpUser, complete: true,
      entries: [...values].map(([erpTaskId, seconds]) => ({ erpTaskId, seconds })),
      native: { documents: records.length, drafts, submitted, cancelledDuringRead } };
  };
}
