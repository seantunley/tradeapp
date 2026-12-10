/** Submissions (#480, prototype app.js `vSubs`): the dealer's cars as table rows and phone rows, from /api/submissions/my. */
import { carValues, valueSource } from "@/src/features/vehicle/tuAnswer";
import { feedUntil, STATUS, statusOf, type CarStatus } from "../carStatus";
import { dayMonthYear, km, rand, vehicleMatchesSearch } from "../format";
import { feedCountdown } from "../vehicle/desktopModel";
import { titleOf, type Stage } from "../vehicle/model";

export type Row = Record<string, any>;
export type Filter = "all" | CarStatus;

/** Short stage names, for Get cover's list of current cars. */
export const SHORT_STAGE: Record<Stage, string> = { await: STATUS.await.label, decide: "Your call", done: "Done", nodeal: "No deal" };

/** The filter chips, with Check submission only shown when relevant. */
export const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  ...(["decide", "waiting", "await", "done", "nodeal", "none"] as CarStatus[]).map((k) => ({ key: k, label: STATUS[k].label })),
];

export function feedStatus(c: Card, now: number): { label: string; date?: string } {
  if (c.feedAt != null) return { label: feedCountdown(new Date(c.feedAt).toISOString(), now).replace(/ in feed$/, "") };
  if (c.stage === "done" || c.stage === "nodeal" || c.stage === "none" || c.raw.can_place_cover === false) return { label: "Off feed" };
  return c.submitted === "—" ? { label: "—" } : { label: "Submitted on", date: c.submitted };
}

export function card(s: Row) {
  const stage = statusOf(s);
  // A car still to decide shows the cover a sale can go to now (open); a decided one the highest it was offered (#236).
  const open = stage === "await" || stage === "decide" || stage === "waiting";
  const top = open ? s.top_cover_zar : s.highest_cover_zar;
  const sold = stage === "done" ? s.deal?.sale_price_zar : null;
  const values = carValues(s);
  return {
    id: s.id as string, stage, raw: s,
    values, source: valueSource(values),
    title: titleOf(s),
    sub: [s.mileage != null ? km(s.mileage) : null, s.reference].filter(Boolean).join(" · "),
    submitted: dayMonthYear(s.created_at ?? s.submitted_at),
    feedAt: open && s.can_place_cover !== false && (s.feed_until || (stage === "decide" && s.feed_until === undefined)) ? feedUntil(s) : null,
    covers: (s.cover_count ?? 0) as number,
    topValue: top as number | null | undefined,
    top: top ? rand(top) : "—",
    /** The phone row's figure: what it sold for, else the top cover. */
    amount: sold ? rand(sold) : top ? rand(top) : "—",
    thumbnail: (s.front_photo ?? s.thumbnail ?? null) as string | null, // the list sends the thumbnail as front_photo
  };
}

export type Card = ReturnType<typeof card>;

/** How many cars each chip would show. */
export const counts = (cards: Card[]) =>
  Object.fromEntries(FILTERS.map((f) => [f.key, f.key === "all" ? cards.length : cards.filter((c) => c.stage === f.key).length])) as Record<Filter, number>;

/** The cars a chip and the search show. */
export function pick(cards: Card[], f: Filter, q: string) {
  return cards.filter(c => (f === "all" || c.stage === f) && vehicleMatchesSearch(q, c.title, c.raw));
}
