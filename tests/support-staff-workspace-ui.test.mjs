import test from "node:test";
import assert from "node:assert/strict";
import { supportTaskCatalogActionable, supportMyTasksNotice, renderSupportMyTasks } from "../src/support-staff-ui.js";
import { createSupportReportsController, renderSupportReports } from "../src/support-reports-ui.js";
import { createSupportCommandController, renderSupportCommands } from "../src/support-command-ui.js";
import { createSupportOperationsController, renderSupportTime } from "../src/support-operations-ui.js";
import { renderSupportMessaging } from "../src/support-messaging-ui.js";
import { renderSupportPlatformControls } from "../src/support-platforms-ui.js";

const external = { mode: "EXTERNAL_DEVPULSE_EXISTING", origin: "https://devpulse.abit.ai",
  url: "https://devpulse.abit.ai/timelog", available: false, ownedTimeWriters: 0, migrationAccepted: false };
const identity = { erpSite: "https://staff-ui.fixture", erpUser: "worker@example.test", name: "Synthetic Worker",
  accountKind: "Staff", roles: ["Assignee"], capabilities: ["staff:tasks:read", "staff:task:create", "staff:time:record"],
  externalTimeTracking: external };
const row = { id: "FIXTURE-1", erpTaskId: "FIXTURE-1", title: "Available assigned work", available: true,
  projectId: "PROJECT-1", projectName: "Synthetic project", company: "Example Company", source: "INTERNAL",
  status: "Open", priority: "Medium", ownTimeStatus: "unavailable" };

test("fresh partial task catalogs keep verified rows usable while affected rows stay disabled", () => {
  const catalog = { status: "partial", complete: false, freshness: "fresh", readOnly: false, errors: [],
    missingTaskIds: ["UNAVAILABLE-REFERENCE"], missingProjectIds: [],
    tasks: [row, { ...row, id: "FIXTURE-2", erpTaskId: "FIXTURE-2", available: false, unavailableReason: "Project access needs review." }] };
  assert.equal(supportTaskCatalogActionable(catalog), true);
  assert.equal(supportTaskCatalogActionable({ ...catalog, status: "complete", complete: true }), true);
  for (const complete of [undefined, null, false]) assert.equal(
    supportTaskCatalogActionable({ ...catalog, status: "complete", complete }), false);
  const html = renderSupportMyTasks({ ...identity, catalog }, identity);
  assert.match(html, /data-staff-open-task="FIXTURE-1"><strong>/);
  assert.match(html, /data-staff-open-task="FIXTURE-2" disabled/);
  assert.match(supportMyTasksNotice({ catalog }), /1 assigned task reference/);
  assert.doesNotMatch(supportMyTasksNotice({ catalog }), /deleted/i);
  const internalIdentity = { ...identity, externalTimeTracking: null };
  const timedCatalog = { ...catalog, tasks: catalog.tasks.map(task => ({ ...task, canStart: true, application: { id: "APP-1" } })) };
  const internalHtml = renderSupportMyTasks({ ...internalIdentity, catalog: timedCatalog }, internalIdentity);
  assert.match(internalHtml, /data-staff-track-time="FIXTURE-1"/);
  assert.doesNotMatch(internalHtml, /data-staff-track-time="FIXTURE-2"/);
  assert.doesNotMatch(renderSupportMyTasks({ ...identity, catalog: timedCatalog }, identity), /data-staff-track-time/);
  assert.doesNotMatch(renderSupportMyTasks({ ...internalIdentity, catalog: { ...timedCatalog, freshness: "stale" } }, internalIdentity), /data-staff-track-time/);
  for (const change of [{ freshness: "stale" }, { readOnly: true }, { status: "incomplete" }, { complete: true }]) {
    assert.equal(supportTaskCatalogActionable({ ...catalog, ...change }), false);
  }
});

test("external time reports show a trusted DevPulse action without dead filters, exports or invented totals", () => {
  const html = renderSupportReports({ authorized: true, admin: false, options: { available: false, externalTimeTracking: external },
    externalTimeTracking: external, report: null, error: "" });
  assert.match(html, /href="https:\/\/devpulse\.abit\.ai\/timelog"/);
  assert.match(html, /data-staff-go="my-tasks"/);
  assert.doesNotMatch(html, /data-time-report-query|data-time-report-export|name="from"|0 s/);
  const unsafe = { ...external, url: "https://foreign.example/timelog" };
  assert.doesNotMatch(renderSupportReports({ authorized: true, options: { available: false }, externalTimeTracking: unsafe }), /href="https:\/\/foreign/);
  assert.doesNotMatch(renderSupportReports({ authorized: true, options: { available: false }, externalTimeTracking: null }), /DevPulse/);
});

test("report fallback metadata refreshes for the same verified user and session without retaining obsolete options", async () => {
  const controller = createSupportReportsController({ request: async () => ({
    erpSite: identity.erpSite, erpUser: identity.erpUser, available: false, scopes: ["OWN"], externalTimeTracking: external,
  }) });
  controller.setIdentity({ ...identity, externalTimeTracking: undefined }, "synthetic-only");
  await controller.load();
  assert.equal(controller.getState().externalTimeTracking.url, external.url);
  controller.setIdentity({ ...identity, externalTimeTracking: { ...external, additionalNotice: "Existing workspace" } }, "synthetic-only");
  assert.equal(controller.getState().options.available, false);
  controller.setIdentity({ ...identity, externalTimeTracking: null }, "synthetic-only");
  assert.equal(controller.getState().externalTimeTracking, null);
  assert.equal(controller.getState().options, null);
  controller.setIdentity(identity, "synthetic-only");
  assert.equal(controller.getState().externalTimeTracking.url, external.url);
  let finish;
  const delayed = createSupportReportsController({ request: () => new Promise(resolve => { finish = resolve; }) });
  delayed.setIdentity(identity, "synthetic-only");
  const request = delayed.load();
  delayed.setIdentity({ ...identity, externalTimeTracking: null }, "synthetic-only");
  finish({ erpSite: identity.erpSite, erpUser: identity.erpUser, available: true, scopes: ["OWN"], externalTimeTracking: external });
  await request;
  assert.equal(delayed.getState().options, null);
  assert.equal(delayed.getState().busy, false);
});

test("assistant fallback metadata refreshes on the same identity and unavailable composer does not invite submissions", async () => {
  const controller = createSupportCommandController({ request: async () => ({
    erpSite: identity.erpSite, erpUser: identity.erpUser, available: false, manualFallback: true, externalTimeTracking: external,
  }) });
  controller.setIdentity(identity, "synthetic-only"); await controller.load();
  let html = renderSupportCommands(controller.getState());
  assert.match(html, /Open DevPulse/);
  assert.doesNotMatch(html, /data-support-command-form|data-command-mic|data-command-execute/);
  controller.setIdentity({ ...identity, externalTimeTracking: null }, "synthetic-only");
  assert.equal(controller.getState().externalTimeTracking, null);
  assert.equal(controller.getState().options, null);
  html = renderSupportCommands({ ...controller.getState(), options: { available: false },
    pending: { requestId: "retained-request" }, receipt: { state: "PENDING" } });
  assert.match(html, /retained-request/);
  assert.match(html, /data-command-status/);
  assert.doesNotMatch(html, /DevPulse/);
});

test("external timer and unconfigured installation retain useful navigation without Start or install controls", async () => {
  const time = renderSupportTime({ authorized: true, externalTimeTracking: external,
    time: { available: false, externalTimeTracking: external } });
  assert.match(time, /Open DevPulse time tracking/);
  assert.doesNotMatch(time, /data-time-start|data-time-shared-start|data-time-manual-save/);
  const retainedState = { authorized: true, externalTimeTracking: external,
    startCommand: { requestId: "pending-start" }, multiCommand: { requestId: "pending-shared" },
    manualCommand: { requestId: "pending-manual" }, time: { available: false, externalTimeTracking: external,
      active: [{ id: "single-1", taskId: "TASK-1", status: "needs_review", saveState: "UNCERTAIN" }], history: [],
      multi: { available: false, active: [
        { id: "shared-1", requestId: "pending-shared", mode: "SHARED", status: "syncing", saveState: "DISPATCHED" },
        { id: "manual-1", requestId: "pending-manual", mode: "MANUAL", status: "needs_review", saveState: "NOT_RECORDED" },
      ], history: [] } } };
  const retained = renderSupportTime(retainedState);
  for (const reference of ["pending-start", "pending-shared", "pending-manual"]) assert.match(retained, new RegExp(reference));
  assert.match(retained, /data-time-action="reconcile"/);
  assert.match(retained, /data-multi-kind="SHARED"[^>]+data-multi-action="reconcile"/);
  assert.match(retained, /data-multi-kind="MANUAL"[^>]+data-multi-action="reconcile"/);
  assert.doesNotMatch(retained, /data-time-start|data-time-shared-start|data-time-manual-save|data-time-multi-retry|data-(?:time|multi)-action="(?:pause|resume|stop)"/);
  const replies = [{ ...retainedState.time, available: true, externalTimeTracking: null, erpSite: identity.erpSite, erpUser: identity.erpUser },
    { available: false, externalTimeTracking: external, erpSite: identity.erpSite, erpUser: identity.erpUser, active: [], history: [] }];
  const controller = createSupportOperationsController({ request: async () => replies.shift() });
  controller.setIdentity({ ...identity, externalTimeTracking: null }, "synthetic-only");
  await controller.loadTime();
  controller.setIdentity(identity, "synthetic-only");
  assert.equal(controller.getState().time.available, false);
  assert.equal(controller.getState().time.active[0].id, "single-1");
  await controller.loadTime();
  assert.equal(controller.getState().time.active[0].id, "single-1");
  assert.equal(controller.getState().time.multi.active.length, 2);
  assert.equal(await controller.timerAction("single-1", "stop"), null);
  assert.match(controller.getState().error, /Only retained-request verification/);
  const install = renderSupportPlatformControls({ identity, state: { available: false, identity } });
  assert.match(install, /App Downloads/);
  assert.match(install, /iPhone &amp; iPad/);
  assert.match(install, /Safari/);
  assert.doesNotMatch(install, /data-support-platform-action|data-platform-download=|href="https:\/\/devpulse/);
  const integratedInstall = renderSupportPlatformControls({ identity: { ...identity, externalTimeTracking: null }, state: { available: false } });
  assert.match(integratedInstall, /App Downloads/);
  assert.doesNotMatch(integratedInstall, /href="https:\/\/devpulse|data-platform-download=/);
});

test("unconfigured messaging presents channel status without a nonfunctional settings form", () => {
  const capability = { configured: false, dispatchApproved: false, canEnable: false, enabled: false,
    requestedEnabled: false, state: "UNCONFIGURED" };
  const state = { authorized: true, settings: { revision: 1,
    settings: { whatsappEnabled: false, emailEnabled: false, workerEnabled: false },
    channels: { whatsapp: capability, email: capability }, worker: capability },
    draft: { whatsappEnabled: false, emailEnabled: false, workerEnabled: false } };
  const html = renderSupportMessaging(state);
  assert.match(html, /WhatsApp/); assert.match(html, /Email/);
  assert.match(html, /data-staff-go="tasks">View tasks/);
  assert.match(html, /Assign or Reassign on an eligible task row/);
  assert.doesNotMatch(html, /data-staff-go="assignments"|Go to Approve/);
  assert.doesNotMatch(html, /data-messaging-settings-form|type="checkbox"/);
  const canPause = structuredClone(state);
  canPause.settings.settings.whatsappEnabled = true; canPause.draft.whatsappEnabled = true;
  assert.match(renderSupportMessaging(canPause), /data-messaging-settings-form/);
});

test("unexpected report failures remain explicit and safely escaped inside the local Staff view", () => {
  const html = renderSupportReports({ authorized: true, options: null,
    externalTimeTracking: external, error: '<img src=x onerror=alert(1)> failed upstream' });
  assert.match(html, /role="alert"/);
  assert.match(html, /Error details/);
  assert.match(html, /failed upstream/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /Open DevPulse/);
});
