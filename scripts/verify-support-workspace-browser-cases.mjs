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
    projectId:"FIXTURE-PROJECT-ALPHA", projectName:"Alpha Web App", stage:"Open", dueDate:"2000-01-01" },
  { id:"FIXTURE-NAV-B", title:"Alpha working review", company:"Alpha Company",
    projectId:"FIXTURE-PROJECT-ALPHA", projectName:"Alpha Web App", stage:"Working" },
  { id:"FIXTURE-NAV-C", title:"Beta completed audit", company:"Beta Company",
    projectId:"FIXTURE-PROJECT-BETA", projectName:"Beta Desk", stage:"Completed" },
].map(task => ({...task,erpTaskId:task.id,status:task.stage,project:task.projectName,priority:task.id==="FIXTURE-NAV-A"?"High":"Medium",
  source:"INTERNAL",origin:"INTERNAL",available:true,canStart:task.stage!=="Completed",
  description:"Synthetic width regression " + "long-unbroken-description".repeat(16),
  application:{id:"fixture-app",name:"Fixture application"},ownTimeSeconds:0,ownTimeStatus:"verified"}));
const workspaceRecoveryPlan = Object.freeze({ action: "CLARIFY",
  question: "Saved help for admin@login-fixture.example.test: open My Tasks to review assigned work." });
export const workspaceRegressionRecovery = Object.freeze({
  requestId: "61c83d5d-d37c-4ac0-8588-0a983746f9e2",
  erpSite: "https://login-fixture.example.test", erpUser: "admin@login-fixture.example.test",
  state: "CLARIFY", plan: workspaceRecoveryPlan,
  planHash: createHash("sha256").update(JSON.stringify(workspaceRecoveryPlan)).digest("hex"),
  confirmationRequired: false, manualFallback: true,
});
export const workspaceRegressionCatalog = user => {
  const assignee = user.roles?.length === 1 && user.roles[0] === "Assignee";
  // The later Assignee sign-in has a smaller current assignment set than the
  // preceding Admin session, so stale cross-account rows are observable.
  const tasks = fixtureTasks.filter(task => !assignee || task.id !== "FIXTURE-NAV-B")
    .map(task=>({...task,assignedTo:user.erpUser,assignedUsers:[user.erpUser]}));
  return {
    schemaVersion:"support-personal-catalog-v1",erpSite:user.erpSite,erpUser:user.erpUser,
    status:"complete",complete:true,freshness:"fresh",readOnly:false,verifiedAt:new Date().toISOString(),
    revision:"synthetic-navigation-revision-"+user.erpUser,
    counts:{assignedTasks:tasks.length,readableTasks:tasks.length,availableTasks:tasks.length},
    errors:[],notices:[],missingTaskIds:[],missingProjectIds:[],
    projects:assignee ? fixtureProjects.filter(project=>tasks.some(task=>task.projectId===project.id)) : fixtureProjects,
    tasks,
  };
};
export const workspaceRegressionOverview = user => ({
  ...user,projects:fixtureProjects,tasks:workspaceRegressionCatalog(user).tasks,tickets:[],
  companies:[
    {name:"Alpha Company",id:"CO-ALPHA",projectCount:1,totalTasks:2,completedTasks:0,openTasks:1},
    {name:"Beta Company",id:"CO-BETA",projectCount:2,totalTasks:1,completedTasks:1,openTasks:0},
  ],
  summary:{lastUpdated:new Date().toISOString(),openTickets:0,activeProjects:3,openTasks:1,blockedItems:0},
});

export async function verifySupportWorkspaceBrowser({call,evaluate,output,requests,enableFixture,holdTotals,setTimeRows,signInAssignee}) {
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
    const own=admin?.querySelector('[data-support-staff-screen="dashboard"]');
    const taskReport=view("task-reports"), reportFilter=taskReport?.querySelector("[data-assignee-task-filters]");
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
      assistantText:view("assistant")?.textContent||"",
      commandRecoveryReady:!!view("assistant")?.querySelector('[data-support-command-recovery-form] button[type="submit"]:not(:disabled)'),
      commandComposerReady:!!view("assistant")?.querySelector('[data-support-command-form] button[type="submit"]:not(:disabled)'),
      header:document.querySelector("[data-premium-search]")?.value,
      localQuery:filter?.elements.query?.value,
      personal:[...my?.querySelectorAll("[data-staff-open-task]")||[]].filter(visible).map(e=>e.dataset.staffOpenTask),
      assigneeDashboard:visible(own),
      assigneeMetrics:Object.fromEntries([...own?.querySelectorAll("[data-assignee-metric]")||[]]
        .map(e=>[e.dataset.assigneeMetric,e.textContent.trim()])),
      assigneeDashboardTasks:[...own?.querySelectorAll("[data-staff-open-task]")||[]].map(e=>e.dataset.staffOpenTask),
      taskReportRows:[...taskReport?.querySelectorAll("[data-assignee-task-row]")||[]].filter(visible).map(e=>e.dataset.assigneeTaskRow),
      taskReportEmpty:visible(taskReport?.querySelector("[data-assignee-empty]")),
      taskReportFilters:reportFilter ? Object.fromEntries(["query","status","project","priority"].map(key=>[key,reportFilter.elements[key]?.value])) : null,
      taskReportQueryFocused:!!reportFilter && document.activeElement===reportFilter.elements.query,
      visibleTabs:[...document.querySelectorAll("[data-support-tab]")].filter(visible).map(e=>e.dataset.supportTab),
      visibleAdminControls:[...document.querySelectorAll("[data-admin-company],[data-admin-status],[data-support-assign-task]")].filter(visible).length,
      timeReportScopes:[...view("reports")?.querySelectorAll('[name="scope"] option')||[]].map(e=>e.value),
      timeReportUserFilter:!!view("reports")?.querySelector('[name="userIds"]'),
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
    await test("Silent workspace refresh preserves reading position and focused drafts while selected tabs still scroll",async()=>{
      await go("time");
      await wait(value=>!value.personalLoading&&!value.personalTimeBusy,"Workspace settled before scroll regression");
      for(let n=0;n<100;n++){
        if(await evaluate('!!document.querySelector("[data-time-start] [name=description]:not(:disabled)")'))break;
        await delay(30);
      }
      try{
        const beforeRefresh=await evaluate(String.raw`(()=>{
          const input=document.querySelector("[data-time-start] [name=description]");
          input.value="Keep this draft and reading position";
          const original=window.scrollTo;
          original.call(window,{top:Math.min(400,document.documentElement.scrollHeight-innerHeight),behavior:"instant"});
          input.focus({preventScroll:true});
          window.__supportScrollCheck={input,original,calls:[],top:scrollY};
          window.scrollTo=function(...args){window.__supportScrollCheck.calls.push(args);return original.apply(this,args)};
          return {top:scrollY};
        })()`);
        assert.ok(beforeRefresh.top>0,"The Time page must have a nonzero reading position for this regression");
        await evaluate(String.raw`new Promise((resolve,reject)=>{
          const target=document.querySelector('[data-support-view="my-tasks"]');
          const observer=new MutationObserver(()=>{
            if(!target.querySelector("[data-support-personal-loading]")){
              clearTimeout(deadline);observer.disconnect();resolve(true);
            }
          });
          const deadline=setTimeout(()=>{observer.disconnect();reject(Error("Silent workspace refresh did not finish"))},10000);
          observer.observe(target,{childList:true,subtree:true});
          window.dispatchEvent(new Event("online"));
        })`);
        const afterRefresh=await evaluate(String.raw`(()=>{
          const saved=window.__supportScrollCheck;
          return {top:scrollY,scrollCalls:saved.calls.length,
            sameInput:document.querySelector("[data-time-start] [name=description]")===saved.input,
            focused:document.activeElement===saved.input,value:saved.input.value};
        })()`);
        assert.equal(afterRefresh.scrollCalls,0);
        assert.ok(Math.abs(afterRefresh.top-beforeRefresh.top)<=1,JSON.stringify({beforeRefresh,afterRefresh}));
        assert.equal(afterRefresh.sameInput,true);assert.equal(afterRefresh.focused,true);
        assert.equal(afterRefresh.value,"Keep this draft and reading position");
        await go("projects");
        const navigation=await evaluate('window.__supportScrollCheck.calls.map(args=>args[0])');
        assert.equal(navigation.length,1);assert.equal(navigation[0].top,0);
        return{silentRefreshScrolled:false,readingPositionAndDraftPreserved:true,explicitNavigationScrolled:true,businessMutations:0};
      }finally{
        await evaluate('(()=>{const state=window.__supportScrollCheck;if(state)window.scrollTo=state.original;delete window.__supportScrollCheck;return true})()');
      }
    });
    await test("Saved request form validates a UUID and recovers only the current user's receipt without dispatching a command",async()=>{
      const fixture=workspaceRegressionRecovery,lookup="/api/support/commands/requests/"+fixture.requestId;
      const beforeRequests=requests().length;
      await go("assistant");
      await wait(value=>value.commandRecoveryReady&&value.commandComposerReady,"Assistant recovery form ready");
      const invalid=await evaluate(String.raw`(()=>{
        const form=document.querySelector("[data-support-command-recovery-form]"),input=form.elements.requestId;
        input.value="invalid/request-123";
        const result={valid:input.checkValidity(),patternMismatch:input.validity.patternMismatch};
        form.requestSubmit();return result;
      })()`);
      assert.equal(invalid.valid,false);assert.equal(invalid.patternMismatch,true,"Native pattern must reject disallowed characters");
      assert.equal(requests().slice(beforeRequests).filter(value=>value.path.startsWith("/api/support/commands/requests/")).length,0);
      const valid=await evaluate('(()=>{const form=document.querySelector("[data-support-command-recovery-form]"),input=form.elements.requestId;input.value='+
        JSON.stringify(fixture.requestId)+';const valid=input.checkValidity();if(valid)form.requestSubmit();return valid})()');
      assert.equal(valid,true,"UUID-shaped saved request IDs must pass native form validation");
      const recovered=await wait(value=>value.assistantText.includes(fixture.plan.question)&&value.assistantText.includes("CLARIFY"),"Saved help rendered");
      assert.ok(recovered.assistantText.includes("Request: "+fixture.requestId));
      assert.equal(recovered.commandRecoveryReady,false);
      assert.equal(recovered.commandComposerReady,false,"Recovered request must not be sent to Interpret");
      const commandCalls=requests().slice(beforeRequests).filter(value=>value.path.startsWith("/api/support/commands"));
      const lookupCalls=commandCalls.filter(value=>value.path===lookup);
      assert.equal(lookupCalls.length,1);assert.equal(lookupCalls[0].method,"GET");
      const optionsCall=commandCalls.find(value=>value.path==="/api/support/commands");
      const overviewCall=requests().filter(value=>value.path==="/api/support/overview").at(-1);
      assert.ok(optionsCall);assert.ok(overviewCall);
      assert.equal(lookupCalls[0].token,optionsCall.token);
      assert.equal(lookupCalls[0].token,overviewCall.token,"Receipt must use the currently verified workspace session");
      assert.equal(commandCalls.filter(value=>value.method!=="GET"||/\/(?:interpret|execute)$/.test(value.path)).length,0);
      assert.equal(await evaluate('!!document.querySelector("[data-command-execute]")'),false);
      return{requestId:fixture.requestId,erpSite:fixture.erpSite,erpUser:fixture.erpUser,
        nativePatternValidation:true,ownerScopedReceiptReads:1,interpretRequests:0,executeRequests:0,businessMutations:0};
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
    const adminRequests=requests().slice(before);
    assert.equal(adminRequests.filter(value=>value.method!=="GET").length,0,
      "Navigation must not mutate Tasks, timers or sessions");
    let assigneeReadsStart;
    await test("Assignee signs in to a personal Dashboard without previous Admin data or controls",async()=>{
      await call("Emulation.setDeviceMetricsOverride",{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
      const signIns=requests().filter(value=>value.path==="/api/signin").length;
      await signInAssignee();
      const value=await wait(value=>value.assigneeDashboard&&!value.personalLoading,"Personal Dashboard rendered");
      assigneeReadsStart=requests().length;
      assert.match(value.hash,/#support-portal\/STAFF\?view=dashboard$/);
      assert.equal(requests().filter(value=>value.path==="/api/signin").length,signIns+1);
      assert.deepEqual(value.assigneeMetrics,{outstanding:"1",overdue:"1",completed:"1",projects:"2"});
      assert.equal(value.visibleAdminControls,0);
      assert.ok(value.visibleTabs.includes("dashboard"));assert.ok(value.visibleTabs.includes("task-reports"));
      assert.ok(!value.visibleTabs.some(tab=>["applications","messaging","tasks","new-task"].includes(tab)));
      assert.ok(!value.assigneeDashboardTasks.includes("FIXTURE-NAV-B"));
      assert.ok(value.assigneeDashboardTasks.includes("FIXTURE-NAV-A"));
      await capture("assignee-dashboard");
      return{role:"Assignee",currentAssignedTasks:2,previousAdminTaskAbsent:true,adminControls:0};
    });
    await test("Personal Reports support keyboard navigation, combined filters, empty results and Reset",async()=>{
      await evaluate('(()=>{const e=document.querySelector(\'[data-support-tab="task-reports"]\');const d=e.closest("details");if(d)d.open=true;e.focus();return true})()');
      await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13,text:"\r",unmodifiedText:"\r"});
      await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
      let value=await wait(value=>value.active.includes("task-reports")&&value.taskReportFilters,"Keyboard Reports navigation");
      assert.deepEqual(value.taskReportRows,["FIXTURE-NAV-A","FIXTURE-NAV-C"]);
      const selector='[data-support-view="task-reports"] [data-assignee-task-filters] ';
      await evaluate('document.querySelector('+JSON.stringify(selector+'[name="query"]')+').focus();true');
      await action(selector+'[name="query"]',"Alpha");
      value=await inspect();assert.equal(value.taskReportQueryFocused,true,"Typing must retain report search focus");
      await action(selector+'[name="status"]',"Open","change");
      await action(selector+'[name="project"]',"FIXTURE-PROJECT-ALPHA","change");
      await action(selector+'[name="priority"]',"High","change");
      value=await inspect();assert.deepEqual(value.taskReportRows,["FIXTURE-NAV-A"]);
      await action(selector+'[name="priority"]',"Medium","change");
      value=await inspect();assert.deepEqual(value.taskReportRows,[]);assert.equal(value.taskReportEmpty,true);
      await click('[data-support-view="task-reports"] [data-assignee-filter-reset]');
      value=await inspect();assert.deepEqual(value.taskReportRows,["FIXTURE-NAV-A","FIXTURE-NAV-C"]);
      assert.deepEqual(value.taskReportFilters,{query:"",status:"",project:"",priority:""});
      assert.equal(value.visibleAdminControls,0);
      return{keyboardNavigation:true,queryFocusRetained:true,combinedFilterFields:4,emptyAndReset:true};
    });
    await test("Assignee Reports retain filters across history navigation and restore their route on reload",async()=>{
      await action('[data-support-view="task-reports"] [data-assignee-task-filters] [name="query"]',"Beta");
      assert.deepEqual((await inspect()).taskReportRows,["FIXTURE-NAV-C"]);
      await go("dashboard");await evaluate("history.back();true");
      let value=await wait(value=>value.active.includes("task-reports"),"Assignee Reports history");
      assert.equal(value.taskReportFilters.query,"Beta");assert.deepEqual(value.taskReportRows,["FIXTURE-NAV-C"]);
      const signIns=requests().filter(value=>value.path==="/api/signin").length;
      await evaluate("window.__supportWorkspaceReloadMarker=true;true");
      await call("Page.reload",{ignoreCache:true});
      value=await wait(value=>!value.reloadMarker&&value.ready==="complete"&&value.auth==="authenticated"&&
        value.active.includes("task-reports")&&!value.personalLoading,"Assignee Reports reload");
      assert.match(value.hash,/#support-portal\/STAFF\?view=task-reports$/);
      assert.deepEqual(value.taskReportRows,["FIXTURE-NAV-A","FIXTURE-NAV-C"]);
      assert.equal(value.visibleAdminControls,0);
      assert.equal(requests().filter(value=>value.path==="/api/signin").length,signIns);
      return{historyRetainsFilter:true,reloadRetainsRoute:true,reloadCredentialPosts:0};
    });
    await test("Assignee Dashboard opens historical Time Reports with only OWN scope",async()=>{
      await go("dashboard");
      await click('[data-support-view="dashboard"] [data-assignee-go="reports"]');
      const value=await wait(value=>value.active.includes("reports")&&value.timeReportScopes.length,"Personal Time Reports");
      assert.deepEqual(value.timeReportScopes,["OWN"]);assert.equal(value.timeReportUserFilter,false);
      assert.equal(value.visibleAdminControls,0);
      const reportRead=requests().filter(value=>value.path==="/api/support/time-reports").at(-1);
      const currentOverview=requests().filter(value=>value.path==="/api/support/overview").at(-1);
      assert.equal(reportRead.method,"GET");assert.equal(reportRead.token,currentOverview.token);
      assert.equal(requests().slice(assigneeReadsStart).some(value=>value.path==="/api/support/time-reports/query"),false);
      return{reportScopes:["OWN"],crossUserFilter:false,automaticQueries:0};
    });
    await test("Assignee Dashboard and Reports stay readable with long titles on narrow screens",async()=>{
      const widths=[320,390];
      for(const width of widths){
        await call("Emulation.setDeviceMetricsOverride",{width,height:844,deviceScaleFactor:1,mobile:true});
        for(const tab of ["dashboard","task-reports"]){
          await go(tab);
          await evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
          const value=await inspect();assert.ok(value.documentWidth<=width+1,JSON.stringify({tab,width,documentWidth:value.documentWidth}));
          assert.equal(value.visibleAdminControls,0);
          if(tab==="task-reports")assert.deepEqual(value.taskReportRows,["FIXTURE-NAV-A","FIXTURE-NAV-C"]);
          await capture("assignee-"+tab+"-"+width);
        }
      }
      return{widths,personalViews:["dashboard","task-reports"],horizontalOverflow:false};
    });
    const assigneeRequests=requests().slice(assigneeReadsStart);
    assert.equal(assigneeRequests.filter(value=>value.method!=="GET").length,0,
      "Personal Dashboard and Reports must not mutate business data or query other users");
    assert.equal(assigneeRequests.some(value=>/\/admin\/|\/applications(?:\/|$)|\/messaging(?:\/|$)/.test(value.path)),false,
      "Assignee navigation must not request Admin data");
    const newRequests=requests().slice(before);
    record.requestCounts=Object.fromEntries([...new Set(newRequests.map(value=>value.path))]
      .map(path=>[path,newRequests.filter(value=>value.path===path).length]));
    record.passed=true;
  }catch(error){record.error=error.stack||error.message;throw error;}
  finally{
    writeFileSync(join(output,"support-workspace-browser.json"),JSON.stringify(record,null,2)+"\n");
    console.log(JSON.stringify({workspaceBrowserPassed:record.passed,checks:record.checks.length,synthetic:true}));
  }
}
