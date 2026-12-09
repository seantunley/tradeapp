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
