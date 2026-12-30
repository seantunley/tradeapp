// Use the same guided audio protocol and voice as backend/routes/inspection.py.
// The visitor never receives a provider credential or permission to change the instructions.
export function voice({ key, model, instructions, connect, request = fetch, now = Date.now }) {
  const headers = { Authorization: "Bearer " + key };
  return async (offer, visitor, deadline, release) => {
    const response = await request("https://api.openai.com/v1/live/sessions", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        session: {
          model, instructions, safety_identifier: visitor, store: false, speech_eagerness: "low",
          audio: { output: { voice: "marin" } },
          client: { data_channel: {
            allowed_client_events: ["session.close"],
            allowed_server_events: [{ type: "session.started" }, { type: "session.closed" },
              { type: "session.output_transcript.delta" }, { type: "error" }],
          } },
        },
        transport: { type: "webrtc", sdp: offer },
      }),
    });
    if (!response.ok) {
      console.warn("Voice start rejected", response.status);
      if (response.status >= 400 && response.status < 500) release();
      return null;
    }
    const result = await response.json();
    const id = result?.session?.id, answer = result?.transport?.sdp;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(id)) return null;

    // The server owns the timer even after the HTTP response or browser goes away.
    // A lost sideband gets one recovery attachment, never another paid session.
    return new Promise(resolve => {
      let finished = false;
      function attach(recovery) {
        let ws;
        try {
          ws = connect("wss://api.openai.com/v1/live/sessions/" + id + "/attach", { headers });
        } catch {
          resolve(null);
          if (!recovery) attach(true);
          return;
        }
        let retired = false;
        const retire = () => {
          if (retired) return;
          retired = true;
          clearTimeout(timer);
          resolve(null);
          try { ws.close(); } catch { /* Already disconnected. */ }
          if (!finished && !recovery) attach(true);
          else if (!finished) console.warn("Voice supervision lost. Demo paused.");
        };
        let timer = setTimeout(retire, 3500);
        const stop = () => {
          if (retired) return;
          timer = setTimeout(retire, 5000);
          try { ws.send(JSON.stringify({ type: "session.close", event_id: crypto.randomUUID() })); }
          catch { retire(); }
        };
        ws.onclose = ws.onerror = retire;
        ws.onopen = () => {
          if (retired) return;
          clearTimeout(timer);
          if (recovery || deadline <= now() || typeof answer !== "string" || !answer.startsWith("v=0")) {
            resolve(null);
            stop();
          } else {
            timer = setTimeout(stop, deadline - now());
            resolve(answer);
          }
        };
        ws.onmessage = event => {
          if (retired) return;
          let message;
          try { message = JSON.parse(event.data); } catch { return; }
          if (message?.type === "session.closed") {
            finished = true;
            retire();
            release();
          }
        };
      }
      attach(false);
    });
  };
}
