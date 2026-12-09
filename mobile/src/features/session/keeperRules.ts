/**
 * Keeping a busy person signed in, and warning an idle one (#714; owner, 9 Dec 2026): a session token lasts the idle
 * window and is renewed while the person works, so nobody is signed out mid-task; someone who has gone quiet is asked
 * "Stay signed in?" a few minutes before it ends, and only then, if they don't answer, signed out.
 *
 * This file is the rule, with no timers or screens: what to do now, given when the session ends, how long ago the
 * person last did something, and whether a request is still on its way. SessionKeeper.tsx runs it.
 */

/** A session as the app tracks it: when it ends (this device's clock, from the server's), the idle window and the
 *  warning time. */
export type SessionClock = { expiresAt: number; idleMs: number; warnMs: number };

/** What the server says (GET /auth/session, POST /auth/renew): seconds, and its own clock so a wrong device clock
 *  never matters. */
export type SessionInfo = { expires_at: number; server_time: number; idle_seconds: number; warn_seconds: number };

export function clockFrom(info: SessionInfo, now: number): SessionClock {
  return { expiresAt: now + (info.expires_at - info.server_time) * 1000, idleMs: info.idle_seconds * 1000, warnMs: info.warn_seconds * 1000 };
}

/** Someone who did something (a click, a key, a touch, a scroll) in the last 2 minutes is working. */
export const ACTIVE_MS = 2 * 60 * 1000;

export type Step = "none" | "renew" | "warn" | "end";

/**
 * - Working: renew quietly once half the window has been used, so there is always room; never a warning, never an end.
 * - Quiet, with time left: nothing, until the warning time, then the "Stay signed in?" question.
 * - Quiet and it has run out: end it; but never under a request that is still being answered (`busy`): a write must
 *   finish, so the end waits for the next look.
 */
export function nextStep(s: SessionClock, now: number, lastActivity: number, busy: boolean): Step {
  const left = s.expiresAt - now;
  if (now - lastActivity < ACTIVE_MS) return left < s.idleMs / 2 ? "renew" : "none";
  if (left <= 0) return busy ? "none" : "end";
  return left <= s.warnMs ? "warn" : "none";
}

/** "4:32": the countdown in the warning. */
export function formatLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export const IDLE_NOTICE = "You were signed out because you were away for a while. Please sign in again.";
