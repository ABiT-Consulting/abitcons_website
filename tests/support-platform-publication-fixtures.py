"""Offline fixtures for the exact publication helper; Azure test runner only."""
import contextlib,copy,datetime,importlib.util,io,json,os,pathlib,stat,sys,tempfile,zipfile
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location("publication_fixture",sys.argv[1])
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
case=sys.argv[2]
NOW=datetime.datetime(2026,12,5,12,0,tzinfo=datetime.timezone.utc)
HELPER="c"*64
def denied(fn,code=None):
 try:fn()
 except RuntimeError as error:
  if code is not None:assert str(error)==code,(str(error),code)
 else:raise AssertionError("Expected a fail-closed rejection")
def plan():
 entries=[]
 for id,(artifact,name,size,h)in m.PACKAGES.items():
  row={"id":id,"version":m.VERSION,"fileName":name,"bytes":size,"sha256":h,"packageKind":"release",
   "buildId":m.BUILD,"sourceRevision":m.SOURCE,"configurationSha256":m.CONFIG_SHA,
   "signing":"signed"if id=="android"else"unsigned-internal","notarized":False}
  if id=="android":row["signerSha256"]=m.SIGNER
  entries.append(row)
 assets=[{"fileName":n,"bytes":s,"sha256":h}for n,(s,h)in m.PWA.items()]
 assets.extend({"fileName":n,"bytes":s,"sha256":h}for _,n,s,h in m.PACKAGES.values())
 return{"schemaVersion":1,"purpose":m.PURPOSE,"sourceRevision":m.SOURCE,"buildId":m.BUILD,
  "configurationSha256":m.CONFIG_SHA,"signerSha256":m.SIGNER,"signerPublicProofSha256":m.SIGNER_PROOF,
  "catalog":{"entries":entries},"assets":assets,"applicationActivated":False,"installedWorkflowVerified":False}
def ci():
 build={"id":m.BUILD,"definition":{"id":194},"sourceVersion":m.SOURCE,"sourceBranch":m.BRANCH,
  "status":"completed","result":"succeeded","reason":"manual"}
 timeline={"records":[{"type":"Job","identifier":n+".__default","state":"completed","result":"succeeded"}
  for n in("ValidateSupportCandidate","PackageSupportMacInternal","PackageSupportWindowsInternal","PackageSupportAndroidInternal")]}
 metadata={"value":[{"name":n,"id":v[0]}for n,v in m.ARCHIVES.items()]}
 diagnostic={"buildId":m.BUILD,"sourceRevision":m.SOURCE,"definitionId":194,"existingIdentityVerified":True,
  "signedUrlsStored":False,"credentialsCopied":False,"servicesChanged":False,"sourceExecuted":False}
 receipts=[{"name":n,"artifactId":a,"archivePath":m.INPUT_ROOTS[0]+"/azure-release-11003-"+n+".zip",
  "bytes":s,"sha256":h}for n,(a,s,h)in m.ARCHIVES.items()]
 return[build,timeline,metadata,diagnostic,receipts]
def zip_rows(name):
 rows=[]
 for relative in sorted(m.expected_members(name)):
  row=zipfile.ZipInfo(name+"/"+relative);row.file_size=1;row.external_attr=(stat.S_IFREG|0o600)<<16
  rows.append(row)
 return rows
def smoke():
 raw={"support-time-اردو.csv":'Task,Description\nSYNTHETIC,"اردو العربية 😀"\n'.encode(),
  "support-time.pdf":b"%PDF-1.4\n% synthetic byte-save fixture\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n",
  "support-app.exe":b"MZ"+bytes([0xa5])*110001}
 records=[{"fileName":n,"bytes":len(v),"sha256":m.digest(v),"state":"completed","ownedWebContents":True,"initiator":m.ORIGIN}
  for n,v in raw.items()]
 value={"schemaVersion":1,"buildId":m.BUILD,"sourceRevision":m.SOURCE,"electronVersion":"45.6.1","platform":"win32",
  "architecture":"x64","configurationSha256":m.CONFIG_SHA,"isolatedProfile":True,"syntheticOnly":True,
  "rendererSandbox":True,"contextIsolation":True,"productionRequests":0,"productionDeployed":False,
  "startup":{"entryPoint":"main.cjs","loaded":True,"syntheticOnly":True,"isolatedProfile":True,"rendererSandbox":True,
   "contextIsolation":True,"nodeIntegration":False,"webSecurity":True},"records":records,
  "denials":[{"scenario":"different WebContents at trusted origin","prevented":True,"savedBytes":0,
   "ownedWebContents":False,"initiator":m.ORIGIN},{"scenario":"foreign origin in owned WebContents","prevented":True,
   "savedBytes":0,"ownedWebContents":True,"initiator":"https://foreign.support-fixture.test"}]}
 return value,lambda p:raw[p.removeprefix("native-smoke/")]
def approved():
 value=m.approval_template(plan(),m.INPUT_ROOTS[0],HELPER,NOW)
 value.update(approved=True,reviewedBy="Synthetic release reviewer",authorizationBasis="Synthetic test authorization only")
 return value
if case=="pins":
 assert m.BUILD==11003 and m.SOURCE=="93cac57f515b4b337e340f167b21b0a6b23d24e3"
 assert {n:v[0]for n,v in m.ARCHIVES.items()}=={"support-pwa-internal":6249,"support-macos-internal":6251,
  "support-android-internal":6252,"support-windows-internal":6253}
 assert m.VERSION=="1.0.1"and len(m.PACKAGES)==4 and len(m.PWA)==8
 p=plan();m.validate_exact_plan(p)
 assert not any("native-smoke"in v["fileName"]for v in p["assets"])
 assert all("93cac57f"in v for v in m.DEST.values())
elif case=="ci":
 good=ci();m.validate_ci(*good)
 mutations=[lambda v:v[0].update(id=10999),lambda v:v[0].update(sourceVersion="a"*40),
  lambda v:v[0].update(sourceBranch="refs/heads/main"),lambda v:v[0].update(reason="individualCI"),
  lambda v:v[0].update(result="partiallySucceeded"),lambda v:v[1]["records"][0].update(result="skipped"),
  lambda v:v[1]["records"].append(copy.deepcopy(v[1]["records"][0])),lambda v:v[2]["value"][0].update(id=1),
  lambda v:v[2]["value"].append(copy.deepcopy(v[2]["value"][0])),
  lambda v:v[3].update(existingIdentityVerified=False),lambda v:v[3].update(credentialsCopied=True),
  lambda v:v[3].update(signedUrlsStored=True),lambda v:v[3].update(sourceExecuted=True),lambda v:v[4].pop()]
 for change in mutations:
  value=copy.deepcopy(good);change(value);denied(lambda:m.validate_ci(*value))
elif case=="archive_inventory":
 for name in m.ARCHIVES:m.validate_archive_inventory(name,zip_rows(name))
 rows=zip_rows("support-windows-internal");assert any("/native-smoke/"in r.filename for r in rows)
 for changed in("support-windows-internal/../../credential.json","/tmp/file","support-windows-internal/extra.json",
                "support-windows-internal/ABiT-Support-1.0.0-x64.exe"):
  bad=copy.deepcopy(rows);bad[0].filename=changed;denied(lambda:m.validate_archive_inventory("support-windows-internal",bad))
 bad=copy.deepcopy(rows);bad.append(copy.deepcopy(bad[0]))
 denied(lambda:m.validate_archive_inventory("support-windows-internal",bad),"PACKAGE_ARCHIVE_PATH_INVALID")
 for edit in(lambda r:setattr(r,"external_attr",(stat.S_IFLNK|0o777)<<16),lambda r:setattr(r,"flag_bits",1),
             lambda r:setattr(r,"file_size",m.MAX_ARCHIVE+1),lambda r:setattr(r,"external_attr",(stat.S_IFDIR|0o700)<<16)):
  bad=copy.deepcopy(rows);edit(bad[0]);denied(lambda:m.validate_archive_inventory("support-windows-internal",bad))
 denied(lambda:m.validate_archive_inventory("support-windows-internal",rows[:-1]),"PACKAGE_INVENTORY_CHANGED")
elif case=="archive_receipt":
 record=ci()[4][0];name=record["name"]
 for key,value in(("artifactId",1),("bytes",1),("sha256","a"*64),("archivePath","/tmp/elsewhere.zip"),("extra",True)):
  bad={**record,key:value}
  denied(lambda:m.ArchiveRoot(name,bad,m.INPUT_ROOTS[0]),"EXACT_DOWNLOAD_RECEIPT_REQUIRED")
elif case=="configuration":
 path=pathlib.Path(sys.argv[1]).parents[1]/"platforms/support-dev/configuration.production.json"
 config=json.loads(path.read_bytes());assert m.digest(path.read_bytes())==m.CONFIG_SHA;m.validate_configuration(config)
 for origins in([],["https://erp.abit.ai","https://evil.example"],["https://erp.abit.ai.evil.example"],
                ["http://erp.abit.ai"],["https://erp.abit.ai/path"]):
  denied(lambda:m.validate_configuration({**config,"externalOrigins":origins}),"EXACT_PRODUCTION_CONFIGURATION_REQUIRED")
 for key,value in(("environment","DEV"),("applicationId","ai.abit.supportportal.dev"),("origin","https://other.example")):
  denied(lambda:m.validate_configuration({**config,key:value}),"EXACT_PRODUCTION_CONFIGURATION_REQUIRED")
elif case=="exact_assets":
 p=plan();m.validate_exact_plan(p)
 changes=[lambda v:v.update(sourceRevision="a"*40),lambda v:v.update(configurationSha256="b"*64),
  lambda v:v.update(signerSha256="c"*64),lambda v:v["catalog"]["entries"][0].update(version="1.0.0"),
  lambda v:v["catalog"]["entries"][0].update(sha256="d"*64),lambda v:v["catalog"]["entries"][0].update(buildId=10999),
  lambda v:v["assets"].pop(),lambda v:v["assets"][0].update(bytes=1),
  lambda v:v["assets"][0].update(fileName="native-smoke/support-app.exe"),
  lambda v:v["assets"].append(copy.deepcopy(v["assets"][0]))]
 for change in changes:
  value=copy.deepcopy(p);change(value);denied(lambda:m.validate_exact_plan(value))
elif case=="native_smoke":
 value,read=smoke();m.validate_smoke(value,"windows",read)
 mac=copy.deepcopy(value);mac["platform"]="darwin";m.validate_smoke(mac,"macos",read)
 for change in(lambda v:v.update(electronVersion="36.9.5"),lambda v:v.update(sourceRevision="a"*40),
               lambda v:v.update(productionRequests=1),lambda v:v.update(syntheticOnly=False),
               lambda v:v["startup"].update(nodeIntegration=True),lambda v:v["records"][0].update(sha256="a"*64),
               lambda v:v["denials"][0].update(prevented=False),lambda v:v["denials"][1].update(savedBytes=10)):
  bad=copy.deepcopy(value);change(bad);denied(lambda:m.validate_smoke(bad,"windows",read))
 denied(lambda:m.validate_smoke(value,"windows",lambda _:b"corrupted"),"NATIVE_SAVED_BYTES_CHANGED")
elif case=="multidex":
 data=io.BytesIO()
 with zipfile.ZipFile(data,"w")as z:
  z.writestr("classes.dex",b"unrelated compiled classes")
  z.writestr("classes2.dex",m.ORIGIN.encode()+b"|"+m.CONFIG_SHA.encode()+b"|PRODUCTION")
 with zipfile.ZipFile(io.BytesIO(data.getvalue()))as z:
  all_dex=m.compiled_android_identity(z)
  assert m.ORIGIN.encode()in all_dex and m.CONFIG_SHA.encode()in all_dex and b"PRODUCTION"in all_dex
 class Oversized:
  def namelist(self):return["classes%d.dex"%i for i in range(2,19)]
  def getinfo(self,n):raise AssertionError("Count bound must precede reads")
 denied(lambda:m.compiled_android_identity(Oversized()),"APK_COMPILED_CLASSES_BOUND")
 class TooLarge:
  def namelist(self):return["classes%d.dex"%i for i in range(2,7)]
  def getinfo(self,n):return type("Info",(),{"file_size":30*1024*1024})()
 denied(lambda:m.compiled_android_identity(TooLarge()),"APK_COMPILED_CLASSES_BOUND")
 data=io.BytesIO()
 with zipfile.ZipFile(data,"w")as z:z.writestr("../escape",b"x");z.writestr("classes.dex",b"x")
 with zipfile.ZipFile(io.BytesIO(data.getvalue()))as z:denied(lambda:m.compiled_android_identity(z),"APK_ARCHIVE_PATH_INVALID")
elif case=="approval":
 p=plan();template=m.approval_template(p,m.INPUT_ROOTS[0],HELPER,NOW)
 assert template["approved"]is False and template["activateRuntime"]is False and template["nativeBusinessWritesAllowed"]is False
 denied(lambda:m.validate_approval(template,p,m.INPUT_ROOTS[0],HELPER,NOW),"EXPLICIT_ROOT_APPROVAL_REQUIRED")
 good=approved();m.validate_approval(good,p,m.INPUT_ROOTS[0],HELPER,NOW)
 named={**good,"reviewedBy":"Muhammad Imran"};m.validate_approval(named,p,m.INPUT_ROOTS[0],HELPER,NOW)
 denied(lambda:m.validate_approval({**named,"reviewedBy":"Muhammad\x00Imran"},p,m.INPUT_ROOTS[0],HELPER,NOW),"EXPLICIT_ROOT_APPROVAL_REQUIRED")
 denied(lambda:m.validate_approval({**named,"authorizationBasis":"Approved\x00release"},p,m.INPUT_ROOTS[0],HELPER,NOW),"EXPLICIT_ROOT_APPROVAL_REQUIRED")
 for change in(lambda v:v.update(approved="true"),lambda v:v.update(reviewSha256="d"*64),
               lambda v:v.update(helperSha256="e"*64),lambda v:v.update(buildId=10999),
               lambda v:v.update(sourceRevision="a"*40),lambda v:v.update(activateRuntime=True),
               lambda v:v.update(nativeBusinessWritesAllowed=True),lambda v:v.update(reviewedBy=""),
               lambda v:v.update(extra=True),lambda v:v["paths"].update(assetRoot="/tmp/other")):
  bad=copy.deepcopy(good);change(bad);denied(lambda:m.validate_approval(bad,p,m.INPUT_ROOTS[0],HELPER,NOW))
elif case=="approval_time":
 good=approved()
 for start,end in((NOW-datetime.timedelta(hours=30),NOW+datetime.timedelta(hours=1)),
                  (NOW+datetime.timedelta(minutes=1),NOW+datetime.timedelta(hours=1)),
                  (NOW-datetime.timedelta(hours=2),NOW)):
  bad={**good,"preparedAt":start.isoformat(),"expiresAt":end.isoformat()}
  denied(lambda:m.validate_approval(bad,plan(),m.INPUT_ROOTS[0],HELPER,NOW),"ROOT_APPROVAL_EXPIRED")
 denied(lambda:m.validate_approval({**good,"expiresAt":"2026-12-05T13:00:00"},plan(),m.INPUT_ROOTS[0],HELPER,NOW),"REVIEW_TIME_INVALID")
elif case=="receipt_binding":
 p=plan();review=m.digest(m.canonical(p));approval="f"*64
 value={**p,"reviewSha256":review,"approvalPath":str(m.APPROVAL),"approvalSha256":approval,"helperSha256":HELPER,
  "publishedAtUtc":NOW.isoformat(),"manifestSha256":m.digest(m.pretty(p["catalog"])),"copiedFilesVerified":True}
 m.validate_receipt_binding(value,p,approval,review,HELPER)
 for change in(lambda v:v.update(approvalSha256="a"*64),lambda v:v.update(reviewSha256="b"*64),
               lambda v:v.update(helperSha256="a"*64),lambda v:v.update(manifestSha256="b"*64),
               lambda v:v.update(copiedFilesVerified=False),lambda v:v.update(applicationActivated=True),
               lambda v:v.update(installedWorkflowVerified=True),lambda v:v.update(extraAcceptance=True)):
  bad=copy.deepcopy(value);change(bad);denied(lambda:m.validate_receipt_binding(bad,p,approval,review,HELPER),"EXISTING_PUBLICATION_DIFFERS")
elif case=="json":
 assert m.loads(b'{"ok":true}')=={"ok":True}
 denied(lambda:m.loads(b'{"approved":false,"approved":true}'),"DUPLICATE_JSON_KEY")
 denied(lambda:m.loads(b'{"value":NaN}'),"NONFINITE_JSON_VALUE")
 denied(lambda:m.loads(b'{"value":Infinity}'),"NONFINITE_JSON_VALUE")
elif case=="file_custody":
 with tempfile.TemporaryDirectory()as folder:
  root=pathlib.Path(folder);p=root/"evidence.json";p.write_bytes(b'{"ok":true}')
  assert m.read_input(p)==b'{"ok":true}'
  link=root/"link.json";link.symlink_to(p);denied(lambda:m.read_input(link),"CANONICAL_INPUT_REQUIRED")
  hard=root/"hard.json";os.link(p,hard);denied(lambda:m.read_input(p),"REGULAR_BOUNDED_INPUT_REQUIRED");hard.unlink()
  denied(lambda:m.read_input(p,maximum=2),"REGULAR_BOUNDED_INPUT_REQUIRED")
  p.chmod(0o600);denied(lambda:m.read_input(p,sealed=True),"ROOT_SEALED_INPUT_REQUIRED")
elif case=="exclusive":
 with tempfile.TemporaryDirectory()as folder:
  root=pathlib.Path(folder);p=root/"new.json";m.exclusive_write(p,b"immutable",0o400,os.getuid(),os.getgid())
  assert p.read_bytes()==b"immutable"and stat.S_IMODE(p.stat().st_mode)==0o400
  try:m.exclusive_write(p,b"changed",0o400,os.getuid(),os.getgid())
  except FileExistsError:pass
  else:raise AssertionError("Existing file overwritten")
  assert p.read_bytes()==b"immutable"
  link=root/"link.json";link.symlink_to(p)
  try:m.exclusive_write(link,b"changed",0o400,os.getuid(),os.getgid())
  except FileExistsError:pass
  else:raise AssertionError("Symlink followed")
  assert p.read_bytes()==b"immutable"
elif case=="nonroot":
 m.os.geteuid=lambda:1000
 denied(lambda:m.apply_seal(plan(),b"config",{},m.INPUT_ROOTS[0],"a"*64,"b"*64),"ROOT_AND_EXACT_REVIEW_REQUIRED")
elif case=="read_modes":
 @contextlib.contextmanager
 def inspect(*args):
  assert args==(m.INPUT_ROOTS[0],False)
  yield plan(),b"configuration",{}
 m.inspect=inspect;m.read_input=lambda *args,**kwargs:b"helper fixture"
 m.apply_seal=lambda *args:(_ for _ in()).throw(AssertionError("Read mode reached apply"))
 m.exclusive_write=lambda *args:(_ for _ in()).throw(AssertionError("Read mode wrote a file"))
 helper_path=sys.argv[1]
 for mode in("inspect","prepare-approval"):
  sys.argv=[helper_path,"--mode",mode];output=io.StringIO()
  with contextlib.redirect_stdout(output):m.main()
  value=json.loads(output.getvalue());assert value["filesWritten"]==0 and value["productionRuntimeChanged"]is False
  if mode=="prepare-approval":assert value["approvalTemplate"]["approved"]is False
else:raise AssertionError("Unknown fixture")
print(json.dumps({"case":case,"passed":True,"nativeWrites":0,"servicesChanged":False}))

