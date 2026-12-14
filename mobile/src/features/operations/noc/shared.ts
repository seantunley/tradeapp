import { parseTime } from "../model";
import { DEFAULT_THRESHOLDS, type Thresholds } from "./thresholds";
import type { MinutePoint } from "./types";
import { useInsight } from "./useInsight";

/** The shared warning and critical levels, from the server; the defaults until they arrive. */
export function useThresholds(enabled = true, paused = false) {
  const got = useInsight<{ thresholds: Thresholds; updated_at?: string; updated_by?: string }>(
    enabled ? "/api/operations/thresholds" : null, 60000, undefined, paused);
  return { th: got.data?.thresholds ?? DEFAULT_THRESHOLDS, meta: got.data, failing: got.failing };
}

/** Per-minute readings as chart points for one field. */
export function pointsOf(series: MinutePoint[] | undefined, field: "requests" | "server_errors" | "p95_ms") {
  return (series ?? []).map((p) => ({ t: parseTime(p.at) ?? 0, v: p[field] })).filter((p) => p.t > 0);
}

export function span(series: MinutePoint[] | undefined): [number, number] {
  const ts = (series ?? []).map((p) => parseTime(p.at) ?? 0).filter(Boolean);
  const end = ts.length ? Math.max(...ts) + 60000 : Date.now();
  return [ts.length ? Math.min(...ts) : end - 15 * 60000, end];
}

export const fmt = {
  ms: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} s` : `${Math.round(v)} ms`),
  count: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v * 10) / 10}`),
  rate: (v: number) => `${(v * 100).toFixed(v < 0.01 && v > 0 ? 2 : 1)}%`,
  pct: (v: number) => `${v.toFixed(0)}%`,
};
