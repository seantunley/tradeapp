import { C, HOME } from "../tokens";
import { parseTime, sastDay, sastMonth, sastStartOfDay } from "@/src/utils/sast";
import { inFilter, type Row, type Todo, worklistStatus } from "./model";

export const outcomes = [
  { key: "stock", label: "Kept for stock", color: C.green },
  { key: "cover", label: "Sold for cover", color: C.sky },
  { key: "outside", label: "Sold outside TradeApp", color: C.amber },
  { key: "unknown", label: "Unclassified", color: HOME.muted },
] as const;
export type Outcome = typeof outcomes[number]["key"];
export type SummaryKey = "hasCover" | "needsCover" | "mineDue" | "viewed" | "unseen" | "queueDue";
export type Filter = SummaryKey | "mine" | "available" | "today" | "covered" | "deals" | Outcome;

export function outcome(row: Row) {
  return outcomes.find(o => o.key === row.deal?.buyer?.kind) ?? outcomes[3];
}

export function dealTime(row: Row) {
  return row.deal?.sold_at ?? row.deal?.purchased_at ?? row.deal?.updated_at;
}

/** The rolling period includes today and the previous 29 SAST calendar days. */
export function dealBreakdown(mine: Row[], period: number | { now: number }) {
  const day = 86_400_000;
  const today = typeof period === "number" ? null : sastStartOfDay(new Date(period.now)).getTime();
  const deals = mine.filter(row => {
    const at = row.deal?.done === true && parseTime(dealTime(row));
    if (!at) return false;
    return today === null ? sastMonth(at) === period
      : at.getTime() >= today - 29 * day && at.getTime() < today + day;
  });
  const groups = outcomes.map(o => ({ ...o, rows: deals.filter(row => outcome(row).key === o.key) }))
    .filter(o => o.key !== "unknown" || o.rows.length);
  return { deals, groups };
}

export function dashboardCars(items: Todo[], given: Row[] | null, now: number) {
  const day = sastDay(now);
  const mine: Row[] = [], available: Row[] = [], today: Row[] = [];
  const mineDue: Row[] = [], queueDue: Row[] = [];
  const covered = new Map<string, Row>();
  for (const row of items) {
    if (row.k === "given") continue;
    if (row.k === "give") {
      if (row.s.can_place_cover === false || (row.at != null && row.at <= now)) continue;
      const car = { ...row.s, queueLabel: worklistStatus(row).label };
      available.push(car);
      if (inFilter("today", row, now)) queueDue.push({ ...car, deadline: row.at });
      if (sastDay(row.s.created_at ?? row.s.submitted_at) === day) today.push(car);
    } else {
      mine.push(row.s);
      if (inFilter("today", row, now)) mineDue.push({ ...row.s, deadline: row.at });
    }
  }
  // Rows are newest first. A page can include vehicles from the previous SAST month.
  const month = sastMonth(new Date(now));
  const active = new Set<string>();
  const add = (car: Row) => {
    const at = parseTime(car.my_cover?.created_at);
    if (at && sastMonth(at) === month && !covered.has(car.id)) covered.set(car.id, car);
  };
  for (const row of items) if (row.k === "given") { active.add(row.id); add(row.s); }
  for (const car of given ?? []) add(car);
  // An older server may omit a status. Never count that as "not viewed" or "no cover".
  const earliest = (a: Row, b: Row) => a.deadline - b.deadline;
  const summaries = [
    { title: "Receiving cover", source: "mine", total: mine.length, unit: "with cover", color: C.green,
      first: { key: "hasCover", label: "With open cover", rows: mine.filter(r => r.open_cover_count > 0) },
      second: { key: "needsCover", label: "No open cover", rows: mine.filter(r => r.open_cover_count === 0) },
      due: { key: "mineDue", label: "My valuations closing within 24h", rows: mineDue.sort(earliest) } },
    { title: "Giving cover", source: "available", total: available.length, unit: "viewed", color: C.sky,
      first: { key: "viewed", label: "Viewed before", rows: available.filter(r => r.viewed_before === true) },
      second: { key: "unseen", label: "Not yet viewed", rows: available.filter(r => r.viewed_before === false) },
      due: { key: "queueDue", label: "Available cars closing within 24h", rows: queueDue.sort(earliest) } },
  ] as const;
  return { mine, available, today, summaries, covered: Array.from(covered.values()), active };
}
