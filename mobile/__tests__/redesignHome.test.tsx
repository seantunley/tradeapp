/** Home (#211, review #237): counters refresh on focus and per dealership, never show a failure as zero, agents only. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { HomeRedesign, NO_AGENT } from "@/src/redesign/home/HomeRedesign";

type Pending = { path: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
const mockApiFetch = jest.fn((path: string, _init?: unknown) => new Promise((resolve, reject) => { mockPending.push({ path, resolve, reject }); }));
let mockUser: Record<string, unknown> = {};
let mockActing: string | null = null;
let mockFocus: () => void = () => {};

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} })); // its own tests: redesignChangeWatch
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: (fn: () => void | (() => void)) => {
      mockFocus = fn as () => void;
      useEffect(fn, [fn]);
    },
  };
});

const decide = (id: string) => ({ id, status: "priced" });
/** Answer every request in flight: `mine` cars needing an outcome and `queue` cars waiting for cover. */
async function answer(mine: number, queue: number, cut = false, mineCut = false) {
  const batch = mockPending.splice(0);
  await act(async () => {
    batch.forEach((p) => p.resolve(p.path === "/api/submissions/my"
      ? { submissions: Array.from({ length: mine }, (_, i) => decide(`s${i}`)), truncated: mineCut, limit: 1000 }
      : { submissions: Array.from({ length: queue }, (_, i) => ({ id: `c${i}` })), truncated: cut, limit: 500 }));
  });
}

beforeEach(() => {
  mockPending = [];
  mockApiFetch.mockClear();
  mockUser = { id: "u1", role: "dealer", is_cover_agent: true };
  mockActing = null;
});

describe("Home counters", () => {
  it("shows checking, not zero, until the counts arrive", async () => {
    await render(<HomeRedesign />);
    expect(screen.getByText("Checking… outcomes")).toBeTruthy();
    expect(screen.queryByText("No outcomes outstanding")).toBeNull();
    await answer(2, 0);
    expect(screen.getByText("2 cars need an outcome")).toBeTruthy();
    expect(screen.getByText("No cars waiting for cover")).toBeTruthy(); // a real zero
  });

  it("shows a failed load as an error with Retry, never as no outcomes", async () => {
    await render(<HomeRedesign />);
    const batch = mockPending.splice(0);
    await act(async () => { batch.forEach((p) => p.reject(new Error("Server error"))); });
    expect(screen.getByText("Couldn't check outcomes")).toBeTruthy();
    expect(screen.queryByText("No outcomes outstanding")).toBeNull();
    expect(screen.getByText("Couldn't load your counts (Server error).")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("home-counts-retry"));
    await answer(0, 3);
    expect(screen.queryByTestId("home-counts-error")).toBeNull();
    expect(screen.getByText("No outcomes outstanding")).toBeTruthy();
    expect(screen.getByText("3 cars waiting for your cover")).toBeTruthy();
  });

  it("refreshes when the tab regains focus and when the acting dealership changes", async () => {
    const view = await render(<HomeRedesign />);
    await answer(1, 1);
    await act(async () => mockFocus());
    await answer(4, 1);
    expect(screen.getByText("4 cars need an outcome")).toBeTruthy();
    mockActing = "D2";
    await view.rerender(<HomeRedesign />);
    expect(screen.queryByText("4 cars need an outcome")).toBeNull(); // the old dealership's count is gone
    await answer(1, 0);
    expect(screen.getByText("1 car needs an outcome")).toBeTruthy();
    expect(mockApiFetch).toHaveBeenCalledTimes(6);
  });

  it("explains cover-agent access to everyone else and does not read the cover queue", async () => {
    mockUser = { id: "u2", role: "dealer" };
    await render(<HomeRedesign />);
    await answer(0, 0);
    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual(["/api/submissions/my"]);
    expect(screen.getByText(NO_AGENT)).toBeTruthy();
    expect(screen.getByTestId("home-cover")).toBeDisabled();
  });

  it("shows a cover queue cut at the server's limit as at least that many", async () => {
    await render(<HomeRedesign />);
    await answer(0, 500, true);
    expect(screen.getByText("500+ cars waiting for your cover")).toBeTruthy();
    expect(screen.getByText("500+")).toBeTruthy();
    expect(screen.queryByText("500 cars waiting for your cover")).toBeNull();
  });

  it("calls a cut, empty answer incomplete, never none", async () => {
    await render(<HomeRedesign />);
    await answer(0, 0, true, true);
    expect(screen.getByText("Queue incomplete — open to check")).toBeTruthy();
    expect(screen.getByText("Outcomes incomplete — open to check")).toBeTruthy();
    expect(screen.queryByText("No cars waiting for cover")).toBeNull();
    expect(screen.queryByText("No outcomes outstanding")).toBeNull();
  });

  it("shows a cut outcome count as at least that many", async () => {
    await render(<HomeRedesign />);
    await answer(1, 2, false, true);
    expect(screen.getByText("1+ cars need an outcome")).toBeTruthy();
    expect(screen.getByText("2 cars waiting for your cover")).toBeTruthy(); // not cut: exact
  });

  it("names the acting dealership for a group manager, or the group when viewing all", async () => {
    mockUser = { id: "g1", role: "dealer", is_cover_agent: true, dealership: { name: "Metro Head Office" },
      dealer_group: { id: "G", name: "Metro Group", dealerships: [{ id: "D1", name: "Metro Sandton" }, { id: "D2", name: "Metro Pretoria" }] } };
    mockActing = "D2";
    const view = await render(<HomeRedesign />);
    expect(screen.getByText("Metro Pretoria")).toBeTruthy();
    expect(screen.queryByText("Metro Head Office")).toBeNull();
    mockActing = "all";
    await view.rerender(<HomeRedesign />);
    expect(screen.getByText("Metro Group · All dealerships")).toBeTruthy();
  });
});
