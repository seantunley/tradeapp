// Offline client tests. No real microphone, service requests, browser credentials or timers.
import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { createHash } from "node:crypto";
import { validOffer } from "./guard.mjs";

async function panel(t, mode) {
  let close;
  // Release the panel before restoring the browser globals used by its listeners.
  t.after(() => close?.());
  const stub = (name, value) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, name, prior);
      else delete globalThis[name];
    });
  };
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const requests = [], peers = [], fields = {}, origin = "https://example.test";
  let ready, peer, released = 0, access = 0;
  const track = { enabled: true, stop() { released++; } };
  class Peer {
    constructor() {
      if (mode === "disabled") throw Error("private detail");
      peer = this;
      peers.push(this);
    }
    iceGatheringState = "gathering";
    addTrack() {}
    close() { this.closed = true; this.channel?.onclose?.(); }
    createDataChannel() { return this.channel = {}; }
    async createOffer() { return { sdp: "v=0\r\nm=audio 9\r\nm=application 9\r\n" }; }
    async setLocalDescription(offer) {
      this.localDescription = mode === "bad offer" ? { sdp: "invalid" } : offer;
      if (mode === "waiting" || (mode === "recover" && peers.length === 1)) return;
      if (mode === "last candidate") this.onicecandidate?.({ candidate: null });
      else this.iceGatheringState = "complete";
    }
    async setRemoteDescription() {
      this.channel.onmessage({ data: JSON.stringify({ type: "session.started" }) });
    }
  }
  stub("document", { getElementById: () => null, addEventListener() {},
    createElement: () => ({ contentWindow: {}, remove() {} }) });
  stub("window", { RTCPeerConnection: Peer, removeEventListener() {},
    addEventListener(event, fn) { if (event === "message") ready = fn; } });
  stub("location", { origin });
  stub("RTCPeerConnection", Peer);
  stub("navigator", { mediaDevices: { async getUserMedia() {
    access++;
    if (mode === "denied") throw new DOMException("private detail", "NotAllowedError");
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  } } });
  stub("fetch", async (path, options) => {
    requests.push({ path, options, muted: !track.enabled });
    if (mode === "expired check" && requests.length === 2) return { status: 202 };
    if (mode === "busy" && requests.length === 2) return { status: 429, json: async () => ({}) };
    if (mode === "service down" && path === "/ava/start") return { status: 503 };
    if (mode === "unconfirmed") return { status: 503 };
    if (mode === "challenge") return { status: 202 };
    if (mode === "limit" || (mode === "last start taken" && path === "/ava/start"))
      return { status: 429, json: async () => ({ dailyLimit: true }) };
    if (path === "/ava/available") return { status: 200, json: async () => ({ ticket: "check" + requests.length }) };
    if (mode === "uncertain") throw Error("private detail");
    return { status: 200, json: async () => ({ sdp: "answer", ms: 58000 }) };
  });
  const root = { classList: { add() {}, remove() {} }, querySelector(id) {
    return fields[id] ??= { disabled: id === "#start", hidden: id === "#end",
      append(frame) { ready({ origin, source: frame.contentWindow, data: "tradeapp-ava-ready" }); } };
  } };
  const { mountAva } = await import("./demo.js");
  close = mountAva(root, "/ava");
  await flush();
  return { requests, peers, close, track, released: () => released, access: () => access,
    status: () => fields["[role=status]"].textContent, tip: () => fields.time.textContent,
    button: fields["#start"], peer: () => peer };
}

for (const mode of ["complete", "last candidate", "waiting"]) {
  test("audio setup completes once via " + mode, async t => {
    const p = await panel(t, mode);
    assert.equal(p.button.disabled, false);
    const call = p.button.onclick();
    await flush();
    if (mode === "waiting") {
      assert.equal(p.track.enabled, false);
      p.peer().onicecandidate({ candidate: { candidate: "another" } });
      await flush();
      assert.equal(p.requests.length, 2);
      p.peer().iceGatheringState = "complete";
      p.peer().onicegatheringstatechange();
    }
    await call;
    p.peer().onicecandidate?.({ candidate: null });
    await p.button.onclick();
    assert.deepEqual(p.requests.map(r => r.path), ["/ava/available", "/ava/available", "/ava/start"]);
    const { body, headers } = p.requests[2].options;
    assert.equal(JSON.parse(body).token, "check2");
    assert.ok(validOffer(JSON.parse(body).sdp));
    assert.equal(headers["x-amz-content-sha256"], createHash("sha256").update(body).digest("hex"));
    assert.equal(p.track.enabled, true);
    assert.match(p.status(), /Hi/);
    p.close();
    assert.equal(p.released(), 1);
  });
}

test("a stalled local peer is replaced once without a new ticket, microphone or start", async t => {
  const p = await panel(t, "recover");
  const call = p.button.onclick();
  await flush();
  const first = p.peer(), late = first.onicecandidate;
  t.mock.timers.tick(7999);
  assert.equal(p.track.enabled, false);
  assert.equal(p.requests.length, 2);
  assert.equal(p.peers.length, 1);
  t.mock.timers.tick(1);
  await call;
  late({ candidate: null });
  first.channel.onclose?.();
  await flush();
  assert.equal(first.closed, true);
  assert.equal(p.peers.length, 2);
  assert.equal(p.access(), 1);
  assert.deepEqual(p.requests.map(r => r.path), ["/ava/available", "/ava/available", "/ava/start"]);
  assert.equal(JSON.parse(p.requests[2].options.body).token, "check2");
  assert.ok(p.requests.slice(1).every(r => r.muted));
  assert.equal(p.released(), 0);
  assert.match(p.status(), /Hi/);
});

test("a missed completion event uses the finished peer without rebuilding", async t => {
  const p = await panel(t, "waiting");
  const call = p.button.onclick();
  await flush();
  p.peer().iceGatheringState = "complete";
  t.mock.timers.tick(8000);
  await call;
  assert.equal(p.peers.length, 1);
  assert.equal(p.requests.length, 3);
  assert.match(p.status(), /Hi/);
});

test("losing the microphone during gathering prevents a rebuild and a start", async t => {
  const p = await panel(t, "waiting");
  const call = p.button.onclick();
  await flush();
  p.track.readyState = "ended";
  t.mock.timers.tick(8000);
  await call;
  assert.equal(p.peers.length, 1);
  assert.equal(p.released(), 1);
  assert.equal(p.requests.length, 2);
  assert.match(p.status(), /microphone/);
});

for (const action of ["close", "timeout"]) {
  test("a second stalled peer respects " + action + " and never submits a partial offer", async t => {
    const p = await panel(t, "waiting");
    const call = p.button.onclick();
    await flush();
    const late = p.peer().onicecandidate;
    t.mock.timers.tick(8000);
    await flush();
    assert.equal(p.peers.length, 2);
    late({ candidate: null });
    await flush();
    assert.equal(p.track.enabled, false);
    assert.equal(p.requests.length, 2);
    assert.match(p.status(), /again/);
    const second = p.peer().onicecandidate;
    if (action === "close") p.close();
    else t.mock.timers.tick(16000);
    await call;
    second({ candidate: null });
    await flush();
    assert.equal(p.requests.length, 2);
    assert.ok(p.peers.every(peer => peer.closed));
    assert.equal(p.released(), 1);
    assert.equal(p.access(), 1);
    assert.match(p.status(), action === "close" ? /Call ended/ : /set up voice/);
  });
}

for (const [mode, calls, message] of [
  ["denied", 1, /Microphone access/], ["disabled", 2, /set up voice/],
  ["bad offer", 2, /set up voice/], ["uncertain", 3, /connection failed/],
  ["expired check", 2, /browser check/], ["busy", 2, /busy/],
  ["service down", 3, /isn’t available/],
]) {
  test("no automatic retries or internal details after " + mode, async t => {
    const p = await panel(t, mode);
    await p.button.onclick();
    await p.button.onclick();
    assert.equal(p.requests.length, calls);
    assert.match(p.status(), message);
    assert.doesNotMatch(p.status(), /private detail/);
    assert.equal(p.released(), mode === "denied" ? 0 : 1);
  });
}

for (const mode of ["close", "timeout"]) {
  test("late completion after " + mode + " cannot spend a start", async t => {
    const p = await panel(t, "waiting");
    const call = p.button.onclick();
    await flush();
    const late = p.peer().onicecandidate;
    if (mode === "close") p.close();
    else t.mock.timers.tick(24000);
    await call;
    late({ candidate: null });
    await flush();
    assert.equal(p.requests.length, 2);
    assert.equal(p.released(), 1);
    assert.match(p.status(), mode === "close" ? /Call ended/ : /set up voice/);
  });
}

for (const [mode, message] of [
  ["challenge", /browser check/], ["unconfirmed", /isn’t available/],
]) {
  test(mode + " before permission leaves the microphone alone", async t => {
    const p = await panel(t, mode);
    assert.equal(p.button.disabled, true);
    assert.equal(p.access(), 0);
    assert.match(p.status(), message);
  });
}

for (const mode of ["limit", "last start taken"]) {
  test("daily limit gives one correct direction to the sample at " + mode, async t => {
    const p = await panel(t, mode);
    if (mode === "last start taken") await p.button.onclick();
    assert.equal(p.access(), mode === "limit" ? 0 : 1);
    assert.equal(p.released(), p.access());
    assert.equal(p.button.disabled, true);
    assert.equal(p.status(), "Today’s live demos are all used. Try again after midnight South African time.");
    assert.equal(p.tip(), "Close this panel to return to the example.");
  });
}
