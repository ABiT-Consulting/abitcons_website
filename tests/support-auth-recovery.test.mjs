import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("support login retains ERPNext password verification, not support flag bypass", () => {
  const source = read("../server/erp-support.js");
  assert.match(source, /response = await fetchErp\(baseUrl \+ "\/api\/method\/login"/);
  assert.match(source, /const mapped = await validateMappedUser\(erpUser, cookie\)/);
  assert.match(source, /checkbox does not set a password/);
});
test("password recovery URL uses configured ERPNext service, not a hardcoded password", () => {
  const source = read("../server/erp-support.js");
  assert.match(source, /recoveryUrl:\s*baseUrl \+ "\/login#forgot"/);
  assert.doesNotMatch(source, /password\s*:\s*["'](?:Administrator|admin123)["']/);
});
test("ERP recovery is available even without username entered", () => {
  const source = read("../server/index.js");
  const section = source.split("const handleSupportForgotPassword = async")[1].split("const serveStatic =")[0];
  assert.ok(section.indexOf("if (erpSupport.enabled)") < section.indexOf("if (!login)"));
  assert.match(section, /recoveryUrl: erpSupport.recoveryUrl/);
});
test("UI gives a safe external password reset link without storing new passwords", () => {
  const source = read("../src/main.js");
  assert.match(source, /document.createElement\("a"\)/);
  assert.match(source, /link.rel = "noopener noreferrer"/);
  assert.match(source, /target.protocol === "https:"/);
});

test("static Support login keeps credentials out of native GET fallback before JavaScript is ready", () => {
  const html = read("../index.html");
  const form = html.match(/<form\b[^>]*data-support-login-form[^>]*>[\s\S]*?<\/form>/)?.[0];
  assert.ok(form);
  assert.match(form, /method="post"/i);
  assert.match(form, /action="\/api\/signin"/);
  for (const name of ["login", "password"]) {
    const input = form.match(new RegExp('<input\\b[^>]*name="' + name + '"[^>]*>'))?.[0];
    assert.ok(input); assert.match(input, /\bdisabled\b/); assert.match(input, /data-support-login-control/);
  }
  const submit = form.match(/<button\b[^>]*type="submit"[^>]*>/)?.[0];
  assert.ok(submit); assert.match(submit, /\bdisabled\b/); assert.match(submit, /data-support-login-control/);
  assert.match(form, /<noscript><p[^>]*>Enable JavaScript to sign in securely\./);
  assert.doesNotMatch(form, /\bonsubmit=/);
});
