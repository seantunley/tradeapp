import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { useChangeWatch, type ChangeChannel } from "./useChangeWatch";

/** Recheck on return, or when a change happened after the displayed read started.
 * A read already in flight gets to finish. Keep the newest missed signal until a
 * short retry can service it, without waiting for the next stream heartbeat. */
export function useCoverSignal(key: string | null, channel: ChangeChannel,
  check: (version: string | null) => Promise<"done" | "busy" | "retry">) {
  const latest = useRef(check);
  useEffect(() => { latest.current = check; });
  const visit = useRef<string | null>(null);
  const due = useRef<{ version: string | null; tries: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const attempt = useCallback(async function run(item: NonNullable<typeof due.current>) {
    clearTimeout(timer.current);
    due.current = item;
    const result = await latest.current(item.version);
    if (due.current !== item) return;
    if (result === "done" || (result === "retry" && ++item.tries >= 3)) due.current = null;
    else timer.current = setTimeout(() => {
      if (due.current === item && AppState.currentState === "active") void run(item);
    }, result === "busy" ? 150 : 1000 * item.tries);
  }, []);
  const notify = useCallback((version: string | null) => {
    void attempt({ version, tries: 0 });
  }, [attempt]);
  useFocusEffect(useCallback(() => {
    if (!key) { visit.current = null; return; }
    if (visit.current === key) notify(null);
    visit.current = key;
    const listener = AppState.addEventListener("change", state => {
      if (state === "active") notify(null);
      else { clearTimeout(timer.current); due.current = null; }
    });
    return () => { listener.remove(); clearTimeout(timer.current); due.current = null; };
  }, [key, notify]));
  useChangeWatch(notify, !!key, undefined, true, channel);
}
