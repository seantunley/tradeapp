import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

const mockFetch = jest.fn<(path: string, options?: unknown) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: unknown) => mockFetch(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin" } }) }));

import { useOperationsData } from "@/src/features/operations/useOperationsData";
import { useInsight } from "@/src/features/operations/noc/useInsight";
import { manualMonitoring, monitoringTimeout } from "@/src/features/operations/economy";

const original = process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
beforeEach(() => {
  jest.useFakeTimers();
  mockFetch.mockReset();
  mockFetch.mockImplementation(async () => ({ points: [], items: [] }));
});
afterEach(() => {
  if (original === undefined) delete process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
  else process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = original;
  jest.useRealTimers();
});

test("economy mode reads snapshot and detail once and refreshes on demand", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "true";
  const root = await renderHook(() => useOperationsData(true));
  const detail = await renderHook(() => useInsight("/api/operations/database", 10000));
  await act(async () => {});
  const count = mockFetch.mock.calls.length;
  expect(count).toBe(4);
  await act(async () => { await jest.advanceTimersByTimeAsync(120000); });
  expect(mockFetch.mock.calls.length).toBe(count);
  await act(async () => { root.result.current.refresh(); detail.result.current.reload(); });
  expect(mockFetch.mock.calls.length).toBe(count + 4);
  await root.unmount();
  await detail.unmount();
});

test("normal mode restores the five-second snapshot poll", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  expect(manualMonitoring()).toBe(false);
  const root = await renderHook(() => useOperationsData(true));
  await act(async () => {});
  const count = mockFetch.mock.calls.length;
  await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
  expect(mockFetch.mock.calls.length).toBeGreaterThan(count);
  await root.unmount();
});


test("only development economy mode extends client diagnostic deadlines", () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "true";
  expect(monitoringTimeout(8000)).toBe(45000);
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  expect(monitoringTimeout(8000)).toBe(8000);
});
