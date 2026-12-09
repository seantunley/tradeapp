/** Invalidation hints only, never private payloads. Store invalidation happens before focused refresh callbacks. */
import { authGeneration } from "@/src/context/authGeneration";
type Mode = "stale" | "clear";
const invalidators = new Set<(mode: Mode) => void>();
const refreshers = new Set<() => void>();
export function subscribeListInvalidation(fn: (mode: Mode) => void) {
  invalidators.add(fn); return () => { invalidators.delete(fn); };
}
export function subscribeLocalListRefresh(fn: () => void) {
  refreshers.add(fn); return () => { refreshers.delete(fn); };
}
export function invalidateListReads(mode: Mode, generation: number, local = false) {
  if (generation !== authGeneration()) return;
  invalidators.forEach((fn) => fn(mode));
  if (local) refreshers.forEach((fn) => fn());
}
/** Only committed writes to the cars/covers represented by these projections. Never GETs or unrelated preferences. */
export function listMutation(path: string, method: string) {
  const p = path.split("?")[0];
  if (method === "POST" && p === "/api/submissions") return true;
  if ((method === "PUT" || method === "DELETE") && /^\/api\/cover\/saved-cars\/[^/]+$/.test(p)) return true;
  if ((method === "POST" || method === "DELETE") && /^\/api\/cover\/submissions\/[^/]+\/decline$/.test(p)) return true;
  if (method === "PATCH" && /^\/api\/submissions\/[^/]+\/(deal|identity|license-disk)$/.test(p)) return true;
  return method === "POST" && /^\/api\/submissions\/[^/]+\/(resubmit|covers(?:\/[^/]+\/decline)?|transfer-to-stock|untransfer-from-stock)$/.test(p);
}
export function committedListMutation(path: string, method: string, generation: number) {
  if (process.env.EXPO_PUBLIC_SHARED_LISTS === "true" && listMutation(path, method)) invalidateListReads("stale", generation, true);
}
