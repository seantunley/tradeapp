/** #687/#688: cars saved for later in Give cover. The saved ids arrive with the cars in the scoped load; writes go one at a
 *  time per car in press order; only the newest press settles a car; a load in flight when a write answered can't undo
 *  it, and a load that started after can; nothing is ever sent as, or shown to, another user or dealership. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { useGiveCover } from "@/src/redesign/give/useGiveCover";

type Reply = { resolve: (v: unknown) => void; reject: (e: unknown) => void; path: string; method: string };
let mockReplies: Reply[] = [];
const mockApiFetch = jest.fn((path: string, init?: { method?: string }) => new Promise((resolve, reject) => {
  mockReplies.push({ resolve, reject, path, method: init?.method ?? "GET" });
}));
let mockUser = { id: "u1" };
let mockActing: string | null = null;
let clock = 1_000;
const mockToast = { success: jest.fn(), error: jest.fn() };

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockApiFetch(path, init) }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/components/feedback/toast", () => ({
  toast: { success: (...a: unknown[]) => mockToast.success(...a), error: (...a: unknown[]) => mockToast.error(...a) }, // lazy: loaded before the const
}));
jest.mock("@/src/redesign/give/useSaved", () => ({ useSaved: () => ({}) })); // saved searches: their own tests
jest.mock("expo-router", () => {
  const React = require("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => { React.useEffect(fn, [fn]); } };
});

const lists = (saved: string[], extra: { waiting?: object[]; cut?: boolean } = {}) => [
  { submissions: extra.waiting ?? [{ id: "a" }, { id: "b" }, { id: "c" }], truncated: !!extra.cut, limit: 500, saved_ids: saved },
  { submissions: [{ id: "g" }] },
  { submissions: [] },
];
/** Answer the three list requests in flight (oldest first). */
async function answerLists(saved: string[], extra?: { waiting?: object[]; cut?: boolean }) {
  const batch = mockReplies.splice(0, 3);
  expect(batch.map((r) => r.method)).toEqual(["GET", "GET", "GET"]);
  const bodies = lists(saved, extra);
  await act(async () => { batch.forEach((r, i) => r.resolve(bodies[i])); });
}
const writes = () => mockReplies.filter((r) => r.method !== "GET");
async function settle(i: number, method: string, ok = true) {
  const at = mockReplies.findIndex((r) => r.method === method && mockReplies.indexOf(r) >= i);
  const [r] = mockReplies.splice(at, 1);
  await act(async () => { if (ok) r.resolve({ saved: method === "PUT" }); else r.reject(new Error("Server error")); });
}
async function load(saved: string[] = [], extra?: { waiting?: object[]; cut?: boolean }) {
  const hook = await renderHook(() => useGiveCover());
  await answerLists(saved, extra);
  return hook;
}

beforeEach(() => {
  mockReplies = [];
  mockApiFetch.mockClear();
  mockUser = { id: "u1" };
  mockActing = null;
  clock = 1_000;
  mockToast.success.mockClear();
  mockToast.error.mockClear();
  jest.spyOn(Date, "now").mockImplementation(() => clock);
});

describe("the Saved filter and the cars that are gone", () => {
  it("counts and filters the saved cars of the tab, and Clear puts it back", async () => {
    const { result } = await load(["b", "g"]);
    expect(result.current.savedN).toBe(1); // b is in Waiting; g is in Given
    expect(result.current.res.map((c: { id: string }) => c.id).sort()).toEqual(["a", "b", "c"]);
    await act(async () => result.current.setSavedOnly(true));
    expect(result.current.res.map((c: { id: string }) => c.id)).toEqual(["b"]);
    await act(async () => result.current.setTab("given"));
    expect(result.current.res.map((c: { id: string }) => c.id)).toEqual(["g"]); // saved cars found in their own tab
    await act(async () => result.current.clear());
    expect(result.current.savedOnly).toBe(false);
  });

  it("says saved cars that are in no list, offers Remove, and never says it when a list was cut", async () => {
    const { result } = await load(["b", "zz"]);
    expect(result.current.unavailable).toEqual(["zz"]);
    await act(async () => { void result.current.forgetUnavailable(); });
    expect(writes().map((w) => `${w.method} ${w.path}`)).toEqual(["DELETE /api/cover/saved-cars/zz"]);
    await settle(0, "DELETE");
    expect(mockReplies.filter((r) => r.method === "GET").length).toBe(3); // the lists are read again
    await answerLists(["b"]);
    expect(result.current.unavailable).toEqual([]);
    const cut = await load(["zz"], { cut: true });
    expect(cut.result.current.unavailable).toEqual([]); // it could just be beyond the list's limit
  });
});

describe("saving, one car at a time", () => {
  it("a press shows at once; a quick second press waits its turn and the last one wins", async () => {
    const { result } = await load([]);
    await act(async () => { void result.current.savedCars.toggle("a"); });
    expect(result.current.savedCars.has("a")).toBe(true);
    await act(async () => { void result.current.savedCars.toggle("a"); });
    expect(result.current.savedCars.has("a")).toBe(false); // the newest wish
    expect(writes().map((w) => w.method)).toEqual(["PUT"]); // the second is queued, not racing the first
    await settle(0, "PUT");
    expect(writes().map((w) => w.method)).toEqual(["DELETE"]); // sent in press order, after the first answered
    await settle(0, "DELETE");
    expect(result.current.savedCars.has("a")).toBe(false);
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("an older press failing never undoes a newer one; the newest failing returns to what was confirmed and says so", async () => {
    const { result } = await load(["b"]);
    await act(async () => { void result.current.savedCars.toggle("a"); void result.current.savedCars.toggle("a"); });
    await settle(0, "PUT", false); // the older press fails
    expect(mockToast.error).not.toHaveBeenCalled();
    await settle(0, "DELETE");
    expect(result.current.savedCars.has("a")).toBe(false);
    await act(async () => { void result.current.savedCars.toggle("b"); }); // b is saved: this removes it
    expect(result.current.savedCars.has("b")).toBe(false);
    await settle(0, "DELETE", false);
    expect(result.current.savedCars.has("b")).toBe(true); // back to confirmed
    expect(mockToast.error).toHaveBeenCalledTimes(1);
  });

  it("a load that started before the answer can't undo it; one that started after is the server's word", async () => {
    const { result } = await load([]);
    clock = 2_000;
    await act(async () => { void result.current.savedCars.toggle("a"); });
    clock = 3_000;
    await act(async () => { result.current.reload(); }); // a load starts while the save is still on its way
    clock = 4_000;
    await settle(0, "PUT"); // the save answers
    await answerLists([]); // the load that started before it comes back without it
    expect(result.current.savedCars.has("a")).toBe(true);
    clock = 5_000;
    await act(async () => { result.current.reload(); }); // a load that starts after the answer
    await answerLists([]);
    expect(result.current.savedCars.has("a")).toBe(false); // is the server's word
  });
});

describe("another user or dealership", () => {
  it("a write waiting its turn is never sent as the next person, and a late answer shows nothing", async () => {
    const { result, rerender } = await load([]);
    await act(async () => { void result.current.savedCars.toggle("a"); void result.current.savedCars.toggle("a"); });
    expect(writes().map((w) => w.method)).toEqual(["PUT"]);
    mockUser = { id: "u2" }; // someone else signs in on this screen
    await rerender({});
    expect(result.current.savedCars.has("a")).toBe(false); // nothing of the old scope carries over
    await settle(0, "PUT"); // the old PUT answers late
    expect(writes()).toEqual([]); // the queued DELETE was never sent, as u2
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(result.current.savedCars.has("a")).toBe(false);
  });

  it("a change of acting dealership does the same", async () => {
    const { result, rerender } = await load(["a"]);
    await act(async () => { void result.current.savedCars.toggle("a"); });
    mockActing = "D2";
    await rerender({});
    await settle(0, "DELETE", false); // the old write fails late: no message into the new scope
    expect(mockToast.error).not.toHaveBeenCalled();
  });
});
