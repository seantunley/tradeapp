/**
 * TransUnion's latest answer for a car against its last good valuation (#553; the owner on PR #571, 8 December 2026).
 * When the latest lookup (`tu_values_attempt`, for the car's details as they are now) came back without a price, the
 * car page shows that answer: no current trade or retail value, a note saying so, and the older price still visible
 * but labelled as being for the previous details, never as this car's current value. Used by the classic page
 * (useVehicleCore's tuState, TuValuesCard) and the new-look page (useVehicleScreen). Dealer text names only TransUnion.
 */
export type TuPrevious = { trade: number | null; retail: number | null; label: string };
export type TuNoPrice = {
  kind: "not_in_catalogue" | "catalogued_no_values";
  resultCode: string | null;
  mmCode: string | null;
  at: string;
  previous: TuPrevious | null;
  note: string;
};

// A price counts only when finite and positive (a 0 is TransUnion's "no value"), the same as the server's estimate
// rule (core/value_estimate.py) and the report (#709 review).
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** The latest answer, when it had no price and is newer than the car's last good valuation; otherwise null. */
export function latestNoPrice(sub: any): TuNoPrice | null {
  const a = sub?.tu_values_attempt;
  if (!a?.at || num(a.trade) !== null || num(a.retail) !== null || num(a.list_price) !== null) return null;
  const valuedAt: string | null = sub?.tu_values_fetched_at ?? null;
  if (valuedAt && a.at <= valuedAt) return null;
  const trade = num(sub?.tu_values_trade), retail = num(sub?.tu_values_retail);
  // The same details priced before and not now, or details since corrected (or a valuation from before this was kept).
  const same = !!a.key && a.key === sub?.tu_values_valued_key;
  const previous = trade !== null || retail !== null
    ? { trade, retail, label: same ? "Earlier TransUnion value" : "Previous details" } : null;
  const mm = a.mm_code && a.mm_code !== "[]" && a.mm_code !== "0" ? String(a.mm_code) : null;
  const kind = a.result_code !== "MSG039" && mm ? "catalogued_no_values" : "not_in_catalogue";
  const these = previous && !same ? "The corrected details" : "These details";
  // MSG039 ("no vehicle code linked to the input provided") means TransUnion couldn't match the VIN and registration to
  // a vehicle, not that the model is missing from its catalogue (#702: TA-000005's model is in the catalogue).
  const note = kind === "not_in_catalogue"
    ? `TransUnion couldn't match ${previous && !same ? "the corrected" : "this"} VIN and registration to a vehicle. Check both against the licence disc.`
    : `TransUnion recognises ${these.toLowerCase()} but hasn't published trade or retail values yet.`;
  return { kind, resultCode: a.result_code ?? null, mmCode: mm, at: a.at, previous, note };
}

/** "Previous details: R 250 000 trade · R 290 000 retail", with the page's own money format. */
export function previousLine(p: TuPrevious, money: (n: number) => string): string {
  const parts = [p.trade !== null ? `${money(p.trade)} trade` : null, p.retail !== null ? `${money(p.retail)} retail` : null];
  return `${p.label}: ${parts.filter(Boolean).join(" · ")}`;
}

// The estimate's words (owner, 9 Dec 2026, #704), the same in the Trust Report (pdf_valuation/market.py).
export const ESTIMATE_TAG = "Estimate · not TransUnion's value";
export const ESTIMATE_LINE =
  "TransUnion couldn't value this VIN and registration. This estimate is based on the M&M code, year and model only.";
/** TransUnion was never asked for this car: not "couldn't value" (#709 review). */
export const ESTIMATE_LINE_UNASKED =
  "There is no TransUnion value for this car yet. This estimate is based on the M&M code, year and model only.";
export const estimateLine = (answered: boolean) => (answered ? ESTIMATE_LINE : ESTIMATE_LINE_UNASKED);

/** The server's estimated trade and retail (`value_estimate`, backend core/value_estimate.py), when it sent one with a
 *  figure in it: only when the car has no current TransUnion trade and retail. `answered`: TransUnion was asked. */
function estimateOf(sub: any): { trade: number | null; retail: number | null; answered: boolean } | null {
  const e = sub?.value_estimate;
  const trade = num(e?.trade), retail = num(e?.retail);
  return trade !== null || retail !== null ? { trade, retail, answered: e?.answered !== false } : null;
}

/** The trade and retail values to show as this car's current values, and, when the latest answer had no price, its
 *  note and the older price as a labelled line. With no TransUnion trade and retail, the server's estimate stands in,
 *  flagged `estimate` so every place labels it as one and never as TransUnion's (#704). */
export function tuFigures(sub: any, money: (n: number) => string) {
  const latest = latestNoPrice(sub);
  const base = latest
    ? { trade: null, retail: null, note: latest.note, previous: latest.previous ? previousLine(latest.previous, money) : null }
    : { trade: num(sub?.tu_values_trade), retail: num(sub?.tu_values_retail), note: null, previous: null };
  const est = base.trade === null && base.retail === null ? estimateOf(sub) : null;
  return est ? { ...base, trade: est.trade, retail: est.retail, estimate: true, answered: est.answered }
    : { ...base, estimate: false, answered: true };
}

/** A car's trade and retail as every screen shows them (the owner's and a covering dealer's): TransUnion's, or the
 *  estimate, flagged. Labels: "Estimated trade" / "Estimated retail" for an estimate (valueLabel). */
export function carValues(sub: any): { trade: number | null; retail: number | null; estimate: boolean; answered: boolean } {
  const f = tuFigures(sub, String);
  return { trade: f.trade, retail: f.retail, estimate: f.estimate, answered: f.answered };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "January 2027" for the server's "2027-01"; null for anything else. */
export function guideMonth(month: unknown): string | null {
  const [, year, number] = /^(\d{4})-(\d{2})$/.exec(String(month ?? "")) ?? [];
  const name = MONTHS[Number(number) - 1];
  return name ? `${name} ${year}` : null;
}

/** "January 2027 guide": the TransUnion guide a car's shown trade and retail are from (#1593); null for an estimate or
 *  no value. A value from before the month was kept is from the calendar month (UTC) it was looked up in: the only
 *  guide the server asked for then. */
export function tuGuide(sub: any): string | null {
  const v = carValues(sub);
  const month = v.estimate || (v.trade == null && v.retail == null) ? null
    : guideMonth(sub?.tu_values_guide ?? String(sub?.tu_values_fetched_at ?? "").slice(0, 7));
  return month && `${month} guide`;
}

export function valueSource(values: ReturnType<typeof carValues>): "Estimate" | "TransUnion" | null {
  if (values.trade == null && values.retail == null) return null;
  return values.estimate ? "Estimate" : "TransUnion";
}

/** "Trade value" / "Retail value", or "Estimated trade" / "Estimated retail" for an estimate (#704). */
export const valueLabel = (what: "trade" | "retail", estimate: boolean) =>
  estimate ? `Estimated ${what}` : what === "trade" ? "TransUnion trade" : "TransUnion retail";
