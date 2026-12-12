/** Give cover (Car Feed #478): what the list and the cover form draw, from the API's figures. */
import { rand } from "../format";
import type { GiveCar } from "./filters";
import type { Tab } from "./useGiveCover";

/** Where a cover sits against the trade value; against the estimated one when that stands in (#704). */
export function coverHint(val: number | null, trade: number | null, retail: number | null, estimate = false) {
  const tv = estimate ? "the estimated trade value" : "the trade value";
  if (!val) return "Inside the band is where most covers land";
  if (retail && val > retail) return estimate ? "Above the estimated retail. Double-check." : "Above retail. Double-check.";
  if (trade && val > trade * 1.05) return `Above ${tv}`;
  if (trade && val < trade * 0.95) return `Below ${tv}`;
  return trade ? `Close to ${tv}` : "";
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
    lo: k(trade * 0.95), hi: k(trade * 1.05),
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
  if (my?.status === "declined") return { label: `Declined ${rand(my.price_zar)}${takesCovers(c) ? " · give another price" : ""}`, tone: "white" };
  if (my) return { label: `Your cover ${rand(my.price_zar)}`, tone: "green" };
  if (tab === "declined") return { label: "Declined by you", tone: "dim" };
  return null;
}

/** The car still takes covers: the server's `can_place_cover` when it sends one (#455), otherwise yes (main). */
export const takesCovers = (c: { can_place_cover?: boolean | null; [k: string]: unknown } | null | undefined) => c?.can_place_cover !== false;

/** What the phone feed's counter says: "2 of 7 waiting". */
export const feedCount = (i: number, n: number) => (n ? `${Math.min(i + 1, n)} of ${n} waiting` : "");
