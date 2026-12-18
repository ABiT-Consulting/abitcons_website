import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
const exec=promisify(execFile);
const core=fileURLToPath(new URL("../platforms/support-dev/android/app/src/main/java/ai/abit/supportportal/dev/SupportDownloadTransfer.java",import.meta.url));

test("FE07 Android transfer executes ordered saves, exact origins, cancellation and shutdown-safe cleanup", async t => {
  const dir=await mkdtemp(join(tmpdir(),"support-android-transfer-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const classes=join(dir,"classes"); await mkdir(classes);
  const home=process.env.JAVA_HOME_17_X64 || process.env.JAVA_HOME;
  const executable=name=>home&&existsSync(join(home,"bin",name))?join(home,"bin",name):name;
  const bytes=Buffer.concat([Buffer.from("تقرير وقت — اردو 😀\n"),Buffer.from(Array.from({length:131072},(_,i)=>i%256))]);
  const sha=createHash("sha256").update(bytes).digest("hex");
  const fixture=join(dir,"fixture.bin"), output=join(dir,"saved-report.csv"), driver=join(dir,"SupportDownloadProbe.java");
  await writeFile(fixture,bytes);
  await writeFile(driver,[
    "package ai.abit.supportportal.dev;",
    "import java.io.*; import java.nio.file.*; import java.util.*;",
    "public final class SupportDownloadProbe {",
    " static int checks=0; interface Action { void run() throws Exception; }",
    " static void ok(boolean v) { checks++; if(!v) throw new AssertionError(\"Native save assertion \"+checks); }",
    " static void denied(Action a) throws Exception { checks++; try { a.run(); } catch(IllegalArgumentException|IOException e) { return; } throw new AssertionError(\"Expected denial \"+checks); }",
    " static final String EMPTY=\"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\";",
    " public static void main(String[] a) throws Exception {",
    "  byte[] bytes=Files.readAllBytes(Path.of(a[0])); String sha=a[2];",
    "  SupportDownloadTransfer.validateMetadata(\"تقرير-اردو.csv\",\"text/csv\",bytes.length,sha);",
    "  SupportDownloadTransfer file=new SupportDownloadTransfer(new FileOutputStream(a[1]),bytes.length,sha);",
    "  int seq=0; for(int offset=0;offset<bytes.length;offset+=SupportDownloadTransfer.MAX_CHUNK_BYTES) file.append(seq++,Arrays.copyOfRange(bytes,offset,Math.min(bytes.length,offset+SupportDownloadTransfer.MAX_CHUNK_BYTES)));",
    "  file.finish(seq); ok(file.verified()); ok(file.receivedBytes()==bytes.length); ok(Arrays.equals(bytes,Files.readAllBytes(Path.of(a[1]))));",
    "  final int last=seq; denied(()->file.append(last,new byte[]{1})); denied(()->file.finish(last)); file.close();",
    "  SupportDownloadTransfer empty=new SupportDownloadTransfer(new ByteArrayOutputStream(),0,EMPTY); empty.finish(0); ok(empty.verified());",
    "  SupportDownloadTransfer cancelled=new SupportDownloadTransfer(new ByteArrayOutputStream(),1,sha); cancelled.close(); cancelled.close(); denied(()->cancelled.append(0,new byte[]{1})); ok(!cancelled.verified());",
    "  SupportDownloadTransfer order=new SupportDownloadTransfer(new ByteArrayOutputStream(),2,sha); denied(()->order.append(1,new byte[]{1})); order.append(0,new byte[]{1}); denied(()->order.append(0,new byte[]{1})); denied(()->order.finish(1)); ok(!order.verified()); order.close();",
    "  SupportDownloadTransfer over=new SupportDownloadTransfer(new ByteArrayOutputStream(),2,sha); denied(()->over.append(0,new byte[3])); denied(()->over.append(0,new byte[0])); over.close();",
    "  SupportDownloadTransfer chunk=new SupportDownloadTransfer(new ByteArrayOutputStream(),100000,sha); denied(()->chunk.append(0,new byte[SupportDownloadTransfer.MAX_CHUNK_BYTES+1])); chunk.close();",
    "  SupportDownloadTransfer wrong=new SupportDownloadTransfer(new ByteArrayOutputStream(),1,EMPTY); wrong.append(0,new byte[]{1}); denied(()->wrong.finish(1)); ok(!wrong.verified()); wrong.close();",
    "  SupportDownloadTransfer broken=new SupportDownloadTransfer(new OutputStream(){public void write(int x)throws IOException{throw new IOException(\"fixture IO\");} },1,sha); denied(()->broken.append(0,new byte[]{1})); ok(!broken.verified()); broken.close();",
    "  SupportDownloadTransfer flush=new SupportDownloadTransfer(new ByteArrayOutputStream(){public void flush()throws IOException{throw new IOException(\"fixture flush\");}},0,EMPTY); denied(()->flush.finish(0)); ok(!flush.verified()); flush.close();",
    "  SupportDownloadTransfer close=new SupportDownloadTransfer(new ByteArrayOutputStream(){public void close()throws IOException{throw new IOException(\"fixture close\");}},0,EMPTY); denied(()->close.finish(0)); ok(!close.verified());",
    "  denied(()->new SupportDownloadTransfer(new ByteArrayOutputStream(),-1,sha)); denied(()->new SupportDownloadTransfer(new ByteArrayOutputStream(),SupportDownloadTransfer.MAX_BYTES+1,sha)); denied(()->new SupportDownloadTransfer(new ByteArrayOutputStream(),1,\"bad\"));",
    "  for(String name:new String[]{\"../outside\",\"/root/file\",\"a\\\\b\",\"..\",(\"bad\"+(char)0+\"name\"),\"a:b\",\"\",\" leading\",\"x\".repeat(181)}) denied(()->SupportDownloadTransfer.validateMetadata(name,\"text/csv\",1,sha));",
    "  for(String mime:new String[]{\"text/csv; charset=utf-8\",\"text/csv\\r\\nextra\",\"text\",\"\"}) denied(()->SupportDownloadTransfer.validateMetadata(\"report.csv\",mime,1,sha));",
    "  String origin=\"https://support.abit.ai\";",
    "  ok(SupportDownloadTransfer.allowedMessage(origin,origin+\"/#support-portal\",origin,true));",
    "  ok(SupportDownloadTransfer.allowedMessage(origin,origin+\":443/tasks\",origin+\"/\",true));",
    "  ok(!SupportDownloadTransfer.allowedMessage(origin,origin,origin,false));",
    "  for(String bad:new String[]{\"https://support.abit.ai.evil.test\",\"https://other.test\",\"http://support.abit.ai\",\"https://u@support.abit.ai\",\"https://support.abit.ai:8443\",\"blob:https://support.abit.ai/a\",\"file:///tmp/report\",\"https://support.abit.ai\\\\@evil.test\",\"https://support.abit.ai\\n\",\"\"}) { ok(!SupportDownloadTransfer.allowedMessage(origin,bad,origin,true)); ok(!SupportDownloadTransfer.allowedMessage(origin,origin,bad,true)); }",
    "  for(String bad:new String[]{origin+\"/path\",origin+\"?x=1\",origin+\"#frame\"}) ok(!SupportDownloadTransfer.allowedMessage(origin,origin,bad,true));",
    "  Thread caller=Thread.currentThread(); java.util.concurrent.ExecutorService cleanupWorker=java.util.concurrent.Executors.newSingleThreadExecutor();",
    "  java.util.concurrent.atomic.AtomicBoolean fallbackClaim=new java.util.concurrent.atomic.AtomicBoolean(), cleanupOffThread=new java.util.concurrent.atomic.AtomicBoolean();",
    "  java.util.concurrent.CountDownLatch workEntered=new java.util.concurrent.CountDownLatch(1), releaseWork=new java.util.concurrent.CountDownLatch(1), cleanupDone=new java.util.concurrent.CountDownLatch(1);",
    "  List<String> cleanupOrder=Collections.synchronizedList(new ArrayList<>());",
    "  try {",
    "   cleanupWorker.execute(()->{workEntered.countDown();try{releaseWork.await(5,java.util.concurrent.TimeUnit.SECONDS);}catch(InterruptedException e){Thread.currentThread().interrupt();}cleanupOrder.add(\"work\");});",
    "   ok(workEntered.await(5,java.util.concurrent.TimeUnit.SECONDS));",
    "   ok(SupportDownloadTransfer.dispatchCleanup(cleanupWorker,()->{cleanupOffThread.set(Thread.currentThread()!=caller);cleanupOrder.add(\"cleanup\");cleanupDone.countDown();},fallbackClaim));",
    "   ok(!fallbackClaim.get()); ok(cleanupDone.getCount()==1); releaseWork.countDown();",
    "   ok(cleanupDone.await(5,java.util.concurrent.TimeUnit.SECONDS)); ok(cleanupOffThread.get()); ok(cleanupOrder.equals(Arrays.asList(\"work\",\"cleanup\")));",
    "  } finally { releaseWork.countDown(); cleanupWorker.shutdown(); ok(cleanupWorker.awaitTermination(5,java.util.concurrent.TimeUnit.SECONDS)); }",
    "  java.util.concurrent.CountDownLatch lateCleanupDone=new java.util.concurrent.CountDownLatch(1); java.util.concurrent.atomic.AtomicInteger lateCleanupCount=new java.util.concurrent.atomic.AtomicInteger();",
    "  java.util.concurrent.atomic.AtomicBoolean lateOffThread=new java.util.concurrent.atomic.AtomicBoolean(), lateDaemon=new java.util.concurrent.atomic.AtomicBoolean();",
    "  ok(SupportDownloadTransfer.dispatchCleanup(cleanupWorker,()->{lateOffThread.set(Thread.currentThread()!=caller);lateDaemon.set(Thread.currentThread().isDaemon());lateCleanupCount.incrementAndGet();lateCleanupDone.countDown();},fallbackClaim));",
    "  ok(lateCleanupDone.await(5,java.util.concurrent.TimeUnit.SECONDS)); ok(lateOffThread.get()); ok(lateDaemon.get()); ok(fallbackClaim.get()); ok(lateCleanupCount.get()==1);",
    "  ok(!SupportDownloadTransfer.dispatchCleanup(cleanupWorker,()->lateCleanupCount.incrementAndGet(),fallbackClaim)); ok(lateCleanupCount.get()==1);",
    "  file.close(); ok(file.verified()); ok(Arrays.equals(bytes,Files.readAllBytes(Path.of(a[1]))));",
    "  System.out.println(\"NATIVE_TRANSFER_CHECKS=\"+checks);",
    " }",
    "}",
  ].join("\n"));
  await exec(executable("javac"),["-encoding","UTF-8","-d",classes,core,driver],{timeout:30000,maxBuffer:1024*1024});
  const {stdout}=await exec(executable("java"),["-cp",classes,"ai.abit.supportportal.dev.SupportDownloadProbe",fixture,output,sha],{timeout:30000,maxBuffer:1024*1024});
  const count=Number(/NATIVE_TRANSFER_CHECKS=(\d+)/.exec(stdout)?.[1]);
  assert.ok(count>=70,"the independent JVM scenario set must execute");
  assert.deepEqual(await readFile(output),bytes);
});
