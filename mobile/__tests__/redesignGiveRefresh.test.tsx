/** Give cover browse (#211, review #233): refresh on focus and foreground, per user and dealership, errors with Retry. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, render, renderHook, waitFor } from "@testing-library/react-native";
import { AppState, Platform } from "react-native";

import { CoverPicture, Pictures, useCoverPicture } from "@/src/redesign/give/CoverPicture";
import { sortGive } from "@/src/redesign/give/filters";
import { useGiveCover } from "@/src/redesign/give/useGiveCover";

type Reply = { resolve: (v: unknown) => void; reject: (e: unknown) => void; path: string };
let mockReplies: Reply[] = [];
const mockApiFetch = jest.fn((path: string, _init?: unknown) => new Promise((resolve, reject) => { mockReplies.push({ path, resolve, reject }); }));
let mockUser = { id: "u1" };
let mockActing: string | null = null;
let mockFocus: () => void = () => {};

let mockDesktop = false;
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesktop }));
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockApiFetch(path, init) }));
let mockWatch: (version: string | null) => void;
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: (fn: typeof mockWatch) => { mockWatch = fn; } }));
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
  mockDesktop = false;
  mockReplies = [];
  mockApiFetch.mockClear();
  mockUser = { id: "u1" };
  mockActing = null;
});

const baseline = "2026-12-01T10:00:00+00:00";
const windowPage = (ids: string[], extra: object = {}) => ({
  submissions: ids.map(id => ({ id })), total: 81, unfiltered_total: 81, fresh_total: 19, next_start: 40,
  last_visit_at: baseline, change_version: "aa.bb", provinces: ["Gauteng"], years: [2019, 2024],
  makes: [{ make: "Toyota", n: 40 }, { make: "VW", n: 41 }], ...extra,
});
async function openWindows() {
  const hook = await renderHook(() => useGiveCover());
  const batch = mockReplies.splice(0);
  await act(async () => {
    batch.forEach((reply, i) => reply.resolve(windowPage([["first", "given", "hidden"][i]], {
      saved_ids: ["first", "beyond", "gone"], personalised: i === 0, picks: { toyota: 2 },
    })));
  });
  return hook;
}

describe("whole-feed Give queries", () => {
  it("shows Waiting and paginates while another tab is slow, then retries just the failed tab", async () => {
    const { result } = await renderHook(() => useGiveCover());
    const [waiting, given, declined] = mockReplies.splice(0);
    await act(async () => waiting.resolve(windowPage(["first"])));
    expect(result.current.hasData).toBe(true);
    expect(result.current.counts).toEqual({ waiting: 81, given: "–", declined: "–" });
    await act(() => { void result.current.loadMore(); });
    const more = mockReplies.shift()!;
    await act(async () => given.resolve(windowPage(["given"])));
    await act(async () => declined.reject(Object.assign(new Error("Unavailable"), { status: 503 })));
    await act(async () => more.resolve(windowPage(["second"], { next_start: null })));
    expect(result.current.res.map(car => car.id)).toEqual(["first", "second"]);
    expect(result.current.error).toBeNull();
    await act(() => result.current.setTab("declined"));
    expect(result.current.hasData).toBe(false);
    expect(result.current.error).toBeTruthy();
    await act(() => result.current.retry());
    expect(mockReplies.map(reply => reply.path)).toEqual([declined.path]);
    await act(async () => mockReplies.shift()!.resolve(windowPage(["recovered"])));
    expect(result.current.error).toBeNull();
    expect(result.current.res.map(car => car.id)).toEqual(["recovered"]);
    expect(result.current.lastVisit).toBe(baseline);
  });

  it("uses Given's own baseline if Waiting is offline without another visit", async () => {
    const { result } = await renderHook(() => useGiveCover());
    const [waiting, given, declined] = mockReplies.splice(0);
    await act(async () => given.resolve(windowPage(["priced"])));
    await act(() => result.current.setTab("given"));
    expect(result.current.res.map(car => car.id)).toEqual(["priced"]);
    await act(async () => waiting.reject(new Error("Offline")));
    await act(async () => declined.resolve(windowPage([])));
    expect(result.current.hasData).toBe(true);
    expect(result.current.error).toBeNull();
    expect(mockReplies).toHaveLength(0);
    await act(() => result.current.setTab("waiting"));
    expect(result.current.error).toBeTruthy();
    await act(() => result.current.retry());
    expect(mockReplies.map(reply => reply.path)).toEqual([waiting.path.replace("&visit=1", "")]);
  });

  it("carries the unfinished Waiting visit through Retry on another tab", async () => {
    const { result } = await renderHook(() => useGiveCover());
    const [waiting, given, declined] = mockReplies.splice(0);
    await act(async () => given.resolve(windowPage(["given"])));
    await act(async () => declined.reject(new Error("Offline")));
    await act(() => result.current.setTab("declined"));
    await act(() => result.current.retry());
    expect(mockReplies.map(reply => reply.path)).toEqual([waiting.path, declined.path]);
    expect(waiting.path).toContain("visit=1");
    await act(async () => { mockReplies.splice(0).forEach(r => r.resolve(windowPage([]))); });
    await act(async () => waiting.resolve(windowPage(["stale"])));
    expect(result.current.waitingCars).toEqual([]);
  });

  it.each(["given", "waiting"] as const)("preserves all three lists and personal settings after a %s refresh failure", async tab => {
    const { result } = await openWindows();
    await act(() => result.current.setTab(tab));
    const initial = result.current;
    await act(() => mockWatch("aa.cc"));
    const [waiting, given, declined] = mockReplies.splice(0);
    await act(async () => {
      const lost = tab === "given" ? given : waiting;
      lost.reject(Object.assign(new Error("Offline"), { status: 503 }));
      (tab === "given" ? waiting : given).resolve(windowPage(["changed"]));
    });
    await act(async () => declined.resolve(windowPage(["changed"])));
    expect(result.current.error).toBe("Offline");
    expect(result.current.hasData).toBe(true);
    expect(result.current.res).toEqual(initial.res);
    expect(result.current.counts).toEqual(initial.counts);
    expect(result.current.picks).toEqual({ toyota: 2 });
    expect(result.current.lastVisit).toBe(baseline);
    expect(result.current.savedCars.has("first")).toBe(true);
    expect(result.current.savedN).toBe(initial.savedN);
    expect(result.current.listedCar("hidden")).toBeTruthy();
    await act(() => result.current.retry());
    expect(mockReplies).toHaveLength(3);
    await act(async () => { mockReplies.splice(0).forEach(r => r.resolve(windowPage(["back"]))); });
    expect(result.current.error).toBeNull();
    expect(result.current.res.map(c => c.id)).toEqual(["back"]);
  });

  it("drops all retained lists if a refusal follows a transient failure during refresh", async () => {
    const { result } = await openWindows();
    await act(() => result.current.reload());
    const [waiting, given, declined] = mockReplies.splice(0);
    await act(async () => given.reject(Object.assign(new Error("Offline"), { status: 503 })));
    await act(async () => waiting.resolve(windowPage(["other"])));
    await act(async () => declined.reject(Object.assign(new Error("No access"), { status: 403 })));
    expect(result.current.error).toBe("No access");
    expect(result.current.res).toEqual([]);
    expect(result.current.savedN).toBe(0);
    expect(result.current.hasData).toBe(false);
  });

  it("discards an early page on a late permission refusal", async () => {
    const { result } = await renderHook(() => useGiveCover());
    const [waiting, given, declined] = mockReplies.splice(0);
    await act(async () => waiting.resolve(windowPage(["first"])));
    await act(async () => given.reject(Object.assign(new Error("No access"), { status: 403 })));
    await act(async () => declined.resolve(windowPage(["hidden"])));
    expect(result.current.hasData).toBe(false);
    expect(result.current.res).toEqual([]);
    expect(result.current.error).toBe("No access");
  });

  it("starts an applied phone search immediately and never publishes a superseded result", async () => {
    jest.useFakeTimers();
    try {
      const { result } = await openWindows();
      await act(() => result.current.setAll({ ...result.current.f, q: "Toyota" }));
      await act(async () => { await jest.advanceTimersByTimeAsync(1); });
      expect(mockReplies).toHaveLength(1);
      const stale = mockReplies.shift()!;
      expect(decodeURIComponent(stale.path)).toContain('filters={"q":"Toyota"}');
      await act(() => result.current.setAll({ ...result.current.f, q: "VW" }));
      await act(async () => { await jest.advanceTimersByTimeAsync(1); });
      expect(mockReplies).toHaveLength(1);
      await act(async () => stale.resolve(windowPage(["wrong"])));
      expect(result.current.res).toEqual([]);
      await act(async () => mockReplies.shift()!.resolve(windowPage(["right"])));
      expect(result.current.res.map(c => c.id)).toEqual(["right"]);
    } finally { jest.useRealTimers(); }
  });

  it("debounces desktop typing only once across tab switches and sort changes", async () => {
    mockDesktop = true;
    jest.useFakeTimers();
    try {
      const { result } = await openWindows();
      await act(() => result.current.set({ q: "VW" }));
      await act(async () => { await jest.advanceTimersByTimeAsync(200); });
      await act(() => result.current.setTab("given"));
      await act(async () => { await jest.advanceTimersByTimeAsync(79); });
      expect(mockReplies).toHaveLength(0);
      await act(async () => { await jest.advanceTimersByTimeAsync(1); });
      expect(mockReplies).toHaveLength(1);
      expect(mockReplies[0].path).toContain("/api/cover/mine?");
      await act(async () => mockReplies.shift()!.resolve(windowPage(["given"])));
      await act(() => result.current.sortBy("trade"));
      await act(async () => { await jest.advanceTimersByTimeAsync(1); });
      expect(mockReplies).toHaveLength(1);
      expect(mockReplies[0].path).toContain("sort_key=trade");
      expect(decodeURIComponent(mockReplies[0].path)).toContain('filters={"q":"VW"}');
    } finally { jest.useRealTimers(); }
  });

  it("debounces typing, cancels the previous query and sends the visit baseline without recording a visit", async () => {
    jest.useFakeTimers();
    try {
      const { result } = await openWindows();
      expect(result.current.counts.waiting).toBe(81);
      expect(result.current.freshTotal).toBe(19);
      expect(result.current.makes[1]).toEqual({ make: "VW", n: 41 });
      await act(() => result.current.set({ q: "M" }));
      await act(() => result.current.set({ q: "M3", newOnly: true, mil: [2], reports: "with" }));
      expect(result.current.res).toHaveLength(0);
      await act(async () => { await jest.advanceTimersByTimeAsync(200); });
      expect(mockReplies).toHaveLength(0);
      await act(async () => { await jest.advanceTimersByTimeAsync(100); });
      expect(mockReplies).toHaveLength(1);
      const stale = mockReplies.shift()!;
      const params = new URL("https://app.test" + stale.path).searchParams;
      expect(params.has("visit")).toBe(false);
      expect(params.get("since")).toBe(baseline);
      expect(params.get("month")).toMatch(/^\d{4}-\d{2}$/);
      expect(JSON.parse(params.get("filters")!)).toEqual({ q: "M3", newOnly: true, mil: [2], reports: "with" });
      const old = (mockApiFetch.mock.calls[3][1] as { signal: AbortSignal }).signal;
      await act(() => result.current.set({ q: "M4" }));
      expect(old.aborted).toBe(true);
      await act(async () => { await jest.advanceTimersByTimeAsync(300); });
      await act(async () => {
        mockReplies.shift()!.resolve(windowPage(["outside-first-page"], { total: 1, next_start: null }));
        stale.resolve(windowPage(["old"]));
      });
      expect(result.current.res.map(c => c.id)).toEqual(["outside-first-page"]);
      expect(result.current.total).toBe(1);
      expect(result.current.counts.waiting).toBe(81);
      expect(result.current.more).toBe(false);
    } finally { jest.useRealTimers(); }
  });

  it("preserves the server order across pages, including manual sorting and a return to For you", async () => {
    mockDesktop = true;
    const { result } = await openWindows();
    expect(mockApiFetch.mock.calls[0][0]).toContain("&sort_key=left&sort_dir=1&auto_sort=1");
    await act(() => result.current.sortBy("km"));
    await waitFor(() => expect(mockReplies).toHaveLength(1));
    const first = mockReplies.shift()!;
    expect(first.path).toContain("&sort_key=km&sort_dir=1");
    expect(first.path).not.toContain("auto_sort");
    await act(async () => first.resolve(windowPage(["z", "a"])));
    await act(() => { void result.current.loadMore(); void result.current.loadMore(); });
    expect(mockReplies.map(r => r.path)).toEqual([first.path + "&start=40"]);
    await act(async () => mockReplies.shift()!.resolve(windowPage(["a", "f"], { next_start: null })));
    expect(result.current.res.map(c => c.id)).toEqual(["z", "a", "f"]);
    await act(() => result.current.restoreOrder());
    expect(result.current.forYou).toBe(true);
    expect(result.current.res.map(c => c.id)).toEqual(["first"]);
  });

  it.each(["given", "declined", "saved"] as const)("filters all %s cars using just that tab's endpoint", async tab => {
    const { result } = await openWindows();
    await act(() => {
      result.current.set({ prov: "Gauteng" });
      if (tab === "saved") result.current.setSavedOnly(true);
      else result.current.setTab(tab);
    });
    await waitFor(() => expect(mockReplies).toHaveLength(1));
    const first = mockReplies.shift()!;
    expect(first.path).toContain(tab === "saved" ? "saved_only=1" : tab === "given" ? "/mine?" : "/declined-submissions?");
    if (tab !== "saved") expect(first.path).toContain("&sort_key=created&sort_dir=-1");
    expect(first.path).not.toContain("visit=1");
    expect(decodeURIComponent(first.path)).toContain('filters={"prov":"Gauteng"}');
    await act(async () => first.resolve(windowPage(["beyond"], {
      total: 1, next_start: null, saved_total: 2, unavailable_saved_ids: tab === "saved" ? ["gone"] : [],
    })));
    expect(result.current.res.map(c => c.id)).toEqual(["beyond"]);
    if (tab === "saved") {
      expect(result.current.savedN).toBe(2);
      expect(result.current.unavailable).toEqual(["gone"]);
    }
  });

  it("never joins two snapshots when the list changes during pagination", async () => {
    const { result } = await openWindows();
    await act(() => { void result.current.loadMore(); });
    await act(async () => mockReplies.shift()!.resolve(windowPage(["changed"], { change_version: "aa.cc" })));
    expect(result.current.res.map(c => c.id)).toEqual(["first"]);
    expect(mockReplies).toHaveLength(3);
    expect(mockReplies[0].path).not.toContain("visit=1");
  });

  /** Another page opened, the dealer at its last car, then another dealer's change brings new first pages. */
  async function openPages() {
    const hook = await openWindows();
    await act(() => { void hook.result.current.loadMore(); });
    await act(async () => mockReplies.shift()!.resolve(windowPage(["car41"], { next_start: 80 })));
    expect(hook.result.current.res.map(c => c.id)).toEqual(["first", "car41"]);
    await act(() => hook.result.current.reading("car41"));
    return hook;
  }
  async function liveUpdate(version: string, extra: object = {}) {
    await act(async () => mockWatch(version));
    expect(mockReplies).toHaveLength(3);
    await act(async () => mockReplies.splice(0).forEach((reply, i) => reply.resolve(windowPage([["new", "given", "hidden"][i]],
      { personalised: i === 0, picks: { toyota: 2 }, change_version: version, ...extra }))));
  }

  it("keeps the pages already opened through a live update, then shows the refreshed ones at once (#1499)", async () => {
    const { result } = await openPages();
    await liveUpdate("cc.dd", { total: 82 });
    // The car being read stays in the list while its page is read again.
    expect(result.current.res.map(c => c.id)).toEqual(["first", "car41"]);
    expect(result.current.listedCar("car41")).toBeTruthy();
    expect(result.current.error).toBeNull();
    await waitFor(() => expect(mockReplies).toHaveLength(1));
    expect(mockReplies[0].path).toContain("&start=40");
    // One car more in the list pushed the last one to the next page: that car is asked for by its id.
    await act(async () => mockReplies.shift()!.resolve(windowPage(["first"], { change_version: "cc.dd", total: 82, next_start: 80 })));
    await waitFor(() => expect(mockReplies).toHaveLength(1));
    expect(mockReplies[0].path).toContain("&car=car41");
    expect(result.current.res.map(c => c.id)).toEqual(["first", "car41"]);
    await act(async () => mockReplies.shift()!.resolve(windowPage(["car41"], { change_version: "cc.dd", total: 1, next_start: null })));
    expect(result.current.res.map(c => c.id)).toEqual(["new", "first", "car41"]);
    expect(result.current.total).toBe(82);
    expect(mockReplies).toHaveLength(0);
  });

  it("keeps those pages and offers Retry when they can't be read again, and drops them on a refusal", async () => {
    const { result } = await openPages();
    await liveUpdate("cc.dd");
    await waitFor(() => expect(mockReplies).toHaveLength(1));
    await act(async () => mockReplies.shift()!.reject(new Error("offline")));
    expect(result.current.res.map(c => c.id)).toEqual(["first", "car41"]);
    expect(result.current.error).toBeTruthy();
    await act(() => { result.current.retry(); });
    await act(async () => mockReplies.splice(0).forEach((reply, i) =>
      reply.resolve(windowPage([["new", "given", "hidden"][i]], { personalised: i === 0, picks: { toyota: 2 }, change_version: "cc.dd" }))));
    expect(result.current.error).toBeNull();
    await waitFor(() => expect(mockReplies).toHaveLength(1));
    await act(async () => mockReplies.shift()!.reject(Object.assign(new Error("no access"), { status: 403 })));
    expect(result.current.listedCar("car41")).toBeUndefined();
  });

  it("says a car has left the lists only when every list was read to its end", async () => {
    const { result } = await openPages();
    expect(result.current.leftLists("car42")).toBe(false);
    await liveUpdate("cc.dd", { total: 1, next_start: null });
    expect(result.current.leftLists("car41")).toBe(true);
    expect(result.current.leftLists("given")).toBe(false);
  });

  describe("the car being read (#1520 review)", () => {
    const names = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `car${from + i}`);
    /** A list of real 40-car pages, as the server cuts it. */
    const cut = (list: string[], start: number, version: string) => windowPage(list.slice(start, start + 40), {
      total: list.length, unfiltered_total: list.length, change_version: version, personalised: false, picks: {},
      next_start: start + 40 < list.length ? start + 40 : null,
    });
    const answerNext = async (body: object) => {
      await waitFor(() => expect(mockReplies).toHaveLength(1));
      const { path, resolve } = mockReplies.shift()!;
      await act(async () => resolve(body));
      return path;
    };
    const firstPages = async (list: string[], version: string) => {
      expect(mockReplies).toHaveLength(3);
      await act(async () => mockReplies.splice(0).forEach((reply, i) => reply.resolve(i ? windowPage([], { total: 0, unfiltered_total: 0,
        next_start: null, change_version: version }) : cut(list, 0, version))));
    };
    /** 80 of 81 cars read, the dealer at car 80. */
    async function atCar80() {
      const hook = await renderHook(() => useGiveCover());
      await firstPages(names(1, 81), "aa.bb");
      await act(() => { void hook.result.current.loadMore(); });
      await answerNext(cut(names(1, 81), 40, "aa.bb"));
      expect(hook.result.current.res.map(c => c.id)).toEqual(names(1, 80));
      await act(() => hook.result.current.reading("car80"));
      return hook;
    }
    const refreshed = ["new", ...names(1, 80)]; // one car in at the front, car 81 out: still 81

    it("stays when one car came in and another left, and is asked for once", async () => {
      const { result } = await atCar80();
      await act(async () => mockWatch("cc.dd"));
      await firstPages(refreshed, "cc.dd");
      expect(await answerNext(cut(refreshed, 40, "cc.dd"))).toContain("&start=40");
      expect(result.current.res.map(c => c.id)).toEqual(names(1, 80)); // nothing moves while it is looked up
      const path = await answerNext(windowPage(["car80"], { change_version: "cc.dd", total: 1, next_start: null }));
      expect(path).toContain("window=1&");
      expect(path).toContain("&car=car80");
      expect(path).not.toContain("&start=");
      expect(result.current.res.map(c => c.id)).toEqual(["new", ...names(1, 80)]);
      expect(mockReplies).toHaveLength(0);

      // It counts for no page of its own: the next update reads as far as before, and the next page is the third.
      await act(async () => mockWatch("ee.ff"));
      await firstPages(refreshed, "ee.ff");
      await answerNext(cut(refreshed, 40, "ee.ff"));
      await answerNext(windowPage(["car80"], { change_version: "ee.ff", total: 1, next_start: null }));
      expect(result.current.res).toHaveLength(81);
      let next: { id: string } | undefined;
      await act(() => { void (result.current.loadMore() as Promise<any>).then(car => { next = car; }); });
      expect(await answerNext(windowPage(["car80", "car82"], { change_version: "ee.ff", next_start: null }))).toContain("&start=80");
      expect(next?.id).toBe("car82");
      expect(result.current.res.map(c => c.id).slice(-2)).toEqual(["car80", "car82"]);
    });

    it("stays when only the order changed, on the first page too", async () => {
      const { result } = await renderHook(() => useGiveCover());
      await firstPages(names(1, 81), "aa.bb");
      await act(() => result.current.reading("car7"));
      const moved = names(1, 81).filter(id => id !== "car7").concat("car7");
      await act(async () => mockWatch("cc.dd"));
      await firstPages(moved, "cc.dd");
      expect(result.current.listedCar("car7")).toBeTruthy();
      expect(await answerNext(windowPage(["car7"], { change_version: "cc.dd", total: 1, next_start: null }))).toContain("&car=car7");
      expect(result.current.res.map(c => c.id)).toEqual([...moved.slice(0, 40), "car7"]);
      expect(mockReplies).toHaveLength(0);
      // Another car: its own place is in the first page, so nothing is asked.
      await act(() => result.current.reading("car9"));
      await act(async () => mockWatch("ee.ff"));
      await firstPages(moved, "ee.ff");
      expect(result.current.res.map(c => c.id)).toEqual(moved.slice(0, 40));
      expect(mockReplies).toHaveLength(0);
    });

    it("goes when it really left the list", async () => {
      const { result } = await atCar80();
      const without = ["new", ...names(1, 79), "car81"];
      await act(async () => mockWatch("cc.dd"));
      await firstPages(without, "cc.dd");
      await answerNext(cut(without, 40, "cc.dd"));
      expect(result.current.listedCar("car80")).toBeTruthy();
      await answerNext(windowPage([], { change_version: "cc.dd", total: 0, next_start: null }));
      expect(result.current.listedCar("car80")).toBeUndefined();
      expect(result.current.res.map(c => c.id)).toEqual(without.slice(0, 80));
      expect(mockReplies).toHaveLength(0);
    });

    it("stays as it was with an older server, which can't say", async () => {
      const { result } = await atCar80();
      await act(async () => mockWatch("cc.dd"));
      await firstPages(refreshed, "cc.dd");
      await answerNext(cut(refreshed, 40, "cc.dd"));
      await answerNext(cut(refreshed, 0, "cc.dd")); // `car` ignored: the list's first page
      expect(result.current.res.map(c => c.id)).toEqual(["new", ...names(1, 80)]);
    });

    it("stays when it can't be looked up, with Retry", async () => {
      const { result } = await atCar80();
      await act(async () => mockWatch("cc.dd"));
      await firstPages(refreshed, "cc.dd");
      await answerNext(cut(refreshed, 40, "cc.dd"));
      await waitFor(() => expect(mockReplies).toHaveLength(1));
      await act(async () => mockReplies.shift()!.reject(new Error("offline")));
      expect(result.current.res.map(c => c.id)).toEqual(names(1, 80));
      expect(result.current.error).toBeTruthy();
    });

    it("starts over once per check on a list that keeps changing, with the cars still on screen", async () => {
      jest.useFakeTimers();
      try {
        const { result } = await atCar80();
        await act(async () => mockWatch("cc.01"));
        for (const [i, version] of ["cc.01", "cc.02", "cc.03"].entries()) {
          await firstPages(refreshed, version);
          await act(async () => { await jest.advanceTimersByTimeAsync(1); });
          await answerNext(cut(refreshed, 40, `cc.0${i + 2}`)); // changed again before its second page
          expect(result.current.res.map(c => c.id)).toEqual(names(1, 80));
          expect(result.current.error).toBeNull();
          if (i) { // the first start again is at once, the later ones wait for their turn
            await act(async () => { await jest.advanceTimersByTimeAsync(4000); });
            expect(mockReplies).toHaveLength(0);
            await act(() => { void result.current.loadMore(); }); // nor does Next join the two lists meanwhile
            expect(mockReplies).toHaveLength(0);
          }
          await act(async () => { await jest.advanceTimersByTimeAsync(i ? 1000 : 1); });
          expect(mockReplies).toHaveLength(3);
        }
      } finally { jest.useRealTimers(); }
    });
  });

  it("starts a new filter from its first page after a live update", async () => {
    const { result } = await openPages();
    await liveUpdate("cc.dd");
    await act(() => result.current.setAll({ ...result.current.f, prov: "Gauteng" }));
    expect(result.current.res).toEqual([]);
    await waitFor(() => expect(mockReplies.some(r => r.path.includes("filters="))).toBe(true));
    const filtered = mockReplies.splice(0).filter(r => r.path.includes("filters="));
    expect(filtered).toHaveLength(1);
    await act(async () => filtered[0].resolve(windowPage(["match"], { change_version: "cc.dd", total: 1, next_start: null })));
    expect(result.current.res.map(c => c.id)).toEqual(["match"]);
  });
});

describe("Give cover refresh", () => {
  it("limits badges to filtered Waiting results and clears them outside Waiting", async () => {
    const { result } = await renderHook(() => useGiveCover());
    const submissions = Array.from({ length: 20 }, (_, i) => ({
      id: String(i), make_name: "Ford", body_type: i < 6 ? "SUV" : "Bakkie",
    }));
    await answer("matches", { picks: { ford: 2, suv: 1, bakkie: 1 }, submissions });
    const initial = result.current.recommendations;
    expect(initial?.size).toBe(3);
    await act(() => result.current.sortBy("km"));
    expect(result.current.recommendations).toEqual(initial);
    await act(() => result.current.set({ body: "SUV" }));
    expect(result.current.res).toHaveLength(6);
    expect(result.current.recommendations?.size).toBe(0);
    await act(() => result.current.clear());
    expect(result.current.recommendations?.size).toBe(3);
    await act(() => result.current.setSavedOnly(true));
    expect(result.current.recommendations).toBeNull();
    await act(() => { result.current.setSavedOnly(false); result.current.setTab("given"); });
    expect(result.current.recommendations).toBeNull();
  });

  it("ranks Waiting on both layouts, keeps manual sorting and leaves other lists alone", async () => {
    const { result } = await renderHook(() => useGiveCover());
    await answer("first", { picks: { ford: 2 }, learning: true, submissions: [
      { id: "other", preference_bonus: 20 }, { id: "match", make_name: "Ford" },
    ] });
    expect(result.current.res.map(c => c.id)).toEqual(["match", "other"]);
    expect(result.current.forYou).toBe(true);
    await act(() => result.current.sortBy("km"));
    expect(result.current.forYou).toBe(false);
    await act(() => result.current.restoreOrder());
    expect(result.current.forYou).toBe(true);
    await act(() => result.current.setTab("given"));
    expect(result.current.forYou).toBe(false);
    expect(result.current.res[0].id).toBe("first-g");
  });

  it("keeps another-price cars above ordinary favourites in For you order", async () => {
    const { result } = await renderHook(() => useGiveCover());
    await answer("first", { picks: { ford: 2, toyota: -1 }, learning: true, submissions: [
      { id: "favourite", make_name: "Ford", preference_bonus: 40 },
      { id: "declined", make_name: "Toyota", my_cover: { price_zar: 10000, status: "declined" } },
      { id: "cancelled", make_name: "BMW", needs_new_cover: true, my_cover: null },
      { id: "ordinary-pass", make_name: "Toyota" },
    ] });
    expect(result.current.res.map(c => c.id)).toEqual(["cancelled", "declined", "favourite", "ordinary-pass"]);
    expect(result.current.forYou).toBe(true);
  });

  it("skips only a matching three-list poll, still records visits and catches a mid-load write", async () => {
    await renderHook(() => useGiveCover());
    const settle = async (versions: (string | null)[]) => {
      const batch = mockReplies.splice(0);
      expect(batch).toHaveLength(3);
      await act(async () => { batch.forEach((r, i) => r.resolve({ ...lists("x")[i], change_version: versions[i] })); });
    };
    await act(async () => mockWatch("e1.aa"));
    await settle(["e1.aa", "e1.aa", "e1.aa"]);
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    await act(() => mockFocus());
    expect(mockReplies[0].path).toBe("/api/cover/submissions?worklist=1&personal=1&visit=1&window=40");
    await act(async () => mockWatch("e1.bb"));
    await settle(["e1.bb", "e1.aa", "e1.bb"]);
    expect(mockReplies[0].path).toBe("/api/cover/submissions?worklist=1&personal=1&window=40");
    await settle(["e1.bb", "e1.bb", null]);
    await act(async () => mockWatch("e1.bb"));
    await settle(["e1.bb", "e1.bb", "e1.bb"]);
    await act(async () => mockWatch("e1.cc"));
    await settle(["e1.cc", "e1.cc", "e1.cc"]);
  });

  it.each(["desktop", "installed app"])("combines saved waiting and given cars on %s, then drops them on dealership switch", async mode => {
    mockDesktop = mode === "desktop";
    const { result, rerender } = await renderHook(() => useGiveCover());
    await answer("first", { saved_ids: ["first-w", "first-g"] });
    expect(result.current.savedN).toBe(2);
    await act(() => result.current.setSavedOnly(true));
    expect(result.current.res.map(car => car.id).sort()).toEqual(["first-g", "first-w"]);
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    mockActing = "new-dealership";
    await rerender({});
    expect(result.current.res).toEqual([]);
    expect(result.current.savedN).toBe(0);
    await answer("second");
    expect(result.current.res).toEqual([]);
  });

  it("combines saved vehicles in the phone browser without additional list reads", async () => {
    const original = Platform.OS;
    Platform.OS = "web";
    try {
      const { result } = await renderHook(() => useGiveCover());
      await answer("first", { saved_ids: ["first-w", "first-g"] });
      await act(() => result.current.setSavedOnly(true));
      expect(result.current.res.map(car => car.id).sort()).toEqual(["first-g", "first-w"]);
      expect(mockApiFetch).toHaveBeenCalledTimes(3);
    } finally { Platform.OS = original; }
  });
  it("loads on focus as a visit, and again on every return to the tab", async () => {
    const { result } = await renderHook(() => useGiveCover());
    expect(result.current.loading).toBe(true);
    expect(mockApiFetch.mock.calls[0][0]).toBe("/api/cover/submissions?worklist=1&personal=1&visit=1&window=40");
    await answer("first");
    expect(result.current.res.map((c: { id: string }) => c.id)).toEqual(["first-w"]);
    expect(result.current.lastVisit).toBe("2026-12-01T10:00:00+00:00");

    await act(() => mockFocus()); // the dealer comes back to the mounted tab
    expect(mockApiFetch.mock.calls[3][0]).toBe("/api/cover/submissions?worklist=1&personal=1&visit=1&window=40");
    await answer("second");
    expect(result.current.res.map((c: { id: string }) => c.id)).toEqual(["second-w"]);
  });

  it("asks which cars were viewed on a visit and on a refresh, and orders Your status by it (#902 review)", async () => {
    const { result } = await renderHook(() => useGiveCover());
    // The desktop table's own order (GiveDesktop).
    const shown = () => sortGive(result.current.res, result.current.sort, car => car.id).map(car => [car.id, car.viewed_before]);
    const queue = (viewed: string[]) => ({ submissions: ["a", "b"].map(id => ({ id, viewed_before: viewed.includes(id) })) });
    await answer("x", queue([]));
    await act(() => result.current.sortBy("status"));
    expect(shown()).toEqual([["a", false], ["b", false]]);
    await act(() => result.current.reload()); // b was opened without a cover, then Refresh
    expect(mockReplies[0].path).toBe("/api/cover/submissions?worklist=1&personal=1&window=40");
    await answer("x", queue(["b"]));
    expect(shown()).toEqual([["b", true], ["a", false]]);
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
    expect(mockApiFetch.mock.calls[3][0]).toBe("/api/cover/submissions?worklist=1&personal=1&window=40"); // Retry is not a new visit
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

  it("hands a lazy thumbnail only to its mounted row, even when the new row has the same ID", async () => {
    const pictures = new Pictures();
    const row = { id: "car", thumbnail_pending: true };
    const replacement = { ...row };
    const image = "data:image/jpeg;base64,example";
    const view = (car: typeof row) => <CoverPicture car={car} pictures={pictures}>{() => null}</CoverPicture>;
    const page = await render(view(row));
    await waitFor(() => expect(mockReplies).toHaveLength(1));
    await act(async () => mockReplies.shift()!.resolve({ submissions: [{ id: row.id, thumbnail: image }] }));
    expect(pictures.get(row)).toBe(image);
    expect(pictures.get(replacement)).toBeUndefined(); // nothing says it is still the same photo
    await page.rerender(view(replacement));
    await waitFor(() => expect(mockReplies).toHaveLength(1)); // so it is read again
    await page.unmount();
  });

  it("requests only mounted thumbnails, batches duplicate IDs and keeps unauthorised IDs blank", async () => {
    const first = { id: "one", thumbnail_pending: true };
    const second = { id: "two", thumbnail_pending: true };
    const image = "data:image/jpeg;base64,example";
    const { result, unmount } = await renderHook(() => [
      useCoverPicture(first), useCoverPicture(second), useCoverPicture(first), useCoverPicture({ id: "legacy", thumbnail: image }),
    ]);
    await waitFor(() => expect(mockReplies).toHaveLength(1));
    expect(mockReplies[0].path).toBe("/api/cover/thumbnails?ids=one&ids=two");
    await act(async () => {
      mockReplies.shift()!.resolve({ submissions: [{ id: "one", thumbnail: image }] });
    });
    expect(result.current).toEqual([image, null, image, image]);
    await unmount();
  });

  it("continues after a filtered-out page without recording a visit, duplicating rows or loading other tabs", async () => {
    const { result } = await renderHook(() => useGiveCover());
    await answer("one", { submissions: [{ id: "old", body_type: "Sedan" }], next_start: 40, truncated: true, limit: 40 });
    await act(() => result.current.set({ body: "SUV" }));
    expect(result.current.res).toEqual([]);
    expect(result.current.more).toBe(true);
    await act(() => { void result.current.loadMore(); void result.current.loadMore(); });
    expect(mockReplies).toHaveLength(1);
    expect(mockReplies[0].path).toBe("/api/cover/submissions?worklist=1&personal=1&window=40&start=40");
    await act(async () => {
      mockReplies.shift()!.resolve({ submissions: [{ id: "old", body_type: "Sedan" }, { id: "found", body_type: "SUV" }],
        next_start: null, has_more: false });
    });
    expect(result.current.res.map(row => row.id)).toEqual(["found"]);
    expect(result.current.more).toBe(false);
    expect(result.current.counts.waiting).toBe(2);
  });

  it("loads Saved on demand and ignores a late continuation from another dealership", async () => {
    const { result, rerender } = await renderHook(() => useGiveCover());
    await answer("one", { saved_ids: ["outside"], next_start: 40 });
    expect(mockReplies).toHaveLength(0);
    await act(async () => { result.current.setSavedOnly(true); });
    expect(mockReplies).toHaveLength(1);
    const saved = mockReplies.shift()!;
    expect(saved.path).toBe("/api/cover/submissions?worklist=1&saved_only=1&window=40");
    expect(result.current.fetching).toBe(true);
    mockActing = "another-dealer";
    await rerender({});
    await answer("two");
    await act(async () => { saved.resolve({ submissions: [{ id: "outside" }] }); });
    expect(result.current.fetching).toBe(false);
    expect(result.current.listedCar("outside")).toBeUndefined();
    expect(result.current.listedCar("two-w")).toBeDefined();
  });

  it("says when the server cut a list at its limit", async () => {
    const { result } = await renderHook(() => useGiveCover());
    await answer("big", { truncated: true, limit: 500 });
    expect(result.current.cut).toBe(500);
    await act(() => result.current.setTab("given"));
    await waitFor(() => expect(result.current.cut).toBeNull());
  });
});
