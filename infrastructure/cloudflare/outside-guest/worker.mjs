// The buyer's purchase-confirmation address (#991): its own origin, serving only the guest page, its two fonts and
// its five POST steps. Nothing else of the API is reachable here, and nothing is cached. Steps:
// docs/modules/outside-sales.md, "Activation and rollback".
export const BACKEND = "https://tradeapp-api-development.up.railway.app";
const PAGE = /^\/api\/outside-guest\/(?:fonts\/(?:antonio|schibsted-grotesk)-latin\.woff2)?$/;
const STEP = /^\/api\/outside-guest\/(?:exchange|sms|verify|answer|stop)$/;
// Origin goes through unchanged: the API accepts a step only from the configured confirmation origin.
const KEEP = ["accept", "accept-language", "content-type", "origin", "user-agent"];
const COOKIE = "__Host-outside";

const plain = (status, text) => new Response(text, {
  status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
});

// A visitor on IPv6 holds a whole /64 network, so a limit on the full address is no limit (#1459). Count the network,
// as the API does (governance.limit_ip). IPv4 counts as it is. The API still gets the full address.
function limitKey(ip) {
  if (!ip.includes(":")) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = Array(Math.max(0, 8 - left.length - right.length)).fill("0");
  return [...left, ...zeros, ...right].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const read = request.method === "GET" || request.method === "HEAD";
    // Nothing in the clear, nor over TLS older than 1.2 (#1503). The buyer's page goes to https; anything else is refused.
    if (url.protocol === "http:" && read && PAGE.test(url.pathname)) {
      url.protocol = "https:";
      return new Response(null, { status: 308, headers: { Location: url.toString(), "Cache-Control": "no-store" } });
    }
    if (url.protocol === "http:" || ["TLSv1", "TLSv1.1"].includes(request.cf?.tlsVersion)) return plain(403, "Forbidden");
    if (!(read && PAGE.test(url.pathname)) && !(request.method === "POST" && STEP.test(url.pathname))) {
      return plain(404, "Not found");
    }
    const ip = request.headers.get("CF-Connecting-IP");
    if (!env.TRADEAPP_ORIGIN_SECRET || !ip || !env.GUEST_LIMITER) return plain(503, "Unavailable");
    let allowed = false;
    try {
      allowed = (await env.GUEST_LIMITER.limit({ key: limitKey(ip) })).success;
    } catch {
      return plain(503, "Unavailable");
    }
    if (!allowed) return plain(429, "Too many requests. Wait a minute and try again.");

    const headers = new Headers();
    for (const name of KEEP) if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    // Only this page's own cookie reaches the API.
    const own = (request.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
    if (own) headers.set("cookie", own);
    headers.set("X-TradeApp-Origin-Secret", env.TRADEAPP_ORIGIN_SECRET);
    headers.set("X-TradeApp-Client-IP", ip);

    let response;
    try {
      // The query string is dropped: the invitation travels in the fragment, which never leaves the browser.
      response = await fetch(BACKEND + url.pathname, {
        method: request.method, headers, body: read ? undefined : request.body, redirect: "manual",
      });
    } catch {
      return plain(502, "Unavailable");
    }
    if (response.status >= 300 && response.status < 400) return plain(502, "Unavailable");
    const out = new Headers(response.headers);
    out.set("Cache-Control", "no-store");
    out.set("CDN-Cache-Control", "no-store");
    out.set("Cloudflare-CDN-Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: out });
  },
};
