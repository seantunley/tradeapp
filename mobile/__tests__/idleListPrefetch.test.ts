import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { scheduleListPrefetch } from "../src/redesign/useIdleListPrefetch";

jest.mock("expo-router", () => ({ useFocusEffect: () => {} }));

describe("idle prefetch", () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it("waits for idle and runs at most once", async () => {
    const read = jest.fn(async () => undefined);
    const cancel = scheduleListPrefetch(read, () => true, 100);
    jest.advanceTimersByTime(99);
    expect(read).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(read).toHaveBeenCalledTimes(1);
    cancel();
  });
  it("never runs after cancellation or when no longer eligible", () => {
    const read = jest.fn(async () => undefined);
    scheduleListPrefetch(read, () => true, 100)();
    scheduleListPrefetch(read, () => false, 100);
    jest.advanceTimersByTime(1000);
    expect(read).not.toHaveBeenCalled();
  });
  it("aborts a started speculative consumer on departure", () => {
    const read = jest.fn(async (_signal: AbortSignal) => undefined);
    const cancel = scheduleListPrefetch(read, () => true, 100);
    jest.advanceTimersByTime(100);
    const signal = read.mock.calls[0][0];
    expect(signal.aborted).toBe(false);
    cancel();
    expect(signal.aborted).toBe(true);
  });
});
