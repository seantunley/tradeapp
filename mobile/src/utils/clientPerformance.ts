/** Sampled, bounded in-memory measurements. Disabled unless explicitly enabled at build time.
 * No raw route, id, query, body or credentials in an event. Never await telemetry on a user path.
 */
import { Platform } from "react-native";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

export const PERF_ENABLED = process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED === "true";
export type Target = "home" | "submissions" | "cover_queue" | "cover_history" | "vehicle" | "changes" | "vehicle_covers" | "app_config";
export type Outcome = "ok" | "failed" | "cancelled" | "refused";
type Event = { platform: "web" | "ios" | "android"; kind: "screen" | "api"; target: Target; cohort: "first" | "warm" | "network"; outcome: Outcome; ms: number };
type Sender = (events: Event[], generation: number, signal: AbortSignal) => Promise<void>;
export const clock = () => typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();

export function apiTarget(path: string): Target | null {
  const p = path.split("?")[0];
  switch (p) {
    case "/api/submissions/my": return "submissions";
    case "/api/cover/submissions": return "cover_queue";
    case "/api/cover/mine": return "cover_history";
    case "/api/changes": return "changes";
    case "/api/app-config": return "app_config";
    case "/api/dashboard/home": return "home";
    default:
      if (/^\/api\/submissions\/[^/]+\/covers$/.test(p)) return "vehicle_covers";
      if (/^\/api\/submissions\/[^/]+$/.test(p)) return "vehicle";
      return null;
  }
}

let sender: Sender | undefined;
let events: Event[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let active: AbortController | undefined;
let sampled = PERF_ENABLED && Math.random() < 0.1;
subscribeAuthGeneration(() => {
  events = [];
  if (timer) clearTimeout(timer);
  timer = undefined;
  active?.abort();
  active = undefined;
  sampled = PERF_ENABLED && Math.random() < 0.1;
});
export function configureClientPerformance(send: Sender) { sender = send; }
async function flush() {
  timer = undefined;
  if (!sender || active || !events.length) return;
  const batch = events.splice(0, 16), generation = authGeneration();
  const controller = new AbortController();
  active = controller;
  const timeout = setTimeout(() => controller.abort(), 8000);
  try { await sender(batch, generation, controller.signal); }
  catch { /* telemetry is best effort: no retry or recursive report */ }
  finally {
    clearTimeout(timeout);
    if (active === controller) {
      active = undefined;
      if (events.length) schedule();
    }
  }
}
function schedule() {
  if (!timer && !active) timer = setTimeout(() => { void flush(); }, 30000);
}
export function recordPerf(kind: Event["kind"], target: Target, cohort: Event["cohort"], outcome: Outcome, start: number, generation: number) {
  if (!sampled || generation !== authGeneration() || !sender) return;
  const platform = Platform.OS;
  if (platform !== "web" && platform !== "ios" && platform !== "android") return;
  const ms = clock() - start;
  if (!Number.isFinite(ms) || ms < 0 || ms > 120000) return;
  if (events.length >= 32) return;
  events.push({ platform, kind, target, cohort, outcome, ms: Math.round(ms) });
  schedule();
}
