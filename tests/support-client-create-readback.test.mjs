import test from "node:test";
import assert from "node:assert/strict";
import { resolveExistingClientTaskByReadback } from "../server/support-client-create-readback.js";

const instant = Date.parse("2026-12-14T08:27:01.176Z");
const original = { requestId: "68641a8d-8009-4bb2-875b-de010994a99e",
  creator: "umer.sadiq@cht.com", customer: "CHT", company: "ABIT",
  projectId: "PROJ-0015", createdAtMs: instant,
  payload: { subject: "test test", message: "verified content", priority: "High" } };
const task = { name: "TASK-2026-06535", subject: "test test",
  description: "verified content", priority: "High", project: "PROJ-0015",
  owner: "service@test.invalid", creation: "2026-12-13 22:27:01.925921",
  status: "Open", modified: "2026-12-13 22:27:02.000000" };
function fixture(items = [task], opts = {}) {
  const paths = [];
  const read = async path => {
    paths.push(path);
    if (path.includes("System%20Settings")) return {data:{time_zone: opts.timezone ?? "America/Adak"}};
    if (path.includes("get_logged_user")) return {message:"service@test.invalid"};
    if (path.startsWith("/api/resource/Task?")) {
      const query = new URL("https://synthetic.test" + path).searchParams;
      const filters = JSON.parse(query.get("filters"));
      assert.equal(filters.find(x=>x[0]==="project")[2], original.projectId);
      assert.equal(filters.find(x=>x[0]==="creation"&&x[1]===">=")[2], "2026-12-13 22:25:01");
      assert.equal(query.get("order_by"), "creation desc");
      return {data:items.map(x=>({name:x.name,creation:x.creation}))};
    }
    if (path.startsWith("/api/resource/Task/")) return {data:items.find(x=>path.endsWith(x.name))};
    throw new Error("Unexpected synthetic GET "+path);
  };
  return {read,paths};
}
test("exact native Task response loss resolves once from read-only scoped ERP evidence",async()=>{
  const {read,paths}=fixture();
  const out=await resolveExistingClientTaskByReadback({value:original,erpSite:"https://synthetic.test",read});
  assert.deepEqual(out,{verified:true,taskId:task.name,requestId:original.requestId,
    creator:original.creator,customer:original.customer,erpSite:"https://synthetic.test"});
  assert.ok(paths.every(x=>x.startsWith("/api/")));
  assert.equal(paths.length,4);
});
test("more than one exact native Task rejects ambiguous lost acknowledgement",async()=>{
  const dup={...task,name:"TASK-2026-06536"};
  await assert.rejects(()=>resolveExistingClientTaskByReadback({value:original,erpSite:"https://synthetic.test",read:fixture([task,dup]).read}),/ambiguous duplicate Tasks/);
});
test("no matching content cannot map another Client Task",async()=>{
  const altered={...task,description:"another client's content"};
  await assert.rejects(()=>resolveExistingClientTaskByReadback({value:original,erpSite:"https://synthetic.test",read:fixture([altered]).read}),/zero or incomplete unique Task match/);
});
test("outside request window cannot claim an old matching Task",async()=>{
  const old={...task,creation:"2026-12-13 21:27:01.925921"};
  await assert.rejects(()=>resolveExistingClientTaskByReadback({value:original,erpSite:"https://synthetic.test",read:fixture([old]).read}),/Task query scope/);
});
test("invalid timezone or missing proof refuses readback",async()=>{
  await assert.rejects(()=>resolveExistingClientTaskByReadback({value:original,erpSite:"https://synthetic.test",read:fixture([task],{timezone:"Not/AZone"}).read}),/invalid timezone/);
  await assert.rejects(()=>resolveExistingClientTaskByReadback({value:{...original,createdAtMs:null},erpSite:"https://synthetic.test",read:fixture().read}),/request scope/);
});
