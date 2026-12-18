import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
const BRANCH="refs/heads/dev/support-v2-w01-20261201";
const hash=v=>createHash("sha256").update(v).digest("hex"),json=v=>JSON.stringify(v);
const fail=message=>{throw new Error(message);};
const PWA_STATIC=["manifest.webmanifest","sw.js","icon-192.png","icon-512.png","unconfigured.html"];
const PWA=["bootstrap.js","build-profile.json","configuration.json",...PWA_STATIC];
const CONFIGS=["platforms/support-dev/configuration.example.json","platforms/support-dev/desktop/configuration.json",
  "platforms/support-dev/android/app/src/main/assets/configuration.json","platforms/support-dev/ios/SupportPortalDev/configuration.json"];
const SOURCE=new Set([".js",".mjs",".cjs",".json",".md",".java",".swift",".gradle",".properties",".xml",".plist",".pbxproj",".xcscheme",".png",".webmanifest",".html"]);
const STATIC=new Set([".html",".js",".css",".json",".xml",".txt",".webmanifest",".png",".jpg",".jpeg",".gif",".svg",".ico",".webp",".avif",".ttf",".woff",".woff2",".eot",".php"]);
const forbidden=p=>p.split("/").some(x=>/^(?:\.git|\.env(?:\..*)?|node_modules|data|uploads|runtime|secrets?|credentials?|sessions?|logs?|backups?|private|auth)$/i.test(x))||
  /\.(?:sqlite(?:3)?(?:-(?:wal|shm))?|db|log|pem|key|p12|pfx|p7b|keystore|jks|bak|zip|tar|gz|map)$/i.test(p)||
  /(?:^|\/)(?:credentials|secrets?|tokens?|cookies|auth|session)[._-]/i.test(p);
// Existing versioned WordPress assets are public presentation files, not runtime uploads.
// Permit only these two exact legacy prefixes and reviewed passive file types, and bind
// every exception to its exact Git blob. All other private-path rules still apply.
const LEGACY_PUBLIC=["wp-content/uploads/","wp-content/cache/min/1/wp-content/uploads/"];
const LEGACY_STATIC=new Set([".css",".jpg",".png",".webp",".woff2"]);
const legacyPublic=p=>LEGACY_PUBLIC.some(prefix=>p.startsWith(prefix)&&LEGACY_STATIC.has(extname(p))&&
  !forbidden("legacy-public/"+p.slice(prefix.length)));
const preservedPublic=(path,origin,commit)=>path.startsWith("dist/")&&legacyPublic(path.slice(5))&&
  origin===`git-public:${commit}:public/${path.slice(5)}`;
const safe=p=>typeof p==="string"&&p&&!p.startsWith("/")&&!p.split("/").some(x=>x===".."||x==="."||!x)&&!/[\u0000-\u001f\u007f\\]/u.test(p);
export function validateCandidateCi(env,node=process.version){
  if(!["True","true"].includes(env.TF_BUILD)||env.SYSTEM_DEFINITIONID!=="194"||env.BUILD_SOURCEBRANCH!==BRANCH||
    env.BUILD_REASON!=="Manual"||!/^[a-f0-9]{40}$/.test(env.BUILD_SOURCEVERSION||"")||!/^\d+$/.test(env.BUILD_BUILDID||"")||!/^v24\./.test(node))
    fail("Candidate packaging requires Node24 and the exact manual Azure194 DEV branch/build identity.");
  return{sourceCommit:env.BUILD_SOURCEVERSION,sourceBranch:BRANCH,buildId:env.BUILD_BUILDID,definitionId:"194",nodeVersion:node};
}
function regular(path){
  const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)fail("Only independent regular artifact files are allowed.");
  if(s.size>32*1024*1024)fail("Artifact file exceeds the reviewed bound.");return readFileSync(path);
}
function directory(path){
  if(!isAbsolute(path||""))fail("Absolute artifact/source directories are required.");
  const real=realpathSync(path);if(real!==resolve(path)||!lstatSync(path).isDirectory()||lstatSync(path).isSymbolicLink())fail("Symbolic source or artifact directories are not allowed.");return real;
}
function walk(dir,prefix=""){
  const out=[];for(const e of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    const p=prefix?prefix+"/"+e.name:e.name;if(!safe(p)||e.isSymbolicLink())fail("An artifact path is unsafe or symbolic.");
    if(e.isDirectory())out.push(...walk(join(dir,e.name),p));else if(e.isFile())out.push(p);else fail("Unexpected artifact type.");
    if(out.length>10000)fail("Artifact count exceeds the reviewed bound.");
  }return out;
}
function disabled(bytes){
  const c=JSON.parse(bytes);if(c.schemaVersion!==1||c.environment!=="DEV"||c.reviewed!==false||c.origin!==""||
    c.applicationId!=="ai.abit.supportportal.dev"||!Array.isArray(c.externalOrigins)||c.externalOrigins.length||
    Object.keys(c).some(k=>!["schemaVersion","environment","reviewed","applicationId","origin","startPath","externalOrigins"].includes(k)))
    fail("Only the existing disabled non-secret Support DEV configuration may be packaged.");return c;
}
// The separately built PWA carries an exact disabled DEV profile. Keep its
// identity and every compiled/static hash bound at both seal and installed readback.
function verifyDisabledPwa(read){
  const profile=JSON.parse(read("build-profile.json")),expectedKeys=[
    "schemaVersion","environment","applicationId","origin","configurationSha256",
    "basePath","productName","reviewId","bootstrapSha256","assetsSha256"];
  if(!profile||typeof profile!=="object"||Array.isArray(profile)||
    json(Object.keys(profile).sort())!==json(expectedKeys.sort())||
    profile.schemaVersion!==1||profile.environment!=="DEV"||
    profile.applicationId!=="ai.abit.supportportal.dev"||profile.origin!==""||
    profile.configurationSha256!==""||profile.basePath!=="/support-dev/"||
    profile.productName!=="ABiT Support Portal DEV"||profile.reviewId!==null)
    fail("PWA build profile is not the exact disabled DEV identity.");
  if(profile.bootstrapSha256!==hash(read("bootstrap.js")))
    fail("PWA build profile bootstrap hash differs from compiled output.");
  const assets=profile.assetsSha256;
  if(!assets||typeof assets!=="object"||Array.isArray(assets)||
    json(Object.keys(assets).sort())!==json([...PWA_STATIC].sort())||
    PWA_STATIC.some(name=>assets[name]!==hash(read(name))))
    fail("PWA build profile static asset set or hash differs from output.");
  disabled(read("configuration.json"));
  const manifest=JSON.parse(read("manifest.webmanifest"));
  if(manifest.id!=="/support-dev"||manifest.start_url!=="/support-dev/unconfigured.html")
    fail("PWA manifest is not the disabled DEV package.");
}
const runtimeRoot=p=>safe(p)&&/^node_modules\/(?:@[^/]+\/)?[^/]+(?:\/node_modules\/(?:@[^/]+\/)?[^/]+)*$/.test(p)&&
  !p.split("/").some(part=>part.startsWith("."));
const runtimeRelative=p=>safe(p)&&!p.split("/").includes("node_modules")&&
  !p.split("/").some(part=>/^(?:\.git|\.env(?:\..*)?|\.npmrc)$/i.test(part))&&
  !/\.(?:sqlite(?:3)?(?:-(?:wal|shm))?|db|log|pem|key|p12|pfx|p7b|keystore|jks|bak|zip|tar|gz|map)$/i.test(p);
// Reviewed against the exact npm tarball integrity below. VMC loads
// lib/root-store.js -> data/root-store.json at runtime. Raw certificate inputs,
// its builder, examples and test keys are build/test assets, never runtime data.
// This omits those assets; it does not permit PEM, keys or databases in bundles.
const REVIEWED_RUNTIME_LAYOUTS=[Object.freeze({
  name:"@postalsys/vmc",version:"1.1.5",
  integrity:"sha512-WwleGWC51o/VWQFTId6xMiO9aqkIVCM7ODy6UWfzFoQ6UzXewsNrm3ANa4HbBcyYaTK6YPvp4Gt0U+1cXLTbzw==",
  omitDirectories:["test","examples","data/root-store"],omitFiles:["build-root-store.js"],
  requiredData:[{path:"data/root-store.json",sha256:"6e1af39926746a61fa62088a9c7390e7eb8687aefe37c2e0929b06407b2f46ed"}],
})];
const reviewedRuntimeLayout=dependency=>REVIEWED_RUNTIME_LAYOUTS.find(layout=>dependency&&
  layout.name===dependency.name&&layout.version===dependency.version&&layout.integrity===dependency.integrity);
const runtimeBuildAsset=(dependency,path)=>{
  const layout=reviewedRuntimeLayout(dependency);
  return Boolean(layout&&(layout.omitFiles.includes(path)||layout.omitDirectories.some(prefix=>
    path===prefix||path.startsWith(prefix+"/"))));
};
function verifyReviewedRuntimeData(directory,dependency){
  for(const item of reviewedRuntimeLayout(dependency)?.requiredData||[]){
    const path=join(directory,item.path);
    if(!existsSync(path)||hash(regular(path))!==item.sha256)
      fail("The reviewed runtime package compiled data is missing or differs from its pinned bytes.");
  }
}
function runtimeFile(path,origin,lockSha,packages){
  if(!lockSha||!Array.isArray(packages))return false;
  const pkg=packages.find(p=>origin==="npm-runtime:"+lockSha+":"+p.path&&path.startsWith(p.path+"/"));
  return Boolean(pkg&&runtimeRoot(pkg.path)&&runtimeRelative(path.slice(pkg.path.length+1))&&
    !runtimeBuildAsset(pkg,path.slice(pkg.path.length+1)));
}
function runtimeWalk(dir,dependency,prefix=""){
  const out=[];
  for(const e of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    if(e.name==="node_modules")continue;
    const p=prefix?prefix+"/"+e.name:e.name;
    if(e.isSymbolicLink())fail("Runtime dependency files must not contain symbolic links.");
    if(runtimeBuildAsset(dependency,p))continue;
    if(e.isDirectory())out.push(...runtimeWalk(join(dir,e.name),dependency,p));
    else if(e.isFile()){
      if(/\.(?:map|zip|tar|gz)$/i.test(p))continue;
      if(!runtimeRelative(p))fail("Runtime dependency contains an unapproved private/runtime-data path.");
      out.push(p);
    }else fail("Unexpected runtime dependency file type.");
    if(out.length>10000)fail("Runtime dependency file count exceeds its bound.");
  }
  return out;
}
function validateRuntimeClosure(pkg,lock,packages){
  if(JSON.stringify(lock.packages?.[""]?.dependencies||{})!==JSON.stringify(pkg.dependencies||{}))
    fail("Runtime dependency declarations differ from the exact lockfile.");
  const byPath=new Map();
  for(const value of packages){
    const entry=lock.packages?.[value.path];
    if(!runtimeRoot(value.path)||byPath.has(value.path)||!entry||entry.link===true||
      value.version!==entry.version||value.integrity!==entry.integrity||
      !/^sha(?:256|384|512)-[A-Za-z0-9+/=]+(?:\s+sha(?:256|384|512)-[A-Za-z0-9+/=]+)*$/.test(value.integrity||"")||
      typeof value.name!=="string"||!value.name||value.name.includes(".."))
      fail("Runtime package identity/integrity differs from the pinned lockfile.");
    byPath.set(value.path,value);
  }
  const selected=new Set();
  const find=(parent,name)=>{
    if(!/^(@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+$/.test(name))fail("Runtime dependency name is unsupported.");
    let current=parent;
    while(current){
      const candidate=current+"/node_modules/"+name;
      if(byPath.has(candidate))return candidate;
      const marker=current.lastIndexOf("/node_modules/");
      current=marker>=0?current.slice(0,marker):"";
    }
    return byPath.has("node_modules/"+name)?"node_modules/"+name:null;
  };
  const visit=path=>{
    if(selected.has(path))return;selected.add(path);
    const entry=lock.packages[path];
    const required=new Set(Object.keys(entry.dependencies||{}).filter(name=>!(name in (entry.optionalDependencies||{}))));
    for(const name of Object.keys(entry.peerDependencies||{}))
      if(entry.peerDependenciesMeta?.[name]?.optional!==true)required.add(name);
    for(const name of required){
      const next=find(path,name);if(!next)fail("The complete locked runtime dependency/peer closure is missing.");visit(next);
    }
    for(const name of new Set([...Object.keys(entry.optionalDependencies||{}),
      ...Object.keys(entry.peerDependencies||{}).filter(name=>entry.peerDependenciesMeta?.[name]?.optional===true)])){
      const next=find(path,name);if(next)visit(next);
    }
  };
  for(const[name,version]of Object.entries(pkg.dependencies||{})){
    if(!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/.test(version))
      fail("Direct production dependency versions must be exact reviewed pins.");
    const path=find("",name);
    if(!path||byPath.get(path).version!==version)fail("A direct production dependency is absent or differs from its exact pin.");
    visit(path);
  }
  if(selected.size!==byPath.size)fail("The runtime bundle includes packages outside the reviewed production closure.");
}
function collectRuntimePackages(root,pkg,lock){
  if(!Object.keys(pkg.dependencies||{}).length)return[];
  const paths=execFileSync("npm",["ls","--omit=dev","--all","--parseable"],
    {cwd:root,encoding:"utf8",maxBuffer:8*1024*1024}).trim().split(/\r?\n/).filter(Boolean);
  const packages=[];
  for(const path of [...new Set(paths)]){
    if(path===root)continue;
    const actual=directory(path),rel=relative(root,actual).split(sep).join("/");
    if(!runtimeRoot(rel))fail("A runtime dependency is outside the exact installed package tree.");
    const entry=lock.packages?.[rel],metadata=JSON.parse(regular(join(actual,"package.json")));
    if(!entry||entry.link===true||metadata.version!==entry.version)
      fail("Installed runtime package metadata differs from the committed lockfile.");
    packages.push({path:rel,name:metadata.name,version:metadata.version,integrity:entry.integrity});
  }
  packages.sort((a,b)=>a.path.localeCompare(b.path));
  if(packages.length>2000)fail("Runtime dependency closure exceeds its bound.");
  validateRuntimeClosure(pkg,lock,packages);return packages;
}
const git=(root,args)=>execFileSync("git",args,{cwd:root,encoding:"utf8",maxBuffer:8*1024*1024}).trim();
const readJson=path=>JSON.parse(regular(path).toString("utf8"));
export function packageSupportCandidate({root,output,pwaArtifact,validationManifest,environment=process.env}={}){
  const ci=validateCandidateCi(environment);root=directory(root);pwaArtifact=directory(pwaArtifact);
  if(!isAbsolute(output||"")||existsSync(output))fail("A new absolute candidate directory is required; existing artifacts are never overwritten.");
  output=join(directory(dirname(output)),basename(output));
  if(output===root||output.startsWith(root+sep)||output===pwaArtifact||output.startsWith(pwaArtifact+sep))fail("Output must be outside source and PWA artifacts.");
  if(git(root,["rev-parse","HEAD"])!==ci.sourceCommit)fail("Git HEAD does not match Azure source commit.");
  if(git(root,["diff","--name-only","HEAD","--","server","src","index.html","package.json","package-lock.json","scripts","platforms/support-dev"]))
    fail("Tracked candidate source changed after its Git commit.");
  const tracked=git(root,["ls-files","-z"]).split("\0").filter(Boolean),records=new Map();let total=0;
  let runtimePackages=[],runtimeDependencyLockSha256=null;
  const add=(path,bytes,origin)=>{
    if(!safe(path)||(forbidden(path)&&!preservedPublic(path,origin,ci.sourceCommit)&&
      !runtimeFile(path,origin,runtimeDependencyLockSha256,runtimePackages))||records.has(path))
      fail("Candidate path is private, unsafe or duplicated.");
    total+=bytes.length;if(total>512*1024*1024)fail("Candidate exceeds reviewed total size.");
    records.set(path,{bytes,origin,sha256:hash(bytes)});
  };
  for(const path of tracked.filter(p=>p.startsWith("server/")||p.startsWith("platforms/support-dev/")||
    ["package.json","package-lock.json","scripts/package-support-candidate.mjs","scripts/install-support-backend.mjs","scripts/support-v2-migration.mjs","docs/support-v2/W16-release-runbook.md","docs/support-v2/W16-release-evidence-template.json"].includes(p))){
    if(path==="platforms/support-dev/.gitignore")continue;
    if(!safe(path)||forbidden(path)||path.includes("/dist/")||path.includes("/build/")||(!SOURCE.has(extname(path)) && !(path.startsWith("server/vendor/support-pdf/") && extname(path) === ".ttf")))fail("Tracked runtime tree contains an unapproved or private path.");
    add(path,regular(join(root,path)),"git:"+ci.sourceCommit);
  }
  for(const required of["server/index.js","server/erp-support.js","server/vendor/devpulse/pdf-lib.cjs","platforms/support-dev/runtime-policy.cjs",
    "package.json","package-lock.json","scripts/package-support-candidate.mjs","scripts/install-support-backend.mjs","scripts/support-v2-migration.mjs","docs/support-v2/W16-release-runbook.md",...CONFIGS])if(!records.has(required))fail("Required tracked runtime component is missing.");
  for(const p of CONFIGS)disabled(records.get(p).bytes);
  const pkg=JSON.parse(records.get("package.json").bytes),lock=JSON.parse(records.get("package-lock.json").bytes);
  if(pkg.type!=="module"||pkg.scripts?.start!=="node server/index.js"||lock.lockfileVersion!==3||lock.name!==pkg.name||
    lock.version!==pkg.version||!lock.packages?.[""]||json(lock.packages[""].devDependencies||{})!==json(pkg.devDependencies||{})||
    Object.keys(pkg.optionalDependencies||{}).length||pkg.workspaces)
    fail("Candidate needs the exact root lock and reviewed production dependency declarations.");
  runtimePackages=collectRuntimePackages(root,pkg,lock);
  if(runtimePackages.length){
    runtimeDependencyLockSha256=hash(records.get("package-lock.json").bytes);
    for(const dependency of runtimePackages){
      const packageDirectory=directory(join(root,dependency.path));
      verifyReviewedRuntimeData(packageDirectory,dependency);
      for(const name of runtimeWalk(packageDirectory,dependency))
        add(dependency.path+"/"+name,regular(join(packageDirectory,name)),
          "npm-runtime:"+runtimeDependencyLockSha256+":"+dependency.path);
    }
  }
  const dist=directory(join(root,"dist"));
  for(const p of walk(dist)){
    const retained=legacyPublic(p);
    if((forbidden(p)&&!retained)||(!STATIC.has(extname(p))&&p!==".htaccess"))fail("Built frontend contains private or unapproved artifact.");
    const bytes=regular(join(dist,p));
    if(retained){
      if(!tracked.includes("public/"+p))fail("Legacy public artifact is not an exact tracked source file.");
      const original=execFileSync("git",["show",ci.sourceCommit+":public/"+p],{cwd:root,maxBuffer:32*1024*1024});
      if(hash(bytes)!==hash(original))fail("Legacy public artifact differs from its exact tracked source.");
      add("dist/"+p,bytes,`git-public:${ci.sourceCommit}:public/${p}`);
    }else add("dist/"+p,bytes,"azure-frontend:"+ci.buildId);
  }
  if(!records.has("dist/index.html"))fail("Built frontend entry point is missing.");
  const html=records.get("dist/index.html").bytes.toString("utf8");
  const refs=[...html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+\.(?:js|css))["']/g)].map(m=>"dist"+m[1]);
  if(!refs.some(p=>p.endsWith(".js"))||!refs.some(p=>p.endsWith(".css"))||refs.some(p=>!records.has(p)))fail("Frontend HTML and JavaScript/CSS do not match.");
  const validation=readJson(validationManifest);
  if(validation.sourceCommit!==ci.sourceCommit||validation.sourceBranch!==ci.sourceBranch||String(validation.buildId)!==ci.buildId||
    String(validation.definitionId)!=="194"||validation.environment!=="isolated-dev-validation"||validation.productionDeployed!==false||
    !Array.isArray(validation.candidateAssets))fail("Full validation manifest is not from this exact candidate build.");
  const actual=[...records.keys()].filter(p=>/^dist\/assets\/.*\.(?:js|css)$/.test(p)).sort();
  if(json(actual)!==json(validation.candidateAssets.map(r=>r.path).sort()))fail("Complete frontend asset set differs from validation.");
  for(const r of validation.candidateAssets){const f=records.get(r.path);if(!f||f.sha256!==r.sha256||f.bytes.length!==r.bytes)fail("Frontend hash differs from validated output.");}
  if(json(walk(pwaArtifact).sort())!==json([...PWA,"build-evidence.json"].sort()))fail("PWA artifact contains unexpected or missing file.");
  const proof=readJson(join(pwaArtifact,"build-evidence.json"));
  if(proof.platform!=="pwa"||proof.sourceCommit!==ci.sourceCommit||proof.sourceBranch!==ci.sourceBranch||String(proof.buildId)!==ci.buildId||
    String(proof.definitionId)!=="194"||proof.runtimeConfiguration?.reviewed!==false||proof.runtimeConfiguration?.origin!==""||
    !Array.isArray(proof.artifacts)||json(proof.artifacts.map(r=>r.path).sort())!==json([...PWA].sort()))fail("PWA evidence is not the same disabled source/build.");
  for(const r of proof.artifacts){if(!PWA.includes(r.path))fail("Unexpected PWA evidence path.");
    const bytes=regular(join(pwaArtifact,r.path));if(bytes.length!==r.bytes||hash(bytes)!==r.sha256)fail("PWA hash differs from evidence.");
    if(r.path==="configuration.json")disabled(bytes);add("platforms/support-dev/pwa/dist/"+r.path,bytes,"azure-pwa:"+ci.buildId);}
  verifyDisabledPwa(name=>records.get("platforms/support-dev/pwa/dist/"+name).bytes);
  add("evidence/frontend-validation.json",regular(validationManifest),"azure-validation:"+ci.buildId);
  add("evidence/pwa-build-evidence.json",regular(join(pwaArtifact,"build-evidence.json")),"azure-pwa:"+ci.buildId);
  add("CANDIDATE-README.md",Buffer.from("# Support DEV candidate\n\nThis is a sealed candidate artifact, not deployment or acceptance.\n\n"+
    "Runtime Node24; entrypoint: node server/index.js. Only the exact locked production dependency closure is included; no development dependencies, secrets or runtime data are included.\n"+
    "Before startup, the authorized owner must configure external private SQLITE_PATH and SUPPORT_SESSION_DB, ERP references and reviewed DEV contracts from docs/support-v2/W16-release-runbook.md.\n"+
    "Startup opens candidate stores; do not use an unverified/live database as a discovery probe. Platform configurations remain disabled.\n"+
    "Verify SHA256SUMS and exact build/commit before installation. State belongs outside this release directory.\n"+
    "Production backend planning uses scripts/install-support-backend.mjs plan with a separately approved exact runtime configuration. The installer includes the backend and never treats the frontend-only IIS ZIP as a server release.\n"+
    "Existing frontend/API routing remains owner-managed and must match the reviewed production bridge; private configuration and data stay external.\n"+
    "No production activation, recipient message, signing or device acceptance is authorized by this artifact.\n"),"generated-note");
  const files=[...records].sort(([a],[b])=>a.localeCompare(b)).map(([path,r])=>({path,bytes:r.bytes.length,sha256:r.sha256,origin:r.origin}));
  const manifest={schemaVersion:1,kind:"support-dev-candidate",environment:"DEV",...ci,contentDigest:hash(json(files)),files,
    entrypoint:"server/index.js",runtime:"Node24",
    runtimeDependencies:runtimePackages.length?"Exact lockfile production dependency closure and pinned bundled vendor":"Node built-ins and pinned bundled vendor only",
    runtimePackages,runtimeDependencyLockSha256,
    externalConfigurationRequired:true,platformRuntimeDisabled:true,productionDeployed:false,productionApproved:false,
    installedWorkflowAcceptance:"pending",nativeIntegrationAcceptance:"pending",deviceAcceptance:"pending"};
  mkdirSync(output,{mode:0o755});
  for(const[path,r]of records){const dest=join(output,path);mkdirSync(dirname(dest),{recursive:true,mode:0o755});writeFileSync(dest,r.bytes,{flag:"wx",mode:0o444});}
  const bytes=Buffer.from(JSON.stringify(manifest,null,2)+"\n");
  writeFileSync(join(output,"support-candidate-manifest.json"),bytes,{flag:"wx",mode:0o444});
  const sums=[...files.map(r=>r.sha256+"  "+r.path),hash(bytes)+"  support-candidate-manifest.json"].join("\n")+"\n";
  writeFileSync(join(output,"SHA256SUMS"),sums,{flag:"wx",mode:0o444});verifySupportCandidate(output);
  return{directory:output,sourceCommit:ci.sourceCommit,buildId:ci.buildId,fileCount:files.length,contentDigest:manifest.contentDigest,
    manifestSha256:hash(bytes),productionDeployed:false};
}
export function verifySupportCandidate(path){
  path=directory(path);const m=readJson(join(path,"support-candidate-manifest.json"));
  if(m.kind!=="support-dev-candidate"||m.schemaVersion!==1||m.environment!=="DEV"||m.productionDeployed!==false||
    m.productionApproved!==false||m.platformRuntimeDisabled!==true||!Array.isArray(m.files)||m.contentDigest!==hash(json(m.files)))fail("Candidate manifest is invalid.");
  const runtimePackages=m.runtimePackages||[];
  const lockBytes=regular(join(path,"package-lock.json")),runtimeLock=JSON.parse(lockBytes),
    runtimePackage=readJson(join(path,"package.json"));
  if(!Array.isArray(runtimePackages)||runtimePackages.length>2000||
    runtimePackages.length&&m.runtimeDependencyLockSha256!==hash(lockBytes)||
    !runtimePackages.length&&m.runtimeDependencyLockSha256!=null)
    fail("Runtime dependency manifest is invalid.");
  validateRuntimeClosure(runtimePackage,runtimeLock,runtimePackages);
  const names=[...m.files.map(r=>r.path),"support-candidate-manifest.json","SHA256SUMS"].sort();
  if(new Set(names).size!==names.length||json(walk(path).sort())!==json(names))fail("Candidate contains unexpected or missing files.");
  for(const r of m.files){if(!safe(r.path)||(forbidden(r.path)&&!preservedPublic(r.path,r.origin,m.sourceCommit)&&
      !runtimeFile(r.path,r.origin,m.runtimeDependencyLockSha256,runtimePackages)))
      fail("Manifest path is private or unsafe.");const bytes=regular(join(path,r.path));
    if(bytes.length!==r.bytes||hash(bytes)!==r.sha256)fail("Candidate content hash mismatch.");}
  const pwaPrefix="platforms/support-dev/pwa/dist/";
  if(json(m.files.filter(row=>row.path.startsWith(pwaPrefix)).map(row=>row.path.slice(pwaPrefix.length)).sort())!==
    json([...PWA].sort()))fail("Candidate PWA contains unexpected or missing files.");
  verifyDisabledPwa(name=>regular(join(path,pwaPrefix+name)));
  for(const dependency of runtimePackages){
    verifyReviewedRuntimeData(join(path,dependency.path),dependency);
    const metadata=readJson(join(path,dependency.path,"package.json"));
    if(metadata.name!==dependency.name||metadata.version!==dependency.version||
      !m.files.some(file=>file.path===dependency.path+"/package.json"&&
        file.origin==="npm-runtime:"+m.runtimeDependencyLockSha256+":"+dependency.path))
      fail("Bundled runtime dependency identity is missing or differs from its lock.");
  }
  const bytes=regular(join(path,"support-candidate-manifest.json"));
  const sums=[...m.files.map(r=>r.sha256+"  "+r.path),hash(bytes)+"  support-candidate-manifest.json"].join("\n")+"\n";
  if(regular(join(path,"SHA256SUMS")).toString("utf8")!==sums)fail("Candidate checksum list differs from manifest.");
  return{verified:true,sourceCommit:m.sourceCommit,buildId:m.buildId,contentDigest:m.contentDigest,fileCount:m.files.length};
}
function cli(){
  const args=process.argv.slice(2);if(args[0]==="verify"&&args.length===2){console.log(JSON.stringify(verifySupportCandidate(resolve(args[1]))));return;}
  const v={};for(let i=0;i<args.length;i+=2){if(!["--root","--output","--pwa","--validation"].includes(args[i])||!args[i+1]||v[args[i]])
    fail("Use --root SOURCE --output NEW_DIRECTORY --pwa SAME_BUILD_PWA --validation FULL_VALIDATION_MANIFEST.");v[args[i]]=args[i+1];}
  console.log(JSON.stringify(packageSupportCandidate({root:v["--root"],output:v["--output"],pwaArtifact:v["--pwa"],validationManifest:v["--validation"]})));
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)cli();
