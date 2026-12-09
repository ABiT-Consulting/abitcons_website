import { createRequire } from "node:module";
import { createSupportPdfText } from "./support-report-text.js";
const require = createRequire(import.meta.url);
// Existing locally hosted DevPulse pdf-lib bundle, pinned unchanged.
const { PDFDocument, rgb } = require("./vendor/devpulse/pdf-lib.cjs");
const failure = message => Object.assign(new Error(message), { status: 422, code: "PDF_EXPORT_UNAVAILABLE" });
const seconds = value => String(Number(Number(value || 0).toFixed(6))) + " s";
export async function renderSupportReportPdf(report) {
  if (report?.complete !== true || !report.reportHash || !Array.isArray(report.entries)) {
    throw failure("Load a complete authorized report before exporting.");
  }
  const pdf = await PDFDocument.create();
  pdf.setTitle("ABiT Support Portal Time Report");
  pdf.setAuthor("ABiT Support Portal");
  pdf.setSubject(JSON.stringify({ reportHash: report.reportHash, filters: report.filters,
    totals: report.totals, exceptions: report.exceptions || [], reconciliation: report.reconciliation,
    timeZone: report.timeZone, nativeTimeZone: report.nativeTimeZone }));
  pdf.setKeywords(["ERPNext", "Support Portal", report.reportScope, report.reportHash]);
  pdf.setCreationDate(new Date(report.generatedAt));
  const text = await createSupportPdfText(pdf);
  const c = { navy: rgb(.047,.129,.110), green: rgb(0,.588,.373), mint: rgb(.898,.969,.929),
    ink: rgb(.082,.165,.141), muted: rgb(.322,.404,.365), line: rgb(.835,.898,.855), white: rgb(1,1,1) };
  const pages = []; let page, y;
  const fixed = (value, { x = 36, baseline, size = 9, bold = false, color = c.ink, width = 523 } = {}) => {
    const block = text.layout(value, { size, bold, width });
    if (block.lines.length !== 1) throw failure("A fixed PDF heading needs more than one line.");
    text.drawLine(page, block.lines[0], { x, y: baseline, size, color, width });
  };
  const newPage = () => {
    if (pages.length >= 500) throw failure("Narrow the report filters before PDF export.");
    page = pdf.addPage([595.276,841.89]); pages.push(page);
    page.drawRectangle({ x:0,y:755,width:595.276,height:86,color:c.navy });
    page.drawRectangle({ x:0,y:836,width:595.276,height:6,color:c.green });
    fixed("ABiT SUPPORT PORTAL", { baseline:802,size:17,bold:true,color:c.white });
    fixed(report.reportScope === "TEAM" ? "Authorized team time report" : "My time report", {baseline:780,size:10,color:c.white});
    fixed(report.filters.from + " to " + report.filters.to + " | Asia/Dubai", {baseline:735,size:10,bold:true});
    fixed("Native ERP timezone: " + report.nativeTimeZone, {baseline:716,size:8,color:c.muted});
    y = 690;
  };
  const ensure = height => { if (y - height < 62) newPage(); };
  function paragraph(value, { size = 9, bold = false, color = c.ink, x = 36, width = 523, after = 3, card = false } = {}) {
    const block = text.layout(value, { size, bold, width });
    for (const line of block.lines) {
      const height = line.height || size * 1.7;
      ensure(height);
      if (card) page.drawRectangle({x:32,y:y-height,width:531,height:height+.3,color:c.mint});
      text.drawLine(page, line, { x, y:y-line.ascent, size, color, width });
      y -= height;
    }
    if (card && after) { ensure(after); page.drawRectangle({x:32,y:y-after,width:531,height:after+.3,color:c.mint}); }
    y -= after;
  }
  newPage();
  for (const [label, value] of [
    ["Recorded Draft",report.totals.draftSeconds],["Submitted",report.totals.submittedSeconds],
    ["Pending",report.totals.pendingSeconds],["Needs Review",report.totals.needsReviewSeconds],
  ]) {
    ensure(24);
    fixed(label, {baseline:y-11,size:10,bold:true});
    fixed(seconds(value), {x:280,baseline:y-11,size:10,bold:true,color:c.green,width:279}); y-=24;
  }
  y -= 4;
  paragraph("Native verified total: " + seconds(report.totals.seconds), {size:10,bold:true});
  paragraph("ERP stored conversion: " + seconds(report.totals.erpStoredSeconds) +
    " | Rounding difference: " + seconds(report.totals.erpRoundingDifferenceSeconds), {size:8,color:c.muted});
  paragraph("Pending and Needs Review are separate; they are not added to verified native time.", {size:8,color:c.muted,after:10});
  const selected = Object.entries(report.filters).filter(([key,value]) =>
    !["scope","from","to"].includes(key) && value !== undefined && value !== null &&
    (!Array.isArray(value) || value.length));
  if (selected.length) {
    paragraph("Selected filters", {size:10,bold:true});
    for (const [key,value] of selected) paragraph(key + ": " + (Array.isArray(value) ? value.join(", ") : String(value)), {size:8});
    y -= 7;
  }
  if (report.exceptions?.length) {
    ensure(45);
    paragraph("Unvalidated manual requests: " + report.exceptions.length, {size:10,bold:true});
    paragraph("Reported duration is excluded from all accepted/native/pending totals.", {size:8,color:c.muted});
    for (const item of report.exceptions) {
      paragraph(item.erpUser + " | " + item.requestId, {size:8,bold:true});
      paragraph((item.reportedSeconds === null ? "Duration unverified" : "Reported " + seconds(item.reportedSeconds)) +
        " | " + item.errorCode, {size:8,color:c.muted,after:8});
    }
  }
  if (!report.entries.length) paragraph("No verified time matches these filters.", {size:10});
  for (const row of report.entries) {
    const rows = [
      [row.erpUser + " | " + row.company,9,true,c.ink],
      [row.projectId + " / " + row.taskId,9,true,c.ink],
      [row.application.code + " | " + row.application.name + " | " + row.application.category,10,false,c.ink],
      ["Draft " + seconds(row.draftSeconds) + " | Submitted " + seconds(row.submittedSeconds),8,false,c.ink],
      ["Pending " + seconds(row.pendingSeconds) + " | Needs Review " + seconds(row.needsReviewSeconds),8,false,c.ink],
      ["Native verified " + seconds(row.seconds) + " | ERP " + seconds(row.erpStoredSeconds),8,false,c.muted],
    ];
    const estimatedHeight = rows.reduce((sum,[value,size,bold]) =>
      sum + text.layout(value,{size,bold,width:515}).height + 3, 0) + 8;
    // Keep normal cards together. Oversized labels flow across pages without truncation.
    if (estimatedHeight < 628) ensure(estimatedHeight);
    for (const [value,size,bold,color] of rows) paragraph(value, {size,bold,color,x:40,width:515,card:true});
    y -= 10;
  }
  ensure(95);
  paragraph("Export evidence", {size:10,bold:true});
  paragraph("Report hash: " + report.reportHash, {size:7,color:c.muted});
  paragraph("Exact filters, rows, native IDs and totals are included in the attached report JSON.", {size:8,color:c.muted});
  paragraph("Timesheet submission and billing remain separate ERP actions.", {size:8,color:c.muted});
  const current = page;
  pages.forEach((target,index) => {
    page = target;
    target.drawRectangle({x:0,y:0,width:595.276,height:34,color:c.navy});
    fixed("ABiT Support Portal | Asia/Dubai | Page " + (index+1) + " / " + pages.length,
      {baseline:13,size:8,color:c.white});
  });
  page = current;
  await pdf.attach(Buffer.from(JSON.stringify(report, null, 2)), "support-time-report.json", {
    mimeType:"application/json", description:"Exact authorized filtered data represented by this PDF", creationDate:new Date(report.generatedAt),
  });
  return pdf.save({ useObjectStreams:false });
}
