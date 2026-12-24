/**
 * The alert centre (#449): every notification the dealer was sent, kept 90 days on the server whatever their push and
 * email switches say. One unread count for the whole app (the sidebar item and the phone bell), read with one small
 * request when the app starts, comes back to the front, receives a push, opens the panel, or signs in as someone else
 * or for another dealership; never on a timer. An answer that arrives after the session changed is dropped: it was
 * someone else's count (review of #1288).
 */
import { useEffect, useSyncExternalStore } from "react";

import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { onAppVisible } from "@/src/utils/appVisible";

export type Alert = {
  id: string; kind: string; title: string; message: string; action_url?: string | null; created_at: string; read: boolean;
};
/** `next`: the cursor for the following page, or null on the last one. */
export type AlertPage = { items: Alert[]; unread: number; next: string | null };

let unread = 0;
const listeners = new Set<() => void>();
const set = (n: number) => {
  if (n === unread) return;
  unread = n;
  listeners.forEach(fn => fn());
};
subscribeAuthGeneration(() => set(0));  // another sign-in or dealership: not their count

let readGen = -1;  // the session the count was last asked for: a badge mounting later in it does not ask again (#1345)
let epoch = 0;  // bumped by each read and when the last badge goes: only the newest read may publish or clear (#1346)

/** The count that came with this session (#1444): the first badge does not ask again. */
export function seedUnread(n: number) {
  epoch++;
  readGen = authGeneration();
  set(n);
}

export async function refreshUnread(): Promise<void> {
  const gen = authGeneration();
  const mine = ++epoch;
  readGen = gen;
  try {
    const r = await apiFetch("/api/alerts/unread") as { unread?: number };
    if (gen === authGeneration() && mine === epoch) set(typeof r?.unread === "number" ? r.unread : 0);
  } catch {
    // silent-ok: the badge keeps its last count and is read again at the next focus, push or badge mount
    if (mine === epoch && readGen === gen) readGen = -1;
  }
}

export async function loadAlerts(before?: string | null): Promise<AlertPage> {
  const gen = authGeneration();
  const r = await apiFetch("/api/alerts" + (before ? `?before=${encodeURIComponent(before)}` : "")) as AlertPage;
  if (gen === authGeneration()) set(r.unread);
  return r;
}

/** The ones given (unread ones only), or every unread one. The count drops at once; the server's count then replaces
 * it, or, if the write fails in the same session, the old count comes back and the error goes to the caller. */
export async function markRead(ids?: string[]): Promise<void> {
  const gen = authGeneration();
  const before = unread;
  set(ids ? Math.max(0, unread - ids.length) : 0);
  try {
    const r = await apiFetch("/api/alerts/read", { method: "POST", body: JSON.stringify(ids ? { ids } : {}) }) as { unread: number };
    if (gen === authGeneration()) set(r.unread);
  } catch (e) {
    if (gen === authGeneration()) set(before);
    throw e;
  }
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** The unread count across all alerts, not only the ones loaded; no reads of its own. */
export const useUnreadCount = (): number => useSyncExternalStore(subscribe, () => unread, () => unread);

let badges = 0;  // mounted users of useUnreadAlerts: they share one focus and push watch
let stopWatch: (() => void) | null = null;
function watch(): () => void {
  const stop = onAppVisible(() => void refreshUnread());
  const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
  const onMessage = (e: MessageEvent) => { if (e.data?.type === "tradeapp-push") void refreshUnread(); };
  sw?.addEventListener?.("message", onMessage);
  return () => { stop(); sw?.removeEventListener?.("message", onMessage); };
}

/** The unread count. However many badges are on screen (the sidebar, each screen's top bar), it is read once: by the
 * first one, after each change of session or dealership, on focus and on a push (the service worker's message). */
export function useUnreadAlerts(): number {
  const gen = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  useEffect(() => { if (readGen !== gen) void refreshUnread(); }, [gen]);
  useEffect(() => {
    if (++badges === 1) stopWatch = watch();
    // The last badge gone: nothing hears focus or pushes until the next one mounts, so that one reads again (review of #1346).
    return () => { if (--badges === 0) { stopWatch?.(); stopWatch = null; readGen = -1; epoch++; } };
  }, []);
  return useUnreadCount();
}
