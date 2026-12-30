const get = id => document.getElementById(id);
const start = get("start"), end = get("end"), sound = get("sound"), check = get("check");
const audio = document.querySelector("audio"), statusLine = document.querySelector("h2");
const clock = document.querySelector("time");
let token, stopped = false, pc, channel, media, timeout, ticker;
const abort = new AbortController();
const say = message => { statusLine.textContent = message; };
function finish(message) {
  if (stopped) return;
  stopped = true;
  clearTimeout(timeout);
  clearInterval(ticker);
  abort.abort();
  media?.getTracks().forEach(track => track.stop());
  if (channel?.readyState === "open") channel.send(JSON.stringify({ type: "session.close", event_id: crypto.randomUUID() }));
  pc?.close();
  audio.srcObject = null;
  document.body.classList.remove("active");
  start.hidden = end.hidden = sound.hidden = check.hidden = true;
  say(message);
  clock.textContent = "Return to the inspection to try the recorded example.";
}
const unavailable = "Ava isn’t available right now.";
const limit = "The demo is busy or your limit has been reached.";
const done = "Call ended. Thanks for trying Ava.";
end.onclick = () => finish(done);
window.addEventListener("pagehide", () => finish(done));
document.addEventListener("visibilitychange", () => {
  if (document.hidden && media) finish(done);
});
async function listen() {
  try { await audio.play(); sound.hidden = true; }
  catch { sound.hidden = stopped; }
}
sound.onclick = listen;

async function call() {
  if (!token || stopped || start.disabled) return;
  start.disabled = start.hidden = check.hidden = true;
  end.hidden = false;
  say("Allow your microphone");
  timeout = setTimeout(() => finish("Microphone permission timed out."), 25000);
  try {
    media = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    if (stopped) return media.getTracks().forEach(track => track.stop());
    if (document.hidden) return finish(done);
    say("Connecting to Ava…");
    clearTimeout(timeout);
    timeout = setTimeout(() => finish(unavailable), 24000);
    pc = new RTCPeerConnection();
    const mic = media.getAudioTracks()[0];
    mic.enabled = false;
    pc.addTrack(mic, media);
    pc.ontrack = event => {
      if (stopped) return;
      audio.srcObject = event.streams[0] || new MediaStream([event.track]);
      listen();
    };
    pc.onconnectionstatechange = () => {
      if (["closed", "disconnected", "failed"].includes(pc.connectionState)) finish(done);
    };
    channel = pc.createDataChannel("oai-events");
    channel.onclose = () => finish(done);
    channel.onmessage = event => {
      if (stopped) return;
      let type;
      try { type = JSON.parse(event.data).type; } catch { return; }
      if (type === "session.started") {
        mic.enabled = true;
        document.body.classList.add("active");
        say("Say “Hi” to Ava");
      }
      if (type === "session.output_transcript.delta") say("Ask Ava about the car");
      if (type === "session.closed") finish(done);
      if (type === "error") finish(unavailable);
    };
    await pc.setLocalDescription(await pc.createOffer());
    if (pc.iceGatheringState !== "complete") {
      await new Promise(resolve => {
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === "complete") resolve(); };
        abort.signal.addEventListener("abort", resolve, { once: true });
      });
    }
    if (stopped) return;
    const response = await fetch("/start", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
      credentials: "omit", body: JSON.stringify({ token, sdp: pc.localDescription.sdp }),
    });
    if (!response.ok) return finish(response.status === 429 ? limit : unavailable);
    const { ms, sdp } = await response.json();
    if (stopped) return;
    clearTimeout(timeout);
    const expires = Date.now() + ms;
    timeout = setTimeout(() => finish(done), ms);
    ticker = setInterval(() => {
      clock.textContent = Math.max(0, Math.ceil((expires - Date.now()) / 1000)) + " seconds left";
    }, 250);
    await pc.setRemoteDescription({ type: "answer", sdp });
  } catch (error) {
    finish(error.name === "NotAllowedError" ? "Microphone access is off." : unavailable);
  }
}
start.onclick = call;
async function prepare() {
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return finish("Use a browser with voice calling.");
  const r = await fetch("/available", { signal: AbortSignal.timeout(8000) });
  if (!r.ok) return finish(r.status === 429 ? limit : unavailable);
  const script = document.createElement("script");
  script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  script.onerror = () => finish("The browser check couldn’t load.");
  script.onload = () => {
    if (stopped) return;
    turnstile.render(check, {
      sitekey: check.dataset.key, action: "ava_demo", theme: "dark",
      size: check.clientWidth < 300 ? "compact" : "normal",
      callback(value) { token = value; start.disabled = false; },
      "expired-callback"() { token = null; start.disabled = true; },
      "error-callback"() { if (!media && !end.hidden) return; if (!start.hidden) finish("Browser check failed. Please reload."); },
    });
  };
  document.head.append(script);
}
prepare().catch(() => finish(unavailable));
