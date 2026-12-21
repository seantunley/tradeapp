import { afterEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";
import { resetChangeWatch, WATCH_MS } from "@/src/redesign/useChangeWatch";
import { useCoverSignal } from "@/src/redesign/useCoverSignal";

let mockFocused = true;
let mockVersion = "a.aa";
const mockFetch = jest.fn(async () => ({ version: "b.aa", dealer_version: mockVersion }));
jest.mock("@/src/api", () => ({ apiFetch: () => mockFetch() }));
jest.mock("expo-router", () => ({
  useFocusEffect: (fn: React.EffectCallback) => {
    const React = require("react");
    React.useEffect(mockFocused ? fn : () => {}, [fn, mockFocused]);
  },
}));
afterEach(() => {
  resetChangeWatch();
  jest.restoreAllMocks();
  jest.useRealTimers();
});
const tick = () => act(async () => { await jest.advanceTimersByTimeAsync(WATCH_MS); });

it("coalesces changes during an open, retries a missed update and rechecks on return", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0.5);
  (AppState as any).currentState = "active";
  const check = jest.fn(async (_version: string | null): Promise<"done" | "busy" | "retry"> => "done");
  const { rerender } = await renderHook(({ key }: { key: string | null }) => useCoverSignal(key, "dealer_version", check),
    { initialProps: { key: "car" as string | null } });
  expect(check).not.toHaveBeenCalled();
  await tick();
  expect(check).toHaveBeenCalledWith("a.aa");
  await tick();
  expect(check).toHaveBeenCalledTimes(1);
  mockVersion = "a.bb";
  check.mockResolvedValueOnce("busy").mockResolvedValueOnce("retry");
  await tick();
  await act(async () => { await jest.advanceTimersByTimeAsync(1200); });
  expect(check).toHaveBeenCalledTimes(4); // no new event or heartbeat needed
  await tick();
  await tick();
  await tick();
  expect(check).toHaveBeenCalledTimes(4);
  expect(check).toHaveBeenLastCalledWith("a.bb");
  mockFocused = false;
  await rerender({ key: "car" });
  const reads = mockFetch.mock.calls.length;
  await tick();
  expect(mockFetch).toHaveBeenCalledTimes(reads);
  mockFocused = true;
  await rerender({ key: "car" });
  expect(check).toHaveBeenLastCalledWith(null);
  await rerender({ key: null });
  await tick();
  expect(mockFetch).toHaveBeenCalledTimes(reads);
});
