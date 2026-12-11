/** First usable committed content and explicitly labelled frame approximations.
 * Direct/deep links have focus-to-frame timing; measured navigation intents use their own start.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useFocusEffect } from "expo-router";
import { authGeneration } from "@/src/context/authGeneration";
import { clock, PERF_ENABLED, recordPerf, type Target } from "./clientPerformance";
import { takeNavigation, recordFirstAuthenticatedContent, type Attempt } from "./navigationPerformance";

type Visit = { at: number; generation: number; warm: boolean; settled: boolean; framed: boolean; intent: Attempt | null; frame?: number };

function useMeasuredScreen(target: Target, ready: boolean, failed = false) {
  const latest = useRef({ ready, failed });
  useLayoutEffect(() => { latest.current = { ready, failed }; }, [ready, failed]);
  const active = useRef<Visit | null>(null);
  const settle = useCallback(() => {
    const f = active.current;
    if (!f || f.settled || (!latest.current.ready && !latest.current.failed)) return;
    if (f.generation !== authGeneration()) return;
    f.settled = true;
    const cohort = f.warm ? "warm" : "first";
    const outcome = latest.current.ready ? "ok" : "failed";
    recordPerf("screen", target, cohort, outcome, f.at, f.generation);
    if (!f.warm) recordPerf("phase", target, "visible_loading", outcome, f.at, f.generation);
    const finish = () => {
      if (active.current !== f || f.framed || f.generation !== authGeneration()) return;
      f.framed = true;
      if (typeof requestAnimationFrame === "function" && outcome === "ok") {
        recordPerf("paint_approx", target, cohort, outcome, f.at, f.generation);
        recordFirstAuthenticatedContent(target, f.generation);
      }
      if (f.intent) recordPerf("navigation", target, cohort, outcome, f.intent.at, f.generation);
    };
    if (outcome === "failed") { finish(); return; }
    // Two frames after a committed render: an approximation on web and native, not measured raster paint.
    if (typeof requestAnimationFrame === "function") {
      f.frame = requestAnimationFrame(() => { f.frame = requestAnimationFrame(finish); });
    } else {
      // No supported frame callback: report the commit only, not a fabricated paint or successful intent-to-paint.
      f.framed = true;
      if (f.intent) recordPerf("navigation", target, cohort, "cancelled", f.intent.at, f.generation);
    }
  }, [target]);
  useFocusEffect(useCallback(() => {
    const f: Visit = { at: clock(), generation: authGeneration(), warm: latest.current.ready, settled: false, framed: false, intent: takeNavigation(target) };
    active.current = f;
    settle();
    return () => {
      if (f.frame !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(f.frame);
      if (!f.settled) recordPerf("screen", target, f.warm ? "warm" : "first", "cancelled", f.at, f.generation);
      if (!f.settled && !f.warm) recordPerf("phase", target, "visible_loading", "cancelled", f.at, f.generation);
      if (!f.framed && f.intent) recordPerf("navigation", target, f.warm ? "warm" : "first", "cancelled", f.intent.at, f.generation);
      if (active.current === f) active.current = null;
    };
  }, [target, settle]));
  useEffect(settle, [ready, failed, settle]);
}

// PERF_ENABLED is fixed at module initialization (Expo build-time flag); disabled builds install no focus listeners.
function useDisabledScreen(_target: Target, _ready: boolean, _failed = false) {}
export const useScreenPerformance = PERF_ENABLED ? useMeasuredScreen : useDisabledScreen;
