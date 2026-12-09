/**
 * Reusable Azure196 same-ledger release controller. Preparation and activation are separate.
 * Seal this exact Git file as /opt/abit-support/control/support-state-preserving-upgrade.mjs.
 * A new root-owned plan binds the live prior release, Azure194 candidate, unchanged private
 * references, current state identities, review and reconciliation-only rollback.
 * Explicit, sealed amendments may add the one Task-status operation or select its preapproved
 * schema-compatible recovery artifact. No other authority change, state reimport, owner SQLite
 * connection, active-timer stop or automatic old-writer restart is permitted.
 * Existing menu/download controller and proof are retained as historical evidence.
 */
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,renameSync,existsSync,lstatSync,realpathSync,chmodSync,readdirSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {DatabaseSync} from "node:sqlite";
const CONFIG="/opt/abit-support/configuration",CONTROL="/opt/abit-support/control",EVIDENCE="/opt/abit-support/evidence";
const STATE="/var/lib/abit-support",TIME="/var/lib/abit-support-time",PLAN=CONTROL+"/state-preserving-upgrade-plan.json";
const RECOVERY_PLAN=CONTROL+"/state-preserving-recovery-plan.json";
const PUBLIC="/run/abit-support-release/state-preserving-upgrade-result.json";
const RECOVERY_PUBLIC="/run/abit-support-release/state-preserving-recovery-result.json";
const BACKEND="abit-support-backend.service",TRANSPORT="abit-support-transport.service",RETIREMENT="abit-devpulse-transition-tunnel.service";
const NODE="/usr/local/bin/node",NODE_SHA="904a6d3484241d466989f9df9ba3aab822b1496191bdb28230eb491a55c32a52";
const sha=b=>createHash("sha256").update(b).digest("hex"),clone=v=>JSON.parse(JSON.stringify(v)),digest=v=>/^[a-f0-9]{64}$/.test(v||"");
const fail=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
function file(path,uid,privateMode=false,max=536870912){const s=lstatSync(path);fail(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&realpathSync(path)===path&&s.uid===uid&&(s.mode&0o022)===0&&s.size<=max,"FILE_IDENTITY_INVALID");fail(!privateMode||(s.mode&0o077)===0,"PRIVATE_FILE_MODE_INVALID");return s;}
function exact(path,h,uid,privateMode=false){file(path,uid,privateMode);fail(digest(h)&&sha(readFileSync(path))===h,"SEALED_INPUT_CHANGED");}
function json(path,uid,privateMode=true){file(path,uid,privateMode,1048576);return JSON.parse(readFileSync(path,"utf8"));}
function equal(a,b,code){try{assert.deepEqual(a,b);}catch{throw Object.assign(new Error(code),{code});}}

/** Bind the exact schema-recovery receipt before importing its sealed candidate validator. */
export function supportUpgradeClientIntakeRecoveryInput({upgrade,configuration,rollbackReview}={}){
 const receipt=configuration?.deployment?.rollback?.clientIntakeSchemaCompatibility;
 fail(receipt&&typeof receipt==="object"&&!Array.isArray(receipt),"CLIENT_INTAKE_SCHEMA_RECOVERY_REVIEW_REQUIRED");
 equal(rollbackReview?.clientIntakeSchemaCompatibility,receipt,"CLIENT_INTAKE_SCHEMA_RECOVERY_REVIEW_REQUIRED");
 return {receipt,candidate:{sourceRevision:upgrade?.sourceRevision,buildId:upgrade?.buildId,artifactDigest:upgrade?.artifactDigest},
  prior:{sourceRevision:upgrade?.prior?.sourceRevision,buildId:upgrade?.prior?.buildId}};
}

/** Bind the generated HTTP manifest to the exact reviewed on-disk publication. */
export function supportPublicManifestExpectation(asset,bytes){
 fail(asset?.fileName==="manifest.webmanifest"&&Number.isSafeInteger(asset.bytes)&&asset.bytes>0&&asset.bytes<=65536&&
  digest(asset.sha256)&&Buffer.isBuffer(bytes)&&bytes.length===asset.bytes&&sha(bytes)===asset.sha256,"PWA_MANIFEST_DISK_DIFFERS");
 let manifest;try{manifest=JSON.parse(bytes.toString("utf8"));}catch{fail(false,"PWA_MANIFEST_INVALID");}
 // The production platform route emits these fields in this order using compact JSON.
 // Keep the disk digest above: formatting is translated only for the HTTP expectation.
 const expected={id:"/support-app",name:"ABiT Support Portal",short_name:"Support",
  start_url:"/#support-portal",scope:"/",display:"standalone",background_color:"#ffffff",theme_color:"#0b3c68",
  icons:[{src:"/support-app/icon-192.png",sizes:"192x192",type:"image/png"},
   {src:"/support-app/icon-512.png",sizes:"512x512",type:"image/png"}]};
 equal(manifest,expected,"PWA_MANIFEST_FIELDS_DIFFER");
 const response=Buffer.from(JSON.stringify(expected)+"\n");
 return Object.freeze({fileName:asset.fileName,bytes:response.length,sha256:sha(response),publishedFileSha256:asset.sha256});
}


const PUBLIC_PWA_FILES=new Set(["manifest.webmanifest","bootstrap.js","sw.js","icon-192.png","icon-512.png","unconfigured.html"]);
const PUBLIC_DOWNLOAD_IDS=new Set(["android","windows-x64","mac-arm64","mac-x64"]);
const PUBLIC_TRANSPORT_CODES=new Set(["ETIMEDOUT","ECONNRESET","ECONNREFUSED","EPIPE","ENETUNREACH",
 "EHOSTUNREACH","EAI_AGAIN","ENOTFOUND","UND_ERR_CONNECT_TIMEOUT","UND_ERR_HEADERS_TIMEOUT","UND_ERR_BODY_TIMEOUT","UND_ERR_SOCKET"]);
function publicProbeCauseCodes(error){
 const codes=[],seen=new Set();
 const visit=(value,depth)=>{if(!value||typeof value!=="object"||depth>3||seen.has(value)||seen.size>=16)return;
  seen.add(value);if(/^[A-Z][A-Z0-9_]{0,63}$/.test(value.code||"")&&!codes.includes(value.code))codes.push(value.code);
  visit(value.cause,depth+1);if(Array.isArray(value.errors))for(const child of value.errors.slice(0,4))visit(child,depth+1);
 };visit(error,0);return codes;
}
/** Public reads only. Transport retries never turn a status/hash mismatch into acceptance.
 * Injected functions are for offline unit tests; production uses fetch and fixed 1.2s waits.
 * Probe receipts contain no response body, headers, URLs, credentials or raw error messages.
 */
export async function probeSupportPublicPackage(spec,{fetchImpl=fetch,
 wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),onProbe=()=>{},attempts=4,timeoutMs=10000}={}){
 const method=spec?.method,name=spec?.name,isGet=method==="GET",isHead=method==="HEAD";
 fail(spec&&((isGet&&PUBLIC_PWA_FILES.has(name))||(isHead&&PUBLIC_DOWNLOAD_IDS.has(name)))&&
  !Object.hasOwn(spec,"body")&&!Object.hasOwn(spec,"headers")&&
  Number.isSafeInteger(attempts)&&attempts>=1&&attempts<=4&&
  Number.isSafeInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=10000&&
  typeof fetchImpl==="function"&&typeof wait==="function"&&typeof onProbe==="function","PUBLIC_PACKAGE_PROBE_SCOPE_INVALID");
 if(isGet)fail(Number.isSafeInteger(spec.bytes)&&spec.bytes>0&&digest(spec.sha256),"PUBLIC_PWA_EXPECTATION_INVALID");
 const url="https://support.abit.ai/"+(isGet?"support-app/":"api/support/platforms/downloads/")+name;
 const mismatchCode=isGet?"PUBLIC_PWA_ASSET_DIFFERS":"DOWNLOAD_AUTHENTICATION_BOUNDARY_UNVERIFIED";
 for(let attempt=1;attempt<=attempts;attempt++){
  const started=Date.now(),probe={method,name,attempt,status:null,phase:"REQUEST",completed:false,
   verified:false,errorCode:null,causeCodes:[]};
  onProbe(Object.freeze({...probe,causeCodes:[]}));
  let response,bytes;
  try{
   response=await fetchImpl(url,{method,redirect:"manual",signal:AbortSignal.timeout(timeoutMs)});
   probe.status=response.status;probe.phase="RESPONSE_HEADERS";
   if(response.status!==(isGet?200:401)){
    try{await response.body?.cancel();}catch{}
    fail(false,mismatchCode);
   }
   if(isGet){probe.phase="BODY";bytes=Buffer.from(await response.arrayBuffer());probe.phase="VERIFY";
    fail(bytes.length===spec.bytes&&sha(bytes)===spec.sha256,mismatchCode);
   }
  }catch(error){
   const causeCodes=publicProbeCauseCodes(error);
   const transport=probe.phase!=="VERIFY"&&!causeCodes.includes(mismatchCode)&&
    (causeCodes.some(code=>PUBLIC_TRANSPORT_CODES.has(code))||error?.name==="TimeoutError");
   const errorCode=/^[A-Z][A-Z0-9_]{0,63}$/.test(error?.code||"")&&
    !PUBLIC_TRANSPORT_CODES.has(error.code)?error.code:
    transport?"PUBLIC_PACKAGE_TRANSPORT_FAILED":"PUBLIC_PACKAGE_PROBE_FAILED";
   const failed=Object.freeze({...probe,completed:true,verified:false,errorCode,causeCodes,
    errorName:/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(error?.name||"")?error.name:"Error",
    retryable:transport&&attempt<attempts,elapsedMs:Date.now()-started});
   onProbe(failed);
   if(transport&&attempt<attempts){await wait(1200);continue;}
   throw Object.assign(new Error(errorCode),{code:errorCode,publicPackageProbe:failed,cause:error});
  }
  const complete=Object.freeze({...probe,phase:"VERIFIED",completed:true,verified:true,
   elapsedMs:Date.now()-started,...(isGet?{bytes:bytes.length,sha256:sha(bytes)}:{})});
  onProbe(complete);
  return complete;
 }
}

const ASSISTANT_REFERENCE="relayConfigurationFile";
const ASSISTANT_PATH=CONFIG+"/support-relay-master-20261204.json";
const ASSISTANT_SCOPE=Object.freeze({erpSite:"https://erp.abit.ai",namespace:"abit:support",
 projectId:"g-p-6aeae0fee2148191a1c070d0bb8933dd",relayUrl:"http://127.0.0.1:8810/chatgpt-relay",
 tokenReference:"/srv/abit-dev-linux/relay-runtime/secrets/relay.token"});
function assistantAmendmentShape(amendment,upgrade){
 const keys=["version","purpose","referenceKey","previousReference","nextReference","configurationSha256","preflightPath","preflightSha256"];
 fail(amendment&&typeof amendment==="object"&&!Array.isArray(amendment)&&
  Object.keys(amendment).length===keys.length&&keys.every(key=>Object.hasOwn(amendment,key)),"ASSISTANT_AMENDMENT_INVALID");
 fail(amendment.version===1&&amendment.purpose==="SUPPORT_ASSISTANT_REFERENCE_ADDITION"&&
  amendment.referenceKey===ASSISTANT_REFERENCE&&amendment.previousReference===null&&amendment.nextReference===ASSISTANT_PATH,
  "ASSISTANT_REFERENCE_SCOPE_INVALID");
 fail(digest(amendment.configurationSha256)&&digest(amendment.preflightSha256),"ASSISTANT_EVIDENCE_HASH_REQUIRED");
 const key=upgrade.buildId+"-"+upgrade.sourceRevision.slice(0,8);
 fail(amendment.preflightPath===EVIDENCE+"/support-relay-preflight-"+key+".json","ASSISTANT_PREFLIGHT_PATH_INVALID");
 return amendment;
}
function expectedUpgradeConfiguration(old,newer,upgrade){
 const expected=clone(old);
 for(const key of ["sourceRevision","artifactDigest","releaseId","reviewId","reviewedBy"])expected[key]=newer[key];
 for(const key of ["clientScopeFile","timerConfigurationFile"])expected.configurationReferences[key]=newer.configurationReferences[key];
 expected.nativeScope.clientScopeSha256=newer.nativeScope.clientScopeSha256;expected.approval=clone(newer.approval);
 expected.deployment.allowNewService=false;expected.deployment.expectedCurrentUnitSha256=
  upgrade.purpose==="SUPPORT_STATE_PRESERVING_RECOVERY"?upgrade.recovery.observedBackendUnitSha256:upgrade.prior.backendUnitSha256;
 expected.deployment.rollback.action="RESTORE_PRIOR_UNIT_STOPPED";expected.deployment.rollback.evidenceSha256=upgrade.rollbackReviewSha256;
 if(Object.hasOwn(newer.deployment.rollback,"clientIntakeSchemaCompatibility"))
  expected.deployment.rollback.clientIntakeSchemaCompatibility=clone(newer.deployment.rollback.clientIntakeSchemaCompatibility);
 if(Object.hasOwn(upgrade,"publicationReferenceAmendment")){
  const publication=publicationAmendmentShape(upgrade.publicationReferenceAmendment,upgrade);
  for(const key of PUBLICATION_REFS)expected.configurationReferences[key]=publication.next.references[key];
 }
 expected.deployment.bridge.frontendArtifactDigest=newer.artifactDigest;expected.deployment.bridge.acceptanceEvidenceSha256=upgrade.reviewSha256;
 return expected;
}


const PUBLICATION_OLD_SOURCE="9bf407aa7d2ebb33e1d583a6d289cd665ae56954";
const PUBLICATION_SOURCE="93cac57f515b4b337e340f167b21b0a6b23d24e3";
const PUBLICATION_CONFIG_SHA="eb095324e829f9014b6560b98ceaf22c81cb0b9ccc99eebffaf3cf793abf7e02";
const PUBLICATION_OLD_SHA="45d283ca317109afad65a0e71afad1f18df3fdc210855e63a14b35daf8aebc49";
const PUBLICATION_REFS=["platformConfigurationFile","pwaArtifactRoot","platformDownloadsManifestFile","platformDownloadsRoot"];
const publicationReferences=(build,source)=>({platformConfigurationFile:CONFIG+"/support-platform-"+source.slice(0,8)+".json",
 pwaArtifactRoot:"/opt/abit-support/releases/apps-"+build+"-"+source.slice(0,8),
 platformDownloadsManifestFile:CONFIG+"/support-app-downloads-"+source.slice(0,8)+".json",
 platformDownloadsRoot:"/opt/abit-support/releases/apps-"+build+"-"+source.slice(0,8)});
const publicationPath=(build,source)=>EVIDENCE+"/support-apps-publication-"+build+"-"+source.slice(0,8)+".json";
const PUBLICATION_ARCHIVES=[
 ["support-pwa-internal",6249,69909,"5fcbf795eecad460d4a1cb7a44eda434cee4294f8fdbeb55a4dd8015f867d952"],
 ["support-macos-internal",6251,252574276,"c72e9bf22e78000b1b5d3f28b2a5615cdc099f174a742188e5c03e7f5748fbcf"],
 ["support-android-internal",6252,976340,"c5de6af1959eb493fd5bfcdbb345b022398dc885408d47483930114480b7890b"],
 ["support-windows-internal",6253,120995309,"2e170803331474fc9cd406c202bdaad4a0b6b3881cc312fa0c6298d7c9104096"]];
const PUBLICATION_NAMES=["manifest.webmanifest","bootstrap.js","sw.js","icon-192.png","icon-512.png","unconfigured.html",
 "configuration.json","build-profile.json","ABiT-Support-1.0.1-android.apk","ABiT-Support-1.0.1-x64.exe",
 "ABiT-Support-1.0.1-arm64.zip","ABiT-Support-1.0.1-x64.zip"];
function publicationAmendmentShape(value,upgrade){
 fail(exactKeys(value,["version","purpose","previous","next","configurationSha256","manifestSha256","approvalPath","approvalSha256"])&&
  value.version===1&&value.purpose==="SUPPORT_NATIVE_PWA_PUBLICATION_REFERENCE"&&
  upgrade?.purpose==="SUPPORT_STATE_PRESERVING_UPGRADE"&&upgrade.sourceRevision===PUBLICATION_SOURCE&&upgrade.buildId===11003&&
  upgrade.taskStatusOperationAmendment?.purpose==="SUPPORT_TASK_STATUS_OPERATION_ADDITION"&&
  !Object.hasOwn(upgrade,"assistantReferenceAmendment")&&!Object.hasOwn(upgrade,"messagingReferenceAmendment"),
  "PUBLICATION_AMENDMENT_INVALID");
 for(const [row,source,build]of [[value.previous,PUBLICATION_OLD_SOURCE,10897],[value.next,PUBLICATION_SOURCE,11003]]){
  fail(exactKeys(row,["sourceRevision","buildId","receiptPath","receiptSha256","references"])&&row.sourceRevision===source&&
   row.buildId===build&&row.receiptPath===publicationPath(build,source)&&digest(row.receiptSha256),"PUBLICATION_REFERENCE_SCOPE_INVALID");
  equal(row.references,publicationReferences(build,source),"PUBLICATION_REFERENCE_SCOPE_INVALID");
 }
 fail(value.previous.receiptSha256===PUBLICATION_OLD_SHA&&value.configurationSha256===PUBLICATION_CONFIG_SHA&&
  digest(value.manifestSha256)&&value.approvalPath===EVIDENCE+"/support-apps-publication-review-11003-93cac57f.json"&&
  digest(value.approvalSha256),"PUBLICATION_EVIDENCE_NOT_BOUND");
 equal(upgrade.preservedPublication,{sourceRevision:PUBLICATION_SOURCE,buildId:11003},"PUBLICATION_PLAN_NOT_BOUND");
 fail(upgrade.publicationPath===value.next.receiptPath&&upgrade.publicationSha256===value.next.receiptSha256&&
  upgrade.appRoot===value.next.references.pwaArtifactRoot,"PUBLICATION_PLAN_NOT_BOUND");
 return value;
}
function publicationPreservationShape(value,upgrade){
 fail(exactKeys(value,["version","purpose","sourceRevision","buildId","receiptPath","receiptSha256","configurationSha256",
  "manifestSha256","backend"])&&value.version===1&&value.purpose==="SUPPORT_NATIVE_PWA_PUBLICATION_PRESERVATION"&&
  upgrade?.purpose==="SUPPORT_STATE_PRESERVING_RECOVERY"&&value.sourceRevision===PUBLICATION_SOURCE&&value.buildId===11003&&
  value.receiptPath===publicationPath(11003,PUBLICATION_SOURCE)&&digest(value.receiptSha256)&&
  value.configurationSha256===PUBLICATION_CONFIG_SHA&&digest(value.manifestSha256),"PUBLICATION_PRESERVATION_REQUIRED");
 equal(value.backend,releaseIdentity(upgrade),"PUBLICATION_RECOVERY_BACKEND_NOT_BOUND");
 equal(upgrade.preservedPublication,{sourceRevision:PUBLICATION_SOURCE,buildId:11003},"PUBLICATION_PLAN_NOT_BOUND");
 fail(upgrade.publicationPath===value.receiptPath&&upgrade.publicationSha256===value.receiptSha256&&
  upgrade.appRoot===publicationReferences(11003,PUBLICATION_SOURCE).pwaArtifactRoot,"PUBLICATION_PLAN_NOT_BOUND");
 return value;
}
function validatePublication11003(publication,configuration,manifest,approval){
 const p=publication,refs=publicationReferences(11003,PUBLICATION_SOURCE);
 fail(p?.schemaVersion===1&&p.purpose==="SUPPORT_NATIVE_PWA_PUBLICATION_11003"&&p.sourceRevision===PUBLICATION_SOURCE&&
  Number(p.buildId)===11003&&Number(p.androidBuildId)===11003&&p.version==="1.0.1"&&p.androidVersionCode===2&&
  p.applicationId==="ai.abit.supportportal"&&p.origin==="https://support.abit.ai"&&p.configurationSha256===PUBLICATION_CONFIG_SHA&&
  digest(p.manifestSha256)&&p.copiedFilesVerified===true&&p.applicationActivated===false&&p.installedWorkflowVerified===false&&
  p.deviceAcceptance==="pending"&&p.nativeBusinessWrites===0&&p.servicesChanged===false&&p.allPlatformDefinitionId===194,
  "PUBLICATION_CANDIDATE_INVALID");
 equal(p.paths,{assetRoot:refs.pwaArtifactRoot,manifestFile:refs.platformDownloadsManifestFile,
  configurationFile:refs.platformConfigurationFile,receipt:publicationPath(11003,PUBLICATION_SOURCE)},"PUBLICATION_PATHS_CHANGED");
 fail(Array.isArray(p.assets)&&p.assets.length===12&&new Set(p.assets.map(row=>row.fileName)).size===12&&
  p.assets.every(row=>Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=536870912&&digest(row.sha256)),
  "PUBLICATION_ASSET_SET_INVALID");
 equal(p.assets.map(row=>row.fileName).sort(),[...PUBLICATION_NAMES].sort(),"PUBLICATION_ASSET_SET_INVALID");
 fail(Array.isArray(p.archiveEvidence)&&p.archiveEvidence.length===4,"PUBLICATION_ARCHIVE_PROOF_INVALID");
 equal(p.archiveEvidence.map(row=>[row.name,row.artifactId,row.bytes,row.sha256]).sort(),[...PUBLICATION_ARCHIVES].sort(),
  "PUBLICATION_ARCHIVE_PROOF_INVALID");
 const archives=new Map(PUBLICATION_ARCHIVES.map(row=>[row[0],row[1]]));
 for(const asset of p.assets){const expectedArtifact=asset.fileName.endsWith(".apk")?"support-android-internal":
  asset.fileName.endsWith(".exe")?"support-windows-internal":asset.fileName.endsWith(".zip")?"support-macos-internal":"support-pwa-internal";
  fail(asset.artifactName===expectedArtifact&&archives.get(asset.artifactName)===asset.artifactId&&
   asset.member===asset.artifactName+"/"+asset.fileName,"PUBLICATION_ASSET_PROVENANCE_CHANGED");}
 equal(manifest,p.catalog,"PUBLICATION_MANIFEST_CHANGED");
 fail(p.catalog?.schemaVersion===1&&p.catalog.environment==="PRODUCTION"&&p.catalog.applicationId===p.applicationId&&
  p.catalog.origin===p.origin&&p.catalog.reviewed===true&&Array.isArray(p.catalog.entries)&&p.catalog.entries.length===4,
  "PUBLICATION_CATALOG_INVALID");
 equal(p.catalog.entries.map(row=>row.id).sort(),[...PUBLIC_DOWNLOAD_IDS].sort(),"PUBLICATION_CATALOG_INVALID");
 for(const entry of p.catalog.entries){
  const asset=p.assets.find(row=>row.fileName===entry.fileName),name={android:"ABiT-Support-1.0.1-android.apk",
   "windows-x64":"ABiT-Support-1.0.1-x64.exe","mac-arm64":"ABiT-Support-1.0.1-arm64.zip","mac-x64":"ABiT-Support-1.0.1-x64.zip"}[entry.id];
  fail(entry.version==="1.0.1"&&Number(entry.buildId)===11003&&entry.sourceRevision===PUBLICATION_SOURCE&&
   entry.configurationSha256===PUBLICATION_CONFIG_SHA&&entry.fileName===name&&entry.packageKind==="release"&&asset&&
   asset.bytes===entry.bytes&&asset.sha256===entry.sha256&&entry.notarized===false&&
   (entry.id==="android"?entry.signing==="signed"&&entry.signerSha256===p.signerSha256:
    entry.signing==="unsigned-internal"&&(entry.signerSha256??null)===null),"PUBLICATION_INSTALLER_CHANGED");
 }
 fail(p.signerSha256==="8d1ca1fba722035eb172d59e8c9643184357a83ee58b4634b3532d4536a849cb"&&
  configuration?.schemaVersion===1&&configuration.environment==="PRODUCTION"&&configuration.reviewed===true&&
  configuration.applicationId===p.applicationId&&configuration.origin===p.origin&&configuration.startPath==="/#support-portal",
  "PUBLICATION_CONFIGURATION_INVALID");
 equal(configuration.externalOrigins,["https://erp.abit.ai"],"PUBLICATION_EXTERNAL_SCOPE_CHANGED");
 equal(p.nativeEngineProof,{electronVersion:"45.6.1",windows:"synthetic-engine-verified",macos:"synthetic-engine-verified",
  savesPerPlatform:3,denialsPerPlatform:2},"PUBLICATION_NATIVE_EVIDENCE_CHANGED");
 fail(p.approvalPath===EVIDENCE+"/support-apps-publication-review-11003-93cac57f.json"&&digest(p.approvalSha256)&&
  digest(p.reviewSha256)&&digest(p.helperSha256)&&approval?.approved===true&&
  approval.purpose===p.purpose&&approval.sourceRevision===PUBLICATION_SOURCE&&approval.buildId===11003&&
  approval.reviewSha256===p.reviewSha256&&approval.helperSha256===p.helperSha256&&
  approval.activateRuntime===false&&approval.nativeBusinessWritesAllowed===false,"PUBLICATION_APPROVAL_NOT_BOUND");
 equal(approval.paths,p.paths,"PUBLICATION_APPROVAL_NOT_BOUND");
 const published=Date.parse(p.publishedAtUtc),prepared=Date.parse(approval.preparedAt),expires=Date.parse(approval.expiresAt);
 fail(Number.isFinite(published)&&Number.isFinite(prepared)&&Number.isFinite(expires)&&prepared<=published&&published<expires&&
  expires-prepared>0&&expires-prepared<=86400000,"PUBLICATION_APPROVAL_NOT_BOUND");
 return {sourceRevision:PUBLICATION_SOURCE,buildId:11003,version:"1.0.1",androidVersionCode:2,
  assetCount:12,installerCount:4,configurationSha256:PUBLICATION_CONFIG_SHA,manifestSha256:p.manifestSha256,
  nativeDeviceAcceptance:false,installedWorkflowVerified:false};
}
/** Inputs are decoded only after exact root-sealed file hashes have been checked by the caller. */
export function validateSupportPublicationReferenceAmendment({upgrade,review,old,newer,previousPublication,
 nextPublication,configuration,manifest,approval}={}){
 const value=publicationAmendmentShape(upgrade?.publicationReferenceAmendment,upgrade);
 equal(review?.publicationReferenceAmendment,value,"PUBLICATION_REVIEW_NOT_BOUND");
 fail(review?.approved===true&&review.sourceRevision===upgrade.sourceRevision&&review.buildId===upgrade.buildId&&
  review.artifactId===upgrade.artifactId&&review.publicationReviewAccepted===true&&review.unchangedPackageReviewAccepted===false,
  "PUBLICATION_REVIEW_NOT_BOUND");
 fail(previousPublication?.sourceRevision===PUBLICATION_OLD_SOURCE&&Number(previousPublication.buildId)===10897&&
  previousPublication.copiedFilesVerified===true&&previousPublication.applicationActivated===false&&
  previousPublication.paths?.assetRoot===value.previous.references.pwaArtifactRoot,"PUBLICATION_PREVIOUS_IDENTITY_CHANGED");
 for(const key of PUBLICATION_REFS){
  fail(old?.configurationReferences?.[key]===value.previous.references[key]&&
   newer?.configurationReferences?.[key]===value.next.references[key],"PUBLICATION_REFERENCE_SCOPE_INVALID");
 }
 const summary=validatePublication11003(nextPublication,configuration,manifest,approval);
 fail(nextPublication.manifestSha256===value.manifestSha256&&nextPublication.approvalPath===value.approvalPath&&
  nextPublication.approvalSha256===value.approvalSha256,"PUBLICATION_EVIDENCE_NOT_BOUND");
 validateSupportTaskStatusOperationAmendment({upgrade,review,old,newer});
 const expected=expectedUpgradeConfiguration(old,newer,upgrade);
 expected.nativeScope.allowedOperations=clone(newer.nativeScope.allowedOperations);
 equal(expected,newer,"UNREVIEWED_CONFIGURATION_CHANGE");
 return Object.freeze({...summary,changed:true,previousSourceRevision:PUBLICATION_OLD_SOURCE,previousBuildId:10897,
  previousReceiptSha256:value.previous.receiptSha256,receiptSha256:value.next.receiptSha256,
  references:Object.freeze({...value.next.references})});
}
export function validateSupportPublicationPreservation({upgrade,review,old,newer,publication,configuration,manifest,approval}={}){
 const value=publicationPreservationShape(upgrade?.publicationPreservation,upgrade);
 equal(review?.publicationPreservation,value,"PUBLICATION_PRESERVATION_REVIEW_NOT_BOUND");
 fail(review?.approved===true&&review.recoveryApproved===true&&review.sourceRevision===upgrade.sourceRevision&&
  review.buildId===upgrade.buildId&&review.artifactId===upgrade.artifactId,"PUBLICATION_PRESERVATION_REVIEW_NOT_BOUND");
 const refs=publicationReferences(11003,PUBLICATION_SOURCE);
 for(const key of PUBLICATION_REFS)fail(old?.configurationReferences?.[key]===refs[key]&&
  newer?.configurationReferences?.[key]===refs[key],"PUBLICATION_PRESERVATION_CHANGED");
 const summary=validatePublication11003(publication,configuration,manifest,approval);
 fail(publication.manifestSha256===value.manifestSha256,"PUBLICATION_EVIDENCE_NOT_BOUND");
 return Object.freeze({...summary,changed:false,explicitRecoveryPreservation:true,receiptSha256:value.receiptSha256,
  backend:Object.freeze(releaseIdentity(upgrade)),references:Object.freeze({...refs})});
}

const TASK_STATUS_OPERATION="TASK_STATUS_UPDATE";
const WORKFLOW_STATUS_TABLES=["support_task_status_requests","support_task_status_tasks","support_task_status_audit"];
const WORKFLOW_STATUS_OBJECTS=new Set([...WORKFLOW_STATUS_TABLES,
 "idx_support_task_status_actor","idx_support_task_status_task","support_task_status_identity_immutable",
 "support_task_status_terminal_immutable","support_task_status_transition","support_task_status_generation_guard",
 "support_task_status_request_retained","support_task_status_generation_retained","support_task_status_audit_immutable",
 "support_task_status_audit_retained"]);
const WORKFLOW_CLIENT_NATIVE_FILE_INDEX=Object.freeze({type:"index",name:"idx_support_client_native_file",
 table:"support_client_intake_files",sqlHash:"271d4f829012c6c6759019c6e27d6f58dce8d44f34937f8c16bec569fa5602ed"});
export const supportReleaseValueSha256=value=>sha(Buffer.from(JSON.stringify(canonicalValue(value))));
const releaseIdentity=value=>({sourceRevision:value?.sourceRevision,buildId:Number(value?.buildId),artifactDigest:value?.artifactDigest});
function taskStatusAmendmentShape(value,upgrade){
 const keys=["version","purpose","operation","erpSite","approvedProjectsSha256","approvedProjectCount",
  "previousOperationsSha256","nextOperationsSha256"];
 fail(exactKeys(value,keys)&&value.version===1&&value.operation===TASK_STATUS_OPERATION&&value.erpSite==="https://erp.abit.ai"&&
  value.purpose===(upgrade?.purpose==="SUPPORT_STATE_PRESERVING_RECOVERY"?"SUPPORT_TASK_STATUS_OPERATION_REMOVAL":
   "SUPPORT_TASK_STATUS_OPERATION_ADDITION")&&Number.isSafeInteger(value.approvedProjectCount)&&value.approvedProjectCount>0&&
  ["approvedProjectsSha256","previousOperationsSha256","nextOperationsSha256"].every(key=>digest(value[key])),
  "TASK_STATUS_OPERATION_AMENDMENT_INVALID");
 fail(!Object.hasOwn(upgrade,"assistantReferenceAmendment")&&!Object.hasOwn(upgrade,"messagingReferenceAmendment"),
  "TASK_STATUS_OPERATION_COMPOSITION_UNREVIEWED");
 return value;
}
/** One explicitly reviewed operation delta; business scopes remain under full equality. */
export function validateSupportTaskStatusOperationAmendment({upgrade,review,old,newer}={}){
 const value=taskStatusAmendmentShape(upgrade?.taskStatusOperationAmendment,upgrade);
 equal(review?.taskStatusOperationAmendment,value,"TASK_STATUS_OPERATION_REVIEW_NOT_BOUND");
 fail(review?.approved===true&&review.sourceRevision===upgrade.sourceRevision&&review.buildId===upgrade.buildId&&
  review.artifactId===upgrade.artifactId,"TASK_STATUS_OPERATION_REVIEW_NOT_BOUND");
 const previous=old?.nativeScope?.allowedOperations,next=newer?.nativeScope?.allowedOperations,projects=old?.nativeScope?.approvedProjects;
 fail(Array.isArray(previous)&&previous.length>0&&new Set(previous).size===previous.length&&
  previous.every(operation=>typeof operation==="string"&&/^[A-Z][A-Z0-9_]+$/.test(operation))&&
  Array.isArray(next)&&new Set(next).size===next.length&&Array.isArray(projects)&&projects.length===value.approvedProjectCount,
  "TASK_STATUS_OPERATION_SCOPE_INVALID");
 fail(old.nativeScope.erpSite===value.erpSite&&newer.nativeScope.erpSite===value.erpSite&&
  supportReleaseValueSha256(projects)===value.approvedProjectsSha256&&
  supportReleaseValueSha256(previous)===value.previousOperationsSha256&&
  supportReleaseValueSha256(next)===value.nextOperationsSha256,"TASK_STATUS_OPERATION_SCOPE_INVALID");
 const recovery=upgrade.purpose==="SUPPORT_STATE_PRESERVING_RECOVERY";
 fail(previous.includes(TASK_STATUS_OPERATION)===recovery,"TASK_STATUS_OPERATION_DELTA_INVALID");
 equal(next,recovery?previous.filter(operation=>operation!==TASK_STATUS_OPERATION):[...previous,TASK_STATUS_OPERATION],
  "TASK_STATUS_OPERATION_DELTA_INVALID");
 const expected=expectedUpgradeConfiguration(old,newer,upgrade);expected.nativeScope.allowedOperations=clone(next);
 equal(expected,newer,"UNREVIEWED_CONFIGURATION_CHANGE");
 const additions=recovery?[]:[TASK_STATUS_OPERATION],removals=recovery?[TASK_STATUS_OPERATION]:[];
 fail(review.capabilitiesExpanded===!recovery,"TASK_STATUS_OPERATION_REVIEW_NOT_BOUND");
 equal(review.allowedOperationAdditions,additions,"TASK_STATUS_OPERATION_REVIEW_NOT_BOUND");
 equal(review.allowedOperationRemovals,removals,"TASK_STATUS_OPERATION_REVIEW_NOT_BOUND");
 return Object.freeze({capabilitiesExpanded:!recovery,allowedOperationAdditions:Object.freeze(additions),
  allowedOperationRemovals:Object.freeze(removals),approvedProjectsSha256:value.approvedProjectsSha256,
  approvedProjectCount:value.approvedProjectCount,erpSite:value.erpSite});
}
function workflowMigrationShape(value,upgrade){
 fail(exactKeys(value,["version","purpose","evidencePath","evidenceSha256"])&&value.version===1&&
  value.purpose==="SUPPORT_WORKFLOW_SCHEMA_MIGRATION"&&digest(value.evidenceSha256)&&
  value.evidencePath===EVIDENCE+"/support-workflow-migration-"+upgrade.buildId+"-"+upgrade.sourceRevision.slice(0,8)+".json",
  "WORKFLOW_MIGRATION_REVIEW_REQUIRED");return value;
}
function snapshotShape(value,atMs){
 fail(value&&value.version===1&&value.engine==="sqlite"&&value.boundary==="CANDIDATE_ONLY"&&
  value.erpSite==="https://erp.abit.ai"&&value.atMs===atMs&&value.businessRowsEmitted===false&&
  ["schemaDigest","dataDigest","digest"].every(key=>digest(value[key]))&&
  Array.isArray(value.objects)&&value.objects.length<=2048&&
  Array.isArray(value.tables)&&value.tables.length>0&&value.tables.length<=256&&Array.isArray(value.flags),
  "WORKFLOW_SNAPSHOT_INVALID");
 const tables=new Set(),objects=new Set();
 for(const table of value.tables){
  fail(exactKeys(table,["name","columns","count","rowDigest","identityDigest","preservedColumnDigest"])&&
   typeof table.name==="string"&&table.name.length>0&&!tables.has(table.name)&&Array.isArray(table.columns)&&
   table.columns.length>0&&new Set(table.columns).size===table.columns.length&&
   table.columns.every(column=>typeof column==="string"&&column.length>0)&&
   Number.isSafeInteger(table.count)&&table.count>=0&&table.count<=1000000&&
   ["rowDigest","identityDigest","preservedColumnDigest"].every(key=>digest(table[key])),"WORKFLOW_SNAPSHOT_INVALID");
  tables.add(table.name);
 }
 for(const object of value.objects){
  const key=object?.type+":"+object?.name;
  fail(exactKeys(object,["type","name","table","sqlHash"])&&["table","index","trigger","view"].includes(object.type)&&
   typeof object.name==="string"&&object.name.length>0&&typeof object.table==="string"&&object.table.length>0&&
   digest(object.sqlHash)&&!objects.has(key),"WORKFLOW_SNAPSHOT_INVALID");objects.add(key);
 }
 fail(value.tables.reduce((sum,table)=>sum+table.count,0)<=1000000&&
  supportReleaseValueSha256(value.objects)===value.schemaDigest&&
  supportReleaseValueSha256(value.tables.map(table=>[table.name,table.count,table.rowDigest]))===value.dataDigest&&
  supportReleaseValueSha256([value.schemaDigest,value.dataDigest,value.time,value.visibility,value.flags,value.clientIntakeRetention])===value.digest,
  "WORKFLOW_SNAPSHOT_DIGEST_INVALID");
 fail(!value.flags.includes("CROSS_SITE_RECORDS"),"WORKFLOW_FOREIGN_SCOPE");
 return value;
}
export function assertSupportWorkflowSnapshot(actual,expected){
 snapshotShape(actual,expected?.atMs);snapshotShape(expected,expected?.atMs);
 equal(actual,expected,"WORKFLOW_SNAPSHOT_CHANGED");return true;
}
/** Strict production admission, beyond the rehearsal's deliberately generic comparison. */
export function validateSupportWorkflowMigrationEvidence({upgrade,review,evidence,old,newer}={}){
 const amendment=workflowMigrationShape(upgrade?.workflowMigration,upgrade);
 equal(review?.workflowMigration,amendment,"WORKFLOW_MIGRATION_REVIEW_NOT_BOUND");
 fail(review?.approved===true&&review.sourceRevision===upgrade.sourceRevision&&review.buildId===upgrade.buildId&&
  review.artifactId===upgrade.artifactId,"WORKFLOW_MIGRATION_REVIEW_NOT_BOUND");
 const operation=upgrade.purpose==="SUPPORT_STATE_PRESERVING_RECOVERY"?"RECOVERY":"UPGRADE";
 fail(evidence?.version===1&&evidence.purpose==="SUPPORT_WORKFLOW_SCHEMA_REHEARSAL"&&evidence.verified===true&&
  evidence.operation===operation&&evidence.erpSite==="https://erp.abit.ai"&&evidence.store==="SUPPORT_SESSION_DB"&&
  Number.isSafeInteger(evidence.atMs)&&evidence.atMs>0&&evidence.sourceUnchanged===true&&evidence.integrityVerified===true&&
  evidence.nativeOperations===0&&evidence.runtimeChanges===0&&digest(evidence.source?.backupSha256),"WORKFLOW_REHEARSAL_INVALID");
 equal(evidence.source.identity,upgrade.expectedState?.files?.["sessions.sqlite"],"WORKFLOW_SOURCE_IDENTITY_CHANGED");
 equal(releaseIdentity(evidence.candidate),releaseIdentity(upgrade),"WORKFLOW_CANDIDATE_NOT_BOUND");
 equal(releaseIdentity(evidence.prior),{sourceRevision:upgrade.prior.sourceRevision,buildId:upgrade.prior.buildId,
  artifactDigest:old?.artifactDigest},"WORKFLOW_PRIOR_NOT_BOUND");
 const compatibility=newer?.deployment?.rollback?.clientIntakeSchemaCompatibility;
 equal(releaseIdentity(evidence.recoveryArtifact),releaseIdentity(compatibility?.recoveryArtifact),"WORKFLOW_RECOVERY_NOT_BOUND");
 fail(digest(evidence.recoveryArtifact?.artifactDigest)&&/^[a-f0-9]{40}$/.test(evidence.recoveryArtifact?.sourceRevision||"")&&
  Number.isSafeInteger(Number(evidence.recoveryArtifact?.buildId))&&Number(evidence.recoveryArtifact.buildId)>0,"WORKFLOW_RECOVERY_NOT_BOUND");
 const before=snapshotShape(evidence.before,evidence.atMs),after=snapshotShape(evidence.after,evidence.atMs);
 assertSupportWorkflowSnapshot(evidence.reopened,after);assertSupportWorkflowSnapshot(evidence.recovery,after);
 const b=before.clientIntakeRetention,a=after.clientIntakeRetention;
 fail(b?.reviewedGuard===true&&a?.reviewedGuard===true&&[1,2].includes(b.version)&&a.version===2&&
  digest(b.guardDigest)&&digest(a.guardDigest)&&Number.isSafeInteger(b.eligibleFileCount)&&b.eligibleFileCount>=0&&
  digest(b.expectedFileRowsDigest)&&digest(b.expectedSchemaRowsDigest),"WORKFLOW_RETENTION_PROOF_REQUIRED");
 fail(compatibility.beforeVersion===b.version&&compatibility.afterVersion===2&&
  evidence.priorReopen?.compatible===(b.version===2)&&evidence.priorReopen?.refusedWithoutChange===(b.version===1),
  "WORKFLOW_PRIOR_COMPATIBILITY_UNVERIFIED");
 equal(before.time,after.time,"WORKFLOW_TIME_CHANGED");equal(before.visibility,after.visibility,"WORKFLOW_VISIBILITY_CHANGED");
 equal(before.flags,after.flags,"WORKFLOW_FLAGS_CHANGED");
 const currentTables=new Map(after.tables.map(table=>[table.name,table])),oldTables=new Set(before.tables.map(table=>table.name));
 for(const table of before.tables){
  const fresh=currentTables.get(table.name);fail(Boolean(fresh),"WORKFLOW_TABLE_REMOVED");
  equal(fresh.columns,table.columns,"WORKFLOW_COLUMNS_CHANGED");
  const expected=table.name==="support_client_intake_files"?b.expectedFileRowsDigest:
   table.name==="support_client_intake_schema"?b.expectedSchemaRowsDigest:table.rowDigest;
  fail(fresh.count===table.count&&fresh.rowDigest===expected&&fresh.preservedColumnDigest===expected,
   "WORKFLOW_EXISTING_ROWS_CHANGED");
  fail(fresh.identityDigest===table.identityDigest,"WORKFLOW_RECORD_IDENTITIES_CHANGED");
 }
 const addedTables=after.tables.filter(table=>!oldTables.has(table.name));
 for(const table of addedTables)fail(WORKFLOW_STATUS_TABLES.includes(table.name)&&table.count===0&&
  table.rowDigest===sha("[]")&&table.identityDigest===sha("[]")&&table.preservedColumnDigest===sha("[]"),
  "WORKFLOW_NEW_TABLE_NOT_EMPTY");
 const oldObjects=new Map(before.objects.map(object=>[object.type+":"+object.name,object]));
 const newObjects=new Map(after.objects.map(object=>[object.type+":"+object.name,object]));
 for(const [key,object]of oldObjects){
  const fresh=newObjects.get(key);fail(Boolean(fresh),"WORKFLOW_SCHEMA_REMOVED");
  if(object.type==="trigger"&&object.name==="support_client_file_identity_immutable"&&b.version===1){
   fail(fresh.type==="trigger"&&fresh.table==="support_client_intake_files","WORKFLOW_RETENTION_GUARD_CHANGED");
  }else equal(fresh,object,"WORKFLOW_SCHEMA_CHANGED");
 }
 const added=after.objects.filter(object=>!oldObjects.has(object.type+":"+object.name));
 // The reviewed schema1 attachment migration adds this exact lookup index.
 // It is not a general allowance for indexes or later schema2/recovery changes.
 const nativeFileIndexes=added.filter(object=>object.name===WORKFLOW_CLIENT_NATIVE_FILE_INDEX.name);
 for(const object of nativeFileIndexes){
  fail(operation==="UPGRADE"&&b.version===1&&a.version===2,"WORKFLOW_UNREVIEWED_NEW_SCHEMA");
  equal(object,WORKFLOW_CLIENT_NATIVE_FILE_INDEX,"WORKFLOW_UNREVIEWED_NEW_SCHEMA");
 }
 const statusAdded=added.filter(object=>object.name!==WORKFLOW_CLIENT_NATIVE_FILE_INDEX.name);
 if(statusAdded.length){
  equal(statusAdded.map(object=>object.name).sort(),[...WORKFLOW_STATUS_OBJECTS].sort(),"WORKFLOW_UNREVIEWED_NEW_SCHEMA");
  equal(addedTables.map(table=>table.name).sort(),[...WORKFLOW_STATUS_TABLES].sort(),"WORKFLOW_NEW_TABLE_SET_INVALID");
  for(const object of statusAdded)fail(WORKFLOW_STATUS_TABLES.includes(object.table),"WORKFLOW_NEW_SCHEMA_SCOPE_INVALID");
 }else fail(addedTables.length===0,"WORKFLOW_NEW_TABLE_SET_INVALID");
 if(operation==="RECOVERY"){
  fail(b.version===2&&b.eligibleFileCount===0&&added.length===0,"RECOVERY_SCHEMA_TRANSFORMATION_FORBIDDEN");
  assertSupportWorkflowSnapshot(before,after);
 }
 return Object.freeze({verified:true,store:"SUPPORT_SESSION_DB",operation,beforeVersion:b.version,afterVersion:2,
  sourceIdentity:Object.freeze({...evidence.source.identity}),beforeDigest:before.digest,afterDigest:after.digest,
  beforeSchemaDigest:before.schemaDigest,afterSchemaDigest:after.schemaDigest,
  eligibleFileCount:b.eligibleFileCount,addedTables:Object.freeze(addedTables.map(table=>table.name).sort()),
  evidenceSha256:amendment.evidenceSha256,nativeOperations:0,existingRecordsPreserved:true});
}
/** Separate SELECT-only legacy application-store snapshot; auth sessions are not timer sessions. */
export function captureSupportApplicationSnapshot(db,{maxRows=1000000}={}){
 fail(db?.prepare&&Number.isSafeInteger(maxRows)&&maxRows>0&&maxRows<=1000000,"APPLICATION_SNAPSHOT_INVALID");
 const rows=db.prepare("PRAGMA quick_check").all();
 fail(rows.length===1&&Object.values(rows[0])[0]==="ok","APPLICATION_STORE_INTEGRITY_FAILED");
 const objects=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' OR name='sqlite_sequence' ORDER BY type,name").all();
 fail(objects.length<=2048,"APPLICATION_SCHEMA_BOUND_EXCEEDED");
 const canonical=value=>typeof value==="bigint"?["integer",value.toString()]:
  value instanceof Uint8Array?["blob",Buffer.from(value).toString("base64")]:
  Array.isArray(value)?value.map(canonical):value&&typeof value==="object"?
   Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
 const hash=value=>sha(JSON.stringify(canonical(value))),quote=value=>'"'+value.replaceAll('"','""')+'"';
 const tables=[];let total=0,bytes=0;
 for(const object of objects.filter(object=>object.type==="table")){
  fail(!/^CREATE\s+VIRTUAL\s+TABLE/i.test(object.sql||""),"APPLICATION_SCHEMA_UNSUPPORTED");
  const columns=db.prepare("PRAGMA table_info("+quote(object.name)+")").all();
  const stmt=db.prepare("SELECT * FROM "+quote(object.name));stmt.setReadBigInts(true);
  const values=[];for(const row of stmt.iterate()){
   const body=JSON.stringify(canonical(row));bytes+=Buffer.byteLength(body);total++;
   fail(total<=maxRows&&bytes<=67108864,"APPLICATION_SNAPSHOT_BOUND_EXCEEDED");values.push(sha(body));
  }
  tables.push({name:object.name,count:values.length,columnsSha256:hash(columns),rowsSha256:hash(values.sort())});
 }
 return Object.freeze({version:1,readOnly:true,businessRowsEmitted:false,objectsSha256:hash(objects),
  tables,rows:total,digest:hash([objects,tables])});
}

/** Pure admission of one additive Assistant reference. No secret reads or activation.
 * The caller supplies bytes from the existing sealed, owner-checked files. Full
 * runtime equality still excludes every unrelated reference, scope or service change.
 */
export function validateSupportAssistantReferenceAmendment({upgrade,review,old,newer,configurationBytes,preflightBytes,
 configurationUid,configurationMode,preflightUid,preflightMode},now=Date.now()){
 const amendment=assistantAmendmentShape(upgrade?.assistantReferenceAmendment,upgrade);
 equal(review?.assistantReferenceAmendment,amendment,"ASSISTANT_REVIEW_NOT_BOUND");
 fail(review?.approved===true&&review.sourceRevision===upgrade.sourceRevision&&review.buildId===upgrade.buildId&&
  review.artifactId===upgrade.artifactId,"ASSISTANT_REVIEW_NOT_BOUND");
 fail((old?.configurationReferences?.[ASSISTANT_REFERENCE]??null)===null&&
  newer?.configurationReferences?.[ASSISTANT_REFERENCE]===amendment.nextReference,"ASSISTANT_ADDITION_ONLY");
 fail(old.nativeScope?.erpSite===ASSISTANT_SCOPE.erpSite&&newer.nativeScope?.erpSite===ASSISTANT_SCOPE.erpSite,
  "ASSISTANT_ERP_SCOPE_INVALID");
 fail(configurationUid===999&&[0o400,0o600].includes(configurationMode)&&preflightUid===0&&[0o400,0o600].includes(preflightMode),
  "ASSISTANT_EVIDENCE_OWNER_INVALID");
 fail(Buffer.isBuffer(configurationBytes)&&configurationBytes.length>0&&configurationBytes.length<=65536&&
  sha(configurationBytes)===amendment.configurationSha256,"ASSISTANT_CONFIGURATION_HASH_MISMATCH");
 fail(Buffer.isBuffer(preflightBytes)&&preflightBytes.length>0&&preflightBytes.length<=65536&&
  sha(preflightBytes)===amendment.preflightSha256,"ASSISTANT_PREFLIGHT_HASH_MISMATCH");
 let configuration,preflight;
 try{configuration=JSON.parse(configurationBytes.toString("utf8"));preflight=JSON.parse(preflightBytes.toString("utf8"));}
 catch{fail(false,"ASSISTANT_EVIDENCE_JSON_INVALID");}
 equal(configuration,{version:1,environment:"PRODUCTION",reviewed:true,...ASSISTANT_SCOPE,
  reviewId:"support-assistant-master-20261204",expiresAt:newer.expiresAt},"ASSISTANT_CONFIGURATION_SCOPE_INVALID");
 fail(Number.isFinite(now)&&Number.isFinite(Date.parse(configuration.expiresAt))&&Date.parse(configuration.expiresAt)>now,
  "ASSISTANT_CONFIGURATION_EXPIRED");
 const observed=Date.parse(preflight?.capturedAt);
 fail(Number.isFinite(observed)&&observed<=now&&now-observed<=24*60*60*1000,"ASSISTANT_PREFLIGHT_STALE");
 equal(preflight,{version:1,purpose:"SUPPORT_ASSISTANT_EXISTING_RELAY_PREFLIGHT",...ASSISTANT_SCOPE,
  priorSourceRevision:upgrade.prior.sourceRevision,capturedAt:preflight.capturedAt,runtimeUser:"mcpdev",runtimeUid:999,
  readOnly:true,credentialsCopied:false,credentialContentsOutput:false,servicesChanged:false,promptsSent:0,messagesSent:0,
  accountHttpStatus:200,accountEndpointVerified:true,projectsHttpStatus:200,projectCatalogComplete:true,
  approvedMasterProjectMatched:true,accountScopeMatches:true},"ASSISTANT_PREFLIGHT_SCOPE_INVALID");
 const expected=expectedUpgradeConfiguration(old,newer,upgrade);
 expected.configurationReferences[ASSISTANT_REFERENCE]=amendment.nextReference;
 equal(expected,newer,"UNREVIEWED_CONFIGURATION_CHANGE");
 fail(upgrade.referenceHashes?.[amendment.nextReference]===amendment.configurationSha256&&
  !Object.hasOwn(upgrade.prior.referenceHashes||{},amendment.nextReference),"ASSISTANT_REFERENCE_HASH_NOT_BOUND");
 return Object.freeze({referenceKey:ASSISTANT_REFERENCE,previousReference:null,nextReference:amendment.nextReference,
  configurationSha256:amendment.configurationSha256,preflightPath:amendment.preflightPath,
  preflightSha256:amendment.preflightSha256,projectId:ASSISTANT_SCOPE.projectId,namespace:ASSISTANT_SCOPE.namespace});
}



const WHATSAPP_REFERENCE="messagingConfigurationFile";
const WHATSAPP_SITE="https://erp.abit.ai";
const WHATSAPP_ENDPOINT="http://127.0.0.1:18789/tools/invoke";
const WHATSAPP_CREDENTIAL=CONFIG+"/support-openclaw-gateway.token";
const WHATSAPP_TEMPLATE_VERSION="support-admin-ticket-created-v1";
const WHATSAPP_TEMPLATE_TEXT=["ABiT Support — New client ticket","Ticket: {{payload.taskId}}",
 "Client: {{payload.customer}}","Project: {{payload.projectId}}","Subject: {{payload.subject}}",
 "Priority: {{payload.priority}}","Review: https://support.abit.ai/#support-portal/ADMIN"].join("\n");
const exactKeys=(value,keys)=>value&&typeof value==="object"&&!Array.isArray(value)&&
 Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
function whatsappAmendmentShape(amendment,upgrade){
 const keys=["version","purpose","referenceKey","previousReference","nextReference","configurationSha256",
  "templatesPath","templatesSha256","preflightPath","preflightSha256"];
 fail(exactKeys(amendment,keys),"WHATSAPP_AMENDMENT_INVALID");
 fail(!Object.hasOwn(upgrade,"assistantReferenceAmendment"),"WHATSAPP_AMENDMENT_COMPOSITION_UNREVIEWED");
 const key=upgrade.buildId+"-"+upgrade.sourceRevision.slice(0,8);
 fail(amendment.version===1&&amendment.purpose==="SUPPORT_WHATSAPP_REFERENCE_ADDITION"&&
  amendment.referenceKey===WHATSAPP_REFERENCE&&amendment.previousReference===null&&
  amendment.nextReference===CONFIG+"/support-whatsapp-"+key+".json","WHATSAPP_REFERENCE_SCOPE_INVALID");
 fail(amendment.templatesPath===CONFIG+"/support-whatsapp-templates-"+key+".json"&&
  amendment.preflightPath===EVIDENCE+"/support-whatsapp-preflight-"+key+".json","WHATSAPP_EVIDENCE_PATH_INVALID");
 for(const key of ["configurationSha256","templatesSha256","preflightSha256"])
  fail(digest(amendment[key]),"WHATSAPP_EVIDENCE_HASH_REQUIRED");
 return amendment;
}

/** Public fields only. Whole-row hash binds private settings metadata without echoing it. */
export function validateSupportWhatsAppPausedSettings(value){
 fail(exactKeys(value,["erpSite","revision","whatsappEnabled","emailEnabled","workerEnabled","rowSha256"])&&
  value.erpSite===WHATSAPP_SITE&&Number.isSafeInteger(value.revision)&&value.revision>0&&
  value.whatsappEnabled===false&&value.emailEnabled===false&&value.workerEnabled===false&&digest(value.rowSha256),
  "WHATSAPP_SETTINGS_NOT_PAUSED");
 return Object.freeze({...value});
}

/** Pure review of one outbound WhatsApp reference addition. No secret/network/state access.
 * The sealed preflight is actual owner evidence, never proof inferred from account labels.
 * Ordinary Admin switches remain off; this does not send or grant native role permissions.
 */
export function validateSupportWhatsAppReferenceAmendment({upgrade,review,old,newer,
 configurationBytes,templatesBytes,preflightBytes,configurationUid,configurationMode,
 templatesUid,templatesMode,preflightUid,preflightMode},now=Date.now()){
 const amendment=whatsappAmendmentShape(upgrade?.messagingReferenceAmendment,upgrade);
 equal(review?.messagingReferenceAmendment,amendment,"WHATSAPP_REVIEW_NOT_BOUND");
 fail(review?.approved===true&&review.sourceRevision===upgrade.sourceRevision&&review.buildId===upgrade.buildId&&
  review.artifactId===upgrade.artifactId,"WHATSAPP_REVIEW_NOT_BOUND");
 fail((old?.configurationReferences?.[WHATSAPP_REFERENCE]??null)===null&&
  newer?.configurationReferences?.[WHATSAPP_REFERENCE]===amendment.nextReference,"WHATSAPP_ADDITION_ONLY");
 fail(old.nativeScope?.erpSite===WHATSAPP_SITE&&newer.nativeScope?.erpSite===WHATSAPP_SITE,"WHATSAPP_ERP_SCOPE_INVALID");
 fail(configurationUid===999&&templatesUid===999&&preflightUid===0&&
  [configurationMode,templatesMode,preflightMode].every(mode=>[0o400,0o600].includes(mode)),"WHATSAPP_EVIDENCE_OWNER_INVALID");
 for(const [bytes,hash,code]of [[configurationBytes,amendment.configurationSha256,"WHATSAPP_CONFIGURATION_HASH_MISMATCH"],
  [templatesBytes,amendment.templatesSha256,"WHATSAPP_TEMPLATES_HASH_MISMATCH"],
  [preflightBytes,amendment.preflightSha256,"WHATSAPP_PREFLIGHT_HASH_MISMATCH"]])
  fail(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=65536&&sha(bytes)===hash,code);
 let configuration,templates,preflight;
 try{
  const decode=bytes=>JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes));
  configuration=decode(configurationBytes);templates=decode(templatesBytes);preflight=decode(preflightBytes);
 }catch{fail(false,"WHATSAPP_EVIDENCE_JSON_INVALID");}
 const envelopeKeys=["version","application","environment","erpSite","reviewed","reviewId","reviewedBy","expiresAt"];
 fail(exactKeys(configuration,[...envelopeKeys,"templatesRef","recipientSource","secretRefs","whatsapp",
  "dispatchEnabled","dispatchApproval","worker"]),"WHATSAPP_CONFIGURATION_SCOPE_INVALID");
 const envelope={version:1,application:"support",environment:"PRODUCTION",erpSite:WHATSAPP_SITE,reviewed:true,
  reviewId:configuration.reviewId,reviewedBy:configuration.reviewedBy,expiresAt:configuration.expiresAt};
 fail(exactIdentifier(envelope.reviewId)&&exactIdentifier(envelope.reviewedBy)&&
  Number.isFinite(now)&&Number.isFinite(Date.parse(envelope.expiresAt))&&Date.parse(envelope.expiresAt)>now&&
  Date.parse(envelope.expiresAt)<=Date.parse(newer.expiresAt),"WHATSAPP_CONFIGURATION_EXPIRED");
 const wa=configuration.whatsapp,worker=configuration.worker,policy=worker?.dispatchPolicy;
 fail(wa&&typeof wa.accountId==="string"&&wa.accountId.length<=128&&/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(wa.accountId)&&
  typeof wa.agentId==="string"&&/^[a-z0-9][a-z0-9_-]{0,63}$/.test(wa.agentId)&&
  typeof wa.sessionKey==="string"&&wa.sessionKey.startsWith("agent:"+wa.agentId+":")&&
  /^[a-z0-9][a-z0-9._:-]{0,299}$/.test(wa.sessionKey.slice(("agent:"+wa.agentId+":").length))&&
  !/^(main|global)(:|$)/.test(wa.sessionKey.slice(("agent:"+wa.agentId+":").length)),"WHATSAPP_ROUTING_INVALID");
 fail(exactIdentifier(worker?.workerId),"WHATSAPP_WORKER_INVALID");
 const expectedConfiguration={...envelope,templatesRef:amendment.templatesPath,
  recipientSource:{provider:"ERP_USER_DIRECTORY",reviewed:true,erpSite:WHATSAPP_SITE},
  secretRefs:{"support-openclaw-gateway":{path:WHATSAPP_CREDENTIAL}},
  whatsapp:{provider:"OPENCLAW_GATEWAY_HTTP",reviewed:true,accountVerified:true,accountId:wa.accountId,
   supportRoutingReviewed:true,agentId:wa.agentId,sessionKey:wa.sessionKey,endpoint:WHATSAPP_ENDPOINT,
   gatewayTokenRef:"support-openclaw-gateway",timeoutMs:10000},
  dispatchEnabled:true,dispatchApproval:{reviewed:true,reviewId:envelope.reviewId,expiresAt:envelope.expiresAt,allAuthorizedRecipients:true},
  worker:{enabled:true,reviewed:true,ownershipReviewed:true,workerId:worker.workerId,expiresAt:envelope.expiresAt,
   intervalMs:5000,leaseMs:120000,batchSize:20,dispatchPolicy:{
    version:1,application:"support",environment:"PRODUCTION",erpSite:WHATSAPP_SITE,reviewed:true,
    reviewId:envelope.reviewId,notBeforeMs:policy?.notBeforeMs,allowedKinds:["TICKET_CREATED"],channels:["whatsapp"]}}};
 equal(configuration,expectedConfiguration,"WHATSAPP_CONFIGURATION_SCOPE_INVALID");
 equal(templates,{...envelope,templates:{TICKET_CREATED:{whatsapp:{
  version:WHATSAPP_TEMPLATE_VERSION,textBody:WHATSAPP_TEMPLATE_TEXT}}}},"WHATSAPP_TEMPLATE_SCOPE_INVALID");
 const captured=Date.parse(preflight?.capturedAt),prepared=Date.parse(upgrade.preparedAt),cutoff=policy.notBeforeMs;
 fail(Number.isFinite(captured)&&captured<=now&&now-captured<=15*60*1000&&captured>=prepared,"WHATSAPP_PREFLIGHT_STALE");
 fail(Number.isSafeInteger(cutoff)&&cutoff>0&&cutoff>=captured&&cutoff>=prepared&&cutoff<=now&&
  cutoff<Date.parse(envelope.expiresAt),"WHATSAPP_ACTIVATION_CUTOFF_INVALID");
 const settings=validateSupportWhatsAppPausedSettings(preflight?.settings);
 const credential=preflight?.credentialReference,ownership=preflight?.workerOwnership;
 fail([0o400,0o600].includes(credential?.mode),"WHATSAPP_CREDENTIAL_CUSTODY_INVALID");
 fail(ownership&&(ownership.priorWorkerId===null||ownership.priorWorkerId===worker.workerId),"WHATSAPP_WORKER_OWNER_CHANGED");
 equal(preflight,{version:1,purpose:"SUPPORT_WHATSAPP_EXISTING_GATEWAY_PREFLIGHT",
  application:"support",environment:"PRODUCTION",erpSite:WHATSAPP_SITE,
  sourceRevision:upgrade.sourceRevision,buildId:upgrade.buildId,artifactId:upgrade.artifactId,
  priorSourceRevision:upgrade.prior.sourceRevision,capturedAt:preflight.capturedAt,
  configurationSha256:amendment.configurationSha256,templatesSha256:amendment.templatesSha256,
  runtimeUser:"mcpdev",runtimeUid:999,readOnly:true,credentialsCopied:false,credentialContentsOutput:false,
  servicesChanged:false,messagesSent:0,nativeWrites:0,endpoint:WHATSAPP_ENDPOINT,accountId:wa.accountId,
  account:{enabled:true,configured:true,linked:true,running:true,connected:true,lastError:null},
  routing:{reviewed:true,agentId:wa.agentId,sessionKey:wa.sessionKey,application:"support",supportOnly:true},
  credentialReference:{path:WHATSAPP_CREDENTIAL,uid:999,mode:credential.mode,privateRegularFile:true,
   runtimeReadable:true,approvedForSupport:true},
  workerOwnership:{reviewed:true,workerId:worker.workerId,priorWorkerId:ownership.priorWorkerId,activeConsumers:0},
  settings},"WHATSAPP_PREFLIGHT_SCOPE_INVALID");
 const expected=expectedUpgradeConfiguration(old,newer,upgrade);
 expected.configurationReferences[WHATSAPP_REFERENCE]=amendment.nextReference;
 equal(expected,newer,"UNREVIEWED_CONFIGURATION_CHANGE");
 fail(upgrade.referenceHashes?.[amendment.nextReference]===amendment.configurationSha256&&
  !Object.hasOwn(upgrade.prior.referenceHashes||{},amendment.nextReference),"WHATSAPP_REFERENCE_HASH_NOT_BOUND");
 return Object.freeze({referenceKey:WHATSAPP_REFERENCE,previousReference:null,nextReference:amendment.nextReference,
  configurationSha256:amendment.configurationSha256,templatesPath:amendment.templatesPath,
  templatesSha256:amendment.templatesSha256,preflightPath:amendment.preflightPath,preflightSha256:amendment.preflightSha256,
  credentialMode:credential.mode,settings,notBeforeMs:cutoff,configurationStaged:true,dispatchEnabled:false,
  nativeAcceptanceVerified:false});
}

const STOPPED_PRECISION_PURPOSE="SUPPORT_STOPPED_NATIVE_SAVE_PRECISION";
const exactIdentifier=value=>typeof value==="string"&&value.length>0&&value.length<=180&&
 value===value.trim()&&!/[\u0000-\u001f\u007f]/u.test(value);
const canonicalValue=value=>Array.isArray(value)?value.map(canonicalValue):
 value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonicalValue(value[key])])):value;
export const supportStoppedSaveRowSha256=value=>sha(Buffer.from(JSON.stringify(canonicalValue(value))));
function stoppedPrecisionShape(value,upgrade){
 const keys=["version","purpose","erpSite","erpUser","sessionId","timesheetId","evidencePath","evidenceSha256",
  "sessionRowSha256","saveRowSha256","frozenBodySha256","nativeDocumentSha256","candidateVerifierSha256"];
 fail(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&
  keys.every(key=>Object.hasOwn(value,key)),"STOPPED_SAVE_EXCEPTION_INVALID");
 fail(value.version===1&&value.purpose===STOPPED_PRECISION_PURPOSE&&value.erpSite==="https://erp.abit.ai"&&
  exactIdentifier(value.erpUser)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.sessionId||"")&&
  exactIdentifier(value.timesheetId),"STOPPED_SAVE_SCOPE_INVALID");
 fail(value.evidencePath===EVIDENCE+"/support-stopped-save-precision-"+upgrade.buildId+"-"+upgrade.sourceRevision.slice(0,8)+".json",
  "STOPPED_SAVE_EVIDENCE_PATH_INVALID");
 for(const key of keys.filter(key=>key.endsWith("Sha256")))fail(digest(value[key]),"STOPPED_SAVE_HASH_REQUIRED");
 return value;
}

/** Pure, source-bound admission for one stopped native-saved precision mismatch.
 * This does not acknowledge a Timesheet, mutate a ledger, replay a save, or
 * dispatch any ERP request. The sealed preflight contains only fresh GET proof.
 * Production supplies the verifier from the reviewed candidate artifact.
 */
export function validateSupportStoppedSavedPrecisionException({upgrade,review,evidenceBytes,evidenceUid,evidenceMode,
 candidateVerifierSha256,verifyCandidate},now=Date.now()){
 const allowance=stoppedPrecisionShape(upgrade?.stoppedSavedPrecisionException,upgrade);
 equal(review?.stoppedSavedPrecisionException,allowance,"STOPPED_SAVE_REVIEW_NOT_BOUND");
 fail(review?.approved===true&&review.sourceRevision===upgrade.sourceRevision&&review.buildId===upgrade.buildId&&
  review.artifactId===upgrade.artifactId,"STOPPED_SAVE_REVIEW_NOT_BOUND");
 fail(evidenceUid===0&&[0o400,0o600].includes(evidenceMode),"STOPPED_SAVE_EVIDENCE_OWNER_INVALID");
 fail(Buffer.isBuffer(evidenceBytes)&&evidenceBytes.length>0&&evidenceBytes.length<=262144&&
  sha(evidenceBytes)===allowance.evidenceSha256,"STOPPED_SAVE_EVIDENCE_HASH_MISMATCH");
 let evidence;try{evidence=JSON.parse(evidenceBytes.toString("utf8"));}catch{fail(false,"STOPPED_SAVE_EVIDENCE_JSON_INVALID");}
 const keys=["version","purpose","capturedAt","expiresAt","erpSite","erpUser","sessionId","timesheetId",
  "sourceRevision","buildId","artifactDigest","priorSourceRevision","priorBuildId","ledger",
  "readOnly","nativeWrites","databaseWrites","servicesChanged","nativeRead","nativeLookup",
  "sessionRow","saveRow","nativeDocumentJson","candidateVerifierSha256","candidateVerificationAccepted","priorVerificationAccepted"];
 fail(evidence&&typeof evidence==="object"&&!Array.isArray(evidence)&&Object.keys(evidence).length===keys.length&&
  keys.every(key=>Object.hasOwn(evidence,key)),"STOPPED_SAVE_EVIDENCE_SHAPE_INVALID");
 fail(evidence.version===1&&evidence.purpose===STOPPED_PRECISION_PURPOSE&&
  evidence.sourceRevision===upgrade.sourceRevision&&evidence.buildId===upgrade.buildId&&
  evidence.artifactDigest===upgrade.artifactDigest&&evidence.priorSourceRevision===upgrade.prior.sourceRevision&&
  evidence.priorBuildId===upgrade.prior.buildId&&evidence.erpSite===allowance.erpSite&&evidence.erpUser===allowance.erpUser&&
  evidence.sessionId===allowance.sessionId&&evidence.timesheetId===allowance.timesheetId&&
  evidence.readOnly===true&&evidence.nativeWrites===0&&evidence.databaseWrites===0&&evidence.servicesChanged===0&&
  evidence.candidateVerificationAccepted===true&&evidence.priorVerificationAccepted===false,"STOPPED_SAVE_EVIDENCE_SCOPE_INVALID");
 equal(evidence.ledger,{path:upgrade.ledger.path,ledgerId:upgrade.ledger.ledgerId,writerId:upgrade.ledger.writerId,
  identity:upgrade.ledger.identity,ownerIdentity:upgrade.ledger.ownerIdentity},"STOPPED_SAVE_LEDGER_SCOPE_INVALID");
 fail(exactIdentifier(evidence.ledger.ledgerId)&&exactIdentifier(evidence.ledger.writerId)&&
  evidence.ledger.identity&&evidence.ledger.ownerIdentity,"STOPPED_SAVE_LEDGER_SCOPE_INVALID");
 const captured=Date.parse(evidence.capturedAt),deadline=Date.parse(evidence.expiresAt);
 fail(Number.isFinite(now)&&Number.isFinite(captured)&&Number.isFinite(deadline)&&captured<=now&&now<deadline&&
  deadline>captured&&deadline-captured<=30*60*1000&&now-captured<=30*60*1000,"STOPPED_SAVE_EVIDENCE_STALE");
 equal(evidence.nativeRead,{method:"GET",doctype:"Timesheet",name:allowance.timesheetId,httpStatus:200},"STOPPED_SAVE_NATIVE_READ_INVALID");
 const session=evidence.sessionRow,saveRow=evidence.saveRow;
 fail(session&&saveRow&&supportStoppedSaveRowSha256(session)===allowance.sessionRowSha256&&
  supportStoppedSaveRowSha256(saveRow)===allowance.saveRowSha256,"STOPPED_SAVE_ROW_HASH_MISMATCH");
 fail(session.id===allowance.sessionId&&session.user===allowance.erpUser&&session.status==="needs_review"&&
  session.active_since_ms===null&&session.timesheet===null&&session.error_code==="NATIVE_TIME_MISMATCH"&&
  Number.isSafeInteger(session.started_ms)&&Number.isSafeInteger(session.ended_ms)&&
  session.started_ms>=0&&session.ended_ms>session.started_ms&&session.ended_ms<=captured&&
  Number.isSafeInteger(session.elapsed_ms)&&session.elapsed_ms>0&&session.elapsed_ms%1000===0&&
  session.elapsed_ms===session.ended_ms-session.started_ms,"STOPPED_SAVE_SESSION_NOT_STOPPED");
 fail(saveRow.session_id===session.id&&saveRow.erp_site===allowance.erpSite&&saveRow.erp_user===allowance.erpUser&&
  saveRow.state==="UNCERTAIN"&&saveRow.timesheet===allowance.timesheetId&&
  Number.isSafeInteger(saveRow.seconds)&&saveRow.seconds*1000===session.elapsed_ms&&
  exactIdentifier(saveRow.correlation)&&typeof saveRow.body_json==="string"&&
  sha(Buffer.from(saveRow.body_json))===saveRow.body_hash&&saveRow.body_hash===allowance.frozenBodySha256,
  "STOPPED_SAVE_INTENT_INVALID");
 equal(evidence.nativeLookup,{method:"GET",doctype:"Timesheet",
  filters:[["Timesheet Detail","description","like","%"+saveRow.correlation+"%"]],
  httpStatus:200,complete:true,matchingTimesheetIds:[allowance.timesheetId]},"STOPPED_SAVE_NATIVE_MATCH_NOT_UNIQUE");
 fail(typeof evidence.nativeDocumentJson==="string"&&evidence.nativeDocumentJson.length>0&&
  sha(Buffer.from(evidence.nativeDocumentJson))===allowance.nativeDocumentSha256,"STOPPED_SAVE_NATIVE_HASH_MISMATCH");
 let body,nativeSchema,segments,nativeDocument;
 try{body=JSON.parse(saveRow.body_json);nativeSchema=JSON.parse(saveRow.native_schema_json);
  segments=JSON.parse(saveRow.segments_json);nativeDocument=JSON.parse(evidence.nativeDocumentJson);}
 catch{fail(false,"STOPPED_SAVE_FROZEN_JSON_INVALID");}
 fail(body?.doctype==="Timesheet"&&body.docstatus===0&&body.user===allowance.erpUser&&
  Array.isArray(body.time_logs)&&body.time_logs.length===1&&Array.isArray(segments)&&segments.length===1&&
  segments[0].fromMs===session.started_ms&&segments[0].toMs===session.ended_ms&&
  nativeSchema?.erpSite===allowance.erpSite&&Number.isInteger(nativeSchema.hoursPrecision)&&
  nativeSchema.hoursPrecision>=0&&nativeSchema.hoursPrecision<6,"STOPPED_SAVE_FROZEN_SCOPE_INVALID");
 const wanted=body.time_logs[0],actual=nativeDocument?.time_logs?.[0];
 const utc="[Support UTC "+new Date(session.started_ms).toISOString()+" / "+new Date(session.ended_ms).toISOString()+"]";
 fail(wanted.task===session.task&&wanted.project===session.project&&wanted.activity_type===session.activity&&
  wanted.hours===saveRow.seconds/3600&&typeof wanted.description==="string"&&
  wanted.description.split("\n").filter(line=>line===saveRow.correlation).length===1&&
  wanted.description.split("\n").filter(line=>line===utc).length===1,"STOPPED_SAVE_FROZEN_INTERVAL_INVALID");
 fail(candidateVerifierSha256===allowance.candidateVerifierSha256&&evidence.candidateVerifierSha256===candidateVerifierSha256&&
  typeof verifyCandidate==="function","STOPPED_SAVE_CANDIDATE_NOT_BOUND");
 fail(verifyCandidate(nativeDocument,{body,erpUser:allowance.erpUser,nativeSchema},allowance.timesheetId)===true,
  "STOPPED_SAVE_CANDIDATE_REJECTED");
 const actualHours=typeof actual?.hours==="number"||typeof actual?.hours==="string"&&actual.hours.trim()!==""?Number(actual.hours):NaN;
 fail(Number.isFinite(actualHours)&&actualHours===Number(wanted.hours.toFixed(6))&&
  Math.abs(actualHours*3600-wanted.hours*3600)>0.001&&
  Math.abs(actualHours-Number(wanted.hours.toFixed(nativeSchema.hoursPrecision)))>=1e-10,
  "STOPPED_SAVE_NOT_PRECISION_ONLY");
 return Object.freeze({sessionId:allowance.sessionId,timesheetId:allowance.timesheetId,
  evidenceSha256:allowance.evidenceSha256,sessionRowSha256:allowance.sessionRowSha256,
  saveRowSha256:allowance.saveRowSha256,frozenBodySha256:allowance.frozenBodySha256,
  nativeDocumentSha256:allowance.nativeDocumentSha256,candidateVerifierSha256,
  expiresAt:evidence.expiresAt,preserved:true,nativeWrites:0,replayed:false,businessCompletionVerified:false});
}


function recoveryShape(value,upgrade){
 const keys=["version","purpose","originalPlanPath","originalPlanSha256","originalReceiptPath","originalReceiptSha256",
  "installationReceiptPath","installationReceiptSha256","observedBackend","observedBackendUnitSha256","initialState","reconciliationPath","reconciliationSha256"];
 fail(exactKeys(value,keys)&&value.version===1&&value.purpose==="SUPPORT_SCHEMA_COMPATIBLE_RECOVERY"&&
  value.originalPlanPath===PLAN&&digest(value.observedBackendUnitSha256)&&["CANDIDATE","RESTORED_PRIOR"].includes(value.observedBackend)&&
  ["ACTIVE","STOPPED"].includes(value.initialState)&&
  (value.observedBackend!=="RESTORED_PRIOR"||value.initialState==="STOPPED")&&
  value.originalReceiptPath===EVIDENCE+"/production-state-preserving-upgrade-"+upgrade.prior?.buildId+"-"+upgrade.prior?.sourceRevision?.slice(0,8)+".json"&&
  new RegExp("^"+EVIDENCE+"/support-install-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\\.json$").test(value.installationReceiptPath||"")&&
  value.reconciliationPath===EVIDENCE+"/support-state-preserving-recovery-reconciliation-"+upgrade.buildId+"-"+upgrade.sourceRevision.slice(0,8)+".json"&&
  ["originalPlanSha256","originalReceiptSha256","installationReceiptSha256","reconciliationSha256"].every(key=>digest(value[key])),
  "RECOVERY_REVIEW_REQUIRED");
 fail(!Object.hasOwn(upgrade,"assistantReferenceAmendment")&&!Object.hasOwn(upgrade,"messagingReferenceAmendment")&&
  !Object.hasOwn(upgrade,"stoppedSavedPrecisionException"),"RECOVERY_AMENDMENT_FORBIDDEN");
 return value;
}
/** A lower build is admitted only through the original exact reviewed schema-compatible artifact. */
export function validateSupportStatePreservingRecoveryEvidence({upgrade,review,originalPlan,originalReceipt,
 installationReceipt,reconciliation,originalConfiguration,originalRollbackReview}={},now=Date.now()){
 validateStatePreservingRecoveryPlan(upgrade,now);
 const recovery=recoveryShape(upgrade.recovery,upgrade);
 equal(review?.recovery,recovery,"RECOVERY_REVIEW_NOT_BOUND");
 fail(review?.approved===true&&review.recoveryApproved===true&&review.sourceRevision===upgrade.sourceRevision&&
  review.buildId===upgrade.buildId&&review.artifactId===upgrade.artifactId,"RECOVERY_REVIEW_NOT_BOUND");
 // Historical expiry is not renewed. It proves the original approval at its preparation time.
 validateStatePreservingUpgradePlan(originalPlan,Date.parse(originalPlan?.preparedAt));
 for(const key of ["sourceRevision","buildId","releaseRoot","releaseId","configPath","configSha256"])
  equal(upgrade.prior[key],originalPlan[key],"RECOVERY_ORIGINAL_RELEASE_CHANGED");
 equal(upgrade.prior.backendUnitSha256,originalPlan.proposedBackendUnitSha256,"RECOVERY_ORIGINAL_UNIT_CHANGED");
 equal(upgrade.expectedState,originalPlan.expectedState,"RECOVERY_STATE_IDENTITY_CHANGED");
 equal(upgrade.ledger,originalPlan.ledger,"RECOVERY_LEDGER_SCOPE_CHANGED");
 fail(originalConfiguration?.sourceRevision===originalPlan.sourceRevision&&
  originalConfiguration.artifactDigest===originalPlan.artifactDigest&&
  originalConfiguration.releaseId===originalPlan.releaseId,"RECOVERY_ORIGINAL_CONFIG_CHANGED");
 const compatibility=originalConfiguration.deployment?.rollback?.clientIntakeSchemaCompatibility;
 equal(originalRollbackReview?.clientIntakeSchemaCompatibility,compatibility,"RECOVERY_ORIGINAL_REVIEW_CHANGED");
 const approved=compatibility?.recoveryArtifact;
 equal(releaseIdentity(approved),releaseIdentity(upgrade),"RECOVERY_ARTIFACT_NOT_ORIGINALLY_APPROVED");
 fail(approved?.reopenVerified===true&&digest(approved?.testEvidenceSha256),"RECOVERY_ARTIFACT_NOT_ORIGINALLY_APPROVED");
 equal(approved.supportedSchemaVersions,[2],"RECOVERY_ARTIFACT_SCHEMA_UNSUPPORTED");
 for(const key of ["sourceRevision","buildId","artifactId","artifactDigest","configSha256","releaseId"])
  equal(originalReceipt?.[key],originalPlan[key],"RECOVERY_ORIGINAL_RECEIPT_CHANGED");
 fail(originalReceipt.planSha256===recovery.originalPlanSha256&&
  originalReceipt.installationReceiptPath===recovery.installationReceiptPath&&
  ["RECONCILIATION_REQUIRED","LIVE_STATE_PRESERVING_UPGRADE_VERIFIED"].includes(originalReceipt.stage)&&
  originalReceipt.stoppedProof?.verified===true&&originalReceipt.stoppedProof?.zeroWork===true,
  "RECOVERY_ORIGINAL_RECEIPT_CHANGED");
 equal(releaseIdentity(originalReceipt.clientIntakeSchemaRecovery?.recoveryArtifact),releaseIdentity(approved),
  "RECOVERY_ORIGINAL_RECEIPT_CHANGED");
 fail(installationReceipt?.sourceRevision===originalPlan.sourceRevision&&
  installationReceipt.artifactDigest===originalPlan.artifactDigest&&installationReceipt.releaseId===originalPlan.releaseId&&
  installationReceipt.configurationSha256===originalPlan.configSha256&&
  installationReceipt.newUnitSha256===originalPlan.proposedBackendUnitSha256&&
  installationReceipt.previousUnitSha256===originalPlan.prior.backendUnitSha256&&
  installationReceipt.businessDataRestored===false,"RECOVERY_INSTALLATION_NOT_BOUND");
 const observed=recovery.observedBackend==="CANDIDATE"?
  {...originalPlan,backendUnitSha256:originalPlan.proposedBackendUnitSha256}:originalPlan.prior;
 fail(recovery.observedBackendUnitSha256===observed.backendUnitSha256,"RECOVERY_OBSERVED_UNIT_CHANGED");
 const at=Date.parse(reconciliation?.capturedAt),until=Date.parse(reconciliation?.expiresAt);
 fail(reconciliation?.version===1&&reconciliation.purpose==="SUPPORT_STATE_PRESERVING_RECOVERY_RECONCILIATION"&&
  reconciliation.approved===true&&Number.isFinite(at)&&Number.isFinite(until)&&at<=now&&until>now&&
  until-at>0&&until-at<=900000&&at>=Date.parse(upgrade.preparedAt)&&
  reconciliation.originalReceiptSha256===recovery.originalReceiptSha256&&
  reconciliation.installationReceiptSha256===recovery.installationReceiptSha256&&
  reconciliation.initialState===recovery.initialState&&
  reconciliation.observedBackendUnitSha256===observed.backendUnitSha256&&
  reconciliation.observedConfigurationSha256===observed.configSha256&&
  reconciliation.databaseRestore===false&&reconciliation.nativeReplay===false&&
  reconciliation.unresolvedNativeOutcomes===0&&reconciliation.activeUserTime===0&&
  reconciliation.pendingTaskStatusRequests===0&&reconciliation.activeTaskStatusFences===0,
  "RECOVERY_RECONCILIATION_INVALID");
 equal(releaseIdentity(reconciliation.candidate),releaseIdentity(upgrade),"RECOVERY_RECONCILIATION_INVALID");
 equal(releaseIdentity(reconciliation.failedCandidate),releaseIdentity(originalPlan),"RECOVERY_RECONCILIATION_INVALID");
 if(recovery.initialState==="ACTIVE"){
  fail(recovery.observedBackend==="CANDIDATE"&&reconciliation.shutdown===null,"RECOVERY_ACTIVE_STATE_INVALID");
 }else{
  fail(/^[a-f0-9-]{36}$/.test(reconciliation.bootId||"")&&
   /^[1-9][0-9]*$/.test(reconciliation.inactiveEnterTimestampMonotonic||""),"RECOVERY_STOPPED_IDENTITY_REQUIRED");
  const shutdown=reconciliation.shutdown;
  fail(shutdown&&["CURRENT_RELEASE","ORIGINAL_PRESTART"].includes(shutdown.mode)&&
   typeof shutdown.auditId==="string"&&shutdown.auditId.length>0&&digest(shutdown.sha256)&&
   digest(shutdown.ledgerPreservationSha256)&&Number.isSafeInteger(shutdown.observedAtMs)&&shutdown.observedAtMs>=0,
   "RECOVERY_SHUTDOWN_PROOF_REQUIRED");
  if(shutdown.mode==="CURRENT_RELEASE"){
   fail(shutdown.sourceRevision===originalPlan.sourceRevision,"RECOVERY_SHUTDOWN_SCOPE_CHANGED");
  }else{
   fail(shutdown.sourceRevision===originalPlan.prior.sourceRevision&&
    originalReceipt.stage==="RECONCILIATION_REQUIRED"&&
    ["UPGRADING_SAME_LEDGER_SOURCE","VERIFYING_PRESERVED_TIMER_OWNERSHIP"].includes(originalReceipt.failedStage)&&
    originalReceipt.transportVerified!==true&&originalReceipt.productionVerified!==true&&
    originalReceipt.unchangedPriorIngressRestored!==true&&
    originalReceipt.workflowBefore?.digest&&originalReceipt.applicationBefore?.digest,
    "RECOVERY_PRESTART_STATE_UNPROVEN");
   const proof=originalReceipt.stoppedProof;
   fail(proof.shutdownQuiescenceVerified===true&&proof.shutdownQuiescence?.auditId===shutdown.auditId&&
    proof.shutdownQuiescence.sha256===shutdown.sha256&&proof.shutdownQuiescence.observedAtMs===shutdown.observedAtMs&&
    proof.ledger?.preservationSha256===shutdown.ledgerPreservationSha256,"RECOVERY_PRESTART_STATE_UNPROVEN");
  }
 }
 return Object.freeze({verified:true,sourceRevision:upgrade.sourceRevision,buildId:upgrade.buildId,
  artifactDigest:upgrade.artifactDigest,initialState:recovery.initialState,observedBackend:recovery.observedBackend,
  observedBackendUnitSha256:observed.backendUnitSha256,observedConfigurationSha256:observed.configSha256,
  originalPlanSha256:recovery.originalPlanSha256,originalReceiptSha256:recovery.originalReceiptSha256,
  installationReceiptSha256:recovery.installationReceiptSha256,reconciliationSha256:recovery.reconciliationSha256,
  databaseRestore:false,nativeReplay:false,postCutoverStateMustBePreserved:true});
}

/** Pure plan admission for Azure review tests; importing this module performs no I/O. */
function validateReleasePlan(value,now,recovery=false){
 fail(value&&value.version===2&&value.purpose===(recovery?"SUPPORT_STATE_PRESERVING_RECOVERY":"SUPPORT_STATE_PRESERVING_UPGRADE")&&value.approved===true,"UPGRADE_PLAN_INVALID");
 const source=value.sourceRevision,prior=value.prior,suffix=typeof source==="string"?source.slice(0,8):"";
 fail(/^[a-f0-9]{40}$/.test(source||"")&&prior&&/^[a-f0-9]{40}$/.test(prior.sourceRevision||"")&&source!==prior.sourceRevision&&
  Number.isSafeInteger(value.buildId)&&Number.isSafeInteger(prior.buildId)&&prior.buildId>0&&value.buildId>0&&
  (recovery?value.buildId<prior.buildId:value.buildId>prior.buildId)&&
  Number.isSafeInteger(value.artifactId)&&value.artifactId>0&&digest(value.artifactDigest),"UPGRADE_IDENTITIES_INVALID");
 const priorSuffix=prior.sourceRevision.slice(0,8);
 fail(value.releaseRoot==="/opt/abit-support/releases/build-"+value.buildId+"-"+suffix&&
  new RegExp("^support-prod-[0-9]{8}-"+suffix+"$").test(value.releaseId||"")&&
  value.configPath===CONFIG+"/support-production-runtime-"+suffix+".json"&&
  value.clientScopePath===CONFIG+"/support-client-scope-"+suffix+".json"&&
  value.timerConfigurationPath===CONFIG+"/support-devpulse-timer-"+suffix+".json","UPGRADE_PATH_INVALID");
 fail(prior.releaseRoot==="/opt/abit-support/releases/build-"+prior.buildId+"-"+priorSuffix&&
  prior.configPath===CONFIG+"/support-production-runtime-"+priorSuffix+".json"&&
  new RegExp("^support-prod-[0-9]{8}-"+priorSuffix+"$").test(prior.releaseId||""),"PRIOR_RELEASE_INVALID");
 const key=value.buildId+"-"+suffix;
 fail(value.validationPath===EVIDENCE+"/final-validation-"+value.buildId+".json"&&
  value.reviewPath===EVIDENCE+(recovery?"/support-state-preserving-recovery-review-":"/support-state-preserving-review-")+key+".json"&&
  value.rollbackReviewPath===EVIDENCE+(recovery?"/support-state-preserving-recovery-rollback-review-":"/support-state-preserving-rollback-review-")+key+".json"&&
  value.upgradeHelperPath===CONTROL+"/support-state-preserving-upgrade.mjs"&&
  value.controllerDropInPath==="/etc/systemd/system/abit-support-release-production.service.d/20-upgrade.conf","REVIEW_PATH_INVALID");
 for(const name of ["configSha256","validationSha256","reviewSha256","rollbackReviewSha256","upgradeHelperSha256",
  "controllerUnitSha256","controllerDropInSha256","proposedBackendUnitSha256","publicationSha256","candidateVerifierSha256","candidateInstallerSha256"])fail(digest(value[name]),"UPGRADE_HASH_REQUIRED");
 for(const name of ["configSha256","backendUnitSha256","transportUnitSha256","retirementUnitSha256"])fail(digest(prior[name]),"PRIOR_HASH_REQUIRED");
 fail(Number.isFinite(now)&&Number.isFinite(Date.parse(value.preparedAt))&&Date.parse(value.preparedAt)<=now&&
  Number.isFinite(Date.parse(value.expiresAt))&&Date.parse(value.expiresAt)>now&&
  Date.parse(value.expiresAt)-Date.parse(value.preparedAt)<=24*60*60*1000,"REVIEW_EXPIRED_OR_INVALID");
 fail(Number.isSafeInteger(value.validationRequirements?.minimumPassedTests)&&value.validationRequirements.minimumPassedTests>=1078&&
  Number.isSafeInteger(value.validationRequirements.minimumScreenshots)&&value.validationRequirements.minimumScreenshots>=28,"VALIDATION_REQUIREMENTS_INVALID");
 const pub=value.preservedPublication;
 fail(pub&&/^[a-f0-9]{40}$/.test(pub.sourceRevision||"")&&Number.isSafeInteger(pub.buildId)&&pub.buildId>0&&
  value.publicationPath===EVIDENCE+"/support-apps-publication-"+pub.buildId+"-"+pub.sourceRevision.slice(0,8)+".json"&&
  value.appRoot==="/opt/abit-support/releases/apps-"+pub.buildId+"-"+pub.sourceRevision.slice(0,8),"PRESERVED_PACKAGE_BINDING_INVALID");
 fail(value.ledger?.path===TIME+"/timelog.sqlite"&&value.ledger.initializeOwnerLock===false&&digest(value.ledger.fenceReceiptSha256),"LEDGER_SCOPE_INVALID");
 workflowMigrationShape(value.workflowMigration,value);
 if(recovery){recoveryShape(value.recovery,value);publicationPreservationShape(value.publicationPreservation,value);
  fail(!Object.hasOwn(value,"publicationReferenceAmendment"),"RECOVERY_PUBLICATION_CHANGE_FORBIDDEN");
 }else{fail(!Object.hasOwn(value,"recovery"),"RECOVERY_MODE_REQUIRED");fail(!Object.hasOwn(value,"publicationPreservation"),"RECOVERY_MODE_REQUIRED");}
 if(Object.hasOwn(value,"publicationReferenceAmendment"))publicationAmendmentShape(value.publicationReferenceAmendment,value);
 if(Object.hasOwn(value,"taskStatusOperationAmendment"))taskStatusAmendmentShape(value.taskStatusOperationAmendment,value);
 if(Object.hasOwn(value,"assistantReferenceAmendment"))assistantAmendmentShape(value.assistantReferenceAmendment,value);
 if(Object.hasOwn(value,"messagingReferenceAmendment"))whatsappAmendmentShape(value.messagingReferenceAmendment,value);
 if(Object.hasOwn(value,"stoppedSavedPrecisionException"))stoppedPrecisionShape(value.stoppedSavedPrecisionException,value);
 return Object.freeze({sourceRevision:source,buildId:value.buildId,priorSourceRevision:prior.sourceRevision,priorBuildId:prior.buildId});
}

export function validateStatePreservingUpgradePlan(value,now=Date.now()){return validateReleasePlan(value,now,false);}
export function validateStatePreservingRecoveryPlan(value,now=Date.now()){return validateReleasePlan(value,now,true);}

const ctl=(...args)=>execFileSync("/usr/bin/systemctl",args,{encoding:"utf8",timeout:60000,stdio:["ignore","pipe","pipe"]}).trim();
const prop=(unit,key)=>ctl("show",unit,"--property="+key,"--value");
function save(path,value,mode=0o600){const next=path+".next";writeFileSync(next,JSON.stringify(value,null,2)+"\n",{flag:"wx",mode});chmodSync(next,mode);renameSync(next,path);}
let plan,privatePath,transportsStopped=false,backendStopAttempted=false,activePlanPath=PLAN,recoveryContext=null;
const isRecovery=()=>plan?.purpose==="SUPPORT_STATE_PRESERVING_RECOVERY";
const result={version:1,evidenceKind:"SUPPORT_STATE_PRESERVING_UPGRADE",startedAt:new Date().toISOString(),stage:"PREPARING",
 productionVerified:false,stateReimported:false,applicationsReseeded:false,capabilitiesExpanded:false,allowedOperationAdditions:[],allowedOperationRemovals:[],
 automaticOldWriterRestart:false,automaticDatabaseRestore:false,automaticOldOriginRestart:false,nativePortalWorkflowAccepted:false,
 authenticatedClientUiAccepted:false,fullAcceptanceComplete:false,newRehearsalClaimed:false};
const persist=()=>{if(privatePath)save(privatePath,result);};
function releaseCustody(root){
 let count=0;
 const visit=path=>{const st=lstatSync(path);fail(realpathSync(path)===path&&!st.isSymbolicLink()&&st.uid===0&&(st.mode&0o022)===0,"RELEASE_CUSTODY_CHANGED");
  if(st.isDirectory()){for(const entry of readdirSync(path,{withFileTypes:true})){fail(++count<=10000,"RELEASE_ENTRY_BOUND_EXCEEDED");visit(path+"/"+entry.name);}}
  else fail(st.isFile()&&st.nlink===1&&(st.mode&0o222)===0,"RELEASE_FILE_MUTABLE_OR_LINKED");
 };
 visit(root);
}
function stateIdentity(){const files={};for(const name of ["portal.sqlite","sessions.sqlite",".support-production-state.json"]){
 const path=STATE+"/"+name,s=file(path,999,true);files[name]={device:String(s.dev),inode:String(s.ino),uid:s.uid};if(name.startsWith("."))files[name].sha256=sha(readFileSync(path));}
 const marker=json(STATE+"/.support-production-state.json",999);
 fail(marker.stateId==="support-production-primary-20261203"&&marker.stateRoot===STATE&&marker.applicationDbPath===STATE+"/portal.sqlite"&&marker.sessionDbPath===STATE+"/sessions.sqlite","STATE_MARKER_CHANGED");
 return {files,stateId:marker.stateId};
}
async function health(origin,expected,attempts=1){let last;for(let n=0;n<attempts;n++){let status=null;try{
 const r=await fetch(origin+"/api/health",{redirect:"error",signal:AbortSignal.timeout(10000)});status=r.status;const text=await r.text();
 fail(text.length<=32768,"HEALTH_TOO_LARGE");const b=JSON.parse(text);
 fail(r.ok&&b.ok===true&&b.runtime?.sourceRevision===expected.sourceRevision&&b.runtime.releaseId===expected.releaseId&&String(b.runtime.buildId)===String(expected.buildId)&&b.runtime.timerMode==="PRODUCTION_HANDOFF"&&b.runtime.ownsTimerWriter===true,"HEALTH_IDENTITY_MISMATCH");
 result.lastHealthProbe={origin,status,attempt:n+1,verified:true,errorCode:null,causeCodes:[]};
 (result.healthProbes??=[]).push(result.lastHealthProbe);persist();
 return {url:origin,status,sourceRevision:b.runtime.sourceRevision,releaseId:b.runtime.releaseId,buildId:String(b.runtime.buildId),timerMode:b.runtime.timerMode,ownsTimerWriter:true};
 }catch(e){last=e;result.lastHealthProbe={origin,status,attempt:n+1,verified:false,
  errorCode:/^[A-Z0-9_]+$/.test(e.code||"")?e.code:"HEALTH_FETCH_FAILED",causeCodes:publicProbeCauseCodes(e)};
 (result.healthProbes??=[]).push(result.lastHealthProbe);persist();if(n+1<attempts)await new Promise(r=>setTimeout(r,1500));}}throw last;}

/** Recheck sealed nonsecret inputs and secret-file metadata only; never open token bytes. */
function whatsappReferenceProof(old=null,newer=null,review=null){
 if(!Object.hasOwn(plan,"messagingReferenceAmendment")){
  if(review)fail(!Object.hasOwn(review,"messagingReferenceAmendment"),"WHATSAPP_REVIEW_WITHOUT_PLAN");
  return null;
 }
 const amendment=whatsappAmendmentShape(plan.messagingReferenceAmendment,plan);
 exact(plan.reviewPath,plan.reviewSha256,0,true);
 exact(plan.prior.configPath,plan.prior.configSha256,999,true);exact(plan.configPath,plan.configSha256,999,true);
 old??=json(plan.prior.configPath,999);newer??=json(plan.configPath,999);review??=json(plan.reviewPath,0);
 const files=[[amendment.nextReference,amendment.configurationSha256,999],
  [amendment.templatesPath,amendment.templatesSha256,999],[amendment.preflightPath,amendment.preflightSha256,0]];
 const stats=files.map(([path,hash,uid])=>{exact(path,hash,uid,true);return file(path,uid,true,65536);});
 const verified=validateSupportWhatsAppReferenceAmendment({upgrade:plan,review,old,newer,
  configurationBytes:readFileSync(amendment.nextReference),templatesBytes:readFileSync(amendment.templatesPath),
  preflightBytes:readFileSync(amendment.preflightPath),
  configurationUid:stats[0].uid,configurationMode:stats[0].mode&0o777,
  templatesUid:stats[1].uid,templatesMode:stats[1].mode&0o777,
  preflightUid:stats[2].uid,preflightMode:stats[2].mode&0o777});
 const credentialStat=file(WHATSAPP_CREDENTIAL,999,true,65536);
 fail((credentialStat.mode&0o777)===verified.credentialMode&&credentialStat.size>=16,
  "WHATSAPP_CREDENTIAL_CUSTODY_INVALID");
 return verified;
}

function reviewedConfiguration(old,newer,review){
 fail(!Object.hasOwn(old,"timerIntegration")&&!Object.hasOwn(newer,"timerIntegration"),"UNEXPECTED_TIMER_MODE_OVERRIDE");
 const expected=expectedUpgradeConfiguration(old,newer,plan);
 reviewedPublication(old,newer,review);
 if(Object.hasOwn(plan,"taskStatusOperationAmendment")){
  const amendment=validateSupportTaskStatusOperationAmendment({upgrade:plan,review,old,newer});
  Object.assign(result,amendment);expected.nativeScope.allowedOperations=clone(newer.nativeScope.allowedOperations);
 }else{
  fail(!Object.hasOwn(review,"taskStatusOperationAmendment")&&review.capabilitiesExpanded===false,"TASK_STATUS_OPERATION_REVIEW_NOT_BOUND");
  equal(review.allowedOperationAdditions??[],[],"TASK_STATUS_OPERATION_REVIEW_NOT_BOUND");
  equal(review.allowedOperationRemovals??[],[],"TASK_STATUS_OPERATION_REVIEW_NOT_BOUND");
 }
 if(Object.hasOwn(plan,"assistantReferenceAmendment")){
  const amendment=assistantAmendmentShape(plan.assistantReferenceAmendment,plan);
  exact(amendment.nextReference,amendment.configurationSha256,999,true);
  exact(amendment.preflightPath,amendment.preflightSha256,0,true);
  const configurationStat=file(amendment.nextReference,999,true,65536),preflightStat=file(amendment.preflightPath,0,true,65536);
  result.assistantReferenceAmendment=validateSupportAssistantReferenceAmendment({upgrade:plan,review,old,newer,
   configurationBytes:readFileSync(amendment.nextReference),preflightBytes:readFileSync(amendment.preflightPath),
   configurationUid:configurationStat.uid,configurationMode:configurationStat.mode&0o777,
   preflightUid:preflightStat.uid,preflightMode:preflightStat.mode&0o777});
  expected.configurationReferences[ASSISTANT_REFERENCE]=amendment.nextReference;
 }else fail(!Object.hasOwn(review,"assistantReferenceAmendment"),"ASSISTANT_REVIEW_WITHOUT_PLAN");
 const whatsapp=whatsappReferenceProof(old,newer,review);
 if(whatsapp){result.messagingReferenceAmendment=whatsapp;expected.configurationReferences[WHATSAPP_REFERENCE]=whatsapp.nextReference;}
 equal(expected,newer,"UNREVIEWED_CONFIGURATION_CHANGE");
 const kept=clone(newer.approval);for(const k of ["releaseId","sourceRevision","artifactDigest","approvedAt","authorizationBasis","acceptanceEvidenceSha256","rollbackEvidenceSha256"])kept[k]=old.approval[k];
 equal(kept,old.approval,"UNREVIEWED_APPROVAL_SCOPE_CHANGE");
 fail(newer.approval.releaseId===newer.releaseId&&newer.approval.sourceRevision===newer.sourceRevision&&newer.approval.artifactDigest===newer.artifactDigest&&newer.approval.acceptanceEvidenceSha256===plan.reviewSha256&&newer.approval.rollbackEvidenceSha256===plan.rollbackReviewSha256,"APPROVAL_BINDING_MISMATCH");
 const oldTimer=json(old.configurationReferences.timerConfigurationFile,999),timer=json(newer.configurationReferences.timerConfigurationFile,999),expectedTimer=clone(oldTimer);
 expectedTimer.production.sourceRevision=newer.sourceRevision;expectedTimer.production.initializeOwnerLock=false;
 equal(timer,expectedTimer,"TIMER_IDENTITY_OR_AUTHORITY_CHANGED");
 fail(timer.ownershipMode==="PRODUCTION_HANDOFF"&&timer.ledgerPath===TIME+"/timelog.sqlite"&&timer.ledgerId===plan.ledger.ledgerId&&timer.writerId===plan.ledger.writerId&&timer.fenceReceiptFile===plan.ledger.fenceReceiptFile,"TIMER_LEDGER_IDENTITY_CHANGED");
 const scope=json(plan.clientScopePath,999),expectedScope={...json(old.configurationReferences.clientScopeFile,999),sourceRevision:plan.sourceRevision};
 equal(scope,expectedScope,"CLIENT_SCOPE_EXPANDED");fail(newer.nativeScope.clientScopeSha256===sha(JSON.stringify(scope)),"CLIENT_SCOPE_BINDING_CHANGED");
}
function assets(scope=plan){exact(scope.publicationPath,scope.publicationSha256,0,true);const p=json(scope.publicationPath,0);
 fail(p.sourceRevision===scope.preservedPublication.sourceRevision&&String(p.buildId)===String(scope.preservedPublication.buildId)&&p.copiedFilesVerified===true&&p.applicationActivated===false&&p.paths.assetRoot===scope.appRoot&&p.assets.length===12&&p.catalog.entries.length===4,"PUBLICATION_BINDING_CHANGED");
 const s=lstatSync(scope.appRoot);fail(s.isDirectory()&&!s.isSymbolicLink()&&realpathSync(scope.appRoot)===scope.appRoot&&s.uid===0&&(s.mode&0o777)===0o555,"APP_ROOT_CUSTODY_CHANGED");
 equal(readdirSync(scope.appRoot).sort(),p.assets.map(x=>x.fileName).sort(),"APP_ASSET_SET_CHANGED");
 for(const a of p.assets){fail(/^[A-Za-z0-9][A-Za-z0-9._-]+$/.test(a.fileName),"APP_FILENAME_INVALID");const path=scope.appRoot+"/"+a.fileName;exact(path,a.sha256,0);fail(lstatSync(path).size===a.bytes&&(lstatSync(path).mode&0o222)===0,"APP_ASSET_CUSTODY_CHANGED");}
 return p;
}
// Only the timed root controller calls this read-only, aggregate/hash proof.
let stoppedPrecisionVerifier=null;
function stoppedPrecisionProof(){
 if(!Object.hasOwn(plan,"stoppedSavedPrecisionException"))return null;
 const allowance=plan.stoppedSavedPrecisionException;
 const stat=file(allowance.evidencePath,0,true,262144);
 exact(plan.reviewPath,plan.reviewSha256,0,true);
 const writer=plan.releaseRoot+"/server/support-time-writer.js";
 exact(writer,allowance.candidateVerifierSha256,0);
 return validateSupportStoppedSavedPrecisionException({upgrade:plan,review:json(plan.reviewPath,0),
  evidenceBytes:readFileSync(allowance.evidencePath),evidenceUid:stat.uid,evidenceMode:stat.mode&0o777,
  candidateVerifierSha256:sha(readFileSync(writer)),verifyCandidate:stoppedPrecisionVerifier});
}

const LEDGER_PROOF=String.raw`
"""Read-only gates for a newly sealed same-ledger Support source upgrade.
Derived from the retained 20261203 controller; no owner SQLite connection.
Fixed plan, no service actions, no owner database connection, no native calls/writes.
The release controller records stdout; this helper creates no evidence or state files.
"""
import argparse,datetime,hashlib,json,os,pathlib,re,sqlite3,stat,subprocess,sys,time
ROOT=pathlib.Path('/opt/abit-support')
PLAN=ROOT/'control/state-preserving-upgrade-plan.json'
SELF=ROOT/'control/support-state-preserving-upgrade.mjs'
LEDGER=pathlib.Path('/var/lib/abit-support-time/timelog.sqlite')
OWNER=LEDGER.parent/'.support-production-owner.sqlite'
STATE=pathlib.Path('/var/lib/abit-support')
BACKEND='abit-support-backend.service'
TRANSPORTS=['abit-support-transport.service','abit-devpulse-transition-tunnel.service']
VOICE_KEY_SHA='2248fecbbf6100e485741621b9004f7f6dacf847b57ea40e80f32fab83eda79c'
VOICE_ROW_SHA='43e7aabe0ff3bb799889a1c8958b42fda8234493eee4929a0a179e19901f1c62'
PRIOR_SOURCE=None
SITE='https://erp.abit.ai'
sha=lambda b:hashlib.sha256(b).hexdigest()
now=lambda:int(time.time()*1000)
def require(ok,code):
 if not ok:raise RuntimeError(code)
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
def normalized(row):return {k:({'binaryHex':v.hex()}if isinstance(v,bytes)else v)for k,v in dict(row).items()}
def regular(path,uid,private=True,max_bytes=1073741824):
 p=pathlib.Path(path);s=p.lstat()
 require(stat.S_ISREG(s.st_mode)and not p.is_symlink()and p.resolve()==p and s.st_nlink==1 and s.st_uid==uid and s.st_size<=max_bytes,'FILE_CUSTODY_INVALID')
 require(s.st_mode&0o022==0 and(not private or s.st_mode&0o077==0),'FILE_MODE_INVALID')
 return s
def identity(path,uid=999):
 s=regular(path,uid);return {'device':str(s.st_dev),'inode':str(s.st_ino),'uid':s.st_uid}
def json_file(path,uid,private=True):
 regular(path,uid,private,16777216);return json.loads(pathlib.Path(path).read_text())
def exact(path,digest,uid,private=True):
 require(re.fullmatch(r'[a-f0-9]{64}',digest or ''),'HASH_REQUIRED')
 regular(path,uid,private);require(sha(pathlib.Path(path).read_bytes())==digest,'SEALED_INPUT_CHANGED')
def unit(name):
 require(re.fullmatch(r'[A-Za-z0-9_@.:-]+\.service',name),'UNIT_SCOPE_INVALID')
 out=subprocess.check_output(['/usr/bin/systemctl','show',name,'--property=LoadState,ActiveState,SubState,MainPID'],text=True,timeout=5,stderr=subprocess.PIPE)
 value=dict(line.split('=',1)for line in out.splitlines()if '='in line)
 require(set(value)=={'LoadState','ActiveState','SubState','MainPID'},'UNIT_STATE_UNREADABLE');return value
def inactive(name):
 value=unit(name);require(value['ActiveState']in['inactive','failed']and value['MainPID']=='0','UNIT_NOT_STOPPED');return value
def birth(pid):
 require(isinstance(pid,int)and pid>1,'PID_INVALID')
 value=(pathlib.Path('/proc')/str(pid)/'stat').read_text();tail=value[value.rfind(')')+2:].split()
 require(len(tail)>19 and re.fullmatch(r'[1-9][0-9]*',tail[19]),'PROCESS_BIRTH_UNREADABLE')
 boot=pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip()
 require(re.fullmatch(r'[a-f0-9-]{36}',boot),'BOOT_IDENTITY_INVALID')
 return {'pid':pid,'startTicks':tail[19],'bootId':boot}
def stopped(original):
 require(isinstance(original,dict)and isinstance(original.get('pid'),int)and original['pid']>1 and re.fullmatch(r'[1-9][0-9]*',original.get('startTicks',''))and re.fullmatch(r'[a-f0-9-]{36}',original.get('bootId','')),'PRIOR_PROCESS_IDENTITY_INVALID')
 boot=pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip()
 if boot!=original['bootId']:return True
 try:return birth(original['pid'])!=original
 except FileNotFoundError:return True
def owner_locks():
 s=regular(OWNER,999);locks=[]
 for line in pathlib.Path('/proc/locks').read_text().splitlines():
  bits=line.split()
  if '->'in bits or len(bits)<8:continue
  try:
   parts=bits[5].split(':');same=len(parts)==3 and int(parts[0],16)==os.major(s.st_dev)and int(parts[1],16)==os.minor(s.st_dev)and int(parts[2])==s.st_ino
   pid=int(bits[4])
  except ValueError:continue
  if same:locks.append({'kind':bits[1],'advisory':bits[2],'mode':bits[3],'pid':pid,'from':bits[6],'to':bits[7]})
 return locks
def writer(release_root):
 state=unit(BACKEND);require(state['ActiveState']=='active','BACKEND_NOT_ACTIVE')
 pid=int(state['MainPID']);b=birth(pid);proc=pathlib.Path('/proc')/str(pid)
 require(proc.stat().st_uid==999 and os.readlink(proc/'exe')=='/usr/local/bin/node','BACKEND_EXECUTABLE_CHANGED')
 cmd=(proc/'cmdline').read_bytes().split(b'\0')
 require(len(cmd)>=2 and cmd[1].decode()==release_root+'/server/index.js','BACKEND_RELEASE_CHANGED')
 fds={}
 for fd in (proc/'fd').iterdir():
  try:target=os.readlink(fd)
  except FileNotFoundError:continue
  if target in[str(LEDGER),str(OWNER)]:fds.setdefault(target,[]).append(int(fd.name))
 require(fds.get(str(LEDGER))and fds.get(str(OWNER)),'REAL_OWNER_DESCRIPTORS_MISSING')
 locks=owner_locks()
 require(locks and all(x['pid']==pid for x in locks)and any(x['kind']=='POSIX'and x['advisory']=='ADVISORY'and x['mode']=='WRITE'for x in locks),'EXCLUSIVE_OWNER_LEASE_NOT_OBSERVED')
 return {'birth':b,'releaseRoot':release_root,'ledgerFdCount':len(fds[str(LEDGER)]),'ownerFdCount':len(fds[str(OWNER)]),'locks':locks,'exclusiveLeaseObserved':True}
def portal(plan):
 expected=plan['expectedState']['files'];require(set(expected)=={'portal.sqlite','sessions.sqlite','.support-production-state.json'},'PORTAL_SCOPE_CHANGED')
 result={}
 for name,want in expected.items():
  p=STATE/name;actual=identity(p)
  if name.startswith('.'):actual['sha256']=sha(p.read_bytes())
  require(actual==want,'PORTAL_IDENTITY_CHANGED');result[name]=actual
 marker=json_file(STATE/'.support-production-state.json',999)
 require(marker.get('stateId')==plan['expectedState']['stateId'],'STATE_MARKER_CHANGED');return result

def paused_messaging_row(row,expected):
 fields={'erp_site','revision','whatsapp_enabled','email_enabled','worker_enabled','updated_ms','updated_by'}
 keys={'erpSite','revision','whatsappEnabled','emailEnabled','workerEnabled','rowSha256'}
 require(isinstance(row,dict)and set(row)==fields and isinstance(expected,dict)and set(expected)==keys,'WHATSAPP_SETTINGS_SCHEMA_INVALID')
 require(expected['erpSite']==SITE and type(expected['revision'])is int and expected['revision']>0 and
  all(expected[k]is False for k in['whatsappEnabled','emailEnabled','workerEnabled'])and
  isinstance(expected['rowSha256'],str)and re.fullmatch(r'[a-f0-9]{64}',expected['rowSha256']),'WHATSAPP_SETTINGS_NOT_PAUSED')
 require(row['erp_site']==SITE and type(row['revision'])is int and row['revision']>0 and
  all(type(row[k])is int and row[k]==0 for k in['whatsapp_enabled','email_enabled','worker_enabled'])and
  type(row['updated_ms'])is int and row['updated_ms']>=0 and isinstance(row['updated_by'],str)and len(row['updated_by'])>0,'WHATSAPP_SETTINGS_NOT_PAUSED')
 actual={'erpSite':SITE,'revision':row['revision'],'whatsappEnabled':False,'emailEnabled':False,'workerEnabled':False,'rowSha256':sha(canonical(row))}
 require(actual==expected,'WHATSAPP_SETTINGS_CHANGED')
 return actual
def messaging_pause(plan):
 amendment=plan.get('messagingReferenceAmendment')
 if amendment is None:return None
 key=str(plan['buildId'])+'-'+plan['sourceRevision'][:8]
 require(amendment.get('preflightPath')==str(ROOT/'evidence'/('support-whatsapp-preflight-'+key+'.json')),'WHATSAPP_EVIDENCE_PATH_INVALID')
 exact(amendment['preflightPath'],amendment['preflightSha256'],0)
 preflight=json_file(amendment['preflightPath'],0)
 captured=int(datetime.datetime.fromisoformat(preflight['capturedAt'].replace('Z','+00:00')).timestamp()*1000)
 require(captured<=now() and now()-captured<=900000,'WHATSAPP_PREFLIGHT_STALE')
 # Portal workflow/settings tables use SUPPORT_SESSION_DB, distinct from applicationDbPath.
 path=STATE/'sessions.sqlite';before=identity(path)
 require(before==plan['expectedState']['files']['sessions.sqlite'],'WHATSAPP_SETTINGS_STORE_CHANGED')
 db=sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=5,isolation_level=None)
 db.row_factory=sqlite3.Row
 try:
  db.execute('PRAGMA query_only=ON');db.execute('PRAGMA trusted_schema=OFF');db.execute('BEGIN')
  columns={row['name']for row in db.execute('PRAGMA table_info(support_messaging_settings)')}
  require(columns=={'erp_site','revision','whatsapp_enabled','email_enabled','worker_enabled','updated_ms','updated_by'},'WHATSAPP_SETTINGS_SCHEMA_INVALID')
  rows=list(db.execute('SELECT * FROM support_messaging_settings WHERE erp_site=? LIMIT 2',(SITE,)))
  require(len(rows)==1,'WHATSAPP_SETTINGS_ROW_REQUIRED')
  result=paused_messaging_row(dict(rows[0]),preflight.get('settings'))
  ownership=preflight['workerOwnership'];prior=ownership.get('priorWorkerId')
  exists=db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='support_messaging_worker_ownership'").fetchone()
  workers=list(db.execute('SELECT worker_id,lease_until FROM support_messaging_worker_ownership WHERE erp_site=? LIMIT 2',(SITE,)))if exists else []
  require(len(workers)<=1 and (workers[0]['worker_id']if workers else None)==prior,'WHATSAPP_WORKER_OWNER_CHANGED')
  require(not workers or type(workers[0]['lease_until'])is int and workers[0]['lease_until']<=now(),'WHATSAPP_WORKER_ALREADY_ACTIVE')
 finally:
  if db.in_transaction:db.rollback()
  db.close()
 require(identity(path)==before,'WHATSAPP_SETTINGS_STORE_CHANGED')
 return result
def old_fence(plan):
 scope=plan['ledger'];exact(scope['fenceReceiptFile'],scope['fenceReceiptSha256'],999)
 fence=json_file(scope['fenceReceiptFile'],999)
 require(fence.get('previousWriterFenced')is True and fence.get('exclusive')is True and fence.get('ledgerPath')==str(LEDGER)and fence.get('ledgerId')==scope['ledgerId']and fence.get('writerId')==scope['writerId']and fence.get('erpSite')==SITE,'ORIGINAL_FENCE_CHANGED')
 require(fence.get('ledgerIdentity')==':'.join(str(scope['identity'][k])for k in['device','inode','uid']),'FENCE_LEDGER_IDENTITY_CHANGED')
 units=fence.get('previousWriterServiceUnits');identities=fence.get('previousWriterIdentities')
 require(isinstance(units,list)and len(units)>0 and isinstance(identities,list)and len(identities)>0,'ORIGINAL_FENCE_IDENTITIES_MISSING')
 evidence={}
 for name in units:
  value=inactive(name);require(value['LoadState']=='masked','ORIGINAL_WRITER_NOT_MASKED');evidence[name]=value
 require(all(stopped(x)for x in identities),'ORIGINAL_DEVPULSE_PROCESS_ALIVE')
 require(fence.get('historicalVoiceExceptionSha256')==VOICE_ROW_SHA,'VOICE_EXCEPTION_REVIEW_CHANGED')
 return {'serviceUnits':evidence,'originalProcessBirthsStopped':True,'fenceReceiptSha256':scope['fenceReceiptSha256']}
def quoted(name):return '"'+name.replace('"','""')+'"'
def stopped_precision_exception(plan):
 value=plan.get('stoppedSavedPrecisionException')
 if 'stoppedSavedPrecisionException'not in plan:return None
 require(isinstance(value,dict),'STOPPED_SAVE_EXCEPTION_INVALID')
 expected=ROOT/'evidence'/('support-stopped-save-precision-'+str(plan['buildId'])+'-'+plan['sourceRevision'][:8]+'.json')
 require(value.get('evidencePath')==str(expected),'STOPPED_SAVE_EVIDENCE_PATH_INVALID')
 stat_value=regular(expected,0,True,262144)
 require(stat.S_IMODE(stat_value.st_mode)in[0o400,0o600],'STOPPED_SAVE_EVIDENCE_OWNER_INVALID')
 exact(expected,value['evidenceSha256'],0);evidence=json_file(expected,0)
 exact(plan['reviewPath'],plan['reviewSha256'],0);review=json_file(plan['reviewPath'],0)
 require(review.get('approved')is True and review.get('sourceRevision')==plan['sourceRevision']and review.get('buildId')==plan['buildId']and review.get('artifactId')==plan['artifactId']and review.get('stoppedSavedPrecisionException')==value,'STOPPED_SAVE_REVIEW_NOT_BOUND')
 captured=int(datetime.datetime.fromisoformat(evidence['capturedAt'].replace('Z','+00:00')).timestamp()*1000)
 deadline=int(datetime.datetime.fromisoformat(evidence['expiresAt'].replace('Z','+00:00')).timestamp()*1000)
 current=now();require(captured<=current<deadline and 0<deadline-captured<=1800000,'STOPPED_SAVE_EVIDENCE_STALE')
 require(evidence.get('sourceRevision')==plan['sourceRevision']and evidence.get('buildId')==plan['buildId']and evidence.get('artifactDigest')==plan['artifactDigest']and evidence.get('priorSourceRevision')==plan['prior']['sourceRevision']and evidence.get('priorBuildId')==plan['prior']['buildId'],'STOPPED_SAVE_EVIDENCE_SCOPE_INVALID')
 require(evidence.get('ledger')=={key:plan['ledger'][key]for key in['path','ledgerId','writerId','identity','ownerIdentity']},'STOPPED_SAVE_LEDGER_NOT_BOUND')
 for key in['erpSite','erpUser','sessionId','timesheetId']:require(evidence.get(key)==value.get(key),'STOPPED_SAVE_EVIDENCE_SCOPE_INVALID')
 require(evidence.get('readOnly')is True and evidence.get('nativeWrites')==0 and evidence.get('databaseWrites')==0 and evidence.get('servicesChanged')==0,'STOPPED_SAVE_EVIDENCE_SCOPE_INVALID')
 require(evidence.get('candidateVerificationAccepted')is True and evidence.get('priorVerificationAccepted')is False,'STOPPED_SAVE_CANDIDATE_REJECTED')
 require(evidence.get('candidateVerifierSha256')==value['candidateVerifierSha256'],'STOPPED_SAVE_CANDIDATE_NOT_BOUND')
 exact(plan['releaseRoot']+'/server/support-time-writer.js',value['candidateVerifierSha256'],0,False)
 require(sha(canonical(evidence['sessionRow']))==value['sessionRowSha256']and sha(canonical(evidence['saveRow']))==value['saveRowSha256'],'STOPPED_SAVE_ROW_HASH_MISMATCH')
 require(sha(evidence['saveRow']['body_json'].encode())==value['frozenBodySha256']and sha(evidence['nativeDocumentJson'].encode())==value['nativeDocumentSha256'],'STOPPED_SAVE_FROZEN_BYTES_CHANGED')
 return {**value,'expiresAt':evidence['expiresAt']}
def deferred_precision_summary(value):
 if value is None:return None
 return {**{key:value[key]for key in['sessionId','timesheetId','evidenceSha256','sessionRowSha256','saveRowSha256','frozenBodySha256','nativeDocumentSha256','candidateVerifierSha256','expiresAt']},
  'preserved':True,'nativeWrites':0,'replayed':False,'businessCompletionVerified':False}
def settled_state_gate(table,column,allowed,rows,exception):
 counts={}
 for row in rows:counts[row[column]]=counts.get(row[column],0)+1
 if table in['sessions','shared_sessions']:require(all(row.get('active_since_ms')is None for row in rows),'ACTIVE_CLOCK_PRESENT')
 pending=[row for row in rows if row[column]not in allowed]
 if exception is not None and table in['sessions','support_timer_saves']:
  require(len(pending)==1,'STOPPED_SAVE_EXACT_PENDING_ROW_REQUIRED')
  row=pending[0]
  if table=='sessions':
   require(row.get('id')==exception['sessionId']and row.get('user')==exception['erpUser']and row.get('status')=='needs_review'and row.get('active_since_ms')is None and row.get('timesheet')is None and row.get('error_code')=='NATIVE_TIME_MISMATCH','STOPPED_SAVE_SESSION_NOT_STOPPED')
   require(sha(canonical(row))==exception['sessionRowSha256'],'STOPPED_SAVE_SESSION_CHANGED')
  else:
   require(row.get('session_id')==exception['sessionId']and row.get('erp_site')==exception['erpSite']and row.get('erp_user')==exception['erpUser']and row.get('state')=='UNCERTAIN'and row.get('timesheet')==exception['timesheetId'],'STOPPED_SAVE_INTENT_INVALID')
   require(sha(canonical(row))==exception['saveRowSha256']and sha(row['body_json'].encode())==exception['frozenBodySha256']and row.get('body_hash')==exception['frozenBodySha256'],'STOPPED_SAVE_INTENT_CHANGED')
 else:require(not pending,'UNSETTLED_OR_UNKNOWN_'+table.upper())
 return counts
def shutdown_work_gate(shutdown,exception):
 for key in['pausedSingleIds','pausedSharedIds']:require(shutdown.get(key)==[],'SHUTDOWN_PAUSED_OR_UNSETTLED_WORK')
 expected=[]if exception is None else[exception['sessionId']]
 require(shutdown.get('unchangedUnsettledIds')==expected,'SHUTDOWN_UNREVIEWED_UNSETTLED_WORK')
 return expected

TASK_STATUS_SCHEMA={"support_task_status_requests":{"type":"table","sql":"CREATE TABLE support_task_status_requests( erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,request_id TEXT NOT NULL, task_id TEXT NOT NULL,project_id TEXT NOT NULL,company TEXT NOT NULL,payload_json TEXT NOT NULL,payload_hash TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('PREPARING','DISPATCHING','PENDING','VERIFIED','NOT_EXECUTED','CONFLICT','REJECTED','SUPERSEDED')), created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,lease_until INTEGER NOT NULL,preparation_token TEXT NOT NULL, dispatched_ms INTEGER,error_code TEXT,native_response_json TEXT,result_json TEXT,evidence TEXT,attribution TEXT, PRIMARY KEY(erp_site,erp_user,request_id), CHECK((state IN ('PREPARING','NOT_EXECUTED') AND dispatched_ms IS NULL) OR (state IN ('DISPATCHING','PENDING','VERIFIED','REJECTED','SUPERSEDED') AND dispatched_ms IS NOT NULL) OR state='CONFLICT'))"},"idx_support_task_status_actor":{"type":"index","sql":"CREATE INDEX idx_support_task_status_actor ON support_task_status_requests(erp_site,erp_user,created_ms DESC,request_id DESC)"},"idx_support_task_status_task":{"type":"index","sql":"CREATE INDEX idx_support_task_status_task ON support_task_status_requests(erp_site,task_id,state)"},"support_task_status_tasks":{"type":"table","sql":"CREATE TABLE support_task_status_tasks( erp_site TEXT NOT NULL,task_id TEXT NOT NULL,generation INTEGER NOT NULL CHECK(generation>=0), active_actor TEXT,active_request TEXT,PRIMARY KEY(erp_site,task_id), CHECK((active_actor IS NULL AND active_request IS NULL) OR (active_actor IS NOT NULL AND active_request IS NOT NULL)))"},"support_task_status_audit":{"type":"table","sql":"CREATE TABLE support_task_status_audit( id INTEGER PRIMARY KEY AUTOINCREMENT,erp_site TEXT NOT NULL,erp_user TEXT NOT NULL,request_id TEXT NOT NULL, task_id TEXT NOT NULL,event TEXT NOT NULL,reconciliation_actor TEXT NOT NULL,detail_json TEXT,created_ms INTEGER NOT NULL)"},"support_task_status_identity_immutable":{"type":"trigger","sql":"CREATE TRIGGER support_task_status_identity_immutable BEFORE UPDATE ON support_task_status_requests WHEN OLD.erp_site!=NEW.erp_site OR OLD.erp_user!=NEW.erp_user OR OLD.request_id!=NEW.request_id OR OLD.task_id!=NEW.task_id OR OLD.project_id!=NEW.project_id OR OLD.company!=NEW.company OR OLD.payload_json!=NEW.payload_json OR OLD.payload_hash!=NEW.payload_hash OR OLD.created_ms!=NEW.created_ms OR OLD.lease_until!=NEW.lease_until OR OLD.preparation_token!=NEW.preparation_token OR (OLD.dispatched_ms IS NOT NULL AND OLD.dispatched_ms IS NOT NEW.dispatched_ms) OR (OLD.native_response_json IS NOT NULL AND OLD.native_response_json IS NOT NEW.native_response_json) BEGIN SELECT RAISE(ABORT,'Status request identity and native acknowledgement are immutable'); END"},"support_task_status_terminal_immutable":{"type":"trigger","sql":"CREATE TRIGGER support_task_status_terminal_immutable BEFORE UPDATE ON support_task_status_requests WHEN OLD.state IN ('VERIFIED','NOT_EXECUTED','CONFLICT','REJECTED','SUPERSEDED') BEGIN SELECT RAISE(ABORT,'Settled status receipt is immutable'); END"},"support_task_status_transition":{"type":"trigger","sql":"CREATE TRIGGER support_task_status_transition BEFORE UPDATE OF state ON support_task_status_requests WHEN NOT(NEW.state=OLD.state OR (OLD.state='PREPARING' AND NEW.state IN ('DISPATCHING','NOT_EXECUTED','CONFLICT')) OR (OLD.state IN ('DISPATCHING','PENDING') AND NEW.state IN ('PENDING','VERIFIED','CONFLICT','REJECTED','SUPERSEDED'))) BEGIN SELECT RAISE(ABORT,'Invalid status receipt transition'); END"},"support_task_status_generation_guard":{"type":"trigger","sql":"CREATE TRIGGER support_task_status_generation_guard BEFORE UPDATE ON support_task_status_tasks WHEN OLD.erp_site!=NEW.erp_site OR OLD.task_id!=NEW.task_id OR NEW.generation!=OLD.generation+1 BEGIN SELECT RAISE(ABORT,'Status fence generation must advance exactly once'); END"},"support_task_status_request_retained":{"type":"trigger","sql":"CREATE TRIGGER support_task_status_request_retained BEFORE DELETE ON support_task_status_requests BEGIN SELECT RAISE(ABORT,'Status requests must be retained'); END"},"support_task_status_generation_retained":{"type":"trigger","sql":"CREATE TRIGGER support_task_status_generation_retained BEFORE DELETE ON support_task_status_tasks BEGIN SELECT RAISE(ABORT,'Status generations must be retained'); END"},"support_task_status_audit_immutable":{"type":"trigger","sql":"CREATE TRIGGER support_task_status_audit_immutable BEFORE UPDATE ON support_task_status_audit BEGIN SELECT RAISE(ABORT,'Status audit is immutable'); END"},"support_task_status_audit_retained":{"type":"trigger","sql":"CREATE TRIGGER support_task_status_audit_retained BEFORE DELETE ON support_task_status_audit BEGIN SELECT RAISE(ABORT,'Status audit must be retained'); END"}}
TASK_STATUS_TABLES=('support_task_status_requests','support_task_status_tasks','support_task_status_audit')
TASK_STATUS_TERMINAL={'VERIFIED','NOT_EXECUTED','CONFLICT','REJECTED','SUPERSEDED'}
def status_source_feature(plan,phase):
 release=plan if phase=='after' else plan['prior']
 root=pathlib.Path(release['releaseRoot'])
 exact(release['configPath'],release['configSha256'],999)
 config=json_file(release['configPath'],999)
 manifest=json_file(root/'support-candidate-manifest.json',0,False)
 require(manifest.get('sourceCommit')==release['sourceRevision'] and str(manifest.get('buildId'))==str(release['buildId']),'STATUS_SOURCE_IDENTITY_CHANGED')
 files=manifest.get('files')
 require(isinstance(files,list) and 0<len(files)<=100000,'STATUS_SOURCE_MANIFEST_INVALID')
 encoded=json.dumps(files,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
 require(manifest.get('contentDigest')==sha(encoded)==config.get('approval',{}).get('artifactDigest'),'STATUS_SOURCE_MANIFEST_UNVERIFIED')
 entries={r.get('path'):r for r in files if isinstance(r,dict)}
 require(len(entries)==len(files),'STATUS_SOURCE_MANIFEST_INVALID')
 erp=entries.get('server/erp-support.js')
 require(isinstance(erp,dict) and erp.get('origin')=='git:'+release['sourceRevision'],'STATUS_SOURCE_UNVERIFIED')
 exact(root/'server/erp-support.js',erp.get('sha256'),0,False)
 code=(root/'server/erp-support.js').read_text()
 status=entries.get('server/support-task-status.js')
 if status is not None:
  require(status.get('origin')=='git:'+release['sourceRevision'],'STATUS_SOURCE_UNVERIFIED')
  exact(root/'server/support-task-status.js',status.get('sha256'),0,False)
  return True
 require('support-task-status' not in code and 'support_task_status_' not in code,'STATUS_SOURCE_FEATURE_INCOMPLETE')
 return False
def status_sql(value):
 return re.sub(r'\s+',' ',re.sub(r'\bIF\s+NOT\s+EXISTS\s+','',value,flags=re.I).strip().rstrip(';')).strip()
def read_task_status(plan,phase):
 path=STATE/'sessions.sqlite';before=identity(path)
 require(before==plan['expectedState']['files']['sessions.sqlite'],'STATUS_STORE_IDENTITY_CHANGED')
 feature=status_source_feature(plan,phase)
 db=sqlite3.connect('file:'+str(path)+'?mode=ro',uri=True,timeout=5);db.row_factory=sqlite3.Row
 try:
  db.execute('PRAGMA query_only=ON');db.execute('PRAGMA busy_timeout=5000');db.execute('BEGIN')
  objects=[dict(r)for r in db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name LIKE 'support_task_status_%' OR name LIKE 'idx_support_task_status_%' OR tbl_name IN ('support_task_status_requests','support_task_status_tasks','support_task_status_audit')")]
  objects=[r for r in objects if r['sql'] is not None]
  if not objects:
   require(not feature,'STATUS_SCHEMA_REQUIRED')
   result={'verified':True,'complete':True,'zeroWork':True,'schemaPresent':False,'preFeatureSourceVerified':True,'pendingRequests':0,'activeFences':0,'schemaSha256':None,'tables':{}}
  else:
   actual={r['name']:{'type':r['type'],'sql':status_sql(r['sql'])}for r in objects}
   require(actual==TASK_STATUS_SCHEMA,'STATUS_SCHEMA_INVALID')
   pending=db.execute("SELECT count(*) FROM support_task_status_requests WHERE state NOT IN ('VERIFIED','NOT_EXECUTED','CONFLICT','REJECTED','SUPERSEDED')").fetchone()[0]
   fences=db.execute("SELECT count(*) FROM support_task_status_tasks WHERE active_actor IS NOT NULL OR active_request IS NOT NULL").fetchone()[0]
   require(pending==0 and fences==0,'STATUS_PENDING_OR_FENCED')
   require(db.execute("SELECT count(*) FROM support_task_status_tasks WHERE typeof(generation)!='integer' OR generation<0 OR generation>9007199254740991").fetchone()[0]==0,'STATUS_GENERATION_INVALID')
   tables={}
   for name in TASK_STATUS_TABLES:
    require(db.execute('SELECT count(*) FROM '+quoted(name)+' WHERE erp_site!=?',(SITE,)).fetchone()[0]==0,'STATUS_FOREIGN_SITE')
    count=db.execute('SELECT count(*) FROM '+quoted(name)).fetchone()[0]
    require(count<=100000,'STATUS_PROOF_ROW_BOUND_EXCEEDED')
    order={'support_task_status_requests':'erp_site,erp_user,request_id','support_task_status_tasks':'erp_site,task_id','support_task_status_audit':'id'}[name]
    total=0;h=hashlib.sha256()
    for row in db.execute('SELECT * FROM '+quoted(name)+' ORDER BY '+order):
     value=canonical(normalized(row));total+=len(value)
     require(total<=33554432,'STATUS_PROOF_BYTE_BOUND_EXCEEDED')
     h.update(str(len(value)).encode()+b':'+value+b'\n')
    tables[name]={'rows':count,'rowsSha256':h.hexdigest()}
   result={'verified':True,'complete':True,'zeroWork':True,'schemaPresent':True,'preFeatureSourceVerified':False,'pendingRequests':0,'activeFences':0,'schemaSha256':sha(canonical(actual)),'tables':tables}
 finally:
  if db.in_transaction:db.rollback()
  db.close()
 require(identity(path)==before,'STATUS_STORE_CHANGED_DURING_READ')
 return result
def same_task_status(left,right):
 require(isinstance(left,dict)and isinstance(right,dict)and left.get('verified')is True and right.get('verified')is True and left.get('complete')is True and right.get('complete')is True and left.get('zeroWork')is True and right.get('zeroWork')is True and left.get('pendingRequests')==right.get('pendingRequests')==0 and left.get('activeFences')==right.get('activeFences')==0,'STATUS_ZERO_WORK_UNVERIFIED')
 if left.get('schemaPresent')is True:
  require(right.get('schemaPresent')is True and left['schemaSha256']==right['schemaSha256']and left['tables']==right['tables'],'STATUS_EVIDENCE_CHANGED_DURING_UPGRADE')
 else:
  require(left.get('preFeatureSourceVerified')is True,'STATUS_ABSENCE_UNVERIFIED')
  if right.get('schemaPresent')is True:
   require(set(right.get('tables',{}))==set(TASK_STATUS_TABLES)and all(row.get('rows')==0 for row in right['tables'].values()),'STATUS_INITIALIZATION_NOT_EMPTY')
  else:require(right.get('preFeatureSourceVerified')is True,'STATUS_ABSENCE_UNVERIFIED')

def read_ledger(plan):
 before=identity(LEDGER);require(before==plan['ledger']['identity'],'LEDGER_IDENTITY_CHANGED')
 db=sqlite3.connect('file:'+str(LEDGER)+'?mode=ro',uri=True,timeout=5);db.row_factory=sqlite3.Row
 try:
  db.execute('PRAGMA query_only=ON');db.execute('PRAGMA busy_timeout=5000');db.execute('BEGIN');observed=now()
  names={r[0]for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
  required={'sessions','shared_sessions','shared_manual_requests','voice_requests','devpulse_voice_agent_requests','devpulse_task_create_start','task_hour_sync','support_timer_saves','support_manual_intakes','support_devpulse_ledger_identity'}
  require(required.issubset(names),'AUTHORITATIVE_TABLES_MISSING')
  scope=list(db.execute('SELECT * FROM support_devpulse_ledger_identity'))
  require(len(scope)==1 and scope[0]['erp_site']==SITE and scope[0]['ledger_id']==plan['ledger']['ledgerId']and scope[0]['writer_id']==plan['ledger']['writerId'],'LEDGER_MARKER_CHANGED')
  exception=stopped_precision_exception(plan)
  states={}
  rules={'sessions':('status',{'completed','discarded'}),'shared_sessions':('status',{'completed','discarded'}),'shared_manual_requests':('status',{'completed','discarded'}),'support_timer_saves':('state',{'VERIFIED','ZERO_DURATION'}),'support_manual_intakes':('state',{'RECORDED'}),'devpulse_voice_agent_requests':('state',{'complete','clarify','failed'}),'devpulse_task_create_start':('state',{'finished'}),'task_hour_sync':('status',{'verified'})}
  for table,(column,allowed)in rules.items():
   row_count=db.execute('SELECT COUNT(*) FROM '+quoted(table)).fetchone()[0];require(row_count<=100000,'PROOF_ROW_BOUND_EXCEEDED')
   rows=[normalized(row)for row in db.execute('SELECT * FROM '+quoted(table))]
   require(sum(len(canonical(row))for row in rows)<=33554432,'PROOF_BYTE_BOUND_EXCEEDED')
   states[table]=settled_state_gate(table,column,allowed,rows,exception)
  voice=list(db.execute('SELECT * FROM voice_requests'))
  exceptions=[r for r in voice if r['status']!='completed']
  require(len(exceptions)==1,'UNREVIEWED_VOICE_INTENT')
  v=normalized(exceptions[0])
  require(v.get('status')=='needs_review'and v.get('action')=='relay_start'and sha(v.get('request_key','').encode())==VOICE_KEY_SHA and sha(canonical(v))==VOICE_ROW_SHA,'HISTORICAL_VOICE_CHANGED')
  tables={}
  for table in sorted(names-{'support_production_quiescence'}):
   columns=[dict(x)for x in db.execute('PRAGMA table_info('+quoted(table)+')')]
   count=db.execute('SELECT COUNT(*) FROM '+quoted(table)).fetchone()[0];require(count<=100000,'PROOF_ROW_BOUND_EXCEEDED')
   values=[canonical(normalized(x))for x in db.execute('SELECT * FROM '+quoted(table))]
   require(sum(len(x)for x in values)<=33554432,'PROOF_BYTE_BOUND_EXCEEDED')
   h=hashlib.sha256()
   for value in sorted(values):h.update(str(len(value)).encode()+b':'+value+b'\n')
   tables[table]={'rows':count,'columnsSha256':sha(canonical(columns)),'rowsSha256':h.hexdigest()}
  quiescence=[]
  if 'support_production_quiescence'in names:
   for row in db.execute('SELECT audit_id,receipt_json FROM support_production_quiescence ORDER BY audit_id'):
    r=json.loads(row['receipt_json']);require(r.get('auditId')==row['audit_id'],'QUIESCENCE_ID_CHANGED')
    quiescence.append({'auditId':row['audit_id'],'sha256':sha(row['receipt_json'].encode()),'receipt':r})
  require(len(quiescence)<=10000,'QUIESCENCE_BOUND_EXCEEDED')
  result={'observedAtMs':observed,'zeroActiveWork':True,'zeroWork':exception is None,'deferredReconciliation':deferred_precision_summary(exception),'states':states,'tables':tables,'preservationSha256':sha(canonical(tables)),
   'quiescence':[{'auditId':x['auditId'],'sha256':x['sha256']}for x in quiescence],
   'historicalVoiceException':{'count':1,'wholeRowSha256':VOICE_ROW_SHA,'preserved':True,'replayed':False}}
 finally:
  if db.in_transaction:db.rollback()
  db.close()
 require(identity(LEDGER)==before,'LEDGER_CHANGED_DURING_READ')
 return result,quiescence
def baseline(plan,key):
 prefix='production-state-preserving-recovery-'if plan.get('purpose')=='SUPPORT_STATE_PRESERVING_RECOVERY'else'production-state-preserving-upgrade-'
 path=ROOT/'evidence'/(prefix+str(plan['buildId'])+'-'+plan['sourceRevision'][:8]+'.json')
 receipt=json_file(path,0)
 require(receipt.get('sourceRevision')==plan['sourceRevision'],'CONTROLLER_RECEIPT_SOURCE_CHANGED')
 p=receipt.get(key)
 require(isinstance(p,dict)and p.get('verified')is True and p.get('planSha256')==sha(PLAN.read_bytes())and p.get('phase')=={'beforeProof':'before','drainedBeforeProof':'before','stoppedProof':'stopped'}[key],'CONTROLLER_BASELINE_MISSING')
 return p
def same_work(left,right):
 require(left['preservationSha256']==right['preservationSha256']and left['tables']==right['tables'],'SETTLED_LEDGER_CHANGED_DURING_UPGRADE')
 require(left.get('zeroActiveWork')is True and right.get('zeroActiveWork')is True and left.get('zeroWork')==right.get('zeroWork')and left.get('deferredReconciliation')==right.get('deferredReconciliation'),'DEFERRED_RECONCILIATION_CHANGED')

def recovery_shutdown_gate(data,quiescence,reconciliation,plan,runtime_id):
 wanted=reconciliation.get('shutdown')
 require(isinstance(wanted,dict)and wanted.get('mode')in['CURRENT_RELEASE','ORIGINAL_PRESTART'],'RECOVERY_SHUTDOWN_PROOF_REQUIRED')
 require(data.get('zeroActiveWork')is True and data.get('zeroWork')is True and data.get('deferredReconciliation')is None and
  data.get('preservationSha256')==wanted.get('ledgerPreservationSha256'),'RECOVERY_POSTCUTOVER_LEDGER_CHANGED')
 rows=[row for row in quiescence if row.get('auditId')==wanted.get('auditId')]
 require(len(rows)==1 and rows[0].get('sha256')==wanted.get('sha256'),'RECOVERY_SHUTDOWN_RECEIPT_CHANGED')
 shutdown=rows[0]['receipt']
 require(shutdown.get('verified')is True and shutdown.get('admissionClosed')is True and shutdown.get('available')is True and
  shutdown.get('nativeWrites')==0 and shutdown.get('remainingRunning')==0 and shutdown.get('reason')=='SHUTDOWN','RECOVERY_SHUTDOWN_NOT_VERIFIED')
 for key,value in{'environment':'PRODUCTION','ownershipMode':'PRODUCTION_HANDOFF','erpSite':SITE,'ledgerId':plan['ledger']['ledgerId'],
  'writerId':plan['ledger']['writerId'],'runtimeId':runtime_id,'sourceRevision':wanted.get('sourceRevision')}.items():
  require(shutdown.get(key)==value,'RECOVERY_SHUTDOWN_SCOPE_CHANGED')
 require(type(shutdown.get('observedAtMs'))is int and shutdown['observedAtMs']==wanted.get('observedAtMs')and
  shutdown['observedAtMs']<=now()+2000,'RECOVERY_SHUTDOWN_TIME_INVALID')
 require(all(type(row['receipt'].get('observedAtMs'))is int and row['receipt']['observedAtMs']<=shutdown['observedAtMs'] for row in quiescence),
  'RECOVERY_SHUTDOWN_NOT_LATEST')
 shutdown_work_gate(shutdown,None)
 return {'auditId':rows[0]['auditId'],'sha256':rows[0]['sha256'],'observedAtMs':shutdown['observedAtMs'],
  'pausedSingleIds':[],'pausedSharedIds':[],'unchangedUnsettledIds':[]}
def no_recovery_backend_processes(roots):
 scripts={root+'/server/index.js'for root in roots}
 for proc in pathlib.Path('/proc').iterdir():
  if not proc.name.isdigit():continue
  try:
   if proc.stat().st_uid!=999:continue
   args=(proc/'cmdline').read_bytes().split(b'\0')
   require(not any(arg.decode('utf-8','replace')in scripts for arg in args),'RECOVERY_PRIOR_BACKEND_STILL_ALIVE')
  except(FileNotFoundError,ProcessLookupError):continue
def recovery_stopped_proof(plan,phase,result,status_proof,runtime_id):
 recovery=plan['recovery']
 exact(recovery['reconciliationPath'],recovery['reconciliationSha256'],0);reconciliation=json_file(recovery['reconciliationPath'],0)
 exact(recovery['originalPlanPath'],recovery['originalPlanSha256'],0);original=json_file(recovery['originalPlanPath'],0)
 require(reconciliation.get('initialState')=='STOPPED'and reconciliation.get('observedBackendUnitSha256')==recovery['observedBackendUnitSha256'],
  'RECOVERY_STOPPED_IDENTITY_CHANGED')
 captured=datetime.datetime.fromisoformat(reconciliation['capturedAt'].replace('Z','+00:00'))
 expires=datetime.datetime.fromisoformat(reconciliation['expiresAt'].replace('Z','+00:00'))
 require(captured<=datetime.datetime.now(datetime.timezone.utc)<expires and 0<(expires-captured).total_seconds()<=900,
  'RECOVERY_RECONCILIATION_EXPIRED')
 require(pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip()==reconciliation['bootId'],'RECOVERY_BOOT_CHANGED')
 result['stoppedTransports']={name:inactive(name)for name in TRANSPORTS}
 if phase!='after':
  result['stoppedBackend']=inactive(BACKEND);require(not owner_locks(),'OWNER_LEASE_STILL_HELD')
  stamp=subprocess.check_output(['/usr/bin/systemctl','show',BACKEND,'--property=InactiveEnterTimestampMonotonic','--value'],text=True,timeout=5).strip()
  require(stamp==reconciliation['inactiveEnterTimestampMonotonic'],'RECOVERY_STOPPED_IDENTITY_CHANGED')
  no_recovery_backend_processes([original['releaseRoot'],original['prior']['releaseRoot']])
 else:result['writer']=writer(plan['releaseRoot'])
 data,quiescence=read_ledger(plan)
 shutdown=recovery_shutdown_gate(data,quiescence,reconciliation,plan,runtime_id)
 if phase!='before':
  initial=baseline(plan,'beforeProof');drained=baseline(plan,'drainedBeforeProof')
  for previous in[initial,drained]:
   same_work(previous['ledger'],data);same_task_status(previous.get('taskStatus'),status_proof)
   require(previous['ledger']['quiescence']==data['quiescence'],'RECOVERY_QUIESCENCE_CHANGED')
  if phase=='after':
   stopped_proof=baseline(plan,'stoppedProof')
   require(stopped_proof.get('shutdownQuiescenceVerified')is True,'RECOVERY_STOPPED_PROOF_UNVERIFIED')
   same_work(stopped_proof['ledger'],data);same_task_status(stopped_proof.get('taskStatus'),status_proof)
   require(stopped_proof['ledger']['quiescence']==data['quiescence'],'RECOVERY_QUIESCENCE_CHANGED')
 result.update(ledger=data,observedAtMs=data['observedAtMs'],zeroActiveWork=True,zeroWork=True,deferredReconciliation=None,
  shutdownQuiescenceVerified=True,shutdownQuiescence=shutdown,priorBackendBirthStopped=True,recoveryAlreadyStopped=True)

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--phase',required=True,choices=['before','stopped','after']);parser.add_argument('--recovery',action='store_true');args=parser.parse_args()
 require(os.getuid()==0,'FIXED_ROOT_READONLY_HELPER_REQUIRED')
 global PRIOR_SOURCE,PLAN
 if args.recovery:PLAN=ROOT/'control/state-preserving-recovery-plan.json'
 plan=json_file(PLAN,0,False);source=plan.get('sourceRevision','');prior=plan.get('prior',{});PRIOR_SOURCE=prior.get('sourceRevision','')
 require(plan.get('version')==2 and plan.get('approved')is True and plan.get('purpose')==('SUPPORT_STATE_PRESERVING_RECOVERY'if args.recovery else'SUPPORT_STATE_PRESERVING_UPGRADE')and re.fullmatch(r'[a-f0-9]{40}',source),'PLAN_INVALID')
 require(re.fullmatch(r'[a-f0-9]{40}',PRIOR_SOURCE)and isinstance(prior.get('buildId'),int)and prior['buildId']>0 and source!=PRIOR_SOURCE,'PRIOR_RELEASE_CHANGED')
 require(plan.get('upgradeHelperPath')==str(SELF),'HELPER_PATH_CHANGED');exact(SELF,plan['upgradeHelperSha256'],0,True)
 require(plan['ledger']['path']==str(LEDGER)and plan['ledger'].get('initializeOwnerLock')is False,'LEDGER_SCOPE_CHANGED')
 require(plan['releaseRoot']==str(ROOT/'releases'/('build-'+str(plan['buildId'])+'-'+source[:8])),'RELEASE_PATH_CHANGED')
 expires=datetime.datetime.fromisoformat(plan['expiresAt'].replace('Z','+00:00'));require(expires>datetime.datetime.now(datetime.timezone.utc),'REVIEW_EXPIRED')
 exact(plan['configPath'],plan['configSha256'],999);exact(prior['configPath'],prior['configSha256'],999)
 new=json_file(plan['configPath'],999);old=json_file(prior['configPath'],999)
 require(new.get('sourceRevision')==source and old.get('sourceRevision')==PRIOR_SOURCE and new.get('runtimeId')==old.get('runtimeId'),'RUNTIME_IDENTITY_CHANGED')
 timerpath=plan['timerConfigurationPath'];require(new['configurationReferences']['timerConfigurationFile']==timerpath,'TIMER_REFERENCE_CHANGED')
 exact(timerpath,plan['referenceHashes'][timerpath],999);timer=json_file(timerpath,999)
 require(timer['production']['initializeOwnerLock']is False and timer['production']['sourceRevision']==source and timer['production']['runtimeId']==old['runtimeId']and timer['ledgerPath']==str(LEDGER),'TIMER_CUSTODY_CHANGED')
 require(identity(LEDGER)==plan['ledger']['identity']and identity(OWNER)==plan['ledger']['ownerIdentity'],'LEDGER_OR_OWNER_INODE_CHANGED')
 result={'version':1,'purpose':'SUPPORT_SAME_LEDGER_UPGRADE_PROOF','phase':args.phase,'sourceRevision':source,'buildId':plan['buildId'],
  'releaseId':plan['releaseId'],'planSha256':sha(PLAN.read_bytes()),'readOnly':True,'nativeWrites':0,'erpRequests':0,'servicesChanged':0,'ownerConnectionOpened':False,
  'ledgerIdentity':identity(LEDGER),'ownerIdentity':identity(OWNER),'portalStateIdentities':portal(plan),'originalFence':old_fence(plan),'initializeOwnerLock':False}
 paused=messaging_pause(plan)
 if paused is not None:result['messagingPaused']=paused
 status_proof=read_task_status(plan,args.phase);result['taskStatus']=status_proof
 oldroot=str(ROOT/'releases'/('build-'+str(prior['buildId'])+'-'+PRIOR_SOURCE[:8]));require(prior['releaseRoot']==oldroot,'PRIOR_RELEASE_PATH_CHANGED')
 if args.recovery and plan.get('recovery',{}).get('initialState')=='STOPPED':
  recovery_stopped_proof(plan,args.phase,result,status_proof,old['runtimeId'])
 elif args.phase=='before':
  current=writer(oldroot);data,_=read_ledger(plan)
  require(birth(current['birth']['pid'])==current['birth']and int(unit(BACKEND)['MainPID'])==current['birth']['pid'],'BACKEND_CHANGED_DURING_PROOF')
  result.update(writer=current,ledger=data,observedAtMs=data['observedAtMs'],zeroActiveWork=True,zeroWork=data['zeroWork'],deferredReconciliation=data['deferredReconciliation'])
 else:
  result['stoppedTransports']={name:inactive(name)for name in TRANSPORTS}
  drained=baseline(plan,'drainedBeforeProof');initial=baseline(plan,'beforeProof')
  same_task_status(initial.get('taskStatus'),drained.get('taskStatus'))
  same_task_status(drained.get('taskStatus'),status_proof)
  require(drained.get('messagingPaused')==paused and initial.get('messagingPaused')==paused,'WHATSAPP_SETTINGS_CHANGED')
  require(drained['writer']['birth']==initial['writer']['birth']and drained['ledgerIdentity']==result['ledgerIdentity']and drained['ownerIdentity']==result['ownerIdentity'],'DRAIN_BASELINE_IDENTITY_CHANGED')
  require(drained.get('zeroActiveWork')is True and stopped(drained['writer']['birth']),'PRIOR_BACKEND_BIRTH_STILL_ALIVE')
  if args.phase=='stopped':
   require(0<=now()-drained['observedAtMs']<=120000,'DRAIN_BASELINE_STALE')
   result['stoppedBackend']=inactive(BACKEND);require(not owner_locks(),'OWNER_LEASE_STILL_HELD')
  else:
   priorproof=baseline(plan,'stoppedProof');require(priorproof['shutdownQuiescenceVerified']is True,'STOPPED_PROOF_UNVERIFIED')
   result['writer']=writer(plan['releaseRoot'])
  data,quiescence=read_ledger(plan);same_work(drained['ledger'],data)
  before_ids={x['auditId']:x['sha256']for x in drained['ledger']['quiescence']};current_ids={x['auditId']:x['sha256']for x in data['quiescence']}
  require(all(current_ids.get(k)==v for k,v in before_ids.items()),'EXISTING_QUIESCENCE_CHANGED')
  new_rows=[x for x in quiescence if x['auditId']not in before_ids];require(len(new_rows)==1,'EXACT_NEW_SHUTDOWN_RECEIPT_REQUIRED')
  shutdown=new_rows[0]['receipt']
  require(shutdown.get('verified')is True and shutdown.get('admissionClosed')is True and shutdown.get('available')is True and shutdown.get('nativeWrites')==0 and shutdown.get('remainingRunning')==0 and shutdown.get('reason')=='SHUTDOWN','SHUTDOWN_NOT_VERIFIED')
  for key,value in{'environment':'PRODUCTION','ownershipMode':'PRODUCTION_HANDOFF','erpSite':SITE,'ledgerId':plan['ledger']['ledgerId'],'writerId':plan['ledger']['writerId'],'runtimeId':old['runtimeId'],'sourceRevision':PRIOR_SOURCE}.items():require(shutdown.get(key)==value,'SHUTDOWN_SCOPE_CHANGED')
  require(isinstance(shutdown.get('observedAtMs'),int)and drained['observedAtMs']<=shutdown['observedAtMs']<=now()+2000,'SHUTDOWN_TIME_INVALID')
  unchanged=shutdown_work_gate(shutdown,stopped_precision_exception(plan))
  if args.phase=='after':
   same_work(priorproof['ledger'],data)
   require(data['quiescence']==priorproof['ledger']['quiescence'],'QUIESCENCE_CHANGED_AFTER_START')
   require(birth(result['writer']['birth']['pid'])==result['writer']['birth'],'NEW_BACKEND_CHANGED_DURING_PROOF')
  result.update(ledger=data,observedAtMs=data['observedAtMs'],zeroActiveWork=True,zeroWork=data['zeroWork'],deferredReconciliation=data['deferredReconciliation'],shutdownQuiescenceVerified=True,
   shutdownQuiescence={'auditId':new_rows[0]['auditId'],'sha256':new_rows[0]['sha256'],'observedAtMs':shutdown['observedAtMs'],'pausedSingleIds':[],'pausedSharedIds':[],'unchangedUnsettledIds':unchanged},priorBackendBirthStopped=True)
 require(identity(LEDGER)==result['ledgerIdentity']and identity(OWNER)==result['ownerIdentity']and portal(plan)==result['portalStateIdentities'],'FINAL_STATE_IDENTITY_CHANGED')
 require(messaging_pause(plan)==paused,'WHATSAPP_SETTINGS_CHANGED')
 result.update(verified=True,completedAtMs=now(),completedAtUtc=datetime.datetime.now(datetime.timezone.utc).isoformat())
 print(json.dumps(result,separators=(',',':')))
try:main()
except Exception as error:
 text=str(error);code=text if re.fullmatch(r'[A-Z0-9_]+',text)else type(error).__name__
 print(json.dumps({'verified':False,'code':code,'readOnly':True,'nativeWrites':0,'servicesChanged':0,'ownerConnectionOpened':False,'requiresReview':True}))
 sys.exit(2)
`;
function proof(phase){
 exact(plan.upgradeHelperPath,plan.upgradeHelperSha256,0,true);
 const deferred=stoppedPrecisionProof();if(deferred)result.deferredReconciliation=deferred;
 const whatsapp=whatsappReferenceProof();if(whatsapp)result.messagingReferenceAmendment=whatsapp;
 let raw;try{raw=execFileSync("/usr/bin/python3",["-c",LEDGER_PROOF,"--phase",phase,...(isRecovery()?["--recovery"]:[])],{encoding:"utf8",timeout:30000,stdio:["ignore","pipe","pipe"]});}
 catch(e){let safe;try{safe=JSON.parse(String(e.stdout||"").trim());}catch{}const code=/^[A-Z0-9_]+$/.test(safe?.code||"")?safe.code:"LEDGER_PROOF_FAILED";result.ledgerProofFailure={phase,errorCode:code};persist();throw Object.assign(new Error(code),{code});}
 const value=JSON.parse(raw.trim());fail(value.verified===true&&value.phase===phase,"LEDGER_PROOF_NOT_VERIFIED");return value;
}
async function publicPackages(publication){
 const verified=[],onProbe=probe=>{
  result.lastPublicPackageProbe=probe;
  if(probe.completed)(result.publicPackageProbes??=[]).push(probe);
  persist();
 };
 for(const name of ["manifest.webmanifest","bootstrap.js","sw.js","icon-192.png","icon-512.png","unconfigured.html"]){
  const a=publication.assets.find(x=>x.fileName===name);fail(Boolean(a),"PWA_ASSET_NOT_REVIEWED");let expected=a;
  if(name==="manifest.webmanifest"){
   const path=plan.appRoot+"/"+name;exact(path,a.sha256,0);
   expected=supportPublicManifestExpectation(a,readFileSync(path));
  }
  const probe=await probeSupportPublicPackage({method:"GET",name,bytes:expected.bytes,sha256:expected.sha256},{onProbe});
  verified.push({fileName:name,status:probe.status,sha256:expected.sha256,...(name==="manifest.webmanifest"?{publishedFileSha256:a.sha256}:{})});
 }
 const denied=[];for(const entry of publication.catalog.entries){
  const probe=await probeSupportPublicPackage({method:"HEAD",name:entry.id},{onProbe});
  denied.push({id:entry.id,signedOutHeadStatus:probe.status});
 }
 return {pwaAssets:verified,staffDownloadAuthentication:denied,nativeDeviceInstallationAccepted:false};
}
async function retirement(){let last;const target="https://support.abit.ai/#support-portal";for(let n=0;n<8;n++){try{
 const r=await fetch("https://devpulse.abit.ai/timelog",{redirect:"manual",signal:AbortSignal.timeout(5000)});fail([301,302,307,308].includes(r.status)&&r.headers.get("location")===target,"DEVPULSE_REDIRECT_UNVERIFIED");
 const a=await fetch("https://devpulse.abit.ai/api/health",{redirect:"manual",signal:AbortSignal.timeout(5000)});const text=await a.text();fail(a.status===410&&text.length<=32768&&Object.values(JSON.parse(text)).includes(target),"DEVPULSE_RETIREMENT_UNVERIFIED");
 return {documentStatus:r.status,location:target,apiStatus:a.status};}catch(e){last=e;if(n<7)await new Promise(r=>setTimeout(r,1500));}}throw last;}

function sealedJson(path,expectedHash,uid=0,max=8388608){
 file(path,uid,true,max);exact(path,expectedHash,uid,true);return JSON.parse(readFileSync(path,"utf8"));
}
function recoveryEvidence(review){
 const value=plan.recovery,originalPlan=sealedJson(value.originalPlanPath,value.originalPlanSha256);
 const originalReceipt=sealedJson(value.originalReceiptPath,value.originalReceiptSha256);
 const installationReceipt=sealedJson(value.installationReceiptPath,value.installationReceiptSha256);
 const reconciliation=sealedJson(value.reconciliationPath,value.reconciliationSha256);
 const originalConfiguration=sealedJson(originalPlan.configPath,originalPlan.configSha256,999);
 const originalRollbackReview=sealedJson(originalPlan.rollbackReviewPath,originalPlan.rollbackReviewSha256);
 const summary=validateSupportStatePreservingRecoveryEvidence({upgrade:plan,review,originalPlan,originalReceipt,
  installationReceipt,reconciliation,originalConfiguration,originalRollbackReview});
 const observed=value.observedBackend==="CANDIDATE"?
  {...originalPlan,backendUnitSha256:originalPlan.proposedBackendUnitSha256}:originalPlan.prior;
 exact(observed.configPath,observed.configSha256,999,true);
 if(value.initialState==="STOPPED"){
  fail(readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim()===reconciliation.bootId&&
   prop(BACKEND,"InactiveEnterTimestampMonotonic")===reconciliation.inactiveEnterTimestampMonotonic,
   "RECOVERY_STOPPED_IDENTITY_CHANGED");
 }
 return {originalPlan,originalReceipt,installationReceipt,reconciliation,originalConfiguration,originalRollbackReview,observed,summary};
}
function readWorkflowSnapshot(capture,evidence){
 const path=STATE+"/sessions.sqlite",before=file(path,999,true);
 equal({device:String(before.dev),inode:String(before.ino),uid:before.uid},evidence.source.identity,"WORKFLOW_SOURCE_IDENTITY_CHANGED");
 const db=new DatabaseSync(path,{readOnly:true,allowExtension:false});
 try{
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; BEGIN;");
  const snapshot=capture(db,{erpSite:evidence.erpSite,atMs:evidence.atMs,
   baselineColumns:Object.fromEntries(evidence.before.tables.map(table=>[table.name,table.columns]))});
  db.exec("COMMIT");
  const after=file(path,999,true);
  equal([after.dev,after.ino,after.uid],[before.dev,before.ino,before.uid],"WORKFLOW_SOURCE_IDENTITY_CHANGED");
  return snapshot;
 }finally{db.close();}
}
function readApplicationSnapshot(){
 const path=STATE+"/portal.sqlite",before=file(path,999,true);
 equal({device:String(before.dev),inode:String(before.ino),uid:before.uid},plan.expectedState.files["portal.sqlite"],"APPLICATION_SOURCE_IDENTITY_CHANGED");
 const db=new DatabaseSync(path,{readOnly:true,allowExtension:false});
 try{
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; BEGIN;");
  const value=captureSupportApplicationSnapshot(db);db.exec("COMMIT");
  const after=file(path,999,true);
  equal([after.dev,after.ino,after.uid],[before.dev,before.ino,before.uid],"APPLICATION_SOURCE_IDENTITY_CHANGED");return value;
 }finally{db.close();}
}

function publicationInputs(receiptPath,receiptSha256){
 const publication=sealedJson(receiptPath,receiptSha256),refs=publicationReferences(11003,PUBLICATION_SOURCE);
 const paths=[[refs.platformConfigurationFile,PUBLICATION_CONFIG_SHA,999],[refs.platformDownloadsManifestFile,publication.manifestSha256,999],
  [EVIDENCE+"/support-apps-publication-review-11003-93cac57f.json",publication.approvalSha256,0]];
 const values=paths.map(([path,hash,uid])=>{
  fail((file(path,uid,true,65536).mode&0o777)===0o400,"PUBLICATION_REFERENCE_NOT_SEALED");
  return sealedJson(path,hash,uid,65536);
 });
 fail((file(receiptPath,0,true).mode&0o777)===0o400,"PUBLICATION_REFERENCE_NOT_SEALED");
 return {publication,configuration:values[0],manifest:values[1],approval:values[2]};
}
function reviewedPublication(old,newer,review){
 if(Object.hasOwn(plan,"publicationReferenceAmendment")){
  const value=publicationAmendmentShape(plan.publicationReferenceAmendment,plan);
  const previousPublication=assets({publicationPath:value.previous.receiptPath,publicationSha256:value.previous.receiptSha256,
   preservedPublication:{sourceRevision:value.previous.sourceRevision,buildId:value.previous.buildId},
   appRoot:value.previous.references.pwaArtifactRoot});
  const inputs=publicationInputs(value.next.receiptPath,value.next.receiptSha256);
  result.nativePublication=validateSupportPublicationReferenceAmendment({upgrade:plan,review,old,newer,previousPublication,
   nextPublication:inputs.publication,...inputs});
 }else{
  fail(!Object.hasOwn(review,"publicationReferenceAmendment"),"PUBLICATION_REVIEW_WITHOUT_PLAN");
  if(isRecovery()){
   const value=publicationPreservationShape(plan.publicationPreservation,plan);
   result.nativePublication=validateSupportPublicationPreservation({upgrade:plan,review,old,newer,
    ...publicationInputs(value.receiptPath,value.receiptSha256)});
  }else fail(!Object.hasOwn(review,"publicationPreservation"),"PUBLICATION_REVIEW_WITHOUT_PLAN");
 }
 if(result.nativePublication){
  const refs=publicationReferences(11003,PUBLICATION_SOURCE);
  fail(plan.referenceHashes?.[refs.platformConfigurationFile]===PUBLICATION_CONFIG_SHA&&
   plan.referenceHashes?.[refs.platformDownloadsManifestFile]===result.nativePublication.manifestSha256,
   "PUBLICATION_REFERENCE_HASH_NOT_BOUND");
 }
}
async function candidatePublicationCompatibility(publication){
 // The complete immutable candidate was verified before these imports. Only
 // pure manifest/configuration parsers and public static-asset rendering run.
 const {validateSupportPlatformConfiguration}=await import(pathToFileURL(plan.releaseRoot+"/server/support-platform-config.js"));
 const {validateSupportDownloadManifest}=await import(pathToFileURL(plan.releaseRoot+"/server/support-platform-downloads.js"));
 const {createSupportPlatformService}=await import(pathToFileURL(plan.releaseRoot+"/server/support-platforms.js"));
 const refs=publicationReferences(11003,PUBLICATION_SOURCE);
 const configuration=sealedJson(refs.platformConfigurationFile,PUBLICATION_CONFIG_SHA,999,65536);
 const manifest=sealedJson(refs.platformDownloadsManifestFile,publication.manifestSha256,999,65536);
 const options={expectedEnvironment:"PRODUCTION",expectedOrigin:"https://support.abit.ai",applicationId:"ai.abit.supportportal"};
 validateSupportPlatformConfiguration(configuration,options);
 const catalog=validateSupportDownloadManifest(manifest,options);
 fail(catalog.entries.length===4,"PUBLICATION_BACKEND_CATALOG_INCOMPATIBLE");
 let staffInvoked=false;
 const service=createSupportPlatformService({rootDir:plan.releaseRoot,erpSite:"https://erp.abit.ai",configuration,
  assetRoot:plan.appRoot,downloadManifestFile:null,downloadRoot:null,...options,
  authorizeStaff:()=>{staffInvoked=true;fail(false,"PUBLICATION_STAFF_CALL_FORBIDDEN");}});
 let count=0;
 for(const name of PUBLIC_PWA_FILES){
  const entry=publication.assets.find(row=>row.fileName===name);
  fail(entry,"PUBLICATION_STATIC_ASSET_MISSING");
  const expected=name==="manifest.webmanifest"?
   supportPublicManifestExpectation(entry,readFileSync(plan.appRoot+"/"+name)):entry;
  const response=service.staticAsset("/support-app/"+name);
  fail(response?.status===200&&Buffer.isBuffer(response.body)&&response.body.length===expected.bytes&&
   sha(response.body)===expected.sha256,"PUBLICATION_BACKEND_STATIC_INCOMPATIBLE");count++;
 }
 fail(!staffInvoked,"PUBLICATION_STAFF_CALL_FORBIDDEN");
 return Object.freeze({verified:true,sourceRevision:plan.sourceRevision,buildId:plan.buildId,artifactDigest:plan.artifactDigest,
  publicAssets:count,downloadEntries:catalog.entries.length,readOnly:true,staffAuthorizationInvoked:false,nativeWrites:0});
}

async function main(){
 const recoveryMode=process.argv.length===3&&process.argv[2]==="recover";
 fail(process.getuid()===0&&(process.argv.length===2||recoveryMode),"FIXED_ROOT_UPGRADE_REQUIRED");exact(NODE,NODE_SHA,0);
 activePlanPath=recoveryMode?RECOVERY_PLAN:PLAN;plan=json(activePlanPath,0,false);
 (recoveryMode?validateStatePreservingRecoveryPlan:validateStatePreservingUpgradePlan)(plan);
 if(recoveryMode)result.evidenceKind="SUPPORT_STATE_PRESERVING_RECOVERY";
 exact(CONTROL+"/support-state-preserving-upgrade.mjs",plan.upgradeHelperSha256,0,true);
 exact("/etc/systemd/system/abit-support-release-production.service",plan.controllerUnitSha256,0);
 exact(plan.controllerDropInPath,plan.controllerDropInSha256,0);
 const suffix=plan.sourceRevision.slice(0,8);
 exact(plan.validationPath,plan.validationSha256,0,true);exact(plan.reviewPath,plan.reviewSha256,0,true);exact(plan.rollbackReviewPath,plan.rollbackReviewSha256,0,true);
 const validation=json(plan.validationPath,0),review=json(plan.reviewPath,0);
 fail(validation.status==="completed"&&validation.result==="succeeded"&&validation.buildId===plan.buildId&&validation.sourceRevision===plan.sourceRevision&&validation.artifactId===plan.artifactId&&validation.artifactDigest===plan.artifactDigest,"VALIDATION_NOT_EXACT");
 fail(validation.tests.passed>=plan.validationRequirements.minimumPassedTests&&validation.tests.failed===0&&validation.tests.errors===0&&validation.tests.skipped===0&&validation.visualEvidence.passed===true&&validation.visualEvidence.screenshots>=plan.validationRequirements.minimumScreenshots,"VALIDATION_INCOMPLETE");
 fail(review.approved===true&&review.sourceRevision===plan.sourceRevision&&review.buildId===plan.buildId&&review.artifactId===plan.artifactId&&review.visualReviewAccepted===true&&
  (Object.hasOwn(plan,"publicationReferenceAmendment")?review.publicationReviewAccepted===true&&review.unchangedPackageReviewAccepted===false:
   review.unchangedPackageReviewAccepted===true&&review.publicationReviewAccepted!==true)&&review.sameLedgerUpgrade===true&&review.zeroTimerOnly===true,"EXACT_REVIEW_REQUIRED");
 if(recoveryMode){recoveryContext=recoveryEvidence(review);result.recovery=recoveryContext.summary;}
 const rollback=json(plan.rollbackReviewPath,0);
 fail(rollback.version===1&&rollback.purpose==="SUPPORT_STATE_PRESERVING_ROLLBACK"&&rollback.approved===true&&
  rollback.candidateSourceRevision===plan.sourceRevision&&rollback.candidateBuildId===plan.buildId&&
  rollback.priorSourceRevision===plan.prior.sourceRevision&&rollback.priorBuildId===plan.prior.buildId&&
  rollback.priorBackendUnitSha256===plan.prior.backendUnitSha256&&rollback.priorConfigSha256===plan.prior.configSha256&&
  rollback.sameLedger===true&&rollback.action==="RESTORE_PRIOR_UNIT_STOPPED"&&
  rollback.automaticDatabaseRestore===false&&rollback.automaticOldWriterRestart===false,"ROLLBACK_REVIEW_NOT_BOUND");
 if(recoveryMode)fail(rollback.observedBackendUnitSha256===recoveryContext.summary.observedBackendUnitSha256,"RECOVERY_ROLLBACK_NOT_BOUND");
 exact(plan.prior.configPath,plan.prior.configSha256,999,true);exact(plan.configPath,plan.configSha256,999,true);
 const initiallyStopped=recoveryMode&&plan.recovery.initialState==="STOPPED";
 for(const [u,h]of [[BACKEND,recoveryMode?recoveryContext.summary.observedBackendUnitSha256:plan.prior.backendUnitSha256],[TRANSPORT,plan.prior.transportUnitSha256],[RETIREMENT,plan.prior.retirementUnitSha256]]){
  exact("/etc/systemd/system/"+u,h,0);fail(prop(u,"UnitFileState")==="enabled","PRIOR_SERVICE_NOT_ENABLED");
  fail(initiallyStopped?["inactive","failed"].includes(prop(u,"ActiveState"))&&prop(u,"MainPID")==="0":prop(u,"ActiveState")==="active",
   initiallyStopped?"RECOVERY_SERVICES_NOT_STOPPED":"PRIOR_SERVICE_NOT_ACTIVE");
 }
 const old=json(plan.prior.configPath,999),config=json(plan.configPath,999);reviewedConfiguration(old,config,review);
 fail(old.sourceRevision===plan.prior.sourceRevision&&old.releaseId===plan.prior.releaseId&&
  config.sourceRevision===plan.sourceRevision&&config.releaseId===plan.releaseId&&config.artifactDigest===plan.artifactDigest,"CONFIG_RELEASE_BINDING_CHANGED");
 for(const [configuration,hashes]of [[old,plan.prior.referenceHashes],[config,plan.referenceHashes]]){
  const paths=Object.entries(configuration.configurationReferences).filter(([key,path])=>!["pwaArtifactRoot","platformDownloadsRoot"].includes(key)&&
   !(configuration===old&&path===null&&(plan.assistantReferenceAmendment&&key===ASSISTANT_REFERENCE||
    plan.messagingReferenceAmendment&&key===WHATSAPP_REFERENCE))).map(([,path])=>path).sort();
  equal(Object.keys(hashes).sort(),[...new Set(paths)],"PRIVATE_REFERENCE_HASH_SET_CHANGED");
  fail(paths.every(path=>typeof path==="string"&&path.startsWith(CONFIG+"/")&&!path.slice(CONFIG.length+1).includes("/")),"PRIVATE_REFERENCE_PATH_INVALID");
 }
 const previousPackageRoot=plan.publicationReferenceAmendment?.previous.references.pwaArtifactRoot??plan.appRoot;
 fail(old.configurationReferences.pwaArtifactRoot===previousPackageRoot&&old.configurationReferences.platformDownloadsRoot===previousPackageRoot,"PRESERVED_PACKAGE_ROOT_CHANGED");
 for(const [path,h]of Object.entries(plan.prior.referenceHashes))exact(path,h,999,true);
 for(const [path,h]of Object.entries(plan.referenceHashes))exact(path,h,999,true);
 exact(plan.ledger.fenceReceiptFile,plan.ledger.fenceReceiptSha256,999,true);
 fail(prop("abit-devpulse-watchdog.service","LoadState")==="masked"&&["inactive","failed"].includes(prop("abit-devpulse-watchdog.service","ActiveState")),"ORIGINAL_WRITER_FENCE_LOST");
 const stateBefore=stateIdentity();equal(stateBefore,plan.expectedState,"LIVE_STATE_IDENTITY_CHANGED");
 if(!initiallyStopped)await health("http://127.0.0.1:18190",plan.prior);
 const publication=assets();releaseCustody(plan.releaseRoot);
 // Bind the verifier independently to reviewed Azure/Git bytes before executing it as root.
 exact(plan.releaseRoot+"/scripts/package-support-candidate.mjs",plan.candidateVerifierSha256,0);
 exact(plan.releaseRoot+"/scripts/install-support-backend.mjs",plan.candidateInstallerSha256,0);
 const {verifySupportCandidate}=await import(pathToFileURL(plan.releaseRoot+"/scripts/package-support-candidate.mjs"));
 const candidate=verifySupportCandidate(plan.releaseRoot);fail(candidate.sourceCommit===plan.sourceRevision&&String(candidate.buildId)===String(plan.buildId)&&candidate.contentDigest===plan.artifactDigest,"CANDIDATE_CHANGED");
 if(result.nativePublication)result.nativePublication={...result.nativePublication,backendCompatibility:await candidatePublicationCompatibility(publication)};
 // Import only the complete checksum-verified candidate. The standalone sealed
 // control file has no unsealed sibling-module dependency.
 const {validateClientIntakeRecoveryReceipt,captureCandidateSnapshot}=await import(pathToFileURL(plan.releaseRoot+"/scripts/support-v2-migration.mjs"));
 result.clientIntakeSchemaRecovery=validateClientIntakeRecoveryReceipt(
  supportUpgradeClientIntakeRecoveryInput({upgrade:plan,configuration:config,rollbackReview:rollback}));
 const migrationEvidence=sealedJson(plan.workflowMigration.evidencePath,plan.workflowMigration.evidenceSha256);
 result.workflowMigration=validateSupportWorkflowMigrationEvidence({upgrade:plan,review,evidence:migrationEvidence,old,newer:config});
 if(initiallyStopped&&recoveryContext.reconciliation.shutdown.mode==="ORIGINAL_PRESTART"){
  const original=recoveryContext.originalPlan;
  const evidence=sealedJson(original.workflowMigration.evidencePath,original.workflowMigration.evidenceSha256);
  assertSupportWorkflowSnapshot(migrationEvidence.before,evidence.after);
 }
 if(Object.hasOwn(plan,"stoppedSavedPrecisionException")){
  exact(plan.releaseRoot+"/server/support-time-writer.js",plan.stoppedSavedPrecisionException.candidateVerifierSha256,0);
  ({verifySupportTimesheet:stoppedPrecisionVerifier}=await import(pathToFileURL(plan.releaseRoot+"/server/support-time-writer.js")));
  result.deferredReconciliation=stoppedPrecisionProof();
 }
 const path=EVIDENCE+(recoveryMode?"/production-state-preserving-recovery-":"/production-state-preserving-upgrade-")+plan.buildId+"-"+suffix+".json";fail(!existsSync(path),"UPGRADE_ALREADY_ATTEMPTED");
 // The first zero-active-work proof is entirely read-only and occurs before an attempt receipt
 // or any ingress/service mutation. An active user timer refuses with the old release intact.
 result.stage="CHECKING_NO_ACTIVE_USER_WORK";const initialProof=proof("before");
 privatePath=path;Object.assign(result,{releaseId:plan.releaseId,sourceRevision:plan.sourceRevision,buildId:plan.buildId,artifactId:plan.artifactId,artifactDigest:plan.artifactDigest,
 configSha256:plan.configSha256,planSha256:sha(readFileSync(activePlanPath)),priorReleaseId:plan.prior.releaseId,stateBefore,timerMode:"PRODUCTION_HANDOFF",ownsTimerWriter:true,packageAssetsVerified:true});persist();
 result.beforeProof=initialProof;persist();
 result.stage="CLOSING_PUBLIC_INGRESS";persist();transportsStopped=true;if(!initiallyStopped)ctl("stop",TRANSPORT,RETIREMENT);
 for(const unit of [TRANSPORT,RETIREMENT])fail(["inactive","failed"].includes(prop(unit,"ActiveState"))&&prop(unit,"MainPID")==="0","PUBLIC_TRANSPORT_NOT_STOPPED");
 result.stage="VERIFYING_DRAINED_ZERO_ACTIVE_WORK";persist();
 for(let n=0;n<3;n++){await new Promise(r=>setTimeout(r,1000));result.drainedBeforeProof=proof("before");persist();}
 result.stage="STOPPING_CURRENT_OWNER";backendStopAttempted=true;persist();if(!initiallyStopped)ctl("stop",BACKEND);
 fail(["inactive","failed"].includes(prop(BACKEND,"ActiveState"))&&prop(BACKEND,"MainPID")==="0","CURRENT_OWNER_NOT_STOPPED");
 result.stage="VERIFYING_NO_TIMER_WAS_PAUSED";persist();result.stoppedProof=proof("stopped");result.zeroActiveWorkGatePassed=true;result.zeroWorkGatePassed=result.stoppedProof.zeroWork===true;result.noUserTimerPaused=true;persist();
 result.workflowBefore=readWorkflowSnapshot(captureCandidateSnapshot,migrationEvidence);
 assertSupportWorkflowSnapshot(result.workflowBefore,migrationEvidence.before);
 result.applicationBefore=readApplicationSnapshot();
 if(initiallyStopped&&recoveryContext.reconciliation.shutdown.mode==="ORIGINAL_PRESTART")
  equal(result.applicationBefore,recoveryContext.originalReceipt.applicationBefore,"RECOVERY_PRESTART_APPLICATION_CHANGED");
 persist();
 (recoveryMode?validateStatePreservingRecoveryPlan:validateStatePreservingUpgradePlan)(plan);
 exact(activePlanPath,result.planSha256,0,false);exact(plan.workflowMigration.evidencePath,plan.workflowMigration.evidenceSha256,0,true);
 if(recoveryMode)recoveryEvidence(review);
 releaseCustody(plan.releaseRoot);exact(plan.releaseRoot+"/scripts/install-support-backend.mjs",plan.candidateInstallerSha256,0);
 const currentCandidate=verifySupportCandidate(plan.releaseRoot);fail(currentCandidate.contentDigest===plan.artifactDigest,"CANDIDATE_CHANGED_DURING_UPGRADE");
 const {planSupportBackendInstall,applySupportBackendInstall}=await import(pathToFileURL(plan.releaseRoot+"/scripts/install-support-backend.mjs"));
 const installPlan=planSupportBackendInstall({releaseRoot:plan.releaseRoot,configurationPath:plan.configPath});
 fail(installPlan.serviceSha256===plan.proposedBackendUnitSha256&&installPlan.approvalReady===true&&installPlan.timerMode==="PRODUCTION_HANDOFF"&&installPlan.ownsTimerWriter===true&&installPlan.rollback.action==="RESTORE_PRIOR_UNIT_STOPPED","INSTALL_PLAN_CHANGED");
 stoppedPrecisionProof();whatsappReferenceProof();
 result.stage="UPGRADING_SAME_LEDGER_SOURCE";persist();const installed=await applySupportBackendInstall(installPlan,{approvedReleaseId:plan.releaseId});
 result.installationReceiptPath=installed.receiptPath;result.newUnitSha256=installed.newUnitSha256;result.previousUnitBackupPath=installed.backupPath;result.backendIdentityVerified=true;persist();
 result.stateAfter=stateIdentity();equal(result.stateAfter,stateBefore,"PORTAL_STATE_IDENTITY_CHANGED");result.persistentStateIdentityVerified=true;
 result.localHealth=await health("http://127.0.0.1:18190",plan,3);result.stage="VERIFYING_PRESERVED_TIMER_OWNERSHIP";persist();
 result.afterProof=proof("after");result.sameLedgerVerified=true;result.ownerIdentityPreserved=true;
 result.workflowAfter=readWorkflowSnapshot(captureCandidateSnapshot,migrationEvidence);
 assertSupportWorkflowSnapshot(result.workflowAfter,migrationEvidence.after);
 result.applicationAfter=readApplicationSnapshot();equal(result.applicationAfter,result.applicationBefore,"APPLICATION_ROWS_OR_SCHEMA_CHANGED");
 result.workflowStatePreserved=true;result.applicationStatePreserved=true;
 if(plan.publicationReferenceAmendment){const previous=plan.publicationReferenceAmendment.previous;
  assets({publicationPath:previous.receiptPath,publicationSha256:previous.receiptSha256,preservedPublication:
   {sourceRevision:previous.sourceRevision,buildId:previous.buildId},appRoot:previous.references.pwaArtifactRoot});
  result.nativePublication={...result.nativePublication,previousImmutablePublicationPreserved:true};
 }
 if(plan.messagingReferenceAmendment)result.messagingStaging={configurationInstalled:true,whatsappEnabled:false,
  emailEnabled:false,workerEnabled:false,settingsRevision:result.afterProof.messagingPaused.revision,
  observedAtMs:result.afterProof.completedAtMs,nativeAcceptanceVerified:false};
 persist();
 result.stage="RESTORING_EXISTING_PUBLIC_TRANSPORTS";persist();ctl("start",TRANSPORT,RETIREMENT);
 for(const [u,h]of [[TRANSPORT,plan.prior.transportUnitSha256],[RETIREMENT,plan.prior.retirementUnitSha256]]){exact("/etc/systemd/system/"+u,h,0);fail(prop(u,"ActiveState")==="active"&&prop(u,"UnitFileState")==="enabled","PUBLIC_TRANSPORT_UNVERIFIED");}
 result.transportVerified=true;result.stage="VERIFYING_PUBLIC_HEALTH";persist();
 result.publicHealth=await health("https://support.abit.ai",plan,12);
 result.stage="VERIFYING_DEVPULSE_RETIREMENT";persist();
 result.devpulseRetirement=await retirement();result.retirementVerified=true;
 result.stage="VERIFYING_PRESERVED_PUBLIC_PACKAGES";persist();
 result.publicPackages=await publicPackages(publication);result.publicOriginVerified=true;result.productionVerified=true;
 result.stage=recoveryMode?"LIVE_STATE_PRESERVING_RECOVERY_VERIFIED":"LIVE_STATE_PRESERVING_UPGRADE_VERIFIED";result.verifiedAt=new Date().toISOString();persist();
 const keys=["version","evidenceKind","stage","releaseId","sourceRevision","buildId","artifactId","artifactDigest","configSha256","backendIdentityVerified",
 "persistentStateIdentityVerified","transportVerified","publicOriginVerified","productionVerified","verifiedAt","timerMode","ownsTimerWriter",
 "sameLedgerVerified","ownerIdentityPreserved","zeroActiveWorkGatePassed","zeroWorkGatePassed","deferredReconciliation","noUserTimerPaused","retirementVerified","packageAssetsVerified",
 "stateReimported","applicationsReseeded","capabilitiesExpanded","allowedOperationAdditions","allowedOperationRemovals","workflowMigration",
 "workflowStatePreserved","applicationStatePreserved","recovery","nativePublication","nativePortalWorkflowAccepted","authenticatedClientUiAccepted","fullAcceptanceComplete","messagingStaging"];
 const pub={...Object.fromEntries(keys.map(k=>[k,result[k]])),privateEvidenceSha256:sha(readFileSync(privatePath)),publicOrigin:"https://support.abit.ai"};
 save(recoveryMode?RECOVERY_PUBLIC:PUBLIC,pub,0o644);console.log(JSON.stringify(pub));
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main().catch(async e=>{
 result.failedStage=result.stage;result.stage="RECONCILIATION_REQUIRED";result.errorCode=/^[A-Z0-9_]+$/.test(e?.code||"")?e.code:"UPGRADE_FAILED";
 result.failedAt=new Date().toISOString();if(e.receiptPath)result.installationReceiptPath=e.receiptPath;
 // Before any backend stop, restore only the unchanged current ingress if the final zero check failed.
 if(transportsStopped&&!backendStopAttempted&&!(isRecovery()&&plan.recovery.initialState==="STOPPED")){try{exact("/etc/systemd/system/"+BACKEND,plan.prior.backendUnitSha256,0);await health("http://127.0.0.1:18190",plan.prior);ctl("start",TRANSPORT,RETIREMENT);result.unchangedPriorIngressRestored=true;}catch{result.unchangedPriorIngressRestored=false;}}
 try{persist();}catch{}
 console.error(JSON.stringify({releaseId:plan?.releaseId||null,stage:result.stage,failedStage:result.failedStage,errorCode:result.errorCode,
 ledgerProofFailure:result.ledgerProofFailure||null,lastHealthProbe:result.lastHealthProbe||null,
 lastPublicPackageProbe:result.lastPublicPackageProbe||null,privateEvidence:privatePath||null,
 automaticDatabaseRestore:false,automaticOldWriterRestart:false,liveReleaseUnchanged:!transportsStopped&&!backendStopAttempted}));process.exitCode=1;
});
