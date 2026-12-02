import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveSupportIdentity, requireCapability } from "./support-identity.js";
import { createWorkItemRegistry, normalizeErpSite, canClientAccessTask, assertClientTaskAccess,
  canEmitClientIntakeAlert } from "./support-work-items.js";
import { createSupportEnrollmentStore, loadReviewedVisibilityManifest } from "./support-enrollments.js";
import { createApplicationRegistry, APPLICATION_CATEGORIES } from "./support-applications.js";

const trim = (value) => String(value ?? "").trim();
const hashToken = (token) => createHash("sha256").update(token).digest("hex");
const priorityMap = { "0": "Low", "1": "Medium", "2": "High", "3": "Urgent" };

const readJson = async (response) => {
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok) {
    const message =
      data?.message ||
      data?.exception ||
      data?.exc_type ||
      data?._server_messages ||
      ("ERPNext request failed with HTTP " + response.status);
    const error = new Error(typeof message === "string" ? message.slice(0, 700) : "ERPNext request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
};

export function createErpSupportService({ rootDir }) {
  const baseUrl = trim(process.env.ERPNEXT_SUPPORT_URL || process.env.ERPNEXT_URL).replace(/\/$/, "");
  const apiKey = trim(process.env.ERPNEXT_SUPPORT_API_KEY || process.env.ERPNEXT_API_KEY);
  const apiSecret = trim(process.env.ERPNEXT_SUPPORT_API_SECRET || process.env.ERPNEXT_API_SECRET);

  if (!baseUrl || !apiKey || !apiSecret) {
    return { enabled: false };
  }

  const dbPath = resolve(rootDir, process.env.SUPPORT_SESSION_DB || "data/support-erp.sqlite");
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_support_sessions (
      token_hash TEXT PRIMARY KEY,
      erp_user TEXT NOT NULL,
      login TEXT NOT NULL,
      full_name TEXT NOT NULL,
      customer TEXT NOT NULL,
      erp_site TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_erp_support_sessions_expiry
      ON erp_support_sessions(expires_at);
  `);
  const erpSite = normalizeErpSite(baseUrl);
  if (!db.prepare("PRAGMA table_info(erp_support_sessions)").all().some(column => column.name === "erp_site")) {
    db.exec("ALTER TABLE erp_support_sessions ADD COLUMN erp_site TEXT NOT NULL DEFAULT ''");
  }
  const workItems = createWorkItemRegistry({ db, erpSite });
  const applications = createApplicationRegistry({ db, erpSite });
  const enrollments = createSupportEnrollmentStore({ db, erpSite,
    manifestPath: process.env.SUPPORT_ENROLLMENTS_FILE
      ? resolve(rootDir, process.env.SUPPORT_ENROLLMENTS_FILE) : "" });
  const visibilityReview = loadReviewedVisibilityManifest(process.env.SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE
    ? resolve(rootDir, process.env.SUPPORT_LEGACY_VISIBILITY_REVIEW_FILE) : "", erpSite);
  if (visibilityReview) workItems.importReviewedLegacy(visibilityReview.records,
    { reviewId: visibilityReview.reviewId, reviewedBy: visibilityReview.reviewedBy });
  const identityPayload = session => ({
    erpUser: session.erpUser, accountKind: session.accountKind,
    roles: session.roles, capabilities: session.capabilities, isSupportAdmin: session.isSupportAdmin,
  });
  const missingTask = () => Object.assign(new Error("Task not found."), { status: 404 });
  const insertSession = db.prepare(`
    INSERT INTO erp_support_sessions
      (token_hash, erp_user, login, full_name, customer, erp_site, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now', ?))
  `);
  const getSession = db.prepare(`
    SELECT erp_user, login, full_name, customer, erp_site, expires_at
    FROM erp_support_sessions
    WHERE token_hash = ? AND expires_at > CURRENT_TIMESTAMP
  `);
  const deleteExpired = db.prepare("DELETE FROM erp_support_sessions WHERE expires_at <= CURRENT_TIMESTAMP");

  const adminHeaders = {
    Authorization: `token ${apiKey}:${apiSecret}`,
    Accept: "application/json",
  };

  // Retry only read-only ERP requests on short-lived upstream outages.
  // Login/password and task creation requests are never retried.
  const erpRequest = async (method, path, body = undefined, headers = {}) => {
    const options = {
      method,
      headers: {
        ...adminHeaders,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    };
    for (let attempt = 0; attempt < (method === "GET" ? 2 : 1); attempt++) {
      try {
        const response = await fetch(baseUrl + path, {
          ...options,
          signal: AbortSignal.timeout(30000),
        });
        if (method === "GET" && attempt === 0 &&
            [502, 503, 504].includes(response.status)) {
          await new Promise(resolve => setTimeout(resolve, 250));
          continue;
        }
        return await readJson(response);
      } catch (error) {
        const transient = !error?.status || [502, 503, 504].includes(error.status);
        if (method !== "GET" || attempt !== 0 || !transient) {
          if (!error?.status) {
            const unavailable = new Error("ERPNext did not respond. Please try again.");
            unavailable.status = 503;
            throw unavailable;
          }
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    const unavailable = new Error("ERPNext could not complete the request.");
    unavailable.status = 503;
    throw unavailable;
  };
  const erpList = async (doctype, { fields = ["name"], filters = [], orderBy = "", limit = 500, start = 0 } = {}) => {
    const query = new URLSearchParams({
      fields: JSON.stringify(fields),
      filters: JSON.stringify(filters),
      limit_page_length: String(limit),
      limit_start: String(start),
    });
    if (orderBy) query.set("order_by", orderBy);
    const data = await erpRequest("GET", "/api/resource/" + encodeURIComponent(doctype) + "?" + query);
    return Array.isArray(data.data) ? data.data : [];
  };

  // Fetch all pages so the administrator does not silently miss older tasks.
  const erpListAll = async (doctype, options = {}) => {
    const results = [];
    const pageSize = 500;
    for (let start = 0; start < 20000; start += pageSize) {
      const page = await erpList(doctype, { ...options, limit: pageSize, start });
      results.push(...page);
      if (page.length < pageSize) return results;
    }
    throw new Error("Support result limit reached; narrow the ERP dataset.");
  };
  // Frappe denies service-token access to its built-in Administrator User (403).
  // For that *exact* principal only, read the User record through the session
  // created by the successful ERPNext password login. Never grant a support
  // role from the login name alone: custom_support_admin must still be enabled.
  // Keep the ERP session cookie in process memory, bound to a hashed support
  // token. It is never returned to the browser or written to SQLite.
  const privilegedErpSessions = new Map();
  const fetchVerifiedUser = async (erpUser, verifiedCookie = "") => {
    const resource = "/api/resource/User/" + encodeURIComponent(erpUser);
    try {
      return (await erpRequest("GET", resource)).data;
    } catch (error) {
      if (erpUser !== "Administrator" && error?.status === 403) {
        const denied = new Error("ERPNext denied permission to verify this account's support access. Ask your ERP administrator to check the support bridge API user's User read permission.");
        denied.status = 403;
        throw denied;
      }
      if (erpUser !== "Administrator" || error?.status !== 403) throw error;
      if (!verifiedCookie) {
        const unauthorized = new Error("ERPNext Administrator session is no longer available. Sign in again.");
        unauthorized.status = 401;
        throw unauthorized;
      }
      let response;
      try {
        response = await fetch(baseUrl + resource, {
          headers: { Cookie: verifiedCookie, Accept: "application/json" },
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        const unavailable = new Error("Unable to validate the ERPNext Administrator session.");
        unavailable.status = 502;
        throw unavailable;
      }
      if (response.status === 403) {
        // Even an authenticated Administrator may be blocked from the User
        // resource. Ask Frappe's read-only permission-checked method for
        // the exact record and the actual Support Admin checkbox.
        const query = new URLSearchParams({
          doctype: "User",
          filters: JSON.stringify({ name: "Administrator" }),
          fieldname: JSON.stringify([
            "name", "enabled", "username", "full_name", "email",
            "custom_support_admin", "custom_support_portal_enabled",
            "custom_support_customer",
          ]),
        });
        try {
          const fallback = await fetch(
            baseUrl + "/api/method/frappe.client.get_value?" + query,
            {
              headers: { Cookie: verifiedCookie, Accept: "application/json" },
              signal: AbortSignal.timeout(15000),
            }
          );
          if (fallback.ok) {
            const result = await readJson(fallback);
            if (result.message?.name === "Administrator") return result.message;
          }
        } catch {
          // If the ERP permissions deny both checks, do not grant access.
        }
      }
      if (!response.ok) {
        const denied = new Error(response.status === 401 || response.status === 403
          ? "ERPNext did not allow reading the Administrator support role. Use a named ERPNext user whose Support Admin checkbox is enabled."
          : "ERPNext user permissions could not be verified.");
        denied.status = response.status === 401 ? 401 : response.status === 403 ? 403 : 502;
        throw denied;
      }
      const data = await readJson(response);
      return data.data;
    }
  };
  const validateMappedUser = async (erpUser, verifiedCookie = "") => {
    const doc = await fetchVerifiedUser(erpUser, verifiedCookie);
    return resolveSupportIdentity(doc, { expectedErpUser: erpUser,
      enrollment: enrollments.get(erpUser, doc) });
  };

  // Frappe can accept the email ID while rejecting its short username.
  // Resolve only an exact, unique enabled User.username, using server-side
  // configured ERP credentials; never reveal that lookup to the browser.
  // Password authentication still happens exclusively at ERPNext.
  const resolveCanonicalLogin = async (input) => {
    const supplied = trim(input);
    if (!supplied || supplied.includes("@")) return supplied;
    if (supplied.toLowerCase() === "administrator") return "Administrator";
    try {
      const records = await erpList("User", {
        fields: ["name", "username", "enabled"],
        filters: [["username", "=", supplied]],
        limit: 2,
      });
      if (records.length === 1 &&
          Number(records[0].enabled) === 1 &&
          trim(records[0].username).toLowerCase() === supplied.toLowerCase()) {
        return trim(records[0].name);
      }
    } catch (error) {
      // Do not misreport an ERP outage as a wrong password, which could
      // otherwise cause repeated login attempts and Frappe rate limiting.
      if (!error?.status || error.status === 429 || error.status >= 500) {
        const unavailable = new Error("ERPNext username lookup is temporarily unavailable. Use your ERPNext email or retry later.");
        unavailable.status = 503;
        throw unavailable;
      }
      // When lookup is denied but native ERPNext username login is enabled,
      // leave the supplied username unchanged; ERPNext still checks password.
    }
    return supplied;
  };
  const login = async (loginValue, password) => {
    const login = trim(loginValue);
    if (!login || !password) {
      const error = new Error("Username and password are required.");
      error.status = 422;
      throw error;
    }

    const canonicalLogin = await resolveCanonicalLogin(login);
    const form = new URLSearchParams({ usr: canonicalLogin, pwd: String(password) });
    // Never automatically repeat the password POST. A temporary outage is
    // different from a rejected password or missing Support Admin checkbox.
    let response;
    try {
      response = await fetch(baseUrl + "/api/method/login", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: form,
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      const unavailable = new Error("ERPNext sign-in service did not respond. Your password could not be checked; please retry.");
      unavailable.status = 503;
      throw unavailable;
    }
    if (!response.ok) {
      // Keep authentication exclusively in ERPNext. Never allow a Support Admin
      // checkbox, display name or alias to bypass password verification.
      const invalidCredentials = response.status === 401 || response.status === 403;
      const error = new Error(invalidCredentials
        ? "ERPNext rejected these login credentials. Use your ERPNext username/email and account password. The Support Admin checkbox does not set a password. Select Forgot password to reset it."
        : response.status === 429
          ? "ERPNext has temporarily limited sign-in attempts. Please try again later."
          : "ERPNext sign-in is temporarily unavailable. Please try again later.");
      error.status = invalidCredentials ? 401 : response.status === 429 ? 429 : 502;
      throw error;
    }

    const setCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie") || ""];
    const cookie = setCookies
      .filter(Boolean)
      .map((item) => item.split(";")[0])
      .join("; ");

    if (!cookie) {
      const error = new Error("ERP login did not return a session.");
      error.status = 502;
      throw error;
    }

    let who;
    try {
      const whoResponse = await fetch(baseUrl + "/api/method/frappe.auth.get_logged_user", {
        headers: { Cookie: cookie, Accept: "application/json" },
        signal: AbortSignal.timeout(20000),
      });
      who = await readJson(whoResponse);
    } catch (error) {
      const unavailable = new Error(error?.status === 403
        ? "ERPNext accepted the sign-in request but would not verify its session. Please retry or contact your ERP administrator."
        : "ERPNext session verification could not be completed. Please retry.");
      unavailable.status = 503;
      throw unavailable;
    }    const erpUser = trim(who.message);
    if (!erpUser || erpUser === "Guest") {
      const error = new Error("ERP login could not resolve the user.");
      error.status = 401;
      throw error;
    }

    const mapped = await validateMappedUser(erpUser, cookie);
    deleteExpired.run();
    const token = randomBytes(32).toString("base64url");
    const ttlHours = Math.max(1, Math.min(Number(process.env.SUPPORT_SESSION_TTL_HOURS || 8), 24));
    insertSession.run(hashToken(token), mapped.erpUser, mapped.login, mapped.fullName, mapped.customer, erpSite, "+" + ttlHours + " hours");
    if (mapped.erpUser === "Administrator") {
      // Limit in-memory ERP session cookies to the verified support TTL.
      const now = Date.now();
      for (const [storedHash, info] of privilegedErpSessions) {
        if (info.expiresAt <= now) privilegedErpSessions.delete(storedHash);
      }
      privilegedErpSessions.set(hashToken(token), {
        cookie,
        expiresAt: now + ttlHours * 3600000,
      });
    }

    return {
      sessionToken: token,
      login: mapped.login,
      name: mapped.fullName,
      email: mapped.email,
      company: { name: mapped.isSupportAdmin ? "ABiT Support Admin" : mapped.accountKind === "Staff" ? "ABiT Support Team" : mapped.customer,
        code: mapped.isSupportAdmin ? "ADMIN" : mapped.accountKind === "Staff" ? "STAFF" : mapped.customer },
      ...identityPayload(mapped),
      clientCode: mapped.isSupportAdmin ? "ADMIN" : mapped.accountKind === "Staff" ? "STAFF" : mapped.customer,
      supportUrl: "#support-portal/" + encodeURIComponent(mapped.isSupportAdmin ? "ADMIN" : mapped.accountKind === "Staff" ? "STAFF" : mapped.customer),
    };
  };

  const getSessionFromRequest = (request) => {
    const header = request.headers.authorization || "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    deleteExpired.run();
    return getSession.get(hashToken(match[1].trim())) || null;
  };

  const requireSession = async (request) => {
    const session = getSessionFromRequest(request);
    if (!session || session.erp_site !== erpSite) {
      const error = new Error("Your support session has expired. Please sign in again.");
      error.status = 401;
      throw error;
    }

    const header = String(request.headers.authorization || "");
    const credential = header.match(/^Bearer\s+(.+)$/i);
    const storedHash = credential ? hashToken(credential[1].trim()) : "";
    const privilegedEntry = session.erp_user === "Administrator" && storedHash
      ? privilegedErpSessions.get(storedHash)
      : null;
    if (privilegedEntry && privilegedEntry.expiresAt <= Date.now()) {
      privilegedErpSessions.delete(storedHash);
    }
    const privilegedCookie = privilegedEntry && privilegedEntry.expiresAt > Date.now()
      ? privilegedEntry.cookie
      : "";
    const current = await validateMappedUser(session.erp_user, privilegedCookie);
    const staffMembershipUnchanged = current.accountKind === "Staff" &&
      ["__SUPPORT_ADMIN__", "__SUPPORT_STAFF__"].includes(session.customer);
    if (current.customer !== session.customer && !staffMembershipUnchanged) {
      const error = new Error("Your ERP support mapping has changed. Please sign in again.");
      error.status = 401;
      throw error;
    }
    return { ...session, ...current };
  };

  const getProjects = async (customer) =>
    erpListAll("Project", {
      fields: ["name", "project_name", "status", "percent_complete", "modified", "custom_support_customer"],
      filters: [["custom_support_customer", "=", customer], ["is_active", "=", "Yes"]],
      orderBy: "modified desc",
      limit: 200,
    });

  // Only companies with at least one active ERP user enabled for support
  // are visible in the ABiT Support Admin workspace.
  const getSupportedCustomers = async () => {
    const users = await erpListAll("User", {
      fields: ["name", "enabled", "custom_support_portal_enabled", "custom_support_customer"],
      filters: [["enabled", "=", 1], ["custom_support_portal_enabled", "=", 1]],
    });
    return [...new Set(users.map((user) => trim(user.custom_support_customer)).filter(Boolean))];
  };

  const getAccessibleProjects = async (session, allowedCustomers = null) => {
    if (!session.isSupportAdmin) return getProjects(session.customer);
    const customers = allowedCustomers || await getSupportedCustomers();
    const projects = [];
    for (let i = 0; i < customers.length; i += 5) {
      const batch = await Promise.all(customers.slice(i, i + 5).map(getProjects));
      projects.push(...batch.flat());
    }
    return projects;
  };
  const getTasks = async (projectNames) => {
    if (!projectNames.length) return [];
    return erpListAll("Task", {
      fields: ["name", "subject", "status", "description", "project", "priority", "exp_end_date", "modified", "modified_by", "_assign"],
      filters: [["project", "in", projectNames]],
      orderBy: "modified desc",
      limit: 1000,
    });
  };

  const escapeHtml = (value) =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const assignedTaskIds = async session => {
    requireCapability(session, "staff:tasks:read");
    const assignments = await erpListAll("ToDo", {
      fields: ["name", "reference_type", "reference_name", "allocated_to", "status"],
      filters: [["allocated_to", "=", session.erpUser], ["reference_type", "=", "Task"], ["status", "=", "Open"]],
      orderBy: "name asc",
    });
    return new Set(assignments.filter(row => row.allocated_to === session.erpUser &&
      row.reference_type === "Task" && row.status === "Open" && trim(row.reference_name))
      .map(row => row.reference_name));
  };

  const getAccessibleTask = async (session, taskId) => {
    const requestedTask = trim(taskId);
    if (!requestedTask) throw missingTask();
    const mapping = workItems.get(requestedTask);
    if (session.accountKind === "Client" && !mapping?.customerVisible) throw missingTask();
    if (session.accountKind === "Staff" && !session.isSupportAdmin &&
        !(await assignedTaskIds(session)).has(requestedTask)) throw missingTask();

    let task;
    try {
      task = (await erpRequest("GET", "/api/resource/Task/" + encodeURIComponent(requestedTask))).data;
    } catch (error) {
      if (error.status >= 500) throw Object.assign(new Error("Task service is unavailable."), { status: 503 });
      throw missingTask();
    }
    if (!task || task.name !== requestedTask) throw missingTask();
    if (session.accountKind === "Client") {
      const projects = await getAccessibleProjects(session);
      const project = projects.find(item => item.name === task.project);
      assertClientTaskAccess(mapping, { erpSite, customer: session.customer,
        projectCustomer: project?.custom_support_customer });
    } else if (session.isSupportAdmin && !mapping) {
      const projects = await getAccessibleProjects(session);
      if (!projects.some(item => item.name === task.project) &&
          !(await assignedTaskIds(session)).has(requestedTask)) throw missingTask();
    }
    return task;
  };

  const getTaskActivity = async (request, taskId) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);

    const [comments, communications] = await Promise.all([
      erpList("Comment", {
        fields: [
          "name",
          "comment_type",
          "content",
          "comment_email",
          "comment_by",
          "owner",
          "creation",
          "modified",
          "reference_doctype",
          "reference_name",
        ],
        filters: [
          ["reference_doctype", "=", "Task"],
          ["reference_name", "=", task.name],
        ],
        orderBy: "creation asc",
        limit: 500,
      }),
      erpList("Communication", {
        fields: [
          "name",
          "communication_type",
          "communication_medium",
          "sent_or_received",
          "subject",
          "content",
          "sender",
          "recipients",
          "cc",
          "communication_date",
          "creation",
          "owner",
          "reference_doctype",
          "reference_name",
        ],
        filters: [
          ["reference_doctype", "=", "Task"],
          ["reference_name", "=", task.name],
        ],
        orderBy: "communication_date asc",
        limit: 500,
      }),
    ]);

    const activity = [
      ...comments.map((comment) => {
        const content = comment.content || "";
        const looksLikeEmailUpdate = /\bemail\b|gmail|sent direct follow-up|email chase/i.test(content);
        return {
          id: comment.name,
          type: looksLikeEmailUpdate ? "email-log" : "activity",
          activityType: looksLikeEmailUpdate ? "Email update" : (comment.comment_type || "Comment"),
          direction: "",
          subject: "",
          content,
          author: comment.comment_by || comment.comment_email || comment.owner || "ABiT Team",
          sender: comment.comment_email || comment.owner || "",
          recipients: "",
          date: comment.creation || comment.modified,
        };
      }),
      ...communications.map((communication) => ({
        id: communication.name,
        type: "email",
        activityType: communication.communication_medium || communication.communication_type || "Email",
        direction: communication.sent_or_received || "",
        subject: communication.subject || "",
        content: communication.content || "",
        author: communication.sender || communication.owner || "ABiT Team",
        sender: communication.sender || "",
        recipients: communication.recipients || "",
        cc: communication.cc || "",
        date: communication.communication_date || communication.creation,
      })),
    ]
      .filter((item) => item.date)
      .sort((a, b) => new Date(a.date) - new Date(b.date));

    return {
      task: {
        id: task.name,
        title: task.subject || task.name,
        project: task.project || "",
        status: task.status || "Open",
        expectedDueDate: task.exp_end_date || null,
        updatedAt: task.modified || null,
      },
      activity,
    };
  };

  const addTaskReply = async (request, taskId, body) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);
    requireCapability(session, session.accountKind === "Client" ? "client:task:reply" : "staff:tasks:read");
    const message = trim(body?.message ?? body?.content).slice(0, 8000);

    if (!message) {
      const error = new Error("Reply message is required.");
      error.status = 422;
      throw error;
    }

    const safeContent = "<p>" + escapeHtml(message).replace(/\n/g, "<br>") + "</p>";
    const comment = (await erpRequest("POST", "/api/resource/Comment", {
      comment_type: "Comment",
      reference_doctype: "Task",
      reference_name: task.name,
      content: safeContent,
      comment_email: session.erpUser || session.erp_user,
      comment_by: session.fullName || session.full_name || session.login,
    })).data;

    return {
      success: true,
      reply: {
        id: comment.name,
        type: "activity",
        activityType: "Comment",
        direction: "",
        subject: "",
        content: comment.content || safeContent,
        author: session.fullName || session.full_name || session.login,
        sender: session.email || session.erpUser || session.erp_user,
        recipients: "",
        date: comment.creation || new Date().toISOString(),
      },
    };
  };

  const notifyTaskAssignees = async (request, taskId, body) => {
    const session = await requireSession(request);
    requireCapability(session, "admin:task:notify");
    const task = await getAccessibleTask(session, taskId);
    const message = trim(body?.message).slice(0, 4000);
    if (!message) {
      const error = new Error("Instructions are required.");
      error.status = 422;
      throw error;
    }
    let assigned = [];
    try {
      assigned = JSON.parse(task._assign || "[]");
    } catch {
      assigned = [];
    }
    const recipients = [...new Set(Array.isArray(assigned) ? assigned.filter((x) => typeof x === "string" && x.trim()).map(trim) : [])].slice(0, 20);
    if (!recipients.length) {
      const error = new Error("Assign an ERPNext user to this task before notifying the team.");
      error.status = 422;
      throw error;
    }
    const subject = "Support task #" + task.name + ": " + (task.subject || "Task update");
    const content = "<p>" + escapeHtml(message).replace(/\n/g, "<br>") + "</p>";
    const notifications = [];
    const failures = [];
    for (const recipient of recipients) {
      try {
        await erpRequest("POST", "/api/resource/Notification%20Log", {
          type: "Alert",
          for_user: recipient,
          subject,
          email_content: content,
          document_type: "Task",
          document_name: task.name,
          from_user: session.erpUser,
        });
        notifications.push(recipient);
      } catch {
        failures.push(recipient);
      }
    }
    if (notifications.length) {
      await addTaskReply(request, task.name, { message: "Support Admin instructions sent to " + notifications.join(", ") + ":\n" + message });
    }
    return { success: failures.length === 0, notified: notifications.length, failed: failures.length, recipients: notifications };
  };
  // Assignment source of truth is the ERPNext Task _assign user list.
  const parseTaskAssignees = (raw) => {
    try {
      const list = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
      return Array.isArray(list) ? [...new Set(list.filter((x) => typeof x === "string" && x.trim()).map(trim))] : [];
    } catch { return []; }
  };
  const getTaskAssigneeNames = async (tasks) => {
    const ids = [...new Set(tasks.flatMap((task) => parseTaskAssignees(task._assign)))];
    const names = new Map();
    if (ids.length) {
      try {
        const users = await erpListAll("User", {
          fields: ["name", "full_name", "username"],
          filters: [["name", "in", ids]],
        });
        users.forEach((u) => names.set(u.name, trim(u.full_name) || trim(u.username) || u.name));
      } catch {
        // ERP user lookup may be permission-restricted; retain actual user IDs.
      }
    }
    return names;
  };
  const overview = async (request) => {
    const session = await requireSession(request);
    if (session.accountKind === "Staff" && !session.isSupportAdmin) return buildMyTasksOverview(session);
    const supportedCustomers = session.isSupportAdmin ? await getSupportedCustomers() : [session.customer];
    const projects = await getAccessibleProjects(session, supportedCustomers);
    const projectByName = new Map(projects.map((project) => [project.name, project]));
    const projectNames = projects.map((p) => p.name);
    const availableTasks = await getTasks(projectNames);
    const mappings = workItems.getMany(availableTasks.map(task => task.name));
    const tasks = session.accountKind === "Client" ? availableTasks.filter(task =>
      canClientAccessTask(mappings.get(task.name), { erpSite, customer: session.customer,
        projectCustomer: projectByName.get(task.project)?.custom_support_customer })) : availableTasks;
    const taskAssigneeNames = await getTaskAssigneeNames(tasks);

    const taskCards = tasks.map((task) => ({
      id: task.name,
      erpTaskId: task.name,
      title: task.subject || task.name,
      stage: task.status || "Open",
      project: task.project || "",
      company: projectByName.get(task.project)?.custom_support_customer || session.customer,
      deadline: task.exp_end_date || null,
      remainingHours: 0,
      updatedAt: task.modified,
      description: task.description || "",
      priority: task.priority || "Medium",
      assignedUsers: parseTaskAssignees(task._assign),
      assignedTo: parseTaskAssignees(task._assign).map((id) => taskAssigneeNames.get(id) || id).join(", ") || "Unassigned",
      completedBy: /completed|closed/i.test(task.status || "") ? task.modified_by || "" : "",
      syncStatus: "ERPNext",
      origin: mappings.get(task.name)?.origin || "ERP_IMPORT",
      isClientIntake: canEmitClientIntakeAlert(mappings.get(task.name)),
    }));

    const openTasks = taskCards.filter((task) => !/completed|closed|cancelled/i.test(task.stage));
    const projectCards = projects.map((project) => {
      const related = taskCards.filter((task) => task.project === project.name);
      const active = related.filter((task) => !/completed|closed|cancelled/i.test(task.stage)).length;
      return {
        id: project.name,
        title: project.project_name || project.name,
        company: project.custom_support_customer || session.customer,
        stage: project.status || "Open",
        owner: "ABiT Team",
        openTasks: active,
        totalTasks: related.length,
        inProgressTasks: related.filter((task) => /progress|pending|working/i.test(task.stage)).length,
        completedTasks: related.filter((task) => /completed|closed/i.test(task.stage)).length,
        blockedTasks: related.filter((task) => /blocked|hold/i.test(task.stage)).length,
        progress: session.accountKind === "Client"
          ? related.length ? Math.round(related.filter(task => /completed|closed/i.test(task.stage)).length * 100 / related.length) : 0
          : Number(project.percent_complete || 0),
        erpProjectId: project.name,
      };
    });

    const tickets = openTasks.map((task) => ({
      id: task.id,
      title: task.title,
      stage: task.stage,
      state: task.stage,
      priority: task.priority,
      project: task.project,
      company: task.company,
      owner: task.assignedTo,
      updatedAt: task.updatedAt,
    }));

    const companies = supportedCustomers.map((name) => {
      const companyProjects = projectCards.filter((project) => project.company === name);
      const companyTasks = taskCards.filter((task) => task.company === name);
      return {
        name,
        projectCount: companyProjects.length,
        totalTasks: companyTasks.length,
        openTasks: companyTasks.filter((task) => /open|planned/i.test(task.stage)).length,
        inProgressTasks: companyTasks.filter((task) => /progress|pending|working/i.test(task.stage)).length,
        completedTasks: companyTasks.filter((task) => /completed|closed/i.test(task.stage)).length,
        blockedTasks: companyTasks.filter((task) => /blocked|hold/i.test(task.stage)).length,
        projects: companyProjects,
      };
    });
    return {
      summary: {
        openTickets: tickets.length,
        activeProjects: projects.length,
        activeTasks: openTasks.length,
        blockedItems: taskCards.filter((task) => /blocked|hold/i.test(task.stage)).length,
        totalTasks: taskCards.length,
        completedTasks: taskCards.filter((task) => /completed|closed/i.test(task.stage)).length,
        lastUpdated: new Date().toISOString(),
      },
      ...identityPayload(session),
      companies,
      tickets,
      projects: projectCards,
      tasks: taskCards,
      clientCode: session.isSupportAdmin ? "ADMIN" : session.customer,
      companyName: session.isSupportAdmin ? "ABiT Support Admin" : session.customer,
      login: session.login,
    };
  };

  const uploadAttachment = async (erpTaskId, attachment) => {
    const name = trim(attachment?.fileName);
    const contentBase64 = trim(attachment?.contentBase64);
    if (!name || !contentBase64) throw new Error("Attachment is missing a file name or content.");
    const bytes = Buffer.from(contentBase64, "base64");
    if (!bytes.length) throw new Error("Attachment is empty.");
    if (bytes.length > 10 * 1024 * 1024) throw new Error("Attachment exceeds the 10 MB limit.");

    const form = new FormData();
    form.append("doctype", "Task");
    form.append("docname", erpTaskId);
    form.append("is_private", "1");
    form.append("file", new Blob([bytes], { type: trim(attachment.contentType) || "application/octet-stream" }), name);

    const response = await fetch(baseUrl + "/api/method/upload_file", {
      method: "POST",
      headers: { ...adminHeaders },
      body: form,
    });
    await readJson(response);
  };

  const createTask = async (request, body) => {
    const session = await requireSession(request);
    requireCapability(session, "client:task:create");
    const subject = trim(body?.subject).slice(0, 180);
    const details = trim(body?.message ?? body?.details).slice(0, 10000);
    if (!subject || !details) {
      const error = new Error("Task subject and details are required.");
      error.status = 422;
      throw error;
    }

    const projects = await getAccessibleProjects(session);
    const requestedProject = trim(body?.projectId || body?.project || "");
    const project = requestedProject
      ? projects.find((item) => item.name === requestedProject)
      : projects[0];

    if (!project) {
      const error = new Error("No ERP project is assigned to this support customer.");
      error.status = 403;
      throw error;
    }

    const priority = priorityMap[String(body?.priority ?? "1")] || "Medium";
    const created = (await erpRequest("POST", "/api/resource/Task", {
      subject,
      description: details,
      project: project.name,
      status: "Open",
      priority,
    })).data;

    // The origin is determined by this authenticated intake path, never by browser claims.
    workItems.record({ erpTaskId: created.name, origin: "CLIENT_TICKET", customerVisible: true },
      { actor: session.erpUser, reason: "Authenticated Client intake created the ERP Task" });
    const attachments = Array.isArray(body?.attachments) ? body.attachments.slice(0, 5) : [];
    const attachmentErrors = [];
    let attachmentCount = 0;
    for (const attachment of attachments) {
      try {
        await uploadAttachment(created.name, attachment);
        attachmentCount += 1;
      } catch (error) {
        attachmentErrors.push((attachment?.fileName || "attachment") + ": " + error.message);
      }
    }

    return {
      success: true,
      task: {
        id: created.name,
        erpTaskId: created.name,
        title: created.subject || subject,
        stage: created.status || "Open",
        project: project.project_name || project.name,
        updatedAt: created.modified || new Date().toISOString(),
      },
      attachmentCount,
      attachmentErrors,
    };
  };

  const buildMyTasksOverview = async session => {
    const ids = [...await assignedTaskIds(session)];
    const tasks = [];
    for (let start = 0; start < ids.length; start += 200) {
      const batch = await erpListAll("Task", {
        fields: ["name", "subject", "status", "description", "project", "priority", "exp_end_date", "modified", "_assign"],
        filters: [["name", "in", ids.slice(start, start + 200)]], orderBy: "modified desc",
      });
      const allowed = new Set(ids.slice(start, start + 200));
      tasks.push(...batch.filter(task => allowed.has(task.name)));
    }
    const uniqueTasks = [...new Map(tasks.map(task => [task.name, task])).values()];
    const taskCards = uniqueTasks.map(task => ({
      id: task.name, erpTaskId: task.name, title: task.subject || task.name,
      stage: task.status || "Open", project: task.project || "", company: "",
      deadline: task.exp_end_date || null, description: task.description || "",
      priority: task.priority || "Medium", updatedAt: task.modified,
      assignedUsers: [session.erpUser], assignedTo: session.fullName || session.erpUser,
      origin: workItems.get(task.name)?.origin || "ERP_IMPORT", isClientIntake: false, syncStatus: "ERPNext",
    }));
    const projectIds = [...new Set(taskCards.map(task => task.project).filter(Boolean))];
    const projectDetails = new Map();
    for (let start = 0; start < projectIds.length; start += 200) {
      const wanted = new Set(projectIds.slice(start, start + 200));
      const rows = await erpListAll("Project", { fields: ["name", "project_name", "status"],
        filters: [["name", "in", [...wanted]]], orderBy: "name asc" });
      rows.filter(project => wanted.has(project.name)).forEach(project => projectDetails.set(project.name, project));
    }
    const projects = projectIds.map(id => {
      const related = taskCards.filter(task => task.project === id);
      const completed = related.filter(task => /completed|closed/i.test(task.stage)).length;
      return { id, title: projectDetails.get(id)?.project_name || id, erpProjectId: id,
        stage: projectDetails.get(id)?.status || "Unknown", totalTasks: related.length,
        openTasks: related.filter(task => !/completed|closed|cancelled/i.test(task.stage)).length,
        inProgressTasks: related.filter(task => /progress|pending|working/i.test(task.stage)).length,
        completedTasks: completed, blockedTasks: related.filter(task => /blocked|hold/i.test(task.stage)).length,
        progress: related.length ? Math.round(completed * 100 / related.length) : 0 };
    });
    const active = taskCards.filter(task => !/completed|closed|cancelled/i.test(task.stage));
    return { ...identityPayload(session), tasks: taskCards, projects, tickets: [], companies: [],
      login: session.login, clientCode: session.isSupportAdmin ? "ADMIN" : "STAFF",
      companyName: "ABiT Support Team", summary: { totalTasks: taskCards.length,
        activeTasks: active.length, openTickets: 0, activeProjects: projects.length,
        completedTasks: taskCards.filter(task => /completed|closed/i.test(task.stage)).length,
        blockedItems: taskCards.filter(task => /blocked|hold/i.test(task.stage)).length,
        lastUpdated: new Date().toISOString() } };
  };
  const myTasks = async request => buildMyTasksOverview(await requireSession(request));
  const getTask = async (request, taskId) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);
    return { task: { id: task.name, title: task.subject || task.name, stage: task.status,
      project: task.project, description: task.description || "", priority: task.priority,
      deadline: task.exp_end_date || null } };
  };
  const taskList = async (request, { query = "" } = {}) => {
    const result = await overview(request);
    const search = trim(query).toLowerCase();
    const tasks = search ? result.tasks.filter(task =>
      [task.id, task.title, task.project].some(value => String(value || "").toLowerCase().includes(search))) : result.tasks;
    return { tasks, total: tasks.length };
  };
  const exportTasks = async (request, options = {}) => {
    const { tasks } = await taskList(request, options);
    const cell = value => {
      let text = String(value ?? "");
      if (/^[=+@\-\t\r\n]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    return { fileName: "support-tasks.csv", contentType: "text/csv; charset=utf-8",
      content: [["Task", "Title", "Status", "Project"], ...tasks.map(task =>
        [task.id, task.title, task.stage, task.project])].map(row => row.map(cell).join(",")).join("\r\n") + "\r\n" };
  };
  const getTaskAttachments = async (request, taskId) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);
    const rows = await erpListAll("File", { fields: ["name", "file_name", "file_size", "is_private", "attached_to_doctype", "attached_to_name"],
      filters: [["attached_to_doctype", "=", "Task"], ["attached_to_name", "=", task.name]], orderBy: "name asc" });
    return { attachments: rows.filter(file => file.attached_to_doctype === "Task" && file.attached_to_name === task.name)
      .map(file => ({ id: file.name, fileName: file.file_name || "attachment", size: Number(file.file_size || 0),
        downloadUrl: "/api/support/tasks/" + encodeURIComponent(task.name) + "/attachments/" + encodeURIComponent(file.name) + "/content" })) };
  };
  const downloadAttachment = async (request, taskId, fileId) => {
    const session = await requireSession(request);
    const task = await getAccessibleTask(session, taskId);
    let file;
    try { file = (await erpRequest("GET", "/api/resource/File/" + encodeURIComponent(trim(fileId)))).data; }
    catch (error) { if (error.status >= 500) throw Object.assign(new Error("Attachment service is unavailable."), { status: 503 }); throw missingTask(); }
    if (!file || file.name !== trim(fileId) || file.attached_to_doctype !== "Task" || file.attached_to_name !== task.name) throw missingTask();
    const path = String(file.file_url || "");
    if (!/^\/(?:private\/)?files\//.test(path) || /[?#\\\u0000-\u001f]/.test(path) ||
        /(?:^|\/)\.\.(?:\/|$)/.test(path) || /%2e|%2f|%5c/i.test(path)) throw missingTask();
    const url = new URL(baseUrl + path);
    if (url.origin !== new URL(baseUrl).origin) throw missingTask();
    const response = await fetch(url, { headers: adminHeaders, redirect: "error", signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw missingTask();
    const limit = 10 * 1024 * 1024;
    if (Number(response.headers.get("content-length") || 0) > limit) {
      await response.body?.cancel(); throw Object.assign(new Error("Attachment exceeds the supported size."), { status: 413 });
    }
    const chunks = []; let size = 0;
    if (response.body) for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw Object.assign(new Error("Attachment exceeds the supported size."), { status: 413 });
      chunks.push(chunk);
    }
    return { fileName: String(file.file_name || "attachment").replace(/[\r\n]/g, ""),
      contentType: "application/octet-stream", bytes: Buffer.concat(chunks) };
  };


  // Application governance is a Staff/Admin feature. Its native Company scope is
  // never inferred from the Client customer's display label.
  const applicationError = (message, status = 422) => Object.assign(new Error(message), { status });
  const exactIdentifier = (value, label) => {
    if (typeof value !== "string" || !value || value !== value.trim() ||
        value.length > 140 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw applicationError("Invalid " + label + ".");
    }
    return value;
  };
  const applicationBody = (body, allowed) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw applicationError("An application request is required.");
    if (Object.keys(body).some(key => !allowed.includes(key))) throw applicationError("Unsupported application request field.");
    return body;
  };
  const currentApplicationAdmin = async request => {
    const session = await requireSession(request);
    requireCapability(session, "admin:manage");
    return session;
  };
  const verifiedApplicationOwner = async owner => {
    exactIdentifier(owner, "application owner");
    try {
      const identity = await validateMappedUser(owner);
      requireCapability(identity, "staff:tasks:read");
      return identity;
    } catch (error) {
      if (error.code === "SUPPORT_ACCESS_DENIED" || error.status === 404) {
        throw applicationError("Application owner must be an enabled enrolled Assignee or Admin.");
      }
      throw applicationError("The application owner could not be verified with ERP.", 503);
    }
  };
  const verifyApplicationCompany = async company => {
    exactIdentifier(company, "ERP Company");
    let doc;
    try { doc = (await erpRequest("GET", "/api/resource/Company/" + encodeURIComponent(company))).data; }
    catch (error) {
      if (error.status === 404) throw applicationError("ERP Company is unavailable.");
      throw applicationError("ERP Company could not be verified.", 503);
    }
    if (!doc || doc.name !== company) throw applicationError("ERP Company could not be verified.", 503);
    return doc;
  };
  const verifyApplicationProjects = async (company, projectIds) => {
    if (!Array.isArray(projectIds) || projectIds.length < 1 || projectIds.length > 200 ||
        new Set(projectIds).size !== projectIds.length) {
      throw applicationError("Choose between one and 200 unique projects.");
    }
    projectIds.forEach(id => exactIdentifier(id, "ERP Project"));
    await verifyApplicationCompany(company);
    const verified = [];
    for (let offset = 0; offset < projectIds.length; offset += 5) {
      const batch = await Promise.all(projectIds.slice(offset, offset + 5).map(async id => {
        let doc;
        try { doc = (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(id))).data; }
        catch (error) {
          if (error.status === 404) throw applicationError("An ERP Project is unavailable.");
          throw applicationError("ERP Project mappings could not be verified.", 503);
        }
        if (!doc || doc.name !== id) throw applicationError("ERP Project mappings could not be verified.", 503);
        if (doc.company !== company || doc.is_active !== "Yes") {
          throw applicationError("Every application project must be active and belong to its ERP Company.");
        }
        return doc;
      }));
      verified.push(...batch);
    }
    return verified;
  };
  const applicationOwners = async () => {
    // Both explicit Admins and enabled Support users are candidates; every
    // returned principal is then independently resolved using current enrollment.
    const [supportUsers, adminUsers] = await Promise.all([
      erpListAll("User", { fields: ["name", "enabled", "custom_support_portal_enabled"],
        filters: [["enabled", "=", 1], ["custom_support_portal_enabled", "=", 1]] }),
      erpListAll("User", { fields: ["name", "enabled", "custom_support_admin"],
        filters: [["enabled", "=", 1], ["custom_support_admin", "=", 1]] }),
    ]);
    const ids = [...new Set([...supportUsers, ...adminUsers].filter(user =>
      user.enabled === 1 || user.enabled === true || user.enabled === "1").map(user => user.name))].sort();
    const owners = [];
    for (let offset = 0; offset < ids.length; offset += 5) {
      const batch = await Promise.all(ids.slice(offset, offset + 5).map(async id => {
        exactIdentifier(id, "ERP user");
        try {
          const identity = await validateMappedUser(id);
          requireCapability(identity, "staff:tasks:read");
          return { erpUser: identity.erpUser, fullName: identity.fullName };
        } catch (error) {
          if (error.code === "SUPPORT_ACCESS_DENIED") return null;
          throw applicationError("The eligible application-owner list could not be verified.", 503);
        }
      }));
      owners.push(...batch.filter(Boolean));
    }
    return owners;
  };
  const listApplications = async request => {
    await currentApplicationAdmin(request);
    const [companyRows, projectRows, owners] = await Promise.all([
      erpListAll("Company", { fields: ["name", "company_name"], orderBy: "name asc" }),
      erpListAll("Project", { fields: ["name", "project_name", "company", "is_active"],
        filters: [["is_active", "=", "Yes"]], orderBy: "name asc" }),
      applicationOwners(),
    ]);
    const companyMap = new Map();
    for (const row of companyRows) {
      exactIdentifier(row.name, "ERP Company");
      companyMap.set(row.name, { id: row.name, name: row.company_name || row.name });
    }
    const projectMap = new Map();
    for (const row of projectRows) {
      if (row.is_active !== "Yes" || !companyMap.has(row.company)) continue;
      exactIdentifier(row.name, "ERP Project");
      projectMap.set(row.name, { id: row.name, name: row.project_name || row.name, company: row.company });
    }
    const session = await currentApplicationAdmin(request);
    const labels = { WEB: "Web", WINDOWS_EXE: "Windows EXE", ANDROID_APK: "Android APK",
      MACOS: "macOS", IOS: "iOS", PWA: "PWA", INTEGRATION: "Integration", OTHER: "Other" };
    return { ...identityPayload(session),
      applications: applications.listApplications({ includeArchived: true, includeSystem: true }),
      categories: APPLICATION_CATEGORIES.map(id => ({ id, name: labels[id] || id })),
      companies: [...companyMap.values()], projects: [...projectMap.values()], owners };
  };
  const createApplication = async (request, rawBody) => {
    await currentApplicationAdmin(request);
    const body = applicationBody(rawBody, ["code", "name", "category", "owner", "company", "projectIds", "reason"]);
    await verifyApplicationProjects(body.company, body.projectIds);
    await verifiedApplicationOwner(body.owner);
    // Recheck after native reads, immediately before the atomic local mutation.
    const session = await currentApplicationAdmin(request);
    const { reason, ...record } = body;
    return { application: applications.createApplication(record, { actor: session.erpUser, reason }) };
  };
  const updateApplication = async (request, id, rawBody) => {
    await currentApplicationAdmin(request);
    exactIdentifier(id, "application ID");
    const body = applicationBody(rawBody, ["name", "category", "owner", "state", "projectIds", "reason", "expectedRevision"]);
    const current = applications.getApplication(id);
    if (!current || current.isSystem) throw applicationError("Application not found.", 404);
    await verifyApplicationProjects(current.company, body.projectIds === undefined ? current.projectIds : body.projectIds);
    await verifiedApplicationOwner(body.owner === undefined ? current.owner : body.owner);
    const session = await currentApplicationAdmin(request);
    const { reason, expectedRevision, ...patch } = body;
    return { application: applications.updateApplication(id, patch, { actor: session.erpUser, reason, expectedRevision }) };
  };
  const taskApplicationScope = async (session, taskId) => {
    const task = await getAccessibleTask(session, taskId);
    exactIdentifier(task.project, "ERP Project");
    let project;
    try { project = (await erpRequest("GET", "/api/resource/Project/" + encodeURIComponent(task.project))).data; }
    catch { throw applicationError("The task's ERP Project and Company could not be verified.", 503); }
    if (!project || project.name !== task.project || typeof project.company !== "string" || !project.company) {
      throw applicationError("The task's ERP Project and Company could not be verified.", 503);
    }
    await verifyApplicationProjects(project.company, [task.project]);
    return { erpTaskId: task.name, origin: workItems.get(task.name)?.origin || "ERP_IMPORT",
      company: project.company, projectId: task.project };
  };
  const getTaskApplication = async (request, taskId) => {
    const session = await requireSession(request);
    requireCapability(session, "staff:tasks:read");
    const scope = await taskApplicationScope(session, taskId);
    const current = await requireSession(request);
    requireCapability(current, "staff:tasks:read");
    const currentTask = await getAccessibleTask(current, taskId);
    if (currentTask.project !== scope.projectId) throw applicationError("Task project changed. Refresh before continuing.", 409);
    const authorized = await requireSession(request);
    requireCapability(authorized, "staff:tasks:read");
    if (authorized.isSupportAdmin !== current.isSupportAdmin) {
      throw applicationError("Support permissions changed. Refresh before continuing.", 409);
    }
    return { ...identityPayload(authorized), erpTaskId: scope.erpTaskId,
      primary: applications.getPrimary(scope.erpTaskId),
      applications: applications.listApplications({ company: scope.company, projectId: scope.projectId }) };
  };
  const updateTaskApplication = async (request, taskId, rawBody) => {
    const session = await currentApplicationAdmin(request);
    const body = applicationBody(rawBody, ["applicationId", "expectedRevision", "reason"]);
    const scope = await taskApplicationScope(session, taskId);
    const current = await currentApplicationAdmin(request);
    const currentTask = await getAccessibleTask(current, taskId);
    if (currentTask.project !== scope.projectId) throw applicationError("Task project changed. Refresh before continuing.", 409);
    const authorized = await currentApplicationAdmin(request);
    return { primary: applications.assignPrimary({ ...scope,
      ...(body.applicationId === undefined ? {} : { applicationId: body.applicationId }) },
      { actor: authorized.erpUser, reason: body.reason, expectedRevision: body.expectedRevision }) };
  };

  return {
    enabled: true,
    login,
    overview,
    createTask,
    getTaskActivity,
    addTaskReply,
    notifyTaskAssignees,
    requireSession,
    myTasks, getTask, taskList, exportTasks, getTaskAttachments, downloadAttachment,
    listApplications, createApplication, updateApplication, getTaskApplication, updateTaskApplication,
    close: () => db.close(),
    // Official ERPNext reset page manages email links and password security.
    recoveryUrl: baseUrl + "/login#forgot",
    recoveryMessage: "Reset your ERPNext password on the official ERPNext page. Use the email address on your ERPNext User record, then return here to sign in.",
  };
}
