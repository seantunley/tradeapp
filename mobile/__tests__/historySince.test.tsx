/** #556: History reads only the cars from the chosen timeframe's first month on; a wider timeframe reads again, a
 * narrower one doesn't, and every month since the first car stays choosable. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { sastMonth, sastMonthStart } from "@/src/utils/sast";

const NOW = new Date();
const thisMonth = sastMonthStart(sastMonth(NOW)); // the request's bound: 00:00 SAST on the 1st (#672)
const recent = { id: "new", status: "priced", make_name: "VW", model_name: "Polo", created_at: NOW.toISOString() };
const old = { id: "old", status: "priced", make_name: "VW", model_name: "Golf", created_at: "2024-03-05T10:00:00+00:00" };

const mockApiFetch = jest.fn(async (path: string, _init?: unknown) => {
  if (path === "/api/changes") return { version: "e1.aa" };
  if (path.startsWith("/api/history?since=")) return { submissions: [recent], oldest: old.created_at };
  if (path === "/api/history") return { submissions: [recent, old] };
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
  it("this month first with one baseline reconciliation; all time reads everything once; going back reads nothing", async () => {
    const { result } = await renderHook(() => useHistory());
    await act(async () => {});
    const monthPath = `/api/history?since=${encodeURIComponent(thisMonth.toISOString())}`;
    expect(historyCalls()).toEqual([monthPath, monthPath]); // primary result, then one conservative baseline reconciliation
    expect(result.current.shown.map((r: any) => r.raw.id)).toEqual(["new"]);

    await act(async () => { result.current.setTf("all"); });
    await act(async () => {});
    expect(historyCalls().slice(2)).toEqual(["/api/history"]);
    expect(result.current.shown.map((r: any) => r.raw.id)).toEqual(["new", "old"]);

    await act(async () => { result.current.setTf("this"); });
    await act(async () => { result.current.setTf("year"); });
    await act(async () => {});
    expect(historyCalls()).toHaveLength(3); // everything is loaded already
    expect(result.current.loading).toBe(false);
  });
});
