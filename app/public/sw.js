/**
 * Keeps the site in the browser, only for a visitor who turned the private connection on. After the first visit the page opens
 * from this copy, so the company that hosts the site does not see each visit. A new version has another VERSION, written by
 * build.mjs: the browser asks for this file at most once a day, then takes the new files together.
 */
const VERSION = "dev", FILES = [];
const NAME = `filigrane-${VERSION}`, here = (path) => new URL(path, self.registration.scope).href;

self.addEventListener("install", (e) => e.waitUntil((async () => {
  const cache = await caches.open(NAME);
  for (const path of FILES) if (!(await cache.match(here(path)))) await cache.add(new Request(here(path), { cache: "no-cache" }));
  await self.skipWaiting();
})()));
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  // The version before stays, for a page that is still open and asks for one of its files later.
  for (const name of (await caches.keys()).filter((n) => n !== NAME).slice(0, -1)) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // The rest is not for this copy: the page has its own rules for it, and this file adds no way out.
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  const wanted = e.request.mode === "navigate" ? here("./") : e.request;
  e.respondWith(caches.open(NAME).then(async (cache) => (await cache.match(wanted, { ignoreSearch: true })) ?? (await caches.match(wanted, { ignoreSearch: true })) ?? fetch(e.request)));
});
