import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { supportClientCorrelationKey } from "./support-client-dev-scope.js";

const id = value => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const digest = value => /^[a-f0-9]{64}$/.test(value || "");
const bool = value => value === true || value === 1 || value === "1";
const falseValue = value => [undefined, null, "", false, 0, "0"].includes(value);
const problem = (message, status = 503, code = "SUPPORT_CLIENT_CORRELATION_UNVERIFIED") =>
  Object.assign(new Error(message), { status, code });
const fail = (message, status = 503) => { throw problem(message, status); };
const site = value => {
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value; }
  catch { return false; }
};
const frozen = value => {
  if (record(value) || Array.isArray(value)) { Object.values(value).forEach(frozen); Object.freeze(value); }
  return value;
};
const configurationSources = new WeakMap();
const metadataFields = ["fieldname", "fieldtype", "unique", "read_only", "read_only_depends_on", "length",
  "fetch_from", "default", "is_virtual", "options", "reqd", "mandatory_depends_on", "permlevel"];

/** Optional private reference; no native Custom Field or index is created here. */
export function readSupportClientIntakeConfiguration(path = process.env.SUPPORT_CLIENT_INTAKE_CONFIG_FILE || "") {
  if (!path) return null;
  if (!isAbsolute(path)) fail("An absolute private Client intake configuration reference is required.");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 262144 ||
      realpathSync(path) !== path || (stat.mode & 0o077) !== 0 ||
      typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    fail("The Client intake configuration must be an owned private regular file.");
  }
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (!record(value)) fail("Invalid Client intake configuration.");
  configurationSources.set(value, { path, sha256: hash(value) });
  return frozen(value);
}

/** Pure fingerprint of effective field metadata and all exact-field overrides. */
export function supportClientCorrelationMetadata({ field, propertySetters = [] } = {}) {
  if (!record(field) || !Array.isArray(propertySetters)) fail("Installed correlation metadata is missing.");
  const effective = Object.fromEntries(metadataFields.map(key => [key, field[key] ?? null]));
  const seen = new Set();
  const overrides = propertySetters.map(row => {
    if (!id(row?.name) || row.doc_type !== "Task" || row.field_name !== field.fieldname ||
        typeof row.property !== "string" || !row.property || seen.has(row.property)) {
      fail("Installed correlation-field overrides are ambiguous.");
    }
    seen.add(row.property);
    if (metadataFields.includes(row.property)) effective[row.property] = row.value;
    return { name: row.name, doc_type: row.doc_type, field_name: row.field_name,
      property: row.property, value: row.value ?? null, property_type: row.property_type ?? null };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return frozen({ effective, propertySetters: overrides,
    sha256: hash({ doctype: "Task", effective, propertySetters: overrides }) });
}

function configuration(value, erpSite, expectedEnvironment, now) {
  const allowed = ["version", "environment", "erpSite", "reviewed", "reviewId", "reviewedBy", "expiresAt",
    "fieldName", "metadataSha256", "nativeIndexReviewSha256", "approvedCreatorIds", "projects"];
  if (!exact(value, allowed) || value.version !== 1 || value.reviewed !== true ||
      !["DEV", "PRODUCTION"].includes(expectedEnvironment) || value.environment !== expectedEnvironment ||
      !site(erpSite) || value.erpSite !== erpSite || !id(value.reviewId) || !id(value.reviewedBy) ||
      !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= now() ||
      !/^custom_[a-z][a-z0-9_]{0,120}$/.test(value.fieldName || "") ||
      !digest(value.metadataSha256) || !digest(value.nativeIndexReviewSha256) ||
      !Array.isArray(value.approvedCreatorIds) || !value.approvedCreatorIds.length ||
      value.approvedCreatorIds.length > 10000 || !value.approvedCreatorIds.every(id) ||
      new Set(value.approvedCreatorIds).size !== value.approvedCreatorIds.length ||
      !Array.isArray(value.projects) || !value.projects.length || value.projects.length > 10000) {
    fail("A current, site-bound reviewed correlation field and native unique-index evidence are required.");
  }
  const projects = new Map();
  for (const item of value.projects) {
    if (!exact(item, ["projectId", "company", "customer"]) || !id(item.projectId) ||
        !id(item.company) || !id(item.customer) || projects.has(item.projectId)) {
      fail("Client intake Project, Company and Customer bindings must be exact and unique.");
    }
    projects.set(item.projectId, item);
  }
  return { projects, creators: new Set(value.approvedCreatorIds) };
}

/**
 * read(path) performs GET only. dispatch({method,path,body,scope}) MUST use the
 * common final native mutation admission boundary; no transport is owned here.
 * authorize(scope) MUST re-read the normal Client session and its native scope.
 *
 * The durable intake workflow owns the request lease and unknown-outcome state.
 * This adapter never blindly retries a POST after an error or missing response.
 */
export function createSupportClientIntakeAdapter({
  configuration: supplied, erpSite, read, dispatch, authorize,
  now = Date.now, expectedEnvironment = "DEV",
} = {}) {
  if (!supplied) return null;
  if (![read, dispatch, authorize, now].every(value => typeof value === "function")) {
    fail("Read-only metadata, guarded native dispatch and fresh Client authorization providers are required.");
  }
  const configSource = configurationSources.get(supplied);
  const config = frozen(JSON.parse(JSON.stringify(supplied)));
  const allowed = configuration(config, erpSite, expectedEnvironment, now);
  const reference = (doctype, name) => "/api/resource/" + encodeURIComponent(doctype) +
    (name === undefined ? "" : "/" + encodeURIComponent(name));
  const get = async path => {
    const result = await read(path);
    if (!record(result) || !Object.hasOwn(result, "data")) fail("Native read response is invalid.");
    return result.data;
  };
  const all = async (doctype, filters, fields = ["name"]) => {
    const rows = [], seen = new Set();
    for (let offset = 0; offset < 50000; offset += 500) {
      const query = new URLSearchParams({ fields: JSON.stringify(fields), filters: JSON.stringify(filters),
        order_by: "name asc", limit_start: String(offset), limit_page_length: "500" });
      const page = await get(reference(doctype) + "?" + query);
      if (!Array.isArray(page) || page.length > 500) fail("Native correlation paging is unavailable.");
      for (const row of page) {
        if (!id(row?.name) || seen.has(row.name)) fail("Native correlation paging contains ambiguous identities.");
        seen.add(row.name); rows.push(row);
      }
      if (page.length < 500) return rows;
    }
    fail("Native correlation query exceeded its complete-query limit.");
  };
  const assertConfig = () => {
    if (configSource && hash(readSupportClientIntakeConfiguration(configSource.path)) !== configSource.sha256) {
      fail("Client intake configuration changed; reload the reviewed adapter.");
    }
    if (Date.parse(config.expiresAt) <= now()) fail("The reviewed Client intake configuration expired.");
  };
  const checked = async value => {
    assertConfig();
    if (!record(value) || !value.request || value.erpSite !== erpSite ||
        !id(value.creator) || !id(value.customer) || !id(value.company) ||
        !id(value.projectId || value.task?.project)) fail("Exact authenticated Client intake scope is required.", 403);
    if (Date.parse(config.expiresAt) <= now()) fail("The reviewed Client intake configuration expired.");
    const scope = { ...value, projectId: value.projectId || value.task.project };
    supportClientCorrelationKey(scope);
    const approved = allowed.projects.get(scope.projectId);
    if (!allowed.creators.has(scope.creator) || !approved ||
        approved.company !== scope.company || approved.customer !== scope.customer) {
      fail("This Client request is outside the reviewed native intake scope.", 403);
    }
    const identity = await authorize(scope);
    if (!identity || identity.accountKind !== "Client" || identity.erpUser !== scope.creator ||
        identity.customer !== scope.customer || identity.company !== scope.company ||
        identity.projectId !== scope.projectId || identity.isSupportAdmin === true) {
      fail("Current Client authorization differs from the native intake scope.", 403);
    }
    const project = await get(reference("Project", scope.projectId));
    if (project?.name !== scope.projectId || project.company !== scope.company ||
        project.custom_support_customer !== scope.customer || project.is_active !== "Yes") {
      fail("Native Project/Company/Customer changed before intake.", 403);
    }
    return scope;
  };
  const installedMetadata = async () => {
    const doctype = await get(reference("DocType", "Task"));
    if (doctype?.name !== "Task" || !Array.isArray(doctype.fields)) fail("Installed Task metadata is unavailable.");
    const customRows = await all("Custom Field", [["dt", "=", "Task"], ["fieldname", "=", config.fieldName]]);
    const custom = [];
    for (const row of customRows) {
      const item = await get(reference("Custom Field", row.name));
      if (item?.name !== row.name || item.dt !== "Task" || item.fieldname !== config.fieldName) {
        fail("Installed Custom Field identity changed.");
      }
      custom.push(item);
    }
    const fields = [...doctype.fields.filter(field => field.fieldname === config.fieldName), ...custom];
    if (fields.length !== 1) fail("The configured native Task correlation field is absent or ambiguous.");
    const setterRows = await all("Property Setter", [["doc_type", "=", "Task"], ["field_name", "=", config.fieldName]]);
    const setters = [];
    for (const row of setterRows) {
      const item = await get(reference("Property Setter", row.name));
      if (item?.name !== row.name) fail("Installed Property Setter identity changed.");
      setters.push(item);
    }
    const metadata = supportClientCorrelationMetadata({ field: fields[0], propertySetters: setters });
    const field = metadata.effective;
    const length = field.length == null || field.length === "" || Number(field.length) === 0 ? 140 : Number(field.length);
    if (metadata.sha256 !== config.metadataSha256 || field.fieldname !== config.fieldName || field.fieldtype !== "Data" ||
        !bool(field.unique) || !falseValue(field.read_only) || !falseValue(field.is_virtual) ||
        !falseValue(field.read_only_depends_on) || field.fetch_from || field.default || field.options ||
        !falseValue(field.reqd) || field.mandatory_depends_on ||
        !Number.isInteger(length) || length < 69 || length > 10000) {
      fail("Installed correlation field must remain the reviewed unique, writable Data field.");
    }
    return metadata;
  };
  const taskPayload = scope => {
    const task = scope.task;
    if (!exact(task, ["subject", "description", "project", "status", "priority"]) ||
        typeof task.subject !== "string" || !task.subject.trim() || task.subject.length > 180 ||
        typeof task.description !== "string" || !task.description.trim() || task.description.length > 10000 ||
        task.project !== scope.projectId || task.status !== "Open" ||
        !["Low", "Medium", "High", "Urgent"].includes(task.priority)) {
      fail("Native intake body differs from the supported Client Task shape.", 422);
    }
    return { ...task, [config.fieldName]: supportClientCorrelationKey(scope) };
  };
  const verifyTask = async (scope, taskId, expectedTask = null) => {
    if (!id(taskId)) fail("A native Task identifier is required.");
    const task = await get(reference("Task", taskId));
    if (task?.name !== taskId || task.project !== scope.projectId ||
        task[config.fieldName] !== supportClientCorrelationKey(scope) ||
        expectedTask && ["subject", "description", "priority", "project"].some(key => task[key] !== expectedTask[key])) {
      fail("Native correlated Task does not match the exact original intake.");
    }
    return task;
  };
  const correlated = async (scope, expectedTask = null) => {
    const rows = await all("Task", [[config.fieldName, "=", supportClientCorrelationKey(scope)]]);
    if (rows.length > 1) fail("Native Client correlation has multiple matching Tasks.", 409);
    return rows.length ? verifyTask(scope, rows[0].name, expectedTask) : null;
  };
  return Object.freeze({
    supportsNativeCorrelation: true,
    correlationField: config.fieldName,
    configurationRevision: hash(config),
    async createTask(value) {
      let scope = await checked(value);
      await installedMetadata();
      const body = taskPayload(scope);
      const existing = await correlated(scope, body);
      if (existing) return { taskId: existing.name };
      // Metadata and searches can take time. Repeat normal authorization before
      // dispatch; the outer dispatcher then mints its exact native provenance.
      scope = await checked(value);
      let response;
      try {
        response = await dispatch({ method: "POST", path: "/api/resource/Task", body, scope });
      } catch (error) {
        // Unique constraint races and lost responses share one read-only
        // reconciliation path. Absence never authorizes a second POST.
        try {
          const recovered = await correlated(await checked(value), body);
          if (recovered) return { taskId: recovered.name };
        } catch { /* Preserve the original uncertain native result. */ }
        throw error;
      }
      const created = response?.data;
      if (!id(created?.name)) fail("Native Task creation returned no usable identity.");
      // The owning durable workflow persists this ID before its verify stage.
      // Never hide a known created ID behind another potentially failing await.
      return { taskId: created.name };
    },
    async verifyCreatedTask(value, taskId) {
      const scope = await checked(value);
      await installedMetadata();
      const task = await verifyTask(scope, taskId, scope.task ? taskPayload(scope) : null);
      await checked(value);
      return { verified: true, erpSite, taskId: task.name, projectId: scope.projectId,
        creator: scope.creator, customer: scope.customer, company: scope.company,
        requestId: scope.requestId, correlationKey: supportClientCorrelationKey(scope) };
    },
    async resolveCreatedTask(value) {
      const scope = await checked(value);
      await installedMetadata();
      const task = await correlated(scope);
      if (!task) throw problem("No exact native Task correlation is visible; keep the original request pending.",
        409, "SUPPORT_CLIENT_CORRELATION_PENDING");
      await checked(value);
      return { verified: true, erpSite, requestId: scope.requestId, creator: scope.creator,
        customer: scope.customer, company: scope.company, projectId: scope.projectId, taskId: task.name };
    },
    async inspectMetadata() {
      assertConfig();
      return installedMetadata();
    },
  });
}
