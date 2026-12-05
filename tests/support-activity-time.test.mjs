import test from "node:test";
import assert from "node:assert/strict";
import {supportActivityDateMetadata} from "../server/support-activity-time.js";
import {supportStaffActivityLabel, supportTaskAttachmentPath, verifiedSupportTaskAttachments, downloadSupportTaskAttachment, supportDateLabel} from "../src/support-activity-ui.js";
test("native activity time is converted from verified ERP timezone once and labelled Dubai", () => {
  const date="2026-12-03 22:15:30.123456";
  const metadata=supportActivityDateMetadata(date,"America/Adak");
  assert.equal(metadata.dateIso,"2026-12-04T08:15:30.123Z");
  assert.match(supportStaffActivityLabel({date,...metadata},"en-GB"),/4 Dec 2026, 12:15 \(Dubai\)/);
});
test("unknown zone and ambiguous DST activity are labelled without invented UTC values", () => {
  const date="2026-11-01 01:30:00";
  const metadata=supportActivityDateMetadata(date,"America/Adak");
  assert.equal(metadata.dateIso,null);
  assert.equal(supportStaffActivityLabel({date,...metadata},"en"),date+" (America/Adak)");
  assert.equal(supportStaffActivityLabel({date,...supportActivityDateMetadata(date,null)},"en"),date+" (ERP timezone unavailable)");
});
test("already offset activity timestamps are not interpreted in the native timezone again", () => {
  const metadata=supportActivityDateMetadata("2026-12-04T12:00:00+04:00","America/Adak");
  assert.equal(metadata.dateIso,"2026-12-04T08:00:00.000Z");
});

const attachmentBytes = new TextEncoder().encode("Synthetic attachment: اردو\n");
const attachment = { id: "FILE / 1", fileName: "evidence <safe> اردو.txt", size: attachmentBytes.byteLength,
  downloadUrl: supportTaskAttachmentPath("TASK / 1", "FILE / 1") };
const attachmentResponse = (bytes = attachmentBytes, extra = {}) => new Response(bytes, { headers: {
  "content-type": "application/octet-stream", "content-length": String(bytes.byteLength),
  "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(attachment.fileName), ...extra } });

test("attachment metadata is bound to the exact task and file without native or bearerless URLs", () => {
  assert.equal(supportTaskAttachmentPath("TASK / 1", "FILE / 1"), "/api/support/tasks/TASK%20%2F%201/attachments/FILE%20%2F%201/content");
  assert.deepEqual(verifiedSupportTaskAttachments({attachments:[attachment]}, "TASK / 1"), [attachment]);
  for (const value of [
    {...attachment, downloadUrl: "/api/support/tasks/FOREIGN/attachments/FILE/content"},
    {...attachment, downloadUrl: "https://native.fixture/private/files/evidence.txt"},
    {...attachment, downloadUrl: attachment.downloadUrl + "?token=forbidden"},
    {...attachment, id: " bad "}, {...attachment, fileName: "bad\nname"},
    {...attachment, size: -1}, {...attachment, size: 1.5},
  ]) assert.throws(() => verifiedSupportTaskAttachments({attachments:[value]}, "TASK / 1"));
  assert.throws(() => verifiedSupportTaskAttachments({attachments:[attachment, attachment]}, "TASK / 1"));
  assert.deepEqual(verifiedSupportTaskAttachments({attachments:[]}, "TASK / 1"), []);
});
test("authorized attachment transport preserves exact bytes and filename before requesting a save", async () => {
  const requests = [], saved = [];
  const result = await downloadSupportTaskAttachment({taskId:"TASK / 1", attachment,
    fetchContent:async path=>{requests.push(path);return attachmentResponse();},
    saveDownload:async value=>{saved.push(value);return{state:"requested",saved:false};}});
  assert.deepEqual(requests,[attachment.downloadUrl]); assert.equal(result.state,"requested");
  assert.deepEqual(saved[0].bytes,attachmentBytes); assert.equal(saved[0].fileName,attachment.fileName);
});
test("attachment scope failures never reach save and preserve authorization status", async () => {
  for (const status of [401,403,404,500]) {
    await assert.rejects(downloadSupportTaskAttachment({taskId:"TASK / 1",attachment,
      fetchContent:async()=>new Response(JSON.stringify({error:"Synthetic denied"}),{status,headers:{"content-type":"application/json"}}),
      saveDownload:async()=>assert.fail("a denied attachment must not be saved")}),error=>error.status===status);
  }
});
test("changed attachment bytes, MIME, redirects and listed size cannot be saved as a valid listed file", async () => {
  const redirected=attachmentResponse(); Object.defineProperty(redirected,"redirected",{value:true});
  for (const response of [redirected, attachmentResponse(attachmentBytes,{"content-type":"text/html"}),
    attachmentResponse(attachmentBytes,{"content-disposition":"inline"}),
    attachmentResponse(attachmentBytes,{"content-length":String(attachmentBytes.length+1)}),
    attachmentResponse(attachmentBytes.subarray(1)),
    attachmentResponse(attachmentBytes,{"content-length":String(10*1024*1024+1)}),
  ]) await assert.rejects(downloadSupportTaskAttachment({taskId:"TASK / 1",attachment,
    fetchContent:async()=>response,saveDownload:async()=>assert.fail("unverified bytes must not be saved")}));
});
test("unknown listed size still enforces the bounded body and an aborted account never saves", async () => {
  let saved=0;
  await downloadSupportTaskAttachment({taskId:"TASK / 1",attachment:{...attachment,size:0},
    fetchContent:async()=>attachmentResponse(),saveDownload:async()=>{saved++;return{state:"requested"};}});
  assert.equal(saved,1);
  const cancellation=new AbortController();
  await assert.rejects(downloadSupportTaskAttachment({taskId:"TASK / 1",attachment,signal:cancellation.signal,
    fetchContent:async()=>{cancellation.abort();return attachmentResponse();},
    saveDownload:async()=>assert.fail("obsolete account must not save")}),{name:"AbortError"});
  const oversized=new Uint8Array(10*1024*1024+1);
  await assert.rejects(downloadSupportTaskAttachment({taskId:"TASK / 1",attachment:{...attachment,size:0},
    fetchContent:async()=>new Response(oversized,{headers:{"content-type":"application/octet-stream",
      "content-disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(attachment.fileName)}}),
    saveDownload:async()=>assert.fail("oversized body must not save")}),/10 MB/);
});

test("ERP calendar dates retain their day in western and eastern browser zones",()=>{
  for(const timeZone of["America/Los_Angeles","Pacific/Honolulu","Asia/Dubai","Pacific/Kiritimati"]){
    assert.equal(supportDateLabel("2026-12-05",{locale:"en-US",timeZone}),"Dec 5, 2026");
    assert.equal(supportDateLabel("2024-02-29",{locale:"en-US",timeZone}),"Feb 29, 2024");
  }
  for(const value of["2026-02-29","2026-13-01","2026-04-31","invalid",null])
    assert.equal(supportDateLabel(value,{empty:"Not set"}),"Not set");
  assert.equal(supportDateLabel("2026-12-05T01:00:00Z",{locale:"en-US",timeZone:"America/Los_Angeles"}),"Dec 4, 2026");
});
