/* TradeAPP PWA. Same-origin public assets and an offline HTML shell only.
 * The gateway also serves the API. Never intercept it, including navigations.
 * Change VERSION when the stored format or eligibility changes. */
const VERSION = "v3";
const SHELL = `tradeapp-shell-${VERSION}`;
const STATIC = `tradeapp-static-${VERSION}`;
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png"];
const STATIC_LIMIT = 150;
const NAV_TIMEOUT_MS = 4000;

function strategyFor(url, method, mode, origin) {
  if (method !== "GET" || url.origin !== origin || /^\/api(?:\/|$)/i.test(url.pathname)) return "network";
  if (mode === "navigate") return "page";
  if (url.search || /\.mp4$/i.test(url.pathname)) return "network";
  if (/^\/_expo\/static\/.+-[a-f0-9]{32}\.(?:js|css)$/i.test(url.pathname) ||
      /^\/assets\/.+\.[a-f0-9]{32}\.(?:ttf|otf|woff2?|png|jpe?g|webp|avif|gif|svg)$/i.test(url.pathname)) {
    return "immutable";
  }
  if (/^\/(assets|icons)\//.test(url.pathname) || url.pathname === "/favicon.ico" || /^\/(manifest|helpdesk)\.webmanifest$/.test(url.pathname)) {
    return "refresh";
  }
  return "network";
}

/** The help desk's page carries its own app's name and icon (#1554): kept apart from TradeApp's. */
const atDesk = (url) => /^\/helpdesk\/?$/.test(new URL(url).pathname);
const shellKey = (request) => atDesk(request.url) ? "/helpdesk" : "/";

function storable(res) {
  return res && res.status === 200 && res.type === "basic" && !res.redirected &&
    !/(?:private|no-store)/i.test(res.headers.get("Cache-Control") || "");
}

async function lookup(name, key) {
  try { return await (await caches.open(name)).match(key); }
  catch { return undefined; }  // storage may be disabled
}

// Register while the fetch is still pending. Copy the stream before the browser consumes it.
// Neither a slow write nor quota exhaustion should delay or replace a successful network response.
function download(request, event, shell) {
  const network = fetch(request);
  event.waitUntil(network.then(async (res) => {
    if (!storable(res)) return;
    const type = res.headers.get("Content-Type") || "";
    if (shell ? !/^text\/html(?:;|$)/i.test(type) : /^text\/html/i.test(type)) return;
    const copy = res.clone();
    const cache = await caches.open(shell ? SHELL : STATIC);
    await cache.put(shell ? shellKey(request) : request, copy);
    if (!shell) {
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - STATIC_LIMIT)).map((k) => cache.delete(k)));
    }
  }).catch(() => undefined));
  return network;
}

async function page(request, event) {
  const network = download(request, event, true);
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, NAV_TIMEOUT_MS, null); });
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
  } catch { /* offline: fall through to the cached shell */ }
  finally { clearTimeout(timer); }
  const shell = (await lookup(SHELL, shellKey(request))) || (await lookup(SHELL, "/"));
  if (shell) return shell;
  try { return await network; } catch { return (await lookup(SHELL, OFFLINE_URL)) || Response.error(); }
}

async function asset(request, event, refresh) {
  const hit = await lookup(STATIC, request);
  if (!hit) return download(request, event, false);
  if (refresh) download(request, event, false);
  return hit;
}

/* Web push (#178). The payload is the server's generic message and an event id, never the update itself: the app
 * fetches the details for the signed-in recipient only. Anything else in a payload is ignored. */
const PUSH_FALLBACK = { title: "TradeApp", body: "You have a new update. Open TradeApp to see it." };

function pushNotice(data) {
  const d = data && typeof data === "object" ? data : {};
  const id = typeof d.event_id === "string" && /^[\w-]{1,64}$/.test(d.event_id) ? d.event_id : "";
  const desk = d.app === "helpdesk";  // for the help desk's own app (#1562)
  return {
    title: typeof d.title === "string" && d.title ? d.title.slice(0, 80) : PUSH_FALLBACK.title,
    options: {
      body: typeof d.body === "string" && d.body ? d.body.slice(0, 200) : PUSH_FALLBACK.body,
      icon: desk ? "/icons/helpdesk/icon-192.png" : "/icons/icon-192.png", badge: "/icons/badge-96.png",
      tag: id || "tradeapp", data: { event_id: id, desk },
    },
  };
}

async function openFromNotification(notification) {
  notification.close();
  const { event_id: id = "", desk = false } = notification.data || {};
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = windows.find((w) => new URL(w.url).origin === self.location.origin && atDesk(w.url) === desk);
  if (open) {  // that app is open: bring it forward and let it show the update
    await open.focus();
    if (id) open.postMessage({ type: "tradeapp-push-open", event_id: id });
    return;
  }
  await self.clients.openWindow((desk ? "/helpdesk" : "/") + (id ? `?push_event=${encodeURIComponent(id)}` : ""));
}

if (typeof self !== "undefined" && typeof self.addEventListener === "function" && typeof caches !== "undefined") {
  self.addEventListener("push", (event) => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; } catch { /* not JSON: show the generic message */ }
    const { title, options } = pushNotice(data);
    // An open app reads its alert count again (#449); the message carries nothing from the push.
    const tell = self.clients.matchAll({ type: "window", includeUncontrolled: true })
      .then((ws) => ws.forEach((w) => w.postMessage({ type: "tradeapp-push" })));
    event.waitUntil(Promise.all([self.registration.showNotification(title, options), tell]));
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
    if (event.request.headers.has("Authorization") || event.request.headers.has("Range")) return;
    if (how === "page") event.respondWith(page(event.request, event));
    else if (how === "immutable" || how === "refresh") event.respondWith(asset(event.request, event, how === "refresh"));
    // "network": not intercepted at all; the browser handles it as if there were no service worker.
  });
}

if (typeof module === "object" && module.exports) module.exports = { strategyFor, storable, pushNotice, openFromNotification };  // unit tests
