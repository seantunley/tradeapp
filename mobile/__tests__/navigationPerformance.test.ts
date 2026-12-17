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

test("a click with a key held starts no timing and leaves the one under way alone", async () => {
  const previous = process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED;
  process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED = "true";
  jest.useFakeTimers();
  try {
    await jest.isolateModulesAsync(async () => {
      const { beginNavigation, takeNavigation } = require("@/src/utils/navigationPerformance");
      for (const key of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) {
        beginNavigation("/submissions", { [key]: true });
        expect(takeNavigation("submissions")).toBeNull();
      }
      beginNavigation("/submissions", { ctrlKey: false });
      beginNavigation("/", { ctrlKey: true });
      expect(takeNavigation("submissions")).toMatchObject({ target: "submissions" });
      beginNavigation("/(app)/cover?hidden=1", {});
      expect(takeNavigation("cover_queue")).toMatchObject({ target: "cover_queue" });
      beginNavigation("/history", {});
      expect(takeNavigation("history")).toMatchObject({ target: "history" });
      beginNavigation("/", { nativeEvent: {} }); // a native press has no keys
      expect(takeNavigation("home")).toMatchObject({ target: "home" });
    });
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED;
    else process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED = previous;
    jest.useRealTimers();
  }
});
