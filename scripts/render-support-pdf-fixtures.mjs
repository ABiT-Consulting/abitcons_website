// Azure-only fixture generator. These names, identities and durations are synthetic,
// not native ERP acceptance evidence. The service renderer is used without a bypass.
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { renderSupportReportPdf } from "../server/support-report-pdf.js";
const out = resolve(process.argv[2] || "artifacts/support-pdf-fixtures");
await mkdir(out,{recursive:true});
const scenarios = [
  {id:"english",company:"ABiT QA fixture",name:"Support Portal PDF snapshot verification",code:"SUPPORT",category:"INTERNAL",copies:1},
  {id:"urdu",company:"معاونت پاکستان",name:"مُعاوَنَت اور منصوبہ بندی کے لیے مکمل وقت کا ریکارڈ",code:"معاونت",category:"اندرونی",copies:1},
  {id:"mixed",company:"ABiT معاونت پاکستان",name:"معاونت TASK-2026-06509 (۱۲۳) ERPNext 45.125 hours — درخواست مکمل",code:"SUPPORT",category:"INTERNAL / اندرونی",copies:4},
  {id:"wrapped",company:"ABiT QA fixture",name:("تفصیلی معاونت، منصوبہ بندی اور ہر کام کے لیے مکمل ریکارڈ ".repeat(8))+"END-OF-LABEL-۱۲۳",
    code:"SUPPORT",category:"INTERNAL",copies:2},
];
const manifest={synthetic:true,purpose:"Unicode PDF render/extraction review; not native ERP acceptance",fixtures:[]};
for(const item of scenarios) {
  const report={
    complete:true,reportScope:"TEAM",generatedAt:"2026-12-02T10:00:00.000Z",timeZone:"Asia/Dubai",nativeTimeZone:"America/Adak",
    filters:{scope:"TEAM",from:"2026-12-02",to:"2026-12-02",userIds:["pdf-fixture@example.test"],applicationIds:["PDF-QA"],states:["DRAFT","SUBMITTED","PENDING","NEEDS_REVIEW"]},
    totals:{draftSeconds:60*item.copies,submittedSeconds:120*item.copies,pendingSeconds:30*item.copies,needsReviewSeconds:15*item.copies,
      seconds:180*item.copies,erpStoredSeconds:180*item.copies,erpRoundingDifferenceSeconds:0},
    reconciliation:{nativeReadComplete:true},exceptions:[{kind:"UNVALIDATED_MANUAL",validated:false,erpUser:"pdf-fixture@example.test",
      requestId:"manual-fixture",reportedSeconds:600,errorCode:"HISTORICAL_ASSIGNMENT_UNAVAILABLE"}],
    entries:Array.from({length:item.copies},(_,i)=>({erpUser:"pdf-fixture@example.test",company:item.company,projectId:"PDF-QA",
      taskId:"TASK-TEST-"+(i+1),application:{id:"PDF-QA",code:item.code,name:item.name,category:item.category},
      draftSeconds:60,submittedSeconds:120,pendingSeconds:30,needsReviewSeconds:15,seconds:180,erpStoredSeconds:180})),
  };
  report.reportHash=createHash("sha256").update(JSON.stringify(report)).digest("hex");
  const bytes=await renderSupportReportPdf(report);
  await writeFile(join(out,item.id+".pdf"),bytes);
  await writeFile(join(out,item.id+".expected.json"),JSON.stringify({report,expectedLogicalLabels:[item.company,item.name],
    expectedNativeSeconds:report.totals.seconds},null,2)+"\n");
  manifest.fixtures.push({id:item.id,file:item.id+".pdf",sha256:createHash("sha256").update(bytes).digest("hex"),bytes:bytes.length,
    reportHash:report.reportHash,company:item.company,applicationName:item.name});
}
await writeFile(join(out,"manifest.json"),JSON.stringify(manifest,null,2)+"\n");
process.stdout.write(JSON.stringify({fixtureCount:manifest.fixtures.length,outputDirectory:out,synthetic:true})+"\n");
