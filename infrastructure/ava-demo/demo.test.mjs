import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { DURATION, STARTS, gate, ledger, previewCors, validOffer } from "./guard.mjs";
import { voice } from "./voice.mjs";
import "./browser-cases.mjs";

const host = "example.test";
const sdp = "v=0\r\nm=audio 9\r\nm=application 9\r\n";
function request(token = "test", ip = "192.0.2.1", origin = "https://" + host) {
  const body = JSON.stringify({ token, sdp });
  return new Request(origin + "/start", { method: "POST", body, headers: {
    origin, "content-type": "application/json", "content-length": String(body.length), "x-real-ip": ip,
  } });
}

const verified = { success: true, hostname: host, action: "ava_demo" };
function preview(extra = {}) {
  return gate({
    host, until: 1000000, budget: ledger(new DatabaseSync(":memory:")), identify: v => v,
    verify: async () => verified, now: () => 0,
    open: async () => { throw new Error("Unexpected voice start"); }, ...extra,
  });
}

test("rejects foreign origins, invalid bot checks, expired demo and video", async () => {
  assert.equal((await preview()(request("x", "127.0.0.1", "https://other.test"))).status, 403);
  assert.equal((await preview({ until: DURATION })(request())).status, 429);
  for (const bad of [{ success: false }, { hostname: "other" }, { action: "login" }]) {
    const start = preview({ verify: async () => ({ ...verified, ...bad }) });
    assert.equal((await start(request())).status, 403);
  }
  assert.ok(validOffer(sdp));
  assert.ok(!validOffer(sdp + "m=video 9\r\n"));
  assert.ok(!validOffer("v=0\r\n"));
});

test("only the paired homepage can use CORS and its token must match that hostname", async () => {
  const previewOrigin = "https://preview.example";
  const trial = request("test", "192.0.2.2", previewOrigin);
  const other = request("test", "192.0.2.2", previewOrigin + ".test");
  assert.deepEqual(previewCors(other, previewOrigin), {});
  assert.equal(previewCors(trial, previewOrigin)["Access-Control-Allow-Origin"], previewOrigin);
  assert.equal((await preview({ previewOrigin })(trial)).status, 403);
  const homepage = preview({ previewOrigin, verify: async () => ({ ...verified, hostname: "preview.example" }),
    open: async () => sdp });
  assert.equal((await homepage(other)).status, 403);
  assert.equal((await homepage(request())).status, 403);
  assert.equal((await homepage(request("test", "192.0.2.2", previewOrigin))).status, 200);
});

test("both entry points advertise one minute and setup uses part of that minute", async () => {
  assert.equal(DURATION, 60_000);
  for (const page of ["./index.html", "../../website/src/ava-live.html"]) {
    const html = await readFile(new URL(page, import.meta.url), "utf8");
    assert.ok(html.includes(`Up to ${DURATION / 1000} seconds`));
  }
  let clock = 1000;
  const start = preview({ now: () => clock, open: async (_, __, deadline) => {
    assert.equal(deadline, 61_000);
    clock += 1500;
    return sdp;
  } });
  assert.equal((await start(request())).body.ms, 58_500);
});

test("simultaneous and repeated attempts cannot buy another session", async () => {
  let calls = 0;
  const start = preview({ open: async () => { calls++; return sdp; } });
  const results = await Promise.all([start(request()), start(request("other", "192.0.2.2"))]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 429]);
  assert.equal(calls, 1);
  const limited = preview({ verify: async () => ({ success: false }) });
  for (let i = 0; i < 24; i++) assert.equal((await limited(request())).status, 403);
  assert.equal((await limited(request())).status, 429);
});

test("quota is shared across reinitialisation, cooldown, failures and token replays", () => {
  const db = new DatabaseSync(":memory:");
  const a = ledger(db);
  assert.ok(a.reserve("a", "x", 0));
  const b = ledger(db);
  assert.ok(!b.available());
  a.finish("x");
  assert.ok(!b.reserve("a", "z", 599999));
  assert.ok(!b.reserve("b", "x", 600000));
  for (let i = 1; i < STARTS; i++) {
    assert.ok(b.reserve("a", String(i), i * 600000));
    b.finish(String(i));
  }
  assert.ok(!a.available());
  assert.ok(!ledger(db).reserve("b", "next", 100000000));
});

test("voice is supervised before connection and closed independently of the browser", async () => {
  const sockets = [], events = [];
  let released = 0, starts = 0;
  const open = voice({
    key: "example", model: "test", instructions: "test",
    request: async (_, options) => {
      starts++;
      const { session } = JSON.parse(options.body);
      assert.equal(session.store, false);
      assert.deepEqual(session.client.data_channel.allowed_client_events, ["session.close"]);
      return Response.json({ session: { id: "example" }, transport: { sdp } });
    },
    connect: () => {
      const ws = { send: message => events.push(JSON.parse(message).type), close() {} };
      sockets.push(ws);
      queueMicrotask(() => ws.onopen());
      return ws;
    },
  });
  assert.equal(await open(sdp, "a", Date.now() + 50, () => released++), sdp);
  assert.equal(released, 0);
  await new Promise(r => setTimeout(r, 70));
  assert.deepEqual(events, ["session.close"]);
  sockets[0].onclose();
  await Promise.resolve();
  assert.equal(starts, 1);
  assert.equal(sockets.length, 2);
  assert.deepEqual(events, ["session.close", "session.close"]);
  sockets[1].onmessage({ data: '{"type":"session.closed"}' });
  assert.equal(released, 1);
});
