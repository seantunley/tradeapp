/** #556: History reads only the cars from the chosen timeframe's first month on; a wider timeframe reads again, a
 * narrower one doesn't, and every month since the first car stays choosable. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { sastMonth, sastMonthStart } from "@/src/utils/sast";

const NOW = new Date();
const thisMonth = sastMonthStart(sastMonth(NOW)); // the request's bound: 00:00 SAST on the 1st (#672)
const recent = { id: "new", status: "priced", make_name: "VW", model_name: "Polo", created_at: NOW.toISOString() };
const old = { id: "old", status: "priced", make_name: "VW", model_name: "Golf", created_at: "2024-03-05T10:00:00+00:00" };

const mockApiFetch = jest.fn(async (path: string, _init?: unknown): Promise<any> => {
  if (path === "/api/changes") return { version: "e1.aa" };
  if (path.startsWith("/api/history?since=")) return { submissions: [recent], oldest: old.created_at };
  if (path === "/api/history?worklist=1&outcome=all") return { submissions: [recent, old] };
  throw new Error(`unexpected ${path}`);
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));
jest.mock("expo-router", () => {
  const R = require("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, [fn]) };
});

const { useHistory } = require("@/src/redesign/history/useHistory");
const historyCalls = () => mockApiFetch.mock.calls.map(([p]) => p).filter((p) => p.startsWith("/api/history"));

beforeEach(() => { mockApiFetch.mockClear(); });

describe("History reads by timeframe", () => {
  it("keeps full status counts through paging and requests a new filtered window", async () => {
    const { result } = await renderHook(() => useHistory());
    await act(async () => {});
    const facets = { all: 41, progress: 40, done: 1, nodeal: 0, check: 0 };
    const done = { ...old, deal: { done: true } };
    mockApiFetch.mockResolvedValueOnce({ submissions: [recent], facets, next_offset: 40, total: 41 });
    await act(async () => { result.current.setTf("all"); });
    expect(result.current.counts["Deal Done"]).toBe(1);
    expect(result.current.exportCount).toBe(41);
    expect(result.current.shown).toHaveLength(1);
    mockApiFetch.mockResolvedValueOnce({ submissions: [done], facets, next_offset: null, total: 41 });
    await act(async () => { await result.current.more(); });
    expect(result.current.shown).toHaveLength(2);
    expect(historyCalls().at(-1)).toBe("/api/history?worklist=1&outcome=all&offset=40");
    mockApiFetch.mockResolvedValueOnce({ submissions: [done], facets, total: 1, next_offset: null });
    await act(async () => { result.current.setChip("Deal Done"); });
    expect(historyCalls().at(-1)).toBe("/api/history?worklist=1&outcome=done");
    expect(result.current.exportCount).toBe(1);
    expect(result.current.counts.All).toBe(41);
    expect(result.current.shown[0].raw.id).toBe("old");
  });

  it("this month first; an older server returns everything once for all time; going back reads nothing", async () => {
    const { result } = await renderHook(() => useHistory());
    await act(async () => {});
    expect(historyCalls()).toEqual([`/api/history?since=${encodeURIComponent(thisMonth.toISOString())}`]);
    expect(result.current.shown.map((r: any) => r.raw.id)).toEqual(["new"]);

    await act(async () => { result.current.setTf("all"); });
    await act(async () => {});
    expect(historyCalls().slice(1)).toEqual(["/api/history?worklist=1&outcome=all"]);
    expect(result.current.shown.map((r: any) => r.raw.id)).toEqual(["new", "old"]);

    await act(async () => { result.current.setTf("this"); });
    await act(async () => { result.current.setTf("year"); });
    await act(async () => {});
    expect(historyCalls()).toHaveLength(2); // everything is loaded already
    expect(mockApiFetch).toHaveBeenCalledTimes(2); // neither read waited for /changes
    expect(result.current.loading).toBe(false);
  });
});
