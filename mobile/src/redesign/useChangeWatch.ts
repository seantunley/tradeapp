/**
 * New cars and covers without a manual refresh (#332). While the screen has focus, ask the server every WATCH_MS
 * whether anything a list shows has changed (GET /api/changes) and call `onChange` when it has. The server answers from
 * memory, never the database, so this runs in economy mode too and Neon still sleeps.
 *
 * The version is "<server start>.<count>". Each server's count is followed on its own: a reload only when a server
 * already seen counts up, so a restart, or several servers behind a balancer, never reload in a loop.
 */
import { useCallback, useEffect, useRef } from "react";
import { useFocusEffect } from "expo-router";

import { apiFetch } from "@/src/api";

export const WATCH_MS = 5000;

/** True when `version` shows a change since `seen` (updated in place). */
export function changed(seen: Record<string, number>, version: unknown): boolean {
  const m = typeof version === "string" ? /^(\d+)\.(\d+)$/.exec(version) : null;
  if (!m) return false;
  const [, start, n] = m;
  const before = seen[start];
  seen[start] = Number(n);
  return before !== undefined && Number(n) > before;
}

export function useChangeWatch(onChange: () => void, on = true) {
  const latest = useRef(onChange);
  useEffect(() => { latest.current = onChange; });
  useFocusEffect(useCallback(() => {
    if (!on) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const seen: Record<string, number> = {};
    const tick = async () => {
      try {
        const r: any = await apiFetch("/api/changes");
        if (live && changed(seen, r?.version)) latest.current();
      } catch {
        // offline or signed out: the next tick tries again; the screen's own load reports errors
      }
      if (live) timer = setTimeout(tick, WATCH_MS);
    };
    void tick();
    return () => { live = false; clearTimeout(timer); };
  }, [on]));
}
