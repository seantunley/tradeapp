/** Measure real existing work; no requests, timers, or payload/URL labels are added. */
import { authGeneration } from "@/src/context/authGeneration";
import { clock, PERF_ENABLED, recordPerf, type Outcome, type Target } from "./clientPerformance";
export function startPhase(target: Target, cohort: "background" | "optional" | "image_load" | "list_started" | "list_joined"
  | "pdf_headers" | "pdf_ready" | "viewer_load" | "photo_wait") {
  if (!PERF_ENABLED) return (_outcome: Outcome) => {};
  const generation = authGeneration();
  const start = clock();
  let done = false;
  return (outcome: Outcome) => {
    if (done) return;
    done = true;
    recordPerf("phase", target, cohort, outcome, start, generation);
  };
}
export function phaseOutcome(error: any, signal?: AbortSignal): Outcome {
  return signal?.aborted || error?.name === "AbortError" || error?.cancelled ? "cancelled" :
    error?.status === 401 || error?.status === 403 || error?.status === 404 ? "refused" : "failed";
}
export async function measurePhase<T>(target: Target, cohort: "background" | "optional", signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (!PERF_ENABLED) return work();
  const finish = startPhase(target, cohort);
  try {
    const value = await work();
    finish(signal?.aborted ? "cancelled" : "ok");
    return value;
  } catch (error) {
    finish(phaseOutcome(error, signal));
    throw error;
  }
}
