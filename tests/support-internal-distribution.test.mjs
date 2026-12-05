import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { validateInternalDistribution, assertInternalDistributionCi } from "../platforms/support-dev/scripts/internal-distribution.mjs";
import { prepareProductionConfiguration, prepareDevConfiguration } from "../platforms/support-dev/scripts/prepare-config.mjs";
const originalConfig=JSON.parse(await readFile(new URL("../platforms/support-dev/configuration.production.json",import.meta.url)));
const originalReview=JSON.parse(await readFile(new URL("../platforms/support-dev/internal-distribution.json",import.meta.url)));
function inputs() { const expiry=new Date(Date.now()+86400000).toISOString();
  return {config:{...originalConfig,expiresAt:expiry},review:{...originalReview,expiresAt:expiry}}; }
test("internal unsigned desktops require a separate exact current Support review; store/default remains signed",async t=>{
  const root=await mkdtemp(join(tmpdir(),"support-internal-package-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const {config,review}=inputs();
  await prepareProductionConfiguration({config,platform:"desktop",targetRoot:root,expectedOrigin:config.origin,applicationId:config.applicationId});
  let metadata=JSON.parse(await readFile(join(root,"desktop/package.json")));
  assert.equal(metadata.build.forceCodeSigning,true);
  assert.equal(metadata.build.mac.hardenedRuntime,true);
  assert.equal(Object.hasOwn(metadata.build.mac,"identity"),false);
  assert.equal(Object.hasOwn(metadata.build.mac,"sign"),false);
  await prepareProductionConfiguration({config,platform:"desktop",targetRoot:root,expectedOrigin:config.origin,applicationId:config.applicationId,distributionReview:review});
  metadata=JSON.parse(await readFile(join(root,"desktop/package.json")));
  assert.equal(metadata.build.forceCodeSigning,false);assert.equal(metadata.build.mac.identity,"-");
  assert.equal(metadata.build.mac.sign,"./sign-internal.cjs");
  assert.equal(await readFile(join(root,"desktop/sign-internal.cjs"),"utf8"),
    await readFile(new URL("../platforms/support-dev/desktop/sign-internal.cjs",import.meta.url),"utf8"));
  assert.equal(metadata.version,review.version);
  assert.equal(metadata.build.appId,"ai.abit.supportportal");
  assert.match(metadata.build.nsis.artifactName,/^ABiT-Support-/);assert.doesNotMatch(metadata.build.nsis.artifactName,/DEV/);
  const packedConfig=JSON.parse(await readFile(join(root,"desktop/configuration.json")));
  assert.equal(Object.hasOwn(packedConfig,"channel"),false);assert.equal(packedConfig.origin,config.origin);
  await prepareProductionConfiguration({config,platform:"desktop",targetRoot:root,expectedOrigin:config.origin,applicationId:config.applicationId});
  metadata=JSON.parse(await readFile(join(root,"desktop/package.json")));
  assert.equal(metadata.build.forceCodeSigning,true);
  assert.equal(Object.hasOwn(metadata.build.mac,"sign"),false);
  assert.equal(Object.hasOwn(metadata.build.mac,"identity"),false);
});
test("internal review cannot allow another origin, debug Android, fake iOS release or unsigned public/store distribution",()=>{
  const {config,review}=inputs();
  assert.equal(validateInternalDistribution(review,config).channel,"INTERNAL");
  for(const patch of [{channel:"PUBLIC"},{origin:"https://devpulse.abit.ai"},{applicationId:"ai.abit.devpulse.timelog"},
    {androidSigning:"debug"},{iosDistribution:"IPA"},{macosNotarized:true},{reviewed:false},{expiresAt:"2020-01-01T00:00:00Z"},
    {androidVersionCode:0},{extra:true},{reviewId:"other-review"}])
    assert.throws(()=>validateInternalDistribution({...review,...patch},config));
});
test("all native package lanes require exact manual194 source and explicit internal distribution",()=>{
  const env={TF_BUILD:"True",SYSTEM_DEFINITIONID:"194",BUILD_SOURCEBRANCH:"refs/heads/dev/support-v2-w01-20261201",
    BUILD_REASON:"Manual",SUPPORT_INTERNAL_DISTRIBUTION:"true",BUILD_SOURCEVERSION:"a".repeat(40),BUILD_BUILDID:"123"};
  assert.doesNotThrow(()=>assertInternalDistributionCi(env));
  assert.doesNotThrow(()=>assertInternalDistributionCi(env,"android"));
  for(const patch of [{SYSTEM_DEFINITIONID:"197"},{TF_BUILD:"false"},{SUPPORT_INTERNAL_DISTRIBUTION:"false"},{BUILD_REASON:"IndividualCI"}])
    assert.throws(()=>assertInternalDistributionCi({...env,...patch},"android"));
});
test("prepared internal Android version is explicit while source/default signing guard is retained",async t=>{
  const root=await mkdtemp(join(tmpdir(),"support-android-package-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const {config,review}=inputs();
  await prepareProductionConfiguration({config,platform:"android",targetRoot:root,expectedOrigin:config.origin,
    applicationId:config.applicationId,distributionReview:review});
  const profile=JSON.parse(await readFile(join(root,"android/support-build-profile.json")));
  assert.equal(profile.version,"1.0.1");assert.equal(profile.versionCode,2);
  assert.equal(profile.origin,"https://support.abit.ai");
  const gradle=await readFile(new URL("../platforms/support-dev/android/app/build.gradle",import.meta.url),"utf8");
  assert.match(gradle,/!signingAvailable/);assert.match(gradle,/SUPPORT_PLATFORM_RELEASE_REVIEW_ID/);
});

test("FE16 production password reset handoff is limited to the official ERP origin",()=>{
  const {config,review}=inputs();
  assert.deepEqual(config.externalOrigins,["https://erp.abit.ai"]);
  assert.equal(validateInternalDistribution(review,config).origin,"https://support.abit.ai");
  for(const externalOrigins of [[],["https://evil.test"],["https://erp.abit.ai","https://evil.test"],["https://devpulse.abit.ai"]])
    assert.throws(()=>validateInternalDistribution(review,{...config,externalOrigins}));
});
test("FE17 Electron runtime dependency and lock resolve to the same exact supported stable version",async()=>{
  const metadata=JSON.parse(await readFile(new URL("../platforms/support-dev/desktop/package.json",import.meta.url)));
  const lock=JSON.parse(await readFile(new URL("../platforms/support-dev/desktop/package-lock.json",import.meta.url)));
  assert.equal(metadata.devDependencies.electron,"45.6.1");
  assert.equal(lock.packages[""].devDependencies.electron,metadata.devDependencies.electron);
  assert.equal(lock.packages["node_modules/electron"].version,metadata.devDependencies.electron);
  assert.match(lock.packages["node_modules/electron"].integrity,/^sha512-/);
});
