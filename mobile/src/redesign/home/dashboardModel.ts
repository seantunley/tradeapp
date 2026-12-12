import { parseTime, sastDay, sastMonth } from "@/src/utils/sast";
import { type Row, type Todo, worklistStatus } from "./model";

export const outcomes = [
  { key: "stock", label: "Kept for stock", color: "#76e6ac" },
  { key: "cover", label: "Sold for cover", color: "#89b8ff" },
  { key: "outside", label: "Sold outside TradeApp", color: "#edbd78" },
  { key: "unknown", label: "Unclassified", color: "#b4bbc4" },
] as const;
export type Outcome = typeof outcomes[number]["key"];
export type Filter = "mine" | "available" | "today" | "covered" | "deals" | Outcome;

export function outcome(row: Row) {
  return outcomes.find(o => o.key === row.deal?.buyer?.kind) ?? outcomes[3];
}

export function dealTime(row: Row) {
  return row.deal?.sold_at ?? row.deal?.purchased_at ?? row.deal?.updated_at;
}

/** Same date as Home's monthly summary. Unknown legacy buyers still reconcile to the total. */
export function dealBreakdown(mine: Row[], month: number) {
  const deals = mine.filter(row => {
    const at = row.deal?.done === true && parseTime(dealTime(row));
    return at && sastMonth(at) === month;
  });
  const groups = outcomes.map(o => ({ ...o, rows: deals.filter(row => outcome(row).key === o.key) }))
    .filter(o => o.key !== "unknown" || o.rows.length);
  return { deals, groups };
}

export function dashboardCars(items: Todo[], given: Row[] | null, now: number) {
  const day = sastDay(now);
  const mine: Row[] = [], available: Row[] = [], today: Row[] = [];
  const covered = new Map<string, Row>();
  for (const row of items) {
    if (row.k === "given") covered.set(row.id, row.s);
    else if (row.k === "give") {
      if (row.s.can_place_cover === false || (row.at != null && row.at <= now)) continue;
      const car = { ...row.s, queueLabel: worklistStatus(row).label };
      available.push(car);
      if (sastDay(row.s.created_at ?? row.s.submitted_at) === day) today.push(car);
    } else mine.push(row.s);
  }
  // Standing covers win. The compact history is newest first and may have several offers on one vehicle.
  for (const car of given ?? []) if (!covered.has(car.id)) covered.set(car.id, car);
  return { mine, available, today, covered: Array.from(covered.values()), active: new Set(items.filter(i => i.k === "given").map(i => i.id)) };
}
