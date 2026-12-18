import { readFileSync, writeFileSync, readdirSync, statSync, mkdtempSync, rmSync, mkdirSync, existsSync, lstatSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve, basename } from "node:path";
import { tmpdir } from "node:os";
import { assertInternalDistributionCi, validateInternalDistribution, SUPPORT_APPLICATION_ID, SUPPORT_ORIGIN } from "./internal-distribution.mjs";
const hash = value => createHash("sha256").update(value).digest("hex");
const values = {};
for (let i=2;i<process.argv.length;i+=2) {
  if (!["--platform","--artifacts","--package-root","--output"].includes(process.argv[i]) ||
      !process.argv[i+1] || values[process.argv[i]]) throw new Error("Exact desktop verification paths required.");
  values[process.argv[i]]=process.argv[i+1];
}
const platform=values["--platform"];
if (!["windows","macos"].includes(platform)) throw new Error("Windows or macOS desktop verification required.");
assertInternalDistributionCi();
const desktop=resolve(values["--package-root"]), directory=resolve(values["--artifacts"]);
const configuration=JSON.parse(readFileSync(new URL("../configuration.production.json",import.meta.url)));
const review=validateInternalDistribution(JSON.parse(readFileSync(new URL("../internal-distribution.json",import.meta.url))),configuration);
const require=createRequire(join(desktop,"package.json")), asar=require("@electron/asar");
const packages=readdirSync(directory).filter(name=>platform==="windows"?name.endsWith(".exe"):name.endsWith(".zip"));
if (packages.length !== (platform==="windows"?1:2)) throw new Error("Exact reviewed native package count differs.");
const temporary=mkdtempSync(join(process.env.AGENT_TEMPDIRECTORY || tmpdir(),"support-package-verification-"));
const records=[];
const preparedLockBytes=readFileSync(join(desktop,"package-lock.json"));
const committedLockBytes=execFileSync("git",["show",process.env.BUILD_SOURCEVERSION+":platforms/support-dev/desktop/package-lock.json"],{maxBuffer:2*1024*1024});
const preparedLock=JSON.parse(preparedLockBytes),committedLock=JSON.parse(committedLockBytes);
const normalized=structuredClone(preparedLock);
normalized.name=committedLock.name;normalized.version=committedLock.version;
normalized.packages[""].name=committedLock.packages[""].name;
normalized.packages[""].version=committedLock.packages[""].version;
if(JSON.stringify(normalized)!==JSON.stringify(committedLock))throw new Error("Native dependency tree changed beyond exact package identity.");
const dependencyLock={committedSha256:hash(committedLockBytes),preparedSha256:hash(preparedLockBytes),dependencyTreeUnchanged:true,installation:"npm-ci"};
function walk(root) {
  const out=[];for(const entry of readdirSync(root,{withFileTypes:true})) {
    const path=join(root,entry.name);if(entry.isDirectory())out.push(...walk(path));else if(entry.isFile())out.push(path);
  } return out;
}
function verifyAsar(path) {
  const configBytes=asar.extractFile(path,"configuration.json");
  const config=JSON.parse(configBytes.toString("utf8"));
  validateInternalDistribution(review,config);
  const raw=asar.extractFile(path,"build-profile.cjs").toString("utf8");
  const match=/^"use strict";\s*module\.exports = Object\.freeze\((\{[\s\S]*\})\);\s*$/.exec(raw);
  if(!match)throw new Error("Packaged build profile has an unexpected shape.");
  const profile=JSON.parse(match[1]), metadata=JSON.parse(asar.extractFile(path,"package.json"));
  if(profile.environment!=="PRODUCTION"||profile.origin!==SUPPORT_ORIGIN||profile.applicationId!==SUPPORT_APPLICATION_ID||
      profile.configurationSha256!==hash(configBytes)||profile.reviewId!==review.reviewId||
      metadata.version!==review.version||metadata.supportPackageIdentity?.applicationId!==SUPPORT_APPLICATION_ID||
      metadata.supportPackageIdentity?.environment!=="PRODUCTION")throw new Error("Extracted package identity differs.");
  for(const name of ["main.cjs","runtime-policy.cjs"]) {
    if(hash(asar.extractFile(path,name))!==hash(readFileSync(join(desktop,name))))
      throw new Error("Packaged navigation guard differs from the exact build source.");
  }
  return {configurationSha256:hash(configBytes),profileSha256:hash(Buffer.from(raw)),asarSha256:hash(readFileSync(path)),
    applicationId:profile.applicationId,origin:profile.origin,version:metadata.version,sourceGuardMatches:true};
}
try {
  for(const name of packages.sort()) {
    if(!/^ABiT-Support-\d+[.]\d+[.]\d+-(?:x64|arm64)[.](?:exe|zip)$/.test(name))
      throw new Error("Production package filename differs.");
    const file=join(directory,name), destination=join(temporary,name.replace(/[.]/g,"-"));mkdirSync(destination);
    let asarFile,signature;
    if(platform==="windows") {
      // The full hosted-image 7-Zip supplies NSIS support; reduced 7za can decode only the outer PE container.
      const seven=join(process.env.ProgramFiles || "C:\\Program Files","7-Zip","7z.exe");
      if(!existsSync(seven)||!lstatSync(seven).isFile()||lstatSync(seven).isSymbolicLink()||realpathSync(seven)!==seven)
        throw new Error("The hosted Windows full 7-Zip executable is required.");
      const formats=execFileSync(seven,["i"],{encoding:"utf8",maxBuffer:1024*1024});
      if(!/\bNsis\b/i.test(formats))throw new Error("Full 7-Zip NSIS decoder is unavailable.");
      execFileSync(seven,["x","-tNsis","-y","-bd",file,"-o"+destination],{stdio:"pipe",maxBuffer:4*1024*1024});
      let archives=walk(destination).filter(path=>/app-64[.]7z$/i.test(path));
      if(archives.length!==1){
        console.error(JSON.stringify({nsisPayloadCount:archives.length,extractedBasenames:walk(destination).map(path=>basename(path)).slice(0,100)}));
        throw new Error("NSIS x64 application archive missing.");
      }
      const app=join(destination,"app");mkdirSync(app);
      execFileSync(seven,["x","-y","-bd",archives[0],"-o"+app,"resources/app.asar"],{stdio:"pipe",maxBuffer:4*1024*1024});
      const files=walk(app).filter(path=>path.endsWith("app.asar"));
      if(files.length!==1)throw new Error("Actual installer application archive is ambiguous.");
      asarFile=files[0];
      const powershell=join(process.env.ProgramFiles || "C:\\Program Files","PowerShell","7","pwsh.exe");
      if(!existsSync(powershell)||!lstatSync(powershell).isFile()||lstatSync(powershell).isSymbolicLink()||realpathSync(powershell)!==powershell)
        throw new Error("The hosted PowerShell 7 executable is required.");
      const result=execFileSync(powershell,["-NoProfile","-NonInteractive","-Command",
        "$ErrorActionPreference='Stop'; Import-Module Microsoft.PowerShell.Security -ErrorAction Stop; $s=Get-AuthenticodeSignature -LiteralPath $env:SUPPORT_VERIFY_FILE; [pscustomobject]@{status=[string]$s.Status;hasSigner=($null -ne $s.SignerCertificate)}|ConvertTo-Json -Compress"],
        {encoding:"utf8",env:{...process.env,SUPPORT_VERIFY_FILE:file},maxBuffer:65536});
      signature=JSON.parse(result.trim());
      if(signature.status!=="NotSigned"||signature.hasSigner)throw new Error("Expected explicitly unsigned internal Windows package.");
    } else {
      const names=execFileSync("unzip",["-Z1",file],{encoding:"utf8",maxBuffer:8*1024*1024}).split(/\r?\n/).filter(Boolean);
      if(names.some(path=>path.startsWith("/")||path.split("/").includes("..")))throw new Error("Unsafe ZIP entry.");
      execFileSync("unzip",["-q",file,"-d",destination],{stdio:"pipe",maxBuffer:65536});
      const apps=readdirSync(destination).filter(name=>name.endsWith(".app"));
      if(apps.length!==1)throw new Error("Actual macOS package app is ambiguous.");
      const app=join(destination,apps[0]);asarFile=join(app,"Contents","Resources","app.asar");
      const details=spawnSync("codesign",["-d","--verbose=4",app],{encoding:"utf8",maxBuffer:65536});
      const text=(details.stdout||"")+(details.stderr||"");
      if(/(?:^|\n)Authority=/.test(text)||/(?:^|\n)TeamIdentifier=(?!not set)[^\s]+/.test(text))
        throw new Error("Unexpected signing identity in unsigned internal macOS package.");
      const verify=spawnSync("codesign",["--verify","--deep","--strict",app],{encoding:"utf8",maxBuffer:65536});
      const verifyText=(verify.stdout||"")+(verify.stderr||"");
      const adhoc=details.status===0 && /Signature=adhoc/.test(text) && verify.status===0;
      const unsigned=details.status===1 && verify.status===1 && /code object is not signed at all/.test(text) &&
        /code object is not signed at all/.test(verifyText);
      if(details.error || verify.error || (!adhoc && !unsigned)) {
        console.error(JSON.stringify({fileName:name,codesignDetailsExit:details.status,codesignVerifyExit:verify.status,
          details:text.slice(-1800),verification:verifyText.slice(-1800),toolError:Boolean(details.error||verify.error)}));
        throw new Error("macOS signing state is invalid or unverified; no unsigned fallback.");
      }
      const plist=join(app,"Contents","Info.plist");
      const readPlist=key=>execFileSync("/usr/libexec/PlistBuddy",["-c","Print :"+key,plist],{encoding:"utf8",maxBuffer:65536}).trim();
      const bundleId=readPlist("CFBundleIdentifier"), version=readPlist("CFBundleShortVersionString"), executable=readPlist("CFBundleExecutable");
      if(bundleId!==SUPPORT_APPLICATION_ID || version!==review.version || !/^[^/\\]+$/.test(executable))
        throw new Error("Final macOS bundle identity differs.");
      const architecture=execFileSync("lipo",["-archs",join(app,"Contents","MacOS",executable)],{encoding:"utf8",maxBuffer:65536}).trim();
      if(architecture!==(name.includes("-arm64.")?"arm64":"x86_64"))throw new Error("Final macOS CPU architecture differs.");
      signature={status:adhoc?"ad-hoc-no-trusted-signer":"unsigned",hasSigner:false,
        codesignVerificationSucceeded:verify.status===0,notarized:false,bundleId,version,architecture};
    }
    const embedded=verifyAsar(asarFile), bytes=readFileSync(file);
    records.push({id:platform==="windows"?"windows-x64":name.includes("-arm64.")?"mac-arm64":"mac-x64",
      version:embedded.version,fileName:name,bytes:bytes.length,sha256:hash(bytes),packageKind:"release",
      buildId:Number(process.env.BUILD_BUILDID),sourceRevision:process.env.BUILD_SOURCEVERSION,
      configurationSha256:embedded.configurationSha256,signing:"unsigned-internal",notarized:false,
      embedded,signature});
  }
  const proof={schemaVersion:1,channel:"INTERNAL",platform,environment:"PRODUCTION",applicationId:SUPPORT_APPLICATION_ID,
    origin:SUPPORT_ORIGIN,reviewId:review.reviewId,reviewedBy:review.reviewedBy,
    definitionId:Number(process.env.SYSTEM_DEFINITIONID),buildId:Number(process.env.BUILD_BUILDID),
    sourceRevision:process.env.BUILD_SOURCEVERSION,entries:records,deviceAcceptance:"pending",productionDeployed:false,
    configurationExtractedFromFinalPackage:true,signingMaterialExported:false,dependencyLock};
  writeFileSync(resolve(values["--output"]),JSON.stringify(proof,null,2)+"\n");
  console.log(JSON.stringify({platform,packages:records.map(({id,sha256,signing})=>({id,sha256,signing})),verified:true}));
} finally { rmSync(temporary,{recursive:true,force:true}); }
