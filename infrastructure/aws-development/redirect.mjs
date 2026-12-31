// Recovery version of the former dealer gateway. No calls to Railway and no credential forwarding.
const origin = "https://dev.tradeapp.co.za";
const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};
const retire = `self.addEventListener("install", e => e.waitUntil(self.skipWaiting()));
self.addEventListener("activate", e => e.waitUntil((async () => {
  await self.clients.claim();
  const pages = await self.clients.matchAll({ type: "window" });
  await self.registration.unregister();
  await Promise.allSettled(pages.map(p => p.navigate(p.url)));
})()));`;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || !["GET", "HEAD"].includes(request.method)) {
      return Response.json({ error: "Site moved. Reopen TradeApp and sign in.", url: origin + "/login" },
        { status: 409, headers });
    }
    if (url.pathname === "/sw.js") {
      return new Response(request.method === "HEAD" ? null : retire,
        { headers: { ...headers, "Content-Type": "application/javascript", "Service-Worker-Allowed": "/" } });
    }
    const target = new URL(origin);
    target.pathname = url.pathname.replace(/^\/+/, "/");
    if (url.pathname === "/" && url.searchParams.get("source") === "pwa") target.pathname = "/login";
    else target.search = url.search;
    return new Response(null, { status: 302, headers: { ...headers, Location: target.href } });
  },
};
