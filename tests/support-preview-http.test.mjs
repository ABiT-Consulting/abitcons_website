import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { once } from "node:events";

test("preview malformed percent URLs return 400 and the same process keeps serving healthy files", {timeout:15_000}, async t => {
  const root=await mkdtemp(join(tmpdir(),"support-preview-http-"));
  await mkdir(join(root,"dist"));
  await writeFile(join(root,"dist/index.html"),"<h1>Synthetic preview</h1>");
  await writeFile(join(root,"dist/عرض.txt"),"اردو 😀");
  const child=spawn(process.execPath,[fileURLToPath(new URL("../scripts/serve_dist.mjs",import.meta.url)),"0"],{
    cwd:root,stdio:["ignore","pipe","pipe"],env:{...process.env,PORT:"0"}});
  const exit=once(child,"exit");
  t.after(async()=>{child.kill("SIGTERM");await exit;await rm(root,{recursive:true,force:true});});
  let text="",errors="";
  child.stderr.on("data",chunk=>errors+=chunk);
  const port=await new Promise((resolve,reject)=>{
    const deadline=setTimeout(()=>reject(new Error("Preview did not start: "+errors)),5000);
    child.once("error",error=>{clearTimeout(deadline);reject(error);});
    child.once("exit",()=>{clearTimeout(deadline);reject(new Error("Preview exited during startup: "+errors));});
    child.stdout.on("data",chunk=>{
      text+=chunk;
      const match=text.match(/Serving dist at http:\/\/127[.]0[.]0[.]1:(\d+)/);
      if(match){clearTimeout(deadline);resolve(Number(match[1]));}
    });
  });
  assert.ok(port>0);
  const get=path=>new Promise((resolve,reject)=>{
    const req=request({hostname:"127.0.0.1",port,path,method:"GET"},response=>{
      const chunks=[];response.on("data",chunk=>chunks.push(chunk));response.on("end",()=>resolve({
        status:response.statusCode,headers:response.headers,body:Buffer.concat(chunks).toString("utf8")}));
    });
    req.setTimeout(2000,()=>req.destroy(new Error("Preview HTTP timeout")));
    req.on("error",reject);req.end();
  });
  for(const path of ["/%E0%A4%A","/%","/%GG","/%FF","/%e0%a4%a?x=1"]){
    const invalid=await get(path);
    assert.equal(invalid.status,400);assert.equal(invalid.body,"Bad request");
    assert.equal(invalid.headers["cache-control"],"no-store");
    assert.equal(child.exitCode,null);
    const healthy=await get("/");
    assert.equal(healthy.status,200);assert.match(healthy.body,/Synthetic preview/);
  }
  const unicode=await get("/"+encodeURIComponent("عرض.txt"));
  assert.equal(unicode.status,200);assert.equal(unicode.body,"اردو 😀");
  assert.equal((await get("/missing.txt")).status,404);
  assert.equal(errors,"");
});
