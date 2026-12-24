/** Home (#477): the to-do list, new covers since the last visit, the activity, and the counts (never a failure as zero). */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import React from "react";
import * as visibility from "@/src/utils/appVisible";
import * as economy from "@/src/features/operations/economy";
import * as tokens from "@/src/redesign/tokens";
import * as nav from "@/src/redesign/nav";

import { HomeRedesign, NO_AGENT } from "@/src/redesign/home/HomeRedesign";
import { readDealerList } from "@/src/redesign/submissions/listThumbnails";
import { dashboardCars, dealBreakdown } from "@/src/redesign/home/dashboardModel";
import { followUps } from "@/src/redesign/home/dashboardAnalytics";
import TuLookupSheet from "@/src/redesign/home/TuLookupSheet";
import { afterScan } from "@/src/redesign/home/DealerDashboard";
import { PlatformActivity } from "@/src/redesign/home/PlatformActivity";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { sastDay, sastMonth, sastMonthStart } from "@/src/utils/sast";
import { activity, coverRange, coversLine, feedState, inFilter, left, mineLabel, month, sinceList, todo, worklistStatus } from "@/src/redesign/home/model";

type Pending = { path: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
const mockApiFetch = jest.fn((path: string, _init?: unknown) => new Promise((resolve, reject) => { mockPending.push({ path, resolve, reject }); }));
let mockUser: Record<string, unknown> = {};
let mockActing: string | null = null;

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));
const mockPreferences = new Map<string, boolean>();
jest.mock("@/src/utils/storage", () => ({ storage: {
  getItem: (key: string, fallback: boolean) => key.startsWith("redesign.home.analytics.")
    ? Promise.resolve(mockPreferences.get(key) ?? fallback) : new Promise(() => {}),
  setItem: async (key: string, value: boolean) => { mockPreferences.set(key, value); return true; },
} }));
let mockDealer: (v: string | null) => void;
let mockActivity: (v: string | null) => void;
let mockWatch: (v: string | null) => void;
jest.mock("@/src/redesign/useChangeWatch", () => ({
  useChangeWatch: (fn: typeof mockWatch, enabled: boolean, _health: unknown, _recover: boolean, channel: string) => {
    if (enabled && channel === "activity_version") mockActivity = fn;
    else if (enabled && channel === "dealer_version") mockDealer = fn;
    else if (enabled) mockWatch = fn;
  },
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockSetParams = jest.fn();
let mockView: string | undefined;
let mockFocus = 0; // bump and re-render: the screen came back into focus
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useLocalSearchParams: () => ({ view: mockView }),
    useRouter: () => ({ push: mockPush, replace: mockReplace, setParams: mockSetParams }),
    useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn, mockFocus]); },
  };
});
// Jest's CommonJS runner can't run Metro's import(): Home's lazy lookup sheet loads with require instead.
jest.mock("react", () => {
  const real = jest.requireActual<typeof import("react")>("react");
  const lazy = real.lazy;
  Object.assign(real, { lazy: (load: Parameters<typeof lazy>[0]) =>
    lazy(/TuLookupSheet/.test(String(load)) ? async () => require("@/src/redesign/home/TuLookupSheet") : load) });
  return real;
});
let mockDisc: { vin: string; make: string; plate: string } | null = null;
jest.mock("@/src/features/scan/discScan", () => ({
  ...jest.requireActual<object>("@/src/features/scan/discScan"),
  takeScannedDisc: () => Promise.resolve(mockDisc),
}));

const H = 3_600_000;
const NOW = Date.parse("2026-12-07T10:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
const car = (id: string, ageDays: number, extra: Record<string, unknown> = {}) =>
  ({ id, status: "priced", make_name: "Toyota", model_name: "Hilux", created_at: iso(NOW - ageDays * 24 * H), open_cover_count: 2, cover_count: 2, ...extra });
const cover = (id: string, price: number, hoursAgo: number, status = "active") =>
  ({ id, price_zar: price, created_at: iso(NOW - hoursAgo * H), agent_name: `Agent ${id}`, status });

describe("Home model", () => {
  it("lists cars ready to sell and cars waiting for cover, soonest out of the feed first", () => {
    const mine = [car("a", 2), car("b", 10), car("none", 1, { open_cover_count: 0 }), car("sold", 3, { deal: { done: true } })];
    // The queue (#464) lists the cars whose owner declined this agent's cover first, with my_cover; a repeat is dropped.
    const back = { id: "back", my_cover: { status: "declined", price_zar: 280000 }, open_until: iso(NOW + 8 * 24 * H) };
    const queue = [back, { id: "q1", created_at: iso(NOW), open_until: iso(NOW + 20 * H) }, { id: "q2", open_until: iso(NOW + 9 * 24 * H) }, back];
    const items = todo(mine, queue, { a: [cover("c1", 300000, 1)] }, NOW - 5 * H);
    // Owner, 8 Dec 2026: every open car of yours is listed, covers or not ("none"); a deal done ("sold") is not.
    expect(items.map((t) => t.id)).toEqual(["back", "q1", "b", "q2", "a", "none"]); // declined first, then soonest first
    expect(items.find((t) => t.id === "none")).toMatchObject({ k: "mine" });
    expect(mineLabel(car("none", 1, { open_cover_count: 0 }))).toBe("In Progress");
    const nv = todo([car("nv", 1, { status: "declined" })], [], {}, null); // no valuation: listed, not ready to sell
    expect(nv).toMatchObject([{ k: "mine", id: "nv" }]);
    expect(mineLabel(nv[0].s)).toBe("In Progress");
    expect(items.find((t) => t.id === "a")).toMatchObject({ k: "call", isNew: true });
    expect(items.find((t) => t.id === "back")).toMatchObject({ k: "give", declined: 280000 });
    expect(items.filter((t) => inFilter("today", t, NOW)).map((t) => t.id)).toEqual(["q1"]);
    expect(items.filter((t) => inFilter("call", t, NOW)).map((t) => t.id)).toEqual(["b", "a"]);
    expect(items.filter((t) => inFilter("give", t, NOW)).map((t) => t.id)).toEqual(["back", "q1", "q2"]);
  });

  it("believes the server's feed word, counts covers truly, and counts exactly 24 hours as leaving (#676 review)", () => {
    const closed = car("closed", 1, { open_cover_count: 0, can_place_cover: false }); // a future date, but out
    const items = todo([closed, car("edge", 13, { open_cover_count: 0, feed_until: iso(NOW + 24 * H) })], [], {}, null);
    expect(feedState(items.find((t) => t.id === "closed")!, NOW)).toBe("out");
    expect(items.filter((t) => inFilter("today", t, NOW)).map((t) => t.id)).toEqual(["edge"]);
    expect(feedState({ k: "mine", at: null, s: {} }, NOW)).toBe("unknown");
    expect(coversLine({ open_cover_count: 2, cover_count: 3 })).toBe("2 open covers");
    expect(coversLine({ open_cover_count: 0, cover_count: 2 })).toBe("None open · 2 in all");
    expect(coversLine({})).toBe("None yet");
  });

  it("prioritises placed covers over a previous view and keeps standing covers out of the waiting queue", () => {
    const waiting = [
      { id: "untouched", open_cover_count: 0 },
      { id: "viewed", open_cover_count: 0, viewed_before: true },
      { id: "has-covers", open_cover_count: 2, viewed_before: true },
      { id: "mine", open_cover_count: 0 },
    ];
    const standing = [{ id: "mine", my_cover: cover("standing", 280000, 2), can_place_cover: false }];
    const rows = todo([], waiting, {}, null, standing);
    expect(rows.map(row => worklistStatus(row).label)).toEqual(["Cover needed", "Viewed before", "2 covers placed", "Cover placed"]);
    expect(rows.filter(row => inFilter("give", row)).map(row => row.id)).toEqual(["untouched", "viewed", "has-covers"]);
    expect(feedState(rows[3], NOW)).toBe("out");
  });

  it("leaving the feed: your cars and cars you can cover that leave within 24 hours, never ones already out", () => {
    const mine = [car("soon", 13.5, { open_cover_count: 0 }), car("ready", 13.8), car("out", 20, { open_cover_count: 0 })];
    const items = todo(mine, [{ id: "q", open_until: iso(NOW + 5 * H) }], {}, null);
    expect(items.filter((t) => inFilter("today", t, NOW)).map((t) => t.id).sort()).toEqual(["q", "ready", "soon"]);
    expect(items.find((t) => t.id === "out")).toMatchObject({ k: "mine" }); // still open, listed under All
  });

  it("shows the spread of open covers, never a declined one", () => {
    expect(coverRange(car("a", 1), [cover("1", 322000, 1), cover("2", 338000, 1), cover("3", 400000, 1, "declined")])).toBe("R 322 000–R 338 000");
    expect(coverRange(car("a", 1), [cover("1", 271000, 1)])).toBe("R 271 000");
    expect(coverRange(car("a", 1, { top_cover_zar: 250000 }), undefined)).toBe("R 250 000");
  });

  it("finds covers newer than the last visit, highest first; nothing on a first visit", () => {
    const covers = { a: [cover("old", 1, 30), cover("n1", 300000, 2), cover("n2", 310000, 1)] };
    const g = sinceList([car("a", 2)], covers, NOW - 10 * H);
    expect(g[0].fresh.map((c) => c.id)).toEqual(["n2", "n1"]);
    expect(sinceList([car("a", 2)], covers, null)).toEqual([]);
  });

  it("lists the newest activity and counts this month", () => {
    const mine = [car("a", 2)];
    const given = [{ id: "g", make_name: "VW", model_name: "Polo", my_cover: { price_zar: 280000, created_at: iso(NOW - 3 * H) } }];
    const acts = activity(mine, [{ id: "q", year_registered: 2020, make_name: "BMW", model_name: "X3", created_at: iso(NOW - 5 * H) }], given, { a: [cover("c", 300000, 1)] }, NOW);
    expect(acts.map((a) => a.text)).toEqual(["Agent c covered your Toyota Hilux", "You covered the VW Polo", "New in the queue: 2020 BMW X3"]);
    expect(month(mine, given, new Date(NOW))).toEqual({ submitted: 1, done: 0, given: 1 });
    expect([left(NOW + 18 * H, NOW), left(NOW + 50 * H, NOW), left(NOW - 1, NOW)]).toEqual(["18h", "2d 2h", ""]);
  });
});

/** Answer every request in flight: `mine` cars ready to sell (2 open covers each) and `queue` cars waiting for cover. */
async function answer(mine: number, queue: number, cut = false) {
  const batch = mockPending.splice(0);
  await act(async () => {
    batch.forEach((p) => p.resolve(["/api/submissions/my?dashboard=1&pictures=0", "/api/submissions/my?dashboard=1&totals=1"].includes(p.path)
      ? { submissions: Array.from({ length: mine }, (_, i) => car(`s${i}`, 1)), truncated: false }
      : p.path.startsWith("/api/cover/submissions?worklist=1&window=40") ? { submissions: Array.from({ length: queue }, (_, i) => ({ id: `c${i}` })), truncated: cut }
        : p.path.startsWith("/api/cover/mine?window=40") ? { submissions: [] } : { covers: [] }));
  });
  if (mockPending.length) await answer(0, 0); // the covers on the cars ready to sell
}

beforeEach(() => {
  bumpAuthGeneration(); // each test is a fresh sign-in, so phone Home opens anew
  mockView = undefined;
  mockSetParams.mockClear();
  mockPreferences.clear();
  mockPending = [];
  mockApiFetch.mockClear();
  mockUser = { id: "u1", role: "dealer", is_cover_agent: true, dealership: { name: "Northcliff Motors" } };
  mockActing = null;
});

describe("Home dashboard", () => {
  it("opens phone Home with the figures already in the first cards when the queue is last", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(false);
    jest.useFakeTimers({ now: NOW });
    try {
      const page = await render(<HomeRedesign />);
      const label = (id: string) => screen.getByTestId("dashboard-" + id).props.accessibilityLabel;
      const batch = mockPending.splice(0);
      expect(batch.filter(p => p.path.includes("recent-submissions-ticker"))).toHaveLength(1);
      const queue = batch.find(p => p.path.startsWith("/api/cover/submissions"))!;
      const day = sastDay(NOW);
      await act(async () => {
        batch.filter(p => p !== queue).forEach(p => p.resolve(p.path.includes("home-analytics")
          ? { day, month: day.slice(0, 7), partial: true, makes: [] }
          : p.path.includes("recent-submissions-ticker") ? { day, entries: [], covers_today: 3 } : { submissions: [] }));
      });
      expect(screen.getByTestId("home-opening")).toBeTruthy();
      expect(screen.queryByTestId("home-page")).toBeNull();
      for (const id of ["mine", "available", "today", "covered", "deals", "stock", "cover", "outside"]) {
        expect(screen.queryByTestId("dashboard-" + id)).toBeNull();
      }
      await act(async () => queue.resolve({ submissions: [{ id: "open" }], truncated: true }));
      expect(screen.queryByTestId("home-opening")).toBeNull();
      expect(screen.queryByTestId("home-updated")).toBeNull();
      expect(within(screen.getByTestId("platform-activity")).getByText("3 covers placed across TradeApp today.")).toBeTruthy();
      expect(mockApiFetch.mock.calls.filter(([path]) => path.includes("recent-submissions-ticker"))).toHaveLength(1);
      expect(label("mine")).toBe("Valuations in progress, 0");
      expect(label("available")).toBe("Cars available for cover, 1+");
      expect(label("covered")).toBe("Cars covered this month, 0");
      expect(label("deals")).toBe("Deals done, Last 30 days, 0+");
      await fireEvent.press(screen.getByTestId("dashboard-action-give"));
      expect(mockPush).toHaveBeenCalledWith("/cover");
      await page.unmount();
    } finally { jest.useRealTimers(); desk.mockRestore(); }
  });

  it("keeps partial deal totals off the phone while the first analytics request is pending", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(false);
    jest.useFakeTimers({ now: NOW });
    try {
      const page = await render(<HomeRedesign />);
      const batch = mockPending.splice(0);
      const analytics = batch.find(p => p.path.includes("home-analytics"))!;
      await act(async () => batch.filter(p => p !== analytics).forEach(p => p.resolve({ submissions: [] })));
      expect(screen.queryByText(/Partial results · loaded valuations only/)).toBeNull();
      expect(screen.queryByTestId("dashboard-mine")).toBeNull();
      await act(async () => analytics.reject(new Error("Offline")));
      expect(screen.getByText(/Partial results · loaded valuations only/)).toBeTruthy();
      expect(screen.getByTestId("dashboard-mine").props.accessibilityLabel).toMatch(/, 0$/);
      await page.unmount();
    } finally { jest.useRealTimers(); desk.mockRestore(); }
  });

  it.each([true, false])("shows exact queue figures before standing covers and clears them on denial (desk=%s)", async desktop => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(desktop);
    jest.useFakeTimers({ now: NOW });
    try {
      const page = await render(<HomeRedesign />);
      const queue = mockPending.find(p => p.path.startsWith("/api/cover/submissions"))!;
      const mine = mockPending.find(p => p.path.startsWith("/api/submissions/my"))!;
      const standing = mockPending.find(p => p.path.startsWith("/api/cover/mine?window"))!;
      await act(async () => queue.resolve({ submissions: [], truncated: true,
        totals: { available: 87, today: 0, viewed: 29, unseen: 58, queueDue: 7 } }));
      await act(async () => { jest.advanceTimersByTime(100); });
      expect(screen.getByLabelText("Cars available for cover, 87")).toBeDisabled();
      expect(screen.getByLabelText("New to cover today, 0")).toBeDisabled();
      await act(async () => mine.resolve({ submissions: [], totals: { mine: 25, hasCover: 10, needsCover: 15 } }));
      if (desktop) {
        expect(screen.getByText("33% viewed")).toBeTruthy();
        expect(screen.getByText("40% with cover")).toBeTruthy();
        expect(screen.getByTestId("dashboard-queueDue")).toBeDisabled();
      }
      expect(screen.getByLabelText("Valuations in progress, 25")).toBeDisabled();
      expect(screen.getByLabelText("Cars available for cover, 87")).toBeDisabled();
      await act(async () => standing.reject(Object.assign(new Error("Denied"), { status: 403 })));
      expect(screen.queryByLabelText("Cars available for cover, 87")).toBeNull();
      expect(screen.queryByLabelText("Valuations in progress, 25")).toBeNull();
      expect(screen.queryByText("33% viewed")).toBeNull();
      await page.unmount();
    } finally { jest.useRealTimers(); desk.mockRestore(); }
  });

  it("releases the own count after 100 ms and resets it on a dealership switch", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(false);
    jest.useFakeTimers({ now: NOW });
    try {
      const page = await render(<HomeRedesign />);
      const mine = mockPending.find(p => p.path.startsWith("/api/submissions/my"))!;
      await act(async () => mine.resolve({ submissions: [car("early", 1), car("old", 1, { retracted: true })], truncated: true }));
      const label = (id: string) => screen.getByTestId("dashboard-" + id).props.accessibilityLabel;
      await act(async () => { jest.advanceTimersByTime(99); });
      expect(screen.queryByTestId("dashboard-mine")).toBeNull();
      await act(async () => { jest.advanceTimersByTime(1); });
      expect(label("mine")).toBe("Valuations in progress, 1+");
      expect(label("available")).toBe("Cars available for cover, Loading");
      expect(screen.getByTestId("dashboard-action-give")).toBeTruthy();
      mockActing = "D2";
      await page.rerender(<HomeRedesign />);
      expect(screen.queryByTestId("dashboard-mine")).toBeNull();
      await act(async () => { jest.advanceTimersByTime(1000); });
      expect(label("mine")).toBe("Valuations in progress, Loading");
      await page.unmount();
    } finally { jest.useRealTimers(); desk.mockRestore(); }
  });

  it("compares only positive open prices with saved offers and waits a full day for a first cover", () => {
    const sample = { dealer_offer_zar: 200, top_cover_zar: 150, highest_cover_zar: 300 };
    const result = followUps([
      car("second", 1, sample), car("first", 1, { ...sample, deal: { dealer_offer_zar: 225 } }),
      car("cleared", 1, { ...sample, deal: { dealer_offer_zar: null } }),
      car("closed", 2, { ...sample, open_cover_count: 0 }), car("equal", 1, { ...sample, top_cover_zar: 200 }),
      car("zero", 1, { ...sample, top_cover_zar: 0 }), car("unknown", 1),
      car("boundary", 4, { cover_count: 0, open_cover_count: 0, feed_until: iso(NOW) }),
      car("expired", 14.25, { cover_count: 0, open_cover_count: 0 }),
      car("closed-early", 2, { cover_count: 0, open_cover_count: 0, can_place_cover: false }),
      ...[1, 0.99, 2].map(days => car(String(days), days, { cover_count: 0, open_cover_count: 0 })),
    ], NOW);
    expect(result.gaps.map(r => r.id)).toEqual(["first", "second"]);
    expect(result.total).toBe(125);
    expect(result.waiting.map(r => r.id)).toEqual(["2", "1"]);
  });

  it("skips unchanged dealer analytics, ignores queue activity and remembers collapse across visits", async () => {
    const view = await render(<HomeRedesign />);
    const day = sastDay(Date.now());
    const batch = mockPending.splice(0);
    expect(batch.filter(p => p.path.includes("home-analytics"))).toHaveLength(1);
    await act(async () => batch.forEach(p => p.resolve(p.path.includes("home-analytics")
      ? { day, month: day.slice(0, 7), partial: true, change_version: "aa.bb" }
      : { submissions: [] })));
    await act(async () => { mockWatch("aa.cc"); mockDealer("aa.bb"); });
    expect(mockPending.some(p => p.path.includes("home-analytics"))).toBe(false);
    await fireEvent.press(screen.getByTestId("analytics-toggle"));
    mockPending = [];
    await fireEvent.press(screen.getByTestId("analytics-toggle"));
    expect(mockPending).toHaveLength(0);
    await act(async () => mockDealer("aa.dd"));
    expect(mockPending.some(p => p.path.includes("home-analytics"))).toBe(true);
    await fireEvent.press(screen.getByTestId("analytics-toggle"));
    await view.unmount();
    mockPending = [];
    await render(<HomeRedesign />);
    expect(mockPending.filter(p => p.path.includes("home-analytics"))).toHaveLength(1);
    await answer(0, 0);
    expect(screen.getByText("Show analytics")).toBeTruthy();
  });

  it("marks the ring as a lower bound when analytics are capped without refetching History", async () => {
    await render(<HomeRedesign />);
    const day = sastDay(Date.now());
    await act(async () => mockPending.splice(0).forEach(p => p.resolve(p.path.includes("home-analytics")
      ? { day, month: day.slice(0, 7), makes: [], partial: true }
      : { submissions: [], truncated: false })));
    expect(screen.getByTestId("dashboard-deals").props.accessibilityLabel).toBe("Deals done, Last 30 days, 0+");
    expect(mockApiFetch.mock.calls.some(([path]) => path.startsWith("/api/history"))).toBe(false);
  });

  it("defaults to 30 SAST days and switches to this month and back without refetching", async () => {
    jest.useFakeTimers({ now: NOW });
    try {
      const view = await render(<HomeRedesign />);
      const period = { daily: [1], outcomes: 1, vehicles: 0, first_minutes: null, average: null };
      const sold = (id: string, kind: string, updated_at: string) =>
        car(id, 120, { deal: { done: true, buyer: { kind }, updated_at } });
      const summary = { day: sastDay(NOW), month: sastDay(NOW).slice(0, 7), partial: false,
        current: { ...period, deals: [sold("recent", "stock", iso(NOW))],
          earlier_deals: [sold("archived", "cover", "2026-11-30T21:59:59Z")] },
        previous: period, revisions: [], makes: [] };
      await act(async () => mockPending.splice(0).forEach(p => p.resolve(p.path.includes("home-analytics")
        ? summary : { submissions: [], covers: [] })));
      const total = () => screen.getByTestId("dashboard-deals").props.accessibilityLabel;
      expect(total()).toBe("Deals done, Last 30 days, 2");
      expect(screen.getByText("1 of 1 outcomes")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("dashboard-cover"));
      expect(screen.getByTestId("dashboard-car-archived")).toBeTruthy();
      await fireEvent.press(screen.getByLabelText("Close Sold for cover · Last 30 days"));
      await fireEvent.press(screen.getByTestId("dashboard-month"));
      expect(screen.getByTestId("dashboard-period-rolling").props.accessibilityState.selected).toBe(true);
      await fireEvent.press(screen.getByTestId("dashboard-period-0"));
      expect(total()).toBe("Deals done, This month, 1");
      await fireEvent.press(screen.getByTestId("dashboard-month"));
      await fireEvent.press(screen.getByTestId("dashboard-period-rolling"));
      expect(total()).toBe("Deals done, Last 30 days, 2");
      expect(mockApiFetch.mock.calls.filter(([path]) => path.includes("recent-submissions-ticker"))).toHaveLength(1);
      expect(mockPending).toHaveLength(0);
      await view.unmount();
    } finally { jest.useRealTimers(); }
  });

  it("keeps archived deals in an earlier month's ring and detail after a collapsed reload", async () => {
    const initial = await render(<HomeRedesign />);
    await answer(0, 0);
    await fireEvent.press(screen.getByTestId("analytics-toggle"));
    await initial.unmount();
    mockPending = [];
    await render(<HomeRedesign />);
    await answer(0, 0);
    expect(screen.getByText("Show analytics")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("dashboard-month"));
    await fireEvent.press(screen.getByTestId("dashboard-period-2"));
    expect(mockPending.map(p => p.path)).toEqual(["/api/dealer/home-analytics?months_back=2"]);
    const now = new Date();
    const start = sastMonthStart(sastMonth(now) - 2);
    const archived = car("archived", 100, {
      deal: { done: true, buyer: { kind: "stock" }, purchased_at: iso(start.getTime() + H) },
    });
    await act(async () => mockPending.shift()!.resolve({
      day: sastDay(now), month: sastDay(start).slice(0, 7), partial: false,
      current: { daily: [1], deals: [archived] }, revisions: [], makes: [],
    }));
    expect(screen.getByTestId("dashboard-deals").props.accessibilityLabel).toMatch(/, 1$/);
    expect(screen.queryByText(/Partial results · loaded valuations only/)).toBeNull();
    await fireEvent.press(screen.getByTestId("dashboard-stock"));
    await fireEvent.press(screen.getByTestId("dashboard-car-archived"));
    expect(mockPush).toHaveBeenLastCalledWith("/vehicle/archived");
  });

  it("reconciles archived deals, opens the largest gap, lists changes and collapses analytics", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(true);
    try {
      await render(<HomeRedesign />);
      const day = sastDay(Date.now());
      const period = { daily: [1], outcomes: 2, vehicles: 2, first_minutes: 38, average: 1.5 };
      const summary = { day, month: day.slice(0, 7), partial: false,
        current: { ...period, earlier_deals: [], deals: [car("old", 60, { deal: { done: true, updated_at: iso(Date.now()), buyer: { kind: "stock" } } })] },
        previous: { ...period, daily: [0], first_minutes: 50 },
        revisions: [car("raised", 1, { before: 500, after: 525, at: iso(Date.now()) })], makes: [{ name: "Mazda", count: 10 }] };
      await act(async () => { mockPending.splice(0).forEach(p => p.resolve(p.path.includes("home-analytics") ? summary :
        { submissions: p.path.includes("/submissions/my") ? [
          car("small", 1, { dealer_offer_zar: 25000, top_cover_zar: 22000 }),
          car("large", 1, { dealer_offer_zar: 45000, top_cover_zar: 30000 })] : [] })); });
      expect(screen.getByText("R 18 000 combined gap")).toBeTruthy();
      expect(screen.getByText("Mazda")).toBeTruthy();
      expect(screen.getByText("1 of 2 outcomes")).toBeTruthy();
      expect(screen.getByTestId("dashboard-deals").props.accessibilityLabel).toMatch(/, 1$/);
      await fireEvent.press(screen.getByTestId("analytics-gaps"));
      expect(screen.getByText("R 18 000 total gap")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("followup-car-0"));
      expect(mockPush).toHaveBeenLastCalledWith("/vehicle/large");
      await fireEvent.press(screen.getByTestId("analytics-revisions"));
      await fireEvent.press(screen.getByTestId("followup-car-0"));
      expect(mockPush).toHaveBeenLastCalledWith("/vehicle/raised");
      await fireEvent.press(screen.getByTestId("analytics-toggle"));
      await waitFor(() => expect(screen.queryByText("Monthly performance")).toBeNull());  // closes with a short animation (#1214)
      expect(mockPending).toHaveLength(0);
    } finally { desk.mockRestore(); }
  });

  it("counts vehicles once, keeps unknown statuses separate and orders only live deadlines within 24 hours", () => {
    const mine = [
      car("many", 1, { open_cover_count: 5, feed_until: iso(NOW + 24 * H) }),
      car("none", 1, { open_cover_count: 0, feed_until: iso(NOW + H) }),
      car("unknown", 1, { open_cover_count: undefined, can_place_cover: false }),
    ];
    const queue = [
      { id: "seen", viewed_before: true, open_until: iso(NOW + 24 * H) },
      { id: "new", viewed_before: false, open_until: iso(NOW + 25 * H) },
      { id: "missing" },
      { id: "expired", viewed_before: false, open_until: iso(NOW) },
      { id: "blocked", viewed_before: true, can_place_cover: false },
      { id: "standing", viewed_before: true, open_until: iso(NOW + H) },
    ];
    const items = todo(mine, [...queue, queue[0]], {}, null, [queue[5]]);
    const [receiving, giving] = dashboardCars(items, [], NOW).summaries;
    expect(receiving).toMatchObject({ total: 3, first: { rows: [{ id: "many" }] }, second: { rows: [{ id: "none" }] } });
    expect(receiving.due.rows.map(r => r.id)).toEqual(["none", "many"]);
    expect(giving).toMatchObject({ total: 3, first: { rows: [{ id: "seen" }] }, second: { rows: [{ id: "new" }] } });
    expect(giving.due.rows.map(r => r.id)).toEqual(["seen"]);
  });

  it("pairs the desktop shortcuts with the existing lists and opens the lookup only on demand", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(true);
    try {
      await render(<HomeRedesign />);
      await answer(1, 2);
      const calls = mockApiFetch.mock.calls.length;
      for (const [id, path] of [["action-get", "/get-cover"], ["action-give", "/cover"], ["link-submissions", "/submissions"]]) {
        await fireEvent.press(screen.getByTestId("dashboard-" + id));
        expect(mockPush).toHaveBeenLastCalledWith(path);
      }
      expect(screen.getByTestId("dashboard-action-tu")).toBeTruthy();
      expect(mockApiFetch.mock.calls.some(([p]) => p.includes("tu-values"))).toBe(false);
      await fireEvent.press(screen.getByTestId("dashboard-link-cover"));
      expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/history", params: { tab: "given" } });
      expect(screen.queryByTestId("dashboard-details")).toBeNull();
      expect(mockApiFetch.mock.calls).toHaveLength(calls);
    } finally {
      desk.mockRestore();
    }
  });

  it("closes and reopens the sidebar list on the same Home without fetching again", async () => {
    const page = await render(<HomeRedesign />);
    await answer(0, 0);
    const calls = mockApiFetch.mock.calls.length;
    for (let i = 0; i < 2; i++) {
      mockView = "covers";
      await page.rerender(<HomeRedesign />);
      expect(screen.getByText("Open history")).toBeTruthy();
      expect(mockSetParams).toHaveBeenCalledTimes(i);
      await fireEvent.press(screen.getByLabelText("Close Cars covered this month"));
      expect(mockSetParams).toHaveBeenLastCalledWith({ view: undefined });
      mockView = undefined;
      await page.rerender(<HomeRedesign />);
      expect(screen.queryByTestId("dashboard-details")).toBeNull();
    }
    expect(mockApiFetch.mock.calls).toHaveLength(calls);
  });

  it.each([
    ["dashboard-mine", "dashboard-car-early"],
    ["dashboard-hasCover", "dashboard-car-early"],
    ["dashboard-month", "dashboard-period-0"],
    ["analytics-waiting", "followup-sheet"],
    ["View all activity today", "Close Today on TradeApp"],
  ])("lets %s take over while the My Covers shortcut waits for history", async (button, expected) => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(true);
    mockView = "covers";
    try {
      const page = await render(<HomeRedesign />);
      const requests = mockPending.splice(0);
      const history = requests.find(p => p.path.includes("all=1"))!;
      await act(async () => {
        requests.filter(p => p !== history).forEach(p => p.resolve({
          submissions: p.path.startsWith("/api/submissions/my") ? [car("early", 1)] : [],
        }));
      });
      expect(screen.queryByTestId("dashboard-details")).toBeNull();
      const calls = mockApiFetch.mock.calls.length;
      const control = (key: string) => key.includes(" ") ? screen.getByLabelText(key) : screen.getByTestId(key);
      await fireEvent.press(control(button));
      expect(control(expected)).toBeTruthy();
      expect(mockSetParams).toHaveBeenCalledWith({ view: undefined });
      await act(async () => { history.resolve({ submissions: [] }); });
      expect(control(expected)).toBeTruthy();
      mockView = undefined;
      await page.rerender(<HomeRedesign />);
      expect(control(expected)).toBeTruthy();
      expect(screen.queryByText("Open history")).toBeNull();
      expect(mockApiFetch.mock.calls).toHaveLength(calls);
    } finally {
      desk.mockRestore();
    }
  });

  it("discards the shortcut when the acting dealership changes", async () => {
    mockView = "covers";
    const page = await render(<HomeRedesign />);
    await answer(0, 0);
    expect(screen.getByTestId("dashboard-details")).toBeTruthy();
    mockActing = "D2";
    await page.rerender(<HomeRedesign />);
    await answer(0, 0);
    expect(mockSetParams).toHaveBeenCalledWith({ view: undefined });
    expect(screen.queryByTestId("dashboard-details")).toBeNull();
  });

  it("limits the My Covers sidebar destination to cover agents", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(true);
    mockView = "covers";
    try {
      const page = await render(<HomeRedesign />);
      expect(mockSetParams).not.toHaveBeenCalled();
      expect(screen.queryByTestId("dashboard-details")).toBeNull();
      await answer(0, 0);
      expect(screen.getByTestId("dashboard-details")).toBeTruthy();
      mockUser = { id: "other", role: "dealer", is_cover_agent: false };
      await page.rerender(<HomeRedesign />);
      await answer(0, 0);
      expect(mockSetParams).toHaveBeenCalledWith({ view: undefined });
      expect(screen.queryByTestId("dashboard-details")).toBeNull();
      expect(screen.queryByTestId("dashboard-action-give")).toBeNull();
      expect(screen.queryByTestId("dashboard-link-cover")).toBeNull();
      expect(screen.queryByTestId("dashboard-viewed")).toBeNull();
      expect(screen.getByTestId("dashboard-action-get")).toBeTruthy();
      expect(screen.getByTestId("dashboard-link-submissions")).toBeTruthy();
    } finally {
      desk.mockRestore();
    }
  });

  it("opens each desktop summary on the correct side of the desk without fetching a new list", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(true);
    try {
      await render(<HomeRedesign />);
      await act(async () => {
        mockPending.splice(0).forEach(p => p.resolve({ submissions: p.path.startsWith("/api/submissions/my")
          ? [car("own", 1, { open_cover_count: 0 })] : p.path.includes("worklist")
            ? [{ id: "other", viewed_before: true, open_until: iso(Date.now() + H) }] : [] }));
      });
      expect(screen.getByText("0% with cover")).toBeTruthy();
      expect(screen.getByText("100% viewed")).toBeTruthy();
      const calls = mockApiFetch.mock.calls.length;
      await fireEvent.press(screen.getByTestId("dashboard-needsCover"));
      await fireEvent.press(screen.getByTestId("dashboard-car-own"));
      expect(mockPush).toHaveBeenLastCalledWith("/vehicle/own");
      await fireEvent.press(screen.getByTestId("dashboard-queueDue"));
      expect(screen.getByText(/Leaves .* SAST/)).toBeTruthy();
      await fireEvent.press(screen.getByTestId("dashboard-car-other"));
      expect(mockPush).toHaveBeenLastCalledWith("/cover/other");
      expect(mockApiFetch).toHaveBeenCalledTimes(calls);
    } finally {
      desk.mockRestore();
    }
  });

  it("does not imply a percentage for an empty list or a partial queue", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(true);
    try {
      await render(<HomeRedesign />);
      await answer(0, 2, true);
      expect(screen.getByText("No open valuations")).toBeTruthy();
      expect(screen.getByText("Partial results")).toBeTruthy();
      expect(screen.queryByText(/% (viewed|with cover)/)).toBeNull();
    } finally {
      desk.mockRestore();
    }
  });

  it("shows reviews and current-month statuses without reading the received batch", async () => {
    await render(<HomeRedesign />);
    expect(mockPending.filter(p => p.path.startsWith("/api/submissions/my")).map(p => p.path))
      .toEqual(["/api/submissions/my?dashboard=1&totals=1"]);
    expect(mockPending.map(p => p.path).filter(path => path.includes("window=")).sort()).toEqual([
      "/api/cover/mine?window=40&dashboard=1", "/api/cover/submissions?worklist=1&window=40&dashboard=1&totals=1",
    ]);
    const active = { id: "live", my_cover: cover("a", 300000, 0), make_name: "Ford" };
    const closed = { id: "past", my_cover: cover("b", 290000, 0, "closed"), make_name: "Kia" };
    for (const row of [active, closed]) row.my_cover.created_at = iso(Date.now());
    await act(async () => {
      mockPending.splice(0).forEach(p => p.resolve({ submissions: p.path.includes("/submissions/my") ? [car("one", 1)]
        : p.path === "/api/cover/mine?window=40&dashboard=1" ? [active] : p.path.includes("all=1") ? [active, closed] : [] }));
    });
    expect(screen.getByLabelText(/Valuations in progress, 1, 1 car with covers to review/)).toBeTruthy();
    expect(mockApiFetch.mock.calls.some(([path]) => path.includes("received-batch"))).toBe(false);
    await fireEvent.press(screen.getByTestId("dashboard-covered"));
    expect(screen.getByText(/Active · R 300 000/)).toBeTruthy();
    expect(screen.getByText(/Closed · R 290 000/)).toBeTruthy();
  });

  it("shows exact totals independently of both truncated previews", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(true);
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-20T14:27:00Z"));
    try {
      await render(<HomeRedesign />);
      expect(screen.queryByTestId("home-updated")).toBeNull();
      expect(screen.getByLabelText("Get Cover")).toBeTruthy(); // no count until it is known
      await act(async () => {
        mockPending.splice(0).forEach(p => p.resolve(p.path.includes("totals=1")
          ? { submissions: [], truncated: true, totals: p.path.includes("worklist")
            ? { available: 14000, viewed: 7000, unseen: 7000, today: 0, queueDue: 4 }
            : { mine: 6000, open: 5200, listed: 6400, hasCover: 1500, needsCover: 4500, mineDue: 15, calls: 99, gaps: 0, gapTotal: 0, waiting: 0 } }
          : { submissions: [] }));
      });
      expect(screen.getByTestId("home-updated")).toHaveTextContent(/^Updated 16:27$/);
      expect(screen.getByLabelText("Valuations in progress, 6000, 99 cars with covers to review")).toBeTruthy();
      expect(screen.getByText("50% viewed")).toBeTruthy();
      expect(screen.getByText("25% with cover")).toBeTruthy();
      // The four tiles' counts (owner, 23 Dec 2026)
      for (const label of ["Get Cover, 5200 open", "Give Cover, 14000 waiting", "My Valuations, 6400 total", "My Covers, 0 open"]) {
        expect(screen.getByLabelText(label)).toBeTruthy();
      }
      await fireEvent.press(screen.getByTestId("dashboard-queueDue"));
      expect(screen.getByText("Open Give Cover")).toBeTruthy();
    } finally {
      clock.mockRestore();
      desk.mockRestore();
    }
  });

  it("Scan disc hands the typed form over, and a scanned form opens filled (#1231)", async () => {
    const onScan = jest.fn();
    await render(<TuLookupSheet initial={{ vin: "", plate: "" }} onScan={onScan} onClose={() => {}} />);
    await fireEvent.changeText(screen.getByTestId("tu-guide-plate-input"), "ca 123456");
    await fireEvent.press(screen.getByTestId("tu-guide-scan"));
    expect(onScan).toHaveBeenCalledWith({ vin: "", plate: "CA123456" });
    await render(<TuLookupSheet initial={{ vin: "wvwzzz1kzaw000001", plate: "CA 482-913", km: "85000", year: "2019" }} onScan={onScan} onClose={() => {}} />);  // the mileage typed before the scan comes back too (#1399)
    expect(screen.getByTestId("tu-guide-vin-input")).toHaveDisplayValue("WVWZZZ1KZAW000001");
    expect(screen.getByTestId("tu-guide-plate-input")).toHaveDisplayValue("CA482-913");
    expect(screen.getByTestId("tu-guide-km-input")).toHaveDisplayValue("85000");
    expect(screen.getByTestId("tu-guide-year-input")).toHaveDisplayValue("2019");
    expect(screen.getByTestId("tu-guide-fetch-btn")).toBeEnabled();
    expect(mockApiFetch).not.toHaveBeenCalledWith("/api/kredo/tu-values", expect.anything()); // never looked up by itself
  });

  it("a partial disc scan never pairs one car's VIN with another car's plate (#1210 review)", () => {
    const typed = { vin: "WVWZZZ1KZAW000001", plate: "CA123456" };
    expect(afterScan(typed, { vin: "AHTKB3CD702614573", plate: "" })).toEqual({ vin: "AHTKB3CD702614573", plate: "" });
    expect(afterScan(typed, { vin: "", plate: "GP 99-88" })).toEqual({ vin: "", plate: "GP 99-88" });
    expect(afterScan(typed, { vin: "WVWZZZ1KZAW000001", plate: "" })).toEqual(typed); // same car: keep the typed plate
    expect(afterScan(typed, { vin: "", plate: "CA 123-456" })).toEqual({ vin: typed.vin, plate: "CA 123-456" });
    expect(afterScan({ vin: "", plate: "CA123456" }, { vin: "AHTKB3CD702614573", plate: "" })).toEqual({ vin: "AHTKB3CD702614573", plate: "" });
    expect(afterScan(typed, { vin: "AHTKB3CD702614573", plate: "GP9988" })).toEqual({ vin: "AHTKB3CD702614573", plate: "GP9988" });
    expect(afterScan(typed, null)).toBe(typed); // cancelled or Type it
    expect(afterScan({ ...typed, km: "85000" }, { vin: "WVWZZZ1KZAW000001", plate: "" }).km).toBe("85000"); // same car: its mileage stays (#1399)
    expect(afterScan({ vin: "", plate: "", km: "85000" }, { vin: "AHTKB3CD702614573", plate: "" }).km).toBe("85000"); // typed first, then scanned
    expect(afterScan({ ...typed, km: "85000" }, { vin: "AHTKB3CD702614573", plate: "GP9988" }).km).toBeUndefined(); // another car: not its mileage (#1400 review)
    expect(afterScan({ ...typed, km: "85000" }, { vin: "AHTKB3CD702614573", plate: typed.plate }).km).toBeUndefined(); // same plate, another VIN: another car
    expect(afterScan({ ...typed, km: "85000" }, { vin: typed.vin, plate: "GP9988" }).km).toBe("85000"); // same VIN, new registration
    expect(afterScan({ ...typed, year: "2019" }, { vin: typed.vin, plate: "" }).year).toBe("2019"); // the year goes as the mileage does (#1499)
    expect(afterScan({ ...typed, year: "2019" }, { vin: "AHTKB3CD702614573", plate: typed.plate }).year).toBeUndefined();
  });

  it("uses the existing TransUnion logo on the phone lookup tile", async () => {
    const desk = jest.spyOn(tokens, "useDesk").mockReturnValue(false);
    try {
      await render(<HomeRedesign />);
      await answer(0, 0);
      const tile = screen.getByTestId("dashboard-action-tu");
      expect(within(tile).getByLabelText("TransUnion")).toBeTruthy();
      await fireEvent.press(tile);
      expect(await screen.findByTestId("tu-guide-vin-input")).toBeTruthy();
    } finally { desk.mockRestore(); }
  });

  it("coming back from a cancelled scan reopens the lookup with what was typed", async () => {
    await render(<HomeRedesign />);
    await answer(0, 0);
    await fireEvent.press(screen.getByTestId("dashboard-action-tu"));
    await fireEvent.changeText(await screen.findByTestId("tu-guide-vin-input"), "wvwzzz1kzaw000001");
    await fireEvent.changeText(screen.getByTestId("tu-guide-plate-input"), "ca 123456");
    await fireEvent.press(screen.getByTestId("tu-guide-scan"));
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/(app)/scan", params: { returnPath: "tuLookup" } });
    expect(screen.queryByTestId("tu-guide-vin-input")).toBeNull();
    mockDisc = null;
    mockFocus += 1;
    await screen.rerender(<HomeRedesign />);
    expect(await screen.findByTestId("tu-guide-vin-input")).toHaveDisplayValue("WVWZZZ1KZAW000001");
    expect(screen.getByTestId("tu-guide-plate-input")).toHaveDisplayValue("CA123456");
  });

  it("only requests a lookup after valid input and explicit submission, and shows an unmatched answer", async () => {
    await render(<TuLookupSheet initial={{ vin: "", plate: "" }} onScan={() => {}} onClose={() => {}} />);
    expect(screen.getByTestId("tu-guide-fetch-btn")).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId("tu-guide-vin-input"), "wvwzzz1kzaw000001");
    await fireEvent.changeText(screen.getByTestId("tu-guide-plate-input"), "ca 123456");
    expect(screen.getByTestId("tu-guide-fetch-btn")).toBeDisabled();  // the mileage is needed too (#1399)
    await fireEvent.changeText(screen.getByTestId("tu-guide-km-input"), "85000");
    await fireEvent.changeText(screen.getByTestId("tu-guide-year-input"), "2019");
    expect(mockPending).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("tu-guide-fetch-btn"));
    expect(mockApiFetch).toHaveBeenCalledWith("/api/kredo/tu-values", {
      method: "POST", body: JSON.stringify({ vin: "WVWZZZ1KZAW000001", reg: "CA123456", mileage: 85000, manufacture_year: 2019 }),
    });
    await act(async () => mockPending[0].resolve({ result_code: "MSG039" }));
    expect(screen.getByText(/couldn.t match this VIN/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("tu-guide-new-lookup-btn"));
    expect(screen.getByTestId("tu-guide-fetch-btn")).toBeDisabled();
    expect(mockApiFetch.mock.calls.filter(([p]) => p === "/api/kredo/tu-values")).toHaveLength(1);  // the model lists are free
  });

  it("pauses and resumes ticker rotation while leaving the day sheet available", async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date(NOW));
      const view = await render(<PlatformActivity />);
      await act(async () => mockPending[0].resolve({ day: sastDay(NOW), covers_today: 1, entries: [
        { id: "anon", action: "cover", year: 2022, make: "Ford", model: "Ranger", created_at: iso(NOW) },
      ] }));
      await fireEvent.press(screen.getByLabelText("Pause activity rotation"));
      await act(async () => { jest.advanceTimersByTime(8100); });
      expect(screen.getByText(/Ford Ranger/)).toBeTruthy();
      await fireEvent.press(screen.getByLabelText("Resume activity rotation"));
      await act(async () => { jest.advanceTimersByTime(8100); });
      expect(screen.getByText("1 cover placed across TradeApp today.")).toBeTruthy();
      await fireEvent.press(screen.getByLabelText("View all activity today"));
      expect(screen.getByText("Today on TradeApp")).toBeTruthy();
      await view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it("cuts at midnight SAST and excludes day one on the 31st, including in the local fallback", () => {
    const now = Date.parse("2026-12-31T12:00:00Z");
    const rows = ["2026-12-01T21:59:59Z", "2026-12-01T22:00:00Z", iso(now), "2026-12-31T22:00:00Z"]
      .map((purchased_at, id) => ({ id, deal: { done: true, purchased_at } }));
    expect(dealBreakdown(rows, { now }).deals.map(row => row.id)).toEqual([1, 2]);
    expect(dealBreakdown(rows, sastMonth(new Date(now))).deals.map(row => row.id)).toEqual([0, 1, 2]);
  });

  it("reconciles all completed deals by SAST month without treating legacy buyers as stock", () => {
    const sold = (kind: string, sold_at = "2026-11-30T22:00:00Z", done = true) =>
      ({ deal: { done, buyer: { kind }, sold_at } });
    const mine = [sold("stock"), sold("cover"), sold("outside"), sold("outside"), sold("legacy"),
      sold("cover", "2026-11-30T21:59:59Z"), sold("stock", undefined, false),
      { deal: { done: true, purchased_at: iso(NOW), buyer: { kind: "stock" } } }];
    const summary = dealBreakdown(mine, sastMonth(new Date(NOW)));
    expect(summary.groups.map(g => [g.key, g.rows.length])).toEqual([["stock", 2], ["cover", 1], ["outside", 2], ["unknown", 1]]);
    expect(summary.deals.length).toBe(month(mine, [], new Date(NOW)).done);
    expect(dealBreakdown([], 0).groups).toHaveLength(3);
  });

  it("uses the available queue for today, excludes expired cars and counts each covered vehicle once", () => {
    const queue = [{ id: "today", created_at: "2026-12-06T22:00:00Z", viewed_before: true },
      { id: "old", created_at: "2026-12-06T21:59:59Z" }, { id: "gone", open_until: iso(NOW - 1) }, { id: "active" }];
    const cars = dashboardCars(todo([], queue, {}, null, [{ id: "active", my_cover: { created_at: iso(NOW) } }]),
      ["active", "closed", "closed", "older"].map(id => ({ id, my_cover: {
        created_at: id === "older" ? "2026-11-30T21:59:59Z" : "2026-11-30T22:00:00Z",
      } })), NOW);
    expect(cars.available.map(r => r.id)).toEqual(["today", "old"]);
    expect(cars.today.map(r => r.queueLabel)).toEqual(["Viewed before"]);
    expect(cars.covered.map(r => r.id)).toEqual(["active", "closed"]);
  });

  it("searches the actual queue and routes to the matching cover detail", async () => {
    await render(<HomeRedesign />);
    await answer(1, 2);
    await fireEvent.press(screen.getByTestId("dashboard-available"));
    expect(screen.getByTestId("dashboard-car-c1")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("dashboard-search"), "missing");
    expect(screen.queryByTestId("dashboard-car-c1")).toBeNull();
    await fireEvent.changeText(screen.getByTestId("dashboard-search"), "");
    await fireEvent.press(screen.getByTestId("dashboard-car-c0"));
    expect(mockPush).toHaveBeenCalledWith("/cover/c0");
    await fireEvent.press(screen.getByTestId("dashboard-action-get"));
    expect(mockPush).toHaveBeenCalledWith("/get-cover");
    await fireEvent.press(screen.getByTestId("dashboard-action-give"));
    expect(mockPush).toHaveBeenCalledWith("/cover");
  });

  it("opens the right outcome, reads only the selected analytics period and keeps the worklist reachable", async () => {
    const page = await render(<HomeRedesign />);
    await act(async () => { mockPending.splice(0).forEach(p => p.resolve({ submissions: p.path.includes("/submissions/my")
      ? [car("kept", 1, { deal: { done: true, buyer: { kind: "stock" }, purchased_at: iso(Date.now()) } })] : [] })); });
    await fireEvent.press(screen.getByTestId("dashboard-stock"));
    await fireEvent.press(screen.getByTestId("dashboard-car-kept"));
    expect(mockPush).toHaveBeenCalledWith("/vehicle/kept");
    await fireEvent.press(screen.getByTestId("dashboard-month"));
    await fireEvent.press(screen.getByTestId("dashboard-period-1"));
    expect(screen.getByTestId("dashboard-deals").props.accessibilityLabel).toMatch(/, 0$/);
    expect(mockPending.map(p => p.path)).toEqual(["/api/dealer/home-analytics?months_back=1"]);
    await fireEvent.press(screen.getByTestId("dashboard-worklist"));
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/", params: { view: "worklist" } });
    mockView = "worklist";
    await page.rerender(<HomeRedesign />);
    await fireEvent.press(screen.getByTestId("worklist-back"));
    expect(mockReplace).toHaveBeenCalledWith("/");
    mockView = undefined;
    await page.rerender(<HomeRedesign />);
    expect(screen.getByTestId("dashboard-deals")).toBeTruthy();
  });

  it("keeps cover actions out of a non-agent Home and never performs a paid lookup on load", async () => {
    mockUser = { id: "d", role: "dealer" };
    await render(<HomeRedesign />);
    await answer(0, 0);
    expect(screen.queryByTestId("dashboard-action-give")).toBeNull();
    expect(screen.queryByTestId("dashboard-covered")).toBeNull();
    expect(screen.getByText(NO_AGENT)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("home-no-agent-support"));
    expect(mockPush).toHaveBeenLastCalledWith("/support");
    expect(mockApiFetch.mock.calls.some(([p]) => p.includes("tu-values") || p.includes("/cover/"))).toBe(false);
  });
});

describe("Home screen", () => {
  it("clears yesterday's activity at SAST midnight before the new response arrives", async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date("2026-12-10T21:59:59.500Z"));
      const view = await render(<PlatformActivity />);
      const yesterday = { day: "2026-12-10", covers_today: 4, entries: [] };
      await act(async () => mockPending[0].resolve(yesterday));
      expect(screen.getByText("4 covers placed across TradeApp today.")).toBeTruthy();
      await act(async () => { jest.advanceTimersByTime(510); });
      expect(screen.queryByText("4 covers placed across TradeApp today.")).toBeNull();
      expect(mockPending).toHaveLength(2);
      await act(async () => mockPending[1].resolve(yesterday));
      expect(screen.getByText("Checking today’s activity…")).toBeTruthy();
      await view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it("drops a suspended tab's old day on resume in economy mode", async () => {
    jest.useFakeTimers();
    let resume = () => {};
    const subscription = jest.spyOn(visibility, "onAppVisible").mockImplementation(fn => {
      resume = fn;
      return () => {};
    });
    const economyMode = jest.spyOn(economy, "manualMonitoring").mockReturnValue(true);
    try {
      jest.setSystemTime(new Date("2026-12-10T21:55:00Z"));
      const view = await render(<PlatformActivity />);
      await act(async () => mockPending[0].resolve({ day: "2026-12-10", covers_today: 2, entries: [] }));
      expect(screen.getByText("2 covers placed across TradeApp today.")).toBeTruthy();
      jest.setSystemTime(new Date("2026-12-10T22:05:00Z"));
      await act(async () => { resume(); });
      expect(mockPending).toHaveLength(2);
      expect(screen.queryByText("2 covers placed across TradeApp today.")).toBeNull();
      await act(async () => mockPending[1].resolve({ day: "2026-12-11", covers_today: 0, entries: [] }));
      expect(screen.getByText("No activity yet today.")).toBeTruthy();
      await view.unmount();
    } finally {
      subscription.mockRestore();
      economyMode.mockRestore();
      jest.useRealTimers();
    }
  });

  it("uses server time, holds on hover and focus and does not poll the ticker every minute", async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date("2026-12-09T12:00:00Z"));
      const view = await render(<PlatformActivity />);
      const server = "2026-12-10T15:05:00Z";
      await act(async () => mockPending[0].resolve({ server_time: server, day: "2026-12-10", covers_today: 1,
        entries: [{ id: "t1", action: "cover", first_name: "A dealer", year: 2022, make: "Ford", model: "Ranger", created_at: server }] }));
      const strip = screen.getByTestId("platform-activity");
      await fireEvent(strip, "pointerEnter");
      await act(async () => { jest.advanceTimersByTime(60000); });
      expect(screen.getByText(/2022 Ford Ranger/)).toBeTruthy();
      expect(mockPending).toHaveLength(1);
      await fireEvent(strip, "pointerLeave");
      const heading = screen.getByLabelText("Show today’s platform activity");
      await fireEvent(heading, "focus");
      await act(async () => { jest.advanceTimersByTime(8100); });
      expect(screen.getByText(/2022 Ford Ranger/)).toBeTruthy();
      await fireEvent(heading, "blur");
      await act(async () => { jest.advanceTimersByTime(8100); });
      expect(screen.getByText(/1 cover placed/)).toBeTruthy();
      await view.unmount();
    } finally { jest.useRealTimers(); }
  });

  it("offers a retry when refreshing a previously linked event fails", async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date("2026-12-10T12:00:00Z"));
      const view = await render(<PlatformActivity />);
      await act(async () => mockPending[0].resolve({ day: sastDay(Date.now()), covers_today: 0, entries: [
        { id: "t1", submission_id: "own", action: "cover", year: 2022, make: "Ford", model: "Ranger", created_at: new Date().toISOString() },
      ] }));
      await act(async () => { jest.advanceTimersByTime(60000); });
      expect(mockPending).toHaveLength(1);
      await act(async () => mockActivity("ab.cd"));
      await act(async () => mockPending[1].reject(new Error("Offline")));
      expect(screen.getByText("Activity paused")).toBeTruthy();
      await fireEvent.press(screen.getByText("Activity could not be refreshed."));
      await fireEvent.press(screen.getByText("Refresh activity ↻"));
      expect(mockPending).toHaveLength(3);
      await view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it("opens today's platform activity with an anonymous cross-dealership submission and cover total", async () => {
    await render(<PlatformActivity />);
    const request = mockPending.find(p => p.path.includes("recent-submissions-ticker?today=true"));
    expect(request).toBeDefined();
    await act(async () => request!.resolve({ day: sastDay(Date.now()), covers_today: 3, entries: [
      { id: "t0", action: "cover", first_name: "A dealer", dealership_name: "", year: 2022, make: "Ford",
        model: "Ranger", created_at: new Date().toISOString() },
    ] }));
    expect(screen.getByText("A dealer is looking for cover on a 2022 Ford Ranger.")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Show today’s platform activity"));
    expect(screen.getByText("Today on TradeApp")).toBeTruthy();
    expect(screen.getByText("3 covers placed across TradeApp today.")).toBeTruthy();
  });

  it("skips an unchanged baseline only when every parallel read agrees", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    const finish = async (history: string) => {
      const batch = mockPending.splice(0);
      expect(batch.filter(p => !p.path.includes("recent-submissions-ticker"))).toHaveLength(4);
      await act(async () => {
        batch.forEach(p => p.resolve({ submissions: [], change_version: p.path.includes("all=1") ? history : "ab.01" }));
      });
    };
    await finish("ab.01");
    await act(async () => mockWatch("ab.01"));
    expect(mockPending).toHaveLength(0);
    await act(async () => mockWatch("ab.02"));
    await finish("ab.02");
    await act(async () => mockWatch("ab.01"));
    expect(mockPending).toHaveLength(4);
  });

  it.each([0, 2])("warms only route code when the worklist has %i owner rows", async mine => {
    const warm = jest.spyOn(nav, "warmDealerRoute").mockImplementation(async () => {});
    try {
      mockView = "worklist";
      await render(<HomeRedesign />);
      expect(warm).not.toHaveBeenCalled();
      await answer(mine, 1);
      expect(warm.mock.calls).toEqual(mine ? [["/vehicle/[id]"]] : []);
      expect(mockApiFetch.mock.calls.some(([path]) => path.includes("light=1") || path.endsWith("/media"))).toBe(false);
    } finally { warm.mockRestore(); }
  });

  it("shows checking, not zero, until the counts arrive", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    expect(screen.getAllByText("Checking…").length).toBeGreaterThan(0);
    expect(screen.queryByText("No covers to review")).toBeNull();
    await answer(2, 0);
    expect(screen.getByText("2 cars with covers to review")).toBeTruthy();
    expect(screen.getByText("Queue clear")).toBeTruthy(); // a real zero
  });

  it("offers Home images to Give cover but takes fresh personal rows and visit state from the server", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    const waiting = "a".repeat(32), given = "b".repeat(32);
    const image = "data:image/jpeg;base64,YQ==";
    const batch = mockPending.splice(0);
    await act(async () => {
      batch.forEach(p => {
        const key = p.path === "/api/cover/mine?window=40" ? given : p.path === "/api/cover/submissions?worklist=1&window=40" ? waiting : null;
        p.resolve({ submissions: key ? [{ id: key, thumbnail_key: key, thumbnail: image, mileage: 10 }] : [] });
      });
    });
    const signal = new AbortController().signal;
    for (const [group, path, key] of [
      ["waiting", "/api/cover/submissions?worklist=1&personal=1&visit=1&window=40", waiting],
      ["given", "/api/cover/mine?window=40", given],
    ] as const) {
      const result = readDealerList(path, "thumbnail", signal, group);
      expect(mockApiFetch).toHaveBeenLastCalledWith(path, expect.objectContaining({
        headers: { Accept: "application/json; thumbs=v1." + key },
      }));
      mockPending.pop()!.resolve({ submissions: [{ id: key, thumbnail_key: key, thumbnail: null, mileage: 20 }], last_visit_at: iso(NOW) });
      expect(await result).toEqual({ submissions: [{ id: key, thumbnail: image, mileage: 20 }], last_visit_at: iso(NOW) });
    }
  });

  it("loads standing covers for Home and shows their status after a car leaves the feed", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    const batch = mockPending.splice(0);
    await act(async () => {
      batch.forEach(p => p.resolve(p.path === "/api/cover/mine?window=40"
        ? { submissions: [{ id: "covered", make_name: "Ford", model_name: "Ranger", my_cover: cover("given", 280000, 2), can_place_cover: false }] }
        : p.path === "/api/cover/submissions?worklist=1&window=40" ? { submissions: [
          { id: "waiting", make_name: "Volkswagen", model_name: "Polo", viewed_before: false },
          { id: "viewed", make_name: "Ford", model_name: "Fiesta", viewed_before: true },
        ] }
          : { submissions: [] }));
    });
    expect(screen.getByText("Cover placed")).toBeTruthy();
    expect(screen.getByText("Cover needed")).toBeTruthy();
    expect(screen.getByText("Viewed before")).toBeTruthy();
    expect(screen.getByText("2 cars waiting")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("home-pf-give"));
    expect(screen.queryByTestId("home-row-covered")).toBeNull();
    expect(screen.getByTestId("home-row-waiting")).toBeTruthy();
  });

  it("the phone lists every open car of yours with the same filters, and says when the list was cut (#676)", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    const now = Date.now();
    const at = (h: number) => new Date(now + h * H).toISOString();
    const batch = mockPending.splice(0);
    await act(async () => {
      batch.forEach((p) => p.resolve(p.path === "/api/submissions/my?dashboard=1&pictures=0"
        ? { truncated: true, submissions: [
          { id: "ready", status: "priced", make_name: "Toyota", model_name: "Hilux", open_cover_count: 2, cover_count: 2, feed_until: at(200) },
          { id: "bare", status: "priced", make_name: "VW", model_name: "Polo", open_cover_count: 0, cover_count: 0, can_place_cover: true, feed_until: at(10) },
          { id: "sold", status: "priced", make_name: "BMW", model_name: "X3", deal: { done: true }, feed_until: at(100) }] }
        : p.path === "/api/cover/submissions?worklist=1&window=40" ? { submissions: [{ id: "q1", make_name: "Ford", model_name: "Ranger", open_until: at(300) }] }
          : { submissions: [], has_more: false }));
    });
    const covers = mockPending.splice(0);
    await act(async () => { covers.forEach((p) => p.resolve({ covers: [] })); });
    expect(screen.getByTestId("home-row-bare")).toBeTruthy();   // no covers: listed (it wasn't before)
    expect(screen.getByTestId("home-row-ready")).toBeTruthy();
    expect(screen.getByTestId("home-row-q1")).toBeTruthy();
    expect(screen.queryByTestId("home-row-sold")).toBeNull();  // a deal done: History
    const bare = within(screen.getByTestId("home-row-bare"));
    expect(bare.getByText("In Progress")).toBeTruthy();
    expect(bare.getByText("None yet")).toBeTruthy();
    expect(bare.getByText("View Vehicle")).toBeTruthy();
    expect(within(screen.getByTestId("home-row-ready")).getByText("Choose a cover")).toBeTruthy();
    expect(screen.getByTestId("home-cut")).toBeTruthy();        // the server cut the list: said
    await fireEvent.press(screen.getByTestId("home-pf-today"));
    expect(screen.getByTestId("home-row-bare")).toBeTruthy();   // leaves within 24h
    expect(screen.queryByTestId("home-row-ready")).toBeNull();
    expect(screen.queryByTestId("home-row-q1")).toBeNull();
    await fireEvent.press(screen.getByTestId("home-pf-call"));
    expect(screen.getByTestId("home-row-ready")).toBeTruthy();
    expect(screen.queryByTestId("home-row-bare")).toBeNull();
    await fireEvent.press(screen.getByTestId("home-pf-give"));
    expect(screen.getByTestId("home-row-q1")).toBeTruthy();
    expect(screen.queryByTestId("home-row-ready")).toBeNull();
  });

  it("shows a failed load as an error with Retry, never as nothing to do", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    const batch = mockPending.splice(0);
    await act(async () => { batch.forEach((p) => p.reject(new Error("Server error"))); });
    expect(screen.getAllByText("Couldn't check").length).toBeGreaterThan(0);
    const history = mockApiFetch.mock.calls.find(([path]) => path.includes("all=1"));
    expect((history?.[1] as RequestInit).signal?.aborted).toBe(true);
    expect(screen.getByText("Couldn’t load Home.")).toBeTruthy();
    expect(screen.queryByText(/Server error/)).toBeNull(); // never the raw error text (#407)
    await fireEvent.press(screen.getByTestId("home-counts-retry"));
    await answer(0, 3);
    expect(screen.queryByTestId("home-counts-error")).toBeNull();
    expect(screen.getByText("3 cars waiting")).toBeTruthy();
  });

  it("explains cover-agent access to everyone else and does not read the cover queue", async () => {
    mockUser = { id: "u2", role: "dealer" };
    mockView = "worklist";
    await render(<HomeRedesign />);
    await answer(0, 0);
    expect(mockApiFetch.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/submissions/my?dashboard=1&pictures=0",
    ]);
    expect(screen.getByText(NO_AGENT)).toBeTruthy();
    expect(screen.getByTestId("home-cover")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("home-no-agent-support"));
    expect(mockPush).toHaveBeenLastCalledWith("/support");
  });

  it("starts the received amount batch while independent giving requests are still pending", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    const initial = mockPending.splice(0);
    const mine = initial.find(p => p.path.startsWith("/api/submissions/my"))!;
    expect(initial.some(p => p.path.startsWith("/api/cover/submissions"))).toBe(true);
    await act(async () => { mine.resolve({ submissions: [car("ready", 1)], truncated: false }); });
    expect(mockPending.map(p => p.path)).toEqual(["/api/cover/received-batch?ids=ready"]);
    const amounts = mockPending.shift()!;
    await act(async () => { amounts.resolve({ covers: { ready: [] } }); });
    await act(async () => {
      initial.filter(p => p !== mine).forEach(p => p.resolve({ submissions: [], has_more: false }));
    });
    expect(mockPending).toHaveLength(0);
    expect(screen.queryByTestId("home-counts-error")).toBeNull();
  });

  it("checks covers on at most 12 cars and says when some couldn't be checked (a failure too)", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    const batch = mockPending.splice(0);
    await act(async () => {
      batch.forEach((p) => p.resolve(p.path === "/api/submissions/my?dashboard=1&pictures=0"
        ? { submissions: Array.from({ length: 14 }, (_, i) => car(`s${i}`, 1)), truncated: false }
        : { submissions: [], has_more: false }));
    });
    const reads = mockPending.splice(0);
    expect(reads.map(p => p.path)).toEqual(["/api/cover/received-batch?" +
      Array.from({ length: 12 }, (_, i) => `ids=s${i}`).join("&")]);
    expect(screen.getByTestId("home-row-s0")).toBeTruthy();
    expect(screen.queryAllByText(/Cover amounts unavailable/)).toHaveLength(0);
    expect(screen.getAllByText(/Checking amounts/).length).toBeGreaterThan(0);
    await act(async () => { reads[0].resolve({ covers: Object.fromEntries(
      Array.from({ length: 11 }, (_, i) => [`s${i + 1}`, []])) }); });
    expect(screen.getByText("Covers on 3 of your cars couldn't be checked here. Open My Valuations to see them.")).toBeTruthy();
    expect(screen.getAllByText(/Cover amounts unavailable/).length).toBeGreaterThan(0);
  });

  it("the phone draws a long worklist as it is scrolled, with every car counted (#1444)", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    await act(async () => { mockPending.splice(0).forEach(p => p.resolve({ has_more: false,
      submissions: p.path === "/api/submissions/my?dashboard=1&pictures=0" ? Array.from({ length: 40 }, (_, i) => car(`s${i}`, 0)) : [],
    })); });
    const drawn = () => screen.queryAllByTestId(/^home-row-/).map(row => row.props.testID);
    const seen = [drawn().length];
    expect(screen.getByTestId("home-pf-all")).toHaveTextContent(/40/);
    for (let i = 0; i < 3; i++) {
      await fireEvent.scroll(screen.getByTestId("home-page"), { nativeEvent: {
        contentOffset: { y: 5000 }, layoutMeasurement: { height: 800 }, contentSize: { height: 5800 } } });
      seen.push(drawn().length);
    }
    expect(seen).toEqual([18, 36, 40, 40]);
    expect(new Set(drawn()).size).toBe(40);
  });

  it("keeps the worklist usable while monthly history is pending and after an optional failure", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    const requests = mockPending.splice(0);
    const history = requests.find(p => p.path.includes("all=1"))!;
    await act(async () => { requests.filter(p => p !== history).forEach(p => p.resolve({
      submissions: p.path === "/api/submissions/my?dashboard=1&pictures=0" ? [car("early", 1)] : [],
    })); });
    expect(screen.getByTestId("home-row-early")).toBeTruthy();
    expect(screen.getByText("Checking cover activity…")).toBeTruthy();
    await act(async () => {
      mockPending.shift()!.resolve({ covers: { early: [] } });
      history.reject(new Error("offline"));
    });
    expect(screen.getByTestId("home-row-early")).toBeTruthy();
    expect(screen.getByText("Cover history is unavailable.")).toBeTruthy();
  });

  it("counts the covers given from the full record, page by page back to this month", async () => {
    const start = sastMonthStart(sastMonth(new Date())).getTime(); // 00:00 SAST on the 1st (#672)
    const given = (id: string, at: number) => ({ id, my_cover: { price_zar: 1, created_at: iso(at) } });
    const pages: Record<string, unknown> = {
      "/api/cover/mine?all=1&activity=1&page=0&limit=200": { submissions: [given("g1", Date.now())], has_more: true },
      "/api/cover/mine?all=1&activity=1&page=1&limit=200": { submissions: [given("g2", start - H)], has_more: true },
    };
    const { givenThisMonth } = require("@/src/redesign/home/useHome");
    mockApiFetch.mockImplementation((path: string) => Promise.resolve(pages[path]));
    const r = await givenThisMonth(new AbortController().signal, new Date());
    expect(r.rows.map((x: any) => x.id)).toEqual(["g1", "g2"]); // stopped at the page that reached last month
    expect(r.cut).toBe(false);
    expect(r.hasOlder).toBe(true);
    expect(mockApiFetch.mock.calls.map(([p]) => p)).toEqual(Object.keys(pages));
    mockApiFetch.mockImplementation((path: string) => new Promise((resolve, reject) => { mockPending.push({ path, resolve, reject }); }));
  });

  it("goes on past an empty page that says more follow, and counts each cover once", async () => {
    const start = sastMonthStart(sastMonth(new Date())).getTime(); // 00:00 SAST on the 1st (#672)
    const given = (id: string, cv: string, at: number) => ({ id, my_cover: { id: cv, price_zar: 1, created_at: iso(at) } });
    const pages: Record<string, unknown> = {
      "/api/cover/mine?all=1&activity=1&page=0&limit=200": { submissions: [given("g1", "c1", Date.now())], has_more: true },
      "/api/cover/mine?all=1&activity=1&page=1&limit=200": { submissions: [], has_more: true }, // covers on deleted cars left out
      "/api/cover/mine?all=1&activity=1&page=2&limit=200": { submissions: [given("g1", "c1", Date.now()), given("g3", "c3", Date.now()), given("g4", "c4", start - H)], has_more: true },
    };
    const { givenThisMonth } = require("@/src/redesign/home/useHome");
    mockApiFetch.mockImplementation((path: string) => Promise.resolve(pages[path]));
    const r = await givenThisMonth(new AbortController().signal, new Date());
    expect(r.rows.map((x: any) => x.id)).toEqual(["g1", "g3", "g4"]); // c1 repeated on page 2: held once
    expect(mockApiFetch.mock.calls.map(([p]) => p)).toEqual(Object.keys(pages)); // stopped once a page reached last month
    expect(month([], r.rows, new Date()).given).toBe(2);
    mockApiFetch.mockImplementation((path: string) => new Promise((resolve, reject) => { mockPending.push({ path, resolve, reject }); }));
  });

  it("shows a cover queue cut at the server's limit as at least that many", async () => {
    mockView = "worklist";
    await render(<HomeRedesign />);
    await answer(0, 500, true);
    expect(screen.getByText("500+ cars waiting")).toBeTruthy();
  });

  it("names the acting dealership for a group manager, or the group when viewing all", async () => {
    mockUser = { id: "g1", role: "dealer", is_cover_agent: true, dealership: { name: "Metro Head Office" },
      dealer_group: { id: "G", name: "Metro Group", dealerships: [{ id: "D1", name: "Metro Sandton" }, { id: "D2", name: "Metro Pretoria" }] } };
    mockActing = "D2";
    mockView = "worklist";
    const view = await render(<HomeRedesign />);
    expect(screen.getByText("Metro Pretoria")).toBeTruthy();
    mockActing = "all";
    await view.rerender(<HomeRedesign />);
    expect(screen.getByText("Metro Group · All dealerships")).toBeTruthy();
  });
});
