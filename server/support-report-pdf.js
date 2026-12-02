import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
// Existing locally hosted DevPulse pdf-lib bundle, pinned unchanged.
const { PDFDocument, StandardFonts, rgb } = require("./vendor/devpulse/pdf-lib.cjs");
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
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const c = { navy: rgb(.047,.129,.110), green: rgb(0,.588,.373), mint: rgb(.898,.969,.929),
    ink: rgb(.082,.165,.141), muted: rgb(.322,.404,.365), line: rgb(.835,.898,.855), white: rgb(1,1,1) };
  const pages = []; let page, y;
  const safeText = value => {
    const text = String(value ?? "");
    try { regular.encodeText(text); return text; }
    catch { throw failure("This report needs an approved PDF font for its extended-character labels. UTF-8 CSV remains available."); }
  };
  const draw = (value, x, size = 9, font = regular, color = c.ink, width = 520) => {
    const original = safeText(value); let text = original;
    while (text.length && font.widthOfTextAtSize(text, size) > width) text = text.slice(0,-1);
    if (text !== original) {
      while (text.length && font.widthOfTextAtSize(text + "...", size) > width) text = text.slice(0,-1);
      text += "...";
    }
    page.drawText(text, { x, y, size, font, color });
  };
  const newPage = () => {
    page = pdf.addPage([595.276,841.89]); pages.push(page);
    page.drawRectangle({ x:0,y:755,width:595.276,height:86,color:c.navy });
    page.drawRectangle({ x:0,y:836,width:595.276,height:6,color:c.green });
    y = 802; draw("ABiT SUPPORT PORTAL",36,17,bold,c.white);
    y = 780; draw(report.reportScope === "TEAM" ? "Authorized team time report" : "My time report",36,10,regular,c.white);
    y = 735; draw(report.filters.from + " to " + report.filters.to + " | Asia/Dubai",36,10,bold);
    y -= 18; draw("Native ERP timezone: " + report.nativeTimeZone,36,9,regular,c.muted);
    y -= 22;
  };
  const ensure = height => { if (y - height < 62) newPage(); };
  newPage();
  for (const [label, value] of [
    ["Recorded Draft",report.totals.draftSeconds],["Submitted",report.totals.submittedSeconds],
    ["Pending",report.totals.pendingSeconds],["Needs Review",report.totals.needsReviewSeconds],
  ]) {
    ensure(23); draw(label,36,10,bold); draw(seconds(value),280,10,bold,c.green); y-=23;
  }
  y -= 5; draw("Native verified total: " + seconds(report.totals.seconds),36,10,bold); y-=18;
  draw("ERP stored conversion: " + seconds(report.totals.erpStoredSeconds) +
    " | Rounding difference: " + seconds(report.totals.erpRoundingDifferenceSeconds),36,8,regular,c.muted); y-=24;
  draw("Pending and Needs Review are separate; they are not added to verified native time.",36,8,regular,c.muted); y-=22;
  if (report.exceptions?.length) {
    ensure(45); draw("Unvalidated manual requests: " + report.exceptions.length,36,10,bold); y-=18;
    draw("Reported duration is excluded from all accepted/native/pending totals.",36,8,regular,c.muted); y-=20;
    for (const item of report.exceptions) {
      ensure(45); draw(item.erpUser + " | " + item.requestId,36,8,bold); y-=15;
      draw((item.reportedSeconds === null ? "Duration unverified" : "Reported " + seconds(item.reportedSeconds)) +
        " | " + item.errorCode,36,8,regular,c.muted); y-=22;
    }
  }
  if (!report.entries.length) { draw("No verified time matches these filters.",36,10); y-=25; }
  for (const row of report.entries) {
    ensure(103);
    page.drawRectangle({ x:32,y:y-92,width:531,height:100,color:c.mint,borderColor:c.line,borderWidth:.5 });
    draw(row.erpUser + " | " + row.company,40,9,bold); y-=17;
    draw(row.projectId + " / " + row.taskId,40,9,bold); y-=17;
    draw(row.application.code + " | " + row.application.name + " | " + row.application.category,40,9); y-=17;
    draw("Draft " + seconds(row.draftSeconds) + " | Submitted " + seconds(row.submittedSeconds),40,8); y-=15;
    draw("Pending " + seconds(row.pendingSeconds) + " | Needs Review " + seconds(row.needsReviewSeconds),40,8); y-=15;
    draw("Native verified " + seconds(row.seconds) + " | ERP " + seconds(row.erpStoredSeconds),40,8,regular,c.muted); y-=24;
  }
  ensure(82);
  draw("Export evidence",36,10,bold); y-=16;
  draw("Report hash: " + report.reportHash,36,7,regular,c.muted); y-=15;
  draw("Exact filters, rows, native IDs and totals are included in the attached report JSON.",36,8,regular,c.muted); y-=15;
  draw("Timesheet submission and billing remain separate ERP actions.",36,8,regular,c.muted);
  pages.forEach((target,index) => {
    target.drawRectangle({x:0,y:0,width:595.276,height:34,color:c.navy});
    target.drawText("ABiT Support Portal | Asia/Dubai | Page " + (index+1) + " / " + pages.length,
      {x:36,y:13,size:8,font:regular,color:c.white});
  });
  await pdf.attach(Buffer.from(JSON.stringify(report, null, 2)), "support-time-report.json", {
    mimeType:"application/json", description:"Exact authorized filtered data represented by this PDF", creationDate:new Date(report.generatedAt),
  });
  return pdf.save({ useObjectStreams:false });
}
