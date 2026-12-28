import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { dayMonthTime } from "@/src/redesign/format";
import { checkpointValues, type DraftWriter } from "../draftCheckpoint";
import { offline } from "@/src/utils/connection";
import { finishDraft } from "../finishDraft";
import type { SubmitVehicleVM } from "../useSubmitVehicle";

const savedAt = (revision?: string) => revision ? `Saved at ${dayMonthTime(revision).split(" · ").pop()} · Saved drafts` : "";

/** Dealer wizard only. No customer data goes into browser/device storage. */
export function useAutoDraft(vm: SubmitVehicleVM, step: number) {
  const { writer, collectDraftPayload, blank, params, loadedDraftId, draftLocation } = vm;
  const current = useMemo(() => {
    if (!writer) return null;
    const data = collectDraftPayload();
    if (!writer.snapshot() && JSON.stringify(checkpointValues(data, data)) === blank) return null;
    return { token: Symbol(), data, step };
  }, [writer, step, blank, collectDraftPayload]);
  const [result, setResult] = useState<{ token: symbol; message: string } | null>(null);
  const [initial, setInitial] = useState({ writer, token: current?.token });
  if (initial.writer !== writer) setInitial({ writer, token: current?.token });
  const pristine = !!writer?.opened && !writer.interrupted && initial.token === current?.token;
  const last = useRef(step);
  const opening = params?.draft && params.draft !== loadedDraftId ? params.draft : null; // a saved draft being fetched
  const blocked = !!(params?.resubmit_from || vm.resubmitFromId || vm.resubmitLoading || vm.submittedModalOpen || opening);
  const paused = blocked || vm.savingDraft || vm.submitting;
  // What this car's form holds now, for when it closes or takes another car: a new one started, a draft opened (#1499).
  // A draft is asked for first and fills this same form later: the car here is saved as soon as it is asked for.
  const open = useRef<{ writer: DraftWriter; pristine: boolean; data: Parameters<DraftWriter["save"]>[0] } | null>(null);
  useEffect(() => {
    open.current = !current || blocked ? null : { writer, pristine, data: { ...current.data, wizard_step: step } };
  });
  useEffect(() => () => {
    const left = open.current;
    if (!left) return;
    const place = draftLocation();
    if (left.writer.leaves(left.pristine ? null : left.data, place)) finishDraft(left.writer, left.data, place);
  }, [writer, opening, draftLocation]);
  useEffect(() => {
    const changedStep = last.current !== step;
    last.current = step;
    if (!current || paused || !writer.live()) return;
    const setMessage = (message: string) => setResult({ token: current.token, message });
    let active = true;
    let started = pristine, sending = false; // a draft opened and left as it was is saved already
    const save = async () => {
      // Once saved, only for a position that came since: the app may be closed from the background.
      if (!active || sending || !writer.live() || (started && !writer.leaves(null, draftLocation()))) return;
      if (offline()) { setMessage("Offline · Unsaved"); return; }
      started = sending = true;
      setMessage("Saving…");
      try {
        await writer.save({ ...current.data, wizard_step: step }, draftLocation());
        if (active && writer.live()) setMessage(savedAt(writer.snapshot()?.updated_at));
      } catch (error: any) {
        if (!active || !writer.live()) return;
        const stale = error?.status === 409 || error?.status === 404;
        started = stale;
        setMessage(stale ? "Unsaved · Check Saved drafts for changes"
          : offline() ? "Offline · Unsaved" : "Unsaved · Tap Save draft to retry");
      } finally { sending = false; }
    };
    const timer = pristine ? undefined : setTimeout(save, changedStep ? 0 : 1500);
    const sub = AppState.addEventListener("change", () => { void save(); });
    const web = Platform.OS === "web" && typeof window !== "undefined" ? window : null;
    web?.addEventListener("online", save);
    return () => {
      active = false;
      clearTimeout(timer);
      sub.remove();
      web?.removeEventListener("online", save);
    };
  }, [writer, step, paused, current, pristine, draftLocation]);
  if (blocked || !current) return "";
  if (!writer.live()) return "Unsaved · Your sign-in changed";
  if (pristine) return savedAt(writer.snapshot()?.updated_at);
  if (result?.token === current.token) return result.message;
  return offline() ? "Offline · Unsaved" : "Saving…";
}
