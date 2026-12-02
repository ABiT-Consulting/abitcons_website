import test from "node:test";
import assert from "node:assert/strict";
import { formatNativeDateTime, parseNativeDateTime } from "../server/support-native-time.js";
test("native datetime parsing uses installed America/Adak independently of Dubai report dates", () => {
  const utc = Date.UTC(2026, 11, 2, 5, 0, 0);
  assert.equal(formatNativeDateTime(utc, "America/Adak"), "2026-12-01 19:00:00");
  assert.equal(parseNativeDateTime("2026-12-01 19:00:00", "America/Adak"), utc);
  assert.equal(formatNativeDateTime(utc, "Asia/Dubai"), "2026-12-02 09:00:00");
  assert.equal(parseNativeDateTime("2026-12-02 09:00:00.000000", "Asia/Dubai"), utc);
});
test("native ambiguous DST fold requires independent UTC proof", () => {
  assert.throws(() => parseNativeDateTime("2026-11-01 01:30:00", "America/Adak"), { code: "NATIVE_DATETIME_AMBIGUOUS" });
  const first = Date.UTC(2026, 10, 1, 10, 30), second = Date.UTC(2026, 10, 1, 11, 30);
  assert.equal(parseNativeDateTime("2026-11-01 01:30:00", "America/Adak", { expectedUtcMs: first }), first);
  assert.equal(parseNativeDateTime("2026-11-01 01:30:00", "America/Adak", { expectedUtcMs: second }), second);
});
test("native nonexistent DST times, invalid dates and precision are rejected", () => {
  assert.throws(() => parseNativeDateTime("2026-03-08 02:30:00", "America/Adak"), { code: "NATIVE_DATETIME_NONEXISTENT" });
  for (const value of ["2026-02-30 10:00:00", "2026-12-02", "2026-12-02 24:00:00", "2026-12-02 12:60:00"]) {
    assert.throws(() => parseNativeDateTime(value, "Asia/Dubai"), { status: 422 });
  }
  assert.throws(() => parseNativeDateTime("2026-12-02 09:00:00.000123", "Asia/Dubai"), { code: "NATIVE_DATETIME_PRECISION" });
});
test("native UTC proof cannot override mismatching actual datetime fields", () => {
  assert.throws(() => parseNativeDateTime("2026-12-02 09:00:00", "Asia/Dubai", {
    expectedUtcMs: Date.UTC(2026,11,2,6) }), { code: "NATIVE_UTC_PROOF_MISMATCH" });
  assert.throws(() => parseNativeDateTime("2026-12-02 09:00:00", "Not/ATimezone"), { status: 503 });
});
