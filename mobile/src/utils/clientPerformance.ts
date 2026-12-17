/** Sampled, bounded in-memory measurements. Disabled unless explicitly enabled at build time.
 * No raw route, id, query, body or credentials in an event. Never await telemetry on a user path.
 */
import { Platform } from "react-native";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

export const PERF_ENABLED = process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED === "true";
export type Target = "home" | "submissions" | "cover_queue" | "cover_history" | "vehicle" | "changes" | "vehicle_covers" | "app_config" | "auth_bootstrap" | "cover_preview" | "cover_detail" | "cover_declined" | "cover_home_history" | "vehicle_media" | "received_covers_batch" | "change_wait" | "history" | "desk_access" | "desk_receiving" | "desk_giving" | "market_search"
  | "session_check" | "home_analytics" | "home_ticker" | "cover_report" | "owner_report" | "gallery";
export type Outcome = "ok" | "failed" | "cancelled" | "refused";
export type StatusFamily = "1xx" | "2xx" | "3xx" | "4xx" | "5xx" | "no_response";
export function statusFamily(status?: number): StatusFamily {
  if (status === undefined || !Number.isInteger(status) || status < 100 || status > 599) return "no_response";
  return `${Math.floor(status / 100)}xx` as StatusFamily;
}
export type PerfKind = "screen" | "api" | "navigation" | "paint_approx" | "phase";
export type PerfCohort = "first" | "warm" | "network" | "bootstrap" | "js_startup" | "document_fcp" | "first_authenticated" | "background" | "optional" | "visible_loading" | "image_load" | "list_started" | "list_joined"
  | "pdf_headers" | "pdf_ready" | "viewer_load" | "photo_wait";
type Event = { platform: "web" | "ios" | "android"; kind: PerfKind; target: Target; cohort: PerfCohort; outcome: Outcome; ms: number; status_family?: StatusFamily };
type Sender = (events: Event[], generation: number, signal: AbortSignal) => Promise<number | void>;
export const clock = () => typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();

export function apiTarget(path: string): Target | null {
  const p = path.split("?")[0];
  switch (p) {
    case "/api/submissions/board":
    case "/api/submissions/my": return "submissions";
    case "/api/cover/submissions": return "cover_queue";
    case "/api/cover/mine": return "cover_history";
    case "/api/auth/session": return "session_check";
    case "/api/dealer/home-analytics": return "home_analytics";
    case "/api/dealer/recent-submissions-ticker": return "home_ticker";
    case "/api/auth/me": return "auth_bootstrap";
    case "/api/trading-desk/access": return "desk_access";
    case "/api/trading-desk/receiving": return "desk_receiving";
    case "/api/trading-desk/giving": return "desk_giving";
    case "/api/live-listings": return "market_search";
    case "/api/history": return "history";
    case "/api/cover/home-history": return "cover_home_history";
    case "/api/cover/declined-submissions": return "cover_declined";
    case "/api/cover/received-batch": return "received_covers_batch";
    case "/api/app-config": return "app_config";
    case "/api/dashboard/home": return "home";
    default:
      if (/^\/api\/cover\/submissions\/[^/]+\/preview$/.test(p)) return "cover_preview";
      if (/^\/api\/cover\/submissions\/[^/]+$/.test(p)) return "cover_detail";
      if (/^\/api\/submissions\/[^/]+\/media$/.test(p)) return "vehicle_media";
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
if (PERF_ENABLED) subscribeAuthGeneration(() => {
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
  try {
    const status = await sender(batch, generation, controller.signal);
    if (status === 404 && generation === authGeneration()) {
      sampled = false;
      events = [];
    }
  }
  catch { /* silent-ok: telemetry is best effort: no retry and no recursive report */ }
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
export function recordPerf(kind: Event["kind"], target: Target, cohort: Event["cohort"], outcome: Outcome, start: number, generation: number, status?: number) {
  const ms = clock() - start;
  recordPerfDuration(kind, target, cohort, outcome, ms, generation, status);
}
export function recordPerfDuration(kind: PerfKind, target: Target, cohort: PerfCohort, outcome: Outcome, ms: number, generation: number, status?: number) {
  if (!sampled || generation !== authGeneration() || !sender) return;
  const platform = Platform.OS;
  if (platform !== "web" && platform !== "ios" && platform !== "android") return;
  if (!Number.isFinite(ms) || ms < 0 || ms > 120000) return;
  if (events.length >= 32) return;
  events.push({ platform, kind, target, cohort, outcome, ms: Math.round(ms), ...(kind === "api" ? { status_family: statusFamily(status) } : {}) });
  schedule();
}
