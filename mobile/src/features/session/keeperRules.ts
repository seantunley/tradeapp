/**
 * Keeping a busy person signed in, and warning an idle one (#714; owner, 9 Dec 2026): a session token lasts the idle
 * window and is renewed while the person works, so nobody is signed out mid-task; someone who has gone quiet is asked
 * "Stay signed in?" a few minutes before it ends, and only then, if they don't answer, signed out.
 *
 * This file is the rule, with no timers or screens: what to do now, given when the session ends, when the person last did
 * something, when it was last renewed, and whether a write is still on its way. SessionKeeper.tsx runs it.
 *
 * TRUE inactivity (the reviews of PR #717): this screen's end is a whole window after the last WORK (idleEnd), whether or
 * not the renewal that follows work gets through. So a person who worked at minute 14 of a 30-minute window is ended at
 * minute 44, not minute 30; and one who walked away with the network down is still warned and signed out on time, instead of
 * the failed renewal being tried for ever on an open screen. Someone who is working is never warned or ended here.
 */

/** A session as the app tracks it: when it ends (this device's clock, from the server's), the idle window and the
 *  warning time. */
export type SessionClock = { expiresAt: number; idleMs: number; warnMs: number };

/** What the server says (GET /auth/session, POST /auth/renew): seconds, and its own clock so a wrong device clock
 *  never matters. */
export type SessionInfo = { expires_at: number; server_time: number; idle_seconds: number; warn_seconds: number;
  /** The sign-in this answer is about (null for a token from before families) and whose it is. */
  family?: string | null; user_id?: string };

export function clockFrom(info: SessionInfo, now: number): SessionClock {
  return { expiresAt: now + (info.expires_at - info.server_time) * 1000, idleMs: info.idle_seconds * 1000, warnMs: info.warn_seconds * 1000 };
}

/** The window used when a sign-in did not say its own (an older server): the shortest there is, an admin's. */
export const SHORTEST_WINDOW = { idle_seconds: 1800, warn_seconds: 300 };

/** The wait before the session's end is asked for again: 30 seconds, doubling to 5 minutes. Only the asking slows down;
 *  the screen's own deadline is checked at every look, whether or not an answer ever comes. */
export const readAgainAfter = (tries: number) => Math.min(30_000 * 2 ** (tries - 1), 5 * 60_000);

/** While someone works, the session is renewed at most this often (the server refuses faster than 2 seconds). */
export const RENEW_EVERY_MS = 60_000;
/** With less than this left and work since the last renewal, renew at once, without waiting for the minute. */
export const URGENT_MS = 2 * 60_000;

export type Step = "none" | "renew" | "warn" | "end";

/** When this screen signs the person out if they do nothing more: a whole window after their last work. With no work since
 *  the last renewal the server's end counts too, when it is sooner (a page opened on a session that was already running out).
 *  With work not yet renewed it doesn't: that renewal moves it, and someone working is not cut off while it is retried. */
export const idleEnd = (s: SessionClock, lastActivity: number, lastRenew: number): number =>
  lastActivity > lastRenew ? lastActivity + s.idleMs : Math.min(s.expiresAt, lastActivity + s.idleMs);

/**
 * - Run out: end it, whatever happened to the renewals; but never under a write that is still being answered (`busy`,
 *   which src/api.ts bounds): the end waits for the next look.
 * - In the warning time: the "Stay signed in?" question. Failed renewals are not retried from here on: only the person
 *   (the button, or any work) can keep the session now.
 * - Work since the last renewal: renew, once a minute, or at once when the server's end is near.
 */
export function nextStep(s: SessionClock, now: number, lastActivity: number, lastRenew: number, busy: boolean): Step {
  const left = idleEnd(s, lastActivity, lastRenew) - now;
  if (left <= 0) return busy ? "none" : "end";
  if (left <= s.warnMs) return "warn";
  return lastActivity > lastRenew && (s.expiresAt - now < URGENT_MS || now - lastRenew >= RENEW_EVERY_MS) ? "renew" : "none";
}

/** "4:32": the countdown in the warning. */
export function formatLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export const IDLE_NOTICE = "You were signed out because you were away for a while. Please sign in again.";
export const SIGNED_OUT_ELSEWHERE = "You were signed out in another window. Please sign in again.";

/** What one browser's tabs share (localStorage): the session's end and the last work, so a person working in one tab is not
 *  warned or signed out by another that sat quiet (the tabs share one sign-in). It belongs to ONE sign-in (`family`, the
 *  server's id for it): another sign-in of the same person never lends its end to this one. */
export type Shared = { uid: string; family: string | null; expiresAt: number; lastRenew: number; lastActivity: number; at: number };
/** A record older than this was left by a tab that is gone: never a reason to act on another person's sign-in. */
export const SHARED_FRESH_MS = 60_000;

export type TabView = { uid: string; family: string | null; clock: SessionClock | null; lastRenew: number; lastActivity: number };

/** The tab's own view brought up to date with what another tab of the SAME sign-in renewed or did: the latest of each.
 *  `relearn`: another tab of the same person is on a different sign-in (they signed in again there): the token the tabs
 *  share is that one's, so this tab asks the server about it, and keeps its own deadline meanwhile. The last work counts
 *  for every tab of the same person, whichever sign-in it was under. Another person's record is never used. */
export function merge(own: TabView, shared: Shared | null, now: number): TabView & { relearn: boolean; otherPerson: boolean } {
  if (!shared || !own.uid) return { ...own, relearn: false, otherPerson: false };
  if (shared.uid !== own.uid) return { ...own, relearn: false, otherPerson: now - shared.at < SHARED_FRESH_MS }; // someone else is signed in, in a live tab
  const lastActivity = Math.max(own.lastActivity, shared.lastActivity);
  if (!own.family) return { ...own, lastActivity, relearn: false, otherPerson: false };
  if (shared.family !== own.family) return { ...own, lastActivity, relearn: !!shared.family, otherPerson: false };
  const clock = own.clock && shared.expiresAt > own.clock.expiresAt ? { ...own.clock, expiresAt: shared.expiresAt } : own.clock;
  return { ...own, clock, lastRenew: Math.max(own.lastRenew, shared.lastRenew), lastActivity, relearn: false, otherPerson: false };
}
