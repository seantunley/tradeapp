/** Count the visible wait for a selected photo, including an instant hit. Never time speculative loads.
 * The URI only keys the effect. No URL, gallery position, record identity or photo label leaves this hook.
 */
import { useLayoutEffect, useRef } from "react";
import { PERF_ENABLED } from "./clientPerformance";
import { startPhase } from "./performancePhases";

function useSelectedPhoto(photo: string | null | undefined, ready: boolean, failed: boolean, attempt: number) {
  const finish = useRef<ReturnType<typeof startPhase> | null>(null);
  useLayoutEffect(() => {
    if (!photo) return;
    finish.current = startPhase("gallery", "photo_wait");
    return () => {
      finish.current?.("cancelled");
      finish.current = null;
    };
  }, [photo, attempt]);
  useLayoutEffect(() => {
    if (failed || ready) {
      finish.current?.(failed ? "failed" : "ok");
      finish.current = null;
    }
  }, [photo, attempt, failed, ready]);
}

// Build-time constant, as with useScreenPerformance. Disabled builds install no listeners.
function useDisabledPhoto(_photo: string | null | undefined, _ready: boolean, _failed: boolean, _attempt: number) {}
export const usePhotoWait = PERF_ENABLED ? useSelectedPhoto : useDisabledPhoto;
