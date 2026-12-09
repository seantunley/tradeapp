/** Invalidation hints only, never private payloads. Local writes invalidate typed projections;
 * an opaque remote version cannot identify a record, so it conservatively invalidates all. */
import { authGeneration } from "@/src/context/authGeneration";
type Mode = "stale" | "clear";
export type Projection = "home" | "submissions" | "waiting" | "given" | "declined" | "owner_preview" | "cover_preview";
export type MutationHint = { projections: readonly Projection[]; id?: string };
const invalidators = new Set<(mode: Mode, hint?: MutationHint) => void>();
const refreshers = new Set<(hint?: MutationHint) => void>();
export function subscribeListInvalidation(fn: (mode: Mode, hint?: MutationHint) => void) {
  invalidators.add(fn); return () => { invalidators.delete(fn); };
}
export function subscribeLocalListRefresh(fn: (hint?: MutationHint) => void) {
  refreshers.add(fn); return () => { refreshers.delete(fn); };
}
export function affects(hint: MutationHint | undefined, projections?: readonly Projection[]) {
  return !hint || !projections || projections.some((p) => hint.projections.includes(p));
}
export function invalidateListReads(mode: Mode, generation: number, local = false, hint?: MutationHint) {
  if (generation !== authGeneration()) return;
  invalidators.forEach((fn) => fn(mode, mode === "clear" ? undefined : hint));
  if (local) refreshers.forEach((fn) => fn(hint));
}
const ALL: readonly Projection[] = ["home", "submissions", "waiting", "given", "declined", "owner_preview", "cover_preview"];
export function mutationHint(path: string, method: string): MutationHint | undefined {
  const p = path.split("?")[0];
  if (method === "POST" && p === "/api/submissions") return { projections: ALL };
  if ((method === "PUT" || method === "DELETE") && /^\/api\/cover\/saved-cars\/[^/]+$/.test(p)) return { projections: ["waiting"] };
  const decline = /^\/api\/cover\/submissions\/([^/]+)\/decline$/.exec(p);
  if (decline && (method === "POST" || method === "DELETE")) return { projections: ["home", "waiting", "declined", "cover_preview"], id: decline[1] };
  const car = /^\/api\/(?:admin\/)?submissions\/([^/]+)(?:\/(.*))?$/.exec(p);
  if (!car) return;
  const suffix = car[2] ?? "";
  if ((method === "PATCH" && ["deal", "identity", "license-disk", ""].includes(suffix)) ||
      (method === "DELETE" && !suffix) ||
      (method === "POST" && /^(resubmit|covers(?:\/[^/]+\/decline)?|transfer-to-stock|untransfer-from-stock|price|decline|archive|restore)$/.test(suffix))) {
    return { projections: ALL, id: car[1] };
  }
}
export function listMutation(path: string, method: string) { return !!mutationHint(path, method); }
export function committedListMutation(path: string, method: string, generation: number) {
  const hint = mutationHint(path, method);
  if (process.env.EXPO_PUBLIC_SHARED_LISTS === "true" && hint) invalidateListReads("stale", generation, true, hint);
}
/** Keys belong to the resource adapter, not an arbitrary URL cache. Match only named contracts. */
export function resourceAffected(key: string, hint?: MutationHint) {
  if (!hint) return true;
  const [, path] = JSON.parse(key) as [string, string];
  const exact: Record<string, Projection> = {
    "/api/dashboard/home": "home", "/api/submissions/my": "submissions", "/api/submissions/board": "submissions",
    "/api/cover/submissions": "waiting", "/api/cover/mine": "given", "/api/cover/declined-submissions": "declined",
  };
  if (exact[path]) return hint.projections.includes(exact[path]);
  const preview = /^\/api\/(cover\/)?submissions\/([^/]+)\/preview$/.exec(path);
  return !!preview && hint.projections.includes(preview[1] ? "cover_preview" : "owner_preview") && (!hint.id || hint.id === preview[2]);
}
