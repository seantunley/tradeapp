import { afterEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";
import { useBoard } from "@/src/redesign/submissions/useBoard";
import { resetChangeWatch, WATCH_MS } from "@/src/redesign/useChangeWatch";

let mockVersion = "e1.aa";
const mockFetch = jest.fn(async (path: string) => {
  const version = mockVersion;
  if (path === "/api/changes") {
    await new Promise(resolve => setTimeout(resolve, 300));
    return { version };
  }
  if (path !== "/api/submissions/my?cover_activity=1&worklist=1&outcome=all") throw new Error(path);
  await new Promise(resolve => setTimeout(resolve, 500));
  return { change_version: version, submissions: [{ id: version, status: "pending" }] };
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("expo-router", () => {
  const R = require("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, [fn]) };
});

const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const requests = () => mockFetch.mock.calls.map(([path]) => path);
afterEach(() => {
  resetChangeWatch();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it("shows My Valuations after one request, skips the unchanged first poll and refreshes on a write", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0.5);
  (AppState as any).currentState = "active";
  const { result } = await renderHook(() => useBoard());
  await advance(500);
  expect(result.current.cards[0].id).toBe("e1.aa");
  expect(requests()).toEqual(["/api/submissions/my?cover_activity=1&worklist=1&outcome=all"]);
  await advance(WATCH_MS);
  expect(requests()).toEqual(["/api/submissions/my?cover_activity=1&worklist=1&outcome=all", "/api/changes"]);
  mockVersion = "e1.bb";
  await advance(WATCH_MS + 800);
  expect(result.current.cards[0].id).toBe("e1.bb");
  expect(requests()).toEqual(["/api/submissions/my?cover_activity=1&worklist=1&outcome=all", "/api/changes", "/api/changes", "/api/submissions/my?cover_activity=1&worklist=1&outcome=all"]);
});
