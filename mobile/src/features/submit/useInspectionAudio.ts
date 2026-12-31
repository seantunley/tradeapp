import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { apiFetch } from "@/src/api";
import { currentAvaFeatures } from "@/src/features/ava/settings";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import type { InspectionMode } from "./guidedInspection";
import { clipId, createRecording, MAX_CLIPS, recordingFormat, type Capture } from "./inspectionRecording";

type Pending = { file: Blob; mode: InspectionMode; headers: Record<string, string> };
type State = { recording?: boolean; saving?: boolean; pending?: Pending; error?: string };

/** One in-memory clip awaiting upload at most. Drafts and submits only carry IDs. */
export function useInspectionAudio(epoch: { current: number }, ids: string[],
  setIds: Dispatch<SetStateAction<string[]>>, dealership: () => Record<string, string> | null) {
  const [state, set] = useState<State>({});
  const [filling, setFilling] = useState(false);
  const generation = authGeneration();
  const form = epoch.current;
  // Reset before the next vehicle paints so there is never a retry button for the previous car.
  const scope = generation + ":" + form;
  const [previousScope, setScope] = useState(scope);
  if (previousScope !== scope) {
    setScope(scope);
    setFilling(false);
    set({});
  }
  const life = useRef<AbortController | null>(null);
  const running = useRef(false);
  useLayoutEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    running.current = false;
    const cancel = () => controller.abort();
    const unsubscribe = subscribeAuthGeneration(cancel);
    return () => { unsubscribe(); cancel(); };
  }, [form, generation]);
  const valid = (session: AbortController) => !session.signal.aborted && session === life.current &&
    generation === authGeneration() && form === epoch.current;
  const upload = async (pending: Pending, session: AbortController) => {
    if (!valid(session) || running.current) return;
    running.current = true;
    set({ saving: true });
    const controller = new AbortController();
    const stop = () => controller.abort();
    session.signal.addEventListener("abort", stop);
    const timer = setTimeout(stop, 90_000);
    try {
      const { id } = await apiFetch("/api/inspection/recordings?mode=" + pending.mode, {
        method: "POST", generation, signal: controller.signal, body: pending.file,
        headers: { "Content-Type": pending.file.type, ...pending.headers },
      });
      if (!valid(session)) return;
      if (!clipId(id)) throw new Error("Invalid recording receipt");
      setIds(old => old.includes(id) ? old : [...old, id]);
      set({});
    } catch {
      if (valid(session)) set({ pending, error: "Recording not saved. Retry before leaving this car." });
    } finally {
      clearTimeout(timer);
      session.signal.removeEventListener("abort", stop);
      if (valid(session)) running.current = false;
    }
  };
  const [format] = useState(recordingFormat);
  const full = ids.length >= MAX_CLIPS;
  const capture: Capture | undefined = !format || full || state.pending || state.saving ? undefined : mode => {
    const session = life.current;
    const headers = dealership();
    if (!session || !valid(session) || !headers || running.current) throw new Error("Check the vehicle and dealership.");
    const recorder = createRecording(format, file => {
      if (!valid(session)) return;
      running.current = false;
      if (!file) set(file === undefined ? {} : { error: "Recording failed. Your observations can still be saved." });
      else void upload({ mode, headers, file }, session);
    }, currentAvaFeatures().recording_intelligence);
    running.current = true;
    set({ recording: true });
    return recorder;
  };
  const pending = state.pending;
  return {
    capture, recording: !!state.recording, saving: !!state.saving,
    setFilling, blocked: !!(filling || state.recording || state.saving || pending),
    retry: pending ? () => { if (life.current) void upload(pending, life.current); } : undefined,
    discard: () => { if (!running.current) set({}); },
    error: state.error || (full ? "This inspection already has 12 recordings." :
      !format ? "This browser can’t record an inspection. Use a supported phone browser or fill in the form." : ""),
  };
}
