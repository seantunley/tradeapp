import { useEffect, useRef } from "react";
import { apiFetch } from "@/src/api";
import { parseTime, sastDay, sastMonthStart } from "@/src/utils/sast";
import { useScopedLoad } from "../useScopedLoad";
import type { Row } from "./model";

export type Period = { daily: number[]; outcomes: number; vehicles: number; first_minutes: number | null; average: number | null };
export type Summary = {
  day: string; month: string; makes: { name: string; count: number }[] | null;
} & ({ partial: true } | {
  partial: false; revisions: Row[]; revisions_partial: boolean;
  current: Period & { deals: Row[] }; previous: Period;
});

export function useHomeAnalytics(now: number, month: number, offset: number, version?: string | null) {
  const day = sastDay(now);
  const period = sastDay(sastMonthStart(month)).slice(0, 7);
  const query = day + "|" + period;
  const { data, error, reload } = useScopedLoad<Summary>(async signal => {
    const result = await apiFetch("/api/dealer/home-analytics?months_back=" + offset, { signal });
    if (!result?.month || !result.day) throw new Error("Missing analytics");
    return result;
  }, { clearOnDenied: true });
  // The parent already watches for list changes. Avoid a second watcher and a repeat on first paint.
  const last = useRef({ query, version });
  useEffect(() => {
    const old = last.current;
    last.current = { query, version };
    if (old.query !== query || (old.version !== undefined && version !== old.version)) reload();
  }, [version, query, reload]);
  const snapshot = data?.month === period && data.day === day ? data : null;
  return { snapshot, error, reload };
}

const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
export function followUps(mine: Row[], now: number) {
  const gaps: Row[] = [], waiting: Row[] = [];
  let total = 0;
  for (const car of mine) {
    // Same precedence as vehicle detail, including an explicitly cleared offer.
    const offer = car.deal && typeof car.deal === "object" && "dealer_offer_zar" in car.deal
      ? car.deal.dealer_offer_zar : car.dealer_offer_zar;
    const top = car.top_cover_zar;
    if (car.open_cover_count > 0 && positive(offer) && positive(top) && offer > top) {
      const gap = offer - top;
      total += gap;
      gaps.push({ ...car, offer, top, gap });
    }
    const start = parseTime(car.created_at ?? car.submitted_at);
    if (start && car.cover_count === 0 && car.open_cover_count === 0 && now - start.getTime() >= 86_400_000) {
      waiting.push({ ...car, age: now - start.getTime() });
    }
  }
  gaps.sort((a, b) => b.gap - a.gap);
  waiting.sort((a, b) => b.age - a.age);
  return { gaps, total, waiting };
}

export function cumulative(period: Period) {
  let total = 0;
  return [0, ...period.daily.map(n => (total += n))];
}

export function age(ms: number) {
  const hours = Math.floor(ms / 3_600_000);
  return Math.floor(hours / 24) + "d " + (hours % 24) + "h";
}
