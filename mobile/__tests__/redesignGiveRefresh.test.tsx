/** Give cover browse (#211, review #233): refresh on focus and foreground, per user and dealership, errors with Retry. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";

import { useGiveCover } from "@/src/redesign/give/useGiveCover";
import { useSessionList } from "@/src/redesign/useSessionLists";
import { bumpAuthGeneration } from "@/src/context/authGeneration";

type Reply = { resolve: (v: unknown) => void; reject: (e: unknown) => void; path: string };
let mockReplies: Reply[] = [];
const mockApiFetch = jest.fn((path: string, _init?: unknown) => new Promise((resolve, reject) => { mockReplies.push({ path, resolve, reject }); }));
let mockUser = { id: "u1" };
let mockActing: string | null = null;
let mockFocus: () => void = () => {};

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockApiFetch(path, init) }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} })); // its own tests: redesignChangeWatch
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/redesign/give/useSaved", () => ({ useSaved: () => ({}) })); // saved searches load on their own (redesignSaved tests)
jest.mock("expo-router", () => {
  const React = require("react");
  return {
    useFocusEffect: (fn: () => void | (() => void)) => {
      mockFocus = fn as () => void;
      React.useEffect(fn, [fn]);
    },
  };
});

const lists = (tag: string, extra: object = {}) => [
  { submissions: [{ id: `${tag}-w` }], last_visit_at: "2026-12-01T10:00:00+00:00", ...extra },
  { submissions: [{ id: `${tag}-g` }] },
  { submissions: [] },
];
/** Answer the three requests in flight (oldest first) with `tag`'s lists. */
async function answer(tag: string, extra?: object) {
  const batch = mockReplies.splice(0, 3);
  const bodies = lists(tag, extra);
  await act(async () => { batch.forEach((r, i) => r.resolve(bodies[i])); });
}
async function fail(message: string) {
  const batch = mockReplies.splice(0, 3);
  await act(async () => { batch.forEach((r) => r.reject(new Error(message))); });
}

beforeEach(() => {
  mockReplies = [];
  mockApiFetch.mockClear();
  mockUser = { id: "u1" };
  mockActing = null;
});

describe("Give cover refresh", () => {
  it("loads on focus as a visit, and again on every return to the tab", async () => {
    const { result } = await renderHook(() => useGiveCover());
    expect(result.current.loading).toBe(true);
    expect(mockApiFetch.mock.calls[0][0]).toBe("/api/cover/submissions?visit=1");
    await answer("first");
    expect(result.current.res.map((c: { id: string }) => c.id)).toEqual(["first-w"]);
    expect(result.current.lastVisit).toBe("2026-12-01T10:00:00+00:00");

    await act(() => mockFocus()); // the dealer comes back to the mounted tab
    expect(mockApiFetch.mock.calls[3][0]).toBe("/api/cover/submissions?visit=1");
    await answer("second");
    expect(result.current.res.map((c: { id: string }) => c.id)).toEqual(["second-w"]);
  });

  it("reloads when the app returns to the foreground", async () => {
    const listeners: ((s: string) => void)[] = [];
    const spy = jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, fn: (s: string) => void) => {
      listeners.push(fn);
      return { remove: () => {} };
    }) as never);
    await renderHook(() => useGiveCover());
    await answer("first");
    await act(() => listeners.forEach((l) => l("active")));
    expect(mockApiFetch).toHaveBeenCalledTimes(6);
    spy.mockRestore();
  });

  it("shows a failed load with Retry instead of an empty list, and keeps cars on a failed refresh", async () => {
    const { result } = await renderHook(() => useGiveCover());
    await fail("Server error");
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe("Server error");
    expect(result.current.hasData).toBe(false);
    expect(result.current.counts.waiting).toBe("–"); // not a reassuring zero
    expect(result.current.countLine).toBe("");

    await act(() => result.current.reload());
    expect(mockApiFetch.mock.calls[3][0]).toBe("/api/cover/submissions"); // Retry is not a new visit
    await answer("ok");
    expect(result.current.error).toBeNull();
    expect(result.current.res.map((c: { id: string }) => c.id)).toEqual(["ok-w"]);

    await act(() => result.current.reload());
    await fail("Offline");
    expect(result.current.error).toBe("Offline");
    expect(result.current.res.map((c: { id: string }) => c.id)).toEqual(["ok-w"]); // the last cars stay, marked as not refreshed
  });

  it("never shows another user's or dealership's cars, and drops a late answer for the old one", async () => {
    const { result, rerender } = await renderHook(() => useGiveCover());
    await answer("u1");
    mockActing = "D2";
    await rerender({});
    expect(result.current.loading).toBe(true);
    expect(result.current.res).toEqual([]);
    const stale = mockReplies.splice(0, 3); // D2's requests, still in flight
    mockUser = { id: "u2" };
    await rerender({});
    await act(async () => { stale.forEach((r, i) => r.resolve(lists("late")[i])); });
    expect(result.current.loading).toBe(true); // the old scope's answer is ignored
    await answer("u2");
    expect(result.current.res.map((c: { id: string }) => c.id)).toEqual(["u2-w"]);
  });

  it("says when the server cut a list at its limit", async () => {
    const { result } = await renderHook(() => useGiveCover());
    await answer("big", { truncated: true, limit: 500 });
    expect(result.current.cut).toBe(500);
    await act(() => result.current.setTab("given"));
    await waitFor(() => expect(result.current.cut).toBeNull());
  });
});


it("enabled feed shows complete retained ordinary lists immediately but still records a separate visit", async () => {
  const prior = process.env.EXPO_PUBLIC_SHARED_LISTS;
  process.env.EXPO_PUBLIC_SHARED_LISTS = "true";
  bumpAuthGeneration();
  try {
    const seed = await renderHook(() => {
      const waiting = useSessionList("/api/cover/submissions");
      const given = useSessionList("/api/cover/mine");
      const declined = useSessionList("/api/cover/declined-submissions");
      return { waiting, given, declined };
    });
    let reads!: Promise<unknown>;
    await act(async () => {
      reads = Promise.all([seed.result.current.waiting.read(), seed.result.current.given.read(), seed.result.current.declined.read()]);
    });
    await answer("warm");
    await reads;
    await seed.unmount();
    const view = await renderHook(() => useGiveCover());
    expect(view.result.current.hasData).toBe(true);
    expect(view.result.current.loading).toBe(false);
    expect(view.result.current.res.map((c: { id: string }) => c.id)).toEqual(["warm-w"]);
    expect(mockReplies.some((r) => r.path === "/api/cover/submissions?visit=1")).toBe(true);
    expect(mockReplies.some((r) => r.path === "/api/cover/submissions")).toBe(false);
    await answer("visit");
    expect(view.result.current.res.map((c) => c.id)).toEqual(["visit-w"]);
    await view.unmount();
  } finally {
    bumpAuthGeneration();
    if (prior === undefined) delete process.env.EXPO_PUBLIC_SHARED_LISTS; else process.env.EXPO_PUBLIC_SHARED_LISTS = prior;
  }
});
