import test from "node:test";
import assert from "node:assert/strict";
import {supportActivityDateMetadata} from "../server/support-activity-time.js";
import {supportStaffActivityLabel} from "../src/support-activity-ui.js";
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
