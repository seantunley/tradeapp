/**
 * The alert centre (#449): every notification the dealer was sent, kept 90 days on the server whatever their push and
 * email switches say. One unread count for the whole app (the sidebar item and the phone bell), read with one small
 * request when the app starts, comes back to the front, receives a push, or opens the panel; never on a timer.
 */
import { useEffect, useSyncExternalStore } from "react";

import { apiFetch } from "@/src/api";
import { subscribeAuthGeneration } from "@/src/context/authGeneration";
import { onAppVisible } from "@/src/utils/appVisible";

export type Alert = {
  id: string; kind: string; title: string; message: string; action_url?: string | null; created_at: string; read: boolean;
};
export type AlertPage = { items: Alert[]; unread: number; more: boolean };

let unread = 0;
const listeners = new Set<() => void>();
const set = (n: number) => {
  if (n === unread) return;
  unread = n;
  listeners.forEach(fn => fn());
};
subscribeAuthGeneration(() => set(0));  // another sign-in: not their count

export async function refreshUnread(): Promise<void> {
  try {
    const r = await apiFetch("/api/alerts/unread") as { unread?: number };
    set(typeof r?.unread === "number" ? r.unread : 0);
  } catch {
    // silent-ok: the badge keeps its last count and is read again at the next focus or push
  }
}

export async function loadAlerts(before?: string): Promise<AlertPage> {
  const r = await apiFetch("/api/alerts" + (before ? `?before=${encodeURIComponent(before)}` : "")) as AlertPage;
  set(r.unread);
  return r;
}

/** The ones given (unread ones only), or every unread one. The count drops at once; the server's count then replaces
 * it, or, if the write fails, the old count comes back and the error goes to the caller. */
export async function markRead(ids?: string[]): Promise<void> {
  const before = unread;
  set(ids ? Math.max(0, unread - ids.length) : 0);
  try {
    const r = await apiFetch("/api/alerts/read", { method: "POST", body: JSON.stringify(ids ? { ids } : {}) }) as { unread: number };
    set(r.unread);
  } catch (e) {
    set(before);
    throw e;
  }
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** The unread count across all alerts, not only the ones loaded; no reads of its own. */
export const useUnreadCount = (): number => useSyncExternalStore(subscribe, () => unread, () => unread);

/** The unread count. The first user on screen starts the reads on focus and on a push (the service worker's message). */
export function useUnreadAlerts(): number {
  useEffect(() => {
    void refreshUnread();
    const stop = onAppVisible(() => void refreshUnread());
    const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    const onMessage = (e: MessageEvent) => { if (e.data?.type === "tradeapp-push") void refreshUnread(); };
    sw?.addEventListener?.("message", onMessage);
    return () => { stop(); sw?.removeEventListener?.("message", onMessage); };
  }, []);
  return useUnreadCount();
}
