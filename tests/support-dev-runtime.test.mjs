import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readSupportDevRuntime } from "../server/support-dev-runtime.js";
const SOURCE = "a".repeat(40), now = () => Date.parse("2026-12-02T00:00:00Z");
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "support-runtime-")), rootDir=join(base,"release"), stateRoot=join(base,"state");
  mkdirSync(rootDir); mkdirSync(stateRoot,{mode:0o700});
  const path=join(base,"runtime.json");
  const config={version:1,environment:"DEV",applicationId:"ai.abit.supportportal.dev",reviewed:true,
    reviewId:"synthetic-config",reviewedBy:"fixture@example.test",runtimeId:"synthetic-preview",
    sourceRevision:SOURCE,bindHost:"127.0.0.1",port:18189,mode:"READ_ONLY_PREVIEW",
    expiresAt:"2026-12-03T00:00:00Z",stateRoot};
  const nativeScope={version:1,environment:"DEV",reviewed:true,reviewId:"synthetic-native-scope",reviewedBy:"fixture@example.test",
    expiresAt:config.expiresAt,applicationId:config.applicationId,runtimeId:config.runtimeId,sourceRevision:SOURCE,
    erpSite:"https://native.fixture.test",approvedActorUserIds:["actor@fixture.test"],approvedAssigneeUserIds:["person@fixture.test"],
    projects:[{projectId:"DEV-PROJECT",company:"Fixture Company"}],existingTasks:[]};
  const write = change => writeFileSync(path,JSON.stringify({...config,...change}),{mode:0o600});
  const open = options => readSupportDevRuntime({rootDir,path,now,
    verifyCandidate:()=>({verified:true,sourceCommit:SOURCE,buildId:"1234"}),...options});
  write();t.after(()=>rmSync(base,{recursive:true,force:true})); return {base,rootDir,stateRoot,path,config,nativeScope,write,open};
}
test("W16 absent DEV opt-in preserves existing hosting behavior",()=>assert.equal(readSupportDevRuntime({path:""}),null));
test("W16 exact sealed candidate initializes only new private preview state",t=>{
  const f=fixture(t),runtime=f.open();
  assert.equal(runtime.bindHost,"127.0.0.1");assert.equal(runtime.port,18189);
  assert.equal(runtime.runtimeIdentity.sourceRevision,SOURCE);
  assert.equal(runtime.publicIdentity.nativeIntegrationAccepted,false);
  assert.equal(runtime.publicIdentity.productionDeployed,false);
  assert.equal(runtime.sessionDbPath,join(f.stateRoot,"sessions.sqlite"));
  assert.equal(JSON.parse(readFileSync(join(f.stateRoot,".support-dev-runtime.json"))).runtimeId,f.config.runtimeId);
  assert.equal(f.open().runtimeIdentity.runtimeId,f.config.runtimeId);
});
test("W16 preview cannot bind public interfaces or accept expired unreviewed source configuration",t=>{
  for(const change of [{bindHost:"0.0.0.0"},{bindHost:"::"},{port:80},{mode:"PRODUCTION"},{environment:"LIVE"},
    {reviewed:false},{expiresAt:"2026-12-01T00:00:00Z"},{sourceRevision:"bad"}]){
    const f=fixture(t);f.write(change);assert.throws(()=>f.open(),/reviewed DEV/);
  }
  const f=fixture(t);
  assert.throws(()=>f.open({verifyCandidate:()=>({verified:true,sourceCommit:"b".repeat(40),buildId:"1234"})}),/source differ/);
});
test("W16 existing unrelated or symbolic state cannot be adopted",t=>{
  const f=fixture(t);writeFileSync(join(f.stateRoot,"portal.sqlite"),"UNRELATED",{mode:0o600});
  assert.throws(()=>f.open(),/cannot be adopted/);
  const g=fixture(t);writeFileSync(join(g.stateRoot,"business.db"),"UNRELATED",{mode:0o600});
  assert.throws(()=>g.open(),/unrelated files/);
  const h=fixture(t),other=join(h.base,"other");mkdirSync(other,{mode:0o700});
  rmSync(h.stateRoot,{recursive:true});symlinkSync(other,h.stateRoot);
  assert.throws(()=>h.open(),/symbolic links/);
});
test("W16 private owner and runtime identity remain required on restart",t=>{
  const f=fixture(t);chmodSync(f.path,0o644);assert.throws(()=>f.open(),/private/);
  const g=fixture(t);g.open();g.write({runtimeId:"another-runtime"});assert.throws(()=>g.open(),/another DEV runtime/);
  const h=fixture(t);h.write({stateRoot:h.rootDir});assert.throws(()=>h.open(),/outside the sealed/);
});
test("W16 preview allows real sign-in and reads but blocks workflow mutations and remote origins",t=>{
  const r=fixture(t).open(),request=(method,headers={})=>({method,headers:{host:"127.0.0.1:18189",...headers}});
  assert.equal(r.checkRequest(request("GET"),"/"),null);
  assert.equal(r.checkRequest(request("POST"),"/api/signin"),null);
  assert.equal(r.checkRequest(request("POST"),"/api/support/logout"),null);
  for(const path of ["/api/register","/api/support/tasks/X/reply","/api/support/admin/tasks/X/notify","/api/support/v2/time/start"])
    assert.equal(r.checkRequest(request("POST"),path).code,"SUPPORT_DEV_PREVIEW_READ_ONLY");
  assert.equal(r.checkRequest(request("GET",{host:"evil.example:18189"}),"/").status,403);
  assert.equal(r.checkRequest(request("POST",{origin:"https://evil.example"}),"/api/signin").status,403);
  assert.equal(r.checkRequest(request("POST",{origin:"http://127.0.0.1:18189"}),"/api/signin"),null);
});
test("W16 native DEV mode still enforces loopback and expiry without granting application authority",t=>{
  const f=fixture(t);f.write({mode:"NATIVE_DEV",nativeScope:f.nativeScope});let current=now();
  const r=f.open({now:()=>current});
  const request={method:"POST",headers:{host:"localhost:18189"}};
  assert.equal(r.checkRequest(request,"/api/support/v2/time/start"),null);
  assert.equal(r.publicIdentity.nativeIntegrationAccepted,false);
  current=Date.parse("2026-12-04T00:00:00Z");
  assert.equal(r.checkRequest(request,"/api/signin").code,"SUPPORT_DEV_RUNTIME_EXPIRED");
});

test("W16 only a verified runtime marks sealed HTML for the visible loopback entry",t=>{
  const r=fixture(t).open(),source='<!doctype html><html><head><title>Existing</title></head><body>Unchanged</body></html>';
  const rendered=r.renderIndex(source);
  assert.equal(rendered.replace('<meta name="abit-support-dev-runtime" content="verified-loopback">\n',''),source);
  assert.equal((rendered.match(/abit-support-dev-runtime/g)||[]).length,1);
  assert.throws(()=>r.renderIndex(rendered),/already marked/);
  assert.throws(()=>r.renderIndex('<body>invalid entry</body>'),/entry is invalid/);
  assert.equal(r.expiresAtMs,Date.parse('2026-12-03T00:00:00Z'));
});

test("W16 final native dispatch admission rechecks preview mode expiry and shutdown independently of ingress",t=>{
  const preview=fixture(t).open();
  assert.throws(()=>preview.assertNativeMutationAdmission(),{code:"SUPPORT_DEV_PREVIEW_READ_ONLY"});
  const f=fixture(t);f.write({mode:"NATIVE_DEV",nativeScope:f.nativeScope});let current=now();const r=f.open({now:()=>current});
  assert.throws(()=>r.assertNativeMutationAdmission());
  assert.throws(()=>r.assertNativeMutationAdmission({stopping:true}),{code:"SUPPORT_DEV_RUNTIME_STOPPING"});
  current=Date.parse("2026-12-04T00:00:00Z");
  assert.throws(()=>r.assertNativeMutationAdmission(),{code:"SUPPORT_DEV_RUNTIME_EXPIRED"});
});

test("W16 native mode cannot initialize state without an exact reviewed same-expiry record scope",t=>{
  for(const make of [f=>undefined,f=>({...f.nativeScope,expiresAt:"2026-12-02T01:00:00Z"}),f=>({...f.nativeScope,reviewed:false})]){
    const f=fixture(t);f.write({mode:"NATIVE_DEV",nativeScope:make(f)});assert.throws(()=>f.open());
    assert.throws(()=>readFileSync(join(f.stateRoot,".support-dev-runtime.json")));
  }
});
