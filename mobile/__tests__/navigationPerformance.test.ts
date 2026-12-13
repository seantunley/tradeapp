import { expect, jest, test } from "@jest/globals";
import { INTENT_TTL, NavigationAttempts } from "@/src/utils/navigationPerformance";

test("a bounded intent is consumed once, superseded, expired or fenced", () => {
  jest.useFakeTimers();
  let now = 10, generation = 1;
  const cancelled = jest.fn();
  const attempts = new NavigationAttempts(() => now, () => generation, cancelled);
  try {
    attempts.begin("vehicle");
    expect(attempts.take("vehicle")).toEqual({ target: "vehicle", at: 10, generation: 1 });
    expect(attempts.take("vehicle")).toBeNull();
    attempts.begin("home");
    attempts.begin("history");
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(attempts.take("vehicle")).toBeNull();
    expect(cancelled).toHaveBeenCalledTimes(2);
    attempts.begin("home");
    generation++;
    expect(attempts.take("home")).toBeNull();
    expect(cancelled).toHaveBeenCalledTimes(2);
    attempts.begin("home");
    now += INTENT_TTL;
    jest.advanceTimersByTime(INTENT_TTL);
    expect(attempts.take("home")).toBeNull();
    expect(cancelled).toHaveBeenCalledTimes(3);
  } finally { attempts.clear(); jest.useRealTimers(); }
});
