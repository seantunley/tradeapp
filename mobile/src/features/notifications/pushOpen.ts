/**
 * Opening a tapped notification. A notification carries only an event id; what it opens comes from the server with the
 * current session, so a notification for another account opens nothing (#37 RR-7).
 *
 * Every tap (live, or the one that launched the app) is kept on the device first, then opened once the app is ready:
 * signed in and on an app screen (RootNavigation). A tap made signed out is opened right after the next sign-in, if it
 * belongs to that account and is under a day old. One kept tap at a time: the newest wins, and the same event noted
 * twice within a minute (the live listener and the launch response) counts once. Every storage step runs in one queue
 * and a tap is removed only if it is still the one being handled, never a newer one stored meanwhile.
 *
 * The lookup and the navigation belong to the session that made the lookup: a sign-out or account switch before the
 * answer, or before navigating, opens nothing. Not signed in (401), offline, busy (429) or failing (5xx): kept and
 * tried again at sign-in or when the app comes back to the foreground, within the day. Not this account's, or gone:
 * dropped. Signing out on purpose drops it (AuthContext.logout). Only known app paths and the app's own https hosts
 * are ever opened.
 */
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { storage } from "@/src/utils/storage";

const KEY = "tradeapp.push.pendingOpen";
export const KEEP_MS = 24 * 60 * 60 * 1000;
const SAME_TAP_MS = 60 * 1000;

type Pending = { tap: string; id: string; at: number };

let tail: Promise<unknown> = Promise.resolve();
function serial<T>(op: () => Promise<T>): Promise<T> {
  const next = tail.then(op);
  tail = next.catch(() => null);
  return next;
}

async function read(): Promise<Pending | null> {
  const raw = await storage.getItem<string>(KEY, "");
  try {
    const p = raw ? JSON.parse(raw) : null;
    return p && typeof p.tap === "string" && typeof p.id === "string" && typeof p.at === "number" ? p : null;
  } catch {
    return null;
  }
}

/** Removes the kept tap only if it is still `tap`. */
const removeIf = (tap: string) => serial(async () => {
  if ((await read())?.tap === tap) await storage.removeItem(KEY);
});

const noted = new Map<string, number>(); // event id -> when noted
const listeners = new Set<() => void>();

/** A tapped notification: kept until it can be opened. Resolves once stored. */
export async function notePushTap(eventId: unknown): Promise<void> {
  if (!eventId) return;
  const id = String(eventId);
  const now = Date.now();
  if (now - (noted.get(id) ?? -Infinity) < SAME_TAP_MS) return;
  noted.set(id, now);
  const tap = `${now}-${Math.random().toString(36).slice(2)}`;
  await serial(() => storage.setItem(KEY, JSON.stringify({ tap, id, at: now } satisfies Pending)));
  listeners.forEach((fn) => fn());
}

type Launch = {
  getLastNotificationResponseAsync: () => Promise<{ notification: { request: { content: { data?: unknown } } } } | null>;
  clearLastNotificationResponse?: () => void;
};

/** The tap that launched the app (expo-notifications): kept once, then consumed so the next launch doesn't open it
 *  again. The live listener may report the same tap: noted once (notePushTap). */
export async function noteLaunchTap(n: Launch): Promise<void> {
  const response = await n.getLastNotificationResponseAsync().catch(() => null);
  if (!response) return;
  n.clearLastNotificationResponse?.();
  await notePushTap(((response.notification.request.content.data as any) || {}).event_id);
}

/** RootNavigation: opens the kept tap while `ready` (signed in, on an app screen), and again when another tap is kept,
 *  the account changes or the app returns to the foreground. `ready` is checked again just before navigating. */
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

/** A deliberate sign-out: a kept tap never opens for whoever signs in next. */
export const clearPendingPush = () => serial(() => storage.removeItem(KEY));

// The paths the server sends (backend action_url values), optionally in the (app) group; nothing else is opened.
const IN_APP = /^\/(\(app\)\/)?(cover|covers|vehicle|history|rewards|submissions|deal-outcomes|admin)(\/[\w-]+)*\/?(\?[\w\-=&%.]*)?$/;
const OWN_HTTPS = /^https:\/\/([a-z0-9-]+\.)*tradeapp\.co\.za(\/[\w\-./?=&%#]*)?$/i;

/** The place a notification may open, or null: an app path from the list above, or an https page on the app's own
 *  hosts. */
export function safeTarget(url: unknown): string | null {
  return typeof url === "string" && (IN_APP.test(url) || OWN_HTTPS.test(url)) ? url : null;
}

let running: Promise<void> | null = null;
let again = false;

/** Opens the kept tap through `go` if there is one. `ready()` (signed in, on an app screen) is checked again just
 *  before navigating. One at a time: a call while one runs makes it run once more afterwards. */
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
  if (!(age >= 0 && age <= KEEP_MS)) { // older than a day, or dated in the future: dropped
    await removeIf(pending.tap);
    return;
  }
  const generation = authGeneration(); // the session this lookup, and what it opens, belong to
  let ev: any;
  try {
    ev = await apiFetch(`/api/push/events/${encodeURIComponent(pending.id)}`, { generation });
  } catch (e: any) {
    const status = e?.status;
    // Kept, with its first time: another session by now, signed out, offline, busy or failing. Tried again later.
    if (e?.cancelled || !status || status === 401 || status === 429 || status >= 500) return;
    await removeIf(pending.tap); // 403/404: not this account's, or no longer there
    return;
  }
  if (generation !== authGeneration() || !ready()) return; // switched or left meanwhile: kept for the next session
  await removeIf(pending.tap);
  const target = safeTarget(ev?.action_url);
  if (target && generation === authGeneration() && ready()) go(target);
}
