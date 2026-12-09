import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import { assertInternalDistributionCi, validateInternalDistribution, SUPPORT_APPLICATION_ID, SUPPORT_ORIGIN } from "./internal-distribution.mjs";
const hash=value=>createHash("sha256").update(value).digest("hex");
const args={};
for(let i=2;i<process.argv.length;i+=2) {
  if(!["--artifacts","--output","--build-tools"].includes(process.argv[i]) || !process.argv[i+1] || args[process.argv[i]])
    throw new Error("Exact Android verification paths required.");
  args[process.argv[i]]=process.argv[i+1];
}
assertInternalDistributionCi(process.env,"android");
const configuration=JSON.parse(readFileSync(new URL("../configuration.production.json",import.meta.url)));
const review=validateInternalDistribution(JSON.parse(readFileSync(new URL("../internal-distribution.json",import.meta.url))),configuration);
const signer=JSON.parse(readFileSync(new URL("../android/signing-public.json",import.meta.url)));
if(signer.schemaVersion!==1 || signer.applicationId!==SUPPORT_APPLICATION_ID || signer.alias!=="abit-support-release" ||
   !/^[a-f0-9]{64}$/.test(signer.signerSha256||"") || signer.stableIdentity!==true || signer.newSupportIdentity!==true ||
   signer.approvedSecretTransfer!==true || signer.privateMaterialPublished!==false || signer.authorizedDefinitionId!==194)
  throw new Error("Exact stable Support public signing identity required.");
const directory=resolve(args["--artifacts"]), tools=resolve(args["--build-tools"]);
const files=readdirSync(directory).filter(name=>name.endsWith(".apk"));
const expectedName="ABiT-Support-"+review.version+"-android.apk";
if(files.length!==1 || files[0]!==expectedName) throw new Error("Exactly one reviewed release APK required.");
const apk=join(directory,files[0]);if(!statSync(apk).isFile())throw new Error("Actual regular APK required.");
const verification=execFileSync(join(tools,"apksigner"),["verify","--verbose","--print-certs",apk],{encoding:"utf8",maxBuffer:1024*1024});
const certs=[...verification.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9]+)$/gm)];
if(certs.length!==1 || certs[0][1].toLowerCase()!==signer.signerSha256 ||
   !/^Verified using v2 scheme \(APK Signature Scheme v2\): true$/m.test(verification))
  throw new Error("Actual APK signature or stable certificate differs.");
const badging=execFileSync(join(tools,"aapt"),["dump","badging",apk],{encoding:"utf8",maxBuffer:2*1024*1024});
const packageLine=/^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'/m.exec(badging);
if(!packageLine || packageLine[1]!==SUPPORT_APPLICATION_ID || packageLine[2]!==String(review.androidVersionCode) ||
   packageLine[3]!==review.version || /^application-debuggable(?:\s|$)/m.test(badging))
  throw new Error("Final APK manifest is not the exact non-debuggable production application.");
const list=execFileSync("unzip",["-Z1",apk],{encoding:"utf8",maxBuffer:2*1024*1024}).split(/\r?\n/).filter(Boolean);
if(list.some(name=>name.startsWith("/")||name.split("/").includes("..")) ||
   list.filter(name=>name==="assets/configuration.json").length!==1)
  throw new Error("APK configuration entry is missing or ambiguous.");
const configBytes=execFileSync("unzip",["-p",apk,"assets/configuration.json"],{maxBuffer:32768});
const embedded=JSON.parse(configBytes.toString("utf8"));validateInternalDistribution(review,embedded);
const profile=JSON.parse(readFileSync(new URL("../android/support-build-profile.json",import.meta.url)));
const preparedBytes=readFileSync(new URL("../android/app/src/main/assets/configuration.json",import.meta.url));
if(profile.environment!=="PRODUCTION" || profile.applicationId!==SUPPORT_APPLICATION_ID || profile.origin!==SUPPORT_ORIGIN ||
   profile.configurationSha256!==hash(configBytes) || hash(preparedBytes)!==hash(configBytes) ||
   profile.version!==review.version || profile.versionCode!==review.androidVersionCode)
  throw new Error("Actual packaged Android configuration differs from the compiled preparation.");
const dexNames=list.filter(name=>/^classes\d*\.dex$/.test(name));
if(!dexNames.length)throw new Error("Compiled Android classes required.");
const dex=Buffer.concat(dexNames.map(name=>execFileSync("unzip",["-p",apk,name],{maxBuffer:32*1024*1024})));
for(const value of [SUPPORT_ORIGIN,profile.configurationSha256,"PRODUCTION"])
  if(!dex.includes(Buffer.from(value)))throw new Error("Compiled APK destination guard differs.");
const bytes=readFileSync(apk);
const entry={id:"android",version:review.version,fileName:files[0],bytes:bytes.length,sha256:hash(bytes),
  packageKind:"release",buildId:Number(process.env.BUILD_BUILDID),sourceRevision:process.env.BUILD_SOURCEVERSION,
  configurationSha256:hash(configBytes),signing:"signed",notarized:false,signerSha256:signer.signerSha256,
  manifest:{applicationId:packageLine[1],versionCode:Number(packageLine[2]),version:packageLine[3],debuggable:false}};
const proof={schemaVersion:1,channel:"INTERNAL",platform:"android",environment:"PRODUCTION",
  applicationId:SUPPORT_APPLICATION_ID,origin:SUPPORT_ORIGIN,reviewId:review.reviewId,reviewedBy:review.reviewedBy,
  definitionId:194,buildId:Number(process.env.BUILD_BUILDID),sourceRevision:process.env.BUILD_SOURCEVERSION,
  entries:[entry],deviceAcceptance:"pending",productionDeployed:false,configurationExtractedFromFinalPackage:true,
  signatureVerified:true,signatureSchemeV2:true,debuggable:false,compiledOriginAndConfigurationShaVerified:true,
  approvedSecretTransfer:true,privateMaterialPublished:false,publicSignerReceiptSha256:hash(readFileSync(new URL("../android/signing-public.json",import.meta.url)))};
writeFileSync(resolve(args["--output"]),JSON.stringify(proof,null,2)+"\n");
console.log(JSON.stringify({platform:"android",sha256:entry.sha256,signerSha256:entry.signerSha256,signatureVerified:true,debuggable:false}));
