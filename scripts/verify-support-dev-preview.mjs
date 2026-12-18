// Azure-only installed-candidate preview checks. No credentials or ERP writes.
import assert from "node:assert/strict";
import { inspectSupportPreviewBrowser } from "./inspect-support-preview-browser.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { verifySupportCandidate, validateCandidateCi } from "./package-support-candidate.mjs";
validateCandidateCi(process.env);
const release=resolve(process.argv[2]),output=resolve(process.argv[3]),proof=verifySupportCandidate(release);
assert.equal(proof.sourceCommit,process.env.BUILD_SOURCEVERSION);
const base=mkdtempSync(join(tmpdir(),"support-preview-smoke-")),stateRoot=join(base,"state");
mkdirSync(stateRoot,{mode:0o700});
const probe=createServer();
await new Promise((ok,bad)=>{probe.once("error",bad);probe.listen(0,"127.0.0.1",ok);});
const port=probe.address().port;
await new Promise(ok=>probe.close(ok));
const config=join(base,"runtime.json");
writeFileSync(config,JSON.stringify({version:1,environment:"DEV",applicationId:"ai.abit.supportportal.dev",
  reviewed:true,reviewId:"azure-"+process.env.BUILD_BUILDID,reviewedBy:"Azure synthetic preview validation",
  runtimeId:"azure-preview-"+process.env.BUILD_BUILDID,sourceRevision:proof.sourceCommit,
  bindHost:"127.0.0.1",port,mode:"READ_ONLY_PREVIEW",expiresAt:new Date(Date.now()+3600000).toISOString(),stateRoot}),{mode:0o600});
const child=spawn(process.execPath,["server/index.js"],{cwd:release,env:{
  PATH:process.env.PATH,SUPPORT_DEV_RUNTIME_CONFIG_FILE:config,NODE_NO_WARNINGS:"1"
},stdio:["ignore","pipe","pipe"]});
let logs="";for(const stream of [child.stdout,child.stderr])stream.on("data",bytes=>{logs=(logs+bytes.toString()).slice(-32768);});
let exit;const finished=new Promise(ok=>child.once("exit",(code,signal)=>{exit={code,signal};ok(exit);}));
const baseUrl="http://127.0.0.1:"+port,checks=[];
try {
  let response;
  for(let n=0;n<100;n++){
    if(exit)throw Error("Candidate exited before ready: "+JSON.stringify(exit)+" "+logs);
    try{response=await fetch(baseUrl+"/api/health",{signal:AbortSignal.timeout(500)});if(response.ok)break;}catch{}
    await delay(100);
  }
  assert.equal(response?.status,200);checks.push("installed-candidate-health");
  response=await fetch(baseUrl+"/api/support/dev-runtime");const runtime=await response.json();
  assert.equal(runtime.sourceRevision,proof.sourceCommit);assert.equal(runtime.buildId,String(process.env.BUILD_BUILDID));
  assert.equal(runtime.mode,"READ_ONLY_PREVIEW");assert.equal(runtime.productionDeployed,false);
  assert.equal(runtime.nativeIntegrationAccepted,false);checks.push("exact-runtime-build-and-source");
  response=await fetch(baseUrl+"/");assert.equal(response.status,200);const html=await response.text();
  const asset=html.match(/src=["'](\/assets\/[^"']+\.js)["']/)?.[1];assert.ok(asset);
  response=await fetch(baseUrl+asset);assert.equal(response.status,200);
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    createHash("sha256").update(readFileSync(join(release,"dist"+asset))).digest("hex"));
  checks.push("served-frontend-matches-sealed-artifact");
  assert.match(html, /<meta name="abit-support-dev-runtime" content="verified-loopback">/);
  const browserEntry=await inspectSupportPreviewBrowser({baseUrl,directory:base});
  checks.push("installed-browser-support-login-visible");
  response=await fetch(baseUrl+"/api/support/admin/tasks/SYNTHETIC/notify",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  assert.equal(response.status,503);assert.equal((await response.json()).code,"SUPPORT_DEV_PREVIEW_READ_ONLY");
  checks.push("preview-native-and-message-writes-denied");
  response=await fetch(baseUrl+"/api/signin",{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://foreign.example.test"},body:"{}"});
  assert.equal(response.status,403);checks.push("foreign-origin-denied");
  response=await fetch(baseUrl+"/api/signin",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  assert.equal(response.status,422);checks.push("normal-authentication-route-retained");
  const addresses=Object.values(networkInterfaces()).flat().filter(x=>x.family==="IPv4"&&!x.internal);
  for(const address of addresses){
    const reachable=await new Promise((ok,bad)=>{
      const socket=connect({host:address.address,port});socket.once("connect",()=>{socket.destroy();ok(true);});
      socket.once("error",error=>{if(error.code==="ECONNREFUSED")ok(false);else bad(error);});
      socket.setTimeout(1500,()=>{socket.destroy();bad(Error("Loopback listener reachability unresolved"));});
    });
    assert.equal(reachable,false);
  }
  checks.push("listener-unreachable-on-nonloopback-interfaces");
  child.kill("SIGTERM");await Promise.race([finished,delay(10000).then(()=>{throw Error("Graceful preview shutdown timed out");})]);
  assert.equal(exit.code,0);checks.push("graceful-private-store-shutdown");
  const nativeConfiguration=JSON.parse(readFileSync(config,"utf8"));
  nativeConfiguration.mode="NATIVE_DEV";
  nativeConfiguration.nativeScope={version:1,environment:"DEV",reviewed:true,reviewId:"azure-native-disabled",
    reviewedBy:"Synthetic Azure validation",expiresAt:nativeConfiguration.expiresAt,
    applicationId:nativeConfiguration.applicationId,runtimeId:nativeConfiguration.runtimeId,
    sourceRevision:proof.sourceCommit,erpSite:"https://synthetic-erp.example.test",
    approvedActorUserIds:["operator@example.test"],approvedAssigneeUserIds:["assignee@example.test"],
    projects:[{projectId:"SYNTHETIC-DEV-PROJECT",company:"Synthetic Company"}],existingTasks:[]};
  const nativeConfig=join(base,"native-runtime.json");writeFileSync(nativeConfig,JSON.stringify(nativeConfiguration),{mode:0o600});
  const denied=spawn(process.execPath,["server/index.js"],{cwd:release,env:{PATH:process.env.PATH,
    SUPPORT_DEV_RUNTIME_CONFIG_FILE:nativeConfig,NODE_NO_WARNINGS:"1"},stdio:["ignore","pipe","pipe"]});
  let deniedLogs="";for(const stream of [denied.stdout,denied.stderr])stream.on("data",bytes=>{deniedLogs=(deniedLogs+bytes.toString()).slice(-8192);});
  const deniedExit=await new Promise((ok,bad)=>{const timeout=setTimeout(()=>{denied.kill("SIGKILL");bad(Error("Native no-ERP startup did not fail closed"));},10000);
    denied.once("error",error=>{clearTimeout(timeout);bad(error);});denied.once("close",(code,signal)=>{clearTimeout(timeout);ok({code,signal});});});
  assert.notEqual(deniedExit.code,0);assert.match(deniedLogs,/SUPPORT_DEV_ERP_REQUIRED/);
  checks.push("native-mode-refuses-alternate-backend-fallback");
  const result={sourceCommit:proof.sourceCommit,buildId:process.env.BUILD_BUILDID,checks,passed:checks.length,browserEntry,
    synthetic:true,installedAzurePreview:true,installedAbitDevLinux:false,nativeErpAcceptance:false,productionDeployed:false};
  writeFileSync(output,JSON.stringify(result,null,2)+"\n");console.log(JSON.stringify(result));
} catch(error) {
  console.error(logs);throw error;
} finally {
  if(!exit){child.kill("SIGKILL");await finished;}
  rmSync(base,{recursive:true,force:true});
}
