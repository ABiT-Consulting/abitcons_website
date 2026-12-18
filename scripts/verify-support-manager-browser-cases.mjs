// Supplemental actual-bundle Admin journeys. All accounts, records and writes stay in the loopback fixture.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { supportBrowserRunContext, supportBrowserBundleEvidence } from "./support-browser-validation.mjs";

const clone = value => structuredClone(value);
const barrier = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const projectA = "MANAGER-PROJECT-A", projectB = "MANAGER-PROJECT-B";
const companyA = "MANAGER-COMPANY-A", companyB = "MANAGER-COMPANY-B";
const createdAppId = "MANAGER-CREATED-APP";
const otherUser = "assignee@login-fixture.example.test";
const initialApplications = [
  { id: "MANAGER-APP-A", code: "MANAGER_A", name: "Manager fixture application A", company: companyA, projectIds: [projectA], state: "ACTIVE", revision: 1 },
  { id: "MANAGER-APP-B", code: "MANAGER_B", name: "Manager fixture application B", company: companyB, projectIds: [projectB], state: "ACTIVE", revision: 1 },
  { id: "MANAGER-ARCHIVED", code: "MANAGER_OLD", name: "Archived fixture application", company: companyA, projectIds: [projectA], state: "ARCHIVED", revision: 1 },
  { id: "UNCLASSIFIED", code: "UNCLASSIFIED", name: "Unclassified", company: companyA, projectIds: [projectA], state: "ACTIVE", revision: 1, isSystem: true },
].map(value => ({ ...value, category: "WEB", owner: otherUser }));
const projects = [
  { id: projectA, name: "Manager fixture project A", company: companyA },
  { id: projectB, name: "Manager fixture project B", company: companyB },
];
const body = async req => {
  let value = "";
  for await (const bytes of req) { value += bytes; assert.ok(value.length < 65536, "Synthetic manager request exceeded its bound"); }
  return JSON.parse(value);
};

export function createSupportManagerBrowserFixture() {
  const fixture = { enabled: false, applications: clone(initialApplications), internalPosts: [], applicationWrites: [],
    receipts: new Map(), internalGate: null, applicationGate: null, applicationReads: 0, internalReads: 0,
    internalPreflightFailures: 0, internalRetries: [] };
  fixture.holdInternal = () => { assert.equal(fixture.internalGate, null); fixture.internalGate = barrier(); return () => { fixture.internalGate?.release(); fixture.internalGate = null; }; };
  fixture.holdApplications = () => { assert.equal(fixture.applicationGate, null); fixture.applicationGate = barrier(); return () => { fixture.applicationGate?.release(); fixture.applicationGate = null; }; };
  fixture.release = () => { fixture.internalGate?.release(); fixture.applicationGate?.release(); fixture.internalGate = fixture.applicationGate = null; };
  fixture.handle = async ({ req, res, path, user, send }) => {
    if (!fixture.enabled || !/^\/api\/support\/(?:applications(?:\/|$)|internal-task-options$|internal-tasks(?:\/|$))/.test(path)) return false;
    const admin = user.accountKind === "Staff" && user.roles.includes("Admin") && user.capabilities.includes("admin:manage");
    const staff = user.accountKind === "Staff" && user.roles.includes("Assignee") && user.capabilities.includes("staff:task:create");
    const reply = (status, value) => { send(res, status, value); return true; };
    if (path.startsWith("/api/support/applications")) {
      if (!admin) return reply(403, { error: "Synthetic Admin access required." });
      if (path === "/api/support/applications" && req.method === "GET") {
        fixture.applicationReads++;
        return reply(200, { ...user, applications: fixture.applications,
          categories: [{ id: "WEB", name: "Web application" }],
          owners: [{ erpUser: user.erpUser, fullName: "Fixture Admin" }, { erpUser: otherUser, fullName: "Fixture Assignee" }],
          companies: [{ id: companyA, name: "Manager company A" }, { id: companyB, name: "Manager company B" }], projects });
      }
      if (["POST", "PATCH"].includes(req.method)) {
        const payload = await body(req);
        fixture.applicationWrites.push({ method: req.method, path, payload: clone(payload) });
        if (fixture.applicationGate) await fixture.applicationGate.promise;
        if (req.method === "POST" && path === "/api/support/applications") {
          if (fixture.applications.some(item => item.code === payload.code)) return reply(409, { error: "Synthetic duplicate application code." });
          const application = { ...payload, id: createdAppId, state: "ACTIVE", revision: 1 };
          delete application.reason; fixture.applications.push(application);
          return reply(201, { application });
        }
        const id = decodeURIComponent(path.slice("/api/support/applications/".length));
        const application = fixture.applications.find(item => item.id === id);
        if (!application || application.isSystem) return reply(404, { error: "Synthetic application not editable." });
        if (payload.expectedRevision !== application.revision) return reply(409, { error: "Synthetic application revision changed." });
        Object.assign(application, { name: payload.name, category: payload.category, owner: payload.owner,
          projectIds: payload.projectIds, state: payload.state, revision: application.revision + 1 });
        return reply(200, { application });
      }
      return reply(405, { error: "Synthetic application method unavailable." });
    }
    if (!staff) return reply(403, { error: "Synthetic Staff creation access required." });
    if (path === "/api/support/internal-task-options" && req.method === "GET") return reply(200, {
      ...user, projects, applications: fixture.applications, creationAvailable: true, timerAvailable: true,
      assignees: [{ erpUser: user.erpUser, fullName: "Fixture Admin" }, { erpUser: otherUser, fullName: "Fixture Assignee" }],
    });
    if (path === "/api/support/internal-tasks" && req.method === "POST") {
      const payload = await body(req); fixture.internalPosts.push(clone(payload));
      if (fixture.internalGate) await fixture.internalGate.promise;
      assert.equal(payload.start, false, "This fixture only authorizes Create Only");
      if (!fixture.receipts.has(payload.requestId) && fixture.internalPreflightFailures > 0) {
        fixture.internalPreflightFailures--;
        const receipt = { requestId: payload.requestId, taskId: null,
          creation: { status: "PENDING", error: "Task creation has not been sent to ERP." },
          binding: { status: "PENDING" }, assignment: { status: "PENDING", assignee: payload.assignee, creatorAssigned: false },
          timer: { status: "NOT_REQUESTED" }, retryActions: ["create"],
          message: "Retry this same request when the service is available." };
        fixture.receipts.set(payload.requestId, receipt);
        return reply(503, { error: "Synthetic task preparation is temporarily unavailable.", result: receipt });
      }
      if (!fixture.receipts.has(payload.requestId)) fixture.receipts.set(payload.requestId, {
        requestId: payload.requestId, taskId: "MANAGER-CREATED-TASK", creation: { status: "CREATED" },
        binding: { status: "BOUND" }, assignment: { status: "CONFIRMED", assignee: payload.assignee, creatorAssigned: payload.assignee === user.erpUser },
        timer: { status: "NOT_REQUESTED" }, retryActions: [], message: "Synthetic task created, linked and assigned.",
      });
      return reply(201, fixture.receipts.get(payload.requestId));
    }
    const retryMatch = path.match(/^\/api\/support\/internal-tasks\/([^/]+)\/retry$/);
    if (retryMatch && req.method === "POST") {
      const requestId = decodeURIComponent(retryMatch[1]), payload = await body(req);
      const receipt = fixture.receipts.get(requestId);
      assert.deepEqual(payload, { action: "create" });
      assert.equal(receipt?.creation.status, "PENDING");
      assert.equal(receipt.taskId, null);
      assert.deepEqual(receipt.retryActions, ["create"]);
      fixture.internalRetries.push({ requestId, payload: clone(payload) });
      if (fixture.internalGate) await fixture.internalGate.promise;
      fixture.receipts.set(requestId, { requestId, taskId: "MANAGER-RETRIED-TASK", creation: { status: "CREATED" },
        binding: { status: "BOUND" }, assignment: { status: "CONFIRMED", assignee: receipt.assignment.assignee,
          creatorAssigned: receipt.assignment.assignee === user.erpUser },
        timer: { status: "NOT_REQUESTED" }, retryActions: [], message: "Synthetic retained request created, linked and assigned." });
      return reply(200, fixture.receipts.get(requestId));
    }
    if (path.startsWith("/api/support/internal-tasks/") && req.method === "GET") {
      fixture.internalReads++;
      const receipt = fixture.receipts.get(decodeURIComponent(path.slice("/api/support/internal-tasks/".length)));
      return receipt ? reply(200, receipt) : reply(404, { error: "Synthetic request not found." });
    }
    return reply(405, { error: "Synthetic internal-task method unavailable." });
  };
  return fixture;
}

export async function verifySupportManagerBrowser({ call, evaluate, output, requests, fixture, signInAdmin, localQa = false }) {
  const record = { schemaVersion: "support-manager-browser-v1", ...supportBrowserRunContext({ localQa }),
    bundleAssets: supportBrowserBundleEvidence(), actualBundledApplication: true, reusedLoginBrowser: true,
    synthetic: true, nativeErpAcceptance: false, realCredentialsUsed: false, checks: [], screenshots: [], passed: false };
  const before = requests().length;
  const inspect = () => evaluate(String.raw`(() => {
    const visible = e => !!e && e.getBoundingClientRect().height > 0 && !e.closest("[hidden]");
    const app = document.querySelector('[data-support-view="applications"]');
    const internal = document.querySelector('[data-support-view="internal-task"]');
    const form = app?.querySelector("[data-application-form]");
    const internalForm = internal?.querySelector("[data-internal-task-form]");
    return {
      active: [...document.querySelectorAll("[data-support-view]")].filter(visible).map(e => e.dataset.supportView),
      appText: app?.innerText || "", appForm: !!form, appBusy: !!form?.querySelector("fieldset:disabled"),
      appReady: !!app?.querySelector("[data-application-new]:not(:disabled)"),
      reloadReady: !!app?.querySelector("[data-application-reload]:not(:disabled)"),
      internalText: internal?.innerText || "", internalForm: !!internalForm,
      internalReady: !!internalForm?.querySelector("fieldset:not(:disabled)"),
      newInternalReady: !!internal?.querySelector("[data-internal-new]:not(:disabled)"),
      retryCreationReady: !!internal?.querySelector('[data-internal-retry="create"]:not(:disabled)'),
      result: internal?.querySelector("#support-internal-result")?.textContent || "",
      internalApplications: [...internalForm?.querySelectorAll('[name="applicationId"] option') || []].map(e => e.value).filter(Boolean),
      appProjects: [...form?.querySelectorAll('[name="projectIds"] option') || []].map(e => e.value),
      internalStart: !!internalForm?.querySelector('[name="createAction"][value="start"]'),
      pageOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    };
  })()`);
  const wait = async (predicate, label) => {
    const until = Date.now() + 15000; let value;
    while (Date.now() < until) { value = await inspect(); if (predicate(value)) return value; await delay(40); }
    throw Error(label + ": " + JSON.stringify(value));
  };
  const action = (selector, value, event = "input") => evaluate(
    '(() => { const e=document.querySelector(' + JSON.stringify(selector) + '); if(!e)throw Error("Missing Manager control"); e.value=' +
    JSON.stringify(value) + ';e.dispatchEvent(new Event(' + JSON.stringify(event) + ',{bubbles:true}));return true})()');
  const click = selector => evaluate('(() => {const e=document.querySelector(' + JSON.stringify(selector) +
    ');if(!e)throw Error("Missing Manager action");e.click();return true})()');
  const go = async tab => {
    await evaluate('(() => {const e=document.querySelector(' + JSON.stringify('[data-support-tab="' + tab + '"]') +
      ');if(!e||e.hidden)throw Error("Manager tab unavailable");const details=e.closest("details");if(details&&!details.open)details.querySelector("summary").click();e.click();return true})()');
    return wait(value => value.active.includes(tab), "Open Manager " + tab);
  };
  const submit = (selector, twice = false) => evaluate('(() => {const f=document.querySelector(' + JSON.stringify(selector) +
    ');const b=f.querySelector("button[type=submit]");f.requestSubmit(b);' + (twice ?
      'document.querySelector(' + JSON.stringify(selector) + ')?.dispatchEvent(new SubmitEvent("submit",{bubbles:true,cancelable:true,submitter:b}));' : '') + 'return true})()');
  const test = async (label, execute) => {
    const started = Date.now();
    try { const detail = await execute(); record.checks.push({ label, passed: true, durationMs: Date.now() - started, ...detail }); }
    catch (error) { record.checks.push({ label, passed: false, durationMs: Date.now() - started, error: error.message }); throw error; }
  };
  const capture = async name => {
    const response = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    assert.equal(response.error, undefined);
    const bytes = Buffer.from(response.result.data, "base64"), fileName = "support-manager-" + name + ".png";
    writeFileSync(join(output, fileName), bytes);
    record.screenshots.push({ fileName, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), synthetic: true });
  };
  const internalForm = "[data-internal-task-form]", appForm = "[data-application-form]";
  const field = (form, name) => form + ' [name="' + name + '"]';
  const app = () => fixture.applications.find(value => value.id === createdAppId);
  try {
    fixture.enabled = true;
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await signInAdmin();
    await test("Admin internal-task required fields prevent an empty submission", async () => {
      await go("internal-task"); await wait(value => value.internalReady, "Internal options");
      await submit(internalForm);
      assert.equal(await evaluate('document.querySelector("[data-internal-task-form]").checkValidity()'), false);
      assert.equal(fixture.internalPosts.length, 0);
    });
    await test("Internal-task project mapping excludes archived, system and other-company applications", async () => {
      await action(field(internalForm, "subject"), "Synthetic Manager creation");
      await action(field(internalForm, "projectId"), projectA, "change");
      assert.deepEqual((await inspect()).internalApplications, ["MANAGER-APP-A"]);
      await action(field(internalForm, "projectId"), projectB, "change");
      assert.deepEqual((await inspect()).internalApplications, ["MANAGER-APP-B"]);
      await action(field(internalForm, "projectId"), projectA, "change");
      await action(field(internalForm, "applicationId"), "MANAGER-APP-A", "change");
      await action(field(internalForm, "assignee"), otherUser, "change");
      assert.equal((await inspect()).internalStart, false);
      assert.equal(await evaluate('document.querySelector(' + JSON.stringify(field(internalForm, "subject")) + ').value'), "Synthetic Manager creation");
    });
    await test("Admin creates one linked task for another Staff member and preserves its request while pending", async () => {
      await action(field(internalForm, "details"), "Synthetic local QA only; no live ERP write.");
      await action(field(internalForm, "priority"), "High", "change");
      await action(field(internalForm, "dueDate"), "2026-12-31", "change");
      const release = fixture.holdInternal();
      try {
        await submit(internalForm, true);
        await wait(value => fixture.internalPosts.length === 1 && !value.internalReady && /not yet confirmed/.test(value.result), "Pending internal creation");
        const payload = fixture.internalPosts[0];
        assert.match(payload.requestId, /^[0-9a-f-]{36}$/);
        assert.deepEqual({ ...payload, requestId: "" }, { requestId: "", subject: "Synthetic Manager creation",
          details: "Synthetic local QA only; no live ERP write.", projectId: projectA, applicationId: "MANAGER-APP-A",
          assignee: otherUser, priority: "High", dueDate: "2026-12-31", start: false });
        const saved = await evaluate('JSON.parse(sessionStorage.getItem("abit-support-internal-request:" + encodeURIComponent("admin@login-fixture.example.test")))');
        assert.equal(saved.payload.requestId, payload.requestId);
        assert.deepEqual(saved.payload, payload);
        assert.equal(fixture.internalPosts.length, 1);
      } finally { release(); }
      await wait(value => value.newInternalReady && /MANAGER-CREATED-TASK/.test(value.result), "Confirmed internal creation");
      assert.equal(fixture.internalPosts.length, 1);
      assert.equal(requests().slice(before).some(value => value.method === "POST" && /\/time\/(?:start|manual)/.test(value.path)), false);
      await capture("desktop-internal-created");
      return { createdTasks: 1, duplicatePostPrevented: true, timerStarted: false };
    });
    await test("Reload reconciles the same durable internal request without creating another task", async () => {
      const requestId = fixture.internalPosts[0].requestId;
      await call("Page.reload", { ignoreCache: true });
      await wait(value => fixture.internalReads >= 1 && value.newInternalReady && value.internalText.includes(requestId), "Recovered internal request");
      assert.ok(fixture.internalReads >= 1); assert.equal(fixture.internalPosts.length, 1);
      assert.match((await inspect()).result, /MANAGER-CREATED-TASK/);
      return { sameRequest: true, creationPosts: 1 };
    });
    await test("An unsent creation failure survives reload and explicitly retries the same request once", async () => {
      await click("[data-internal-new]");
      await wait(value => value.internalReady, "New internal draft");
      await action(field(internalForm, "subject"), "Synthetic Manager retry preparation");
      await action(field(internalForm, "projectId"), projectA, "change");
      await action(field(internalForm, "applicationId"), "MANAGER-APP-A", "change");
      await action(field(internalForm, "details"), "Synthetic preflight failure; no live ERP mutation.");
      fixture.internalPreflightFailures = 1;
      await submit(internalForm);
      await wait(value => value.retryCreationReady && value.internalText.includes("not been sent to ERP"), "Explicit unsent creation receipt");
      assert.equal(fixture.internalPosts.length, 2);
      const original = clone(fixture.internalPosts[1]), requestId = original.requestId;
      assert.notEqual(requestId, fixture.internalPosts[0].requestId);
      assert.equal((await inspect()).newInternalReady, false);
      await call("Page.reload", { ignoreCache: true });
      await wait(value => value.retryCreationReady && value.internalText.includes(requestId), "Recover unsent request");
      assert.equal(fixture.internalPosts.length, 2);
      const release = fixture.holdInternal();
      try {
        await click('[data-internal-retry="create"]');
        await wait(value => fixture.internalRetries.length === 1 && !value.retryCreationReady, "Pending explicit creation retry");
        await click('[data-internal-retry="create"]');
        assert.equal(fixture.internalRetries.length, 1);
        assert.equal((await inspect()).newInternalReady, false);
        assert.deepEqual(fixture.internalRetries[0], { requestId, payload: { action: "create" } });
        const saved = await evaluate('JSON.parse(sessionStorage.getItem("abit-support-internal-request:" + encodeURIComponent("admin@login-fixture.example.test")))');
        assert.deepEqual(saved.payload, original);
      } finally { release(); }
      await wait(value => value.newInternalReady && value.result.includes("MANAGER-RETRIED-TASK"), "Recovered task creation");
      assert.equal(fixture.internalPosts.length, 2);
      assert.equal(fixture.internalRetries.length, 1);
      assert.equal((await inspect()).internalText.includes(requestId), true);
      return { originalSubmissionPosts: 1, explicitCreationRetries: 1, sameRequestAfterReload: true, duplicateRetryPrevented: true };
    });
    await test("Application register protects system entries and blocks incomplete creation", async () => {
      await go("applications"); await wait(value => value.appReady, "Application catalog");
      assert.equal(await evaluate('!!document.querySelector(\'[data-application-edit="UNCLASSIFIED"]\')'), false);
      await click("[data-application-new]"); await submit(appForm);
      assert.equal(await evaluate('document.querySelector("[data-application-form]").checkValidity()'), false);
      assert.equal(fixture.applicationWrites.length, 0);
      await action(field(appForm, "company"), companyA, "change");
      assert.deepEqual((await inspect()).appProjects, [projectA]);
      await action(field(appForm, "company"), companyB, "change");
      assert.deepEqual((await inspect()).appProjects, [projectB]);
      await action(field(appForm, "company"), companyA, "change");
    });
    await test("Application creation keeps its company/project mapping and suppresses duplicate pending submits", async () => {
      for (const [name, value] of Object.entries({ code: "LOCAL_MANAGER_APP", name: "Local Manager application",
        category: "WEB", owner: otherUser, projectIds: projectA, reason: "Synthetic create verification" }))
        await action(field(appForm, name), value, name === "reason" || name === "name" || name === "code" ? "input" : "change");
      const release = fixture.holdApplications();
      try {
        await submit(appForm, true);
        await wait(value => fixture.applicationWrites.length === 1 && value.appBusy, "Pending application creation");
        assert.deepEqual(fixture.applicationWrites[0].payload, { code: "LOCAL_MANAGER_APP", name: "Local Manager application",
          category: "WEB", owner: otherUser, company: companyA, projectIds: [projectA], reason: "Synthetic create verification" });
      } finally { release(); }
      await wait(value => !value.appForm && /LOCAL_MANAGER_APP saved. Revision 1/.test(value.appText), "Application created");
      assert.equal(fixture.applicationWrites.length, 1); assert.equal(app().revision, 1);
    });
    await test("Application edit submits the captured revision and preserves immutable code/company", async () => {
      await click('[data-application-edit="' + createdAppId + '"]');
      assert.equal(await evaluate('document.querySelector(' + JSON.stringify(field(appForm, "code")) + ').readOnly'), true);
      await action(field(appForm, "code"), "ALTERED_BY_DOM");
      await action(field(appForm, "name"), "Updated Manager application");
      await action(field(appForm, "reason"), "Synthetic edit verification");
      await submit(appForm);
      await wait(value => !value.appForm && /Revision 2/.test(value.appText), "Application updated");
      const write = fixture.applicationWrites.at(-1);
      assert.equal(write.method, "PATCH"); assert.equal(write.payload.expectedRevision, 1);
      assert.equal("code" in write.payload, false); assert.equal("company" in write.payload, false);
      assert.equal(app().code, "LOCAL_MANAGER_APP"); assert.equal(app().company, companyA); assert.equal(app().revision, 2);
    });
    await test("A stale application revision blocks retry until the catalog is actually reloaded", async () => {
      await click('[data-application-edit="' + createdAppId + '"]');
      app().revision++; app().name = "Changed by another synthetic Admin";
      await action(field(appForm, "name"), "Stale draft must not apply");
      await action(field(appForm, "reason"), "Synthetic stale-revision verification");
      await evaluate('(() => {const field=document.createElement("input");field.name="expectedRevision";field.value="999";document.querySelector("[data-application-form]").append(field);return true})()');
      await submit(appForm);
      await wait(value => value.reloadReady && value.appBusy && /Your draft has not been applied/.test(value.appText), "Stale application rejected");
      assert.equal(fixture.applicationWrites.at(-1).payload.expectedRevision, 2);
      assert.equal(app().name, "Changed by another synthetic Admin");
      const writes = fixture.applicationWrites.length;
      await evaluate('document.querySelector("[data-application-form]").dispatchEvent(new SubmitEvent("submit",{bubbles:true,cancelable:true}));true');
      await delay(150); assert.equal(fixture.applicationWrites.length, writes);
      const reads = fixture.applicationReads;
      await click("[data-application-reload]");
      await wait(value => !value.appForm && value.appReady && fixture.applicationReads > reads, "Reload latest application");
      await click('[data-application-edit="' + createdAppId + '"]');
      await action(field(appForm, "name"), "Verified current Manager application");
      await action(field(appForm, "reason"), "Edit after explicit catalog refresh");
      await submit(appForm);
      await wait(value => !value.appForm && /Revision 4/.test(value.appText), "Save refreshed revision");
      assert.equal(fixture.applicationWrites.at(-1).payload.expectedRevision, 3);
      assert.equal(app().revision, 4);
      return { staleRevision: 2, refreshedRevision: 3, savedRevision: 4, automaticRetry: false };
    });
    await test("Archive requires a reason and advances the current application revision", async () => {
      await click('[data-application-archive="' + createdAppId + '"]');
      assert.equal(await evaluate('document.querySelector(' + JSON.stringify(field(appForm, "state")) + ').value'), "ARCHIVED");
      const writes = fixture.applicationWrites.length;
      await submit(appForm); assert.equal(fixture.applicationWrites.length, writes);
      await action(field(appForm, "reason"), "Synthetic archive verification");
      await submit(appForm);
      await wait(value => !value.appForm && /Revision 5/.test(value.appText), "Application archived");
      assert.equal(fixture.applicationWrites.at(-1).payload.expectedRevision, 4);
      assert.equal(fixture.applicationWrites.at(-1).payload.state, "ARCHIVED");
      assert.equal(app().revision, 5); assert.equal(app().state, "ARCHIVED");
      assert.equal(await evaluate('!!document.querySelector(\'[data-application-archive="' + createdAppId + '"]\')'), false);
      await capture("desktop-application-archived");
    });
    await test("Manager internal result and application editor remain within mobile and tablet widths", async () => {
      for (const width of [390, 768]) {
        await call("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: true });
        await go("internal-task");
        assert.equal((await inspect()).pageOverflow, false); await capture("internal-" + width);
        await go("applications");
        if (!(await inspect()).appForm) await click('[data-application-edit="' + createdAppId + '"]');
        assert.equal((await inspect()).pageOverflow, false); await capture("application-" + width);
      }
      await click("[data-application-cancel]");
      return { widths: [390, 768], horizontalOverflow: false };
    });
    record.requestCounts = Object.fromEntries([...new Set(requests().slice(before).map(value => value.path))]
      .map(path => [path, requests().slice(before).filter(value => value.path === path).length]));
    record.internalCreationPosts = fixture.internalPosts.length;
    record.explicitCreationRetries = fixture.internalRetries.length;
    record.applicationWriteAttempts = fixture.applicationWrites.length;
    record.outboundMessagingAttempted = requests().slice(before).some(value => /\/messaging(?:\/|$)/.test(value.path) && value.method !== "GET");
    assert.equal(record.outboundMessagingAttempted, false);
    record.passed = true;
  } catch (error) { record.error = error.stack || error.message; throw error; }
  finally {
    fixture.release();
    writeFileSync(join(output, "support-manager-browser.json"), JSON.stringify(record, null, 2) + "\n");
    console.log(JSON.stringify({ managerBrowserPassed: record.passed, checks: record.checks.length, synthetic: true }));
  }
}
