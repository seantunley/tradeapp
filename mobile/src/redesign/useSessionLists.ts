/** Exact-list adapter. In-memory opt-in; no generic fetch caching or durable storage.
 * The queue with ?visit=1 has a different contract and must never use this resource.
 */
import { useCallback, useSyncExternalStore } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { useAuth, type User } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { SessionReadStore, readCancelled } from "./sessionReadStore";
import { readPermissions } from "@/src/context/readPermissions";

export const sharedListsEnabled = () => process.env.EXPO_PUBLIC_SHARED_LISTS === "true";
type Path = "/api/submissions/my" | "/api/cover/submissions";
export type ListReply = { submissions: Record<string, any>[]; truncated?: boolean } | Record<string, any>[];
const store = new SessionReadStore<ListReply>();
subscribeAuthGeneration(() => store.clear());

export function readScope(user: User | null, acting: string | null, generation: number) {
  return JSON.stringify([generation, acting, readPermissions(user)]);
}
export function useReadScope() {
  const { user } = useAuth();
  const acting = useActingDealership();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  return { scope: readScope(user, acting, generation), generation, authenticated: !!user?.id && user.active !== false };
}
export function useSessionList(path: Path) {
  const { scope, generation, authenticated } = useReadScope();
  const enabled = sharedListsEnabled() && authenticated;
  const key = JSON.stringify([scope, path]);
  const get = useCallback(() => enabled ? store.peek(key) : null, [enabled, key]);
  const snapshot = useSyncExternalStore(store.subscribe, get, get);
  const read = useCallback((signal?: AbortSignal, force = false): Promise<ListReply> => {
    if (!authenticated && sharedListsEnabled()) return Promise.reject(readCancelled());
    if (!enabled) return apiFetch(path, { signal, generation });
    if (generation !== authGeneration()) return Promise.reject(readCancelled());
    return store.read(key, async (s) => {
      const result = await apiFetch(path, { signal: s, generation });
      if (s.aborted || generation !== authGeneration()) throw readCancelled();
      if (!Array.isArray(result) && !Array.isArray(result?.submissions)) throw new Error("Invalid list response");
      return result;
    }, signal, force);
  }, [enabled, authenticated, key, path, generation]);
  return { enabled, snapshot, read, scope, generation };
}
export const rowsOf = (r: ListReply | null | undefined) => Array.isArray(r) ? r : r?.submissions ?? [];
export const cutOf = (r: ListReply | null | undefined) => !Array.isArray(r) && !!r?.truncated;
