/*
 * Gaurav Classes service worker. It exists to make the app installable and to show a friendly page when the phone is
 * offline. It deliberately caches NOTHING else: no pages, no API responses, no files and no signed links, because every
 * page here is personal (marks, fees, attendance) and every file link expires after 10 minutes. Anything that is not a
 * top-level page navigation is not touched and goes straight to the network.
 */
const CACHE = "gc-shell-v1";
const SHELL = ["/offline.html", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || req.mode !== "navigate") return;
  // Network first. The page itself is never stored; only when the network fails do we answer with the offline page.
  event.respondWith(fetch(req).catch(() => caches.match("/offline.html")));
});
