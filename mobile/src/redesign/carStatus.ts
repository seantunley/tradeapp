/**
 * A dealer's own car as the Car Feed screens name it (Home, Submissions, History): its status tag (prototype app.js
 * `ST`) and where it stands in the live feed (`feedLine`).
 */
import { dayMonthYear } from "./format";
import type { Stage } from "./vehicle/model";

/** The live feed (#454): a loaded car is in Give cover for 14 days from loading; covers stay open until the outcome. */
export const FEED_DAYS = 14;

/**
 * When the car leaves the live feed, in ms: the server's `feed_until` when it sends one (#455), otherwise worked out
 * the same way, from when the car was loaded. Null when neither is known.
 */
export function feedUntil(s: Record<string, any> | null | undefined): number | null {
  const sent = Date.parse(s?.feed_until ?? "");
  if (!Number.isNaN(sent)) return sent;
  const made = Date.parse(s?.created_at ?? s?.submitted_at ?? "");
  return Number.isNaN(made) ? null : made + FEED_DAYS * 86_400_000;
}

/** "In the live feed until 12 Dec 2026" or "No longer in the live feed" (prototype `feedLine`). */
export function feedLine(s: Record<string, any> | null | undefined, now = Date.now()) {
  const t = feedUntil(s);
  if (t == null) return "";
  return t > now ? `In the live feed until ${dayMonthYear(new Date(t).toISOString())}` : "No longer in the live feed";
}

/** The status tag for each stage: amber while it's your call, mist while it waits, white once sold, outlined for no deal. */
export const STATUS: Record<Stage, { label: string; tone: "amber" | "dim" | "white" | "line" }> = {
  decide: { label: "Ready to sell", tone: "amber" },
  await: { label: "Awaiting valuation", tone: "dim" },
  done: { label: "Deal done", tone: "white" },
  nodeal: { label: "No deal", tone: "line" },
};
