/** Focus-to-first-usable React commit (not click-to-paint). Distinguishes first visit from retained data. */
import { useCallback, useEffect, useRef } from "react";
import { useFocusEffect } from "expo-router";
import { authGeneration } from "@/src/context/authGeneration";
import { clock, PERF_ENABLED, recordPerf, type Target } from "./clientPerformance";

export function useScreenPerformance(target: Target, ready: boolean, failed = false) {
  const latest = useRef({ ready, failed });
  useEffect(() => { latest.current = { ready, failed }; }, [ready, failed]);
  const active = useRef<{ at: number; generation: number; warm: boolean; done: boolean } | null>(null);
  const settle = useCallback(() => {
    const f = active.current;
    if (!f || f.done || (!latest.current.ready && !latest.current.failed)) return;
    f.done = true;
    recordPerf("screen", target, f.warm ? "warm" : "first", latest.current.failed ? "failed" : "ok", f.at, f.generation);
  }, [target]);
  useFocusEffect(useCallback(() => {
    if (!PERF_ENABLED) return;
    const f = { at: clock(), generation: authGeneration(), warm: latest.current.ready, done: false };
    active.current = f;
    settle();
    return () => {
      if (!f.done) recordPerf("screen", target, f.warm ? "warm" : "first", "cancelled", f.at, f.generation);
      if (active.current === f) active.current = null;
    };
  }, [target, settle]));
  useEffect(settle, [ready, failed, settle]);
}
