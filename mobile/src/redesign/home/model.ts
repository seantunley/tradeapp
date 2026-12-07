/**
 * Home (#477, prototype app.js `vHome`, `homeDesk`, `vSince`): the to-do list, the counts, the covers that are new
 * since the last visit and the recent activity, worked out from the dealer's cars, the cover queue and the covers given.
 */
import { feedUntil } from "../carStatus";
import { ago, rand } from "../format";
import { stageOf, titleOf, type Cover } from "../vehicle/model";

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
  mine.filter((s) => stageOf(s) === "decide" && openCount(s) > 0).sort((a, b) => (feedUntil(a) ?? 0) - (feedUntil(b) ?? 0));

/** The spread of a car's open covers, so no single price is suggested (prototype `coverRange`). */
export function coverRange(s: Row, covers: Cover[] | undefined) {
  const a = (covers ?? []).filter((c) => !c.status || c.status === "active").map((c) => c.price_zar);
  if (!a.length) return s.top_cover_zar ? rand(s.top_cover_zar) : "No open covers";
  const lo = Math.min(...a), hi = Math.max(...a);
  return lo === hi ? rand(lo) : `${rand(lo)}–${rand(hi)}`;
}

export type Todo =
  | { k: "call"; id: string; at: number | null; s: Row; isNew: boolean }
  | { k: "give"; id: string; at: number | null; s: Row; declined: number | null };

/**
 * The to-do list, soonest first: cars ready to sell (by when they leave the live feed) and cars waiting for your cover
 * (by when they stop taking covers). A cover the owner declined comes back while the car still takes covers (#442).
 */
export function todo(mine: Row[], queue: Row[], given: Row[], covers: Record<string, Cover[]>, since: number | null, now = Date.now()): Todo[] {
  const open = (s: Row) => { const t = Date.parse(s.open_until ?? ""); return Number.isNaN(t) ? null : t; };
  const calls: Todo[] = readyCars(mine).map((s) => ({ k: "call", id: s.id, at: feedUntil(s), s,
    isNew: since != null && (covers[s.id] ?? []).some((c) => Date.parse(c.created_at ?? "") > since) }));
  const back = given.filter((s) => s.my_cover?.status === "declined" && (open(s) ?? 0) > now);
  const gives: Todo[] = [...back.map((s) => ({ s, declined: s.my_cover.price_zar as number })), ...queue.map((s) => ({ s, declined: null }))]
    .map(({ s, declined }) => ({ k: "give", id: s.id, at: open(s), s, declined }));
  return [...calls, ...gives].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}

export type TodoFilter = "all" | "call" | "give" | "today";
export const TODO_FILTERS: { key: TodoFilter; label: string; agent?: boolean }[] = [
  { key: "all", label: "All" }, { key: "call", label: "Ready to sell" },
  { key: "give", label: "Give cover", agent: true }, { key: "today", label: "Leaving the feed within 24h", agent: true },
];
export const inFilter = (f: TodoFilter, t: Todo, now = Date.now()) =>
  f === "all" || (f === "today" ? t.k === "give" && t.at != null && t.at - now < DAY : t.k === f);

/** Covers that came in on your cars since the last visit, newest car first and highest cover first in each. */
export function sinceList(mine: Row[], covers: Record<string, Cover[]>, since: number | null) {
  if (since == null) return [];
  return readyCars(mine)
    .map((s) => ({ s, all: covers[s.id] ?? [], fresh: (covers[s.id] ?? []).filter((c) => Date.parse(c.created_at ?? "") > since).sort((a, b) => b.price_zar - a.price_zar) }))
    .filter((g) => g.fresh.length);
}

export type Activity = { at: number; text: string; value: string; to: string };

/** The six newest things that happened: covers on your cars, covers you gave, new cars in the queue. */
export function activity(mine: Row[], queue: Row[], given: Row[], covers: Record<string, Cover[]>, now = Date.now()): Activity[] {
  const short = (s: Row) => [s.make_name, s.model_name].filter(Boolean).join(" ");
  const items: Activity[] = [
    ...mine.flatMap((s) => (covers[s.id] ?? []).map((c) => ({ at: Date.parse(c.created_at ?? ""), text: `${c.agent_name || "A dealer"} covered your ${short(s)}`, value: rand(c.price_zar), to: `/covers/${s.id}` }))),
    ...given.map((s) => ({ at: Date.parse(s.my_cover?.created_at ?? ""), text: `You covered the ${short(s)}`, value: rand(s.my_cover?.price_zar), to: `/cover/${s.id}` })),
    ...queue.map((s) => ({ at: Date.parse(s.created_at ?? ""), text: `New in the queue: ${titleOf(s)}`, value: "", to: `/cover/${s.id}` })),
  ];
  return items.filter((x) => !Number.isNaN(x.at) && x.at <= now).sort((a, b) => b.at - a.at).slice(0, 6);
}

/** "2h ago" for an activity line. */
export const when = (at: number, now = Date.now()) => ago(new Date(at).toISOString(), now);

/** This month: cars submitted, deals done and covers given. */
export function month(mine: Row[], given: Row[] | null, now = new Date()) {
  const same = (iso: unknown) => { const d = new Date(String(iso ?? "")); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); };
  return {
    submitted: mine.filter((s) => same(s.created_at)).length,
    done: mine.filter((s) => s.deal?.done === true && same(s.deal?.sold_at ?? s.deal?.purchased_at ?? s.deal?.updated_at)).length,
    given: given ? given.filter((s) => same(s.my_cover?.created_at)).length : null,
  };
}
