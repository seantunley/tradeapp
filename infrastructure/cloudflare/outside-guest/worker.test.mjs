// node --test infrastructure/cloudflare/outside-guest/worker.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import worker, { BACKEND } from "./worker.mjs";

const HOST = "https://tradeapp-outside-dev.example.workers.dev";
const env = (over = {}) => ({
  TRADEAPP_ORIGIN_SECRET: "s".repeat(40), GUEST_LIMITER: { limit: async () => ({ success: true }) }, ...over,
});
const sent = [];
globalThis.fetch = async (url, init) => {
  sent.push({ url, init });
  return new Response("ok", { status: 200, headers: { "Cache-Control": "public, max-age=60" } });
};
const call = (path, init = {}, e = env()) => worker.fetch(new Request(HOST + path, {
  ...init, headers: { "CF-Connecting-IP": "203.0.113.9", ...(init.headers || {}) },
}), e);

test("only the guest page, its fonts and its five steps are reachable", async () => {
  sent.length = 0;
  for (const path of ["/api/auth/login", "/api/outside-guest/../auth/me", "/", "/api/outside-guest/fonts/x.woff2"]) {
    assert.equal((await call(path)).status, 404, path);
  }
  assert.equal((await call("/api/outside-guest/sms")).status, 404); // a step is POST only
  assert.equal((await call("/api/outside-guest/", { method: "POST" })).status, 404);
  assert.equal(sent.length, 0);
  assert.equal((await call("/api/outside-guest/?x=1")).status, 200);
  assert.equal((await call("/api/outside-guest/fonts/antonio-latin.woff2")).status, 200);
  assert.equal(sent[0].url, BACKEND + "/api/outside-guest/"); // query dropped
});

test("a step keeps the Origin and only its own cookie, adds the gate secret and is never cached", async () => {
  sent.length = 0;
  const r = await call("/api/outside-guest/verify", { method: "POST", body: '{"code":"123456"}', headers: {
    Origin: HOST, "Content-Type": "application/json", Cookie: "tradeapp_session=abc; __Host-outside=v1.x; other=1",
    "X-Forwarded-For": "1.2.3.4" } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  const h = sent[0].init.headers;
  assert.equal(h.get("origin"), HOST);
  assert.equal(h.get("cookie"), "__Host-outside=v1.x");
  assert.equal(h.get("X-TradeApp-Origin-Secret"), "s".repeat(40));
  assert.equal(h.get("X-TradeApp-Client-IP"), "203.0.113.9");
  assert.equal(h.get("x-forwarded-for"), null);
  assert.equal(sent[0].init.redirect, "manual");
});

test("an IPv6 visitor is limited by network, and the API still gets the full address", async () => {
  sent.length = 0;
  const keys = [];
  const e = env({ GUEST_LIMITER: { limit: async ({ key }) => { keys.push(key); return { success: true }; } } });
  for (const ip of ["2001:db8:1:2::9", "2001:db8:1:2:a:b:c:d", "203.0.113.9"]) {
    await call("/api/outside-guest/", { headers: { "CF-Connecting-IP": ip } }, e);
  }
  assert.deepEqual(keys, ["2001:db8:1:2::", "2001:db8:1:2::", "203.0.113.9"]);
  assert.equal(sent[1].init.headers.get("X-TradeApp-Client-IP"), "2001:db8:1:2:a:b:c:d");
});

test("fails closed without its secret, limiter or visitor address, and when limited", async () => {
  sent.length = 0;
  assert.equal((await call("/api/outside-guest/", {}, env({ TRADEAPP_ORIGIN_SECRET: "" }))).status, 503);
  assert.equal((await call("/api/outside-guest/", {}, env({ GUEST_LIMITER: undefined }))).status, 503);
  const broken = { limit: async () => { throw new Error("down"); } };
  assert.equal((await call("/api/outside-guest/", {}, env({ GUEST_LIMITER: broken }))).status, 503);
  const full = { limit: async () => ({ success: false }) };
  assert.equal((await call("/api/outside-guest/", {}, env({ GUEST_LIMITER: full }))).status, 429);
  const noIp = await worker.fetch(new Request(HOST + "/api/outside-guest/"), env());
  assert.equal(noIp.status, 503);
  assert.equal(sent.length, 0);
});

test("nothing is served or accepted in the clear or over old TLS (#1503)", async () => {
  sent.length = 0;
  const at = (url, init = {}, tlsVersion) => {
    const request = new Request(url, { ...init, headers: { "CF-Connecting-IP": "203.0.113.9" } });
    if (tlsVersion) Object.defineProperty(request, "cf", { value: { tlsVersion } });
    return worker.fetch(request, env());
  };
  const page = await at(HOST.replace("https:", "http:") + "/api/outside-guest/");
  assert.equal(page.status, 308);
  assert.equal(page.headers.get("Location"), HOST + "/api/outside-guest/");
  // Only the page is sent to https. A step, or any other path, is refused however it is asked for.
  for (const path of ["/api/outside-guest/sms", "/api/example", "/"]) {
    for (const method of ["GET", "HEAD", "POST"]) {
      const r = await at(HOST.replace("https:", "http:") + path, { method });
      assert.equal(r.status, 403, method + " " + path);
      assert.equal(r.headers.get("Location"), null);
    }
  }
  assert.equal((await at(HOST + "/api/outside-guest/", {}, "TLSv1.1")).status, 403);
  assert.equal(sent.length, 0);
  assert.equal((await at(HOST + "/api/outside-guest/", {}, "TLSv1.3")).status, 200);
});
