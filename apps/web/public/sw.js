/* OmniCore service worker: offline app shell, Web Push display, update prompt.
   API calls are never cached — your data always comes from your server. */
const CACHE = "omnicore-shell-v0.8.29";
const ICON = "/icon-192.png?v=0.8.25";
const BADGE = "/badge-96.png?v=0.8.25";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", "/manifest.webmanifest", "/icon.svg", ICON, "/favicon-32.png?v=0.8.25", BADGE])).catch(() => undefined));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.pathname.startsWith("/api/") || url.origin !== self.location.origin) return;
  // Pages: network first (fresh code wins), cache fallback when offline.
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put("/", copy));
      return r;
    }).catch(() => caches.match("/")));
    return;
  }
  // Static assets: cache first, then network (hashed names make this safe).
  event.respondWith(caches.match(event.request).then((hit) => hit ?? fetch(event.request).then((r) => {
    const copy = r.clone();
    caches.open(CACHE).then((c) => c.put(event.request, copy));
    return r;
  })));
});

self.addEventListener("push", (event) => {
  let data = { title: "OmniCore", body: "Something needs your attention.", url: "/notifications" };
  try { data = { ...data, ...event.data.json() }; } catch { /* plain-text push */ }
  // Persistent: stays until dismissed (requireInteraction), same-task nags
  // replace + re-alert instead of stacking silently (tag + renotify).
  // PNG icon/badge, never SVG: Edge/Windows rejects SVG toast icons and
  // falls back to the cached site favicon (stale logo). Version query
  // busts that cache.
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body, icon: ICON, badge: BADGE, tag: data.tag || "omnicore", renotify: true,
    requireInteraction: true, timestamp: Date.now(), data: { url: data.url },
    // Silent prayers notify without sound/vibration; renotify must be off then.
    ...(data.silent ? { silent: true, renotify: false } : {}),
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    const open = clients.find((c) => "focus" in c);
    if (open) { open.navigate(url); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});

self.addEventListener("pushsubscriptionchange", (event) => {
  // Browser rotated/expired the subscription: re-subscribe with the same key
  // and tell open pages to re-save it server-side (they hold the auth).
  const options = event.oldSubscription?.options;
  event.waitUntil((async () => {
    try { if (options) await self.registration.pushManager.subscribe(options); } catch { /* page sync retries */ }
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    clients.forEach((c) => c.postMessage("omnicore-push-changed"));
  })());
});
