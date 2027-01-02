// Offline: the app's own files are kept on the phone; your data lives in the phone's storage.
// Bump VERSION when the files change so phones pick up the new version.
const VERSION = "tt-phone-13";
const FILES = ["./", "index.html", "app.css", "app.js", "scan.js", "sales.js", "txn.js", "parser.js", "email.js", "receipt-read.js", "sync-core.js", "ar-sync.js", "shopping.js", "fb-core.js", "live.js", "costco-sign.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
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

// ⚡ Live alerts from Targitrage on your computer (web push; only this phone can read them)
self.addEventListener("push", (e) => {
  let m = {};
  try {
    m = e.data ? e.data.json() : {};
  } catch {
    m = { title: "Targitrage", body: e.data ? e.data.text() : "" };
  }
  e.waitUntil(
    self.registration.showNotification(m.title || "Targitrage", {
      body: m.body || "",
      tag: m.tag || "tt",
      renotify: true,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      data: { view: m.view || "live", url: m.url || "" },
    }),
  );
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const want = new URL("./?v=" + (e.notification.data?.view || "live"), self.registration.scope).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list)
        if (c.url.startsWith(self.registration.scope)) {
          c.focus();
          return c.navigate ? c.navigate(want) : null;
        }
      return self.clients.openWindow(want);
    }),
  );
});
