import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useListPages } from "@/src/redesign/submissions/useListPages";

const mockFetch = jest.fn<(path: string, init: RequestInit) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: RequestInit) => mockFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("expo-router", () => {
  const R = require("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, [fn]) };
});
const page = { submissions: [{ id: "one" }], limit: 40, next_offset: 40, total: 61, change_version: "v1" };
beforeEach(() => { jest.useFakeTimers(); mockFetch.mockReset().mockResolvedValue(page); });
afterEach(() => { jest.useRealTimers(); });

it("replaces a page, goes back, and keeps a debounced private search out of the URL", async () => {
  const { result } = await renderHook(() => useListPages({ outcome: "progress" }));
  await act(async () => {});
  expect(JSON.parse(String(mockFetch.mock.calls[0][1].body))).toMatchObject({ pictures: false, inline_small_page: true });
  mockFetch.mockResolvedValueOnce({ ...page, submissions: [{ id: "two" }], next_offset: null });
  await act(async () => { result.current.more?.(); result.current.more?.(); });
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(mockFetch.mock.calls[1][1].body))).not.toHaveProperty("inline_small_page");
  expect(result.current.data?.rows).toEqual([{ id: "two" }]);
  await act(async () => { result.current.previous?.(); });
  expect(result.current.data?.rows).toEqual(page.submissions);
  await act(async () => { result.current.setQ("TA"); result.current.setQ("TA018000"); });
  await act(async () => { await jest.advanceTimersByTimeAsync(249); });
  expect(mockFetch).toHaveBeenCalledTimes(3);
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(mockFetch).toHaveBeenCalledTimes(4);
  const [path, init] = mockFetch.mock.calls[3];
  expect(path).toBe("/api/vehicle-page");
  expect(init.method).toBe("POST");
  expect(JSON.parse(String(init.body))).not.toHaveProperty("inline_small_page");
  expect(JSON.parse(String(init.body))).toMatchObject({ offset: 0, q: "TA018000", outcome: "progress", pictures: false });
});

it("drops late requests after a filter switch and hides denied rows", async () => {
  let finish!: (value: unknown) => void;
  mockFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const { result, rerender } = await renderHook((done: boolean) => useListPages({ outcome: done ? "done" : "all" }),
    { initialProps: false });
  await rerender(true);
  await act(async () => { finish({ ...page, submissions: [{ id: "stale" }] }); });
  expect(result.current.data?.rows).toEqual(page.submissions);
  mockFetch.mockRejectedValueOnce({ status: 403, message: "Denied" });
  await act(async () => { result.current.reload(); });
  expect(result.current.data).toBeNull();
  expect(result.current.error).toBe("Denied");
});
