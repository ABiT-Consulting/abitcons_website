import test from "node:test";
import assert from "node:assert/strict";
import { supportBrowserValidationMode, supportBrowserFixtureOrigin, supportBrowserChildEnvironment } from "../scripts/support-browser-validation.mjs";
const azure = { TF_BUILD:"True", SYSTEM_DEFINITIONID:"194", BUILD_REASON:"Manual",
  BUILD_SOURCEBRANCH:"refs/heads/dev/support-v2-w01-20261201",
  BUILD_SOURCEVERSION:"a".repeat(40), BUILD_BUILDID:"12345" };

test("local browser QA requires an explicit flag and records no Azure build identity", () => {
  assert.throws(() => supportBrowserValidationMode({localQa:true,environment:{},args:[],nodeVersion:"v24.22.2"}));
  const mode=supportBrowserValidationMode({localQa:true,environment:{},args:["/fixture","--local-qa"],nodeVersion:"v24.22.2"});
  assert.equal(mode.provider,"local");assert.equal(mode.validationMode,"LOCAL");
  assert.equal(mode.buildId,null);assert.equal(mode.definitionId,null);
});
test("local browser QA refuses inherited or invented Azure metadata", () => {
  for(const key of ["TF_BUILD","BUILD_BUILDID","BUILD_SOURCEVERSION","BUILD_SOURCEBRANCH","SYSTEM_DEFINITIONID"])
    assert.throws(()=>supportBrowserValidationMode({localQa:true,environment:{[key]:"not-local"},args:["--local-qa"],nodeVersion:"v24.22.2"}));
  assert.throws(()=>supportBrowserValidationMode({localQa:true,environment:{},args:["--local-qa"],nodeVersion:"v22.0.0"}));
});
test("without explicit local mode the existing exact Azure gate remains mandatory", () => {
  assert.throws(()=>supportBrowserValidationMode({environment:{},args:["--local-qa"],nodeVersion:"v24.22.2"}));
  const mode=supportBrowserValidationMode({environment:azure,args:[],nodeVersion:"v24.22.2"});
  assert.equal(mode.provider,"azure");assert.equal(mode.buildId,"12345");
  assert.equal(mode.sourceCommit,azure.BUILD_SOURCEVERSION);
  assert.throws(()=>supportBrowserValidationMode({environment:{...azure,BUILD_SOURCEBRANCH:"refs/heads/main"},args:[],nodeVersion:"v24.22.2"}));
});
test("synthetic browser fixtures accept only the exact plain loopback origin", () => {
  assert.equal(supportBrowserFixtureOrigin("http://127.0.0.1:12345"),"http://127.0.0.1:12345");
  for(const value of ["https://support.abit.ai","http://localhost:12345","http://127.0.0.1:80",
    "http://127.0.0.1:12345/path","http://127.0.0.1:12345?x=1","http://127.0.0.1:12345/#x",
    "http://user:password@127.0.0.1:12345","http://[::1]:12345"])
    assert.throws(()=>supportBrowserFixtureOrigin(value),value);
});

test("synthetic Chrome receives only required OS settings and no backend credentials or Azure identity", () => {
  const environment = { PATH:"/fixture/bin", HOME:"/fixture/home", LANG:"C.UTF-8",
    ERPNEXT_SUPPORT_API_SECRET:"synthetic-secret", ERPNEXT_API_KEY:"synthetic-key",
    SUPPORT_SESSION_TOKEN:"synthetic-token", AZURE_ACCESS_TOKEN:"synthetic-azure-token",
    TF_BUILD:"True", BUILD_BUILDID:"12345", NODE_OPTIONS:"synthetic-options" };
  assert.deepEqual(supportBrowserChildEnvironment(environment), {
    PATH:"/fixture/bin", HOME:"/fixture/home", LANG:"C.UTF-8" });
});
