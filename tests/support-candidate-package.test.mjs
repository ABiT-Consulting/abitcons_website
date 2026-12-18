import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import childProcess, { execFileSync, spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,chmodSync,symlinkSync,readdirSync } from "node:fs";
import { dirname,join } from "node:path";
import { tmpdir, hostname, userInfo } from "node:os";
import { realpathSync, chownSync } from "node:fs";
import { planSupportBackendInstall, applySupportBackendInstall } from "../scripts/install-support-backend.mjs";
import { packageSupportCandidate,validateCandidateCi,verifySupportCandidate } from "../scripts/package-support-candidate.mjs";
const hash=v=>createHash("sha256").update(v).digest("hex");
const CONFIG={schemaVersion:1,environment:"DEV",reviewed:false,applicationId:"ai.abit.supportportal.dev",origin:"",
  startPath:"/#support-portal",externalOrigins:[]};
const CONFIGS=["platforms/support-dev/configuration.example.json","platforms/support-dev/desktop/configuration.json",
  "platforms/support-dev/android/app/src/main/assets/configuration.json","platforms/support-dev/ios/SupportPortalDev/configuration.json"];
function fixture(t){
  const base=mkdtempSync(join(tmpdir(),"support-package-fixture-")),root=join(base,"source"),pwaArtifact=join(base,"pwa"),output=join(base,"candidate");
  mkdirSync(root);mkdirSync(pwaArtifact);t.after(()=>rmSync(base,{recursive:true,force:true}));
  const write=(path,value)=>{mkdirSync(dirname(path),{recursive:true});writeFileSync(path,typeof value==="string"?value:JSON.stringify(value));};
  const source=(path,value)=>write(join(root,path),value);
  const git=args=>execFileSync("git",args,{cwd:root,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  git(["init","-q"]);git(["config","user.name","Support synthetic fixture"]);git(["config","user.email","fixture@example.test"]);
  const pkg={name:"candidate-fixture",version:"1.0.0",type:"module",scripts:{start:"node server/index.js"},devDependencies:{vite:"5.4.0"}};
  source("package.json",pkg);source("package-lock.json",{name:pkg.name,version:pkg.version,lockfileVersion:3,packages:{"":{...pkg}}});
  source("server/index.js","import 'node:http';\n");source("server/erp-support.js","export const fixture=true;\n");
  source("server/vendor/devpulse/pdf-lib.cjs","module.exports={};\n");source("platforms/support-dev/runtime-policy.cjs","module.exports={};\n");
  source("scripts/package-support-candidate.mjs","// Synthetic package source fixture\n");
  source("scripts/install-support-backend.mjs","// Synthetic tracked installer fixture; never executed\n");
  source("scripts/support-v2-migration.mjs","// Synthetic tracked schema review module; never executed\n");
  source("docs/support-v2/W16-release-runbook.md","# Fixture review-only runbook\n");
  for(const path of CONFIGS)source(path,CONFIG);
  const environment={TF_BUILD:"True",SYSTEM_DEFINITIONID:"194",BUILD_REASON:"Manual",BUILD_BUILDID:"1234",
    BUILD_SOURCEBRANCH:"refs/heads/dev/support-v2-w01-20261201",BUILD_SOURCEVERSION:""};
  const commit=()=>{git(["add","."]);git(["-c","commit.gpgsign=false","commit","-qm","Synthetic candidate fixture"]);environment.BUILD_SOURCEVERSION=git(["rev-parse","HEAD"]);};
  commit();
  source("dist/index.html",'<html><script type="module" src="/assets/app.js"></script><link href="/assets/app.css"></html>');
  source("dist/assets/app.js","console.log('fixture');");source("dist/assets/app.css","body{color:black}");
  const pwa={"bootstrap.js":"export const fixture=true;","configuration.json":JSON.stringify(CONFIG),"icon-192.png":"synthetic-png192",
    "icon-512.png":"synthetic-png512","manifest.webmanifest":'{"id":"/support-dev","start_url":"/support-dev/unconfigured.html","name":"Fixture"}',
    "sw.js":"// no API caching","unconfigured.html":"Disabled"};
  pwa["build-profile.json"]=JSON.stringify({schemaVersion:1,environment:"DEV",applicationId:"ai.abit.supportportal.dev",
    origin:"",configurationSha256:"",basePath:"/support-dev/",productName:"ABiT Support Portal DEV",reviewId:null,
    bootstrapSha256:hash(pwa["bootstrap.js"]),assetsSha256:Object.fromEntries(
      ["manifest.webmanifest","sw.js","icon-192.png","icon-512.png","unconfigured.html"].map(name=>[name,hash(pwa[name])]))});
  for(const[name,value]of Object.entries(pwa))write(join(pwaArtifact,name),value);
  const validationManifest=join(base,"validation.json");
  const evidence=()=>{
    write(validationManifest,{sourceCommit:environment.BUILD_SOURCEVERSION,sourceBranch:environment.BUILD_SOURCEBRANCH,buildId:"1234",definitionId:"194",
      environment:"isolated-dev-validation",productionDeployed:false,candidateAssets:["dist/assets/app.js","dist/assets/app.css"].map(path=>{
        const bytes=readFileSync(join(root,path));return{path,bytes:bytes.length,sha256:hash(bytes)};})});
    write(join(pwaArtifact,"build-evidence.json"),{platform:"pwa",sourceCommit:environment.BUILD_SOURCEVERSION,
      sourceBranch:environment.BUILD_SOURCEBRANCH,buildId:"1234",definitionId:"194",runtimeConfiguration:{reviewed:false,origin:""},
      artifacts:Object.keys(pwa).map(path=>{const bytes=readFileSync(join(pwaArtifact,path));return{path,bytes:bytes.length,sha256:hash(bytes)};})});
  };
  evidence();
  const options={root,output,pwaArtifact,validationManifest,environment};
  return{...options,write,source,commit,evidence,pkg,run:changes=>packageSupportCandidate({...options,...changes})};
}
test("W16 packages exact backend/frontend/locked files and same-build disabled PWA with verified checksums",t=>{
  const f=fixture(t),result=f.run(),proof=verifySupportCandidate(f.output);
  assert.equal(proof.verified,true);assert.equal(proof.sourceCommit,f.environment.BUILD_SOURCEVERSION);
  assert.equal(proof.contentDigest,result.contentDigest);assert.equal(result.productionDeployed,false);
  assert.equal(readFileSync(join(f.output,"dist/assets/app.js"),"utf8"),readFileSync(join(f.root,"dist/assets/app.js"),"utf8"));
  const manifest=JSON.parse(readFileSync(join(f.output,"support-candidate-manifest.json")));
  assert.equal(manifest.runtime,"Node24");assert.equal(manifest.entrypoint,"server/index.js");
  assert.equal(manifest.externalConfigurationRequired,true);assert.equal(manifest.productionApproved,false);
  assert.ok(manifest.files.some(row=>row.path==="platforms/support-dev/pwa/dist/bootstrap.js"));
  const profilePath="platforms/support-dev/pwa/dist/build-profile.json";
  assert.ok(manifest.files.some(row=>row.path===profilePath));
  const profile=JSON.parse(readFileSync(join(f.output,profilePath)));
  assert.equal(profile.environment,"DEV");assert.equal(profile.origin,"");
  assert.equal(profile.bootstrapSha256,hash(readFileSync(join(f.output,"platforms/support-dev/pwa/dist/bootstrap.js"))));
  assert.ok(manifest.files.some(row=>row.path==="package-lock.json"));
  assert.ok(manifest.files.some(row=>row.path==="scripts/install-support-backend.mjs" && row.origin===`git:${f.environment.BUILD_SOURCEVERSION}`));
  assert.ok(manifest.files.some(row=>row.path==="scripts/support-v2-migration.mjs" && row.origin===`git:${f.environment.BUILD_SOURCEVERSION}`));
});
test("W16 missing backend installer or schema recovery validator cannot be sealed as a complete candidate",t=>{
  for(const required of ["scripts/install-support-backend.mjs","scripts/support-v2-migration.mjs"]){
    const f=fixture(t);
    rmSync(join(f.root,required));
    f.commit();f.evidence();
    assert.throws(()=>f.run(),/Required tracked runtime component is missing/);
    assert.equal(existsSync(f.output),false);
  }
});
test("W16 packaging rejects unauthorized CI definition branch trigger commit and runtime",()=>{
  const valid={TF_BUILD:"True",SYSTEM_DEFINITIONID:"194",BUILD_REASON:"Manual",BUILD_BUILDID:"1234",
    BUILD_SOURCEBRANCH:"refs/heads/dev/support-v2-w01-20261201",BUILD_SOURCEVERSION:"a".repeat(40)};
  for(const change of[{TF_BUILD:"false"},{SYSTEM_DEFINITIONID:"168"},{BUILD_REASON:"PullRequest"},
    {BUILD_SOURCEBRANCH:"refs/heads/main"},{BUILD_SOURCEVERSION:"bad"}])assert.throws(()=>validateCandidateCi({...valid,...change},"v24.0.0"));
  assert.throws(()=>validateCandidateCi(valid,"v22.0.0"));
});
test("W16 dirty tracked source or wrong Git commit cannot be sealed as a verified candidate",t=>{
  const f=fixture(t);f.source("server/index.js","// changed after commit");
  assert.throws(()=>f.run(),/Tracked candidate/);assert.equal(existsSync(f.output),false);
  assert.throws(()=>f.run({environment:{...f.environment,BUILD_SOURCEVERSION:"b".repeat(40)}}),/Git HEAD/);
});
test("W16 private state and untracked modules outside the allowlist never enter a package",t=>{
  const f=fixture(t);
  for(const path of[".env","data/business.sqlite","private/key.pem","node_modules/untrusted/index.js","server/untracked.js"])
    f.source(path,"SYNTHETIC_PRIVATE_EXCLUDED");
  f.run();const manifest=JSON.parse(readFileSync(join(f.output,"support-candidate-manifest.json")));
  assert.ok(!manifest.files.some(row=>/\.env|business|key.pem|node_modules|untracked/.test(row.path)));
  assert.equal(existsSync(join(f.output,"data")),false);
});
test("W16 a private file in built frontend is rejected before artifact creation",t=>{
  const f=fixture(t);f.source("dist/.env","SYNTHETIC_PRIVATE");
  assert.throws(()=>f.run(),/private|unapproved/);assert.equal(existsSync(f.output),false);
});
test("W16 stale frontend manifest missing HTML asset or modified JS cannot pass packaging",t=>{
  const f=fixture(t);f.source("dist/assets/app.js","changed output");
  assert.throws(()=>f.run(),/hash differs/);f.evidence();
  f.source("dist/index.html",'<script src="/assets/missing.js"></script><link href="/assets/app.css">');
  assert.throws(()=>f.run(),/do not match/);
});
test("W16 another-build or modified PWA cannot be combined with candidate source",t=>{
  const f=fixture(t),path=join(f.pwaArtifact,"build-evidence.json");
  const proof=JSON.parse(readFileSync(path));f.write(path,{...proof,sourceCommit:"c".repeat(40)});
  assert.throws(()=>f.run(),/PWA evidence/);f.write(path,proof);
  f.write(join(f.pwaArtifact,"bootstrap.js"),"modified bootstrap");assert.throws(()=>f.run(),/PWA hash/);
});

test("W16 PWA must include exactly the current profile and no unexpected artifact",t=>{
  for(const mode of ["missing-profile","unexpected-file"]){
    const f=fixture(t);
    if(mode==="missing-profile")rmSync(join(f.pwaArtifact,"build-profile.json"));
    else f.write(join(f.pwaArtifact,"unexpected.js"),"// unreviewed extra artifact");
    assert.throws(()=>f.run(),/PWA artifact contains unexpected or missing file/);
    assert.equal(existsSync(f.output),false);
  }
});
test("W16 regenerated PWA evidence cannot approve a different profile identity or activation",t=>{
  for(const change of [{environment:"PRODUCTION"},{applicationId:"ai.other.app"},{origin:"https://support.example.test"},
    {configurationSha256:"a".repeat(64)},{basePath:"/support-app/"},{reviewId:"unexpected-review"},
    {productName:"Another application"},{unknown:"extra profile field"}]){
    const f=fixture(t),path=join(f.pwaArtifact,"build-profile.json"),profile=JSON.parse(readFileSync(path));
    f.write(path,{...profile,...change});f.evidence();
    assert.throws(()=>f.run(),/PWA build profile is not the exact disabled DEV identity/);
    assert.equal(existsSync(f.output),false);
  }
});
test("W16 PWA profile hashes and manifest identity remain mandatory after evidence is regenerated",t=>{
  for(const mode of ["bootstrap-hash","asset-hash","missing-asset","extra-asset","manifest-identity"]){
    const f=fixture(t),path=join(f.pwaArtifact,"build-profile.json"),profile=JSON.parse(readFileSync(path));
    if(mode==="bootstrap-hash")profile.bootstrapSha256="0".repeat(64);
    if(mode==="asset-hash")profile.assetsSha256["sw.js"]="0".repeat(64);
    if(mode==="missing-asset")delete profile.assetsSha256["sw.js"];
    if(mode==="extra-asset")profile.assetsSha256["extra.js"]="0".repeat(64);
    if(mode==="manifest-identity"){
      const bytes=JSON.stringify({id:"/support-app",start_url:"/support-app/",name:"Wrong environment"});
      f.write(join(f.pwaArtifact,"manifest.webmanifest"),bytes);profile.assetsSha256["manifest.webmanifest"]=hash(bytes);
    }
    f.write(path,profile);f.evidence();
    assert.throws(()=>f.run(),mode==="bootstrap-hash"?/PWA build profile bootstrap hash/:
      mode==="manifest-identity"?/PWA manifest is not the disabled DEV package/:/PWA build profile static asset set or hash/);
    assert.equal(existsSync(f.output),false);
  }
});
test("W16 installed verification rejects an invalid PWA profile even with internally recomputed checksums",t=>{
  const f=fixture(t);f.run();
  const profileName="platforms/support-dev/pwa/dist/build-profile.json",profilePath=join(f.output,profileName);
  const profile=JSON.parse(readFileSync(profilePath));profile.environment="PRODUCTION";
  chmodSync(profilePath,0o644);f.write(profilePath,profile);
  const manifestPath=join(f.output,"support-candidate-manifest.json"),manifest=JSON.parse(readFileSync(manifestPath));
  const row=manifest.files.find(row=>row.path===profileName),bytes=readFileSync(profilePath);
  row.bytes=bytes.length;row.sha256=hash(bytes);manifest.contentDigest=hash(JSON.stringify(manifest.files));
  chmodSync(manifestPath,0o644);f.write(manifestPath,manifest);
  const sums=manifest.files.map(row=>row.sha256+"  "+row.path);
  sums.push(hash(readFileSync(manifestPath))+"  support-candidate-manifest.json");
  chmodSync(join(f.output,"SHA256SUMS"),0o644);f.write(join(f.output,"SHA256SUMS"),sums.join("\n")+"\n");
  assert.throws(()=>verifySupportCandidate(f.output),/PWA build profile is not the exact disabled DEV identity/);
});

test("W16 reviewed or nonempty runtime platform configuration is never activated by artifact packaging",t=>{
  const f=fixture(t);f.source(CONFIGS[0],{...CONFIG,reviewed:true,origin:"https://dev.example.test"});
  f.commit();f.evidence();assert.throws(()=>f.run(),/disabled/);
});
test("W16 installed runtime dependencies need matching committed declarations and lock metadata",t=>{
  for(const mode of ["unlocked-package","mismatched-declarations"]){
    const f=fixture(t),name="unreviewed-module",version="1.0.0";
    const pkg={...f.pkg,devDependencies:{},dependencies:{[name]:version}};
    const rootEntry=mode==="mismatched-declarations"?{...pkg,dependencies:{}}:pkg;
    const lock={name:pkg.name,version:pkg.version,lockfileVersion:3,packages:{"":rootEntry}};
    if(mode==="mismatched-declarations")lock.packages["node_modules/"+name]={version,
      integrity:"sha512-"+createHash("sha512").update("synthetic fixture identity only").digest("base64")};
    f.source("package.json",pkg);f.source("package-lock.json",lock);f.commit();f.evidence();
    // The module is physically present but untracked; installation alone cannot
    // authorize it for the sealed production dependency closure. No npm install.
    f.source("node_modules/"+name+"/package.json",{name,version});
    assert.throws(()=>f.run(),mode==="unlocked-package"
      ? /Installed runtime package metadata differs from the committed lockfile/
      : /Runtime dependency declarations differ from the exact lockfile/);
    assert.equal(existsSync(f.output),false);
  }
});
test("W16 output overwrite and symbolic artifact files are rejected",t=>{
  const f=fixture(t);f.run();assert.throws(()=>f.run(),/never overwritten/);
  const g=fixture(t);rmSync(join(g.root,"dist/assets/app.js"));symlinkSync(join(g.root,"server/index.js"),join(g.root,"dist/assets/app.js"));
  assert.throws(()=>g.run(),/symbolic/);assert.equal(existsSync(g.output),false);
});
test("W16 installed candidate verification detects content tamper and unexpected private files",t=>{
  const f=fixture(t);f.run();const path=join(f.output,"dist/assets/app.js");chmodSync(path,0o644);writeFileSync(path,"tampered");
  assert.throws(()=>verifySupportCandidate(f.output),/hash mismatch/);
  const g=fixture(t);g.run();g.write(join(g.output,"secret.env"),"synthetic unexpected");
  assert.throws(()=>verifySupportCandidate(g.output),/unexpected/);
});

test("W16 exact platform Git metadata is excluded while the required release runbook remains bundled",t=>{
  const f=fixture(t);f.source("platforms/support-dev/.gitignore","node_modules/\ndist/\n");
  f.commit();f.evidence();f.run();
  assert.equal(existsSync(join(f.output,"platforms/support-dev/.gitignore")),false);
  assert.equal(existsSync(join(f.output,"docs/support-v2/W16-release-runbook.md")),true);
});

test("W16 retains exact tracked legacy website upload assets without allowing runtime upload data",t=>{
  const f=fixture(t),paths=["wp-content/uploads/2022/logo.png","wp-content/cache/min/1/wp-content/uploads/elementor/google-fonts/css/roboto.css"];
  for(const path of paths)f.source("public/"+path,"EXACT_PUBLIC_PRESENTATION");
  f.commit();f.evidence();
  for(const path of paths)f.source("dist/"+path,"EXACT_PUBLIC_PRESENTATION");
  f.run();const manifest=JSON.parse(readFileSync(join(f.output,"support-candidate-manifest.json")));
  for(const path of paths){
    assert.equal(readFileSync(join(f.output,"dist/"+path),"utf8"),"EXACT_PUBLIC_PRESENTATION");
    assert.equal(manifest.files.find(row=>row.path==="dist/"+path).origin,`git-public:${f.environment.BUILD_SOURCEVERSION}:public/${path}`);
  }
  assert.equal(verifySupportCandidate(f.output).verified,true);
  const g=fixture(t);g.source("dist/wp-content/uploads/2022/untracked.png","PRIVATE_UNTRACKED");
  assert.throws(()=>g.run(),/not an exact tracked/);assert.equal(existsSync(g.output),false);
});
test("W16 modified or private files cannot use the legacy public asset exception",t=>{
  const f=fixture(t),path="wp-content/uploads/2022/logo.png";
  f.source("public/"+path,"EXACT_PUBLIC_PRESENTATION");f.commit();f.evidence();
  f.source("dist/"+path,"MODIFIED_AFTER_COMMIT");
  assert.throws(()=>f.run(),/differs from its exact tracked/);assert.equal(existsSync(f.output),false);
  const g=fixture(t);g.source("dist/wp-content/uploads/private/key.png","PRIVATE");
  assert.throws(()=>g.run(),/private|unapproved/);assert.equal(existsSync(g.output),false);
});


test("W16 includes reviewed bundled PDF fonts only under the dedicated vendor directory", t => {
  const f=fixture(t);
  f.source("server/vendor/support-pdf/NotoSans-Regular.ttf", "SYNTHETIC_FONT_BYTES");
  f.commit(); f.evidence(); f.run();
  assert.equal(readFileSync(join(f.output,"server/vendor/support-pdf/NotoSans-Regular.ttf"),"utf8"),"SYNTHETIC_FONT_BYTES");
  assert.equal(verifySupportCandidate(f.output).verified,true);
  const g=fixture(t);
  g.source("server/unreviewed.ttf","OTHER_FONT_BYTES"); g.commit(); g.evidence();
  assert.throws(()=>g.run(),/unapproved or private/);
});

function vmcRuntimeFixture(t,change={}){
  const f=fixture(t),locked=JSON.parse(readFileSync(new URL("../package-lock.json",import.meta.url)))
    .packages["node_modules/@postalsys/vmc"];
  assert.equal(locked.version,"1.1.5","This test reviews the actual pinned VMC package.");
  const name=change.name||"@postalsys/vmc",version=change.version||locked.version,
    integrity=change.integrity||locked.integrity,modulePath="node_modules/"+name;
  const pkg={...f.pkg,devDependencies:{},dependencies:{[name]:version}};
  f.source("package.json",pkg);f.source("package-lock.json",{name:pkg.name,version:pkg.version,
    lockfileVersion:3,packages:{"":pkg,[modulePath]:{version,integrity}}});
  f.commit();f.evidence();
  // A synthetic installed module tree exercises packaging only. The retained
  // compiled public root data comes from the exact npm-ci dependency under test.
  f.source(modulePath+"/package.json",{name,version,main:"lib/vmc.js"});
  f.source(modulePath+"/lib/vmc.js","module.exports = require('./root-store');\n");
  f.source(modulePath+"/lib/root-store.js","module.exports = require('../data/root-store.json');\n");
  const roots=readFileSync(new URL("../node_modules/@postalsys/vmc/data/root-store.json",import.meta.url),"utf8");
  f.source(modulePath+"/data/root-store.json",roots);
  f.source(modulePath+"/data/root-store/raw.pem","SYNTHETIC_BUILD_CERTIFICATE_INPUT");
  f.source(modulePath+"/test/fixtures/postal_vmc.key","SYNTHETIC_TEST_KEY_ONLY");
  f.source(modulePath+"/examples/vmc.js","// Unused fixture example\n");
  f.source(modulePath+"/build-root-store.js","throw Error('Build tool must not execute in the release');\n");
  return {...f,modulePath,roots};
}
test("W16 exact pinned VMC runtime keeps compiled roots and code while excluding reviewed build and test assets",t=>{
  const f=vmcRuntimeFixture(t);f.run();
  const manifest=JSON.parse(readFileSync(join(f.output,"support-candidate-manifest.json")));
  for(const path of ["lib/vmc.js","lib/root-store.js","data/root-store.json"])
    assert.ok(manifest.files.some(row=>row.path===f.modulePath+"/"+path));
  assert.equal(manifest.files.find(row=>row.path===f.modulePath+"/data/root-store.json").sha256,hash(f.roots));
  for(const path of ["test/","examples/","data/root-store/","build-root-store.js"])
    assert.equal(manifest.files.some(row=>row.path.startsWith(f.modulePath+"/"+path)),false);
  assert.equal(verifySupportCandidate(f.output).verified,true);
});
test("W16 runtime build-asset omission cannot be inherited by another package version or integrity",t=>{
  for(const change of [{name:"unreviewed-vmc"},{version:"1.1.6"},
    {integrity:"sha512-"+createHash("sha512").update("different fixture integrity").digest("base64")}]){
    const f=vmcRuntimeFixture(t,change);
    assert.throws(()=>f.run(),/unapproved private\/runtime-data path/);
    assert.equal(existsSync(f.output),false);
  }
});
test("W16 reviewed VMC package still rejects arbitrary runtime keys PEM database and environment files",t=>{
  for(const path of ["lib/runtime.key","lib/private.pem","data/state.sqlite",".env"]){
    const f=vmcRuntimeFixture(t);f.source(f.modulePath+"/"+path,"SYNTHETIC_PRIVATE_DATA");
    assert.throws(()=>f.run(),/unapproved private\/runtime-data path/);
    assert.equal(existsSync(f.output),false);
  }
});
test("W16 removing or changing required compiled VMC root data cannot produce a candidate",t=>{
  for(const missing of [true,false]){
    const f=vmcRuntimeFixture(t),path=join(f.root,f.modulePath,"data/root-store.json");
    if(missing)rmSync(path);else writeFileSync(path,"{}");
    assert.throws(()=>f.run(),/compiled data is missing or differs/);
    assert.equal(existsSync(f.output),false);
  }
});



const syntheticIntakeRecovery = (candidate, now = Date.now()) => ({
  version: 1, purpose: "SUPPORT_CLIENT_INTAKE_SCHEMA_RECOVERY", schema: "support_client_intake",
  store: "SUPPORT_SESSION_DB", reviewed: true, candidate: { ...candidate },
  prior: { sourceRevision: "b".repeat(40), buildId: 1233 }, beforeVersion: 1, afterVersion: 2,
  candidateReopenVerified: true, priorSourceReopenCompatible: false, priorRefusalPreservesState: true,
  automaticDatabaseRestore: false, automaticPriorRestart: false, reviewedBy: "synthetic-install-test",
  reviewedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(),
  rehearsalEvidenceSha256: "e".repeat(64),
  recoveryArtifact: { ...candidate, supportedSchemaVersions: [2], reopenVerified: true, testEvidenceSha256: "f".repeat(64) },
});
async function withSyntheticInstallerPreflight(probe, action) {
  const originalExec = childProcess.execFileSync, originalUid = Object.getOwnPropertyDescriptor(process, "getuid");
  childProcess.execFileSync = (command, args, options) => command === "systemctl"
    ? probe(args, options) : originalExec(command, args, options);
  Object.defineProperty(process, "getuid", { ...originalUid, value: () => 0 });
  syncBuiltinESMExports();
  try { return await action(); }
  finally {
    childProcess.execFileSync = originalExec;
    Object.defineProperty(process, "getuid", originalUid);
    syncBuiltinESMExports();
  }
}

test("production external-time installation plan never receives ledger access or writer service rights", async t => {
  const f=fixture(t), artifact=f.run(), base=dirname(f.output), state=join(base,"production-state"),
    evidence=join(base,"production-evidence"), environmentFile=join(base,"production.env"), configurationPath=join(base,"production.json");
  mkdirSync(state,{mode:0o700});mkdirSync(evidence,{mode:0o700});
  const environmentBytes="ERPNEXT_SUPPORT_URL=https://erp.abit.ai\nSUPPORT_INTERNAL_CREATE_ENABLED=0\nSUPPORT_ASSIGNMENT_WRITES_ENABLED=0\n";
  writeFileSync(environmentFile,environmentBytes,{mode:0o600});
  const currentUid=process.getuid(), serviceUser=currentUid===0?"nobody":userInfo().username;
  const serviceUid=Number(execFileSync("id",["-u",serviceUser],{encoding:"utf8"}).trim());
  // A delegated non-root process may use a different group than its directory account's primary group.
  const groupIdentity=currentUid===0?[serviceUser]:[];
  const serviceGroup=execFileSync("id",["-gn",...groupIdentity],{encoding:"utf8"}).trim();
  const serviceGid=Number(execFileSync("id",["-g",...groupIdentity],{encoding:"utf8"}).trim());
  const nodeExecutable=realpathSync(process.execPath), sourceRevision=artifact.sourceCommit,
    artifactDigest=artifact.contentDigest, expiresAt="2099-01-01T00:00:00Z";
  const value={version:1,environment:"PRODUCTION",applicationId:"ai.abit.supportportal",reviewed:true,
    releaseId:"synthetic-coexistence",runtimeId:"synthetic-coexistence-runtime",sourceRevision,artifactDigest,
    host:{platform:"linux",hostname:hostname(),serviceName:"abit-support-backend-external-fixture.service"},
    publicOrigin:"https://support.abit.ai",bindHost:"127.0.0.1",port:18190,expiresAt,stateRoot:state,
    nativeScope:{erpSite:"https://erp.abit.ai",allowedOperations:["INTERNAL_TASK_CREATE"]},
    configurationReferences:{environmentFile},
    timerIntegration:{version:1,environment:"PRODUCTION",applicationId:"ai.abit.supportportal",
      mode:"EXTERNAL_DEVPULSE_EXISTING",runtimeId:"synthetic-coexistence-runtime",sourceRevision,
      erpSite:"https://erp.abit.ai",origin:"https://devpulse.abit.ai",access:"LINK_ONLY",reviewed:true,
      reviewId:"synthetic-only",reviewedBy:"synthetic-test",evidenceSha256:"a".repeat(64),expiresAt},
    deployment:{serviceUser,serviceGroup,nodeExecutable,nodeSha256:hash(readFileSync(nodeExecutable)),
      environmentSha256:hash(environmentBytes),allowNewService:true,enableOnBoot:false,
      expectedCurrentUnitSha256:null,evidenceDirectory:evidence,
      bridge:{reviewed:true,currentRoutingEvidenceSha256:"b".repeat(64),publicOrigin:"https://support.abit.ai",
        upstream:"http://127.0.0.1:18190",frontendArtifactDigest:artifactDigest,apiPathPrefix:"/api/",
        forwardedHost:"support.abit.ai",forwardedProto:"https",applicationMode:"OWNER_MANAGED_EXISTING_ROUTE",
        clientBaselineAccepted:true},
      rollback:{evidenceSha256:"c".repeat(64),restoreBusinessData:false,nativeReconciliationRequired:true,
        action:"REMOVE_NEW_UNIT_STOPPED",
        clientIntakeSchemaCompatibility:syntheticIntakeRecovery({sourceRevision,buildId:artifact.buildId,artifactDigest})}}};
  writeFileSync(configurationPath,JSON.stringify(value),{mode:0o600});
  if(currentUid===0)for(const path of[state,environmentFile,configurationPath])chownSync(path,serviceUid,serviceGid);
  const plan=planSupportBackendInstall({releaseRoot:f.output,configurationPath});
  assert.equal(plan.timerMode,"EXTERNAL_DEVPULSE_EXISTING");
  assert.equal(plan.ownsTimerWriter,false);
  assert.equal(plan.approvalReady,false);
  assert.equal(plan.clientIntakeSchemaRecovery.requiredSchemaVersion,2);
  assert.equal(plan.clientIntakeSchemaRecovery.priorRestartAllowed,false);
  assert.equal(plan.service.split("\n").find(line=>line.startsWith("ReadWritePaths=")),"ReadWritePaths=\""+state+"\"");
  assert.doesNotMatch(plan.service,/timelog|devpulse-watchdog|ledgerRoot/);
  // The actual native parser, without loading/starting/installing any unit. A
  // negative control reproduces the failed real deployment missed by mocks.
  const unitPath=join(base,value.host.serviceName);
  const verifyUnit=()=>{
    const native=spawnSync("systemd-analyze",["verify","--man=no",unitPath],{
      encoding:"utf8",timeout:15000,stdio:["ignore","pipe","pipe"]});
    const diagnostics=String(native.stdout||"")+String(native.stderr||"");
    // Invalid EnvironmentFile can be ignored with exit status 0. Treat native
    // parser diagnostics as failures as well as a nonzero process status.
    if(native.error||native.status!==0||/not absolute|failed to parse|ignoring|unknown key|bad unit file setting/i.test(diagnostics))
      throw Object.assign(new Error("Native service definition rejected or ignored a setting"),{
        stderr:diagnostics,status:native.status,cause:native.error});
    return native;
  };
  await t.test("generated production service passes native systemd parsing",()=>{
    writeFileSync(unitPath,plan.service,{mode:0o600});
    assert.doesNotThrow(verifyUnit);
  });
  await t.test("native systemd parser rejects the former quoted scalar WorkingDirectory",()=>{
    const broken=plan.service.replace(/^WorkingDirectory=.*$/m,'WorkingDirectory="'+f.output+'"');
    writeFileSync(unitPath,broken,{mode:0o600});
    assert.throws(verifyUnit,error=>
      /WorkingDirectory=.*path is not absolute|WorkingDirectory=.*not absolute|path is not absolute/.test(String(error.stderr)));
  });
  await t.test("native systemd parser rejects ignored quoted scalar EnvironmentFile even with exit zero",()=>{
    const broken=plan.service.replace(/^EnvironmentFile=.*$/m,'EnvironmentFile="'+environmentFile+'"');
    writeFileSync(unitPath,broken,{mode:0o600});
    assert.throws(verifyUnit,error=>/not absolute|ignoring/i.test(String(error.stderr)));
  });

  await t.test("schema recovery requires exact reviewed candidate evidence before a plan is usable", () => {
    const accepted = value.deployment.rollback.clientIntakeSchemaCompatibility;
    for (const change of [
      () => { delete value.deployment.rollback.clientIntakeSchemaCompatibility; },
      () => { value.deployment.rollback.clientIntakeSchemaCompatibility = { ...accepted, afterVersion: 1 }; },
      () => { value.deployment.rollback.clientIntakeSchemaCompatibility = { ...accepted, candidate: { ...accepted.candidate, artifactDigest: "a".repeat(64) } }; },
    ]) {
      change(); writeFileSync(configurationPath, JSON.stringify(value), { mode: 0o600 });
      assert.throws(() => planSupportBackendInstall({ releaseRoot: f.output, configurationPath }),
        { code: "CLIENT_INTAKE_SCHEMA_RECOVERY_REVIEW_REQUIRED" });
    }
    value.deployment.rollback.clientIntakeSchemaCompatibility = accepted;
    value.approval = { releaseId: value.releaseId, sourceRevision, artifactDigest, hostname: hostname(),
      publicOrigin: value.publicOrigin, approvedBy: "synthetic-install-test", approvedAt: new Date().toISOString(),
      rollbackVerified: true, acceptanceEvidenceSha256: "d".repeat(64), rollbackEvidenceSha256: "c".repeat(64) };
    writeFileSync(configurationPath, JSON.stringify(value), { mode: 0o600 });
  });
  const approvedPlan = planSupportBackendInstall({ releaseRoot: f.output, configurationPath });
  const lockPath = join(evidence, ".support-install-" + approvedPlan.serviceName + ".lock");
  const apply = () => applySupportBackendInstall(approvedPlan, { approvedReleaseId: approvedPlan.releaseId });
  for (const code of ["ETIMEDOUT", "EIO"]) await t.test("read-only installer preflight " + code + " preserves a receipt and permits a clean retry", async () => {
    let calls = 0;
    await withSyntheticInstallerPreflight((args, options) => {
      calls++;
      assert.deepEqual(args, ["show", "--property=UnitFileState", "--value", approvedPlan.serviceName]);
      assert.equal(options.timeout, 3000);
      throw Object.assign(new Error("Synthetic read-only preflight failure"), { code });
    }, async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        let failure;
        await assert.rejects(apply(), error => { failure = error; return error.code === code; });
        assert.equal(existsSync(lockPath), false);
        const receipt = JSON.parse(readFileSync(failure.receiptPath, "utf8"));
        assert.equal(receipt.stage, "PREFLIGHT_FAILED");
        assert.equal(receipt.previousUnitEnabled, null);
        assert.equal(receipt.productionVerified, false);
        assert.equal(receipt.nativeReconciliationRequired, false);
        assert.equal(receipt.clientIntakeSchemaRecovery.requiredSchemaVersion, 2);
        assert.equal(receipt.clientIntakeSchemaRecovery.priorRestartAllowed, false);
        assert.equal(receipt.errorCode, code);
      }
    });
    assert.equal(calls, 2);
  });
  await t.test("installer cleanup cannot remove a replacement lock owned by another nonce", async () => {
    const replacement = '{"nonce":"synthetic-other-owner"}';
    await withSyntheticInstallerPreflight(() => {
      writeFileSync(lockPath, replacement, { mode: 0o600 });
      throw Object.assign(new Error("Synthetic preflight interruption"), { code: "EIO" });
    }, async () => { await assert.rejects(apply(), { code: "EIO" }); });
    assert.equal(readFileSync(lockPath, "utf8"), replacement);
    rmSync(lockPath);
  });
  await t.test("an existing installer lock refuses activation without service access or an extra receipt", async () => {
    const existing = '{"nonce":"synthetic-existing-owner"}', before = readdirSync(evidence).sort();
    writeFileSync(lockPath, existing, { mode: 0o600, flag: "wx" });
    await withSyntheticInstallerPreflight(() => assert.fail("occupied lock must not reach systemctl"), async () => {
      await assert.rejects(apply(), { code: "EEXIST" });
    });
    assert.equal(readFileSync(lockPath, "utf8"), existing);
    rmSync(lockPath);
    assert.deepEqual(readdirSync(evidence).sort(), before);
  });
  await t.test("schema recovery review is rechecked at activation before lock creation or service access", async () => {
    const before = readdirSync(evidence).sort(), realNow = Date.now;
    await withSyntheticInstallerPreflight(() => assert.fail("expired schema review must not reach systemctl"), async () => {
      Date.now = () => realNow() + 2 * 3600000;
      try { await assert.rejects(apply(), { code: "CLIENT_INTAKE_SCHEMA_RECOVERY_REVIEW_REQUIRED" }); }
      finally { Date.now = realNow; }
    });
    assert.equal(existsSync(lockPath), false);
    assert.deepEqual(readdirSync(evidence).sort(), before);
  });

  value.deployment.ledgerRoot="/must-not-access/legacy-ledger";
  writeFileSync(configurationPath,JSON.stringify(value),{mode:0o600});
  assert.throws(()=>planSupportBackendInstall({releaseRoot:f.output,configurationPath}),/cannot own or read/);
});
