/** Give cover (Car Feed #478): what the list and the cover form draw, from the API's figures. */
import { rand } from "../format";
import type { GiveCar } from "./filters";
import type { Tab } from "./useGiveCover";

/** The band around the trade value: 5% either side, both edges inside it. Worked out once, so the dial, the hint and the
 *  colour of a percentage always agree. (trade * 105) / 100 is exact for whole rand at the edge; trade * 1.05 isn't. */
export const tradeBand = (trade: number) => ({ lo: (trade * 95) / 100, hi: (trade * 105) / 100 });
export const bandSide = (val: number, trade: number): "below" | "inside" | "above" => {
  const { lo, hi } = tradeBand(trade);
  return val < lo ? "below" : val > hi ? "above" : "inside";
};

/** Where a cover sits against the trade value; against the estimated one when that stands in (#704). */
export function coverHint(val: number | null, trade: number | null, retail: number | null, estimate = false) {
  const tv = estimate ? "the estimated trade value" : "the trade value";
  if (!val) return "Inside the band is where most covers land";
  if (retail && val > retail) return estimate ? "Above the estimated retail. Double-check." : "Above retail. Double-check.";
  if (!trade) return "";
  return { above: `Above ${tv}`, below: `Below ${tv}`, inside: `Close to ${tv}` }[bandSide(val, trade)];
}

/**
 * The cover gauge (app.js coverInput / the open row): the band 5% either side of the TransUnion trade value (the same
 * band the cover hint uses), on a scale from 85% of trade to 5% over retail, widened to take the typed cover.
 * Null without a trade value: the gauge never draws a value of its own.
 */
export function coverGauge(trade: number | null | undefined, retail: number | null | undefined, val: number | null | undefined) {
  if (typeof trade !== "number" || trade <= 0) return null;
  const k = (n: number) => Math.round(n / 1000) * 1000;
  const top = typeof retail === "number" && retail > trade ? retail : trade * 1.1;
  return {
    ...tradeBand(trade), // not rounded: a needle just outside must not sit inside the green
    min: k(Math.min(trade * 0.85, val ?? Infinity)), max: k(Math.max(top * 1.05, val ?? 0)),
  };
}

/** The reconditioning estimate: the stored total, else the sum of its items. */
export const reconTotal = (sub: { reconditioning_total_zar?: number | null; reconditioning_items?: { amount_zar?: unknown }[] | null } | null | undefined) =>
  sub?.reconditioning_total_zar ?? (sub?.reconditioning_items ?? []).reduce((a, r) => a + (Number(r?.amount_zar) || 0), 0);

/** The tag under a car's name in the list: a declined cover to price again, your standing cover, or a declined car. */
export function rowTag(c: GiveCar, tab: Tab): { label: string; tone: "white" | "green" | "dim" } | null {
  const my = c.my_cover;
  // The owner declined it: another price while the car takes covers (#442, #454; can_place_cover).
  if (my?.status === "cancelled") return { label: "Cancelled · vehicle changed", tone: "dim" };
  if (my?.status === "declined") return { label: `Declined ${rand(my.price_zar)}${takesCovers(c) ? " · give another price" : ""}`, tone: "white" };
  if (my) return { label: `Your cover ${rand(my.price_zar)}`, tone: "green" };
  if (tab === "declined") return { label: "Declined by you", tone: "dim" };
  return null;
}

/** The car still takes covers: the server's `can_place_cover` when it sends one (#455), otherwise yes (main). */
export const takesCovers = (c: { can_place_cover?: boolean | null; [k: string]: unknown } | null | undefined) => c?.can_place_cover !== false;

/** Less than a day left to cover it (`timeLeft`'s words): amber on the phone. */
export const closingSoon = (left: string) => left.endsWith(" left") && !left.includes("d ");
