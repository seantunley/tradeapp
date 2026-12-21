/**
 * New cars and covers without a manual refresh (#332). While a list screen has focus and the app is visible, one
 * shared watcher streams authorized versions (GET /api/changes), falling back to jittered checks every ~5 s.
 * Focused lists reload on a new version. A single API can answer from memory.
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

import { apiFetch, openChangeStream } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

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
let active: AbortController | undefined;
let retryAt = 0;
let failures = 0;
let stopListening: (() => void) | undefined;
let channels = "";

function visible(): boolean {
  if (Platform.OS === "web") return typeof document === "undefined" || document.visibilityState !== "hidden";
  return AppState.currentState === "active";
}

function canStream() {
  return Platform.OS === "web" && typeof document !== "undefined" &&
    typeof ReadableStream !== "undefined" && typeof TextDecoder !== "undefined";
}

function deliver(r: Record<string, string | null>, g: number) {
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
  return healthy;
}

// The endpoint emits only single-line JSON data frames, including a snapshot every 25 s.
async function stream(controller: AbortController, g: number, current: () => boolean) {
  let timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await openChangeStream(g, channels, controller.signal);
    if (!response.ok || !response.headers.get("content-type")?.startsWith("text/event-stream")) return;
    const reader = response.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let buffer = "";
    while (current()) {
      const { value, done } = await reader.read();
      if (done || !current()) return;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      if (buffer.length > 4096) return;
      for (const frame of frames) {
        if (!current() || !frame.startsWith("data: ") || frame.length > 4096) return;
        if (!deliver(JSON.parse(frame.slice(6)), g)) return;
        clearTimeout(timeout);
        timeout = setTimeout(() => controller.abort(), 35000);
      }
    }
  } finally {
    clearTimeout(timeout);
  }
}

function schedule() {
  if (!subscribers.size || timer || active) return;
  if (canStream()) {
    if (!visible()) return;
    if (Date.now() >= retryAt) {
      timer = setTimeout(tick, 0); // let screens registering together share one connection
      return;
    }
  }
  timer = setTimeout(tick, WATCH_MS * (0.8 + Math.random() * 0.4));
}

async function tick() {
  timer = undefined;
  if (!subscribers.size || active) return;
  if (!visible()) { schedule(); return; }
  const g = authGeneration();
  if (g !== session) { session = g; seen = baselines(); }
  const mine = visit;
  const controller = active = new AbortController();
  const current = () => g === authGeneration() && mine === visit && visible() && !controller.signal.aborted;
  const push = canStream() && Date.now() >= retryAt;
  const start = Date.now();
  try {
    if (push) {
      await stream(controller, g, current);
    } else {
      const result = await apiFetch("/api/changes", { generation: g, signal: controller.signal });
      if (current()) deliver(result, g);
    }
  } catch {
    // Network, proxy or session failure. Ordinary reads handle sign-in and report errors.
    if (!push && current()) subscribers.forEach(subscriber => subscriber.health(false));
  } finally {
    controller.abort();
    if (active === controller) {
      active = undefined;
      if (push) {
        failures = Date.now() - start > 30000 ? 1 : Math.min(5, failures + 1);
        retryAt = Date.now() + 5000 * 2 ** failures * (0.8 + Math.random() * 0.4);
        subscribers.forEach(subscriber => subscriber.health(false));
        if (subscribers.size && visible()) timer = setTimeout(tick, 0); // catch up immediately via JSON
      }
      schedule();
    }
  }
}

function restart() {
  visit++;
  active?.abort();
  active = undefined;
  if (timer) clearTimeout(timer);
  timer = undefined;
  if (!subscribers.size) {
    stopListening?.();
    stopListening = undefined;
    seen = baselines();
  }
  schedule();
}

function subscriptionsChanged() {
  if (!subscribers.size) { restart(); return; }
  if (canStream()) {
    if (!stopListening) {
      const unsubscribe = subscribeAuthGeneration(restart);
      document.addEventListener("visibilitychange", restart);
      stopListening = () => {
        unsubscribe();
        document.removeEventListener("visibilitychange", restart);
      };
    }
    const interests = new Set([...subscribers].map(s => s.channel));
    const next = interests.has("activity_version") ? "?activity=1" : interests.has("version") ? "" : "?dealer_only=1";
    if (channels !== next) { channels = next; restart(); return; }
  }
  schedule();
}

/** For tests: forget the shared state. */
export function resetChangeWatch() {
  subscribers.clear();
  restart();
  session = authGeneration();
  retryAt = failures = 0;
  channels = "";
}

export function useChangeWatch(onChange: OnChange, on = true, onHealth?: (healthy: boolean) => void, recoverNull = false, channel: ChangeChannel = "version") {
  const latest = useRef({ onChange, onHealth });
  useEffect(() => { latest.current = { onChange, onHealth }; });
  useFocusEffect(useCallback(() => {
    if (!on) return;
    const subscriber = { channel, recoverNull, change: (v: string | null) => latest.current.onChange(v), health: (healthy: boolean) => latest.current.onHealth?.(healthy) };
    subscribers.add(subscriber);
    subscriptionsChanged();
    return () => {
      subscribers.delete(subscriber);
      subscriber.health(false);
      subscriptionsChanged();
    };
  }, [on, recoverNull, channel]));
}
