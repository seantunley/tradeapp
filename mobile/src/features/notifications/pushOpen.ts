/**
 * Opening a tapped notification. A notification carries only an event id; what it opens comes from the server with the
 * current session, so a notification for another account opens nothing (#37 RR-7).
 *
 * Every tap (live, or the one that launched the app) is kept on the device first, then opened once the app is ready:
 * signed in and on an app screen (usePushOpen in RootNavigation). A tap made signed out is opened right after the next
 * sign-in, if it belongs to that account and is under a day old. One kept tap at a time: the newest wins. An event
 * already noted on this device in the last day is not noted again (the live listener and the launch response, or a
 * launch response seen again at the next start); the record is kept on the device, at most 20 events.
 *
 * Every storage step runs in one queue. Navigating needs a claim, made in that queue: the kept tap is still this one,
 * the session is still the one that looked it up, and the app is still ready. Only then is it removed and opened, so a
 * superseded or cleared tap never opens, and a session change opens nothing and loses nothing. Not signed in (401),
 * offline, busy (429) or failing (5xx): kept and tried again at sign-in or when the app returns to the foreground,
 * within the day. Not this account's, or gone (403/404, answered to the current session): dropped. Signing out on
 * purpose drops it (AuthContext.logout). Only the paths the server sends are ever opened.
 */
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { storage } from "@/src/utils/storage";
import { reportCaught } from "@/src/utils/reportError";

const KEY = "tradeapp.push.pendingOpen";
const NOTED_KEY = "tradeapp.push.noted";
export const KEEP_MS = 24 * 60 * 60 * 1000;
const NOTED_MAX = 20;

type Pending = { tap: string; id: string; at: number };
type Noted = { id: string; at: number }[];

let tail: Promise<unknown> = Promise.resolve();
function serial<T>(op: () => Promise<T>): Promise<T> {
  const next = tail.then(op);
  tail = next.catch(() => null);  // silent-ok: the caller gets this promise and its error; this copy only keeps the queue going
  return next;
}

// The storage helpers catch and log their own failures (src/utils/storage): a failure here is a miss, never a throw.
async function readJson<T>(key: string): Promise<T | null> {
  const raw = await storage.getItem<string>(key, "");
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function read(): Promise<Pending | null> {
  const p = await readJson<Pending>(KEY);
  return p && typeof p.tap === "string" && typeof p.id === "string" && typeof p.at === "number" ? p : null;
}

const listeners = new Set<() => void>();

/** Keeps a tap: "kept", "seen" (noted on this device in the last day) or "failed" (couldn't be stored). */
async function keep(id: string): Promise<"kept" | "seen" | "failed"> {
  const result = await serial(async () => {
    const now = Date.now();
    const stored = await readJson<unknown>(NOTED_KEY);
    const noted: Noted = (Array.isArray(stored) ? stored : []).filter(
      (n) => typeof n?.id === "string" && typeof n?.at === "number" && now - n.at >= 0 && now - n.at <= KEEP_MS);
    if (noted.some((n) => n.id === id)) return "seen";
    // The tap first: one that couldn't be stored isn't marked as noted, so it can be reported again.
    const tap = `${now}-${Math.random().toString(36).slice(2)}`;
    if (!(await storage.setItem(KEY, JSON.stringify({ tap, id, at: now } satisfies Pending)))) return "failed";
    await storage.setItem(NOTED_KEY, JSON.stringify([...noted, { id, at: now }].slice(-NOTED_MAX))); // best effort
    return "kept";
  });
  if (result === "kept") listeners.forEach((fn) => fn());
  return result;
}

/** A tapped notification: kept until it can be opened. True if kept (false: no id, already noted, or not stored). */
export async function notePushTap(eventId: unknown): Promise<boolean> {
  return !!eventId && (await keep(String(eventId))) === "kept";
}

type Response = { notification: { request: { content: { data?: unknown } } } } | null;
type Notifier = {
  getLastNotificationResponseAsync: () => Promise<Response>;
  clearLastNotificationResponseAsync?: () => Promise<void>;
};
const eventIdOf = (r: Response) => ((r?.notification.request.content.data as any) || {}).event_id;

/** A notification response (the live listener, or the one that launched the app): kept on the device, then consumed
 *  so it isn't reported again at the next start. Consumed only once kept or already noted, and only while it is still
 *  the last response: a newer tap's response is left for its own listener. */
export async function noteResponse(response: Response, n: Notifier): Promise<void> {
  const id = eventIdOf(response);
  if (!id || (await keep(String(id))) === "failed") return;
  const last = await n.getLastNotificationResponseAsync().catch(reportCaught("read the notification tap", null));
  if (String(eventIdOf(last)) !== String(id)) return;
  await n.clearLastNotificationResponseAsync?.().catch((e) => console.warn("Couldn't clear the notification", e));
}

/** The tap that launched the app. */
export async function noteLaunchTap(n: Notifier): Promise<void> {
  await noteResponse(await n.getLastNotificationResponseAsync().catch(reportCaught("read the notification tap", null)), n);
}

/** A deliberate sign-out: a kept tap never opens for whoever signs in next. */
export const clearPendingPush = () => serial(() => storage.removeItem(KEY));

// Exactly the action_url values the server sends (backend: cover_expiry, saved_searches, weekly_summary,
// admin_submissions, cover, rewards, submission_edits, noc_alerts; /cover/<id> opens the car for the agent who covered it).
// Anything else is not opened.
const SERVER_PATHS = /^\/(cover|history|rewards|status|admin\/rewards|(cover|covers|vehicle)\/[A-Za-z0-9_-]+|support\?ticket=HD-[0-9A-F]{16})$/;

/** The app path a notification may open, or null. */
export function safeTarget(url: unknown): string | null {
  return typeof url === "string" && SERVER_PATHS.test(url) ? url : null;
}

/** In the queue: removes the kept tap if it is still `pending` and `ok()` holds before the read, after it and after
 *  the removal (a change during the removal puts it back). `then` runs in the same tick as that last check, so no
 *  session or route change can come between them. */
const take = (pending: Pending, ok: () => boolean, then: () => void = () => {}) => serial(async () => {
  if (!ok() || (await read())?.tap !== pending.tap || !ok()) return;
  if (!(await storage.removeItem(KEY))) return;
  if (!ok()) {
    await storage.setItem(KEY, JSON.stringify(pending)); // nothing else writes meanwhile: the queue is ours
    return;
  }
  then();
});

let running: Promise<void> | null = null;
let again = false;

/** Opens the kept tap through `go` if there is one and it can be claimed. One at a time: a call while one runs makes
 *  it run once more afterwards. */
export function openPendingPushEvent(go: (url: string) => void, ready: () => boolean = () => true): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await openOnce(go, ready);
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

async function openOnce(go: (url: string) => void, ready: () => boolean) {
  const pending = await serial(read);
  if (!pending) return;
  const age = Date.now() - pending.at;
  if (!(age >= 0 && age <= KEEP_MS)) return take(pending, () => true); // older than a day, or dated in the future
  const generation = authGeneration(); // the session this lookup, and what it opens, belong to
  const current = () => generation === authGeneration();
  let ev: any;
  try {
    ev = await apiFetch(`/api/push/events/${encodeURIComponent(pending.id)}`, { generation });
  } catch (e: any) {
    const status = e?.status;
    // Kept, with its first time: another session by now, signed out, offline, busy or failing. Tried again later.
    if (e?.cancelled || !status || status === 401 || status === 429 || status >= 500) return;
    return take(pending, current); // 403/404 for this session: not this account's, or no longer there
  }
  const target = safeTarget(ev?.action_url);
  if (!target) return take(pending, current);
  // Opened only if still this tap, this session and ready: superseded, cleared or another session opens nothing.
  return take(pending, () => current() && ready(), () => {
    try {
      go(target);
    } catch (e) {
      console.warn("Couldn't open the notification", e);
    }
  });
}

/** RootNavigation: opens the kept tap while `ready` (signed in, on an app screen), and again when another tap is kept,
 *  the account changes or the app returns to the foreground. `ready` is checked again in the claim. */
export function usePushOpen(ready: boolean, userId: string | undefined, go: (url: string) => void) {
  const [wake, setWake] = useState(0);
  const isReady = useRef(false);
  const goRef = useRef(go);
  useEffect(() => {
    isReady.current = ready;
    goRef.current = go;
  });
  useEffect(() => {
    const again = () => setWake((w) => w + 1);
    listeners.add(again);
    const foreground = AppState.addEventListener("change", (s) => { if (s === "active") again(); });
    return () => {
      listeners.delete(again);
      foreground.remove();
    };
  }, []);
  useEffect(() => {
    if (ready) void openPendingPushEvent((url) => goRef.current(url), () => isReady.current);
  }, [ready, userId, wake]);
}
