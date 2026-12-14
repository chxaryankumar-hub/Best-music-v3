const CACHE_NAME = "chx-music-v3";
const ASSETS = ["./", "./index.html", "./app.js", "./manifest.json", "./logo.png"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(clients.claim());
});

self.addEventListener("fetch", (e) => {
  if (e.request.url.startsWith(self.location.origin)) {
    e.respondWith(caches.match(e.request).then((res) => res || fetch(e.request)));
  }
});
