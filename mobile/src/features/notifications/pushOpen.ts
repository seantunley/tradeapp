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

const KEY = "tradeapp.push.pendingOpen";
const NOTED_KEY = "tradeapp.push.noted";
export const KEEP_MS = 24 * 60 * 60 * 1000;
const NOTED_MAX = 20;

type Pending = { tap: string; id: string; at: number };
type Noted = { id: string; at: number }[];

let tail: Promise<unknown> = Promise.resolve();
function serial<T>(op: () => Promise<T>): Promise<T> {
  const next = tail.then(op);
  tail = next.catch(() => null);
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

/** A tapped notification: kept until it can be opened. True if kept (false: no id, or already noted). */
export async function notePushTap(eventId: unknown): Promise<boolean> {
  if (!eventId) return false;
  const id = String(eventId);
  const kept = await serial(async () => {
    const now = Date.now();
    const noted = ((await readJson<Noted>(NOTED_KEY)) || []).filter((n) => n && now - n.at >= 0 && now - n.at <= KEEP_MS);
    if (noted.some((n) => n.id === id)) return false;
    await storage.setItem(NOTED_KEY, JSON.stringify([...noted, { id, at: now }].slice(-NOTED_MAX)));
    const tap = `${now}-${Math.random().toString(36).slice(2)}`;
    return storage.setItem(KEY, JSON.stringify({ tap, id, at: now } satisfies Pending));
  });
  if (kept) listeners.forEach((fn) => fn());
  return kept;
}

type Response = { notification: { request: { content: { data?: unknown } } } } | null;
type Notifier = {
  getLastNotificationResponseAsync: () => Promise<Response>;
  clearLastNotificationResponseAsync?: () => Promise<void>;
};

/** A notification response (the live listener, or the one that launched the app): kept on the device, then
 *  consumed, so it isn't reported again at the next start. */
export async function noteResponse(response: Response, n: Notifier): Promise<void> {
  if (!response) return;
  await notePushTap(((response.notification.request.content.data as any) || {}).event_id);
  await n.clearLastNotificationResponseAsync?.().catch((e) => console.warn("Couldn't clear the notification", e));
}

/** The tap that launched the app. */
export async function noteLaunchTap(n: Notifier): Promise<void> {
  await noteResponse(await n.getLastNotificationResponseAsync().catch(() => null), n);
}

/** A deliberate sign-out: a kept tap never opens for whoever signs in next. */
export const clearPendingPush = () => serial(() => storage.removeItem(KEY));

// Exactly the action_url values the server sends (backend: cover_expiry, saved_searches, weekly_summary,
// admin_submissions, cover, rewards, submission_edits). Anything else is not opened.
const SERVER_PATHS = /^\/(cover|history|rewards|admin\/rewards|(covers|vehicle)\/[A-Za-z0-9_-]+)$/;

/** The app path a notification may open, or null. */
export function safeTarget(url: unknown): string | null {
  return typeof url === "string" && SERVER_PATHS.test(url) ? url : null;
}

/** In the queue: the kept tap is still `pending`, the session is still `generation` and `ready()`: removed, true.
 *  Otherwise left as it is, false. A session change while removing puts it back. */
const claim = (pending: Pending, generation: number, ready: () => boolean) => serial(async () => {
  if (generation !== authGeneration() || !ready() || (await read())?.tap !== pending.tap) return false;
  if (!(await storage.removeItem(KEY))) return false;
  if (generation === authGeneration() && ready()) return true;
  await storage.setItem(KEY, JSON.stringify(pending)); // nothing else writes meanwhile: the queue is ours
  return false;
});

/** In the queue: dropped only if it is still this tap and the answer was for the current session. */
const drop = (pending: Pending, generation: number | null) => serial(async () => {
  if ((generation === null || generation === authGeneration()) && (await read())?.tap === pending.tap) {
    await storage.removeItem(KEY);
  }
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
  if (!(age >= 0 && age <= KEEP_MS)) return drop(pending, null); // older than a day, or dated in the future
  const generation = authGeneration(); // the session this lookup, and what it opens, belong to
  let ev: any;
  try {
    ev = await apiFetch(`/api/push/events/${encodeURIComponent(pending.id)}`, { generation });
  } catch (e: any) {
    const status = e?.status;
    // Kept, with its first time: another session by now, signed out, offline, busy or failing. Tried again later.
    if (e?.cancelled || !status || status === 401 || status === 429 || status >= 500) return;
    return drop(pending, generation); // 403/404 for this session: not this account's, or no longer there
  }
  const target = safeTarget(ev?.action_url);
  if (!target) return drop(pending, generation);
  if (!(await claim(pending, generation, ready))) return; // superseded, cleared, another session, or not ready
  try {
    go(target);
  } catch (e) {
    console.warn("Couldn't open the notification", e);
  }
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
