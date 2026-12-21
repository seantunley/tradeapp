/** Give cover car detail (#211, review #234): selection pinned by car, locked while a write is in flight, load errors. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react-native";
import React from "react";

import { GiveRedesign } from "@/src/redesign/give/GiveRedesign";
import { useCarDetail } from "@/src/redesign/give/useCarDetail";

type Pending = { path: string; method: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
const mockApiFetch = jest.fn((path: string, init?: { method?: string }) =>
  path.startsWith("/api/cover/views/") ? Promise.resolve({ viewed: true })
    : new Promise((resolve, reject) => { mockPending.push({ path, method: init?.method ?? "GET", resolve, reject }); }));
const car = (id: string) => ({ id, make_name: "VW", model_name: id, reference: `TA-${id}` });
let mockG: { res: ReturnType<typeof car>[]; tab: string; reload: jest.Mock; flash: jest.Mock };
let mockActing: string | null = null;
let mockFocused = true;

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: { method?: string }) => mockApiFetch(path, init) }));
let mockSignal: (v: string) => void;
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: (fn: typeof mockSignal, on: boolean) => {
  if (on) mockSignal = fn;
} }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@/src/redesign/vehicle/useMarket", () => ({ useMarket: () => [] }));
jest.mock("@/src/redesign/give/DetailSections", () => {
  const none = () => null;
  return { ConditionService: none, Identity: none, Listings: none, MileageIndicator: none, Recalls: none, Recon: none,
    Reports: none, TuValues: none, facts: () => [] };
});
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/redesign/give/useGiveCover", () => ({ useGiveCover: () => mockG }));
// GiveRedesign imports the desktop layout, whose page frame (Page → TopBar) imports expo-router: the router as the
// other redesign tests mock it. The detail under test runs on the phone path and never navigates.
jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    Link: ({ children }: { children?: React.ReactNode }) => children ?? null,
    usePathname: () => "/cover",
    useIsFocused: () => mockFocused,
    useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn() }),
    useFocusEffect: (fn: () => void | (() => void)) => React.useEffect(fn, [fn]),
  };
});
jest.mock("@/src/redesign/give/GiveMobile", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    GiveMobile: ({ g, open }: { g: { res: { id: string }[] }; open: (c: unknown) => void }) =>
      g.res.map((c) => createElement(Pressable, { key: c.id, testID: `open-${c.id}`, onPress: () => open(c) }, createElement(Text, null, c.id))),
  };
});

/** Answer the oldest request for `path` (and method). */
async function answer(path: string, body: unknown = {}, method = "GET") {
  const i = mockPending.findIndex((p) => p.path === path && p.method === method);
  expect(i).toBeGreaterThanOrEqual(0);
  const [p] = mockPending.splice(i, 1);
  await act(async () => { p.resolve(body); });
}
const detail = (id: string) => ({ submission: { id, make_name: "VW", model_name: id, tu_values_trade: 100000 }, my_cover: null });
const shown = () => screen.getByText(/\d+ of \d+/).props.children;
const pressGive = async () => {
  await fireEvent.changeText(screen.getByTestId("cover-value"), "R 90 000");
  await fireEvent.press(screen.getByTestId("cover-give"));
};

beforeEach(() => {
  mockPending = [];
  mockApiFetch.mockClear();
  mockActing = null;
  mockFocused = true;
  mockG = { res: ["a", "b", "c", "d"].map(car), tab: "waiting", reload: jest.fn(), flash: jest.fn() };
});

describe("Give cover car detail", () => {
  it("updates only my controls, preserves typing and never prices an unseen revision", async () => {
    const { result } = await renderHook(() => useCarDetail("b", "s1", true));
    await answer("/api/cover/submissions/b", { ...detail("b"), cover_revision: 2 });
    await act(async () => { result.current.setVal(95000); mockSignal("a.1"); });
    await answer("/api/cover/submissions/b?meta=1", { cover_revision: 2, can_place_cover: true,
      can_download_certificate: true, my_cover: { status: "active", price_zar: 88000 } });
    expect(result.current.mine.price_zar).toBe(88000);
    expect(result.current.val).toBe(95000);
    expect(result.current.canDownloadCertificate).toBe(true);
    expect(mockApiFetch.mock.calls.filter(([path]) => path === "/api/cover/views/b")).toHaveLength(1);
    await act(async () => { mockSignal("a.2"); });
    await answer("/api/cover/submissions/b?meta=1", { cover_revision: 3, can_place_cover: true });
    expect(result.current.error).toMatch(/vehicle changed/);
    expect(await result.current.give()).toBe(false);
    expect(mockPending).toHaveLength(0);
  });
  it("records a view only after the opened detail loads and is focused", async () => {
    mockFocused = false;
    const { rerender } = await renderHook(() => useCarDetail("b", "s1", true));
    const viewed = () => mockApiFetch.mock.calls.filter(([path]) => path === "/api/cover/views/b");
    await answer("/api/cover/submissions/b", detail("b"));
    expect(viewed()).toHaveLength(0);
    mockFocused = true;
    await rerender(undefined);
    expect(viewed()).toEqual([["/api/cover/views/b", expect.objectContaining({ method: "PUT" })]]);
    await rerender(undefined);
    expect(viewed()).toHaveLength(1);
  });

  it("does not record a background detail read or an opening that closed before the load finished", async () => {
    const passive = await renderHook(() => useCarDetail("a", "s1"));
    await answer("/api/cover/submissions/a", detail("a"));
    await passive.unmount();
    const opened = await renderHook(() => useCarDetail("b", "s1", true));
    await opened.unmount();
    await answer("/api/cover/submissions/b", detail("b"));
    expect(mockApiFetch.mock.calls.some(([path]) => path.startsWith("/api/cover/views/"))).toBe(false);
  });
  it("shows a failed load with Retry instead of loading forever", async () => {
    await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("open-b"));
    expect(screen.getByTestId("detail-loading")).toBeTruthy();
    const [p] = mockPending.splice(0, 1);
    await act(async () => { p.reject(new Error("Server error")); });
    expect(screen.queryByTestId("detail-loading")).toBeNull();
    expect(screen.getByText("Couldn't open this car (Server error).")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("detail-retry"));
    await answer("/api/cover/submissions/b", detail("b"));
    expect(screen.queryByTestId("detail-error")).toBeNull();
    expect(screen.getByTestId("cover-give")).toBeTruthy();
  });

  it("locks Previous, Next and close while a cover is being given, then moves on from that car", async () => {
    const view = await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("open-b"));
    await answer("/api/cover/submissions/b", detail("b"));
    expect(shown()).toBe("2 of 4");
    await pressGive();
    // Rapid taps while the write is in flight change nothing.
    await fireEvent.press(screen.getByTestId("detail-next"));
    await fireEvent.press(screen.getByTestId("detail-next"));
    await fireEvent.press(screen.getByTestId("detail-prev"));
    expect(shown()).toBe("2 of 4");
    expect(mockApiFetch.mock.calls.filter(([path]) => path.startsWith("/api/cover/submissions/")).length).toBe(1);
    // The list reloads behind the detail and reorders before the write answers: the selection stays on b.
    mockG = { ...mockG, res: ["d", "c", "b", "a"].map(car) };
    await view.rerender(<GiveRedesign />);
    expect(shown()).toBe("3 of 4");
    await answer("/api/submissions/b/covers", {}, "POST");
    expect(mockG.reload).toHaveBeenCalled();
    expect(shown()).toBe("3 of 3"); // b is out of the queue; the car after it (a) is open
    expect(mockPending.at(-1)?.path).toBe("/api/cover/submissions/a");
  });

  it("gives successive covers without revisiting a car already done", async () => {
    await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("open-a"));
    await answer("/api/cover/submissions/a", detail("a"));
    await pressGive();
    await answer("/api/submissions/a/covers", {}, "POST");
    expect(shown()).toBe("1 of 3"); // b, of b c d
    await answer("/api/cover/submissions/b", detail("b"));
    await pressGive();
    await answer("/api/submissions/b/covers", {}, "POST");
    expect(shown()).toBe("1 of 2"); // c, of c d
    expect(screen.getByTestId("detail-prev")).toBeDisabled();
    await answer("/api/cover/submissions/c", detail("c"));
    await fireEvent.press(screen.getByTestId("cover-decline"));
    await answer("/api/cover/submissions/c/decline", {}, "POST");
    expect(shown()).toBe("1 of 1"); // d
    await answer("/api/cover/submissions/d", detail("d"));
    await pressGive();
    await answer("/api/submissions/d/covers", {}, "POST");
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull(); // the last car done: the detail closes
    expect(mockG.reload).toHaveBeenCalledTimes(4);
  });

  it("closes when the acting dealership changes while the car loads, and ignores the late answer", async () => {
    const view = await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("open-b"));
    mockActing = "D2";
    await view.rerender(<GiveRedesign />);
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull();
    await answer("/api/cover/submissions/b", detail("b"));
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull();
    expect(screen.queryByTestId("cover-give")).toBeNull();
  });

  it("closes when the acting dealership changes during a write, and does not move on when it answers", async () => {
    const view = await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("open-b"));
    await answer("/api/cover/submissions/b", detail("b"));
    await pressGive();
    mockActing = "D2";
    await view.rerender(<GiveRedesign />);
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull();
    await answer("/api/submissions/b/covers", {}, "POST");
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull(); // the old dealership's write opens nothing
    expect(mockPending.filter((p) => p.path === "/api/cover/submissions/c")).toEqual([]);
  });

  it("shows a failed reopen of the same car as an error, not the last opening's data", async () => {
    await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("open-b"));
    await answer("/api/cover/submissions/b", detail("b"));
    expect(screen.getByTestId("cover-give")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Close"));
    await fireEvent.press(screen.getByTestId("open-b"));
    expect(screen.getByTestId("detail-loading")).toBeTruthy();
    const [p] = mockPending.splice(0, 1);
    await act(async () => { p.reject(new Error("Offline")); });
    expect(screen.getByText("Couldn't open this car (Offline).")).toBeTruthy();
    expect(screen.queryByTestId("cover-give")).toBeNull(); // no write on the old data
  });
});

describe("Give cover detail writes", () => {
  it("lets one write through when give and decline are tapped in the same frame", async () => {
    const { result } = await renderHook(() => useCarDetail("b", "s1"));
    await answer("/api/cover/submissions/b", detail("b"));
    await act(async () => { result.current.setVal(90000); });
    let second: Promise<boolean> = Promise.resolve(true);
    await act(async () => {
      void result.current.give();
      second = result.current.decline(); // before `busy` has rendered: the ref refuses it
      expect(result.current.pending()).toBe(true); // what Previous / Next check
    });
    expect(await second).toBe(false);
    expect(mockApiFetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([path]) => path)).toEqual(["/api/submissions/b/covers"]);
    await answer("/api/submissions/b/covers", {}, "POST");
    expect(result.current.pending()).toBe(false);
  });

  it("answers a write that lands after the detail unmounted as stale (review #618)", async () => {
    const { result, unmount } = await renderHook(() => useCarDetail("b", "s1"));
    await answer("/api/cover/submissions/b", detail("b"));
    await act(async () => { result.current.setVal(90000); });
    let write: Promise<boolean> = Promise.resolve(true);
    await act(async () => { write = result.current.give(); });
    await act(async () => { unmount(); });
    await answer("/api/submissions/b/covers", {}, "POST");
    expect(await write).toBe(false);
  });

  it("refuses a write before this session's detail has loaded", async () => {
    const { result } = await renderHook(() => useCarDetail("b", "s1"));
    let ok = true;
    await act(async () => { ok = await result.current.decline(); });
    expect(ok).toBe(false);
    expect(mockApiFetch.mock.calls.filter(([, init]) => init?.method === "POST")).toEqual([]);
  });
});
