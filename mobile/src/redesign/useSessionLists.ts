/** Exact-list adapter. In-memory opt-in; no generic fetch caching or durable storage.
 * The queue with ?visit=1 has a different contract and must never use this resource.
 */
import { useCallback, useSyncExternalStore } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { useAuth, type User } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { SessionReadStore, readCancelled, DETAIL_MAX_ENTRY_BYTES, type ReadSnapshot } from "./sessionReadStore";
import { resourceAffected, subscribeListInvalidation } from "./listInvalidation";
import { readPermissions } from "@/src/context/readPermissions";

export const sharedListsEnabled = () => process.env.EXPO_PUBLIC_SHARED_LISTS === "true";
type Path = "/api/submissions/board" | "/api/submissions/my" | "/api/cover/submissions" | "/api/cover/mine" | "/api/cover/declined-submissions";
const starts = new WeakMap<object, number>();
export function listReadStarted(value: unknown, fallback: number) {
  return value && typeof value === "object" ? starts.get(value) ?? fallback : fallback;
}
type PreviewPath = `/api/cover/submissions/${string}/preview` | `/api/submissions/${string}/preview`;
const ownerPreviewPath = (id: string): PreviewPath => `/api/submissions/${encodeURIComponent(id)}/preview`;
const previewPath = (id: string): PreviewPath => `/api/cover/submissions/${encodeURIComponent(id)}/preview`;
const previewEnabled = () => sharedListsEnabled() && process.env.EXPO_PUBLIC_PERF_PREFETCH === "true";
function parsePreview(value: any): { submission: Record<string, any> } {
  if (!value?.submission || typeof value.submission.id !== "string") throw new Error("Invalid preview");
  return value;
}
// Mirror the server's explicit preview projection. Never retain unexpected
// full-detail fields or nested media/action grants under a speculative key.
const COVER_PREVIEW_KEYS = new Set(["id", "reference", "make_name", "model_name", "derivative_name",
  "year_registered", "year_of_production", "mileage", "fuel_type", "transmission", "service_history",
  "overall_condition", "mechanical_condition", "cosmetic_condition", "interior_condition",
  "extras_fitted", "marked_panels", "reconditioning_total_zar"]);
const previewScalar = (v: unknown) => (typeof v === "string" && v.length <= 160)
  || (typeof v === "number" && Number.isFinite(v));
export function parseCoverPreview(value: any, id: string) {
  const { submission } = parsePreview(value);
  const valid = (k: string, v: any) => {
    if (!COVER_PREVIEW_KEYS.has(k)) return false;
    if (k === "extras_fitted") return Array.isArray(v) && v.length <= 100 && v.every((x: unknown) => typeof x === "string" && x.length <= 160);
    if (k === "marked_panels") return Array.isArray(v) && v.length <= 100 && v.every((x: any) =>
      x && typeof x === "object" && !Array.isArray(x) && Object.entries(x).every(([key, val]) =>
        key === "microns" ? typeof val === "number" && Number.isFinite(val) :
          (key === "panel" || key === "state") && typeof val === "string" && val.length <= 160));
    return previewScalar(v);
  };
  if (submission.id !== id || !id || Object.entries(submission).some(([k, v]) => !valid(k, v)) ||
      JSON.stringify(submission).length * 2 > DETAIL_MAX_ENTRY_BYTES) throw new Error("Invalid cover preview");
  return { submission };
}
export function readCoverPreview(scope: string, generation: number, id: string, signal: AbortSignal) {
  if (!previewEnabled() || !id || generation !== authGeneration()) return Promise.reject(readCancelled());
  const path = previewPath(id);
  return store.read(JSON.stringify([scope, path]), async (s) => {
    try {
      const result = parseCoverPreview(await apiFetch(path, { signal: s, generation }), id);
      if (result.submission.id !== id || s.aborted || generation !== authGeneration()) throw readCancelled();
      return result;
    } catch (error: any) {
      if (!s.aborted && generation === authGeneration() && [401, 403, 404].includes(error?.status)) store.invalidate(JSON.stringify([scope, path]));
      throw error;
    }
  }, signal);
}
export function useSessionCoverPreview(id: string | null) {
  const parse = useCallback((value: any) => {
    return parseCoverPreview(value, id ?? "");
  }, [id]);
  return useResource(previewPath(id ?? ""), parse, !!id && previewEnabled());
}
/** Explicit owner projection: never permit a full record, media grant or action field into speculative retention. */
const OWNER_PREVIEW_KEYS = new Set(["id", "reference", "make_name", "model_name", "derivative_name", "year_registered", "year_of_production", "mileage"]);
export function parseOwnerPreview(value: any, id: string) {
  const { submission } = parsePreview(value);
  if (submission.id !== id || Object.keys(submission).some((k) => !OWNER_PREVIEW_KEYS.has(k)) ||
      Object.values(submission).some((v) => typeof v !== "string" && typeof v !== "number") ||
      JSON.stringify(submission).length > 4096) throw new Error("Invalid owner preview");
  return { submission };
}
export function readOwnerPreview(scope: string, generation: number, id: string, signal: AbortSignal) {
  if (!previewEnabled() || !id || generation !== authGeneration()) return Promise.reject(readCancelled());
  const path = ownerPreviewPath(id), key = JSON.stringify([scope, path]);
  return store.read(key, async (s) => {
    try {
      const result = parseOwnerPreview(await apiFetch(path, { signal: s, generation }), id);
      if (s.aborted || generation !== authGeneration()) throw readCancelled();
      return result;
    } catch (error: any) {
      if (!s.aborted && generation === authGeneration() && [401, 403, 404].includes(error?.status)) store.invalidate(key);
      throw error;
    }
  }, signal);
}
export function useSessionOwnerPreview(id: string | null) {
  const parse = useCallback((value: any) => parseOwnerPreview(value, id ?? ""), [id]);
  return useResource(ownerPreviewPath(id ?? ""), parse, !!id && previewEnabled());
}
export type MonthSummary = { month: string; as_of: string; submitted: number | null; done: number | null };
export type ListReply = { submissions: Record<string, any>[]; truncated?: boolean; limit?: number; month_summary?: MonthSummary } | Record<string, any>[];
const store = new SessionReadStore<unknown>();
subscribeAuthGeneration(() => store.clear());
subscribeListInvalidation((mode, hint) => mode === "clear" ? store.clear() : store.markStale((key) => resourceAffected(key, hint)));

export function readScope(user: User | null, acting: string | null, generation: number) {
  return JSON.stringify([generation, acting, readPermissions(user)]);
}
export function useReadScope() {
  const { user } = useAuth();
  const acting = useActingDealership();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  return { scope: readScope(user, acting, generation), generation, authenticated: !!user?.id && user.active !== false };
}
type CoreReply = {
  as_of: string;
  mine: ListReply;
  queue: ListReply | null;
  coverage: { submissions_truncated: boolean; queue_truncated: boolean | null; cover_details_pending: boolean; history_complete: boolean };
};
function parseList(value: any): ListReply {
  if (!Array.isArray(value) && !Array.isArray(value?.submissions)) throw new Error("Invalid list response");
  return value;
}
export function parseHomeCore(value: any): CoreReply {
  if (!value || typeof value.as_of !== "string" || !Number.isFinite(Date.parse(value.as_of)) ||
      !value.coverage || typeof value.coverage.submissions_truncated !== "boolean" ||
      typeof value.coverage.cover_details_pending !== "boolean" || typeof value.coverage.history_complete !== "boolean" ||
      (value.coverage.queue_truncated !== null && typeof value.coverage.queue_truncated !== "boolean")) {
    throw new Error("Invalid Home core response");
  }
  const mine = parseList(value.mine);
  const summary = !Array.isArray(mine) ? mine.month_summary : undefined;
  if (summary !== undefined && (!summary || !/^\d{4}-(0[1-9]|1[0-2])$/.test(summary.month) || summary.as_of !== value.as_of ||
      ![summary.submitted, summary.done].every((v) => v === null || (Number.isSafeInteger(v) && v >= 0)))) {
    throw new Error("Invalid Home month summary");
  }
  const queue = value.queue === null ? null : parseList(value.queue);
  if (cutOf(mine) !== value.coverage.submissions_truncated ||
      (queue === null ? value.coverage.queue_truncated !== null : cutOf(queue) !== value.coverage.queue_truncated)) {
    throw new Error("Inconsistent Home coverage");
  }
  return { as_of: value.as_of, mine, queue, coverage: value.coverage };
}
export const homeCoreEnabled = () => process.env.EXPO_PUBLIC_HOME_CORE === "true";

/** Different projections have different keys, even when they contain some of the same vehicles. */
function useResource<T>(path: Path | PreviewPath | "/api/dashboard/home", parse: (value: any) => T, active = true) {
  const { scope, generation, authenticated } = useReadScope();
  const enabled = sharedListsEnabled() && authenticated && active;
  const key = JSON.stringify([scope, path]);
  const get = useCallback(() => enabled ? store.peek(key) as ReadSnapshot<T> | null : null, [enabled, key]);
  const snapshot = useSyncExternalStore(store.subscribe, get, get);
  const read = useCallback(async (signal?: AbortSignal, force = false): Promise<T> => {
    if (!authenticated && (sharedListsEnabled() || path === "/api/dashboard/home")) throw readCancelled();
    const fetchValue = async (s?: AbortSignal) => {
      const started = Date.now();
      let value: any;
      try { value = await apiFetch(path, { signal: s, generation }); }
      catch (error: any) {
        // The legacy endpoint is used only for an explicitly unsupported new
        // route. It is projected to the board contract BEFORE memory retention.
        if (path !== "/api/submissions/board" || ![404, 405].includes(error?.status) || s?.aborted) throw error;
        value = await apiFetch("/api/submissions/my", { signal: s, generation });
      }
      if (s?.aborted || generation !== authGeneration()) throw readCancelled();
      const parsed = parse(value);
      if (parsed && typeof parsed === "object") starts.set(parsed, started);
      return parsed;
    };
    if (!enabled) return fetchValue(signal);
    if (generation !== authGeneration()) throw readCancelled();
    return store.read(key, fetchValue, signal, force) as Promise<T>;
  }, [enabled, authenticated, key, path, generation, parse]);
  const invalidate = useCallback(() => store.invalidate(key), [key]);
  return { enabled, snapshot, read, scope, generation, invalidate };
}
const BOARD_KEYS = ["id", "status", "retracted", "bucket", "reference", "year", "year_registered", "make_name",
  "model_name", "derivative_name", "mileage", "vin", "created_at", "submitted_at", "priced_at", "declined_at",
  "front_photo", "thumbnail", "feed_until", "cover_count", "top_cover_zar", "highest_cover_zar", "can_place_cover"];
export function parseBoard(value: any): ListReply {
  const raw = parseList(value), rows = Array.isArray(raw) ? raw : raw.submissions;
  if (rows.some(row => !row || typeof row.id !== "string" || !row.id)) throw new Error("Invalid board card");
  const submissions = rows.map(row => {
    const out = Object.fromEntries(BOARD_KEYS.filter(k => k in row).map(k => [k, row[k]]));
    const d = row.deal;
    if (d && typeof d === "object" && !Array.isArray(d)) {
      out.deal = Object.fromEntries(["done", "sold_at", "purchased_at", "updated_at", "sale_price_zar"].filter(k => k in d).map(k => [k, d[k]]));
      if (typeof d.buyer?.kind === "string") out.deal.buyer = { kind: d.buyer.kind };
    }
    return out;
  });
  if (Array.isArray(raw)) return submissions;
  if (raw.truncated !== undefined && typeof raw.truncated !== "boolean") throw new Error("Invalid board coverage");
  if (raw.limit !== undefined && (!Number.isSafeInteger(raw.limit) || raw.limit <= 0)) throw new Error("Invalid board limit");
  return { submissions, truncated: raw.truncated, limit: raw.limit };
}
export function useSessionList(path: Path) { return useResource(path, parseList); }
export function useSessionBoard() {
  // Use existing opt-in compact-core rollout as the compatibility gate.
  return useResource(homeCoreEnabled() && sharedListsEnabled() ? "/api/submissions/board" : "/api/submissions/my",
    homeCoreEnabled() && sharedListsEnabled() ? parseBoard : parseList);
}
export function useSessionHomeCore() { return useResource("/api/dashboard/home", parseHomeCore, homeCoreEnabled()); }
export const rowsOf = (r: ListReply | null | undefined) => Array.isArray(r) ? r : r?.submissions ?? [];
export const cutOf = (r: ListReply | null | undefined) => !Array.isArray(r) && !!r?.truncated;

export async function homeCoreOrLegacy(
  read: () => Promise<CoreReply>, fallback: () => Promise<[ListReply, ListReply | null]>,
  agent: boolean, unsupported: () => void,
): Promise<{ source: "core" | "legacy"; mineR: ListReply; queueR: ListReply | null }> {
  try {
    const result = await read();
    if (agent && result.queue === null) throw Object.assign(new Error("Cover access changed; refresh your session."), { status: 403 });
    return { source: "core", mineR: result.mine, queueR: agent ? result.queue : null };
  } catch (error: any) {
    if (error?.status !== 404 && error?.status !== 405) throw error;
    unsupported();
    const [mineR, queueR] = await fallback();
    return { source: "legacy", mineR, queueR };
  }
}
