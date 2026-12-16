/**
 * A dealer's own car status and its time in the live feed.
 */
import { dayMonthYear } from "./format";

/** The live feed (#454): a loaded car is in Give cover for 14 days from loading, or the 1 to 30 its dealer chose
 *  (`feed_days`, #1063); covers stay open until the outcome. */
export const FEED_DAYS = 14;
export const MAX_FEED_DAYS = 30;
/** The days as typed on Submit: a whole number from 1 to 30, or null. */
export const feedDaysOf = (typed: string) => {
  const days = /^\d+$/.test(typed) ? Number(typed) : 0;
  return days >= 1 && days <= MAX_FEED_DAYS ? days : null;
};

/**
 * When the car leaves the live feed, in ms. The server's `feed_until` is the answer (#455, sent with every car in the
 * dealer's lists); only a car without one is worked out the same way, from when it was loaded. Null when neither.
 */
export function feedUntil(s: Record<string, any> | null | undefined): number | null {
  const sent = Date.parse(s?.feed_until ?? "");
  if (!Number.isNaN(sent)) return sent;
  const made = Date.parse(s?.created_at ?? s?.submitted_at ?? "");
  return Number.isNaN(made) ? null : made + (s?.feed_days ?? FEED_DAYS) * 86_400_000;
}

/** "In the live feed until 12 Dec 2026" or "No longer in the live feed" (prototype `feedLine`). A server that says the
 *  car takes no covers now (`can_place_cover` false) is believed over the date. */
export function feedLine(s: Record<string, any> | null | undefined, now = Date.now()) {
  if (s?.can_place_cover === false) return "No longer in the live feed";
  const t = feedUntil(s);
  if (t == null) return "";
  return t > now ? `In the live feed until ${dayMonthYear(new Date(t).toISOString())}` : "No longer in the live feed";
}

export const SUBMISSION_STATUS = {
  progress: { label: "In Progress", tone: "dim" },
  done: { label: "Deal Done", tone: "green" },
  nodeal: { label: "No Deal Done", tone: "line" },
} as const;

export type SubmissionStatus = keyof typeof SUBMISSION_STATUS;

export function submissionStatusOf(s: { id?: string; deal?: { done?: boolean | null } | null } | null | undefined): SubmissionStatus {
  if (s?.deal?.done === true) return "done";
  if (s?.deal?.done === false) return "nodeal";
  return "progress";
}

export const CHECK_SUBMISSION = "Check valuation";

export function needsSubmissionCheck(s: { status?: string | null; deal?: { done?: boolean | null } | null } | null | undefined) {
  return s?.status === "declined" && submissionStatusOf(s) === "progress";
}

/** Internal cover workflow, used to work out actions and feed eligibility. */
export type CarStatus = "await" | "decide" | "done" | "nodeal" | "none" | "waiting";
export const statusOf = (s: Record<string, any>): CarStatus => {
  const state = submissionStatusOf(s);
  if (state !== "progress") return state;
  if (s?.status === "declined") return "none";
  if (s?.can_place_cover === true && s.cover_count === 0) return "waiting";
  return s?.status === "priced" ? "decide" : "await";
};
