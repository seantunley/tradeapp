/** Dealer history filters a full SAST period before selecting the page. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { sastMonth, sastMonthStart } from "@/src/utils/sast";

const NOW = new Date();
const thisMonth = sastMonthStart(sastMonth(NOW)); // the request's bound: 00:00 SAST on the 1st (#672)
const recent = { id: "new", status: "priced", make_name: "VW", model_name: "Polo", created_at: NOW.toISOString() };
const old = { id: "old", status: "priced", make_name: "VW", model_name: "Golf", created_at: "2024-03-05T10:00:00+00:00" };

const mockApiFetch = jest.fn(async (path: string, _init?: unknown): Promise<any> => {
  if (path === "/api/changes") return { version: "e1.aa" };
  if (path === "/api/vehicle-page") return { submissions: [recent], total: 1, limit: 40, facets: { all: 1, progress: 1, done: 0, nodeal: 0, check: 0 } };
  throw new Error(`unexpected ${path}`);
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
const mockWrite = jest.fn(async (_path: string, _text: string) => {});
const mockShare = jest.fn(async () => {});
const mockError = jest.fn();
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: (...args: unknown[]) => mockError(...args) } }));
jest.mock("expo-file-system/legacy", () => ({ cacheDirectory: "/cache/", writeAsStringAsync: mockWrite, deleteAsync: async () => {} }));
jest.mock("expo-sharing", () => ({ shareAsync: mockShare }));
jest.mock("expo-router", () => {
  const R = require("react");
  return { useRouter: () => ({}), useLocalSearchParams: () => ({}), useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, [fn]) };
});

const { useHistory } = require("@/src/redesign/history/useHistory");
const historyCalls = () => mockApiFetch.mock.calls.map(([, opts]) => JSON.parse((opts as RequestInit).body as string));

beforeEach(() => { jest.clearAllMocks(); });

describe("History reads by timeframe", () => {
  it("keeps full status counts through paging and requests a new filtered window", async () => {
    const { result } = await renderHook(() => useHistory());
    await act(async () => {});
    const facets = { all: 41, progress: 40, done: 1, nodeal: 0, check: 0 };
    const done = { ...old, deal: { done: true } };
    mockApiFetch.mockResolvedValueOnce({ submissions: [recent], facets, next_offset: 40, total: 41 });
    await act(async () => { result.current.setTf("all"); });
    expect(result.current.counts["Deal done"]).toBe(1);
    expect(result.current.exportCount).toBe(41);
    expect(result.current.shown).toHaveLength(1);
    mockApiFetch.mockResolvedValueOnce({ submissions: [done], facets, next_offset: null, total: 41 });
    await act(async () => { await result.current.more(); });
    expect(result.current.shown).toHaveLength(1);
    expect(result.current.shown[0].raw.id).toBe("old");
    expect(historyCalls().at(-1)).toMatchObject({ history: true, outcome: "all", offset: 40 });
    mockApiFetch.mockResolvedValueOnce({ submissions: [done], facets, total: 1, next_offset: null });
    await act(async () => { result.current.setChip("Deal done"); });
    expect(historyCalls().at(-1)).toMatchObject({ history: true, outcome: "done", offset: 0 });
    expect(result.current.exportCount).toBe(1);
    expect(result.current.counts.All).toBe(41);
    expect(result.current.shown[0].raw.id).toBe("old");
  });

  it("uses both inclusive and exclusive boundaries, resetting on a sort or filter change", async () => {
    const { result } = await renderHook(() => useHistory());
    await act(async () => {});
    expect(historyCalls()[0]).toMatchObject({ start: thisMonth.toISOString(),
      end: sastMonthStart(sastMonth(NOW) + 1).toISOString(), offset: 0 });
    await act(async () => { result.current.setTf("all"); });
    expect(historyCalls().at(-1)).not.toHaveProperty("start");
    await act(async () => { result.current.setSort({ key: "ref", dir: 1 }); });
    expect(historyCalls().at(-1)).toMatchObject({ sort: "ref", direction: 1, offset: 0 });
    await act(async () => { result.current.setTf("last"); });
    expect(historyCalls().at(-1)).toMatchObject({ start: sastMonthStart(sastMonth(NOW) - 1).toISOString(), end: thisMonth.toISOString() });
    expect(mockApiFetch.mock.calls.every(([path]) => path === "/api/vehicle-page")).toBe(true);
  });
});

it("exports every matching page once, and never shares a shifted export", async () => {
  const page = { submissions: [recent], total: 2, change_version: "v1", next_offset: 1, limit: 1 };
  mockApiFetch.mockResolvedValueOnce(page);
  const { result } = await renderHook(() => useHistory());
  await act(async () => {});
  mockApiFetch.mockResolvedValueOnce(page).mockResolvedValueOnce({ ...page, submissions: [old], next_offset: null });
  await act(async () => { await result.current.exportCsv(); });
  expect(historyCalls().slice(1)).toMatchObject([{ export: true, offset: 0 }, { export: true, offset: 1 }]);
  expect(mockShare).toHaveBeenCalledTimes(1);
  expect(mockWrite.mock.calls[0][1].split("\n")).toHaveLength(3);
  mockApiFetch.mockResolvedValueOnce(page).mockResolvedValueOnce({ ...page, change_version: "v2", next_offset: null });
  await act(async () => { await result.current.exportCsv(); });
  expect(mockError).toHaveBeenCalledTimes(1);
  expect(mockShare).toHaveBeenCalledTimes(1);
});
