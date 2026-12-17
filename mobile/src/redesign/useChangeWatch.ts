/**
 * New cars and covers without a manual refresh (#332). While a list screen has focus and the app is visible, one
 * shared watcher asks the server every ~5 s (with jitter) whether anything this account's lists show has changed
 * (GET /api/changes), and the focused lists reload when it has. A single API can answer from memory.
 * Shared mode checks the live session and dealership in PostgreSQL before reading Redis revisions.
 *
 * - The version is "<epoch>.<digest>", opaque and scoped to this account's own dealership(s) and, for cover agents,
 *   the cover queue (backend core/live_changes). `null`: no signal for this session yet; the lists rely on their own
 *   reload on focus.
 * - The first reading of each server epoch notifies every subscriber. A list can skip the reload if its own
 *   read began at that version. A change between the read and the first poll still triggers a reload.
 * - One watcher for every screen, polling only while something is subscribed, the app is in the foreground and the
 *   page visible. Bound to the session (authGeneration): an answer for another sign-in is dropped.
 */
import { useCallback, useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { useFocusEffect } from "expo-router";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

export const WATCH_MS = 5000;

const MAX_EPOCHS = 4;
/** A baseline per server epoch (several servers alternate without reloading every check), and whether the last
 * reading had a version at all. */
type Seen = { digests: Map<string, string>; signal: boolean };
const fresh = (): Seen => ({ digests: new Map(), signal: false });

/** True when this reading means "reload" (updates `seen`):
 * - the first reading of a server epoch (a commit between the list's own load and the baseline is never missed);
 * - a new digest for a known epoch (something in this account's lists changed);
 * - `null` right after a version: the server dropped this session's copy (account change, expiry), and one ordinary
 *   reload re-establishes it. Further `null`s don't reload again. */
export function changed(seen: Seen, version: unknown): boolean {
  const m = typeof version === "string" ? /^([0-9a-f]+)\.([0-9a-f]+)$/.exec(version) : null;
  if (!m) {
    const lost = version === null && seen.signal;
    seen.signal = false;
    if (lost) seen.digests.clear();
    return lost;
  }
  seen.signal = true;
  const before = seen.digests.get(m[1]);
  seen.digests.delete(m[1]);
  seen.digests.set(m[1], m[2]);
  while (seen.digests.size > MAX_EPOCHS) seen.digests.delete(seen.digests.keys().next().value as string);
  return before !== m[2];
}

export type ChangeChannel = "version" | "activity_version" | "dealer_version";
type OnChange = (version: string | null) => void;
const subscribers = new Set<{ channel: ChangeChannel; change: OnChange; health: (healthy: boolean) => void; recoverNull: boolean; checked?: number }>();
const baselines = () => ({ version: fresh(), activity_version: fresh(), dealer_version: fresh() });
let seen = baselines();
let timer: ReturnType<typeof setTimeout> | undefined;
let session = authGeneration();
let visit = 0; // bumped whenever nobody watches: an answer from an earlier visit is dropped
let running = false; // single flight: one check at a time

function visible(): boolean {
  if (Platform.OS === "web") return typeof document === "undefined" || document.visibilityState !== "hidden";
  return AppState.currentState === "active";
}

function schedule() {
  if (!subscribers.size || timer || running) return;
  timer = setTimeout(tick, WATCH_MS * (0.8 + Math.random() * 0.4)); // jitter: clients don't poll in step
}

async function tick() {
  timer = undefined;
  if (!subscribers.size || running) return;
  running = true;
  try {
    if (visible()) {
      const g = authGeneration();
      if (g !== session) { session = g; seen = baselines(); } // another sign-in: a fresh baseline
      const mine = visit;
      try {
        const r: any = await apiFetch("/api/changes", { generation: g });
        if (g === authGeneration() && mine === visit && subscribers.size) {
          const healthy = typeof r?.version === "string" && /^[0-9a-f]+\.[0-9a-f]+$/.test(r.version);
          subscribers.forEach(subscriber => subscriber.health(healthy));
          const changes = new Map<ChangeChannel, boolean>();
          subscribers.forEach(subscriber => {
            const channel = subscriber.channel;
            const version = r?.version === null ? null : r?.[channel];
            if (!changes.has(channel)) changes.set(channel, changed(seen[channel], version));
            // A visit write can invalidate the session copy before the very first poll. Re-establish it once.
            const initialNull = subscriber.recoverNull && subscriber.checked !== g && r?.version === null;
            if (healthy || r?.version === null) subscriber.checked = g;
            if (changes.get(channel) || initialNull) subscriber.change(version);
          });
        }
      } catch {
        // offline or signed out: the next tick tries again; the screens report their own load errors
        if (g === authGeneration() && mine === visit) subscribers.forEach(subscriber => subscriber.health(false));
      }
    }
  } finally {
    running = false;
  }
  schedule();
}

/** For tests: forget the shared state. */
export function resetChangeWatch() {
  subscribers.clear();
  if (timer) clearTimeout(timer);
  timer = undefined;
  seen = baselines();
  session = authGeneration();
  visit += 1;
  running = false;
}

export function useChangeWatch(onChange: OnChange, on = true, onHealth?: (healthy: boolean) => void, recoverNull = false, channel: ChangeChannel = "version") {
  const latest = useRef({ onChange, onHealth });
  useEffect(() => { latest.current = { onChange, onHealth }; });
  useFocusEffect(useCallback(() => {
    if (!on) return;
    const subscriber = { channel, recoverNull, change: (v: string | null) => latest.current.onChange(v), health: (healthy: boolean) => latest.current.onHealth?.(healthy) };
    subscribers.add(subscriber);
    schedule();
    return () => {
      subscribers.delete(subscriber);
      subscriber.health(false);
      if (!subscribers.size) { // nobody watching: stop, and take a fresh baseline next time
        if (timer) clearTimeout(timer);
        timer = undefined;
        seen = baselines();
        visit += 1; // a check still in flight belongs to this visit: its answer is dropped
      }
    };
  }, [on, recoverNull, channel]));
}
