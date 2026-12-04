// Azure-only regression of real bundled Staff navigation and search.
// Reuses the existing synthetic login browser; never connects to live ERP.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { validateCandidateCi } from "./package-support-candidate.mjs";

const fixtureProjects = [
  { id:"FIXTURE-PROJECT-ALPHA", title:"Alpha Web App", company:"Alpha Company" },
  { id:"FIXTURE-PROJECT-BETA", title:"Beta Desk", company:"Beta Company" },
  { id:"FIXTURE-PROJECT-GAMMA", title:"Gamma Mobile", company:"Beta Company" },
].map(project => ({...project,erpProjectId:project.id,name:project.title,stage:"Open",progress:20,openTasks:1}));
const fixtureTasks = [
  { id:"FIXTURE-NAV-A", title:"Alpha release readiness " + "LONG_UNBROKEN_".repeat(12), company:"Alpha Company",
    projectId:"FIXTURE-PROJECT-ALPHA", projectName:"Alpha Web App", stage:"Open" },
  { id:"FIXTURE-NAV-B", title:"Alpha working review", company:"Alpha Company",
    projectId:"FIXTURE-PROJECT-ALPHA", projectName:"Alpha Web App", stage:"Working" },
  { id:"FIXTURE-NAV-C", title:"Beta completed audit", company:"Beta Company",
    projectId:"FIXTURE-PROJECT-BETA", projectName:"Beta Desk", stage:"Completed" },
].map(task => ({...task,erpTaskId:task.id,status:task.stage,project:task.projectName,priority:"Medium",
  source:"INTERNAL",origin:"INTERNAL",available:true,canStart:task.stage!=="Completed",
  description:"Synthetic width regression " + "long-unbroken-description".repeat(16),
  application:{id:"fixture-app",name:"Fixture application"},ownTimeSeconds:0,ownTimeStatus:"verified"}));
export const workspaceRegressionCatalog = user => ({
  schemaVersion:"support-personal-catalog-v1",erpSite:user.erpSite,erpUser:user.erpUser,
  status:"complete",complete:true,freshness:"fresh",readOnly:false,verifiedAt:new Date().toISOString(),
  revision:"synthetic-navigation-revision",counts:{assignedTasks:3,readableTasks:3,availableTasks:3},
  errors:[],notices:[],missingTaskIds:[],missingProjectIds:[],projects:fixtureProjects,
  tasks:fixtureTasks.map(task=>({...task,assignedTo:user.erpUser,assignedUsers:[user.erpUser]})),
});
export const workspaceRegressionOverview = user => ({
  ...user,projects:fixtureProjects,tasks:workspaceRegressionCatalog(user).tasks,tickets:[],
  companies:[
    {name:"Alpha Company",id:"CO-ALPHA",projectCount:1,totalTasks:2,completedTasks:0,openTasks:1},
    {name:"Beta Company",id:"CO-BETA",projectCount:2,totalTasks:1,completedTasks:1,openTasks:0},
  ],
  summary:{lastUpdated:new Date().toISOString(),openTickets:0,activeProjects:3,openTasks:1,blockedItems:0},
});

export async function verifySupportWorkspaceBrowser({call,evaluate,output,requests,enableFixture,holdTotals,setTimeRows}) {
  validateCandidateCi(process.env);
  const record={schemaVersion:"support-workspace-browser-v1",sourceCommit:process.env.BUILD_SOURCEVERSION,
    buildId:process.env.BUILD_BUILDID,synthetic:true,actualBundledApplication:true,
    nativeErpAcceptance:false,realCredentialsUsed:false,reusedLoginBrowser:true,checks:[],screenshots:[],passed:false};
  const before=requests().length;
  const inspect=()=>evaluate(String.raw`(()=>{
    const visible=e=>{
      if(!e||e.getBoundingClientRect().height<=0)return false;
      for(let n=e;n;n=n.parentElement)if(n.hidden||getComputedStyle(n).display==="none")return false;
      return true;
    };
    const view=name=>document.querySelector('[data-support-view="'+name+'"]');
    const admin=view("dashboard"),my=view("my-tasks"),projects=view("projects");
    const filter=my?.querySelector("[data-staff-task-filters]");
    const nav=document.querySelector(".support-app-nav");
    return{
      ready:document.readyState,reloadMarker:window.__supportWorkspaceReloadMarker===true,hash:location.hash,auth:document.querySelector("[data-support-portal]")?.dataset.supportAuthState,
      staffMarker:document.querySelector("[data-support-portal]")?.dataset.supportStaff,
      active:[...document.querySelectorAll("[data-support-view]")].filter(visible).map(e=>e.dataset.supportView),
      personalLoading:!!document.querySelector("[data-support-personal-loading]"),
      personalTimeStatus:my?.querySelector("[data-support-personal-time-status]")?.textContent||"",
      personalTimeBusy:my?.querySelector("[data-support-personal-time-status]")?.dataset.supportPersonalTimeLoading==="true",
      personalTimes:[...my?.querySelectorAll("[data-staff-own-time]")||[]].map(e=>e.textContent),
      timerPause:[...view("time")?.querySelectorAll('[data-time-action="pause"]:not(:disabled)')||[]].map(e=>e.dataset.timeId),
      timerVerify:[...view("time")?.querySelectorAll('[data-time-action="reconcile"]:not(:disabled)')||[]].map(e=>e.dataset.timeId),
      header:document.querySelector("[data-premium-search]")?.value,
      localQuery:filter?.elements.query?.value,
      personal:[...my?.querySelectorAll("[data-staff-open-task]")||[]].filter(visible).map(e=>e.dataset.staffOpenTask),
      company:admin?.querySelector("[data-admin-company]")?.value,
      status:admin?.querySelector("[data-admin-status]")?.value,
      adminTasks:[...admin?.querySelectorAll("[data-admin-task-company]")||[]].filter(visible)
        .map(e=>e.querySelector("[data-admin-open-task]")?.dataset.adminOpenTask),
      projects:[...projects?.querySelectorAll("[data-project-search]")||[]].filter(visible).map(e=>e.dataset.projectSearch),
      projectCount:document.querySelector("[data-support-project-count]")?.textContent,
      projectEmpty:visible(projects?.querySelector("[data-project-search-empty]")),
      width:innerWidth,documentWidth:document.documentElement.scrollWidth,
      navHeight:nav?.clientHeight,navScrollHeight:nav?.scrollHeight,
      cards:[...document.querySelectorAll("[data-task-card]")].filter(visible).map(e=>({
        id:e.dataset.taskCard,left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right,
        assign:!!e.querySelector("[data-support-assign-task]")
      }))
    };
  })()`);
  const wait=async(predicate,label)=>{
    const deadline=Date.now()+10000;let current;
    while(Date.now()<deadline){
      try{current=await inspect();if(predicate(current))return current;}
      catch(error){current={navigationPollError:error.message};}
      await delay(30);
    }
    throw Error(label+": "+JSON.stringify(current));
  };
  const action=async(selector,value,event="input")=>evaluate(
    '(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e)throw Error("Missing fixture control");e.value='+
    JSON.stringify(value)+';e.dispatchEvent(new Event('+JSON.stringify(event)+',{bubbles:true}));return true})()');
  const click=selector=>evaluate('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e)throw Error("Missing fixture action");e.click();return true})()');
  const go=async tab=>{
    await evaluate('(()=>{const e=document.querySelector(\'[data-support-tab="'+tab+'"]\');if(!e||e.hidden)throw Error("Unavailable tab");const d=e.closest("details");if(d&&!d.open)d.querySelector("summary").click();e.click();return true})()');
    return wait(value=>value.active.includes(tab),"Navigate "+tab);
  };
  const test=async(label,body)=>{
    const start=Date.now();
    try{const detail=await body();record.checks.push({label,passed:true,durationMs:Date.now()-start,...detail});}
    catch(error){record.checks.push({label,passed:false,durationMs:Date.now()-start,error:error.message});throw error;}
  };
  const capture=async name=>{
    const value=await call("Page.captureScreenshot",{format:"png",captureBeyondViewport:false});
    assert.equal(value.error,undefined);
    const bytes=Buffer.from(value.result.data,"base64"),fileName="support-workspace-"+name+".png";
    writeFileSync(join(output,fileName),bytes);
    record.screenshots.push({fileName,sha256:createHash("sha256").update(bytes).digest("hex"),bytes:bytes.length,synthetic:true});
  };
  try{
    enableFixture();
    await call("Emulation.setDeviceMetricsOverride",{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    await click("[data-support-auth-retry]");
    await wait(value=>value.auth==="authenticated"&&value.active.includes("dashboard")&&!value.personalLoading,"Fixture recovery");
    await test("Verified Staff navigation updates the route for each selected view",async()=>{
      const mine=await go("my-tasks");assert.match(mine.hash,/#support-portal\/ADMIN\?view=my-tasks$/);
      const projects=await go("projects");assert.match(projects.hash,/#support-portal\/ADMIN\?view=projects$/);
      assert.equal(projects.staffMarker,"true");return{hashes:[mine.hash,projects.hash]};
    });
    await test("Browser Back and Forward restore the actual Staff view",async()=>{
      await evaluate("history.back();true");
      const back=await wait(value=>value.active.includes("my-tasks"),"History back");
      await evaluate("history.forward();true");
      const forward=await wait(value=>value.active.includes("projects"),"History forward");
      return{back:back.hash,forward:forward.hash};
    });
    await test("Authenticated reload preserves the Projects route without a new credential POST",async()=>{
      const signIns=requests().filter(value=>value.path==="/api/signin").length;
      await evaluate("window.__supportWorkspaceReloadMarker=true;true");
      await call("Page.reload",{ignoreCache:true});
      const value=await wait(value=>value.reloadMarker===false&&value.ready==="complete"&&value.auth==="authenticated"&&
        value.active.includes("projects")&&!value.personalLoading,"Reload Projects");
      assert.match(value.hash,/\?view=projects$/);
      assert.equal(requests().filter(value=>value.path==="/api/signin").length,signIns);
      return{hash:value.hash,credentialPosts:0};
    });
    await test("Local My Tasks query survives navigation and synchronizes the header",async()=>{
      await go("my-tasks");
      await action('[data-support-view="my-tasks"] [data-staff-task-filters] [name="query"]',"Alpha release");
      let value=await inspect();assert.deepEqual(value.personal,["FIXTURE-NAV-A"]);assert.equal(value.header,"Alpha release");
      await go("projects");await action("[data-premium-search]","Beta");
      value=await go("my-tasks");
      assert.equal(value.localQuery,"Alpha release");assert.equal(value.header,"Alpha release");
      assert.deepEqual(value.personal,["FIXTURE-NAV-A"]);return{retainedQuery:value.localQuery};
    });
    await test("Explicit header search and Reset update the same My Tasks filter",async()=>{
      await action("[data-premium-search]","Beta");
      let value=await inspect();assert.equal(value.localQuery,"Beta");assert.deepEqual(value.personal,["FIXTURE-NAV-C"]);
      await click('[data-support-view="my-tasks"] [data-staff-filter-reset]');
      value=await inspect();assert.equal(value.localQuery,"");assert.equal(value.header,"");
      assert.deepEqual(value.personal,["FIXTURE-NAV-A","FIXTURE-NAV-B","FIXTURE-NAV-C"]);
    });
    await test("Deferred recorded time preserves task filters, current view and unsaved Time form",async()=>{
      await go("my-tasks");
      await wait(value=>/Recorded time verified/.test(value.personalTimeStatus),"Initial recorded time verified");
      const beforeTotals=requests().filter(value=>value.path==="/api/support/my-tasks"&&value.query==="?include_time=1").length;
      const release=holdTotals(90);
      try{
        await click("[data-staff-refresh]");
        await wait(value=>!value.personalLoading&&value.personalTimeBusy&&/Updating recorded time/.test(value.personalTimeStatus),
          "Fast tasks usable while totals delayed");
        await action('[data-support-view="my-tasks"] [data-staff-task-filters] [name="query"]',"Alpha");
        assert.deepEqual((await inspect()).personal,["FIXTURE-NAV-A","FIXTURE-NAV-B"]);
        await go("time");
        for(let n=0;n<100;n++){
          if(await evaluate('!!document.querySelector("[data-time-start] [name=description]:not(:disabled)")'))break;
          await delay(30);
        }
        await evaluate('(()=>{const e=document.querySelector("[data-time-start] [name=description]");e.value="Retain progressive-time draft";window.__progressiveTimeForm=e.closest("form");return true})()');
        release();
        const done=await wait(value=>!value.personalTimeBusy&&/Recorded time verified/.test(value.personalTimeStatus),"Supplement completed");
        assert.ok(done.active.includes("time"));assert.equal(done.localQuery,"Alpha");
        assert.equal(await evaluate('document.querySelector("[data-time-start] [name=description]").value'),"Retain progressive-time draft");
        assert.equal(await evaluate('document.querySelector("[data-time-start]")===window.__progressiveTimeForm'),true);
        const visible=await go("my-tasks");assert.equal(visible.localQuery,"Alpha");
        assert.deepEqual(visible.personalTimes,["0h 1m 30s","0h 1m 30s"]);
        assert.equal(requests().filter(value=>value.path==="/api/support/my-tasks"&&value.query==="?include_time=1").length,beforeTotals+1);
        await click('[data-support-view="my-tasks"] [data-staff-filter-reset]');
        return{totalsReads:1,metadataAndDraftPreserved:true};
      }finally{release();}
    });
    await test("Visible timer refresh preserves drafts and replaces another tab's stale controls",async()=>{
      const timer={id:"FIXTURE-VISIBLE-TIMER",mode:"SINGLE",taskId:"FIXTURE-NAV-A",
        status:"running",verified:true,saveState:"NOT_REQUESTED",elapsedSeconds:10};
      setTimeRows([timer]);
      try{
        await go("time");
        await wait(value=>value.timerPause.includes(timer.id),"Visible running timer");
        await evaluate('(()=>{const e=document.querySelector("[data-time-start] [name=description]");e.value="Retain cross-tab refresh draft";e.focus();window.__crossTabDraft=e;return true})()');
        const beforeReads=requests().filter(value=>value.path==="/api/support/time").length;
        setTimeRows([{...timer,status:"needs_review",verified:false,saveState:"UNCERTAIN",elapsedSeconds:12}]);
        await evaluate('window.dispatchEvent(new Event("focus"));window.dispatchEvent(new Event("focus"));true');
        const value=await wait(value=>value.timerVerify.includes(timer.id)&&!value.timerPause.includes(timer.id),"Refresh externally stopped timer");
        assert.ok(value.active.includes("time"));
        assert.equal(await evaluate('document.querySelector("[data-time-start] [name=description]")===window.__crossTabDraft'),true);
        assert.equal(await evaluate('document.activeElement===window.__crossTabDraft'),true);
        assert.equal(await evaluate('window.__crossTabDraft.value'),"Retain cross-tab refresh draft");
        assert.equal(requests().filter(value=>value.path==="/api/support/time").length,beforeReads+1);
        assert.equal(await evaluate(`document.querySelectorAll('[data-time-id="FIXTURE-VISIBLE-TIMER"][data-time-action="stop"]').length`),0);
        return{status:"needs_review",coalescedReads:1,draftNodeAndFocusPreserved:true,businessMutations:0};
      }finally{
        setTimeRows([]);
        await evaluate('window.dispatchEvent(new Event("focus"));true');
      }
    });
    await test("Admin company, status and header query filter by intersection",async()=>{
      await go("dashboard");
      await action("[data-admin-company]","Alpha Company","change");
      await action("[data-admin-status]","Open","change");
      await action("[data-premium-search]","Alpha");
      assert.deepEqual((await inspect()).adminTasks,["FIXTURE-NAV-A"]);
      await action("[data-premium-search]","Beta");
      assert.deepEqual((await inspect()).adminTasks,[]);
      await action("[data-admin-company]","Beta Company","change");
      await action("[data-admin-status]","Completed","change");
      assert.deepEqual((await inspect()).adminTasks,["FIXTURE-NAV-C"]);
      await action("[data-premium-search]","Alpha");
      assert.deepEqual((await inspect()).adminTasks,[]);
      await action("[data-admin-company]","Alpha Company","change");
      await action("[data-admin-status]","Working","change");
      assert.deepEqual((await inspect()).adminTasks,["FIXTURE-NAV-B"]);
    });
    await test("Returning to Dashboard retains selected filters and their combined results",async()=>{
      await go("projects");const value=await go("dashboard");
      assert.equal(value.company,"Alpha Company");assert.equal(value.status,"Working");
      assert.deepEqual(value.adminTasks,["FIXTURE-NAV-B"]);
    });
    for(const [label,query,count,expected] of [
      ["title","Beta Desk",1,"beta desk"],
      ["exact ERP project ID","FIXTURE-PROJECT-GAMMA",1,"fixture-project-gamma"],
      ["company","Beta Company",2,"beta company"],
    ]){
      await test("Projects search matches "+label+" and updates the visible count",async()=>{
        await go("projects");await action("[data-premium-search]",query);const value=await inspect();
        assert.equal(value.projects.length,count);assert.equal(value.projectCount,String(count));
        assert.ok(value.projects.every(text=>text.includes(expected)));assert.equal(value.projectEmpty,false);
        return{query,count};
      });
    }
    await test("Projects empty search result is explicit and clearing restores all projects",async()=>{
      await action("[data-premium-search]","unmatched-fixture-search");let value=await inspect();
      assert.equal(value.projects.length,0);assert.equal(value.projectCount,"0");assert.equal(value.projectEmpty,true);
      await action("[data-premium-search]","");value=await inspect();
      assert.equal(value.projects.length,3);assert.equal(value.projectCount,"3");assert.equal(value.projectEmpty,false);
      await capture("projects-search");
    });
    await go("tasks");
    await test("Completed task cards have no misleading Assign/Reassign action",async()=>{
      const value=await inspect();const completed=value.cards.find(card=>card.id==="FIXTURE-NAV-C");
      assert.ok(completed);assert.equal(completed.assign,false);
      assert.equal(value.cards.find(card=>card.id==="FIXTURE-NAV-A").assign,true);
    });
    for(const width of [320,390,768]){
      await test("Tasks at "+width+"px contain long task content and preserve primary navigation",async()=>{
        await call("Emulation.setDeviceMetricsOverride",{width,height:844,deviceScaleFactor:1,mobile:width<761});
        await evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
        const value=await inspect();
        assert.equal(value.width,width);assert.ok(value.documentWidth<=width+1,JSON.stringify(value));
        assert.equal(value.cards.length,3);
        assert.ok(value.cards.every(card=>card.left>=-1&&card.right<=width+1));
        assert.ok(value.navHeight>=42,"Primary navigation must not collapse");
        if(width===768)assert.ok(value.navHeight>=value.navScrollHeight-1,"Tablet navigation must show full controls");
        await capture("tasks-"+width);return{width,documentWidth:value.documentWidth,navHeight:value.navHeight};
      });
    }
    const newRequests=requests().slice(before);
    assert.equal(newRequests.filter(value=>value.method!=="GET").length,0,"Navigation must not mutate Tasks, timers or sessions");
    record.requestCounts=Object.fromEntries([...new Set(newRequests.map(value=>value.path))]
      .map(path=>[path,newRequests.filter(value=>value.path===path).length]));
    record.passed=true;
  }catch(error){record.error=error.stack||error.message;throw error;}
  finally{
    writeFileSync(join(output,"support-workspace-browser.json"),JSON.stringify(record,null,2)+"\n");
    console.log(JSON.stringify({workspaceBrowserPassed:record.passed,checks:record.checks.length,synthetic:true}));
  }
}
