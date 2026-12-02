import test from "node:test";
import assert from "node:assert/strict";
import { isSupportPortalHost, isVerifiedLoopbackSupportHost, SUPPORT_DEV_META_NAME, SUPPORT_DEV_META_VALUE } from "../src/support-host.js";
const documentWith = value => ({ querySelector: selector => selector === 'meta[name="' + SUPPORT_DEV_META_NAME + '"]'
  ? { getAttribute: name => name === "content" ? value : null } : null });
test("W16 production Support hosts retain their existing presentation without DEV configuration", () => {
  for (const host of ["support.abit.ai", "support.abitcons.com", "SUPPORT.ABIT.AI"])
    assert.equal(isSupportPortalHost(host, null), true);
});
test("W16 localhost requires the explicit runtime marker and ordinary website hosts never inherit it", () => {
  for (const host of ["127.0.0.1", "localhost"]) {
    assert.equal(isSupportPortalHost(host, null), false);
    assert.equal(isSupportPortalHost(host, documentWith("unverified")), false);
    assert.equal(isSupportPortalHost(host, documentWith(SUPPORT_DEV_META_VALUE)), true);
  }
  for (const host of ["abit.ai", "www.abit.ai", "customer.example.test", "127.0.0.1.example.test", "::1"])
    assert.equal(isSupportPortalHost(host, documentWith(SUPPORT_DEV_META_VALUE)), false);
});

test("W16 DEV title identity is available only for the verified loopback entry",()=>{
  assert.equal(isVerifiedLoopbackSupportHost("127.0.0.1",documentWith(SUPPORT_DEV_META_VALUE)),true);
  for(const host of ["support.abit.ai","abit.ai","customer.example.test"])
    assert.equal(isVerifiedLoopbackSupportHost(host,documentWith(SUPPORT_DEV_META_VALUE)),false);
  assert.equal(isVerifiedLoopbackSupportHost("localhost",null),false);
});
