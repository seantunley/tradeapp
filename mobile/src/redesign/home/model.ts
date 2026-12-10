/**
 * Home (#477, prototype app.js `vHome`, `homeDesk`, `vSince`): the to-do list, the counts, the covers that are new
 * since the last visit and the recent activity, worked out from the dealer's cars, the cover queue and the covers given.
 */
import { parseTime, sastMonth } from "@/src/utils/sast";
import { carName } from "@/src/utils/carName";
import { feedUntil, statusOf } from "../carStatus";
import { ago, rand } from "../format";
import { titleOf, type Cover } from "../vehicle/model";

export type Row = Record<string, any>;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** "6d 2h", "18h" (prototype `left`); "" once the time has passed. */
export function left(t: number | null, now = Date.now()) {
  if (t == null || t <= now) return "";
  const h = Math.floor((t - now) / HOUR);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h`;
}

const openCount = (s: Row) => (s.open_cover_count ?? s.cover_count ?? 0) as number;

/** Cars ready to sell: your call, with at least one open cover to choose from; soonest out of the live feed first. */
export const readyCars = (mine: Row[]) =>
  mine.filter((s) => statusOf(s) === "decide" && openCount(s) > 0).sort((a, b) => (feedUntil(a) ?? 0) - (feedUntil(b) ?? 0));

/** The spread of a car's open covers, so no single price is suggested (prototype `coverRange`). */
export function coverRange(s: Row, covers: Cover[] | undefined) {
  const a = (covers ?? []).filter((c) => !c.status || c.status === "active").map((c) => c.price_zar);
  if (!a.length) return s.top_cover_zar ? rand(s.top_cover_zar) : "No open covers";
  const lo = Math.min(...a), hi = Math.max(...a);
  return lo === hi ? rand(lo) : `${rand(lo)}–${rand(hi)}`;
}

export type Todo =
  | { k: "call"; id: string; at: number | null; s: Row; isNew: boolean }
  | { k: "mine"; id: string; at: number | null; s: Row }
  | { k: "given"; id: string; at: number | null; s: Row }
  | { k: "give"; id: string; at: number | null; s: Row; declined: number | null };

/** A car of yours still open: no outcome yet (not a deal done, not no deal). Owner, 8 December 2026: Home lists every
 *  one of them, covers or not. */
export const isOpenCar = (s: Row) => { const st = statusOf(s); return st !== "done" && st !== "nodeal"; };

/** Home describes an open submission by what the dealer can do next. */
export const mineLabel = (s: Row) => {
  const status = statusOf(s);
  if (status === "decide") return "Waiting for covers";
  return status === "await" ? "Submission in progress" : "Check submission";
};

export function worklistStatus(row: Todo): { label: string; tone: "green" | "amber" | "dim" } {
  if (row.k === "call") return { label: row.isNew ? "New covers" : "Ready to sell", tone: "green" };
  if (row.k === "mine") return { label: mineLabel(row.s), tone: "dim" };
  if (row.k === "given") return { label: "Cover placed", tone: "green" };
  if (row.declined != null) return { label: "Cover declined", tone: "amber" };
  const count = openCount(row.s);
  if (count > 0) return { label: `${count} cover${count === 1 ? "" : "s"} placed`, tone: "green" };
  if (row.s.viewed_before === true) return { label: "Viewed before", tone: "dim" };
  return { label: "Cover needed", tone: "amber" };
}

/** A car of yours's covers as counted: open ones, none open of some given (declined or withdrawn), or none yet. */
export function coversLine(s: Row) {
  const open = (s.open_cover_count ?? 0) as number, all = (s.cover_count ?? open) as number;
  if (open > 0) return `${open} open cover${open === 1 ? "" : "s"}`;
  return all > 0 ? `None open · ${all} in all` : "None yet";
}

/** When a car of yours leaves the live feed: the server's date, unless it says the car takes no covers now
 *  (`can_place_cover` false: out, whatever the date, as carStatus.feedLine believes it). */
const ownFeedAt = (s: Row) => (s.can_place_cover === false ? null : feedUntil(s));

/** Where a row's car stands in the live feed now: "in", "out", or "unknown" (no date and no word from the server). */
export function feedState(t: { k: string; at: number | null; s: Row }, now = Date.now()): "in" | "out" | "unknown" {
  if (t.s.can_place_cover === false) return "out";
  if (t.at == null) return "unknown";
  return t.at > now ? "in" : "out";
}

/**
 * The home list: first the cars whose owner declined your cover (the queue lists them, #460/#464: give another price),
 * then soonest first: your cars ready to sell, your other open cars (no covers yet, or awaiting a valuation), both by
 * when they leave the live feed, and cars waiting for your cover (by when they stop taking covers). Cars with a
 * standing cover you've given follow the actionable rows. Each car appears once.
 */
export function todo(mine: Row[], queue: Row[], covers: Record<string, Cover[]>, since: number | null, standing: Row[] = []): Todo[] {
  const open = (s: Row) => { const t = Date.parse(s.open_until ?? ""); return Number.isNaN(t) ? null : t; };
  const ready = readyCars(mine);
  const calls: Todo[] = ready.map((s) => ({ k: "call", id: s.id, at: ownFeedAt(s), s,
    isNew: since != null && (covers[s.id] ?? []).some((c) => Date.parse(c.created_at ?? "") > since) }));
  const readyIds = new Set(ready.map((s) => s.id));
  const mines: Todo[] = mine.filter((s) => isOpenCar(s) && !readyIds.has(s.id)).map((s) => ({ k: "mine", id: s.id, at: ownFeedAt(s), s }));
  const seen = new Set<string>(mine.map(s => s.id));
  const newCar = (s: Row) => {
    if (seen.has(s.id)) return false;
    seen.add(s.id);
    return true;
  };
  const given: Todo[] = standing.filter(newCar).map(s => ({ k: "given", id: s.id, at: open(s), s }));
  const gives: Todo[] = queue.filter(newCar)
    .map((s) => ({ k: "give", id: s.id, at: open(s), s, declined: s.my_cover?.status === "declined" ? (s.my_cover.price_zar as number) : null }));
  const first = (t: Todo) => (t.k === "give" && t.declined != null ? 0 : 1);
  const actionable = [...calls, ...mines, ...gives].sort((a, b) => first(a) - first(b) || (a.at ?? Infinity) - (b.at ?? Infinity));
  return [...actionable, ...given];
}

export type TodoFilter = "all" | "call" | "give" | "today";
export const TODO_FILTERS: { key: TodoFilter; label: string; agent?: boolean }[] = [
  { key: "all", label: "All" }, { key: "call", label: "Ready to sell" },
  { key: "give", label: "Give cover", agent: true }, { key: "today", label: "Leaving the feed within 24h" },
];
/** "today": any car on the list, yours or one you can cover, still in the live feed and leaving it within 24 hours
 *  (exactly 24 counts). */
export const inFilter = (f: TodoFilter, t: Todo, now = Date.now()) =>
  f === "all" || (f === "today" ? t.k !== "given" && feedState(t, now) === "in" && t.at! - now <= DAY : t.k === f);

/** Covers that came in on your cars since the last visit, newest car first and highest cover first in each. */
export function sinceList(mine: Row[], covers: Record<string, Cover[]>, since: number | null) {
  if (since == null) return [];
  return readyCars(mine)
    .map((s) => ({ s, all: covers[s.id] ?? [], fresh: (covers[s.id] ?? []).filter((c) => Date.parse(c.created_at ?? "") > since).sort((a, b) => b.price_zar - a.price_zar) }))
    .filter((g) => g.fresh.length);
}

export type Activity = {
  id: string; at: number; kind: "cover" | "outcome" | "queue"; vehicle: Row; text: string; value: string; to: string;
};

/** The six newest things that happened: covers on your cars, covers you gave (the full record, `all=1`), new cars in
 * the queue (not the ones whose owner declined your cover: those are covers you gave). */
export function activity(mine: Row[], queue: Row[], given: Row[], covers: Record<string, Cover[]>, now = Date.now(), limit = 6): Activity[] {
  const short = (s: Row) => carName(null, s.make_name, s.model_name);
  const items: Activity[] = [
    ...mine.flatMap((s) => (covers[s.id] ?? []).map((c) => ({ id: `received:${s.id}:${c.id}`, kind: "cover" as const, vehicle: s,
      at: Date.parse(c.created_at ?? ""), text: `${c.agent_name || "A dealer"} covered your ${short(s)}`, value: rand(c.price_zar), to: `/covers/${s.id}` }))),
    ...given.map((s) => ({ id: `given:${s.my_cover?.id ?? s.id}`, kind: "cover" as const, vehicle: s,
      at: Date.parse(s.my_cover?.created_at ?? ""), text: `You covered the ${short(s)}`, value: rand(s.my_cover?.price_zar), to: `/cover/${s.id}` })),
    ...queue.filter((s) => !s.my_cover).map((s) => ({ id: `queue:${s.id}`, kind: "queue" as const, vehicle: s,
      at: Date.parse(s.created_at ?? ""), text: `New in the queue: ${titleOf(s)}`, value: "", to: `/cover/${s.id}` })),
    ...mine.filter(s => typeof s.deal?.done === "boolean").map(s => ({ id: `outcome:${s.id}`, kind: "outcome" as const, vehicle: s,
      at: Date.parse(s.deal.sold_at ?? s.deal.purchased_at ?? s.deal.updated_at ?? ""),
      text: s.deal.done ? "Deal done" : "No deal", value: s.deal.done ? rand(s.deal.sale_price_zar) : "", to: `/vehicle/${s.id}` })),
  ];
  return items.filter((x) => !Number.isNaN(x.at) && x.at <= now).sort((a, b) => b.at - a.at).slice(0, limit);
}

/** "2h ago" for an activity line. */
export const when = (at: number, now = Date.now()) => ago(new Date(at).toISOString(), now);

/** This month: cars submitted, deals done and covers given. */
export function month(mine: Row[], given: Row[] | null, now = new Date()) {
  const same = (iso: unknown) => { const d = parseTime(iso); return !!d && sastMonth(d) === sastMonth(now); }; // SAST months (#671)
  return {
    submitted: mine.filter((s) => same(s.created_at)).length,
    done: mine.filter((s) => s.deal?.done === true && same(s.deal?.sold_at ?? s.deal?.purchased_at ?? s.deal?.updated_at)).length,
    given: given ? given.filter((s) => same(s.my_cover?.created_at)).length : null,
  };
}
