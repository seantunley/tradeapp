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
    await Promise.resolve();
  });
  it("never runs after cancellation or when no longer eligible", () => {
    const read = jest.fn(async () => undefined);
    scheduleListPrefetch(read, () => true, 100)();
    scheduleListPrefetch(read, () => false, 100);
    jest.advanceTimersByTime(1000);
    expect(read).not.toHaveBeenCalled();
  });
  it("aborts a started speculative consumer on departure", async () => {
    const read = jest.fn(async (_signal: AbortSignal) => undefined);
    const cancel = scheduleListPrefetch(read, () => true, 100);
    jest.advanceTimersByTime(100);
    const signal = read.mock.calls[0][0];
    expect(signal.aborted).toBe(false);
    cancel();
    expect(signal.aborted).toBe(true);
    await Promise.resolve();
  });
  it("preempts idle with deliberate intent but waits for the aborted consumer to settle", async () => {
    let resolveIdle!: () => void;
    const idle = jest.fn((_signal: AbortSignal) => new Promise<void>((resolve) => { resolveIdle = resolve; }));
    const intent = jest.fn(async (_signal: AbortSignal) => undefined);
    scheduleListPrefetch(idle, () => true, 10);
    jest.advanceTimersByTime(10);
    const cancelIntent = scheduleListPrefetch(intent, () => true, 20, "intent");
    expect(idle.mock.calls[0][0].aborted).toBe(true);
    jest.advanceTimersByTime(20);
    expect(intent).not.toHaveBeenCalled();
    resolveIdle();
    await Promise.resolve();
    expect(intent).toHaveBeenCalledTimes(1);
    cancelIntent();
    await Promise.resolve();
  });
  it("keeps the newest intentional candidate and refuses idle while it is queued", async () => {
    const first = jest.fn(async () => undefined);
    const second = jest.fn(async () => undefined);
    const idle = jest.fn(async () => undefined);
    scheduleListPrefetch(first, () => true, 30, "intent");
    const cancel = scheduleListPrefetch(second, () => true, 30, "intent");
    scheduleListPrefetch(idle, () => true, 10);
    jest.advanceTimersByTime(30);
    expect(first).not.toHaveBeenCalled();
    expect(idle).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    cancel();
    await Promise.resolve();
  });
});
