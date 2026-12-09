/**
 * Keeping a busy person signed in, and warning an idle one (#714; owner, 9 Dec 2026): a session token lasts the idle
 * window and is renewed while the person works, so nobody is signed out mid-task; someone who has gone quiet is asked
 * "Stay signed in?" a few minutes before it ends, and only then, if they don't answer, signed out.
 *
 * This file is the rule, with no timers or screens: what to do now, given when the session ends, when the person last did
 * something, when it was last renewed, and whether a write is still on its way. SessionKeeper.tsx runs it.
 *
 * TRUE inactivity (the review of PR #717): the end is `window` after the last renewal, and a renewal follows any work
 * within a minute, so the end is always at least a whole window after the last work, never earlier (before, a person
 * who worked at minute 14 of a 30-minute window and stopped was ended at minute 30, 16 minutes after their last click).
 * A warning appears only when there has been NO work since the last renewal, never over someone who is working.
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

/** While someone works, the session is renewed at most this often (the server refuses faster than 2 seconds). */
export const RENEW_EVERY_MS = 60_000;
/** With less than this left and work since the last renewal, renew at once, without waiting for the minute. */
export const URGENT_MS = 2 * 60_000;

export type Step = "none" | "renew" | "warn" | "end";

/**
 * - Work since the last renewal: renew (once a minute, or at once when little is left). Never a warning, never an end:
 *   a renewal that fails is simply tried at the next look.
 * - No work since the last renewal, time left: nothing, until the warning time, then the "Stay signed in?" question.
 * - No work and it has run out: end it; but never under a write that is still being answered (`busy`): the end waits
 *   for the next look.
 */
export function nextStep(s: SessionClock, now: number, lastActivity: number, lastRenew: number, busy: boolean): Step {
  const left = s.expiresAt - now;
  if (lastActivity > lastRenew) return left < URGENT_MS || now - lastRenew >= RENEW_EVERY_MS ? "renew" : "none";
  if (left <= 0) return busy ? "none" : "end";
  return left <= s.warnMs ? "warn" : "none";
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
 *  share is that one's, so this tab asks the server about it instead of trusting its own clock. Another person's record is
 *  never used. */
export function merge(own: TabView, shared: Shared | null, now: number): TabView & { relearn: boolean; otherPerson: boolean } {
  if (!shared || !own.uid) return { ...own, relearn: false, otherPerson: false };
  if (shared.uid !== own.uid) return { ...own, relearn: false, otherPerson: now - shared.at < SHARED_FRESH_MS }; // someone else is signed in, in a live tab
  if (!own.family) return { ...own, relearn: false, otherPerson: false };
  if (shared.family !== own.family) return { ...own, relearn: !!shared.family, otherPerson: false };
  const clock = own.clock && shared.expiresAt > own.clock.expiresAt ? { ...own.clock, expiresAt: shared.expiresAt } : own.clock;
  return { ...own, clock, lastRenew: Math.max(own.lastRenew, shared.lastRenew), lastActivity: Math.max(own.lastActivity, shared.lastActivity), relearn: false, otherPerson: false };
}
