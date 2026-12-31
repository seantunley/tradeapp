// Offline client tests. No real microphone, service requests, browser credentials or timers.
import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { createHash } from "node:crypto";
import { validOffer } from "./guard.mjs";

async function panel(t, mode) {
  const stub = (name, value) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, name, prior);
      else delete globalThis[name];
    });
  };
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const requests = [], fields = {}, origin = "https://example.test";
  let ready, peer, released = 0, access = 0;
  const track = { enabled: true, stop() { released++; } };
  class Peer {
    constructor() {
      if (mode === "disabled") throw Error("private detail");
      peer = this;
    }
    iceGatheringState = "gathering";
    addTrack() {}
    close() {}
    createDataChannel() { return this.channel = {}; }
    async createOffer() { return { sdp: "v=0\r\nm=audio 9\r\nm=application 9\r\n" }; }
    async setLocalDescription(offer) {
      this.localDescription = mode === "bad offer" ? { sdp: "invalid" } : offer;
      if (mode === "waiting") return;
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
    requests.push({ path, options });
    if (mode === "challenge") return { status: 202 };
    if (mode === "limit") return { status: 429, json: async () => ({ dailyLimit: true }) };
    if (path === "/ava/available") return { status: 200, json: async () => ({ ticket: "check" + requests.length }) };
    if (mode === "uncertain") throw Error("private detail");
    return { status: 200, json: async () => ({ sdp: "answer", ms: 58000 }) };
  });
  const root = { classList: { add() {}, remove() {} }, querySelector(id) {
    return fields[id] ??= { disabled: id === "#start", hidden: id === "#end",
      append(frame) { ready({ origin, source: frame.contentWindow, data: "tradeapp-ava-ready" }); } };
  } };
  const { mountAva } = await import("./demo.js");
  const close = mountAva(root, "/ava");
  await flush();
  t.after(close);
  return { requests, close, track, released: () => released, access: () => access,
    status: () => fields["[role=status]"].textContent, button: fields["#start"], peer: () => peer };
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
    p.peer().onicecandidate({ candidate: null });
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

for (const [mode, calls, message] of [
  ["denied", 1, /Microphone access/], ["disabled", 2, /set up voice/],
  ["bad offer", 2, /set up voice/], ["uncertain", 3, /connection failed/],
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
    if (mode === "close") p.close();
    else t.mock.timers.tick(24000);
    await call;
    p.peer().onicecandidate({ candidate: null });
    await flush();
    assert.equal(p.requests.length, 2);
    assert.equal(p.released(), 1);
    assert.match(p.status(), mode === "close" ? /Call ended/ : /set up voice/);
  });
}

for (const mode of ["challenge", "limit"]) {
  test(mode + " before permission leaves the microphone alone", async t => {
    const p = await panel(t, mode);
    assert.equal(p.button.disabled, true);
    assert.equal(p.access(), 0);
    assert.match(p.status(), mode === "challenge" ? /browser check/ : /midnight South African time/);
  });
}
