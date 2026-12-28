import { AppState, Platform } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { offline } from "@/src/utils/connection";
import { guardWork } from "@/src/utils/unsavedWork";
import type { DraftWriter } from "./draftCheckpoint";

/** The form closed or took another car before its last changes were saved (#1499): they still go to its own draft. Tried
 * at once, then whenever the app is back online or in front, and ever more slowly, until they are saved, the draft
 * turns out changed elsewhere, or the session ends. In this app's memory only, like the form itself. */
export function finishDraft(writer: DraftWriter, data: Parameters<DraftWriter["save"]>[0],
  location?: Parameters<DraftWriter["save"]>[1], waitMs = 10_000) {
  let busy = false, over = false, told = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const web = Platform.OS === "web" && typeof window !== "undefined" ? window : null;
  const release = guardWork(() => !over);
  const stop = () => { over = true; release(); clearTimeout(timer); sub.remove(); web?.removeEventListener("online", attempt); };
  const attempt = async () => {
    if (busy || over) return;
    if (!writer.live()) { stop(); return; }
    busy = true;
    clearTimeout(timer);
    try {
      if (offline()) throw new Error("offline");
      await writer.save(data, location);
      stop();
      if (told) toast.success("Draft saved", "The vehicle you left unfinished is in Saved drafts.");
    } catch (error: any) {
      if (!writer.live()) stop();
      else if (error?.status === 404 || error?.status === 409) {
        stop();
        toast.warning("Your last changes weren’t saved", "The draft you left was changed or deleted somewhere else. Check Saved drafts.");
      } else {
        if (!told) toast.warning("The vehicle you left isn’t saved yet", "Keep TradeApp open. It goes to Saved drafts as soon as the connection is back.");
        told = true;
        timer = setTimeout(attempt, waitMs);
        waitMs = Math.min(waitMs * 2, 300_000);
      }
    } finally { busy = false; }
  };
  const sub = AppState.addEventListener("change", (state) => { if (state === "active") void attempt(); });
  web?.addEventListener("online", attempt);
  const first = attempt();
  const id = writer.snapshot()?.id;
  if (id) {
    finishing.set(id, first);
    void first.then(() => { if (finishing.get(id) === first) finishing.delete(id); });
  }
}

const finishing = new Map<string, Promise<void>>();
/** Opening the same draft again waits for its last changes to be tried first, so it opens with them. */
export const draftFinishing = (id: string) => finishing.get(id);
