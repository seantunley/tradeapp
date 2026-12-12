import { parseTime, sastDay, sastMonth } from "@/src/utils/sast";
import { inFilter, type Row, type Todo, worklistStatus } from "./model";

export const outcomes = [
  { key: "stock", label: "Kept for stock", color: "#76e6ac" },
  { key: "cover", label: "Sold for cover", color: "#89b8ff" },
  { key: "outside", label: "Sold outside TradeApp", color: "#edbd78" },
  { key: "unknown", label: "Unclassified", color: "#b4bbc4" },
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
  const mineDue: Row[] = [], queueDue: Row[] = [];
  const covered = new Map<string, Row>();
  for (const row of items) {
    if (row.k === "given") covered.set(row.id, row.s);
    else if (row.k === "give") {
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
  // Standing covers win. The compact history is newest first and may have several offers on one vehicle.
  for (const car of given ?? []) if (!covered.has(car.id)) covered.set(car.id, car);
  // An older server may omit a status. Never count that as "not viewed" or "no cover".
  const earliest = (a: Row, b: Row) => a.deadline - b.deadline;
  const summaries = [
    { title: "Receiving cover", source: "mine", total: mine.length, unit: "with cover", color: "#7ce6af",
      first: { key: "hasCover", label: "With open cover", rows: mine.filter(r => r.open_cover_count > 0) },
      second: { key: "needsCover", label: "No open cover", rows: mine.filter(r => r.open_cover_count === 0) },
      due: { key: "mineDue", label: "My submissions leaving within 24h", rows: mineDue.sort(earliest) } },
    { title: "Giving cover", source: "available", total: available.length, unit: "viewed", color: "#89b8ff",
      first: { key: "viewed", label: "Viewed before", rows: available.filter(r => r.viewed_before === true) },
      second: { key: "unseen", label: "Not yet viewed", rows: available.filter(r => r.viewed_before === false) },
      due: { key: "queueDue", label: "Available cars leaving within 24h", rows: queueDue.sort(earliest) } },
  ] as const;
  return { mine, available, today, summaries, covered: Array.from(covered.values()), active: new Set(items.filter(i => i.k === "given").map(i => i.id)) };
}
