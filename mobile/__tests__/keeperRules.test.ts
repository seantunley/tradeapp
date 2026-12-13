/** #714 (owner, 9 Dec 2026; review of PR #717): a busy person is never signed out; an idle one is asked first. The rule,
 *  with no timers: what to do given when the session ends, the last work, the last renewal and any write still on its way. */
import { describe, expect, it } from "@jest/globals";

import {
  clockFrom, formatLeft, idleEnd, merge, nextStep, readAgainAfter, RENEW_EVERY_MS, SHARED_FRESH_MS, URGENT_MS, type SessionClock, type Shared,
} from "@/src/features/session/keeperRules";

const MIN = 60_000;
// a dealer's window: 60 minutes, warned 5 minutes before; "now" is 0 and the session ends at `left`
const at = (left: number): SessionClock => ({ expiresAt: left, idleMs: 60 * MIN, warnMs: 5 * MIN });

describe("someone who is working (work since the last renewal)", () => {
  it("is renewed about once a minute, not on every look", () => {
    expect(RENEW_EVERY_MS).toBe(MIN);
    expect(nextStep(at(50 * MIN), 0, -1000, -30_000, false)).toBe("none");          // renewed 30 s ago: wait
    expect(nextStep(at(50 * MIN), 0, -1000, -MIN, false)).toBe("renew");             // a minute ago: renew
    expect(nextStep(at(50 * MIN), 0, -1000, -10 * MIN, false)).toBe("renew");
  });

  it("is renewed at once when the server's end is near, never warned and never ended", () => {
    expect(URGENT_MS).toBe(2 * MIN);
    for (const left of [URGENT_MS - 1, MIN, 1000, 0, -MIN]) {        // even past it: the last work was a second ago
      expect(nextStep(at(left), 0, -1000, -5000, false)).toBe("renew");
      expect(nextStep(at(left), 0, -1000, -5000, true)).toBe("renew");
    }
    expect(nextStep(at(URGENT_MS), 0, -1000, -5000, false)).toBe("none");            // 2 minutes left, renewed 5 s ago
  });

  it("the end is always a whole window after the last renewal, so work at minute 14 is never ended at minute 30", () => {
    // a 30-minute window renewed at minute 14 (the last work): it ends at minute 44, not minute 30
    const renewedAt14 = { expiresAt: 14 * MIN + 30 * MIN, idleMs: 30 * MIN, warnMs: 5 * MIN };
    expect(nextStep(renewedAt14, 30 * MIN, 14 * MIN, 14 * MIN, false)).toBe("none"); // minute 30: 14 minutes left, quiet
    expect(nextStep(renewedAt14, 39 * MIN, 14 * MIN, 14 * MIN, false)).toBe("warn"); // minute 39: five minutes left
    expect(nextStep(renewedAt14, 44 * MIN, 14 * MIN, 14 * MIN, false)).toBe("end");  // minute 44
  });
});

describe("someone who worked, then walked away while no renewal gets through (review of PR #717)", () => {
  // a 60-minute window from minute 0, one click at minute 1, every renewal refused or offline since
  const step = (minute: number, busy = false) => nextStep(at(60 * MIN), minute * MIN, MIN, 0, busy);

  it("is warned and signed out a window after that click, like anyone else", () => {
    expect(step(2)).toBe("renew");
    expect(step(55)).toBe("renew");                                                  // still tried, until the warning
    expect(step(56)).toBe("warn");
    expect(step(60)).toBe("warn");
    expect(step(61)).toBe("end");
    expect(step(121)).toBe("end");
    expect(step(61, true)).toBe("none");                                             // a save on its way still finishes
  });

  it("a renewal that gets through late doesn't give the empty screen another hour", () => {
    const renewedAt40 = at(100 * MIN);                                               // the server now says minute 100
    expect(idleEnd(renewedAt40, MIN, 40 * MIN)).toBe(61 * MIN);
    expect(nextStep(renewedAt40, 50 * MIN, MIN, 40 * MIN, false)).toBe("none");
    expect(nextStep(renewedAt40, 56 * MIN, MIN, 40 * MIN, false)).toBe("warn");
    expect(nextStep(renewedAt40, 61 * MIN, MIN, 40 * MIN, false)).toBe("end");
  });

  it("the server's end counts when it is sooner, on a page opened on a session already running out", () => {
    expect(nextStep(at(4 * MIN), 0, 0, 0, false)).toBe("warn");
  });
});

describe("someone who has gone quiet (no work since the last renewal)", () => {
  it("is left alone while there is plenty of time", () => {
    expect(nextStep(at(40 * MIN), 0, -20 * MIN, -20 * MIN, false)).toBe("none");
    expect(nextStep(at(5 * MIN + 1), 0, -55 * MIN + 1, -55 * MIN + 1, false)).toBe("none");
  });

  it("is asked 'Stay signed in?' in the warning window, then ended only when it has run out", () => {
    expect(nextStep(at(5 * MIN), 0, -55 * MIN, -55 * MIN, false)).toBe("warn");
    expect(nextStep(at(1), 0, -59 * MIN, -59 * MIN, false)).toBe("warn");
    expect(nextStep(at(0), 0, -60 * MIN, -60 * MIN, false)).toBe("end");
    expect(nextStep(at(-3 * MIN), 0, -63 * MIN, -63 * MIN, false)).toBe("end");     // the tab was asleep: ended when it wakes
  });

  it("is never ended under a write that is still being answered", () => {
    expect(nextStep(at(0), 0, -60 * MIN, -60 * MIN, true)).toBe("none");            // a save must finish; looked at again
    expect(nextStep(at(-MIN), 0, -61 * MIN, -61 * MIN, true)).toBe("none");
    expect(nextStep(at(0), 0, -60 * MIN, -60 * MIN, false)).toBe("end");
  });
});

describe("the clock from the server", () => {
  it("uses the server's clock, so a wrong device clock doesn't matter", () => {
    const device = 5_000_000_000_000; // the device thinks it is far in the future
    const c = clockFrom({ expires_at: 1000 + 1800, server_time: 1000, idle_seconds: 1800, warn_seconds: 300 }, device);
    expect(c).toEqual({ expiresAt: device + 1800 * 1000, idleMs: 1800 * 1000, warnMs: 300 * 1000 });
  });
});

it("the session's end is asked for again after 30 seconds, doubling to 5 minutes", () => {
  expect([1, 2, 3, 4, 5, 6, 50].map(readAgainAfter)).toEqual([30_000, MIN, 2 * MIN, 4 * MIN, 5 * MIN, 5 * MIN, 5 * MIN]);
});

const mergeAt = (own: Parameters<typeof merge>[0], sh: Shared | null) => merge(own, sh, 1000);

describe("tabs of one browser share one clock", () => {
  const own = { uid: "u1", family: "F1", clock: at(10 * MIN), lastRenew: 1000, lastActivity: 2000 };
  const shared = (over: Partial<Shared> = {}): Shared => ({ uid: "u1", family: "F1", expiresAt: 40 * MIN, lastRenew: 5000, lastActivity: 6000, at: 900, ...over });

  it("takes the later end and the later renewal and work another tab reported", () => {
    const m = mergeAt(own, shared());
    expect(m.clock?.expiresAt).toBe(40 * MIN);
    expect(m.lastRenew).toBe(5000);
    expect(m.lastActivity).toBe(6000);
  });

  it("never moves anything back", () => {
    const m = mergeAt(own, shared({ expiresAt: MIN, lastRenew: 1, lastActivity: 1 }));
    expect(m.clock?.expiresAt).toBe(10 * MIN);
    expect(m.lastRenew).toBe(1000);
    expect(m.lastActivity).toBe(2000);
  });

  it("never lends another person's clock, and says so when that person is signed in in a live tab", () => {
    const m = mergeAt(own, shared({ uid: "u2", expiresAt: 90 * MIN }));
    expect(m.clock?.expiresAt).toBe(10 * MIN);                      // never used
    expect(m.otherPerson).toBe(true);                               // a live tab (written 100 ms ago): this screen is the old person's
    expect(mergeAt(own, shared({ uid: "u2", at: 1000 - SHARED_FRESH_MS - 1 })).otherPerson).toBe(false); // left by a tab long gone
    expect(mergeAt(own, null)).toEqual({ ...own, relearn: false, otherPerson: false });  // nothing shared
  });

  it("another sign-in of the same person never lends its end to this one; this tab asks the server instead", () => {
    const m = mergeAt(own, shared({ family: "F2", expiresAt: 90 * MIN }));
    expect(m.clock?.expiresAt).toBe(10 * MIN);                      // not taken
    expect(m.lastRenew).toBe(1000);
    expect(m.relearn).toBe(true);                                   // the shared token is that other sign-in's
    expect(m.lastActivity).toBe(6000);                              // but it is the same person, working
    expect(mergeAt(own, shared({ family: null })).relearn).toBe(false); // a record with no sign-in named: nothing to learn from
    expect(mergeAt({ ...own, family: null }, shared()).relearn).toBe(false); // this tab doesn't know its own yet: no merge
    expect(mergeAt({ ...own, family: null }, shared()).clock?.expiresAt).toBe(10 * MIN);
  });

  it("a quiet tab that sees the other tab's renewal is no longer due a warning", () => {
    const quiet = at(4 * MIN);                                                        // would warn now
    expect(nextStep(quiet, 0, -50 * MIN, -50 * MIN, false)).toBe("warn");
    const m = mergeAt({ uid: "u1", family: "F1", clock: quiet, lastRenew: -50 * MIN, lastActivity: -50 * MIN },
      { uid: "u1", family: "F1", expiresAt: 60 * MIN, lastRenew: -1000, lastActivity: -1000, at: 900 });
    expect(nextStep(m.clock!, 0, m.lastActivity, m.lastRenew, false)).toBe("none");
  });
});

describe("the countdown", () => {
  it("reads minutes and seconds, never negative", () => {
    expect(formatLeft(272_000)).toBe("4:32");
    expect(formatLeft(300_000)).toBe("5:00");
    expect(formatLeft(59_001)).toBe("1:00");
    expect(formatLeft(9_000)).toBe("0:09");
    expect(formatLeft(-5000)).toBe("0:00");
  });
});
