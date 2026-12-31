/** Submissions (#480, prototype app.js `vSubs`): the dealer's cars as table rows and phone rows, from /api/submissions/my. */
import { carValues, valueSource } from "@/src/features/vehicle/tuAnswer";
import { feedUntil, needsSubmissionCheck, statusOf, submissionStatusOf, SUBMISSION_STATUS, type SubmissionStatus } from "../carStatus";
import { dayMonthYear, km, rand, vehicleMatchesSearch } from "../format";
import { listPicture } from "../ListPhoto";
import { feedCountdown } from "../vehicle/desktopModel";
import { titleOf } from "../vehicle/model";

export type Row = Record<string, any>;
type StatusFilter = "all" | SubmissionStatus;
export type Filter = StatusFilter | "check";

/** My Valuations opens on the cars still in progress (#1093). Deal done and No deal are a choice away (owner, 29 Dec
 *  2026, #1606) until the car is archived; Valuation History keeps every finished car (#1536). */
export const DEFAULT_FILTER: Filter = "progress";

export const FILTERS = (Object.keys(SUBMISSION_STATUS) as SubmissionStatus[]).map(key => ({ key, label: SUBMISSION_STATUS[key].label }));

export function feedStatus(c: Card, now: number): { label: string; date?: string } {
  if (c.feedAt != null) return { label: feedCountdown(new Date(c.feedAt).toISOString(), now).replace(/ open for covers$/, "") };
  if (c.stage === "done" || c.stage === "nodeal" || c.stage === "none" || c.raw.can_place_cover === false) return { label: "Covers closed" };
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
    id: s.id as string, stage, status: submissionStatusOf(s), needsCheck: needsSubmissionCheck(s), raw: s,
    values, source: valueSource(values),
    title: titleOf(s),
    sub: [s.mileage != null ? km(s.mileage) : null, s.reference].filter(Boolean).join(" · "),
    submitted: dayMonthYear(s.created_at ?? s.submitted_at),
    feedAt: open && s.can_place_cover !== false && (s.feed_until || (stage === "decide" && s.feed_until === undefined)) ? feedUntil(s) : null,
    covers: ((open ? s.open_cover_count : null) ?? s.cover_count ?? 0) as number,
    topValue: top as number | null | undefined,
    top: top ? rand(top) : "—",
    /** The phone row's figure: what it sold for, else My offer; the highest cover is below it (#1590). */
    amountLabel: sold ? "Sold for" : "My offer",
    amount: rand(sold || (s.deal?.dealer_offer_zar ?? s.dealer_offer_zar)),
    photo: listPicture(s),
  };
}

export type Card = ReturnType<typeof card>;

/** A car its dealership can still edit (#1117): no outcome recorded, not declined or already replaced. The server also
 *  refuses an archived car. */
export const editable = (c: Card) => c.status === "progress" && !c.raw.retracted && c.raw.status !== "declined";

/** How many cars each chip would show. */
export function counts(cards: Card[]): Record<Filter, number> {
  const total = { all: cards.length, progress: 0, done: 0, nodeal: 0, check: 0 };
  for (const car of cards) {
    total[car.status]++;
    if (car.needsCheck) total.check++;
  }
  return total;
}

/** The cars a chip and the search show. */
export function pick(cards: Card[], f: Filter, q: string) {
  return cards.filter(c => (f === "check" ? c.needsCheck : f === "all" || c.status === f) && vehicleMatchesSearch(q, c.title, c.raw));
}
