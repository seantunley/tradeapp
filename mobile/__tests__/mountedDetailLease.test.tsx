import { act, renderHook } from "@testing-library/react-native";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { useMountedDetailLease } from "@/src/redesign/useMountedDetailLease";
import { invalidateListReads } from "@/src/redesign/listInvalidation";
import { authGeneration } from "@/src/context/authGeneration";

let mockFocused = true;
jest.mock("expo-router", () => ({
  useFocusEffect: (fn: () => void | (() => void)) =>
    jest.requireActual<typeof import("react")>("react").useEffect(() => mockFocused ? fn() : undefined, [fn, mockFocused]),
}));
beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date("2026-12-09T10:00:00Z")); mockFocused = true; });
afterEach(() => { jest.useRealTimers(); });

test("revalidates once at 90 seconds, clears at 120 even if the refresh never answers", async () => {
  const start = Date.now(), renew = jest.fn(), clear = jest.fn();
  const hook = await renderHook(() => useMountedDetailLease(true, "session-a", start, renew, clear));
  await act(async () => { jest.advanceTimersByTime(89_999); });
  expect(renew).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(1); });
  expect(renew).toHaveBeenCalledTimes(1);
  expect(clear).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(30_000); });
  expect(clear).toHaveBeenCalledTimes(1);
  expect(renew).toHaveBeenCalledTimes(2);
  await hook.unmount();
});

test("hidden route expires without network; returning checks access again", async () => {
  const start = Date.now(), renew = jest.fn(), clear = jest.fn();
  mockFocused = false;
  const hook = await renderHook(() => useMountedDetailLease(true, "session-a", start, renew, clear));
  await act(async () => { jest.advanceTimersByTime(120_000); });
  expect(clear).toHaveBeenCalledTimes(1);
  expect(renew).not.toHaveBeenCalled();
  mockFocused = true;
  await hook.rerender(undefined);
  expect(renew).toHaveBeenCalledTimes(1);
  await hook.unmount();
});

test("clear signal fences a focused detail immediately; disabled detail has no lease work", async () => {
  const start = Date.now(), renew = jest.fn(), clear = jest.fn();
  const hook = await renderHook(({ enabled }: { enabled: boolean }) => useMountedDetailLease(enabled, "session-a", start, renew, clear), { initialProps: { enabled: false } });
  await act(async () => { invalidateListReads("clear", authGeneration()); });
  expect(clear).not.toHaveBeenCalled();
  await hook.rerender({ enabled: true });
  await act(async () => { invalidateListReads("clear", authGeneration()); });
  expect(clear).toHaveBeenCalledTimes(1);
  expect(renew).toHaveBeenCalledTimes(1);
  await hook.unmount();
});
