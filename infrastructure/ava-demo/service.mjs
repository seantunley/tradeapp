// Entry point for the temporary development function assembled by bundle.py.
import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

const env = Bun.env;
const host = env.RAILWAY_PUBLIC_DOMAIN;
const until = Date.parse(env.AVA_DEMO_UNTIL);
const key = env.OPENAI_INSPECTION_API_KEY;
const widget = env.AVA_DEMO_SITE_KEY;
const secret = env.AVA_DEMO_TURNSTILE;
const mounted = readFileSync("/proc/self/mountinfo", "utf8").includes(" /budget ");
const enabled = env.RAILWAY_ENVIRONMENT_NAME === "development" &&
  /^[a-z0-9-]+\.up\.railway\.app$/.test(host || "") && mounted && Number.isFinite(until) &&
  /^https:\/\/[a-z0-9-]+\.here\.now\/#ava$/.test(env.AVA_DEMO_RETURN || "") &&
  /^[\w-]{10,100}$/.test(widget || "") && secret && key && !key.startsWith("$");
const previewOrigin = enabled ? new URL(env.AVA_DEMO_RETURN).origin : null;
const policy = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  "script-src 'self' https://challenges.cloudflare.com", "style-src 'self'", "connect-src 'self'",
  "frame-src https://challenges.cloudflare.com", "media-src 'self' blob:",
].join("; ");
const security = {
  "Content-Security-Policy": policy, "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
  "Cache-Control": "no-store", "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff",
};
const send = (status, body = "", type = "text/plain", cors = {}) =>
  new Response(body, { status, headers: { ...security, ...cors, "Content-Type": type + "; charset=utf-8" } });

function configure() {
  const db = new Database("/budget/preview.sqlite", { create: true });
  db.exec("CREATE TABLE IF NOT EXISTS salt (id INTEGER PRIMARY KEY, k BLOB); INSERT OR IGNORE INTO salt VALUES (1,randomblob(32))");
  const salt = db.query("SELECT k FROM salt WHERE id=1").get().k;
  const budget = ledger(db);
  const start = gate({
    host, previewOrigin, until, budget,
    identify: value => createHmac("sha256", salt).update(value).digest("hex"),
    async verify(response, remoteip) {
      const result = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        body: new URLSearchParams({ secret, response, remoteip }),
      });
      return result.ok ? result.json() : null;
    },
    open: voice({ key, model: liveModel, instructions: guided, connect: (url, options) => new WebSocket(url, options) }),
  });
  return { start, budget };
}

const demo = enabled ? configure() : null;
Bun.serve({
  port: Number(env.PORT || 8080), maxRequestBodySize: 70000, idleTimeout: 25,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/health") return send(200, demo ? "configured" : "inactive");
    if (!demo || Date.now() + DURATION >= until) return send(410, "This preview is unavailable. Please return to the website.");
    const cors = previewCors(req, previewOrigin);
    if (req.method === "OPTIONS" && path === "/start")
      return cors["Access-Control-Allow-Origin"] ? send(200, "", "text/plain", cors) : send(403);
    if (req.method === "GET") {
      if (path === "/") return send(200, page.replace("WIDGET_KEY", widget).replace("RETURN_URL", env.AVA_DEMO_RETURN), "text/html");
      if (path === "/style.css") return send(200, styles, "text/css");
      if (path === "/demo.js") return send(200, client, "text/javascript");
      if (path === "/available") return send(demo.budget.available() ? 200 : 429,
        JSON.stringify({ sitekey: widget }), "application/json", cors);
    }
    if (path === "/start") {
      const result = await demo.start(req);
      return send(result.status, JSON.stringify(result.body || {}), "application/json", cors);
    }
    return send(404);
  },
  error() { return send(503); },
});
