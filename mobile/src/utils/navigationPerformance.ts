/** Single bounded local attempt, containing only normalized destination and clock. No URL or record identity. */
import { Platform } from "react-native";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { clock, PERF_ENABLED, recordPerf, recordPerfDuration, type Target } from "./clientPerformance";

export type Attempt = { target: Target; at: number; generation: number };
export const INTENT_TTL = 5000;
export function navigationTarget(path: string): Target | null {
  const p = path.split("?")[0].replace(/^\/\(app\)/, "") || "/";
  if (p === "/") return "home";
  if (p === "/submissions") return "submissions";
  if (p === "/history") return "history";
  if (p === "/cover") return "cover_queue";
  if (/^\/cover\/[^/]+$/.test(p)) return "cover_detail";
  if (/^\/vehicle\/[^/]+$/.test(p)) return "vehicle";
  return null;
}

export class NavigationAttempts {
  private attempt: Attempt | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private now = clock, private generation = authGeneration,
              private cancelled = (a: Attempt) => recordPerf("navigation", a.target, "first", "cancelled", a.at, a.generation)) {}
  clear(report = false) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const a = this.attempt;
    this.attempt = null;
    if (report && a && a.generation === this.generation()) this.cancelled(a);
  }
  begin(target: Target | null) {
    this.clear(true);
    if (!target) return;
    this.attempt = { target, at: this.now(), generation: this.generation() };
    this.timer = setTimeout(() => this.clear(true), INTENT_TTL);
  }
  take(target: Target) {
    const a = this.attempt;
    if (!a) return null;
    if (a.generation !== this.generation() || this.now() - a.at >= INTENT_TTL || target !== a.target) {
      this.clear(true);
      return null;
    }
    this.clear();
    return a;
  }
}

const attempts = new NavigationAttempts();
if (PERF_ENABLED) subscribeAuthGeneration(() => attempts.clear());
/** Starts timing a menu press. A web click with a key held opens elsewhere: this screen goes nowhere (#952). */
export function beginNavigation(path: string, press: object) {
  if (!PERF_ENABLED) return;
  const { ctrlKey, metaKey, shiftKey, altKey } = press as Partial<MouseEvent>;
  if (ctrlKey || metaKey || shiftKey || altKey) return;
  const target = navigationTarget(path);
  attempts.begin(target === "home" || target === "submissions" || target === "cover_queue" || target === "history" ? target : null);
}
export function takeNavigation(target: Target) { return PERF_ENABLED ? attempts.take(target) : null; }

const started = clock(); // JS module initialized; not document navigation start
let first = true;
export function recordFirstAuthenticatedContent(target: Target, generation: number) {
  if (!PERF_ENABLED || !first || generation !== authGeneration()) return;
  first = false;
  recordPerf("phase", target, "js_startup", "ok", started, generation);
  if (Platform.OS === "web" && typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
    const fcp = performance.getEntriesByType("paint").find((entry) => entry.name === "first-contentful-paint");
    if (fcp) recordPerfDuration("phase", target, "document_fcp", "ok", fcp.startTime, generation);
    // Web performance.now is relative to navigation time origin; do not treat native clocks as document time.
    recordPerfDuration("phase", target, "first_authenticated", "ok", clock(), generation);
  }
}
