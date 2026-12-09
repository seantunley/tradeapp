/** #714 (owner, 9 Dec 2026): a busy person is never signed out; an idle one is asked first. The rule, with no timers. */
import { describe, expect, it } from "@jest/globals";

import { ACTIVE_MS, clockFrom, formatLeft, nextStep, type SessionClock } from "@/src/features/session/keeperRules";

const MIN = 60_000;
// a dealer's window: 60 minutes, warned 5 minutes before; "now" is 0 and the session ends at `left`
const at = (left: number): SessionClock => ({ expiresAt: left, idleMs: 60 * MIN, warnMs: 5 * MIN });
const idleFor = (min: number) => -min * MIN; // lastActivity, in minutes before now

describe("someone who is working", () => {
  it("is never warned and never ended, however little is left", () => {
    for (const left of [50 * MIN, 10 * MIN, 5 * MIN, 2 * MIN, 1000, 0, -MIN]) {
      expect(["none", "renew"]).toContain(nextStep(at(left), 0, idleFor(0), false));
      expect(["none", "renew"]).toContain(nextStep(at(left), 0, -1000, true));
    }
  });

  it("is renewed quietly once half the window is used, not before", () => {
    expect(nextStep(at(31 * MIN), 0, idleFor(0), false)).toBe("none");
    expect(nextStep(at(30 * MIN + 1), 0, idleFor(1), false)).toBe("none");
    expect(nextStep(at(29 * MIN), 0, idleFor(1), false)).toBe("renew");
    expect(nextStep(at(0), 0, idleFor(1), false)).toBe("renew"); // even at the very end: renew, don't end
  });

  it("counts as working for two minutes after the last click, key, touch or scroll", () => {
    expect(ACTIVE_MS).toBe(2 * MIN);
    expect(nextStep(at(4 * MIN), 0, -(ACTIVE_MS - 1), false)).toBe("renew");
    expect(nextStep(at(4 * MIN), 0, -ACTIVE_MS, false)).toBe("warn");      // quiet for two minutes: now idle
  });
});

describe("someone who has gone quiet", () => {
  it("is left alone while there is plenty of time", () => {
    expect(nextStep(at(40 * MIN), 0, idleFor(20), false)).toBe("none");
    expect(nextStep(at(5 * MIN + 1), 0, idleFor(55), false)).toBe("none");
  });

  it("is asked 'Stay signed in?' in the warning window, then ended only when it has run out", () => {
    expect(nextStep(at(5 * MIN), 0, idleFor(55), false)).toBe("warn");
    expect(nextStep(at(1), 0, idleFor(59), false)).toBe("warn");
    expect(nextStep(at(0), 0, idleFor(60), false)).toBe("end");
    expect(nextStep(at(-3 * MIN), 0, idleFor(63), false)).toBe("end");     // the tab was asleep: ended when it wakes
  });

  it("is never ended under a request that is still being answered", () => {
    expect(nextStep(at(0), 0, idleFor(60), true)).toBe("none");            // a write must finish; looked at again
    expect(nextStep(at(-MIN), 0, idleFor(61), true)).toBe("none");
    expect(nextStep(at(0), 0, idleFor(60), false)).toBe("end");
  });
});

describe("the clock from the server", () => {
  it("uses the server's clock, so a wrong device clock doesn't matter", () => {
    const device = 5_000_000_000_000; // the device thinks it is far in the future
    const c = clockFrom({ expires_at: 1000 + 1800, server_time: 1000, idle_seconds: 1800, warn_seconds: 300 }, device);
    expect(c).toEqual({ expiresAt: device + 1800 * 1000, idleMs: 1800 * 1000, warnMs: 300 * 1000 });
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
