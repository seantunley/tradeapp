/** Browser-only Live transport, allocated only after explicit user action. No microphone capture on mount. */
import { apiFetch } from "@/src/api";
import type { Capture } from "./inspectionRecording";
import { inspectionCamera, negotiateCamera, type CameraState } from "./inspectionCamera";
import { localInspectionCues, type LocalCues, type InspectionMode, type InspectionResumeContext } from "./guidedInspection";

export type VoiceStatus = "permission" | "connecting" | "waiting" | "listening" | "ended" | "unconfirmed";
export type VoiceConnection = { camera?: ReturnType<typeof inspectionCamera>; reconVoice?: boolean; stop: () => void; close: () => void; isClosed: () => boolean; resumeAudio: () => Promise<boolean>; photoUpdate: (message: string, speak?: boolean) => void; pauseForPhoto: (reason?: "photo" | "break") => boolean; resumeAfterPhoto: () => Promise<boolean> };
type LiveOptions = {
  vehicle?: { year: number | null; make: string | null; model: string | null };
  onCamera?: (state: CameraState) => void;
  onEstimate?: () => void;
  reconVehicle?: { make: string; model: string; derivative?: string | null; year?: number | null;
    body_type?: string | null; warranty?: string | null };
};

class VoiceStartupError extends Error {}
const permissionError = "Microphone access was blocked. Allow microphone access in your phone or browser settings, then try again.";
export function voiceFailureMessage(error: unknown): string {
  if (error instanceof VoiceStartupError) return error.message;
  const e = error as { name?: string; status?: number; message?: string } | null;
  if (e?.name === "NotAllowedError" || e?.name === "PermissionDeniedError" || e?.name === "SecurityError") return permissionError;
  if (e?.name === "NotFoundError" || e?.name === "DevicesNotFoundError") return "No microphone is available. Connect a microphone or continue manually.";
  if (e?.name === "NotReadableError" || e?.name === "TrackStartError") return "Your microphone is busy or unavailable. Close other recording apps and try again.";
  if (e?.status === 401 || e?.status === 403) return "Your inspection session or dealership access changed. Reopen the inspection.";
  if (e?.status === 404) return "Voice guidance is not available right now. Continue manually.";
  if (e?.status === 429) {
    if (e.message === "Your last inspection is closing. Try again shortly.") return e.message;
    return "Voice guidance is busy or has reached its usage limit. Try again shortly.";
  }
  if (e?.status === 502 || e?.status === 503) return "The voice service could not connect. Try again or continue manually.";
  return "Voice guidance could not connect. Check your connection and try again, or continue manually.";
}

/** Bound even browser promises that do not honour AbortSignal, without leaving timers or listeners behind. */
export function waitForVoice<T>(work: Promise<T>, signal: AbortSignal, ms: number, timeoutMessage: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => { done(); reject(new VoiceStartupError("Voice connection cancelled.")); };
    const timer = setTimeout(() => { done(); reject(new VoiceStartupError(timeoutMessage)); }, ms);
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", cancel); };
    signal.addEventListener("abort", cancel, { once: true });
    work.then(value => { done(); resolve(value); }, error => { done(); reject(error); });
    if (signal.aborted) cancel();
  });
}

export async function connectInspectionVoice(generation: number, signal: AbortSignal,
  onText: (speaker: "dealer" | "guide", fragment: string, timing?: { startMs?: number; endMs?: number }, cues?: LocalCues) => void,
  onStatus: (status: VoiceStatus, message?: string) => void,
  onPlaybackBlocked: (blocked: boolean) => void = () => undefined,
  context?: InspectionResumeContext, mode: InspectionMode = "guided", capture?: Capture,
  options: LiveOptions = {}): Promise<VoiceConnection> {
  if (signal.aborted) throw new VoiceStartupError("Voice connection cancelled.");
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined" || typeof document === "undefined")
    throw new VoiceStartupError("This browser cannot start a microphone session. Open TradeApp in a supported phone browser or continue manually.");
  // Chromium exposes the effective policy; other browsers still report a permission error from getUserMedia.
  const policy = (document as Document & { permissionsPolicy?: { allowsFeature: (name: string) => boolean }; featurePolicy?: { allowsFeature: (name: string) => boolean } }).permissionsPolicy
    ?? (document as Document & { featurePolicy?: { allowsFeature: (name: string) => boolean } }).featurePolicy;
  if (policy && !policy.allowsFeature("microphone")) throw new VoiceStartupError(permissionError);
  const local = new AbortController();
  const pc = new RTCPeerConnection();
  const audio = document.createElement("audio");
  audio.autoplay = true;
  audio.setAttribute("playsinline", "");
  let media: MediaStream | undefined;
  let recording: ReturnType<Capture> | undefined;
  let camera: VoiceConnection["camera"];
  let dc: RTCDataChannel | undefined;
  let closed = false, finalized = false, listening = false, acknowledging = false, stopping = false;
  let ticket: string | undefined;
  let cues: LocalCues | undefined;
  let photoPaused = false;
  let photoPauseTimer: ReturnType<typeof setTimeout> | undefined;
  let photoEvent = 0;
  let dealerHasSpoken = false;
  let terminalMessage: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  // The screen stays on while the session is open (#1486): a locked phone hides the page, and that ends the session.
  // The browser drops the lock whenever the page is hidden (the photo picker), so it is taken again on return.
  let awake: WakeLockSentinel | undefined;
  const keepAwake = async () => {
    if (closed || document.visibilityState !== "visible" || (awake && !awake.released)) return;
    try {
      const lock = await navigator.wakeLock?.request("screen");
      if (closed || (awake && !awake.released)) await lock?.release();
      else awake = lock;
    } catch { /* refused */ } // silent-ok: An older phone or battery saver may refuse; the session works as before and the phone may lock.
  };
  const requestClose = () => {
    if (dc?.readyState !== "open") return false;
    try { dc.send(JSON.stringify({ type: "session.close" })); return true; }
    catch { return false; }
  };
  const cleanup = () => {
    if (closed) return;
    closed = true;
    // Navigation and cancellation cannot wait for a receipt. Never repeat Stop's close request.
    if (!finalized && !stopping) requestClose();
    camera?.stop();
    document.removeEventListener("visibilitychange", keepAwake);
    awake?.release().catch(() => { /* silent-ok: already released */ });
    recording?.stop(listening);
    clearTimeout(timer); clearTimeout(deadline); clearTimeout(photoPauseTimer);
    local.abort();
    media?.getTracks().forEach(t => t.stop());
    dc?.close(); pc.close(); audio.pause(); audio.srcObject = null;
    signal.removeEventListener("abort", cleanup);
  };
  const ended = (message?: string) => {
    if (closed) return;
    const status = finalized ? "ended" : "unconfirmed";
    terminalMessage = message ?? (stopping && !listening ? "Connection cancelled. You can start again." : !listening ? "Voice connection did not become ready. Try again or continue manually." : undefined);
    cleanup();
    onStatus(status, terminalMessage);
  };
  const stop = () => {
    if (closed || stopping) return;
    stopping = true;
    camera?.stop();
    recording?.stop(listening, true);
    clearTimeout(photoPauseTimer);
    media?.getTracks().forEach(t => t.stop());
    if (requestClose()) {
      clearTimeout(timer);
      timer = setTimeout(() => ended(), 8000);
    } else ended();
  };
  const resumeAudio = async () => {
    if (closed || photoPaused || !audio.srcObject) return false;
    try { await audio.play(); if (!closed) onPlaybackBlocked(false); return !closed; }
    catch { if (!closed) onPlaybackBlocked(true); return false; }
  };
  const photoUpdate = (message: string, speak = false) => {
    if (closed || stopping || dc?.readyState !== "open" || photoEvent >= 24) return;
    try {
      dc.send(JSON.stringify({ type: speak ? "session.commentary.append" : "session.instructions.append", event_id: "inspection-photo-" + (++photoEvent), delegation_id: null, content: message.slice(0, 300) }));
    } catch { /* The on-screen photo workflow remains authoritative. */ } // silent-ok: A failed context update cannot accept a photo or break the local capture flow.
  };
  signal.addEventListener("abort", cleanup, { once: true });
  try {
    if (signal.aborted) throw new VoiceStartupError("Voice connection cancelled.");
    document.addEventListener("visibilitychange", keepAwake);
    void keepAwake();  // before any wait: iPhones allow the first request only inside the Start tap
    if (capture) {
      try { recording = capture(mode); }
      catch { throw new VoiceStartupError("Couldn’t start recording. Check your browser or continue manually."); }
    }
    dc = pc.createDataChannel("oai-events");
    pc.ontrack = e => {
      if (closed || stopping || e.track?.kind === "video") return;
      audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      try { recording?.remote(audio.srcObject); }
      catch { ended("Couldn’t record Ava’s voice. Please start again."); return; }
      if (!photoPaused) void resumeAudio();
    };
    pc.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(pc.connectionState) || (pc.connectionState === "disconnected" && !photoPaused)) ended();
    };
    dc.onclose = () => ended();
    dc.onmessage = e => {
      if (closed) return;
      try {
        const data = JSON.parse(e.data);
        if (data.type === "session.started" && ticket && !acknowledging && !stopping) {
          acknowledging = true;
          void apiFetch("/api/inspection/voice/ready", {
            method: "POST", generation, signal: local.signal, body: JSON.stringify({ ticket }),
          }).then(ack => {
            if (!closed && !stopping) {
              // A silent instruction, never spoken commentary. Let the dealer take the first turn.
              if (!dealerHasSpoken && !context && ["Good morning", "Good afternoon", "Good evening"].includes(ack?.salutation))
                photoUpdate("Only if greeted, use the salutation “" + ack.salutation + "” in the dealer’s language. Wait silently.");
              media?.getTracks().forEach(track => { track.enabled = !photoPaused; });
              listening = true; clearTimeout(timer); onStatus("listening");
            }
          }).catch(() => {
            if (!closed && !stopping) ended("The voice connection expired before it was ready. Try again.");
          });
        }
        const timing = { startMs: Number.isFinite(data.start_ms) ? data.start_ms : undefined, endMs: Number.isFinite(data.end_ms) ? data.end_ms : undefined };
        if (data.type === "session.delegation.created" && data.delegation?.target === "client") options.onEstimate?.();
        if (data.type === "session.input_transcript.delta" && typeof data.delta === "string") {
          if (data.delta.trim()) dealerHasSpoken = true;
          recording?.note?.(data.delta, timing.startMs);
          onText("dealer", data.delta, timing);
        }
        if (data.type === "session.output_transcript.delta" && typeof data.delta === "string") onText("guide", data.delta, timing, cues);
        if (data.type === "session.closed") { finalized = true; ended(); }
        if (data.type === "error" && !String(data.error?.client_event_id ?? data.client_event_id ?? "").startsWith("inspection-photo-")) ended("The voice service reported a connection problem. Try again or continue manually.");
      } catch { /* malformed event has no effect */ } // silent-ok: Malformed events are ignored; the connection deadline still bounds the session.
    };
    onStatus("permission");
    const acquisition = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true }, video: false }).then(stream => {
      // A permission dialog may resolve after cancellation or timeout: never leave those tracks recording.
      if (closed || local.signal.aborted) stream.getTracks().forEach(t => t.stop());
      return stream;
    });
    media = await waitForVoice(acquisition, local.signal, 20_000, "Microphone permission timed out. Allow microphone access and try again.");
    if (closed || signal.aborted) { media.getTracks().forEach(t => t.stop()); throw new VoiceStartupError("Voice connection cancelled."); }
    onStatus("connecting");
    const stream = media;
    if (recording && !await waitForVoice(recording.ready, local.signal, 5000, "Audio recording could not start."))
      throw new VoiceStartupError("Audio recording could not start. Try again or continue manually.");
    stream.getTracks().forEach(track => { track.enabled = false; pc.addTrack(track, stream); });
    const video = options.onCamera && (!policy || policy.allowsFeature("camera")) ? negotiateCamera(pc) : undefined;
    const offer = await waitForVoice(pc.createOffer(), local.signal, 8000, "Could not prepare the voice connection. Try again.");
    await waitForVoice(pc.setLocalDescription(offer), local.signal, 8000, "Could not prepare the voice connection. Try again.");
    await new Promise<void>((resolve, reject) => {
      const done = () => { clearTimeout(wait); pc.removeEventListener("icegatheringstatechange", check); local.signal.removeEventListener("abort", cancel); };
      const check = () => { if (pc.iceGatheringState === "complete") { done(); resolve(); } };
      const cancel = () => { done(); reject(new VoiceStartupError("Voice connection cancelled.")); };
      const wait = setTimeout(() => { done(); reject(new VoiceStartupError("Voice network negotiation timed out. Check your connection and try again.")); }, 8000);
      pc.addEventListener("icegatheringstatechange", check);
      local.signal.addEventListener("abort", cancel, { once: true });
      if (local.signal.aborted) cancel(); else check();
    });
    const { vehicle } = options;
    const answer = await waitForVoice(apiFetch("/api/inspection/voice", {
      method: "POST", generation, signal: local.signal, body: JSON.stringify({ sdp: pc.localDescription?.sdp, mode, local_cues: true, personalise: true,
        ...(video ? { video: true } : {}), ...(options.reconVehicle ? { recon_vehicle: options.reconVehicle } : {}),
        ...(vehicle ? { vehicle: { year: vehicle.year, make: vehicle.make, model: vehicle.model } } : {}), ...(context ? { context } : {}) })
    }), local.signal, 40_000, "The voice service did not respond. Try again or continue manually.");
    if (closed || signal.aborted) throw new VoiceStartupError("Voice connection cancelled.");
    if (typeof answer?.sdp !== "string" || typeof answer?.ticket !== "string")
      throw new VoiceStartupError("The voice service returned an incomplete connection. Try again.");
    ticket = answer.ticket;
    cues = localInspectionCues(answer.cues);
    onStatus("waiting");
    recording?.start(stream);
    timer = setTimeout(() => ended("The voice service did not become ready. Try again or continue manually."), 15_000);
    await waitForVoice(pc.setRemoteDescription({ type: "answer", sdp: answer.sdp }), local.signal, 8000, "The voice connection could not be negotiated. Try again.");
    if (closed || signal.aborted) throw new VoiceStartupError("Voice connection closed before it was ready. Try again.");
    const seconds = Number.isSafeInteger(answer.seconds) && answer.seconds > 0 ? Math.min(answer.seconds, 600) : 600;
    deadline = setTimeout(stop, Math.max(1, seconds - 5) * 1000);
    if (video?.currentDirection === "sendonly" && answer.video === true && options.onCamera) {
      camera = inspectionCamera(video.sender, generation, answer.ticket,
        () => listening && !photoPaused && !closed && !stopping && !local.signal.aborted, options.onCamera, photoUpdate);
    }
    // An explicit photo picker may hide the PWA briefly. Keep this same paid session
    // alive only while its microphone track sends silence and output is muted.
    const pauseForPhoto = (reason: "photo" | "break" = "photo") => {
      if (closed || stopping || !listening || photoPaused || !media) return false;
      const tracks = media.getAudioTracks();
      if (!tracks.length || tracks.some(track => track.readyState !== "live")) return false;
      photoPaused = true;
      camera?.stop();
      recording?.pause();
      tracks.forEach(track => { track.enabled = false; });
      audio.muted = true;
      // Independent of visibility events. The negotiated server cap still applies.
      photoPauseTimer = setTimeout(stop, 60_000);
      photoUpdate(reason === "break" ? "The dealer paused the inspection. Wait silently until the dealer resumes." : "The dealer opened the camera or gallery. Wait for the app's next photo status. Do not speak while the picker is open.");
      return true;
    };
    const resumeAfterPhoto = async () => {
      if (closed || stopping || !photoPaused || document.visibilityState !== "visible") return false;
      // Mobile camera handoff sometimes causes a temporary ICE disconnect. Give the
      // original connection a bounded chance to recover; never allocate another session.
      const recovered = await new Promise<boolean>(resolve => {
        const done = (ok: boolean) => {
          clearTimeout(wait); pc.removeEventListener("connectionstatechange", check);
          document.removeEventListener("visibilitychange", check);
          local.signal.removeEventListener("abort", cancel); resolve(ok);
        };
        const cancel = () => done(false);
        const check = () => {
          if (closed || stopping || local.signal.aborted || document.visibilityState !== "visible" ||
              ["failed", "closed"].includes(pc.connectionState)) { done(false); return; }
          if (pc.connectionState === "connected" && dc?.readyState === "open") done(true);
        };
        const wait = setTimeout(cancel, 8000);
        pc.addEventListener("connectionstatechange", check);
        document.addEventListener("visibilitychange", check);
        local.signal.addEventListener("abort", cancel, { once: true });
        check();
      });
      const tracks = media?.getAudioTracks() ?? [];
      if (!recovered || closed || stopping || local.signal.aborted || document.visibilityState !== "visible" ||
          !tracks.length || tracks.some(track => track.readyState !== "live")) {
        stop(); return false;
      }
      clearTimeout(photoPauseTimer);
      photoPaused = false;
      recording?.resume();
      tracks.forEach(track => { track.enabled = true; });
      audio.muted = false;
      if (audio.srcObject) void resumeAudio();
      return true;
    };
    return { stop, close: cleanup, camera, reconVoice: answer.recon_voice === true,
      isClosed: () => closed, resumeAudio, photoUpdate, pauseForPhoto, resumeAfterPhoto };
  } catch (error) { cleanup(); throw terminalMessage ? new VoiceStartupError(terminalMessage) : error; }
}
