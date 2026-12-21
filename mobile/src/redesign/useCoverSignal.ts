import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { useChangeWatch, type ChangeChannel } from "./useChangeWatch";

/** Recheck on return, or when a change happened after the displayed read started.
 * A read already in flight gets to finish. Keep the newest missed signal until a
 * healthy tick can service it, with bounded retries for transient failures. */
export function useCoverSignal(key: string | null, channel: ChangeChannel,
  check: (version: string | null) => Promise<"done" | "busy" | "retry">) {
  const latest = useRef(check);
  useEffect(() => { latest.current = check; });
  const visit = useRef<string | null>(null);
  const due = useRef<{ version: string | null; tries: number } | null>(null);
  const attempt = useCallback(async (item: NonNullable<typeof due.current>) => {
    due.current = item;
    const result = await latest.current(item.version);
    if (due.current !== item) return;
    if (result === "done" || (result === "retry" && ++item.tries >= 3)) due.current = null;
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
    });
    return () => { listener.remove(); due.current = null; };
  }, [key, notify]));
  useChangeWatch(notify, !!key, healthy => {
    if (healthy && due.current) void attempt(due.current);
  }, true, channel);
}
