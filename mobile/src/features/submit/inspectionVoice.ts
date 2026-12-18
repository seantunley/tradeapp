/** Browser-only Live transport, allocated only after explicit user action. */
import { apiFetch } from "@/src/api";

export type VoiceConnection = { stop: () => void; close: () => void };
export async function connectInspectionVoice(generation: number, signal: AbortSignal,
  onText: (speaker: "dealer" | "guide", fragment: string) => void,
  onStatus: (status: "listening" | "ended" | "unconfirmed") => void): Promise<VoiceConnection> {
  const pc = new RTCPeerConnection();
  const audio = document.createElement("audio");
  audio.autoplay = true;
  let media: MediaStream | undefined;
  let closed = false;
  let finalized = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const dc = pc.createDataChannel("oai-events");
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer); clearTimeout(deadline);
    media?.getTracks().forEach(t => t.stop());
    dc.close(); pc.close(); audio.pause(); audio.srcObject = null;
    signal.removeEventListener("abort", cleanup);
  };
  const ended = () => { if (!closed) { onStatus(finalized ? "ended" : "unconfirmed"); cleanup(); } };
  const stop = () => {
    media?.getTracks().forEach(t => t.stop());
    if (closed) return;
    if (dc.readyState === "open") {
      try { dc.send(JSON.stringify({ type: "session.close" })); } catch { ended(); return; }
      clearTimeout(timer);
      timer = setTimeout(ended, 8000);
    } else ended();
  };
  signal.addEventListener("abort", cleanup, { once: true });
  if (signal.aborted) { cleanup(); throw new Error("Cancelled"); }
  pc.ontrack = e => { audio.srcObject = e.streams[0] ?? new MediaStream([e.track]); void audio.play().catch(() => undefined); };
  pc.onconnectionstatechange = () => { if (["failed", "closed", "disconnected"].includes(pc.connectionState)) ended(); };
  dc.onclose = ended;
  dc.onmessage = e => {
    if (closed) return;
    try {
      const data = JSON.parse(e.data);
      if (data.type === "session.started") { clearTimeout(timer); onStatus("listening"); }
      if (data.type === "session.input_transcript.delta" && typeof data.delta === "string") onText("dealer", data.delta);
      if (data.type === "session.output_transcript.delta" && typeof data.delta === "string") onText("guide", data.delta);
      if (data.type === "session.closed") { finalized = true; ended(); }
      if (data.type === "error") { ended(); }
    } catch { /* malformed event has no effect */ }
  };
  try {
    media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true }, video: false });
    if (closed || signal.aborted) { media.getTracks().forEach(t => t.stop()); throw new Error("Cancelled"); }
    media.getTracks().forEach(track => pc.addTrack(track, media!));
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise<void>((resolve, reject) => {
      const done = () => { clearTimeout(wait); pc.removeEventListener("icegatheringstatechange", check); signal.removeEventListener("abort", cancel); };
      const check = () => { if (pc.iceGatheringState === "complete") { done(); resolve(); } };
      const cancel = () => { done(); reject(new Error("Cancelled")); };
      const wait = setTimeout(() => { done(); reject(new Error("Connection timed out")); }, 8000);
      pc.addEventListener("icegatheringstatechange", check);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel(); else check();
    });
    const answer = await apiFetch("/api/inspection/voice", { method: "POST", generation, signal, body: JSON.stringify({ sdp: pc.localDescription?.sdp }) });
    if (closed || signal.aborted) throw new Error("Cancelled");
    if (typeof answer?.sdp !== "string") throw new Error("No answer");
    timer = setTimeout(ended, 15000);
    await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    if (closed || signal.aborted) throw new Error("Cancelled");
    deadline = setTimeout(stop, 295_000);
    return { stop, close: cleanup };
  } catch (e) { cleanup(); throw e; }
}

export async function smallInspectionPhoto(uri: string): Promise<Blob> {
  if (!uri.startsWith("data:image/")) throw new Error("Choose a new photo first");
  const image = new window.Image();
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Photo unavailable")), 5000);
    image.onload = () => { clearTimeout(t); resolve(); };
    image.onerror = () => { clearTimeout(t); reject(new Error("Photo unavailable")); };
    image.src = uri;
  });
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 640 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Photo unavailable");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b && b.size <= 350_000 ? resolve(b) : reject(new Error("Photo unavailable")), "image/jpeg", .72));
}
