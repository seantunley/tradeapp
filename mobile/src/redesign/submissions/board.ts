/** Submissions (#480, prototype app.js `vSubs`): the dealer's cars as table rows and phone rows, from /api/submissions/my. */
import { feedLine, STATUS, statusOf, type CarStatus } from "../carStatus";
import { ago, dayMonthYear, km, rand } from "../format";
import { titleOf, type Stage } from "../vehicle/model";

export type Row = Record<string, any>;
export type Filter = "all" | CarStatus;

/** Short stage names, for Get cover's list of current cars. */
export const SHORT_STAGE: Record<Stage, string> = { await: "Valuing", decide: "Your call", done: "Done", nodeal: "No deal" };

/** The filter chips, in the prototype's order, then No valuation (shown only when a car has none). */
export const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  ...(["decide", "await", "done", "nodeal", "none"] as CarStatus[]).map((k) => ({ key: k, label: STATUS[k].label })),
];

/** Where the car stands (prototype `note`): the live feed while it's your call, the sale, or how long it has waited. */
export function standing(s: Row, stage: CarStatus, now = Date.now()) {
  if (stage === "decide") return feedLine(s, now);
  if (stage === "await") return `Submitted ${ago(s.created_at, now).toLowerCase()}`.trim();
  if (stage === "nodeal") return "Closed without a trade";
  if (stage === "none") return "TransUnion couldn't value it";
  if (s.deal?.buyer?.kind === "stock") return "Kept for stock";
  const at = s.deal?.sold_at ?? s.deal?.purchased_at ?? s.deal?.updated_at;
  return [at ? `Sold ${dayMonthYear(at)}` : "Sold", s.deal?.sale_price_zar ? rand(s.deal.sale_price_zar) : null].filter(Boolean).join(" · ");
}

export function card(s: Row, now = Date.now()) {
  const stage = statusOf(s);
  // A car still to decide shows the cover a sale can go to now (open); a decided one the highest it was offered (#236).
  const open = stage === "await" || stage === "decide";
  const top = open ? s.top_cover_zar : s.highest_cover_zar;
  const sold = stage === "done" ? s.deal?.sale_price_zar : null;
  return {
    id: s.id as string, stage, raw: s,
    title: titleOf(s),
    sub: [s.mileage != null ? km(s.mileage) : null, s.reference].filter(Boolean).join(" · "),
    submitted: dayMonthYear(s.created_at),
    covers: (s.cover_count ?? 0) as number,
    top: top ? rand(top) : "—",
    /** The phone row's figure: what it sold for, else the top cover. */
    amount: sold ? rand(sold) : top ? rand(top) : "—",
    standing: standing(s, stage, now),
    thumbnail: (s.front_photo ?? s.thumbnail ?? null) as string | null, // the list sends the thumbnail as front_photo
    search: [titleOf(s), s.reference, s.vin].join(" ").toLowerCase(),
  };
}

export type Card = ReturnType<typeof card>;

/** How many cars each chip would show. */
export function counts(cards: Card[]): Record<Filter, number> {
  const result: Record<Filter, number> = { all: cards.length, decide: 0, await: 0, done: 0, nodeal: 0, none: 0 };
  for (const c of cards) result[c.stage] += 1;
  return result;
}

/** The cars a chip and the search show. */
export function pick(cards: Card[], f: Filter, q: string) {
  const t = q.trim().toLowerCase();
  return cards.filter((c) => (f === "all" || c.stage === f) && (!t || c.search.includes(t)));
}
