/** Camera is optional and separate from both the recording mix and photo workflow. */
import { apiFetch } from "@/src/api";

export type CameraState = "off" | "starting" | "failed" | MediaStream;

export function negotiateCamera(pc: RTCPeerConnection) {
  if (typeof pc.addTransceiver !== "function") return;
  try {
    const codecs = typeof RTCRtpSender !== "undefined" && RTCRtpSender.getCapabilities?.("video")?.codecs;
    if (codecs && !codecs.some(c => c.mimeType.toLowerCase() === "video/h264")) return;
    return pc.addTransceiver("video", { direction: "sendonly" });
  } catch { return; } // silent-ok: optional track unsupported, keep the microphone-only offer.
}

export function inspectionCamera(sender: RTCRtpSender, generation: number, ticket: string,
  allowed: () => boolean, change: (state: CameraState) => void, report: (message: string) => void) {
  let stream: MediaStream | undefined;
  let active = false, attempt = 0, pending = false;
  // Serialize transitions so a slow stop cannot arrive after the next start.
  let updates = Promise.resolve();
  const notify = (sharing: boolean) => {
    updates = updates.catch(() => { /* silent-ok: a failed transition must not block release */ }).then(async () => {
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 5000);
      try {
        await apiFetch("/api/inspection/voice/video", {
          method: "POST", generation, signal: ctrl.signal, body: JSON.stringify({ ticket, active: sharing }),
        });
      } finally { clearTimeout(timeout); }
    });
    return updates;
  };
  const release = (value?: MediaStream) => value?.getTracks().forEach(t => t.stop());
  const stop = () => {
    ++attempt;
    const wasOpen = pending || !!stream;
    pending = false;
    release(stream);
    stream = undefined;
    if (active) {
      active = false;
      void sender.replaceTrack(null).catch(() => { /* silent-ok: camera hardware is already stopped */ });
      void notify(false).catch(() => { /* silent-ok: server closes usage on finalization */ });
      report("Camera off. Earlier images are history only. Do not announce the change.");
    }
    if (wasOpen) change("off");
  };
  const start = async () => {
    if (pending || stream || !allowed()) return;
    const id = ++attempt;
    pending = true;
    change("starting");
    const valid = () => id === attempt && allowed() && document.visibilityState === "visible";
    try {
      const camera = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: { exact: "environment" }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 6, max: 10 },
      } });
      if (!valid()) { release(camera); if (id === attempt) stop(); return; }
      stream = camera;
      const [track] = camera.getVideoTracks();
      // A browser can ignore an unsupported constraint. Verify before permission reporting and
      // again after the server round trip. Never substitute a selfie or unidentified track.
      const rear = () => track?.readyState === "live" && track.getSettings?.().facingMode === "environment";
      if (!rear()) throw new Error("Rear camera unavailable");
      track.onended = () => { if (id === attempt) stop(); };
      active = true;
      await notify(true); // Fresh server permission before sending even one frame.
      if (!valid()) { if (id === attempt) stop(); return; }
      if (!rear()) throw new Error("Rear camera unavailable");
      await sender.replaceTrack(track);
      if (!valid() || track.readyState !== "live") { if (id === attempt) stop(); return; }
      pending = false;
      change(camera);
      report("Sharing camera now. Use only new frames for the current view. Do not announce the change.");
    } catch {
      if (id !== attempt) return;
      stop();
      change("failed");
    }
  };
  return { start, stop };
}
