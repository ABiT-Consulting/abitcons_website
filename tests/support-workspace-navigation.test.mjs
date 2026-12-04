import test from "node:test";
import assert from "node:assert/strict";
import {parseSupportWorkspaceRoute,supportWorkspaceHash} from "../src/support-workspace-navigation.js";
test("workspace view round trips without folding a query into the ERP workspace identity", () => {
  const hash=supportWorkspaceHash("ADMIN","my-tasks");
  assert.deepEqual(parseSupportWorkspaceRoute(hash),{code:"ADMIN",tab:"my-tasks"});
  assert.equal(supportWorkspaceHash("CHT PAKISTAN (PVT.) LIMITED"),"#support-portal/CHT%20PAKISTAN%20(PVT.)%20LIMITED");
  assert.deepEqual(parseSupportWorkspaceRoute("#support-portal/STAFF?view=time"),{code:"STAFF",tab:"time"});
  for (const tab of ["dashboard", "task-reports"]) {
    assert.deepEqual(parseSupportWorkspaceRoute(supportWorkspaceHash("STAFF", tab)), { code: "STAFF", tab });
  }
});
test("malformed or repeated view inputs cannot crash navigation or select an untrusted value", () => {
  for(const hash of ["#other","#support-portal/%E0%A4%A","#support-portal/%00ADMIN","#support-portal-invalid"]) {
    assert.deepEqual(parseSupportWorkspaceRoute(hash),{code:"",tab:""});
  }
  assert.deepEqual(parseSupportWorkspaceRoute("#support-portal/ADMIN?view=time&view=messaging"),{code:"ADMIN",tab:""});
  assert.deepEqual(parseSupportWorkspaceRoute("#support-portal/ADMIN?view=%3Cscript%3E"),{code:"ADMIN",tab:""});
});
