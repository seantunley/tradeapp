let widgetScript;
function loadWidget() {
  if (window.turnstile) return Promise.resolve();
  return widgetScript ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.onerror = () => { widgetScript = null; script.remove(); reject(new Error("Widget unavailable")); };
    script.onload = resolve;
    document.head.append(script);
  });
}

// Each opening has its own tracks, challenge and abort signal.
export function mountAva(root, base = "") {
  const aws = base === "/ava";
  let widgetId;
  const get = id => root.querySelector("#" + id);
  const start = get("start"), end = get("end"), sound = get("sound"), check = get("check");
  const audio = root.querySelector("audio"), statusLine = root.querySelector("[role=status]");
  const clock = root.querySelector("time");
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
    if (channel?.readyState === "open") {
      try { channel.send(JSON.stringify({ type: "session.close", event_id: crypto.randomUUID() })); }
      catch { /* A closing channel can race End call. Always close the peer below. */ }
    }
    pc?.close();
    audio.srcObject = null;
    root.classList.remove("active");
    start.hidden = end.hidden = sound.hidden = check.hidden = true;
    say(message);
    clock.textContent = base ? "Close this panel to return to the example." : "Return to the inspection to try the recorded example.";
    if (widgetId != null) window.turnstile.remove(widgetId);
  }
  const unavailable = "Ava isn’t available right now.";
  const browserCheck = "The browser check didn’t finish. Reload the page and try again.";
  const micProblem = "We couldn’t open the microphone. Check your audio settings and close other calls.";
  const audioSetup = "The browser couldn’t set up voice. Try a different browser or network.";
  const connection = "The voice connection failed. Check your network or listen to the example.";
  let problem = aws ? browserCheck : unavailable;
  const limit = "The demo is busy or your limit has been reached.";
  async function refusal(response) {
    if (response.status !== 429) return unavailable;
    if (aws && (await response.json().catch(() => null))?.dailyLimit) {
      return "Today’s live demos are all used. Try again after midnight South African time, or use the example below.";
    }
    return limit;
  }
  const done = "Call ended. Thanks for trying Ava.";
  end.onclick = () => finish(done);
  window.addEventListener("pagehide", () => finish(done), { signal: abort.signal });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && !end.hidden) finish(done);
  }, { signal: abort.signal });
  async function listen() {
    try { await audio.play(); sound.hidden = true; }
    catch { sound.hidden = stopped; }
  }
  sound.onclick = listen;

  async function gather(mic, allowRebuild) {
    const peer = new RTCPeerConnection();
    pc = peer;
    peer.addTrack(mic, media);
    channel = peer.createDataChannel("oai-events");
    const offer = await peer.createOffer();
    if (stopped) return false;
    // Arm both signals before setLocalDescription. A slow browser can also
    // reach "complete" without delivering either event to the page.
    let timer, cancel;
    const gathered = new Promise(resolve => {
      cancel = () => resolve(false);
      abort.signal.addEventListener("abort", cancel, { once: true });
      peer.onicecandidate = event => { if (event.candidate === null) resolve(true); };
      peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === "complete") resolve(true); };
      if (allowRebuild) timer = setTimeout(() => resolve(peer.iceGatheringState === "complete"), 8000);
    });
    try {
      await peer.setLocalDescription(offer);
      if (peer.iceGatheringState === "complete") return true;
      return await gathered;
    } finally {
      clearTimeout(timer);
      abort.signal.removeEventListener("abort", cancel);
      peer.onicecandidate = peer.onicegatheringstatechange = null;
    }
  }

  async function call() {
    if ((!aws && !token) || stopped || start.disabled) return;
    start.disabled = start.hidden = check.hidden = true;
    end.hidden = false;
    problem = micProblem;
    say("Allow your microphone");
    timeout = setTimeout(() => finish("Microphone permission timed out."), 25000);
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (stopped) return media.getTracks().forEach(track => track.stop());
      if (document.hidden) return finish(done);
      const mic = media.getAudioTracks()[0];
      if (!mic || mic.readyState === "ended") return finish(micProblem);
      mic.enabled = false;
      problem = unavailable;
      say("Checking availability…");
      clearTimeout(timeout);
      timeout = setTimeout(() => finish(problem), 24000);
      // Start the short ticket lifetime only after the user grants microphone access.
      if (aws) {
        const r = await fetch(base + "/available", { signal: abort.signal, credentials: "same-origin" });
        if (r.status !== 200) return finish(r.status === 202 ? browserCheck : await refusal(r));
        token = (await r.json()).ticket;
        if (!token || stopped) return finish(unavailable);
      }
      if (mic.readyState === "ended") return finish(micProblem);
      problem = audioSetup;
      say("Setting up audio…");
      if (!await gather(mic, aws)) {
        if (stopped) return;
        if (mic.readyState === "ended") return finish(micProblem);
        // Nothing has left the browser except the availability checks. Retire
        // this peer before binding any call handlers. Keep the original deadline.
        pc.close();
        say("Trying audio setup again…");
        if (!await gather(mic, false)) return finish(audioSetup);
      }
      if (stopped) return;
      if (mic.readyState === "ended") return finish(micProblem);
      pc.ontrack = event => {
        if (stopped) return;
        audio.srcObject = event.streams[0] || new MediaStream([event.track]);
        listen();
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed") finish(connection);
        else if (["closed", "disconnected"].includes(pc.connectionState)) finish(done);
      };
      channel.onclose = () => finish(done);
      channel.onmessage = event => {
        if (stopped) return;
        let type;
        try { type = JSON.parse(event.data).type; } catch { return; }
        if (type === "session.started") {
          mic.enabled = true;
          root.classList.add("active");
          say("Say “Hi” to Ava");
        }
        if (type === "session.output_transcript.delta") say("Ask Ava about the car");
        if (type === "session.closed") finish(done);
        if (type === "error") finish(unavailable);
      };
      const local = pc.localDescription?.sdp;
      const mediaLines = local?.split(/\r?\n/).filter(line => line.startsWith("m=")) ?? [];
      if (!local?.startsWith("v=0\r\n") || local.length > 60000 || mediaLines.length !== 2 ||
          !mediaLines.some(line => line.startsWith("m=audio ")) ||
          !mediaLines.some(line => line.startsWith("m=application "))) return finish(audioSetup);
      const body = JSON.stringify({ token, sdp: local });
      const headers = { "Content-Type": "application/json" };
      if (aws) {
        // Lambda URL origin access control signs the exact payload delivered by CloudFront.
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
        headers["x-amz-content-sha256"] = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
      }
      if (stopped) return;
      if (mic.readyState === "ended") return finish(micProblem);
      problem = connection;
      say("Connecting to Ava…");
      const response = await fetch(base + "/start", {
        method: "POST", headers, signal: abort.signal,
        credentials: aws ? "same-origin" : "omit", body,
      });
      if (response.status !== 200) return finish(response.status === 202 ? browserCheck : await refusal(response));
      const { ms, sdp } = await response.json();
      if (stopped) return;
      if (!Number.isFinite(ms) || ms <= 0 || ms > 60000 || typeof sdp !== "string" || !sdp) return finish(connection);
      clearTimeout(timeout);
      const expires = Date.now() + ms;
      timeout = setTimeout(() => finish(done), ms);
      ticker = setInterval(() => {
        clock.textContent = Math.max(0, Math.ceil((expires - Date.now()) / 1000)) + " seconds left";
      }, 250);
      await pc.setRemoteDescription({ type: "answer", sdp });
    } catch (error) {
      finish(problem === micProblem && error?.name === "NotAllowedError" ? "Microphone access is off." : problem);
    }
  }
  start.onclick = call;
  async function prepare() {
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return finish("Use a browser with voice calling.");
    timeout = setTimeout(() => finish(problem), 15000);
    if (aws) {
      say("Checking this browser…");
      const frame = document.createElement("iframe");
      frame.hidden = true;
      frame.title = "Browser check";
      await new Promise((resolve, reject) => {
        const cleanup = () => {
          window.removeEventListener("message", ready);
          frame.remove();
        };
        function ready(event) {
          if (event.origin !== location.origin || event.source !== frame.contentWindow || event.data !== "tradeapp-ava-ready") return;
          cleanup();
          resolve();
        }
        window.addEventListener("message", ready);
        abort.signal.addEventListener("abort", () => { cleanup(); reject(new Error("Cancelled")); }, { once: true });
        frame.src = "/ava/check.html";
        check.append(frame);
      });
      if (stopped) return;
      // Check capacity before offering microphone access. Discard this short-lived
      // ticket and get a fresh one after permission, when the visitor is ready.
      problem = unavailable;
      say("Checking availability…");
      const probe = await fetch(base + "/available", { signal: abort.signal, credentials: "same-origin" });
      if (probe.status !== 200) return finish(probe.status === 202 ? browserCheck : await refusal(probe));
      if (!(await probe.json()).ticket || stopped) return finish(unavailable);
      clearTimeout(timeout);
      start.disabled = false;
      check.hidden = true;
      say("Ready to try it?");
      return;
    }
    const r = await fetch(base + "/available", { signal: abort.signal, credentials: "omit" });
    if (!r.ok) return finish(await refusal(r));
    const sitekey = check.dataset.key || (await r.json()).sitekey;
    if (stopped) return;
    await loadWidget();
    if (stopped) return;
    clearTimeout(timeout);
    widgetId = window.turnstile.render(check, {
        sitekey, action: "ava_demo", theme: "dark",
        size: check.clientWidth < 300 ? "compact" : "normal",
        callback(value) { if (!stopped) { token = value; start.disabled = false; } },
        "expired-callback"() { token = null; start.disabled = true; },
        "error-callback"() { if (!media && !end.hidden) return; if (!start.hidden) finish("Browser check failed. Please reload."); },
    });
  }
  prepare().catch(() => finish(problem));
  return () => finish(done);
}

if (document.getElementById("check")?.dataset.key) mountAva(document.body);
