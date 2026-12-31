import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

const off = { cross_checks: false, recon_voice: false, live_video: false, learning: false, recording_intelligence: false };
export type AvaFeatures = typeof off;
export type AvaFeature = keyof AvaFeatures;
let snapshot = off;
let generation = -1;
let fetched = 0;
let request = 0;
let stop: (() => void) | undefined;
const listeners = new Set<() => void>();

export const currentAvaFeatures = () => generation === authGeneration() ? snapshot : off;

function publish(next: AvaFeatures) {
  if ((Object.keys(off) as AvaFeature[]).every(key => snapshot[key] === next[key])) return;
  snapshot = next;
  listeners.forEach(listener => listener());
}

function refresh() {
  const asked = authGeneration();
  if (asked !== generation) {
    generation = asked;
    fetched = 0;
    publish(off);
  }
  if (Date.now() - fetched < 15_000) return;
  fetched = Date.now();
  const token = ++request;
  apiFetch("/api/inspection/features", { generation: asked }).then(result => {
    if (asked !== authGeneration() || token !== request) return;
    const next = { ...off };
    for (const key of Object.keys(next) as AvaFeature[]) next[key] = result?.[key] === true;
    publish(next);
  }, error => {
    // A network interruption keeps only this sign-in's last confirmed settings.
    // Explicit denials still disable tools immediately, as does a change of identity.
    if (asked === authGeneration() && token === request && [401, 403, 404].includes(error?.status)) publish(off);
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!stop) {
    const auth = subscribeAuthGeneration(refresh);
    const focus = AppState.addEventListener("change", state => { if (state === "active") refresh(); });
    const timer = setInterval(() => { if (AppState.currentState === "active") refresh(); }, 60_000);
    stop = () => { auth(); focus.remove(); clearInterval(timer); };
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { stop?.(); stop = undefined; }
  };
}

// Mounted only on inspection screens. Concurrent consumers share a single small response.
export function useAvaFeatures() {
  return useSyncExternalStore(subscribe, currentAvaFeatures, () => off);
}
