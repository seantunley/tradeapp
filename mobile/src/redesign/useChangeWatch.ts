/**
 * New cars and covers without a manual refresh (#332). While a list screen has focus and the app is visible, one
 * shared watcher asks the server every ~5 s (with jitter) whether anything this account's lists show has changed
 * (GET /api/changes, answered from memory: the database still sleeps), and the focused lists reload when it has.
 *
 * - The version is "<epoch>.<digest>", opaque and scoped to this account's own dealership(s) and, for cover agents,
 *   the cover queue (backend core/live_changes). `null`: no signal for this session yet; the lists rely on their own
 *   reload on focus.
 * - The first reading reloads once: a change committed between a list's own load and that reading is never missed.
 *   A new epoch (a restart, or another server) also reloads once.
 * - One watcher for every screen, polling only while something is subscribed, the app is in the foreground and the
 *   page visible. Bound to the session (authGeneration): an answer for another sign-in is dropped.
 */
import { useCallback, useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { useFocusEffect } from "expo-router";

import { affects, invalidateListReads, subscribeLocalListRefresh, type MutationHint, type Projection } from "./listInvalidation";
import { readChangeVersion } from "./readChangeVersion";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { manualMonitoring } from "@/src/features/operations/economy";
import { ChangeWait } from "./changeWait";

export const WATCH_MS = 5000;

const MAX_EPOCHS = 4;
/** A baseline per server epoch (several servers alternate without reloading every check), and whether the last
 * reading had a version at all. */
type Seen = { digests: Map<string, string>; signal: boolean; missing?: boolean };
const fresh = (): Seen => ({ digests: new Map(), signal: false });

/** True when this reading means "reload" (updates `seen`):
 * - the first reading of a server epoch (a commit between the list's own load and the baseline is never missed);
 * - a new digest for a known epoch (something in this account's lists changed);
 * - `null` right after a version: the server dropped this session's copy (account change, expiry), and one ordinary
 *   reload re-establishes it. Further `null`s don't reload again. */
export function changed(seen: Seen, version: unknown): boolean {
  const m = typeof version === "string" ? /^([0-9a-f]+)\.([0-9a-f]+)$/.exec(version) : null;
  if (!m) {
    if (version !== null) return false;
    const lost = !seen.missing; // including the first poll: reauthorize once, not on every null
    seen.signal = false;
    seen.missing = true;
    if (lost) seen.digests.clear();
    return lost;
  }
  seen.signal = true;
  seen.missing = false;
  const before = seen.digests.get(m[1]);
  seen.digests.delete(m[1]);
  seen.digests.set(m[1], m[2]);
  while (seen.digests.size > MAX_EPOCHS) seen.digests.delete(seen.digests.keys().next().value as string);
  return before !== m[2];
}

const subscribers = new Set<() => void>();
// Refresh before the shared store hard expiry, even without a server version change.
const refreshDue = new Map<() => void, number>();
const FULL_REFRESH_MS = 90_000;
let seen: Seen = fresh();
let timer: ReturnType<typeof setTimeout> | undefined;
let session = authGeneration();
let visit = 0; // bumped whenever nobody watches: an answer from an earlier visit is dropped
let running = false; // single flight: one check at a time
const wait = new ChangeWait();
function waitEnabled() { return Platform.OS === "web" && process.env.EXPO_PUBLIC_CHANGE_WAIT === "true" && !manualMonitoring(); }

function visible(): boolean {
  if (Platform.OS === "web") return (typeof document === "undefined" || document.visibilityState !== "hidden") &&
    (typeof navigator === "undefined" || navigator.onLine !== false);
  return AppState.currentState === "active";
}

function reauthorizeDue(g: number) {
  const due = [...refreshDue].filter(([, at]) => at <= Date.now());
  if (!due.length) return;
  invalidateListReads("clear", g); // failed signal may mean revocation; discard before rechecking
  due.forEach(([fn]) => fn());
}

function schedule() {
  if (!subscribers.size || timer || running) return;
  const interval = waitEnabled() && visible() && wait.eligible() ? 250 : WATCH_MS;
  timer = setTimeout(tick, interval * (0.8 + Math.random() * 0.4)); // jitter: clients don't poll in step
}

async function tick() {
  timer = undefined;
  if (!subscribers.size || running) return;
  running = true;
  try {
    if (visible()) {
      const g = authGeneration();
      if (g !== session) { session = g; seen = fresh(); wait.reset(); } // another sign-in: a fresh baseline
      const mine = visit;
      try {
        const waiting = waitEnabled() && wait.eligible();
        const version = waiting ? await wait.read(g) : await readChangeVersion(g);
        if (g === authGeneration() && mine === visit && subscribers.size && visible()) {
          if (!waiting) wait.observe(version);
          const didChange = changed(seen, version);
          if (didChange) {
          // A vanished session signal may mean permissions were revoked. Discard held shared data before reauthorization.
          invalidateListReads(version === null ? "clear" : "stale", g);
            subscribers.forEach((fn) => fn());
          } else {
            reauthorizeDue(g);
          }
        }
      } catch (error: any) {
        if (g === authGeneration() && mine === visit && subscribers.size && visible()) {
          if ([401, 403].includes(error?.status)) {
            invalidateListReads("clear", g);
            if (changed(seen, null)) subscribers.forEach((fn) => fn());
          } else {
            // The 90-second authorization deadline is independent of transport success.
            reauthorizeDue(g);
          }
        }
      }
    }
  } finally {
    running = false;
  }
  schedule();
}

/** For tests: forget the shared state. */
export function resetChangeWatch() {
  wait.reset();
  subscribers.clear();
  refreshDue.clear();
  if (timer) clearTimeout(timer);
  timer = undefined;
  seen = fresh();
  session = authGeneration();
  visit += 1;
  running = false;
}

export function useChangeWatch(onChange: () => void, on = true, localWrites = false, projections?: readonly Projection[], onLocal?: (hint?: MutationHint) => void) {
  const latest = useRef(onChange);
  const local = useRef(onLocal);
  useEffect(() => { latest.current = onChange; local.current = onLocal; });
  useFocusEffect(useCallback(() => {
    if (!on) return;
    const fn = () => {
      if (localWrites) refreshDue.set(fn, Date.now() + FULL_REFRESH_MS);
      latest.current();
    };
    if (localWrites) refreshDue.set(fn, Date.now() + FULL_REFRESH_MS);
    subscribers.add(fn);
    const unsub = localWrites ? subscribeLocalListRefresh((hint) => {
      if (affects(hint, projections)) (local.current ?? latest.current)(hint); // local writes do not extend the full authorization deadline
    }) : undefined;
    const cancel = () => { wait.reset(); visit += 1; };
    const authUnsub = subscribeAuthGeneration(cancel);
    const onVisibility = () => { if (!visible()) cancel(); else schedule(); };
    const documentListener = Platform.OS === "web" && typeof document !== "undefined" && typeof document.addEventListener === "function" && typeof document.removeEventListener === "function";
    const windowListener = Platform.OS === "web" && typeof window !== "undefined" && typeof window.addEventListener === "function" && typeof window.removeEventListener === "function";
    if (documentListener) document.addEventListener("visibilitychange", onVisibility);
    if (windowListener) { window.addEventListener("offline", cancel); window.addEventListener("online", onVisibility); }
    schedule();
    return () => {
      unsub?.(); authUnsub?.();
      if (documentListener) document.removeEventListener("visibilitychange", onVisibility);
      if (windowListener) { window.removeEventListener("offline", cancel); window.removeEventListener("online", onVisibility); }
      subscribers.delete(fn);
      refreshDue.delete(fn);
      if (!subscribers.size) { // nobody watching: stop, and take a fresh baseline next time
        if (timer) clearTimeout(timer);
        timer = undefined;
        seen = fresh();
        wait.reset();
        visit += 1; // a check still in flight belongs to this visit: its answer is dropped
      }
    };
  }, [on, localWrites, projections]));
}
