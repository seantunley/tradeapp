/** #687/#688: cars saved for later in Give cover. The saved ids arrive with the cars in the scoped load; writes go one at a
 *  time per car in press order; only the newest press settles a car; a load in flight when a write answered can't undo
 *  it, and a load that started after can; nothing is ever sent as, or shown to, another user or dealership. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Platform } from "react-native";
import { act, renderHook } from "@testing-library/react-native";

import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";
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
  const batch = mockReplies.filter((r) => r.method === "GET").slice(0, 3); // a write may be in flight beside them
  mockReplies = mockReplies.filter((r) => !batch.includes(r));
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
  it("counts the same saved car once across app lists, including after an update", async () => {
    const { result } = await load(["b", "g"], { waiting: [{ id: "b" }, { id: "g" }] });
    expect(result.current.savedN).toBe(2);
    await act(async () => result.current.setSavedOnly(true));
    expect(result.current.res.map(c => c.id).sort()).toEqual(["b", "g"]);
    await act(async () => result.current.setTab("given"));
    expect(result.current.res.map(c => c.id).sort()).toEqual(["b", "g"]);
    await act(async () => result.current.clear());
    expect(result.current.res.map(c => c.id)).toEqual(["g"]);
  });

  it("combines saved cars on phone web and Clear restores the chosen queue", async () => {
    const original = Platform.OS;
    Platform.OS = "web";
    try {
      const { result } = await load(["b", "g"]);
      expect(result.current.savedN).toBe(2); // b is in Waiting, g is in Given
      expect(result.current.res.map((c: { id: string }) => c.id).sort()).toEqual(["a", "b", "c"]);
      await act(async () => result.current.setSavedOnly(true));
      expect(result.current.res.map(c => c.id).sort()).toEqual(["b", "g"]);
      await act(async () => result.current.setTab("given"));
      expect(result.current.res.map(c => c.id).sort()).toEqual(["b", "g"]);
      await act(async () => result.current.clear());
      expect(result.current.res.map(c => c.id)).toEqual(["g"]);
      expect(result.current.savedOnly).toBe(false);
    } finally { Platform.OS = original; }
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

describe("the session fence (#688 re-review)", () => {
  it("every write carries the session generation of the press, so apiFetch refuses it if the session changed", async () => {
    const { result } = await load([]);
    const at = authGeneration();
    await act(async () => { void result.current.savedCars.toggle("a"); });
    const init = mockApiFetch.mock.calls.at(-1)?.[1] as { method: string; generation: number };
    expect(init).toMatchObject({ method: "PUT", generation: at });
  });

  it("the screen unmounting (sign-out, account switch) with a write queued: the queued one is never sent, and nothing is said", async () => {
    const { result, unmount } = await load([]);
    await act(async () => { void result.current.savedCars.toggle("a"); void result.current.savedCars.toggle("a"); });
    expect(writes().map((w) => w.method)).toEqual(["PUT"]);
    await act(async () => { unmount(); });
    await settle(0, "PUT"); // the first answers after the screen is gone
    expect(writes()).toEqual([]); // the queued DELETE is not sent as whoever signs in next
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("the same person signing in again (the session changes, the scope does not): the queued write is never sent", async () => {
    const { result } = await load([]);
    await act(async () => { void result.current.savedCars.toggle("a"); void result.current.savedCars.toggle("a"); });
    await act(async () => { bumpAuthGeneration(); }); // signed out and back in: same user, a new session
    await settle(0, "PUT");
    expect(writes()).toEqual([]);
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(result.current.savedCars.has("a")).toBe(false); // the press is dropped; the next load says what is true
  });

  it("a write that fails after a later load shows that load, not the list it was pressed on", async () => {
    const { result } = await load(["b"]);
    await act(async () => { void result.current.savedCars.toggle("b"); }); // remove b
    clock = 2_000;
    await act(async () => { result.current.reload(); }); // meanwhile b went (removed elsewhere)
    await answerLists([]);
    await settle(0, "DELETE", false); // the removal fails
    expect(result.current.savedCars.has("b")).toBe(false); // the server's later word, not the obsolete "saved"
    expect(mockToast.error).toHaveBeenCalledTimes(1);
  });

  it("Remove on the unavailable cars goes in the same per-car order as a press", async () => {
    const { result } = await load(["zz"]);
    await act(async () => { void result.current.savedCars.toggle("zz"); }); // DELETE on its way
    await act(async () => { void result.current.savedCars.toggle("zz"); }); // saved again: PUT behind it
    expect(result.current.unavailable).toEqual(["zz"]);
    await act(async () => { void result.current.forgetUnavailable(); }); // DELETE behind both
    expect(writes().map((w) => w.method)).toEqual(["DELETE"]); // one at a time
    await settle(0, "DELETE");
    expect(writes().map((w) => w.method)).toEqual(["PUT"]);
    await settle(0, "PUT");
    expect(writes().map((w) => w.method)).toEqual(["DELETE"]);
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
