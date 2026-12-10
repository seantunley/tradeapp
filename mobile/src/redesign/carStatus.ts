/**
 * A dealer's own car status and its time in the live feed.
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

/** Owner-facing status. The underlying deal stage still governs actions. */
export type CarStatus = Stage | "none" | "waiting";
export const statusOf = (s: Record<string, any>): CarStatus => {
  const st = stageOf(s);
  if (st === "done" || st === "nodeal") return st;
  if (s?.status === "declined") return "none";
  if (s?.can_place_cover === true && s.cover_count === 0) return "waiting";
  return s?.status === "priced" ? "decide" : "await";
};

/** The status tag: amber while it's your call, mist while it waits, white once sold, outlined for no deal or no value. */
export const STATUS = {
  decide: { label: "Ready to sell", tone: "green" },
  waiting: { label: "Awaiting covers", tone: "dim" },
  await: { label: "In progress", tone: "dim" },
  done: { label: "Deal done", tone: "white" },
  nodeal: { label: "No deal", tone: "line" },
  none: { label: "Check submission", tone: "line" },
} as const satisfies Record<CarStatus, { label: string; tone: "green" | "dim" | "white" | "line" }>;
