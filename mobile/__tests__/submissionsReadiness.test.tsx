import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useBoard } from "@/src/redesign/submissions/useBoard";
import { bumpAuthGeneration } from "@/src/context/authGeneration";

const mockApiFetch = jest.fn<(path: string, init?: unknown) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: unknown) => mockApiFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => "DA" }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: jest.fn() } }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/redesign/reloadGate", () => ({ reloadGate: () => ({ check: async () => ({ v: null, fresh: false }), loaded: () => {} }) }));
jest.mock("expo-router", () => ({ useFocusEffect: (fn: () => void | (() => void)) => require("react").useEffect(fn, [fn]) }));

describe("Submissions readiness", () => {
  beforeEach(() => { mockApiFetch.mockReset(); mockApiFetch.mockResolvedValue({ submissions: [] }); bumpAuthGeneration(); });
  afterEach(async () => { await act(async () => { bumpAuthGeneration(); }); });
  it("does not present an unsuccessful cold read as a confirmed zero", async () => {
    mockApiFetch.mockRejectedValueOnce(new Error("offline"));
    const h = await renderHook(() => useBoard());
    await act(async () => {});
    expect(h.result.current.ready).toBe(false);
    expect(h.result.current.loading).toBe(false);
    expect(h.result.current.error).toBeTruthy();
    mockApiFetch.mockResolvedValueOnce({ submissions: [] });
    await act(async () => { h.result.current.reload(); });
    expect(h.result.current.ready).toBe(true);
    expect(h.result.current.error).toBeNull();
  });
  it("keeps the warm list on refresh failure but resets search at a session change", async () => {
    mockApiFetch.mockResolvedValue({ submissions: [{ id: "s", status: "pending", make_name: "Ford" }] });
    const h = await renderHook(() => useBoard());
    await act(async () => { h.result.current.setQ("Ford"); });
    expect(h.result.current.cards).toHaveLength(1);
    mockApiFetch.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { h.result.current.reload(); });
    expect(h.result.current.ready).toBe(true);
    expect(h.result.current.error).toBeTruthy();
    expect(h.result.current.cards).toHaveLength(1);
    await act(async () => { bumpAuthGeneration(); });
    expect(h.result.current.q).toBe("");
  });
});


describe("enabled compact board resource", () => {
  const prevCore = process.env.EXPO_PUBLIC_HOME_CORE, prevShared = process.env.EXPO_PUBLIC_SHARED_LISTS;
  beforeEach(() => {
    process.env.EXPO_PUBLIC_HOME_CORE = "true";
    process.env.EXPO_PUBLIC_SHARED_LISTS = "true";
    mockApiFetch.mockReset();
    bumpAuthGeneration();
  });
  afterEach(() => {
    if (prevCore === undefined) delete process.env.EXPO_PUBLIC_HOME_CORE; else process.env.EXPO_PUBLIC_HOME_CORE = prevCore;
    if (prevShared === undefined) delete process.env.EXPO_PUBLIC_SHARED_LISTS; else process.env.EXPO_PUBLIC_SHARED_LISTS = prevShared;
  });
  it("uses the compact endpoint and strips accidental private/action data", async () => {
    mockApiFetch.mockResolvedValue({ submissions: [{ id: "s", status: "priced", vin: "VIN", dealer_email: "secret", top_cover_id: "x",
      deal: { done: true, buyer: { kind: "stock", name: "private" }, sale_price_zar: 100 } }] });
    const h = await renderHook(() => useBoard());
    await act(async () => {});
    expect(mockApiFetch.mock.calls[0][0]).toBe("/api/submissions/board");
    expect(h.result.current.cards[0].raw.deal).toEqual({ done: true, buyer: { kind: "stock" }, sale_price_zar: 100 });
    expect(h.result.current.cards[0].raw.dealer_email).toBeUndefined();
    expect(h.result.current.cards[0].raw.top_cover_id).toBeUndefined();
    await h.unmount();
  });
  it("falls back on unsupported only, never on permission refusal", async () => {
    mockApiFetch.mockRejectedValueOnce(Object.assign(new Error("unsupported"), { status: 404 })).mockResolvedValue({ submissions: [{ id: "s", status: "pending" }] });
    const h = await renderHook(() => useBoard());
    await act(async () => {});
    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual(["/api/submissions/board", "/api/submissions/my"]);
    expect(h.result.current.ready).toBe(true);
    mockApiFetch.mockClear();
    mockApiFetch.mockRejectedValueOnce(Object.assign(new Error("forbidden"), { status: 403 }));
    await act(async () => { h.result.current.reload(); });
    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual(["/api/submissions/board"]);
    expect(h.result.current.ready).toBe(false);
    await h.unmount();
  });
});
