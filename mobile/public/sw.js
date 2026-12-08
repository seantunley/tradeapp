/* TradeAPP service worker (PWA). Its job: open fast, open offline, never hold anyone's data.
 *
 * - Only same-origin GETs are handled. The API is another origin, so every request carrying a session, every
 *   upload and every Turnstile or font request goes straight to the network: nothing personal is ever cached.
 * - Pages (navigations): network first, so a new release shows at once; the cached app shell only when the
 *   network fails or takes longer than NAV_TIMEOUT_MS, then the offline page. The shell holds no user data.
 * - /_expo/static/: hashed file names never change content, so cache first (capped at STATIC_LIMIT entries).
 * - Icons, images, manifest: the cached copy at once, refreshed in the background.
 * - Push (#178): shows the generic notification; a tap opens or focuses the app with the event id.
 * Change VERSION when this file's behaviour changes: the old caches are deleted on activation. */
const VERSION = "v2"; // v2: the green brand icons (8 Dec 2026)
const SHELL = `tradeapp-shell-${VERSION}`;
const STATIC = `tradeapp-static-${VERSION}`;
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png"];
const STATIC_LIMIT = 150;
const NAV_TIMEOUT_MS = 4000;

function strategyFor(url, method, mode, origin) {
  if (method !== "GET" || url.origin !== origin || url.pathname.startsWith("/api/")) return "network";
  if (mode === "navigate") return "page";
  if (url.pathname.startsWith("/_expo/static/")) return "immutable";
  if (/^\/(assets|icons)\//.test(url.pathname) || url.pathname === "/favicon.ico" || url.pathname === "/manifest.webmanifest") {
    return "refresh";
  }
  return "network";
}

function storable(res) {  // a complete, same-origin, cacheable answer only
  return res && res.ok && res.type === "basic" && !/no-store/i.test(res.headers.get("Cache-Control") || "");
}

async function trim(cacheName, limit) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - limit)).map((k) => cache.delete(k)));
}

async function page(request) {
  const cache = await caches.open(SHELL);
  const network = fetch(request).then(async (res) => {
    if (storable(res)) await cache.put("/", res.clone());
    return res;
  });
  network.catch(() => undefined);  // a late failure after the timeout is not an error: the shell was shown
  const timeout = new Promise((resolve) => setTimeout(resolve, NAV_TIMEOUT_MS, null));
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
  } catch { /* offline: fall through to the cached shell */ }
  const shell = await cache.match("/");
  if (shell) return shell;
  try { return await network; } catch { return (await cache.match(OFFLINE_URL)) || Response.error(); }
}

async function immutable(request) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (storable(res)) {
    await cache.put(request, res.clone());
    trim(STATIC, STATIC_LIMIT);
  }
  return res;
}

async function refresh(request, event) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(request);
  const network = fetch(request).then((res) => {
    if (storable(res)) cache.put(request, res.clone());
    return res;
  });
  if (hit) {
    event.waitUntil(network.catch(() => undefined));
    return hit;
  }
  return network;
}

/* Web push (#178). The payload is the server's generic message and an event id, never the update itself: the app
 * fetches the details for the signed-in recipient only. Anything else in a payload is ignored. */
const PUSH_FALLBACK = { title: "TradeAPP", body: "You have a new update. Open TradeAPP to see it." };

function pushNotice(data) {
  const d = data && typeof data === "object" ? data : {};
  const id = typeof d.event_id === "string" && /^[\w-]{1,64}$/.test(d.event_id) ? d.event_id : "";
  return {
    title: typeof d.title === "string" && d.title ? d.title.slice(0, 80) : PUSH_FALLBACK.title,
    options: {
      body: typeof d.body === "string" && d.body ? d.body.slice(0, 200) : PUSH_FALLBACK.body,
      icon: "/icons/icon-192.png", badge: "/icons/badge-96.png", tag: id || "tradeapp", data: { event_id: id },
    },
  };
}

async function openFromNotification(notification) {
  notification.close();
  const id = (notification.data && notification.data.event_id) || "";
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
  if (open) {  // the app is open: bring it forward and let it show the update
    await open.focus();
    if (id) open.postMessage({ type: "tradeapp-push-open", event_id: id });
    return;
  }
  await self.clients.openWindow(id ? `/?push_event=${encodeURIComponent(id)}` : "/");
}

if (typeof self !== "undefined" && typeof self.addEventListener === "function" && typeof caches !== "undefined") {
  self.addEventListener("push", (event) => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; } catch { /* not JSON: show the generic message */ }
    const { title, options } = pushNotice(data);
    event.waitUntil(self.registration.showNotification(title, options));
  });
  self.addEventListener("notificationclick", (event) => event.waitUntil(openFromNotification(event.notification)));
  self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("tradeapp-") && k !== SHELL && k !== STATIC)
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
  });
  self.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    const how = strategyFor(url, event.request.method, event.request.mode, self.location.origin);
    if (how === "page") event.respondWith(page(event.request));
    else if (how === "immutable") event.respondWith(immutable(event.request));
    else if (how === "refresh") event.respondWith(refresh(event.request, event));
    // "network": not intercepted at all; the browser handles it as if there were no service worker.
  });
}

if (typeof module === "object" && module.exports) module.exports = { strategyFor, storable, pushNotice };  // unit tests
