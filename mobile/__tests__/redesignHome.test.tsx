/** Home (#477): the to-do list, new covers since the last visit, the activity, and the counts (never a failure as zero). */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { HomeRedesign, NO_AGENT } from "@/src/redesign/home/HomeRedesign";
import { sastMonth, sastMonthStart } from "@/src/utils/sast";
import { activity, coverRange, coversLine, feedState, inFilter, left, mineLabel, month, homeMonth, sinceList, todo } from "@/src/redesign/home/model";

type Pending = { path: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
const mockApiFetch = jest.fn((path: string, _init?: unknown) => new Promise((resolve, reject) => { mockPending.push({ path, resolve, reject }); }));
let mockUser: Record<string, unknown> = {};
let mockActing: string | null = null;

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));
jest.mock("@/src/utils/storage", () => ({ storage: { getItem: () => new Promise(() => {}), setItem: () => Promise.resolve(true) } }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} })); // its own tests: redesignChangeWatch
jest.mock("@/src/redesign/reloadGate", () => ({ reloadGate: () => ({ check: async () => ({ v: null, fresh: false }), loaded: () => {} }) })); // its own tests: reloadGate
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); },
  };
});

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
    expect(mineLabel(car("none", 1, { open_cover_count: 0 }))).toBe("Waiting for covers");
    const nv = todo([car("nv", 1, { status: "declined" })], [], {}, null); // no valuation: listed, not ready to sell
    expect(nv).toMatchObject([{ k: "mine", id: "nv" }]);
    expect(mineLabel(nv[0].s)).toBe("No valuation");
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

const batchIds = (path: string) => path.split("?")[1].split("&").map((p) => decodeURIComponent(p.slice(4)));
const batchReply = (path: string, omit = 0) => ({ rows: batchIds(path).slice(omit).map((submission_id) => ({ submission_id, covers: [] })) });

/** Answer every request in flight: `mine` cars ready to sell (2 open covers each) and `queue` cars waiting for cover. */
async function answer(mine: number, queue: number, cut = false) {
  const batch = mockPending.splice(0);
  await act(async () => {
    batch.forEach((p) => p.resolve(p.path.startsWith("/api/cover/received-batch?") ? batchReply(p.path) : p.path === "/api/submissions/my"
      ? { submissions: Array.from({ length: mine }, (_, i) => car(`s${i}`, 1)), truncated: false }
      : p.path === "/api/cover/submissions" ? { submissions: Array.from({ length: queue }, (_, i) => ({ id: `c${i}` })), truncated: cut }
        : p.path === "/api/cover/mine" ? { submissions: [] } : { covers: [] }));
  });
  if (mockPending.length) await answer(0, 0); // the covers on the cars ready to sell
}

const previousCore = process.env.EXPO_PUBLIC_HOME_CORE;
afterEach(() => { if (previousCore === undefined) delete process.env.EXPO_PUBLIC_HOME_CORE; else process.env.EXPO_PUBLIC_HOME_CORE = previousCore; });
beforeEach(() => {
  mockPending = [];
  mockApiFetch.mockClear();
  mockUser = { id: "u1", role: "dealer", is_cover_agent: true, dealership: { name: "Northcliff Motors" } };
  mockActing = null;
});

describe("Home screen", () => {
  it("dedicated Home uses one core call before optional history and batch reads", async () => {
    process.env.EXPO_PUBLIC_HOME_CORE = "true";
    await render(<HomeRedesign />);
    expect(mockPending.map((p) => p.path)).toEqual(["/api/dashboard/home"]);
    await act(async () => { mockPending.shift()!.resolve({
      as_of: new Date().toISOString(), mine: { submissions: [car("core-car", 1)] }, queue: { submissions: [] },
      coverage: { submissions_truncated: false, queue_truncated: false, cover_details_pending: true, history_complete: false },
    }); });
    expect(screen.getByTestId("home-row-core-car")).toBeTruthy();
    expect(mockPending.map((p) => p.path).sort()).toEqual(["/api/cover/home-history", "/api/cover/received-batch?ids=core-car"]);
    await act(async () => { mockPending.splice(0).forEach((p) => p.resolve(p.path.startsWith("/api/cover/received-batch?") ? batchReply(p.path) : p.path === "/api/cover/home-history" ? { complete: true, count: 7, recent: [], as_of: new Date().toISOString() } : { submissions: [], has_more: false })); });
  });

  it("does not fall back to old lists on a core access denial", async () => {
    process.env.EXPO_PUBLIC_HOME_CORE = "true";
    await render(<HomeRedesign />);
    await act(async () => { mockPending.shift()!.reject(Object.assign(new Error("Forbidden"), { status: 403 })); });
    expect(mockPending).toHaveLength(0);
    expect(screen.getByText("Couldn't load your Home (Forbidden).")).toBeTruthy();
  });

  it("older backend's unsupported core route falls back to the old contracts", async () => {
    process.env.EXPO_PUBLIC_HOME_CORE = "true";
    await render(<HomeRedesign />);
    await act(async () => { mockPending.shift()!.reject(Object.assign(new Error("Not found"), { status: 404 })); });
    expect(mockPending.map((p) => p.path).sort()).toEqual(["/api/cover/submissions", "/api/submissions/my"]);
    await answer(0, 0);
    expect(screen.getByText("Queue clear")).toBeTruthy();
  });

  it("shows checking, not zero, until the counts arrive", async () => {
    await render(<HomeRedesign />);
    expect(screen.getAllByText("Checking…").length).toBeGreaterThan(0);
    expect(screen.queryByText("No cars ready to sell")).toBeNull();
    await answer(2, 0);
    expect(screen.getByText("2 cars ready to sell")).toBeTruthy();
    expect(screen.getByText("Queue clear")).toBeTruthy(); // a real zero
  });

  it("shows actionable core while monthly history and batched cover details are still pending", async () => {
    await render(<HomeRedesign />);
    const core = mockPending.filter((p) => p.path === "/api/submissions/my" || p.path === "/api/cover/submissions");
    mockPending = mockPending.filter((p) => !core.includes(p));
    await act(async () => { core.forEach((p) => p.resolve(p.path === "/api/submissions/my"
      ? { submissions: [car("fast-car", 1, { top_cover_zar: 250000 })] } : { submissions: [] })); });
    expect(screen.getByText("1 car ready to sell")).toBeTruthy();
    expect(screen.getByTestId("home-row-fast-car")).toBeTruthy();
    expect(mockPending.some((p) => p.path.includes("/cover/mine"))).toBe(true);
    expect(mockPending.some((p) => p.path.startsWith("/api/cover/received-batch?"))).toBe(true);
    await act(async () => { mockPending.splice(0).forEach((p) => p.resolve(p.path.startsWith("/api/cover/received-batch?")
      ? batchReply(p.path) : { submissions: [], has_more: false })); });
    expect(screen.queryByText("Checking cover details…")).toBeNull();
  });

  it("the phone lists every open car of yours with the same filters, and says when the list was cut (#676)", async () => {
    await render(<HomeRedesign />);
    const now = Date.now();
    const at = (h: number) => new Date(now + h * H).toISOString();
    const batch = mockPending.splice(0);
    await act(async () => {
      batch.forEach((p) => p.resolve(p.path === "/api/submissions/my"
        ? { truncated: true, submissions: [
          { id: "ready", status: "priced", make_name: "Toyota", model_name: "Hilux", open_cover_count: 2, cover_count: 2, feed_until: at(200) },
          { id: "bare", status: "priced", make_name: "VW", model_name: "Polo", open_cover_count: 0, cover_count: 0, feed_until: at(10) },
          { id: "sold", status: "priced", make_name: "BMW", model_name: "X3", deal: { done: true }, feed_until: at(100) }] }
        : p.path === "/api/cover/submissions" ? { submissions: [{ id: "q1", make_name: "Ford", model_name: "Ranger", open_until: at(300) }] }
          : { submissions: [], has_more: false }));
    });
    const covers = mockPending.splice(0);
    await act(async () => { covers.forEach((p) => p.resolve(batchReply(p.path))); });
    expect(screen.getByTestId("home-row-bare")).toBeTruthy();   // no covers: listed (it wasn't before)
    expect(screen.getByTestId("home-row-ready")).toBeTruthy();
    expect(screen.getByTestId("home-row-q1")).toBeTruthy();
    expect(screen.queryByTestId("home-row-sold")).toBeNull();  // a deal done: History
    expect(screen.getByText(/Waiting for covers · None yet/)).toBeTruthy();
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
    await render(<HomeRedesign />);
    const batch = mockPending.splice(0);
    await act(async () => { batch.forEach((p) => p.reject(new Error("Server error"))); });
    expect(screen.getAllByText("Couldn't check").length).toBeGreaterThan(0);
    expect(screen.getByText("Couldn't load your Home (Server error).")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("home-counts-retry"));
    await answer(0, 3);
    expect(screen.queryByTestId("home-counts-error")).toBeNull();
    expect(screen.getByText("3 cars waiting")).toBeTruthy();
  });

  it("explains cover-agent access to everyone else and does not read the cover queue", async () => {
    mockUser = { id: "u2", role: "dealer" };
    await render(<HomeRedesign />);
    await answer(0, 0);
    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual(["/api/submissions/my"]);
    expect(screen.getByText(NO_AGENT)).toBeTruthy();
    expect(screen.getByTestId("home-cover")).toBeDisabled();
  });

  it("checks covers on at most 12 cars and says when some couldn't be checked (a failure too)", async () => {
    await render(<HomeRedesign />);
    const batch = mockPending.splice(0);
    await act(async () => {
      batch.forEach((p) => p.resolve(p.path === "/api/submissions/my"
        ? { submissions: Array.from({ length: 14 }, (_, i) => car(`s${i}`, 1)), truncated: false }
        : { submissions: [], has_more: false }));
    });
    const reads = mockPending.splice(0);
    expect(reads.length).toBe(1);
    expect(batchIds(reads[0].path)).toHaveLength(12); // 14 ready, at most 12 in one request
    await act(async () => { reads[0].resolve(batchReply(reads[0].path, 1)); }); // one read failed
    expect(screen.getByText("Covers on 3 of your cars couldn't be checked here. Open Submissions to see them.")).toBeTruthy();
  });

  it("counts the covers given from the full record, page by page back to this month", async () => {
    const start = sastMonthStart(sastMonth(new Date())).getTime(); // 00:00 SAST on the 1st (#672)
    const given = (id: string, at: number) => ({ id, my_cover: { price_zar: 1, created_at: iso(at) } });
    const pages: Record<string, unknown> = {
      "/api/cover/mine?all=1&page=0&limit=200": { submissions: [given("g1", Date.now())], has_more: true },
      "/api/cover/mine?all=1&page=1&limit=200": { submissions: [given("g2", start - H)], has_more: true },
    };
    const { givenThisMonth } = require("@/src/redesign/home/useHome");
    mockApiFetch.mockImplementation((path: string) => Promise.resolve(pages[path]));
    const r = await givenThisMonth(new AbortController().signal, new Date());
    expect(r.rows.map((x: any) => x.id)).toEqual(["g1", "g2"]); // stopped at the page that reached last month
    expect(r.cut).toBe(false);
    expect(mockApiFetch.mock.calls.map(([p]) => p)).toEqual(Object.keys(pages));
    mockApiFetch.mockImplementation((path: string) => new Promise((resolve, reject) => { mockPending.push({ path, resolve, reject }); }));
  });

  it("goes on past an empty page that says more follow, and counts each cover once", async () => {
    const start = sastMonthStart(sastMonth(new Date())).getTime(); // 00:00 SAST on the 1st (#672)
    const given = (id: string, cv: string, at: number) => ({ id, my_cover: { id: cv, price_zar: 1, created_at: iso(at) } });
    const pages: Record<string, unknown> = {
      "/api/cover/mine?all=1&page=0&limit=200": { submissions: [given("g1", "c1", Date.now())], has_more: true },
      "/api/cover/mine?all=1&page=1&limit=200": { submissions: [], has_more: true }, // covers on deleted cars left out
      "/api/cover/mine?all=1&page=2&limit=200": { submissions: [given("g1", "c1", Date.now()), given("g3", "c3", Date.now()), given("g4", "c4", start - H)], has_more: true },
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
    await render(<HomeRedesign />);
    await answer(0, 500, true);
    expect(screen.getByText("500+ cars waiting")).toBeTruthy();
  });

  it("names the acting dealership for a group manager, or the group when viewing all", async () => {
    mockUser = { id: "g1", role: "dealer", is_cover_agent: true, dealership: { name: "Metro Head Office" },
      dealer_group: { id: "G", name: "Metro Group", dealerships: [{ id: "D1", name: "Metro Sandton" }, { id: "D2", name: "Metro Pretoria" }] } };
    mockActing = "D2";
    const view = await render(<HomeRedesign />);
    expect(screen.getByText("Metro Pretoria")).toBeTruthy();
    mockActing = "all";
    await view.rerender(<HomeRedesign />);
    expect(screen.getByText("Metro Group · All dealerships")).toBeTruthy();
  });
});

it("monthly summaries distinguish exact totals, truncated legacy data, unknown counts and SAST rollover", () => {
  const at = Date.parse("2026-12-31T21:59:59Z");
  const data = { mine: [{ created_at: "2026-12-01" }], given: [{ my_cover: { created_at: "2026-12-01" } }],
    givenCut: false, mineCut: true, at, mineR: { submissions: [], truncated: true } };
  expect(homeMonth(data, new Date(at))).toEqual({ submitted: "1+", done: "0+", given: "1" });
  const exact = { ...data, givenCount: 0, mineR: { ...data.mineR,
    month_summary: { month: "2026-12", as_of: new Date(at).toISOString(), submitted: 1250, done: 0 } } };
  expect(homeMonth(exact, new Date(at))).toEqual({ submitted: "1250", done: "0", given: "0" });
  expect(homeMonth({ ...exact, givenCount: null }, new Date(at)).given).toBe("–");
  expect(homeMonth(exact, new Date(at + 1000))).toEqual({ submitted: "–", done: "–", given: "–" });
});
