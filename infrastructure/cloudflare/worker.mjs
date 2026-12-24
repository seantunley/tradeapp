const BACKEND = "https://tradeapp-api-development.up.railway.app";

const PRIVATE_HEADERS = [
  // Retired with Vercel (#1265); still stripped so an old client or bookmark can't pass them to the API.
  "x-vercel-protection-bypass",
  "x-vercel-set-bypass-cookie",
  "x-tradeapp-origin-secret",
  "x-tradeapp-client-ip",
  "x-tradeapp-challenge",
  "x-tradeapp-standby-proof",
];

const HEALTH_PATHS = new Set([
  "/api/operations/live",
  "/api/operations/ready",
]);

const AUTH_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/mfa/verify",
  "/api/auth/mfa/enrol/start",
  "/api/auth/mfa/enrol/confirm",
  "/api/auth/passkey/options",
  "/api/auth/passkey/verify",
  "/api/auth/step-up",
]);

const SENSITIVE_PATHS = new Set([
  "/api/auth/register",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/change-password",
]);

const BLOCKED_METHODS = new Set([
  "TRACE",
  "CONNECT",
  "TRACK",
]);

function unavailable(message, status = 503) {
  return new Response(message, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function blockedRequest(category, status = 403) {
  console.warn(JSON.stringify({
    event: "edge_request_blocked",
    category,
    timestamp: new Date().toISOString(),
  }));

  return new Response(JSON.stringify({
    detail: status === 400
      ? "Invalid request path."
      : "Forbidden.",
    code: status === 400
      ? "INVALID_REQUEST_PATH"
      : "EDGE_REQUEST_BLOCKED",
  }), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

// Nothing is served or accepted in the clear, nor over TLS older than 1.2 (#1503): workers.dev has no setting for
// either. A page opened by its plain address goes to https; anything else sent in the clear is refused, not redirected,
// so a client that sends its session that way is noticed instead of quietly working.
function insecureTransport(request, url) {
  if (url.protocol === "http:") {
    const page = ["GET", "HEAD"].includes(request.method) && !/^\/api(?:\/|$)/i.test(url.pathname);
    if (!page) return blockedRequest("plain_http");
    const secure = new URL(url);
    secure.protocol = "https:";
    return new Response(null, { status: 308, headers: { Location: secure.toString(), "Cache-Control": "no-store" } });
  }
  return ["TLSv1", "TLSv1.1"].includes(request.cf?.tlsVersion) ? blockedRequest("old_tls") : null;
}

function inspectRequest(request, url) {
  if (BLOCKED_METHODS.has(request.method.toUpperCase())) {
    return blockedRequest("blocked_http_method");
  }

  let path = url.pathname;

  // Decode a screening copy without changing the forwarded URL.
  try {
    path = decodeURIComponent(path);

    for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(path); i++) {
      try {
        const next = decodeURIComponent(path);
        if (next === path) break;
        path = next;
      } catch {
        break;
      }
    }
  } catch {
    return blockedRequest("malformed_path", 400);
  }

  const segments = path.toLowerCase()
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);

  if (segments.some(s => s === ".env" || s.startsWith(".env."))) {
    return blockedRequest("environment_file_scan");
  }

  if (segments.includes(".git")) {
    return blockedRequest("source_repository_scan");
  }

  if (segments.some(s => s === "wp-admin" || s === "wp-login.php")) {
    return blockedRequest("wordpress_scan");
  }

  if (segments.includes("phpmyadmin")) {
    return blockedRequest("database_admin_scan");
  }

  return null;
}

// Development only. Emit one fixed decision per screened request. No URL, user,
// address or request data reaches the dataset. Observability cannot change access.
function recordDecision(env, decision) {
  try {
    env.TRADEAPP_DEV_SIGNALS?.writeDataPoint({ indexes: ["dev-v1"], blobs: [decision] });
  } catch {
    // A missing or unavailable dataset must not affect the original response.
  }
}

function rateLimited(category, env) {
  recordDecision(env, category === "authentication" ? "auth" :
    category === "sensitive_operations" ? "sensitive" : "api");
  console.warn(JSON.stringify({
    event: "rate_limit_exceeded",
    category,
    timestamp: new Date().toISOString(),
  }));

  return new Response(
    JSON.stringify({
      detail: "Too many requests. Please try again shortly.",
      code: "RATE_LIMIT_EXCEEDED",
      retry_after: 60,
    }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Retry-After": "60",
      },
    }
  );
}

const LIMITERS = [
  ["API_RATE_LIMITER", "general_api"],
  ["AUTH_RATE_LIMITER", "authentication"],
  ["SENSITIVE_RATE_LIMITER", "sensitive_operations"],
];

function limiterFailure(event, category) {
  // The operator needs to distinguish release configuration from a temporary
  // outage. Neither a caller nor a log needs an exception, address or URL.
  console.error(JSON.stringify({ event, category, timestamp: new Date().toISOString() }));
  return Response.json({
    detail: "Service temporarily unavailable. Try again in a minute.",
    code: "RATE_LIMIT_UNAVAILABLE",
  }, {
    status: 503,
    headers: { "Cache-Control": "no-store", "Retry-After": "60" },
  });
}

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

async function enforceRateLimits(request, env, url, visitorIp) {
  const method = request.method.toUpperCase();

  // Keep infrastructure health checks available.
  if (
    HEALTH_PATHS.has(url.pathname) &&
    (method === "GET" || method === "HEAD")
  ) {
    return null;
  }

  let path;

  try {
    path = decodeURIComponent(url.pathname)
      .replace(/\/+$/, "")
      .toLowerCase();
  } catch {
    return unavailable("Invalid request path.", 400);
  }

  // A partial release must fail on the first non-health API request, even if
  // that particular path does not consume the missing binding's allowance.
  for (const [name, category] of LIMITERS) {
    if (typeof env[name]?.limit !== "function") {
      return limiterFailure("rate_limiter_misconfigured", category);
    }
  }

  for (const [name, category] of LIMITERS) {
    if (name === "AUTH_RATE_LIMITER" && (method !== "POST" || !AUTH_PATHS.has(path))) continue;
    if (name === "SENSITIVE_RATE_LIMITER" && (method !== "POST" || !SENSITIVE_PATHS.has(path))) continue;
    try {
      const result = await env[name].limit({ key: limitKey(visitorIp) });
      if (typeof result?.success !== "boolean") {
        return limiterFailure("rate_limiter_invalid_response", category);
      }
      if (!result.success) return rateLimited(category, env);
    } catch {
      return limiterFailure("rate_limiter_unavailable", category);
    }
  }

  return null;
}

// The gateway caches nothing: the static web Worker sets its own asset caching (#1174).
// Preserve the backend's explicit browser-only photo revalidation contract, never shared caching.
function privatePhotoPolicy(url, request, response) {
  const match = /^\/api\/submissions\/[A-Za-z0-9_-]+\/(?:people\/[A-Za-z0-9_-]+\/)?photos\/([0-9a-f]{16,64})$/.exec(url.pathname)
    || /^\/api\/ads\/images\/([0-9a-f]{40})$/.exec(url.pathname);
  if (!match || request.method !== "GET" || ![200, 304].includes(response.status) ||
      response.headers.has("Set-Cookie") ||
      (response.headers.get("Vary") || "").split(",").some(v =>
        v.trim() && !["accept-encoding", "origin"].includes(v.trim().toLowerCase())) ||
      response.headers.get("Cache-Control") !== "private, no-cache" ||
      response.headers.get("ETag") !== '"' + match[1] + '"') return "no-store";
  if (response.status === 200 && !/^image\/(?:jpeg|png|webp|gif|avif)(?:;|$)/i.test(response.headers.get("Content-Type") || "")) return "no-store";
  return "private, no-cache";
}

// These dealer reads have no business side effects. All other routes stay primary-only.
const SAFE_READS = new Set([
  "/api/dealer/home-analytics", "/api/dealer/recent-submissions-ticker",
  "/api/stats/covers-30d", "/api/stats/deal-outcomes", "/api/stats/deal-outcomes/list",
]);
// Only successful dealer reads. Presence of a caller-supplied credential alone proves nothing.
function timedDealerRead(path, request, response) {
  if (request.method !== "GET" || response.status !== 200) return false;
  return SAFE_READS.has(path) ||
    /^\/api\/(?:live-listings|cover\/(?:submissions|mine|declined-submissions|thumbnails)|submissions\/my)$/.test(path) ||
    /^\/api\/(?:cover\/)?submissions\/[A-Za-z0-9_-]+(?:\/trust-report\.pdf|\/photos\/[0-9a-f]{40})?$/.test(path);
}
const RETRYABLE = new Set([502, 503, 504]);
const noCache = { redirect: "manual", cache: "no-store" };

async function timedFetch(request, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(request, { ...noCache, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Cache only a successful challenge for the exact route configuration in this isolate.
let approvedStandby;
async function verifyStandby(host, env) {
  const entry = approvedStandby;
  if (entry && entry.host === host && entry.revision === env.STANDBY_REVISION &&
      entry.key === env.STANDBY_PROOF_KEY && entry.origin === env.STANDBY_ORIGIN_SECRET &&
      Date.now() < entry.until) return true;
  if (!await challengeStandby(host, env)) return false;
  approvedStandby = { host, revision: env.STANDBY_REVISION, key: env.STANDBY_PROOF_KEY,
    origin: env.STANDBY_ORIGIN_SECRET, until: Date.now() + 30000 };
  return true;
}

async function challengeStandby(host, env) {
  // A clean probe sends no visitor details, cookies or origin credential. A fresh challenge
  // checks control of this exact hostname, the approved build and writable DB readiness.
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const ready = await timedFetch(new Request("https://" + host + "/api/operations/ready", {
    headers: { "X-TradeApp-Challenge": nonce },
  }), 2000);
  const proof = ready.headers.get("X-TradeApp-Standby-Proof") || "";
  ready.body?.cancel().catch(() => {});
  if (ready.status !== 200 || !/^[0-9a-f]{64}$/.test(proof)) return false;
  const encode = value => new TextEncoder().encode(value);
  const key = await crypto.subtle.importKey("raw", encode(env.STANDBY_PROOF_KEY),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Uint8Array.from(proof.match(/../g), h => parseInt(h, 16)),
    encode(["read-standby-v1", host, env.STANDBY_REVISION, nonce].join("\n")));
}

async function forward(upstream, env, path) {
  const host = env.STANDBY_HOST;
  if (env.READ_FAILOVER !== "enabled" || upstream.method !== "GET" || !SAFE_READS.has(path) ||
      upstream.headers.has("Upgrade") || upstream.headers.has("X-HTTP-Method-Override") ||
      !/^[a-z0-9-]{1,63}\.up\.railway\.app$/.test(host || "") || "https://" + host === BACKEND ||
      !/^[0-9a-f]{40}$/.test(env.STANDBY_REVISION || "") || !/^[0-9a-f]{64}$/.test(env.STANDBY_PROOF_KEY || "") ||
      !/^[0-9a-f]{64}$/.test(env.STANDBY_ORIGIN_SECRET || "") ||
      env.STANDBY_PROOF_KEY === env.STANDBY_ORIGIN_SECRET) return fetch(upstream, noCache);
  let primary;
  try {
    primary = await timedFetch(upstream, 3500);
    if (!RETRYABLE.has(primary.status) || primary.headers.has("Set-Cookie")) return primary;
  } catch {
    // Only an allow-listed read can arrive here.
  }
  try {
    if (!upstream.signal?.aborted && await verifyStandby(host, env)) {
      const target = new URL(upstream.url);
      target.host = host;
      const headers = new Headers(upstream.headers);
      headers.set("X-TradeApp-Origin-Secret", env.STANDBY_ORIGIN_SECRET);
      const response = await timedFetch(new Request(target, { headers }), 3500);
      if (response.status < 300 || response.status >= 400) {
        primary?.body?.cancel().catch(() => {});
        console.warn(JSON.stringify({ event: "standby_read", status: response.status }));
        return response;
      }
      response.body?.cancel().catch(() => {});
    }
  } catch {
    // No tertiary retries and no exception details in the visitor response.
  }
  console.warn(JSON.stringify({ event: "standby_unavailable" }));
  return primary || unavailable("TradeApp is temporarily unavailable.");
}

export default {
  async fetch(request, env) {
    const publicUrl = new URL(request.url);

    const insecure = insecureTransport(request, publicUrl);
    if (insecure) {
      if (insecure.status === 403) recordDecision(env, "screened");
      return insecure;
    }

    // Screen web and API requests before contacting either origin.
    const rejected = inspectRequest(request, publicUrl);

    if (rejected) {
      recordDecision(env, "screened");
      return rejected;
    }

    const isApi =
      publicUrl.pathname === "/api" ||
      publicUrl.pathname.startsWith("/api/");

    // The web app is the bound static Worker; the gateway remains the public origin.
    // Send the static service no cookies, identity headers or query strings.
    if (!isApi) {
      if (!env.WEB_DEV) {
        recordDecision(env, "proxy_missing");
        return unavailable("Web application is not configured.");
      }
      recordDecision(env, "passed");
      const url = new URL(publicUrl);
      url.search = "";
      const headers = new Headers();
      for (const key of ["Accept", "Range", "If-Range", "If-None-Match", "If-Modified-Since"]) {
        if (request.headers.has(key)) headers.set(key, request.headers.get(key));
      }
      try {
        return await env.WEB_DEV.fetch(new Request(url, { method: request.method, headers }));
      } catch {
        return unavailable("Web application temporarily unavailable.", 502);
      }
    }

    const secret = env.TRADEAPP_ORIGIN_SECRET;

    if (!secret) {
      recordDecision(env, "proxy_missing");
      return unavailable("Proxy secret is not configured.");
    }

    // Enforce rate limits before contacting Railway.
    const visitorIp = request.headers.get("CF-Connecting-IP");

    if (!visitorIp) {
      recordDecision(env, "ip_missing");
      return unavailable("Visitor IP is unavailable.");
    }

    const admissionStart = Date.now();
    const blocked = await enforceRateLimits(
      request,
      env,
      publicUrl,
      visitorIp
    );

    if (blocked) {
      // rateLimited already recorded the category for this 429.
      if (blocked.status === 503) recordDecision(env, "unavailable");
      return blocked;
    }
    recordDecision(env, "passed");

    const upstreamUrl = new URL(request.url);
    const origin = new URL(BACKEND);

    upstreamUrl.protocol = origin.protocol;
    upstreamUrl.host = origin.host;

    for (const name of PRIVATE_HEADERS) {
      upstreamUrl.searchParams.delete(name);
    }

    try {
      const upstream = new Request(upstreamUrl, request);

      for (const name of PRIVATE_HEADERS) {
        upstream.headers.delete(name);
      }

      for (const name of [
        "host",
        "forwarded",
        "x-forwarded-for",
        "x-real-ip",
      ]) {
        upstream.headers.delete(name);
      }

      upstream.headers.set(
        "X-TradeApp-Origin-Secret",
        secret
      );

      upstream.headers.set(
        "X-TradeApp-Client-IP",
        visitorIp
      );

      const sent = Date.now();
      const response = await forward(upstream, env, publicUrl.pathname);
      const received = Date.now();

      // Preserve upstream WebSocket handshakes.
      if (response.status === 101) return response;

      const headers = new Headers(response.headers);

      // Fixed labels and elapsed times only. Keep streaming the original body.
      // The origin interval includes the network and any eligible standby attempt.
      if (timedDealerRead(publicUrl.pathname, request, response)) {
        headers.append("Server-Timing", `ta_admit;dur=${Math.max(0, sent - admissionStart)}, ta_upstream;dur=${Math.max(0, received - sent)}`);
      } else {
        headers.delete("Server-Timing");
      }
      headers.set("Cache-Control", privatePhotoPolicy(publicUrl, request, response));
      headers.set("CDN-Cache-Control", "no-store");
      headers.set("Cloudflare-CDN-Cache-Control", "no-store");

      for (const name of PRIVATE_HEADERS) {
        headers.delete(name);
      }

      const location = headers.get("Location");

      if (location) {
        const redirect = new URL(location, upstreamUrl);

        if (redirect.origin === BACKEND) {
          redirect.protocol = publicUrl.protocol;
          redirect.host = publicUrl.host;

          headers.set("Location", redirect.toString());
        }
      }

      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });

    } catch {
      return unavailable(
        "TradeApp is temporarily unavailable.",
        502
      );
    }
  },
};
