import { useEffect, useState } from "react";
import { apiFetch } from "@/src/api";
import { parseTime, sastDay, sastMonthStart } from "@/src/utils/sast";
import { useScopedLoad } from "../useScopedLoad";
import { storage } from "@/src/utils/storage";
import { feedUntil } from "../carStatus";
import type { Row } from "./model";

export type Period = { daily: number[]; outcomes: number; vehicles: number; first_minutes: number | null; average: number | null };
export type Summary = {
  change_version?: string | null;
  day: string; month: string; makes: { name: string; count: number }[] | null;
} & ({ partial: true } | {
  partial: false; revisions: Row[]; revisions_partial: boolean;
  current: Period & { deals: Row[]; earlier_deals?: Row[] }; previous: Period;
});

export function useHomeAnalytics(now: number, month: number, offset: number, scope: string) {
  const preference = "redesign.home.analytics." + scope;
  const [expanded, setExpanded] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    storage.getItem<boolean>(preference, true).then(value => {
      if (active) setExpanded(value !== false);
    });
    return () => { active = false; };
  }, [preference]);
  function toggle() {
    if (expanded === null) return;
    setExpanded(!expanded);
    void storage.setItem(preference, !expanded);
  }
  const day = sastDay(now);
  const period = sastDay(sastMonthStart(month)).slice(0, 7);
  const query = day + "|" + period;
  // Deals done needs the same archived outcomes even when the analytics panel is hidden.
  const { data, error, reload } = useScopedLoad<Summary>(async signal => {
    const result = await apiFetch("/api/dealer/home-analytics?months_back=" + offset, { signal });
    if (!result?.month || !result.day) throw new Error("Missing analytics");
    return result;
  }, {
    clearOnDenied: true, watch: true, channel: "dealer_version",
    skipUnchanged: true, requestKey: query, key: () => query, versionOf: result => result.change_version,
  });
  const snapshot = data?.month === period && data.day === day ? data : null;
  return { snapshot, error, reload, expanded, toggle };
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
    const until = feedUntil(car);
    if (start && until !== null && until > now && car.can_place_cover !== false &&
        car.cover_count === 0 && car.open_cover_count === 0 && now - start.getTime() >= 86_400_000) {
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
