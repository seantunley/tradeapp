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

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

export const WATCH_MS = 5000;

type Seen = { epoch: string | null; digest: string | null };

/** True when this reading means "reload" (updates `seen`). The first reading, a new epoch or a new digest do. */
export function changed(seen: Seen, version: unknown): boolean {
  const m = typeof version === "string" ? /^([0-9a-f]+)\.([0-9a-f]+)$/.exec(version) : null;
  if (!m) return false;
  const same = seen.epoch === m[1] && seen.digest === m[2];
  seen.epoch = m[1];
  seen.digest = m[2];
  return !same;
}

const subscribers = new Set<() => void>();
let seen: Seen = { epoch: null, digest: null };
let timer: ReturnType<typeof setTimeout> | undefined;
let session = authGeneration();

function visible(): boolean {
  if (Platform.OS === "web") return typeof document === "undefined" || document.visibilityState !== "hidden";
  return AppState.currentState === "active";
}

function schedule() {
  if (!subscribers.size || timer) return;
  timer = setTimeout(tick, WATCH_MS * (0.8 + Math.random() * 0.4)); // jitter: clients don't poll in step
}

async function tick() {
  timer = undefined;
  if (!subscribers.size) return;
  if (visible()) {
    const g = authGeneration();
    if (g !== session) { session = g; seen = { epoch: null, digest: null }; } // another sign-in: a fresh baseline
    try {
      const r: any = await apiFetch("/api/changes");
      if (g === authGeneration() && subscribers.size && changed(seen, r?.version)) subscribers.forEach((fn) => fn());
    } catch {
      // offline or signed out: the next tick tries again; the screens report their own load errors
    }
  }
  schedule();
}

/** For tests: forget the shared state. */
export function resetChangeWatch() {
  subscribers.clear();
  if (timer) clearTimeout(timer);
  timer = undefined;
  seen = { epoch: null, digest: null };
  session = authGeneration();
}

export function useChangeWatch(onChange: () => void, on = true) {
  const latest = useRef(onChange);
  useEffect(() => { latest.current = onChange; });
  useFocusEffect(useCallback(() => {
    if (!on) return;
    const fn = () => latest.current();
    subscribers.add(fn);
    schedule();
    return () => {
      subscribers.delete(fn);
      if (!subscribers.size) { // nobody watching: stop, and take a fresh baseline next time
        if (timer) clearTimeout(timer);
        timer = undefined;
        seen = { epoch: null, digest: null };
      }
    };
  }, [on]));
}
