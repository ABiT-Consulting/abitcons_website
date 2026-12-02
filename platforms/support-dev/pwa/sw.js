"use strict";
// Static asset reuse only: no navigation, credentials, authenticated API or mutation caching.
const CACHE = "abit-support-portal-dev-static-v1";
const ASSETS = new Map([
  ["/support-dev/icon-192.png", "ab653e2278677d5895ea329257e2c59deee6a49efb598eee2eb3bf9fc795736c"],
  ["/support-dev/icon-512.png", "c5b603df933c1731e26c5b8bb5d13c21830706ccee3f648a42b6caa3bfdc00b5"],
]);
self.addEventListener("install", event => { event.waitUntil(self.skipWaiting()); });
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(names => Promise.all(names
    .filter(name => name.startsWith("abit-support-portal-dev-static-") && name !== CACHE)
    .map(name => caches.delete(name)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || request.mode === "navigate") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search || !ASSETS.has(url.pathname)) return;
  event.respondWith(fetch(request).then(async response => {
    if (response.status === 200 && !response.redirected && response.url === request.url &&
        !/private|no-store/i.test(response.headers.get("cache-control") || "")) {
      const bytes = await response.clone().arrayBuffer();
      const hash = Array.from(new Uint8Array(await self.crypto.subtle.digest("SHA-256", bytes)))
        .map(value => value.toString(16).padStart(2, "0")).join("");
      if (hash === ASSETS.get(url.pathname)) await (await caches.open(CACHE)).put(request, response.clone());
    }
    return response;
  }).catch(async () => {
    const cached = await (await caches.open(CACHE)).match(request);
    if (cached) return cached;
    return Response.error();
  }));
});
