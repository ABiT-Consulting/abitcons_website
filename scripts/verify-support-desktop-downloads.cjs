"use strict";
// Azure-only, synthetic native-engine execution; no production request or existing browser profile.
const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const values = {};
for (let i=2;i<process.argv.length;i+=2) {
  if (!["--package-root","--output"].includes(process.argv[i]) || !process.argv[i+1] || values[process.argv[i]])
    throw new Error("Exact native smoke paths are required.");
  values[process.argv[i]]=process.argv[i+1];
}
if (!values["--package-root"] || !values["--output"]) throw new Error("Native smoke paths are missing.");
const root=path.resolve(values["--package-root"]), output=path.resolve(values["--output"]);
const { validatePackagedConfig, createSupportDownloadHandler, navigationDecision } = require(path.join(root,"runtime-policy.cjs"));
const profile=require(path.join(root,"build-profile.cjs"));
const metadata=JSON.parse(fs.readFileSync(path.join(root,"package.json"),"utf8"));
const configBytes=fs.readFileSync(path.join(root,"configuration.json"));
if (hash(configBytes)!==profile.configurationSha256) throw new Error("Native smoke config differs from the package profile.");
const configuration=validatePackagedConfig(JSON.parse(configBytes),profile);
if(profile.environment!=="PRODUCTION" || profile.applicationId!=="ai.abit.supportportal" || configuration.origin!=="https://support.abit.ai")
  throw new Error("The isolated native smoke requires the exact reviewed Support production identity.");
if (process.versions.electron!==metadata.devDependencies.electron)
  throw new Error("The running Electron engine does not match the committed exact dependency.");
const temporary=fs.mkdtempSync(path.join(process.env.AGENT_TEMPDIRECTORY || require("node:os").tmpdir(),"support-native-smoke-"));
app.setPath("appData",temporary);
app.setPath("userData",temporary);
app.disableHardwareAcceleration();
// Keep the isolated harness alive between fixture windows and the actual entry-point startup.
app.on("window-all-closed",()=>{});
let window, otherWindow, timer, admitted=0, pending=null;
const records=[], denials=[];
const fixtures=[
  { name:"support-time-اردو.csv",mime:"text/csv",bytes:Buffer.from('Task,Description\nSYNTHETIC,"اردو العربية 😀"\n') },
  { name:"support-time.pdf",mime:"application/pdf",bytes:Buffer.from("%PDF-1.4\n% synthetic byte-save fixture\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n") },
  { name:"support-app.exe",mime:"application/vnd.microsoft.portable-executable",bytes:Buffer.concat([Buffer.from("MZ"),Buffer.alloc(110001,0xa5)]) },
];
const finish = code => {
  clearTimeout(timer);
  try { otherWindow?.destroy(); window?.destroy(); } catch {}
  try { fs.rmSync(temporary,{recursive:true,force:true}); } catch {}
  app.exit(code);
};
app.whenReady().then(async () => {
  const review=await import(pathToFileURL(path.resolve(__dirname,"../platforms/support-dev/scripts/internal-distribution.mjs")).href);
  review.assertInternalDistributionCi();
  fs.mkdirSync(output,{recursive:true});
  timer=setTimeout(()=>{console.error("Native download smoke timed out.");finish(1);},60000);
  const isolated=session.fromPartition("support-native-smoke-"+randomUUID());
  await isolated.protocol.handle("https",request=>new Response(
    ["https://foreign.support-fixture.test",configuration.origin].includes(new URL(request.url).origin) ? "<!doctype html><title>Synthetic Support download verification</title><main>Isolated byte-save fixture</main>" : "",
    { status:["https://foreign.support-fixture.test",configuration.origin].includes(new URL(request.url).origin)?200:403,headers:{"content-type":"text/html; charset=utf-8"} }));
  isolated.setPermissionCheckHandler(()=>false);
  isolated.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  window=new BrowserWindow({show:false,width:800,height:600,webPreferences:{
    session:isolated,contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,offscreen:true,backgroundThrottling:false
  }});
  const contents=window.webContents;
  contents.setWindowOpenHandler(()=>({action:"deny"}));
  contents.on("will-navigate",(event,url)=>{if(navigationDecision(configuration,url)!=="IN_APP")event.preventDefault();});
  contents.on("will-redirect",(event,url)=>{if(navigationDecision(configuration,url)!=="IN_APP")event.preventDefault();});
  const handler=createSupportDownloadHandler({config:configuration,webContents:contents,onInterrupted:()=>pending?.reject(new Error("Native fixture save interrupted."))});
  isolated.on("will-download",(event,item,initiator)=>{
    try {
      const observed={url:item.getURL(),urlChain:item.getURLChain(),initiator:item.getInitiatorOrigin(),ownedWebContents:initiator===contents};
      const active=pending;
      const allowed=handler(event,item,initiator);
      if (active?.expectedDeny) {
        if (allowed || !event.defaultPrevented) throw new Error("Untrusted native download was admitted.");
        if (fs.existsSync(path.join(output,active.fixture.name))) throw new Error("Denied native download wrote a file.");
        denials.push({scenario:active.expectedDeny,prevented:true,savedBytes:0,...observed});
        pending=null;active.resolve();return;
      }
      if (!allowed || !active) throw new Error("Expected synthetic native download was not admitted.");
      if(item.getInitiatorOrigin()!==configuration.origin || item.getFilename()!==active.fixture.name)
        throw new Error("Native fixture origin or filename differs.");
      admitted++;
      // Only this test harness selects a temporary path. Production retains the system Save dialog.
      const file=path.join(output,active.fixture.name);
      item.setSavePath(file);
      item.once("done",(_event,state)=>{
        try {
          if(state!=="completed")throw new Error("Native fixture download did not complete.");
          const bytes=fs.readFileSync(file);
          if(!bytes.equals(active.fixture.bytes))throw new Error("Saved native fixture bytes differ.");
          records.push({fileName:active.fixture.name,bytes:bytes.length,sha256:hash(bytes),state,...observed});
          pending=null;active.resolve();
        } catch(error){active.reject(error);}
      });
    } catch(error){event.preventDefault();pending?.reject(error);}
  });
  await contents.loadURL(configuration.startUrl);
  const preferences=contents.getLastWebPreferences();
  if(!preferences.sandbox || !preferences.contextIsolation || preferences.nodeIntegration || !preferences.webSecurity)
    throw new Error("Native renderer security preferences changed.");
  if((await isolated.cookies.get({})).length)throw new Error("Synthetic native profile unexpectedly has cookies.");
  for(const fixture of fixtures) {
    const completed=new Promise((resolve,reject)=>{pending={fixture,resolve,reject};});
    const literal=JSON.stringify({base64:fixture.bytes.toString("base64"),name:fixture.name,mime:fixture.mime});
    await contents.executeJavaScript("(()=>{const f="+literal+";const bytes=Uint8Array.from(atob(f.base64),c=>c.charCodeAt(0));const u=URL.createObjectURL(new Blob([bytes],{type:f.mime}));const a=document.createElement('a');a.href=u;a.download=f.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000);})()",true);
    await completed;
  }
  otherWindow=new BrowserWindow({show:false,webPreferences:{session:isolated,contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,offscreen:true}});
  await otherWindow.webContents.loadURL(configuration.startUrl);
  for(const [scenario,target,url] of [
    ["different WebContents at trusted origin",otherWindow.webContents,null],
    ["foreign origin in owned WebContents",contents,"https://foreign.support-fixture.test/"]
  ]) {
    if(url)await target.loadURL(url); // Test-only programmatic navigation to intercepted synthetic content.
    const fixture={name:"denied-"+denials.length+".txt",mime:"text/plain",bytes:Buffer.from("must not be saved")};
    const completed=new Promise((resolve,reject)=>{pending={fixture,expectedDeny:scenario,resolve,reject};});
    const literal=JSON.stringify({base64:fixture.bytes.toString("base64"),name:fixture.name,mime:fixture.mime});
    await target.executeJavaScript("(()=>{const f="+literal+";const u=URL.createObjectURL(new Blob([atob(f.base64)],{type:f.mime}));const a=document.createElement('a');a.href=u;a.download=f.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000);})()",true);
    await completed;
  }
  if(admitted!==fixtures.length || records.length!==fixtures.length || denials.length!==2)throw new Error("Incomplete native save evidence.");
  otherWindow.destroy(); otherWindow=null; window.destroy(); window=null;
  const productionPartition="persist:abit-support-portal-production-"+profile.applicationId;
  const nativeSession=session.fromPartition(productionPartition);
  await nativeSession.protocol.handle("https",request=>new Response(
    "<!doctype html><title>Synthetic startup</title><main id='native-startup-fixture'>Isolated startup verification</main>",
    {status:new URL(request.url).origin===configuration.origin?200:403,headers:{"content-type":"text/html; charset=utf-8"}}));
  const startup=await new Promise((resolve,reject)=>{
    app.once("browser-window-created",(_event,created)=>{
      window=created;
      created.webContents.once("did-fail-load",()=>reject(new Error("Actual desktop entry point did not load the synthetic page.")));
      created.webContents.once("did-finish-load",async()=>{
        try {
          const settings=created.webContents.getLastWebPreferences();
          if(created.webContents.getURL()!==configuration.startUrl || !settings.sandbox || !settings.contextIsolation ||
              settings.nodeIntegration || !settings.webSecurity)throw new Error("Actual desktop startup boundary differs.");
          if(!await created.webContents.executeJavaScript("!!document.getElementById('native-startup-fixture')"))
            throw new Error("Actual desktop entry point did not use isolated synthetic content.");
          if((await nativeSession.cookies.get({})).length)throw new Error("Actual startup reused an authenticated session.");
          resolve({entryPoint:"main.cjs",loaded:true,syntheticOnly:true,isolatedProfile:true,rendererSandbox:true,
            contextIsolation:true,nodeIntegration:false,webSecurity:true});
        }catch(error){reject(error);}
      });
    });
    require(path.join(root,"main.cjs"));
  });
  const proof={schemaVersion:1,buildId:Number(process.env.BUILD_BUILDID),sourceRevision:process.env.BUILD_SOURCEVERSION,
    electronVersion:process.versions.electron,chromiumVersion:process.versions.chrome,nodeVersion:process.versions.node,
    platform:process.platform,architecture:process.arch,configurationSha256:profile.configurationSha256,
    isolatedProfile:true,syntheticOnly:true,productionRequests:0,rendererSandbox:true,contextIsolation:true,records,denials,startup,productionDeployed:false};
  fs.writeFileSync(path.join(output,"native-download-smoke.json"),JSON.stringify(proof,null,2)+"\n");
  console.log(JSON.stringify({nativeDownloadSmoke:"passed",electronVersion:proof.electronVersion,saves:records.length,denials:denials.length,actualMainStartup:startup.loaded,sourceRevision:proof.sourceRevision}));
  finish(0);
}).catch(error=>{console.error(error?.stack||"Native smoke failed.");finish(1);});
