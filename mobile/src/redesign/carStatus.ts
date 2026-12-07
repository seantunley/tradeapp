/**
 * A dealer's own car as the Car Feed screens name it (Home, Submissions): its status tag (prototype app.js `ST`, plus
 * No valuation) and where it stands in the live feed (`feedLine`).
 */
import { dayMonthYear } from "./format";
import { stageOf, type Stage } from "./vehicle/model";

/** The live feed (#454): a loaded car is in Give cover for 14 days from loading; covers stay open until the outcome. */
export const FEED_DAYS = 14;

/**
 * When the car leaves the live feed, in ms. The server's `feed_until` is the answer (#455, sent with every car in the
 * dealer's lists); only a car without one is worked out the same way, from when it was loaded. Null when neither.
 */
export function feedUntil(s: Record<string, any> | null | undefined): number | null {
  const sent = Date.parse(s?.feed_until ?? "");
  if (!Number.isNaN(sent)) return sent;
  const made = Date.parse(s?.created_at ?? s?.submitted_at ?? "");
  return Number.isNaN(made) ? null : made + FEED_DAYS * 86_400_000;
}

/** "In the live feed until 12 Dec 2026" or "No longer in the live feed" (prototype `feedLine`). A server that says the
 *  car takes no covers now (`can_place_cover` false) is believed over the date. */
export function feedLine(s: Record<string, any> | null | undefined, now = Date.now()) {
  if (s?.can_place_cover === false) return "No longer in the live feed";
  const t = feedUntil(s);
  if (t == null) return "";
  return t > now ? `In the live feed until ${dayMonthYear(new Date(t).toISOString())}` : "No longer in the live feed";
}

/** A car's status: its stage, except that a car TransUnion couldn't value, with no outcome yet, is "none". */
export type CarStatus = Stage | "none";
export const statusOf = (s: Record<string, any>): CarStatus => {
  const st = stageOf(s);
  return st === "decide" && s?.status === "declined" ? "none" : st;
};

/** The status tag: amber while it's your call, mist while it waits, white once sold, outlined for no deal or no value. */
export const STATUS: Record<CarStatus, { label: string; tone: "amber" | "dim" | "white" | "line" }> = {
  decide: { label: "Ready to sell", tone: "amber" },
  await: { label: "Awaiting valuation", tone: "dim" },
  done: { label: "Deal done", tone: "white" },
  nodeal: { label: "No deal", tone: "line" },
  none: { label: "No valuation", tone: "line" },
};
