import type { InspectionMode } from "./guidedInspection";
import { recordingTopics } from "./recordingTopics";

export type Clip = { id: string; mode?: InspectionMode; created_at?: string };
export const MAX_CLIPS = 12;
export const MAX_AUDIO = 16 * 1024 * 1024;
export const clipId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);

export function recordingFormat() {
  if (typeof AudioContext === "undefined" || typeof MediaRecorder === "undefined" ||
      typeof MediaRecorder.isTypeSupported !== "function") return;
  return ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"]
    .find(format => MediaRecorder.isTypeSupported(format));
}

export type Capture = (mode: InspectionMode) => ReturnType<typeof createRecording>;

/** Start the audio context inside the Start gesture (including iOS). Only the
 * recording destination receives the mix. Never monitor the microphone locally. */
export function createRecording(format: string, done: (file: Blob | null | undefined) => void, index = false) {
  const context = new AudioContext();
  const topics = index ? recordingTopics() : undefined;
  let started = 0, paused = 0, stoppedAt: number | undefined;
  let waitingForWords = false, stopped = false;
  const sources: MediaStreamAudioSourceNode[] = [];
  const chunks: Blob[] = [];
  let bytes = 0, failed = false, closed = false, delivered = false, keep = false;
  let recorder: MediaRecorder;
  let output: MediaStreamAudioDestinationNode;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    clearTimeout(watchdog);
    for (const source of sources) source.disconnect();
    output?.stream.getTracks().forEach(track => track.stop());
    void context.close().catch(() => { /* silent-ok: audio tracks already stopped */ });
  };
  const deliver = () => {
    if (delivered || !stopped || waitingForWords) return;
    delivered = true;
    const file = keep && !failed && bytes ? new Blob(chunks, { type: format.split(";")[0] }) : null;
    chunks.length = 0;
    done(!keep ? undefined : file && topics ? topics.wrap(file) : file);
  };
  const finish = () => {
    if (stopped) return;
    stopped = true;
    release();
    deliver();
  };
  try {
    output = context.createMediaStreamDestination();
    recorder = new MediaRecorder(output.stream, { mimeType: format, audioBitsPerSecond: 48000 });
    recorder.ondataavailable = ({ data }) => {
      if (failed || delivered || !data.size) return;
      bytes += data.size;
      if (bytes <= MAX_AUDIO) chunks.push(data);
      else { failed = true; chunks.length = 0; }
    };
    recorder.onerror = () => { failed = true; };
    recorder.onstop = () => {
      if (!closed) failed = true;
      else finish();
    };
  } catch (error) { release(); throw error; }
  const ready = context.resume().then(() => context.state === "running", () => false);
  const add = (stream: MediaStream) => {
    if (closed) return;
    const source = context.createMediaStreamSource(stream);
    source.connect(output);
    sources.push(source);
  };
  return {
    ready,
    start(mic: MediaStream) {
      add(mic);
      started = context.currentTime;
      recorder.start(1000);
    },
    remote: add,
    note(delta: string, startMs?: number) {
      if (!topics || delivered) return;
      const elapsed = (stoppedAt ?? context.currentTime) - started - paused;
      // Server timing is approximate. Fall back to a short lead-in when it
      // is absent or out of step with the local audio clock.
      const at = (startMs ?? NaN) / 1000 - paused;
      topics.note(delta, at >= 0 && at <= elapsed && elapsed - at < 8 ? at : elapsed - 1);
    },
    pause() {
      if (recorder.state !== "recording") return;
      recorder.pause();
      stoppedAt = context.currentTime;
      topics?.flush();
    },
    resume() {
      if (recorder.state === "paused") {
        recorder.resume();
        paused += context.currentTime - (stoppedAt ?? context.currentTime);
        stoppedAt = undefined;
      }
      if (context.state !== "running") void context.resume().catch(() => { failed = true; });
    },
    stop(save: boolean, finalising = false) {
      // Stop audio immediately. The voice connection calls stop again on
      // close (bounded to 8s) after draining any last dealer fragments.
      if (closed) {
        if (!finalising) { waitingForWords = false; deliver(); }
        return;
      }
      closed = true;
      stoppedAt ??= context.currentTime;
      waitingForWords = !!topics && save && finalising;
      keep = save;
      if (recorder.state === "inactive") { finish(); return; }
      // Wait for the final dataavailable event before constructing the one file.
      watchdog = setTimeout(() => { failed = true; finish(); }, 5000);
      try { recorder.stop(); } catch { failed = true; finish(); }
    },
  };
}
