import { test } from "node:test";
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import worker from "./worker.mjs";

const host = "standby-fixture.up.railway.app";
const secret = () => randomBytes(32).toString("hex");
const limited = { limit: async () => ({ success: true }) };
const env = {
  API_RATE_LIMITER: limited, SENSITIVE_RATE_LIMITER: limited, AUTH_RATE_LIMITER: limited,
  READ_FAILOVER: "enabled", TRADEAPP_ORIGIN_SECRET: secret(), STANDBY_HOST: host,
  STANDBY_ORIGIN_SECRET: secret(), STANDBY_PROOF_KEY: secret(), STANDBY_REVISION: "a".repeat(40),
};
const path = "/api/dealer/home-analytics?months_back=2";
const request = (route = path, method = "GET", config = env) => worker.fetch(
  new Request("https://edge.example" + route, { method, headers: {
    "CF-Connecting-IP": "192.0.2.1", "Authorization": "Bearer fixture", Cookie: "test=1",
    "X-TradeApp-Origin-Secret": "untrusted", "X-TradeApp-Challenge": "untrusted",
  } }), config, {});

test("two independent HTTP origins, primary failure, standby proof, write isolation and failback", async t => {
  const original = globalThis.fetch;
  let status = 200, ready = true, primaryWrites = 0, proofCount = 0, reads = 0;
  const primary = createServer((req, res) => {
    assert.equal(req.headers["x-tradeapp-origin-secret"], env.TRADEAPP_ORIGIN_SECRET);
    if (req.method !== "GET") primaryWrites++;
    if (status === 0) return req.socket.destroy();
    if (status === -1) return;
    res.writeHead(status).end("primary");
  });
  const secondary = createServer((req, res) => {
    if (req.url === "/api/operations/ready") {
      proofCount++;
      for (const name of ["authorization", "cookie", "x-tradeapp-origin-secret", "x-tradeapp-client-ip"]) {
        assert.equal(req.headers[name], undefined);
      }
      const nonce = req.headers["x-tradeapp-challenge"];
      assert.match(nonce, /^[0-9a-f]{32}$/);
      const signature = createHmac("sha256", env.STANDBY_PROOF_KEY)
        .update(["read-standby-v1", host, env.STANDBY_REVISION, nonce].join("\n")).digest("hex");
      res.writeHead(ready ? 200 : 503, { "X-TradeApp-Standby-Proof": signature }).end();
      return;
    }
    reads++;
    assert.equal(req.method, "GET");
    assert.equal(req.url, path);
    assert.equal(req.headers["x-tradeapp-origin-secret"], env.STANDBY_ORIGIN_SECRET);
    assert.equal(req.headers["x-tradeapp-challenge"], undefined);
    assert.equal(req.headers["x-tradeapp-client-ip"], "192.0.2.1");
    assert.equal(req.headers.authorization, "Bearer fixture");
    res.end("standby");
  });
  t.after(() => {
    globalThis.fetch = original;
    for (const server of [primary, secondary]) {
      server.close();
      server.closeAllConnections();
    }
  });
  for (const server of [primary, secondary]) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  globalThis.fetch = (req, init) => {
    const url = new URL(req.url);
    const server = url.hostname === host ? secondary : primary;
    return original("http://127.0.0.1:" + server.address().port + url.pathname + url.search,
      { ...init, method: req.method, headers: req.headers });
  };
  assert.equal(await (await request()).text(), "primary");
  for (status of [401, 403, 404, 429, 500]) assert.equal((await request()).status, status);
  status = 503;
  await request("/api/auth/login", "POST");
  await request(path, "POST");
  await request("/api/live-listings");
  await request(path, "GET", { ...env, READ_FAILOVER: "off" });
  await request(path, "GET", { ...env, STANDBY_HOST: "x.up.railway.app@example.org" });
  assert.equal(primaryWrites, 2);
  assert.equal(proofCount, 0);
  ready = false;
  assert.equal((await request()).status, 503);
  ready = true;
  assert.equal((await request(path, "GET", { ...env, STANDBY_REVISION: "b".repeat(40) })).status, 503);
  assert.equal(reads, 0);
  for (status of [502, 503, 504, 0, -1]) {
    const result = await request();
    assert.equal(await result.text(), "standby");
    assert.equal(result.headers.get("Cache-Control"), "no-store");
  }
  status = 200;
  assert.equal(await (await request()).text(), "primary");
  assert.equal(reads, 5);
  assert.equal(proofCount, 3);
  status = 503;
  assert.equal((await request(path, "GET", { ...env, STANDBY_PROOF_KEY: secret() })).status, 503);
  assert.equal(proofCount, 4);
  assert.equal(primaryWrites, 2);
});
