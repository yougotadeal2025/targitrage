// Offline: the app's own files are kept on the phone; your data lives in the phone's storage.
// Bump VERSION when the files change so phones pick up the new version.
const VERSION = "profit-phone-11";
const FILES = ["./", "index.html", "app.css", "app.js", "scan.js", "sales.js", "txn.js", "parser.js", "email.js", "receipt-read.js", "veeqo-lines.js", "sync-core.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("profit-") && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return; // Google, Drive, scanner downloads: straight to the network
  // app files: network first, skipping the browser's own 10-minute cache (so updates show up at once),
  // the saved copy when offline
  e.respondWith(
    fetch(e.request, { cache: "no-cache" })
      .then((r) => {
        const copy = r.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy));
        return r;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("index.html"))),
  );
});

