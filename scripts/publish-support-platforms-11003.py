#!/usr/bin/env python3
"""Exact Azure194/11003 native/PWA publication. No runtime activation.
Reuses reviewed assembler parsing. inspect/prepare-approval write nothing.
apply-seal requires separate root-owned approval and immutable exact inputs.
No network, subprocess, credentials, database or service operations.
"""
import argparse,contextlib,datetime,hashlib,io,json,os,pathlib,pwd,re,stat,struct,sys,zipfile
from types import SimpleNamespace
ORIGIN='https://support.abit.ai';APP='ai.abit.supportportal'
BRANCH='refs/heads/dev/support-v2-w01-20261201'
PWA_NAMES=('manifest.webmanifest','sw.js','icon-192.png','icon-512.png','unconfigured.html',
           'bootstrap.js','configuration.json','build-profile.json')
ENTRY_KEYS=('id','version','fileName','bytes','sha256','packageKind','buildId','sourceRevision',
            'configurationSha256','signing','notarized','signerSha256')
def fail(code):raise RuntimeError(code)
def digest(raw):return hashlib.sha256(raw).hexdigest()
def canonical(value):return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
def is_hash(value):return isinstance(value,str)and re.fullmatch('[a-f0-9]{64}',value)is not None
def regular(path,maximum=512*1024*1024):
    if isinstance(path,ArchiveMember):
        need(0<path.info.file_size<=maximum,'REGULAR_BOUNDED_INPUT_REQUIRED');return path
    path=pathlib.Path(path)
    if not path.is_absolute()or str(path)!=str(path.resolve(strict=True)):fail('CANONICAL_INPUT_REQUIRED')
    s=path.lstat()
    if not stat.S_ISREG(s.st_mode)or s.st_nlink!=1 or s.st_size>maximum:fail('REGULAR_BOUNDED_INPUT_REQUIRED')
    return path
def read_json(path,maximum=2*1024*1024):
    p=regular(path,maximum);b=p.read_bytes()
    try:v=loads(b)
    except Exception:fail('EVIDENCE_JSON_INVALID')
    if not isinstance(v,dict):fail('EVIDENCE_OBJECT_REQUIRED')
    return v,digest(b)
def file_hash(path):
    with regular(path).open('rb')as f:return hashlib.file_digest(f,'sha256').hexdigest()
def directory(path):
    if isinstance(path,ArchiveRoot):return path
    p=pathlib.Path(path)
    if not p.is_absolute()or str(p)!=str(p.resolve(strict=True))or not p.is_dir():fail('CANONICAL_DIRECTORY_REQUIRED')
    return p
def source_build(proof,build_id,definition_id,source):
    if str(proof.get('id'))!=str(build_id)or proof.get('definition',{}).get('id')!=definition_id or \
       proof.get('sourceVersion')!=source or proof.get('sourceBranch')!=BRANCH or \
       proof.get('status')!='completed'or proof.get('result')!='succeeded'or proof.get('reason')!='manual':
        fail('ACTUAL_SUCCESSFUL_AZURE_BUILD_REQUIRED')
def validate_configuration(c):
    expected={'schemaVersion','environment','reviewed','applicationId','origin','startPath','externalOrigins',
              'reviewId','reviewedBy','expiresAt'}
    if set(c)!=expected or c.get('schemaVersion')!=1 or c.get('environment')!='PRODUCTION'or c.get('reviewed')is not True or \
       c.get('applicationId')!=APP or c.get('origin')!=ORIGIN or c.get('startPath')!='/#support-portal'or c.get('externalOrigins')!=['https://erp.abit.ai']:
        fail('EXACT_PRODUCTION_CONFIGURATION_REQUIRED')
    if not all(isinstance(c.get(k),str)and c[k]and len(c[k])<=180 for k in('reviewId','reviewedBy')):fail('REVIEW_IDENTITY_REQUIRED')
    try:expiry=datetime.datetime.fromisoformat(c['expiresAt'].replace('Z','+00:00'))
    except Exception:fail('REVIEW_EXPIRY_INVALID')
    if expiry.tzinfo is None or expiry<=datetime.datetime.now(datetime.timezone.utc):fail('CURRENT_REVIEW_REQUIRED')
def zip_bytes(z,name,maximum):
    matches=[v for v in z.infolist()if v.filename==name]
    if len(matches)!=1 or matches[0].file_size>maximum or stat.S_ISLNK(matches[0].external_attr>>16):fail('BOUNDED_EMBEDDED_FILE_REQUIRED')
    return z.read(matches[0])
def asar_file(asar,name):
    if len(asar)<16:fail('ASAR_HEADER_INVALID')
    size=struct.unpack_from('<I',asar,4)[0];n=struct.unpack_from('<I',asar,12)[0]
    if n>4*1024*1024 or n+16>len(asar)or size+8>len(asar):fail('ASAR_HEADER_BOUNDS_INVALID')
    tree=loads(asar[16:16+n]);node=tree.get('files',{}).get(name)
    if not isinstance(node,dict)or node.get('unpacked')or node.get('link')or not re.fullmatch('[0-9]+',str(node.get('offset',''))):fail('EMBEDDED_ASAR_FILE_REQUIRED')
    offset=8+size+int(node['offset']);length=node.get('size')
    if not isinstance(length,int)or length<0 or length>4*1024*1024 or offset+length>len(asar):fail('EMBEDDED_ASAR_BOUNDS_INVALID')
    return asar[offset:offset+length]
def inspect_mac(path,entry,config_hash):
    with zipfile.ZipFile(io.BytesIO(path.read_bytes()))as z:
        names=z.namelist()
        if len(names)>50000 or any(n.startswith('/')or '..'in n.split('/')for n in names):fail('MAC_ARCHIVE_PATH_INVALID')
        candidates=[n for n in names if n.endswith('.app/Contents/Resources/app.asar')]
        if len(candidates)!=1:fail('EXACT_MAC_APP_REQUIRED')
        blob=zip_bytes(z,candidates[0],32*1024*1024)
    if digest(blob)!=entry['embedded']['asarSha256']:fail('MAC_EMBEDDED_ASAR_PROOF_CHANGED')
    raw_config=asar_file(blob,'configuration.json');c=loads(raw_config);validate_configuration(c)
    raw_profile=asar_file(blob,'build-profile.cjs')
    match=re.fullmatch(rb'"use strict";\s*module\.exports = Object\.freeze\((\{[\s\S]*\})\);\s*',raw_profile)
    if not match:fail('MAC_EMBEDDED_PROFILE_INVALID')
    profile=loads(match.group(1));metadata=loads(asar_file(blob,'package.json'))
    if digest(raw_config)!=config_hash or digest(raw_profile)!=entry['embedded']['profileSha256']or \
       profile.get('configurationSha256')!=config_hash or profile.get('origin')!=ORIGIN or profile.get('applicationId')!=APP or \
       profile.get('environment')!='PRODUCTION'or metadata.get('version')!=entry['version']or \
       metadata.get('supportPackageIdentity',{}).get('applicationId')!=APP or metadata.get('supportPackageIdentity',{}).get('environment')!='PRODUCTION':
        fail('MAC_EXTRACTED_CONFIGURATION_CHANGED')
def android_certificate(blob):
    end=blob.rfind(b'PK\x05\x06')
    if end<0 or end+20>len(blob):fail('APK_DIRECTORY_INVALID')
    cd=struct.unpack_from('<I',blob,end+16)[0]
    if cd<24 or blob[cd-16:cd]!=b'APK Sig Block 42':fail('APK_V2_SIGNATURE_BLOCK_REQUIRED')
    size=struct.unpack_from('<Q',blob,cd-24)[0]
    if size>cd-8:fail('APK_SIGNING_BLOCK_BOUNDS')
    position=cd-size;certificates=[]
    def lp(buf,start=0):
        if start+4>len(buf):fail('APK_SIGNING_RECORD_BOUNDS')
        length=struct.unpack_from('<I',buf,start)[0]
        if start+4+length>len(buf):fail('APK_SIGNING_RECORD_BOUNDS')
        return buf[start+4:start+4+length],start+4+length
    while position<cd-24:
        if position+12>cd-24:fail('APK_SIGNING_ENTRY_BOUNDS')
        n=struct.unpack_from('<Q',blob,position)[0];kind=struct.unpack_from('<I',blob,position+8)[0]
        if n<4 or position+8+n>cd-24:fail('APK_SIGNING_ENTRY_BOUNDS')
        value=blob[position+12:position+8+n];position+=8+n
        if kind==0x7109871a:
            signers,_=lp(value);signer,following=lp(signers)
            if following!=len(signers):fail('APK_SINGLE_SIGNER_REQUIRED')
            signed,_=lp(signer);_,offset=lp(signed);sequence,_=lp(signed,offset);cert,_=lp(sequence)
            certificates.append(digest(cert))
    if len(certificates)!=1:fail('APK_SINGLE_V2_CERTIFICATE_REQUIRED')
    return certificates[0]
def inspect_android(path,entry,config_hash,signer):
    with zipfile.ZipFile(io.BytesIO(path.read_bytes()))as z:
        raw=zip_bytes(z,'assets/configuration.json',32768);c=loads(raw);validate_configuration(c)
        dex=compiled_android_identity(z)
    if digest(raw)!=config_hash or ORIGIN.encode()not in dex or config_hash.encode()not in dex or b'PRODUCTION'not in dex:
        fail('APK_EXTRACTED_CONFIGURATION_CHANGED')
    if android_certificate(path.read_bytes())!=signer or entry.get('signerSha256')!=signer:fail('APK_PUBLIC_SIGNER_CHANGED')
def verify_inputs(args):
    if not re.fullmatch('[a-f0-9]{40}',args.source)or not re.fullmatch('[1-9][0-9]{3,12}',args.build_id):fail('EXACT_SOURCE_AND_BUILDS_REQUIRED')
    ci,ci_hash=read_json(args.ci_build_proof)
    source_build(ci,args.build_id,194,args.source)
    signer,signer_hash=read_json(args.signer_public)
    if signer.get('applicationId')!=APP or not is_hash(signer.get('signerSha256'))or signer.get('privateMaterialPublished',False)is not False:
        fail('ACTUAL_SUPPORT_PUBLIC_SIGNER_REQUIRED')
    signer_fingerprint=signer['signerSha256']
    if signer_fingerprint=='facc7d018b667cb5421b22dd650472715deb3b72ae4b781bc79ae15adb36f069':fail('LEGACY_DEVPULSE_KEY_REUSE_NOT_REVIEWED')
    pwa=directory(args.pwa);evidence,evidence_hash=read_json(pwa/'build-evidence.json')
    config_path=regular(pwa/'configuration.json',32768);config_bytes=config_path.read_bytes();config=loads(config_bytes)
    validate_configuration(config);config_hash=digest(config_bytes)
    if evidence.get('schemaVersion')!=1 or evidence.get('platform')!='pwa'or evidence.get('environment')!='PRODUCTION-candidate'or \
       evidence.get('sourceCommit')!=args.source or str(evidence.get('buildId'))!=args.build_id or str(evidence.get('definitionId'))!='194'or \
       evidence.get('applicationId')!=APP or evidence.get('productionDeployed')is not False or evidence.get('installedWorkflowAcceptance')!='pending':
        fail('MATCHING_PWA_AZURE_EVIDENCE_REQUIRED')
    runtime=evidence.get('runtimeConfiguration',{})
    if runtime.get('reviewed')is not True or runtime.get('origin')!=ORIGIN or runtime.get('reviewId')!=config['reviewId']or \
       runtime.get('configurationSha256')!=config_hash or runtime.get('state')!='REVIEWED_PRODUCTION_PACKAGE_ONLY':
        fail('PWA_CONFIGURATION_EVIDENCE_CHANGED')
    listed=evidence.get('artifacts')
    if not isinstance(listed,list)or len(listed)!=len(PWA_NAMES)or {v.get('path')for v in listed}!=set(PWA_NAMES):fail('EXACT_PWA_FILES_REQUIRED')
    assets=[];sha_by_name={}
    for name in PWA_NAMES:
        row=next(v for v in listed if v['path']==name);path=regular(pwa/name,4*1024*1024);h=file_hash(path)
        if path.stat().st_size!=row.get('bytes')or h!=row.get('sha256'):fail('PWA_ASSET_HASH_CHANGED')
        assets.append({'fileName':name,'sourcePath':str(path),'bytes':path.stat().st_size,'sha256':h});sha_by_name[name]=h
    profile,_=read_json(pwa/'build-profile.json')
    if profile.get('schemaVersion')!=1 or profile.get('environment')!='PRODUCTION'or profile.get('origin')!=ORIGIN or \
       profile.get('applicationId')!=APP or profile.get('configurationSha256')!=config_hash or profile.get('reviewId')!=config['reviewId']or \
       profile.get('basePath')!='/support-app/'or profile.get('bootstrapSha256')!=sha_by_name['bootstrap.js']:
        fail('PWA_PACKAGED_PROFILE_CHANGED')
    for name in('manifest.webmanifest','sw.js','icon-192.png','icon-512.png','unconfigured.html'):
        if profile.get('assetsSha256',{}).get(name)!=sha_by_name[name]:fail('PWA_PROFILE_ASSET_HASH_CHANGED')
    manifest,_=read_json(pwa/'manifest.webmanifest')
    if manifest.get('id')!='/support-app'or manifest.get('start_url')!='/#support-portal'or manifest.get('scope')!='/':fail('PWA_START_PATH_CHANGED')
    entries=[];proofs=[]
    expected_ids={'windows':{'windows-x64'},'macos':{'mac-arm64','mac-x64'},'android':{'android'}}
    for platform in('windows','macos','android'):
        root=directory(getattr(args,platform));proof,proof_hash=read_json(root/'package-verification.json')
        expected_build=args.build_id
        if proof.get('schemaVersion')!=1 or proof.get('channel')!='INTERNAL'or proof.get('platform')!=platform or \
           proof.get('environment')!='PRODUCTION'or proof.get('applicationId')!=APP or proof.get('origin')!=ORIGIN or \
           proof.get('reviewId')!=config['reviewId']or proof.get('reviewedBy')!=config['reviewedBy']or \
           proof.get('sourceRevision')!=args.source or str(proof.get('buildId'))!=expected_build or \
           proof.get('definitionId')!=194 or \
           proof.get('deviceAcceptance')!='pending'or proof.get('productionDeployed')is not False or \
           proof.get('configurationExtractedFromFinalPackage')is not True:
            fail('MATCHING_FINAL_NATIVE_PACKAGE_PROOF_REQUIRED')
        rows=proof.get('entries')
        if not isinstance(rows,list)or len(rows)!=len(expected_ids[platform])or {v.get('id')for v in rows}!=expected_ids[platform]:
            fail('EXACT_NATIVE_PACKAGE_SET_REQUIRED')
        if platform=='android':
            if proof.get('signatureVerified')is not True or \
               proof.get('signatureSchemeV2')is not True or proof.get('debuggable')is not False or \
               proof.get('compiledOriginAndConfigurationShaVerified')is not True or proof.get('approvedSecretTransfer')is not True or \
               proof.get('privateMaterialPublished')is not False:
                fail('ACTUAL_RELEASE_APK_VERIFICATION_REQUIRED')
        elif proof.get('signingMaterialExported')is not False:fail('DESKTOP_SIGNING_MATERIAL_BOUNDARY_REQUIRED')
        for row in rows:
            item={k:row[k]for k in ENTRY_KEYS if k in row};id=item.get('id');name=item.get('fileName')
            extension='.apk'if platform=='android'else'.exe'if platform=='windows'else'.zip'
            if not isinstance(name,str)or not re.fullmatch(r'ABiT-Support-[0-9]+\.[0-9]+\.[0-9]+-(?:x64|arm64|android)\.(?:exe|zip|apk)',name)or \
               not name.endswith(extension)or item.get('packageKind')!='release'or item.get('sourceRevision')!=args.source or \
               str(item.get('buildId'))!=expected_build or item.get('configurationSha256')!=config_hash or \
               not is_hash(item.get('sha256'))or not isinstance(item.get('bytes'),int)or item['bytes']<4 or item['bytes']>512*1024*1024 or \
               item.get('notarized')is not False:fail('EXACT_RELEASE_ENTRY_REQUIRED')
            path=regular(root/name)
            if path.stat().st_size!=item['bytes']or file_hash(path)!=item['sha256']:fail('NATIVE_ARTIFACT_HASH_CHANGED')
            with path.open('rb')as f:magic=f.read(4)
            if(platform=='windows'and not magic.startswith(b'MZ'))or(platform!='windows'and magic!=b'PK\x03\x04'):fail('NATIVE_ARTIFACT_TYPE_CHANGED')
            if platform=='android':
                if item.get('signing')!='signed':fail('SIGNED_RELEASE_APK_REQUIRED')
                inspect_android(path,row,config_hash,signer_fingerprint)
            else:
                embedded=row.get('embedded',{});signature=row.get('signature',{})
                if item.get('signing')!='unsigned-internal'or item.get('signerSha256')is not None or \
                   embedded.get('configurationSha256')!=config_hash or embedded.get('applicationId')!=APP or embedded.get('origin')!=ORIGIN or \
                   embedded.get('version')!=item.get('version')or embedded.get('sourceGuardMatches')is not True or \
                   not is_hash(embedded.get('profileSha256'))or not is_hash(embedded.get('asarSha256'))or signature.get('hasSigner')is not False:
                    fail('DESKTOP_EXTRACTED_PACKAGE_PROOF_REQUIRED')
                if platform=='windows'and signature.get('status')!='NotSigned':fail('UNSIGNED_WINDOWS_DISCLOSURE_REQUIRED')
                if platform=='macos':
                    if signature.get('status')not in('unsigned','ad-hoc-no-trusted-signer')or signature.get('notarized')is not False:
                        fail('UNSIGNED_MAC_DISCLOSURE_REQUIRED')
                    inspect_mac(path,row,config_hash)
            assets.append({'fileName':name,'sourcePath':str(path),'bytes':item['bytes'],'sha256':item['sha256']})
            entries.append(item)
        proofs.append({'platform':platform,'path':str(root/'package-verification.json'),'sha256':proof_hash,'buildId':expected_build})
    if len({row['fileName']for row in assets})!=len(assets)or len({v.get('version')for v in entries})!=1:fail('PUBLICATION_INVENTORY_CONFLICT')
    catalog={'schemaVersion':1,'environment':'PRODUCTION','applicationId':APP,'origin':ORIGIN,'reviewed':True,
        'reviewId':config['reviewId'],'reviewedBy':config['reviewedBy'],'entries':sorted(entries,key=lambda v:v['id'])}
    plan={'schemaVersion':1,'sourceRevision':args.source,'buildId':args.build_id,'androidBuildId':args.build_id,
        'applicationId':APP,'origin':ORIGIN,'configurationSha256':config_hash,'catalog':catalog,'assets':sorted(assets,key=lambda v:v['fileName']),
        'pwaEvidence':{'path':str(pwa/'build-evidence.json'),'sha256':evidence_hash},
        'nativeEvidence':proofs,'ciProofSha256':ci_hash,'allPlatformDefinitionId':194,
        'signerPublicProofSha256':signer_hash,'signerSha256':signer_fingerprint,
        'deviceAcceptance':'pending','nativeBusinessWrites':0,'servicesChanged':False}
    return plan,config_bytes

BUILD=11003
SOURCE='93cac57f515b4b337e340f167b21b0a6b23d24e3'
VERSION='1.0.1'
PURPOSE='SUPPORT_NATIVE_PWA_PUBLICATION_11003'
CONFIG_SHA='eb095324e829f9014b6560b98ceaf22c81cb0b9ccc99eebffaf3cf793abf7e02'
SIGNER='8d1ca1fba722035eb172d59e8c9643184357a83ee58b4634b3532d4536a849cb'
SIGNER_PROOF='3819ab831a7d5cd555f754cc976a87de563f951d11c4b37cac210a6d65123f11'
REVIEW_ID='support-audit36-native-candidate-20261205'
REVIEWER='ABiT Support source remediation review'
INPUT_ROOTS=('/srv/abit-dev-linux/support-portal-dev/logs','/opt/abit-support/evidence')
APPROVAL=pathlib.Path('/opt/abit-support/evidence/support-apps-publication-review-11003-93cac57f.json')
DEST={
 'assetRoot':'/opt/abit-support/releases/apps-11003-93cac57f',
 'manifestFile':'/opt/abit-support/configuration/support-app-downloads-93cac57f.json',
 'configurationFile':'/opt/abit-support/configuration/support-platform-93cac57f.json',
 'receipt':'/opt/abit-support/evidence/support-apps-publication-11003-93cac57f.json'}
ARCHIVES={
 'support-pwa-internal':(6249,69909,'5fcbf795eecad460d4a1cb7a44eda434cee4294f8fdbeb55a4dd8015f867d952'),
 'support-macos-internal':(6251,252574276,'c72e9bf22e78000b1b5d3f28b2a5615cdc099f174a742188e5c03e7f5748fbcf'),
 'support-android-internal':(6252,976340,'c5de6af1959eb493fd5bfcdbb345b022398dc885408d47483930114480b7890b'),
 'support-windows-internal':(6253,120995309,'2e170803331474fc9cd406c202bdaad4a0b6b3881cc312fa0c6298d7c9104096')}
PACKAGES={
 'windows-x64':('support-windows-internal','ABiT-Support-1.0.1-x64.exe',114710792,'ab628de4542f2891c4fdff7e20f7e2ab9ec27c6c60b3533f7d35a9ed056ceec6'),
 'mac-arm64':('support-macos-internal','ABiT-Support-1.0.1-arm64.zip',116719963,'281c22832561e334b114c2d53c1de5e4e3b982cda301adf48efb584c3a165389'),
 'mac-x64':('support-macos-internal','ABiT-Support-1.0.1-x64.zip',122845893,'1c94234df15f4f8a6d8355289b0f167eb9b24ba8a22539872f11b1c1686d5e1e'),
 'android':('support-android-internal','ABiT-Support-1.0.1-android.apk',946238,'0de06b1332860b354ebd42b4c965eba8fc26680bbe685e3c991530de1cc1444d')}
PWA={
 'bootstrap.js':(16505,'4cdacab99b8662218b998dc46b1bb3969df203c0e2984cef4cdb5478c0f06993'),
 'build-profile.json':(921,'0e18a31d526cbe0218f8428e952552f92184e3597ed2283fc61ce92d0c50651b'),
 'configuration.json':(408,CONFIG_SHA),
 'icon-192.png':(10713,'ab653e2278677d5895ea329257e2c59deee6a49efb598eee2eb3bf9fc795736c'),
 'icon-512.png':(45311,'c5b603df933c1731e26c5b8bb5d13c21830706ccee3f648a42b6caa3bfdc00b5'),
 'manifest.webmanifest':(457,'edfe89dffd1f5d53dc190bc466644cb0f0af390dd4872ffb88a6039ea45ba6a2'),
 'sw.js':(1802,'199ba56bd577b491c28fc39570eb8aeeb9ad01ec7a089e826986084b3036bb9d'),
 'unconfigured.html':(453,'049235be62ac901174e31844ab9de92129522f1703685b4e698077cf49eecc01')}
SMOKE={
 'support-time-اردو.csv':(58,'32ad0d2ed828c1fb1999bc007ebec599d2f6ca162e3397d42246b0e8ccfcc3ed'),
 'support-time.pdf':(76,'0555075436e7fa2b272292c2308ac685a576de6739cca7b0583898e69f10fa0a'),
 'support-app.exe':(110003,'040b8520baabeba7e286eaa38efab5f6d40bee5b9f0f7597595b910389a64866')}
MAX_ARCHIVE=512*1024*1024
def need(ok,code):
 if not ok:fail(code)
def pretty(value):return(json.dumps(value,indent=2,ensure_ascii=False,allow_nan=False)+'\n').encode()
def loads(raw):
 def unique(rows):
  result={}
  for key,value in rows:
   need(key not in result,'DUPLICATE_JSON_KEY');result[key]=value
  return result
 try:return json.loads(raw,object_pairs_hook=unique,parse_constant=lambda _:fail('NONFINITE_JSON_VALUE'))
 except RuntimeError:raise
 except (ValueError,UnicodeError):fail('EVIDENCE_JSON_INVALID')
def fingerprint(s):return(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns,s.st_mode,s.st_uid)
def sealed_regular(path,maximum=4*1024*1024,sealed=False):
 s=regular(path,maximum).stat()
 if sealed:need(s.st_uid==0 and s.st_mode&0o222==0,'ROOT_SEALED_INPUT_REQUIRED')
 return s
def read_input(path,sealed=False,maximum=4*1024*1024):
 before=sealed_regular(path,maximum,sealed)
 with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW),'rb')as stream:
  need(fingerprint(os.fstat(stream.fileno()))==fingerprint(before),'INPUT_CHANGED_DURING_READ')
  raw=stream.read(maximum+1)
  need(len(raw)==before.st_size and fingerprint(os.fstat(stream.fileno()))==fingerprint(before),'INPUT_CHANGED_DURING_READ')
 return raw
def expected_members(name):
 if name=='support-pwa-internal':return set(PWA)|{'build-evidence.json'}
 base={'package-verification.json'}|{v[1]for v in PACKAGES.values()if v[0]==name}
 if name=='support-android-internal':return base|{'signing-public.json','lint-results-release.xml'}
 return base|{'desktop-package-lock.json','native-smoke/native-download-smoke.json'}|{'native-smoke/'+n for n in SMOKE}
def validate_archive_inventory(name,rows):
 need(name in ARCHIVES and len(rows)<=32,'PACKAGE_ARCHIVE_BOUNDS')
 expected={name+'/'+v for v in expected_members(name)};seen=set();actual=set();total=0
 for row in rows:
  text=row.filename;p=pathlib.PurePosixPath(text);mode=stat.S_IFMT(row.external_attr>>16)
  need(text not in seen and not p.is_absolute()and '..'not in p.parts and '\\'not in text and '\x00'not in text and
       not row.flag_bits&1 and mode in(0,stat.S_IFREG,stat.S_IFDIR),'PACKAGE_ARCHIVE_PATH_INVALID')
  seen.add(text)
  if row.is_dir():
   need(text==name+'/'or name in('support-macos-internal','support-windows-internal')and text==name+'/native-smoke/','UNEXPECTED_PACKAGE_DIRECTORY')
   continue
  need(mode in(0,stat.S_IFREG)and text in expected and 0<row.file_size<=MAX_ARCHIVE,'UNEXPECTED_PACKAGE_FILE')
  actual.add(text);total+=row.file_size
 need(actual==expected and total<=768*1024*1024,'PACKAGE_INVENTORY_CHANGED')
class ArchiveMember:
 def __init__(self,root,name):
  self.root,self.name=root,name;self.info=root.archive.getinfo(root.name+'/'+name)
 def __str__(self):return str(self.root.path)+'!/'+self.root.name+'/'+self.name
 def stat(self):return SimpleNamespace(st_size=self.info.file_size)
 def open(self,mode):
  need(mode=='rb','READ_ONLY_ARCHIVE_REQUIRED')
  return self.root.archive.open(self.info)
 def read_bytes(self):
  need(0<self.info.file_size<=MAX_ARCHIVE,'BOUNDED_EMBEDDED_FILE_REQUIRED')
  with self.open('rb')as stream:raw=stream.read(self.info.file_size+1)
  need(len(raw)==self.info.file_size,'ARCHIVE_MEMBER_LENGTH_CHANGED')
  return raw
class ArchiveRoot:
 def __init__(self,name,record,root,sealed=False):
  self.name=name;self.path=pathlib.Path(root)/('azure-release-11003-'+name+'.zip');self.stream=None;self.archive=None
  artifact,size,h=ARCHIVES[name]
  need(record=={'name':name,'artifactId':artifact,'archivePath':str(self.path),'bytes':size,'sha256':h},'EXACT_DOWNLOAD_RECEIPT_REQUIRED')
  before=sealed_regular(self.path,MAX_ARCHIVE,sealed);need(before.st_size==size,'ARCHIVE_BYTE_IDENTITY_CHANGED')
  self.stream=os.fdopen(os.open(self.path,os.O_RDONLY|os.O_NOFOLLOW),'rb')
  try:
   need(fingerprint(os.fstat(self.stream.fileno()))==fingerprint(before),'INPUT_CHANGED_DURING_READ')
   need(hashlib.file_digest(self.stream,'sha256').hexdigest()==h,'ARCHIVE_BYTE_IDENTITY_CHANGED')
   self.before=before;self.unchanged();self.stream.seek(0);self.archive=zipfile.ZipFile(self.stream)
   validate_archive_inventory(name,self.archive.infolist())
  except BaseException:self.close();raise
 def __truediv__(self,name):
  need(name in expected_members(self.name),'UNEXPECTED_PACKAGE_FILE')
  return ArchiveMember(self,name)
 def unchanged(self):need(fingerprint(os.fstat(self.stream.fileno()))==fingerprint(self.before),'INPUT_CHANGED_DURING_READ')
 def close(self):
  if self.archive:self.archive.close()
  if self.stream:self.stream.close()
def compiled_android_identity(z):
 names=z.namelist()
 need(len(names)<=50000 and len(set(names))==len(names)and all(not n.startswith('/')and '..'not in n.split('/')and '\\'not in n for n in names),'APK_ARCHIVE_PATH_INVALID')
 dex_names=sorted(n for n in names if re.fullmatch(r'classes[0-9]*\.dex',n))
 need(0<len(dex_names)<=16 and sum(z.getinfo(n).file_size for n in dex_names)<=128*1024*1024,'APK_COMPILED_CLASSES_BOUND')
 # All compiled DEX members, just as the Azure APK verifier, with explicit bounds.
 return b''.join(zip_bytes(z,n,32*1024*1024)for n in dex_names)
def validate_ci(build,timeline,metadata,diagnostic,receipts):
 source_build(build,BUILD,194,SOURCE)
 jobs=[v for v in timeline.get('records',[])if v.get('type')=='Job']
 wanted={'ValidateSupportCandidate.__default','PackageSupportMacInternal.__default','PackageSupportWindowsInternal.__default','PackageSupportAndroidInternal.__default'}
 need(len(jobs)==4 and {v.get('identifier')for v in jobs}==wanted and
      all(v.get('state')=='completed'and v.get('result')=='succeeded'for v in jobs),'EXACT_FOUR_SUCCESSFUL_JOBS_REQUIRED')
 for name,(artifact,_,_)in ARCHIVES.items():
  rows=[v for v in metadata.get('value',[])if v.get('name')==name]
  need(len(rows)==1 and rows[0].get('id')==artifact,'EXACT_AZURE_ARTIFACT_REQUIRED')
 need(diagnostic.get('buildId')==BUILD and diagnostic.get('sourceRevision')==SOURCE and diagnostic.get('definitionId')==194 and
      diagnostic.get('existingIdentityVerified')is True and all(diagnostic.get(k)is False for k in
      ('signedUrlsStored','credentialsCopied','servicesChanged','sourceExecuted')),'AUTHENTICATED_DOWNLOAD_BOUNDARY_REQUIRED')
 need(isinstance(receipts,list)and len(receipts)==4 and all(isinstance(v,dict)for v in receipts)and
      {v.get('name')for v in receipts}==set(ARCHIVES),'EXACT_DOWNLOAD_RECEIPT_REQUIRED')
def validate_smoke(proof,platform,read):
 need(proof.get('schemaVersion')==1 and proof.get('buildId')==BUILD and proof.get('sourceRevision')==SOURCE and
      proof.get('electronVersion')=='45.6.1'and proof.get('platform')==('win32'if platform=='windows'else'darwin')and
      proof.get('architecture')=='x64'and proof.get('configurationSha256')==CONFIG_SHA and
      all(proof.get(k)is True for k in('isolatedProfile','syntheticOnly','rendererSandbox','contextIsolation'))and
      proof.get('productionRequests')==0 and proof.get('productionDeployed')is False,'EXACT_NATIVE_ENGINE_PROOF_REQUIRED')
 need(proof.get('startup')=={'entryPoint':'main.cjs','loaded':True,'syntheticOnly':True,'isolatedProfile':True,
      'rendererSandbox':True,'contextIsolation':True,'nodeIntegration':False,'webSecurity':True},'ACTUAL_DESKTOP_STARTUP_PROOF_REQUIRED')
 rows=proof.get('records')
 need(isinstance(rows,list)and len(rows)==3 and {v.get('fileName')for v in rows}==set(SMOKE),'NATIVE_SAVE_PROOF_REQUIRED')
 for row in rows:
  size,h=SMOKE[row['fileName']];raw=read('native-smoke/'+row['fileName'])
  need(len(raw)==size and digest(raw)==h and row.get('bytes')==size and row.get('sha256')==h and
       row.get('state')=='completed'and row.get('ownedWebContents')is True and row.get('initiator')==ORIGIN,'NATIVE_SAVED_BYTES_CHANGED')
 denied=proof.get('denials');cases={'different WebContents at trusted origin':(False,ORIGIN),
  'foreign origin in owned WebContents':(True,'https://foreign.support-fixture.test')}
 need(isinstance(denied,list)and len(denied)==2 and {v.get('scenario')for v in denied}==set(cases)and
      all(v.get('prevented')is True and v.get('savedBytes')==0 and v.get('ownedWebContents')is cases[v['scenario']][0]and
          v.get('initiator')==cases[v['scenario']][1]for v in denied),'NATIVE_DENIAL_PROOF_REQUIRED')
def validate_exact_plan(plan):
 need(plan.get('sourceRevision')==SOURCE and str(plan.get('buildId'))==str(BUILD)and
      plan.get('configurationSha256')==CONFIG_SHA and plan.get('signerSha256')==SIGNER and
      plan.get('signerPublicProofSha256')==SIGNER_PROOF,'EXACT_PUBLICATION_IDENTITY_REQUIRED')
 rows=plan['catalog']['entries'];need(len(rows)==4 and {v.get('id')for v in rows}==set(PACKAGES),'EXACT_NATIVE_PACKAGE_SET_REQUIRED')
 for v in rows:
  _,name,size,h=PACKAGES[v['id']]
  need(v.get('version')==VERSION and v.get('fileName')==name and v.get('bytes')==size and v.get('sha256')==h and
       v.get('buildId')==BUILD and v.get('sourceRevision')==SOURCE and v.get('configurationSha256')==CONFIG_SHA,'EXACT_RELEASE_ENTRY_REQUIRED')
 expected={n:(s,h)for n,(s,h)in PWA.items()};expected.update({n:(s,h)for _,n,s,h in PACKAGES.values()})
 rows=plan.get('assets')
 need(isinstance(rows,list)and len(rows)==12 and {v.get('fileName')for v in rows}==set(expected),'EXACT_TWELVE_PUBLICATION_ASSETS_REQUIRED')
 for row in rows:
  need((row.get('bytes'),row.get('sha256'))==expected[row['fileName']],'PUBLICATION_ASSET_BYTES_CHANGED')
@contextlib.contextmanager
def inspect(root,sealed=False):
 need(str(root)in INPUT_ROOTS and pathlib.Path(root).resolve(strict=True)==pathlib.Path(root),'EXACT_INPUT_ROOT_REQUIRED')
 names={'build':'azure-hotfix-11003-build.json','timeline':'azure-hotfix-11003-timeline.json',
  'metadata':'azure-hotfix-11003-artifacts.json','diagnostic':'azure-release-11003-artifact-download-diagnostic.json',
  'receipts':'azure-release-11003-download-receipt.json'}
 raw={k:read_input(pathlib.Path(root)/n,sealed)for k,n in names.items()};data={k:loads(v)for k,v in raw.items()}
 validate_ci(data['build'],data['timeline'],data['metadata'],data['diagnostic'],data['receipts'])
 roots={}
 try:
  for row in sorted(data['receipts'],key=lambda v:v['name']):roots[row['name']]=ArchiveRoot(row['name'],row,root,sealed)
  args=SimpleNamespace(source=SOURCE,build_id=str(BUILD),ci_build_proof=pathlib.Path(root)/names['build'],
   signer_public=roots['support-android-internal']/'signing-public.json',pwa=roots['support-pwa-internal'],
   windows=roots['support-windows-internal'],macos=roots['support-macos-internal'],android=roots['support-android-internal'])
  plan,config=verify_inputs(args);validate_exact_plan(plan)
  need(plan['ciProofSha256']==digest(raw['build']),'CI_PROOF_CHANGED_DURING_INSPECTION')
  need(digest(config)==CONFIG_SHA and loads(config)['reviewId']==REVIEW_ID and loads(config)['reviewedBy']==REVIEWER,'EXACT_CONFIGURATION_BYTES_REQUIRED')
  for platform in('windows','macos'):
   package=roots['support-'+platform+'-internal']
   proof=loads((package/'package-verification.json').read_bytes())
   lock=proof.get('dependencyLock',{})
   need(lock=={'committedSha256':'94f20828ff2fe1fb33e39fff0945343765b7b793ccc1c01303045df5665edce4',
    'preparedSha256':'263cb75913430bf528c6b0d9679d222331bf65858761b8b8874eb985c994c5fc',
    'dependencyTreeUnchanged':True,'installation':'npm-ci'}and digest((package/'desktop-package-lock.json').read_bytes())==lock['preparedSha256'],'DESKTOP_DEPENDENCY_LOCK_CHANGED')
   validate_smoke(loads((package/'native-smoke/native-download-smoke.json').read_bytes()),platform,lambda n,p=package:(p/n).read_bytes())
   if platform=='macos':
    for row in proof['entries']:
     sig=row['signature'];need(sig.get('bundleId')==APP and sig.get('version')==VERSION and
      sig.get('architecture')==('arm64'if row['id']=='mac-arm64'else'x86_64'),'MAC_ARCHITECTURE_IDENTITY_CHANGED')
     if sig.get('status')=='ad-hoc-no-trusted-signer':need(sig.get('codesignVerificationSucceeded')is True,'MAC_ADHOC_VERIFICATION_REQUIRED')
  android=loads((roots['support-android-internal']/'package-verification.json').read_bytes())
  need(android.get('publicSignerReceiptSha256')==SIGNER_PROOF and android['entries'][0].get('manifest')==
   {'applicationId':APP,'versionCode':2,'version':VERSION,'debuggable':False},'ANDROID_VERSION_IDENTITY_CHANGED')
  sources={}
  for row in plan['assets']:
   name=row['fileName'];artifact='support-pwa-internal'if name in PWA else next(v[0]for v in PACKAGES.values()if v[1]==name)
   row.pop('sourcePath');row.update(artifactName=artifact,artifactId=ARCHIVES[artifact][0],member=artifact+'/'+name)
   sources[name]=roots[artifact]/name
  plan['pwaEvidence']={'artifactId':6249,'member':'support-pwa-internal/build-evidence.json','sha256':plan['pwaEvidence']['sha256']}
  for row in plan['nativeEvidence']:
   row.pop('path');artifact='support-'+row['platform']+'-internal';row.update(artifactId=ARCHIVES[artifact][0],member=artifact+'/package-verification.json')
  plan.update(purpose=PURPOSE,buildId=BUILD,androidBuildId=BUILD,version=VERSION,androidVersionCode=2,
   archiveEvidence=sorted(data['receipts'],key=lambda v:v['name']),
   inputEvidence=[{'kind':k,'path':str(pathlib.Path(root)/names[k]),'sha256':digest(raw[k])}for k in sorted(names)],
   paths=dict(DEST),installedWorkflowVerified=False,applicationActivated=False,
   nativeEngineProof={'electronVersion':'45.6.1','windows':'synthetic-engine-verified','macos':'synthetic-engine-verified',
    'savesPerPlatform':3,'denialsPerPlatform':2})
  for value in roots.values():value.unchanged()
  yield plan,config,sources
  for value in roots.values():value.unchanged()
 finally:
  for value in roots.values():value.close()
def parse_time(value):
 try:
  result=datetime.datetime.fromisoformat(value.replace('Z','+00:00'))
  need(result.tzinfo is not None,'REVIEW_TIME_INVALID');return result
 except (AttributeError,ValueError,TypeError):fail('REVIEW_TIME_INVALID')
def approval_template(plan,root,helper_sha,now=None):
 now=now or datetime.datetime.now(datetime.timezone.utc)
 return{'version':1,'purpose':PURPOSE,'approved':False,'sourceRevision':SOURCE,'buildId':BUILD,
  'reviewSha256':digest(canonical(plan)),'helperSha256':helper_sha,'inputsRoot':str(root),'reviewedBy':'','authorizationBasis':'',
  'preparedAt':now.isoformat(),'expiresAt':(now+datetime.timedelta(hours=4)).isoformat(),
  'activateRuntime':False,'nativeBusinessWritesAllowed':False,'paths':dict(DEST)}
def validate_approval(value,plan,root,helper_sha,now=None):
 now=now or datetime.datetime.now(datetime.timezone.utc);expected=approval_template(plan,root,helper_sha,now)
 need(isinstance(value,dict)and set(value)==set(expected),'EXACT_ROOT_APPROVAL_REQUIRED')
 for key in('version','purpose','sourceRevision','buildId','reviewSha256','helperSha256','inputsRoot','activateRuntime','nativeBusinessWritesAllowed','paths'):
  need(type(value[key])is type(expected[key])and value[key]==expected[key],'ROOT_APPROVAL_BINDING_CHANGED')
 need(value['approved']is True and all(isinstance(value[k],str)and value[k]==value[k].strip()and 1<=len(value[k])<=1000 and
  not re.search(r'[\x00-\x1f\x7f]',value[k])for k in('reviewedBy','authorizationBasis')),'EXPLICIT_ROOT_APPROVAL_REQUIRED')
 start,end=parse_time(value['preparedAt']),parse_time(value['expiresAt'])
 need(start<=now<end and datetime.timedelta(0)<end-start<=datetime.timedelta(hours=24),'ROOT_APPROVAL_EXPIRED')
def protected_parent(path):
 p=path.parent;s=p.lstat()
 need(p.resolve(strict=True)==p and stat.S_ISDIR(s.st_mode)and s.st_uid==0 and s.st_mode&0o022==0,'ROOT_CONTROLLED_PUBLICATION_PARENT_REQUIRED')
def exclusive_write(path,raw,mode,uid=0,gid=0):
 fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
 try:
  os.fchown(fd,uid,gid)
  with os.fdopen(fd,'wb',closefd=False)as stream:stream.write(raw);stream.flush();os.fsync(stream.fileno())
  os.fchmod(fd,mode)
 finally:os.close(fd)
def validate_receipt_binding(receipt,plan,approval_sha,review_sha,helper_sha):
 extra={'reviewSha256','approvalPath','approvalSha256','helperSha256','publishedAtUtc','manifestSha256','copiedFilesVerified'}
 need(isinstance(receipt,dict)and set(receipt)==set(plan)|extra,'EXISTING_PUBLICATION_DIFFERS')
 for key,value in plan.items():need(receipt.get(key)==value,'EXISTING_PUBLICATION_DIFFERS')
 need(receipt.get('copiedFilesVerified')is True and receipt.get('reviewSha256')==review_sha and
  receipt.get('approvalSha256')==approval_sha and receipt.get('approvalPath')==str(APPROVAL)and
  receipt.get('helperSha256')==helper_sha and receipt.get('manifestSha256')==digest(pretty(plan['catalog'])),
  'EXISTING_PUBLICATION_DIFFERS')
 parse_time(receipt.get('publishedAtUtc'))
def verify_publication(plan,config,approval_sha,review_sha):
 paths={k:pathlib.Path(v)for k,v in DEST.items()};raw=read_input(paths['receipt'],True);receipt=loads(raw)
 helper_sha=digest(read_input(pathlib.Path(__file__).resolve(strict=True),True))
 validate_receipt_binding(receipt,plan,approval_sha,review_sha,helper_sha)
 p=paths['assetRoot'];s=p.lstat()
 need(p.resolve(strict=True)==p and stat.S_ISDIR(s.st_mode)and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o555 and
  {v.name for v in p.iterdir()}=={v['fileName']for v in plan['assets']},'EXISTING_PUBLICATION_CUSTODY_CHANGED')
 for row in plan['assets']:
  p=paths['assetRoot']/row['fileName'];s=sealed_regular(p,MAX_ARCHIVE,True)
  need(s.st_size==row['bytes']and stat.S_IMODE(s.st_mode)==0o444 and file_hash(p)==row['sha256'],'EXISTING_PUBLICATION_BYTES_CHANGED')
 for key,expected in(('configurationFile',config),('manifestFile',pretty(plan['catalog']))):
  p=paths[key];s=regular(p,65536).stat()
  need(s.st_uid==999 and stat.S_IMODE(s.st_mode)==0o400 and read_input(p,False,65536)==expected,'EXISTING_PRIVATE_REFERENCE_CHANGED')
 need(stat.S_IMODE(paths['receipt'].lstat().st_mode)==0o400,'EXISTING_PUBLICATION_CUSTODY_CHANGED')
 return digest(raw)
def apply_seal(plan,config,sources,root,review_sha,approval_sha):
 need(os.geteuid()==0,'ROOT_AND_EXACT_REVIEW_REQUIRED')
 helper_sha=digest(read_input(pathlib.Path(__file__).resolve(strict=True),True))
 need(digest(canonical(plan))==review_sha,'PREPARED_REVIEW_CHANGED')
 raw=read_input(APPROVAL,True,65536)
 need(stat.S_IMODE(APPROVAL.lstat().st_mode)==0o400 and digest(raw)==approval_sha,'ROOT_APPROVAL_BYTES_CHANGED')
 validate_approval(loads(raw),plan,root,helper_sha);validate_exact_plan(plan)
 paths={k:pathlib.Path(v)for k,v in DEST.items()}
 for p in paths.values():protected_parent(p)
 if paths['receipt'].exists()or paths['receipt'].is_symlink():
  return{'mode':'idempotent-readback','receiptSha256':verify_publication(plan,config,approval_sha,review_sha),'filesWritten':0}
 need(not any(p.exists()or p.is_symlink()for p in paths.values()),'PARTIAL_OR_EXISTING_PUBLICATION_REQUIRES_REVIEW')
 account=pwd.getpwnam('mcpdev');need(account.pw_uid==999,'APPROVED_RUNTIME_IDENTITY_CHANGED')
 os.mkdir(paths['assetRoot'],0o700)
 for row in plan['assets']:
  p=paths['assetRoot']/row['fileName'];fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o400);count=0;h=hashlib.sha256()
  try:
   with sources[row['fileName']].open('rb')as source,os.fdopen(fd,'wb',closefd=False)as target:
    while chunk:=source.read(256*1024):
     count+=len(chunk);need(count<=row['bytes'],'PUBLISHED_ASSET_READBACK_FAILED');target.write(chunk);h.update(chunk)
    target.flush();os.fsync(target.fileno())
   need(count==row['bytes']and h.hexdigest()==row['sha256'],'PUBLISHED_ASSET_READBACK_FAILED');os.fchmod(fd,0o444)
   need(p.stat().st_size==row['bytes']and file_hash(p)==row['sha256'],'PUBLISHED_ASSET_READBACK_FAILED')
  finally:os.close(fd)
 for source in sources.values():source.root.unchanged()
 os.chmod(paths['assetRoot'],0o555)
 exclusive_write(paths['manifestFile'],pretty(plan['catalog']),0o400,account.pw_uid,account.pw_gid)
 exclusive_write(paths['configurationFile'],config,0o400,account.pw_uid,account.pw_gid)
 receipt={**plan,'reviewSha256':review_sha,'approvalPath':str(APPROVAL),'approvalSha256':approval_sha,'helperSha256':helper_sha,
  'publishedAtUtc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'manifestSha256':digest(pretty(plan['catalog'])),'copiedFilesVerified':True}
 exclusive_write(paths['receipt'],pretty(receipt),0o400)
 return{'mode':'immutable-assets-published','receiptSha256':verify_publication(plan,config,approval_sha,review_sha),'filesWritten':15}
def main():
 parser=argparse.ArgumentParser(description=__doc__)
 parser.add_argument('--mode',choices=('inspect','prepare-approval','apply-seal'),default='inspect')
 parser.add_argument('--inputs-root',choices=INPUT_ROOTS,default=INPUT_ROOTS[0])
 parser.add_argument('--expected-review-sha256');parser.add_argument('--approval-sha256')
 args=parser.parse_args();applying=args.mode=='apply-seal'
 need(applying or args.expected_review_sha256 is None and args.approval_sha256 is None,'UNEXPECTED_APPLY_ARGUMENTS')
 if applying:need(os.geteuid()==0 and all(is_hash(v)for v in(args.expected_review_sha256,args.approval_sha256)),'ROOT_AND_EXACT_REVIEW_REQUIRED')
 with inspect(args.inputs_root,applying)as(plan,config,sources):
  helper_sha=digest(read_input(pathlib.Path(__file__).resolve(strict=True),applying))
  out={'ok':True,'sourceRevision':SOURCE,'buildId':BUILD,'version':VERSION,'reviewSha256':digest(canonical(plan)),
   'helperSha256':helper_sha,'paths':dict(DEST),'packages':plan['catalog']['entries'],'assetCount':12,'deviceAcceptance':'pending',
   'installedWorkflowVerified':False,'productionRuntimeChanged':False,'nativeWrites':0,'servicesChanged':False}
  if applying:out.update(apply_seal(plan,config,sources,args.inputs_root,args.expected_review_sha256,args.approval_sha256))
  else:
   out.update(mode=args.mode,filesWritten=0,inspection=plan)
   if args.mode=='prepare-approval':out['approvalTemplate']=approval_template(plan,args.inputs_root,helper_sha)
  print(json.dumps(out,ensure_ascii=False,allow_nan=False))
if __name__=='__main__':
 try:main()
 except Exception as error:
  code=str(error)if isinstance(error,RuntimeError)and re.fullmatch('[A-Z0-9_]+',str(error))else'APP_PUBLICATION_REVIEW_REQUIRED'
  print(json.dumps({'ok':False,'code':code,'errorType':type(error).__name__,'nativeWrites':0,'servicesChanged':False,'productionRuntimeChanged':False}))
  sys.exit(1)
