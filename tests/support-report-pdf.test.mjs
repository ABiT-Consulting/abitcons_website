import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { renderSupportReportPdf } from "../server/support-report-pdf.js";
import { createSupportPdfText } from "../server/support-report-text.js";
const require = createRequire(import.meta.url);
const { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } = require("../server/vendor/devpulse/pdf-lib.cjs");
const pdfRoot = new URL("../server/vendor/support-pdf/", import.meta.url);
const report = (name = "Support reports", entries = 1) => ({
  complete:true, reportHash:"d".repeat(64), reportScope:"OWN", generatedAt:"2026-12-02T10:00:00.000Z",
  timeZone:"Asia/Dubai", nativeTimeZone:"America/Adak",
  filters:{scope:"OWN",from:"2026-12-02",to:"2026-12-02",applicationIds:["APP-001"],states:["DRAFT","PENDING"]},
  totals:{draftSeconds:60,submittedSeconds:120,pendingSeconds:30,needsReviewSeconds:15,seconds:180,
    erpStoredSeconds:180,erpRoundingDifferenceSeconds:0},
  reconciliation:{nativeReadComplete:true},exceptions:[],
  entries:Array.from({length:entries},(_,i)=>({erpUser:"fixture@example.test",company:"ABiT QA fixture",
    projectId:"PROJ-TEST",taskId:"TASK-TEST-"+i,application:{id:"APP-001",code:"SUPPORT",name,category:"INTERNAL"},
    draftSeconds:60,submittedSeconds:120,pendingSeconds:30,needsReviewSeconds:15,seconds:180,erpStoredSeconds:180})),
});
function contentStreams(pdf) {
  return pdf.getPages().flatMap(page => {
    const contents=page.node.Contents();
    return (contents?.asArray ? contents.asArray() : contents ? [contents] : []).map(ref =>
      Buffer.from(decodePDFRawStream(pdf.context.lookup(ref)).decode()).toString("utf8"));
  });
}
function logicalText(pdf) {
  return contentStreams(pdf).join("\n").matchAll(/\/ActualText\s+<([0-9a-f]+)>/gi);
}
function decodeUtf16(hex) {
  const bytes=Buffer.from(hex,"hex"), output=[];
  assert.equal(bytes.readUInt16BE(0),0xfeff);
  for(let i=2;i<bytes.length;i+=2) output.push(String.fromCharCode(bytes.readUInt16BE(i)));
  return output.join("");
}
test("W12 pinned font and shaping assets retain official provenance hashes",async()=>{
  const manifest=JSON.parse(await readFile(new URL("PROVENANCE.json",pdfRoot),"utf8"));
  assert.equal(manifest.runtimeNetwork,false);
  for(const entry of manifest.files) {
    const bytes=await readFile(new URL(entry.file,pdfRoot));
    assert.equal(createHash("sha256").update(bytes).digest("hex"),entry.sha256,entry.file);
    assert.equal(bytes.length,entry.bytes);
    assert.ok(["MIT","OFL-1.1"].includes(entry.license));
  }
});
test("W12 Arabic joining and combining mark positions use shaped glyphs",async()=>{
  const doc=await PDFDocument.create(), text=await createSupportPdfText(doc);
  const line=text.layout("مُعاوَنَت پاکستان",{size:12,width:500}).lines[0];
  assert.equal(line.rtl,true);
  const run=line.runs.find(item=>item.font.key==="arabic");
  assert.ok(run);
  const nominal=Array.from(run.text,ch=>run.font.source.glyphForCodePoint(ch.codePointAt(0)).id);
  assert.ok(run.glyphs.some(glyph=>!nominal.includes(glyph.id)),"Contextual joining must replace nominal glyphs");
  assert.ok(run.glyphs.some(glyph=>glyph.y!==0),"Combining marks retain GPOS offsets");
  assert.ok(line.width>0&&line.width<500);
});
test("W12 mixed Urdu IDs and numerals keep bidi runs without reversing the ID",async()=>{
  const doc=await PDFDocument.create(), text=await createSupportPdfText(doc);
  const line=text.layout("معاونت TASK-2026-06509 (۱۲۳)",{size:12,width:500}).lines[0];
  assert.equal(line.rtl,true);
  assert.ok(line.runs.some(run=>run.text.includes("TASK-2026-06509")&&!(run.level&1)));
  assert.ok(line.runs.some(run=>run.font.key==="arabic"&&run.level&1));
  assert.equal(line.text,"معاونت TASK-2026-06509 (۱۲۳)");
});
test("W12 wrapping preserves every logical grapheme and does not truncate labels",async()=>{
  const doc=await PDFDocument.create(), text=await createSupportPdfText(doc);
  const name=("تفصیلی معاونت ERPNext منصوبہ اور وقت کا مکمل ریکارڈ ۱۲۳۴۵ ").repeat(8)+"اختتام";
  const block=text.layout(name,{size:10,width:190});
  assert.ok(block.lines.length>3);
  assert.equal(block.lines.map(line=>line.text).join(""),name);
  assert.ok(block.lines.every(line=>line.width<=190.001));
  assert.ok(block.lines.every(line=>!/^\p{M}/u.test(line.text)),"Do not detach a combining mark");
});
test("W12 Urdu PDF preserves exact metadata, embedded snapshot and logical text",async()=>{
  const input=report("معاونت پاکستان TASK-2026-06509 (۱۲۳)");
  const before=JSON.stringify(input), doc=await PDFDocument.load(await renderSupportReportPdf(input));
  assert.equal(JSON.stringify(input),before,"Rendering must not mutate the authorized snapshot");
  assert.deepEqual(JSON.parse(doc.getSubject()).totals,input.totals);
  assert.deepEqual(JSON.parse(doc.getSubject()).filters,input.filters);
  const text=Array.from(logicalText(doc),match=>decodeUtf16(match[1])).join("\n");
  assert.ok(text.includes(input.entries[0].application.name));
  assert.ok(text.includes("Native verified total: 180 s"));
  const attached=doc.context.enumerateIndirectObjects().map(([,obj])=>obj).find(obj=>
    obj instanceof PDFRawStream&&obj.dict.get(PDFName.of("Type"))?.toString()==="/EmbeddedFile");
  assert.ok(attached,"Exact snapshot must be attached");
  assert.deepEqual(JSON.parse(Buffer.from(decodePDFRawStream(attached).decode()).toString()),input);
  assert.equal(doc.catalog.has(PDFName.of("OpenAction")),false);
});
test("W12 long Urdu and Latin labels flow across pages without dropping their suffix",async()=>{
  const label=("معاونت اور منصوبہ بندی ".repeat(25))+"LONG-END-123";
  const doc=await PDFDocument.load(await renderSupportReportPdf(report(label,12)));
  assert.ok(doc.getPageCount()>2);
  const text=Array.from(logicalText(doc),match=>decodeUtf16(match[1])).join("");
  assert.equal(text.split("LONG-END-123").length-1,12);
  assert.ok(text.includes("TASK-TEST-11"));
});
test("W12 unsupported glyphs and hidden direction controls fail explicitly",async()=>{
  for(const name of ["unsupported 🙂","override\u202eABC","isolated\u2066ABC","unpaired\ud800"]) {
    await assert.rejects(()=>renderSupportReportPdf(report(name)),{status:422,code:"PDF_EXPORT_UNAVAILABLE"});
  }
});
test("W12 PDF delimiters in labels remain text and cannot create document actions",async()=>{
  const name="Report ) Tj /OpenAction << /S /JavaScript >> ( end";
  const doc=await PDFDocument.load(await renderSupportReportPdf(report(name)));
  const text=Array.from(logicalText(doc),match=>decodeUtf16(match[1])).join("\n");
  assert.ok(text.includes(name));
  assert.equal(doc.catalog.has(PDFName.of("OpenAction")),false);
});
