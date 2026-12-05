// Runs only inside the isolated Azure validation job, with synthetic preview state.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { validateCandidateCi } from "./package-support-candidate.mjs";

export async function withSupportSyntheticChrome({ baseUrl, directory }, inspect) {
  validateCandidateCi(process.env);
  assert.equal(typeof inspect, "function", "A synthetic browser inspection callback is required");
  const parsed = new URL(baseUrl);
  assert.equal(parsed.hostname, "127.0.0.1");
  const profile = join(directory, "synthetic-azure-chrome");
  const child = spawn("google-chrome", ["--headless", "--no-sandbox", "--disable-gpu",
    "--no-first-run", "--disable-background-networking", "--disable-extensions",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, baseUrl + "/#support-portal"], { stdio: ["ignore", "ignore", "pipe"] });
  let logs="", exit, spawnError;
  child.stderr.on("data", bytes => { logs=(logs+bytes.toString()).slice(-4096); });
  const finished = new Promise(resolve => {
    child.once("error", error => { spawnError=error; resolve(); });
    child.once("exit", (code, signal) => { exit={code,signal}; resolve(); });
  });
  let ws;
  try {
    let browserPort;
    for (let n=0;n<150;n++) {
      if (spawnError || exit) throw spawnError || Error("Synthetic Chrome exited: "+JSON.stringify(exit)+" "+logs);
      try { browserPort=Number(readFileSync(join(profile,"DevToolsActivePort"),"utf8").split("\n")[0]); } catch {}
      if (browserPort) break;
      await delay(100);
    }
    assert.ok(Number.isInteger(browserPort) && browserPort > 1024, "Azure Chrome CDP did not become ready");
    let target;
    for (let n=0;n<100;n++) {
      const pages=await (await fetch("http://127.0.0.1:"+browserPort+"/json/list")).json();
      target=pages.find(page => page.type==="page" && page.url.startsWith(baseUrl+"/"));
      if (target) break;
      await delay(100);
    }
    assert.ok(target, "The installed preview tab was not created");
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject) => {ws.addEventListener("open",resolve,{once:true});ws.addEventListener("error",reject,{once:true});});
    let sequence=0; const pending=new Map();
    ws.addEventListener("message", event => {
      const result=JSON.parse(event.data);
      if (pending.has(result.id)) { pending.get(result.id)(result); pending.delete(result.id); }
    });
    const call=(method,params) => Promise.race([
      new Promise(resolve => {const id=++sequence;pending.set(id,resolve);ws.send(JSON.stringify({id,method,params}));}),
      delay(10000).then(()=>{throw Error("Azure preview browser command timed out");})
    ]);
    return await inspect({ call, baseUrl });
  } finally {
    ws?.close();
    if (!exit && !spawnError) {
      child.kill("SIGTERM");
      await Promise.race([finished,delay(5000)]);
      if (!exit) {child.kill("SIGKILL"); await finished;}
    }
  }
}

// The existing unauthenticated preview check retains its exact assertions.
export async function inspectSupportPreviewBrowser(options) {
  return withSupportSyntheticChrome(options, async ({ call }) => {
    const expression=`(()=>{const visible=e=>!!e&&getComputedStyle(e).display!=="none"&&getComputedStyle(e).visibility!=="hidden"&&e.getBoundingClientRect().height>0;return{ready:document.readyState,title:document.title,host:location.hostname,marker:document.querySelector('meta[name="abit-support-dev-runtime"]')?.content,supportHost:document.documentElement.classList.contains("support-host"),portalVisible:visible(document.querySelector("[data-support-portal]")),loginVisible:visible(document.querySelector("[data-support-login-form]")),passwordPresent:!!document.querySelector('[data-support-login-form] input[type="password"]'),loginActionPresent:[...document.querySelectorAll("[data-support-login-form] button")].some(e=>visible(e)&&e.type==="submit")}})()`;
    let state;
    for(let n=0;n<100;n++){
      const result=await call("Runtime.evaluate",{expression,returnByValue:true});
      assert.equal(result.error,undefined);
      state=result.result?.result?.value;
      if(state?.ready==="complete" && state?.supportHost)break;
      await delay(100);
    }
    assert.equal(state?.title,"ABiT Support — DEV");
    assert.equal(state?.host,"127.0.0.1"); assert.equal(state?.marker,"verified-loopback");
    for(const name of ["supportHost","portalVisible","loginVisible","passwordPresent","loginActionPresent"])
      assert.equal(state?.[name],true,"Installed browser entry failed: "+name);
    return { ...state, synthetic:true, authenticated:false, nativeErpAcceptance:false };
  });
}
