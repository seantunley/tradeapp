import { apiFetch, committedWriteVersion } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { readDealerList } from "./listThumbnails";
import type { Filter, Row } from "./board";
import { startPhase, phaseOutcome } from "@/src/utils/performancePhases";

export const VEHICLES = "/api/submissions/my?cover_activity=1&pictures=0"; // ListPhoto asks for those on screen
export const DASHBOARD_VEHICLES = "/api/submissions/my?dashboard=1&totals=1";
type VehicleList = { submissions: Row[]; truncated: boolean; changeVersion?: string | null; totals?: Record<string, number>;
  facets?: Record<Filter, number>; next?: number | null };
type Flight = { path: string; generation: number; writeVersion: number; controller: AbortController; readers: number; result: Promise<VehicleList> };
let current: Flight | null = null;

function cancelled() {
  return Object.assign(new Error("Vehicle list read cancelled"), { name: "AbortError" });
}

/** Share only an in-flight read. The next visit or an explicit refresh can always read fresh rows. */
export function readMyVehicles(signal: AbortSignal, automatic: boolean, path = VEHICLES) {
  if (signal.aborted) return Promise.reject(cancelled());
  const generation = authGeneration();
  // A board may join Home's complete read. A partial or filtered page cannot answer a complete-list request.
  if (!current || (current.path !== path && (current.path !== VEHICLES || path === DASHBOARD_VEHICLES)) ||
    current.generation !== generation || current.writeVersion !== committedWriteVersion || !automatic) {
    const controller = new AbortController();
    const unsubscribe = subscribeAuthGeneration(() => controller.abort());
    // The text-only dashboard has no thumbnail keys to send or reconcile.
    const request = path === DASHBOARD_VEHICLES
      ? apiFetch(path, { signal: controller.signal, generation })
      : readDealerList(path, "front_photo", controller.signal);
    const result = request
      .then(response => ({ submissions: Array.isArray(response) ? response : response?.submissions ?? [],
        truncated: !!response?.truncated, changeVersion: response?.change_version,
        ...(response?.totals ? { totals: response.totals } : {}),
        ...(response?.facets ? { facets: response.facets, next: response.next_offset ?? null } : {}) }))
      .finally(() => {
        unsubscribe();
        if (current === flight) current = null;
      });
    const flight: Flight = { path, generation, writeVersion: committedWriteVersion, controller, readers: 0, result };
    current = flight;
  }
  const flight = current;
  const finish = startPhase("submissions", flight.readers ? "list_joined" : "list_started");
  flight.readers++;
  return new Promise<VehicleList>((resolve, reject) => {
    let pending = true;
    function release() {
      if (!pending) return false;
      pending = false;
      signal.removeEventListener("abort", abort);
      flight.readers--;
      return true;
    }
    function abort() {
      if (!release()) return;
      finish("cancelled");
      if (!flight.readers) {
        if (current === flight) current = null;
        flight.controller.abort();
      }
      reject(cancelled());
    }
    signal.addEventListener("abort", abort, { once: true });
    flight.result.then(value => {
      if (!release()) return;
      if (generation !== authGeneration() || flight.controller.signal.aborted) {
        finish("cancelled");
        reject(cancelled());
      } else {
        finish("ok");
        resolve(value);
      }
    }, error => {
      if (release()) {
        finish(phaseOutcome(error, signal));
        reject(error);
      }
    });
  });
}
