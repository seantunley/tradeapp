/**
 * Opening a tapped notification. A notification carries only an event id; what it opens comes from the server with the
 * current session, so a notification for another account opens nothing (#37 RR-7). A tap with no session (signed out
 * as the session ran out, the app on the sign-in screen) is kept on the device for a day and opened right after the
 * next sign-in, if it belongs to that account. Signing out on purpose still stops notifications (AuthContext.logout).
 */
import { apiFetch } from "@/src/api";
import { storage } from "@/src/utils/storage";

const KEY = "tradeapp.push.pendingOpen";
export const KEEP_MS = 24 * 60 * 60 * 1000;

type Pending = { id: string; at: number };

/** Open what `eventId` points to, through `go` (a path in the app, or a full URL). No session or no answer: kept
 *  for after sign-in. Not this account's, or gone: dropped. */
export async function openPushEvent(eventId: unknown, go: (url: string) => void): Promise<void> {
  if (!eventId) return;
  const id = String(eventId);
  try {
    const ev: any = await apiFetch(`/api/push/events/${encodeURIComponent(id)}`);
    await storage.removeItem(KEY);
    if (typeof ev?.action_url === "string" && ev.action_url) go(ev.action_url);
  } catch (e: any) {
    if (e?.status === 401 || !e?.status) {
      await storage.setItem(KEY, JSON.stringify({ id, at: Date.now() } satisfies Pending)); // after sign-in
    } else {
      await storage.removeItem(KEY); // 403/404: not for this account, or no longer there
    }
  }
}

/** Right after a sign-in: open the notification tapped while signed out, if any and not older than a day. */
export async function openPendingPushEvent(go: (url: string) => void): Promise<void> {
  const raw = await storage.getItem<string>(KEY, "");
  if (!raw) return;
  await storage.removeItem(KEY); // one try: a second failure is kept again by openPushEvent
  let pending: Pending | null = null;
  try { pending = JSON.parse(raw); } catch { /* unreadable: dropped */ }
  if (!pending?.id || typeof pending.at !== "number" || Date.now() - pending.at > KEEP_MS) return;
  await openPushEvent(pending.id, go);
}
