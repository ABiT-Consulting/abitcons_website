import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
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


const sourceRoot = fileURLToPath(new URL("../", import.meta.url));
const publicRoot = join(sourceRoot, "public");
const captchaPages = ["about-us", "blogs", "hire-a-team", "iotinternet-of-things",
  "mobile-app-development-services", "odoo-erp", "sap-business-one-erp", "web-development-services"];
function captchaFixture(script, readyState = "loading") {
  const documentEvents = new Map(), windowEvents = new Map(), rendered = [], reset = [], legacy = [];
  const widgets = ["first", "second"].map(id => ({ id, getAttribute: name => name === "data-sitekey" ? "synthetic-site-key" : null }));
  const document = { readyState, querySelectorAll: selector => { assert.equal(selector, ".cf7sr-g-recaptcha"); return widgets; },
    addEventListener: (event, fn) => documentEvents.set(event, fn) };
  const window = { addEventListener: (event, fn) => windowEvents.set(event, fn) };
  runInNewContext(script, { window, document, Map });
  return { window, document, rendered, reset, legacy,
    installGoogle() { window.grecaptcha = { render: (widget, options) => {
      assert.equal(options.sitekey, "synthetic-site-key"); rendered.push(widget.id); return rendered.length - 1;
    }, reset: id => reset.push(id) }; },
    ready() { document.readyState = "interactive"; documentEvents.get("DOMContentLoaded")?.(); },
    event(name) { const event = { type: name }; documentEvents.get(name)?.(event); return event; },
    lateJQuery() { window.jQuery = target => { assert.equal(target, document); return { on: (events, selector, fn) => legacy.push({ events, selector, fn }) }; };
      windowEvents.get("rocket-allScriptsLoaded")?.(); }
  };
}
test("S02 every legacy inquiry widget initializes once for either Google/DOM ordering and retains form resets", async t => {
  for (const slug of captchaPages) await t.test(slug, () => {
    const html = readFileSync(join(publicRoot, slug, "index.html"), "utf8");
    const match = /<script data-support-captcha-bootstrap>([\s\S]*?)<\/script>/.exec(html);
    assert.ok(match, "Callback must execute before the provider loads");
    const provider = /<script data-support-captcha-provider\b[^>]*>/.exec(html);
    assert.ok(provider); assert.ok(match.index < provider.index);
    assert.doesNotMatch(provider[0], /rocketlazyloadscript/);
    assert.match(provider[0], /onload=cf7srLoadCallback&amp;render=explicit/);
    const early = captchaFixture(match[1]); assert.equal(typeof early.window.cf7srLoadCallback, "function");
    early.installGoogle(); early.window.cf7srLoadCallback(); early.window.cf7srLoadCallback();
    assert.deepEqual(early.rendered, []); early.ready(); early.window.cf7srLoadCallback();
    assert.deepEqual(early.rendered, ["first", "second"]);
    const nativeInvalid = early.event("wpcf7invalid"); early.event("wpcf7mailsent"); assert.deepEqual(early.reset, [0, 1, 0, 1]);
    early.lateJQuery(); early.lateJQuery(); assert.equal(early.legacy.length, 1);
    assert.equal(early.legacy[0].events, "wpcf7invalid wpcf7mailsent invalid.wpcf7 mailsent.wpcf7"); assert.equal(early.legacy[0].selector, ".wpcf7");
    early.legacy[0].fn({ originalEvent: nativeInvalid }); assert.deepEqual(early.reset, [0, 1, 0, 1], "Bubbled native and jQuery wrappers reset a widget once");
    early.legacy[0].fn({ type: "invalid" }); assert.deepEqual(early.reset, [0, 1, 0, 1, 0, 1]); assert.equal(early.rendered.length, 2);
    const late = captchaFixture(match[1], "complete"); assert.deepEqual(late.rendered, []);
    late.installGoogle(); late.window.cf7srLoadCallback(); late.window.cf7srLoadCallback();
    assert.deepEqual(late.rendered, ["first", "second"]);
  });
});

test("FE12 Support starts no hidden photo request, preloader, rotation timer or carousel listener while marketing keeps its carousel", () => {
  const html = readFileSync(join(sourceRoot, "index.html"), "utf8");
  const heroImage = /<img\b[^>]*\bdata-photo-image\b[^>]*>/s.exec(html)?.[0];
  assert.ok(heroImage); assert.doesNotMatch(heroImage, /\b(?:src|srcset)=/);
  const main = readFileSync(join(sourceRoot, "src/main.js"), "utf8");
  const block = main.slice(main.indexOf('const heroPhotoShowcase ='), main.indexOf('const contactForm ='));
  for (const isDedicatedSupportHost of [true, false]) {
    const requests = [], timers = [], listeners = [], image = { classList: { add() {}, remove() {} } }, title = {};
    const showcase = { querySelector: selector => selector === "[data-photo-image]" ? image : title,
      addEventListener: name => listeners.push(name) };
    class SyntheticImage { set src(value) { requests.push(value); } }
    const window = { Image: SyntheticImage, clearTimeout() {}, setTimeout: (_fn, ms) => { timers.push(ms); return 1; }, requestAnimationFrame() {} };
    runInNewContext(block, { isDedicatedSupportHost, document: { querySelector: () => showcase },
      window, Image: SyntheticImage, HTMLImageElement: Object, Math });
    if (isDedicatedSupportHost) { assert.deepEqual(requests, []); assert.deepEqual(timers, []); assert.deepEqual(listeners, []); }
    else { assert.equal(requests.length, 1); assert.match(requests[0], /^https:\/\/(?:images\.unsplash\.com|www\.nasa\.gov)\//);
      assert.deepEqual(timers, [60000]); assert.deepEqual(listeners, ["click", "keydown"]); }
  }
});

const htmlFiles = root => readdirSync(root, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
  ? htmlFiles(join(root, entry.name)) : entry.name.endsWith(".html") ? [join(root, entry.name)] : []);
test("S03/S04 public navigation retains existing content without advertising missing articles, archives, login or retired exports", () => {
  let checked = 0;
  for (const path of htmlFiles(publicRoot)) {
    const html = readFileSync(path, "utf8"); if (!/<html\b/i.test(html)) continue; checked++;
    for (const match of html.matchAll(/\bhref=["']([^"']+)["']/g)) {
      const value = new URL(match[1], "https://support.abit.ai/" + path.slice(publicRoot.length + 1).replaceAll("\\", "/"));
      if (value.origin !== "https://support.abit.ai") continue;
      assert.ok(!["/what-do-web-development-services-include/index.html", "/sap-business-one/index.html",
        "/author/abit/index.html", "/category/uncategorized/index.html", "/Account/Login/index.html"].includes(value.pathname), path + ": " + value.pathname);
    }
    assert.doesNotMatch(html, /<link\b[^>]*rel=["'](?:https:\/\/api\.w\.org\/|EditURI)["']/i);
    assert.doesNotMatch(html, /<link\b[^>]*type=["']application\/json["'][^>]*href=["'][^"']*wp-json\//i);
  }
  assert.ok(checked >= 38);
  const blog = readFileSync(join(publicRoot, "blogs/index.html"), "utf8");
  assert.equal((blog.match(/class="blog-grid-layout col-md-6 col-lg-6"/g) || []).length, 8);
  assert.match(blog, /href="\.\.\/integration-of-shopify-sap-business-one\/index\.html"/);
  const demo = readFileSync(join(publicRoot, "sbo-desk/index.html"), "utf8");
  assert.equal((demo.match(/>Request a demo<\/span>/g) || []).length, 2);
  const demoButtons = [...demo.matchAll(/<a class="elementor-button[^"<>]*" href="\/schedule-meeting\/">([\s\S]*?)<\/a>/g)];
  assert.equal(demoButtons.length, 2); assert.ok(demoButtons.every(match => match[1].includes("Request a demo")));
  assert.ok(readFileSync(join(publicRoot, "schedule-meeting/index.html"), "utf8").includes("calendly.com"));
});
