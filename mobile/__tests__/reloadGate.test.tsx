/** #556: a list's automatic reloads are skipped while the server's change version is the one its last good load started
 * with (same user and dealership, within FRESH_MS); a new version, another key, a failure, no version, or a reload the
 * person asks for always loads. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";

import { FRESH_MS, reloadGate } from "@/src/redesign/reloadGate";
import { readChangeVersion } from "@/src/redesign/readChangeVersion";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { useScopedLoad } from "@/src/redesign/useScopedLoad";

let mockVersion: unknown = "e1.aa";
const mockApiFetch = jest.fn(async (path: string) => {
  if (path === "/api/changes") return { version: mockVersion };
  throw new Error(`unexpected ${path}`);
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("expo-router", () => {
  const R = require("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, [fn]) };
});

beforeEach(() => {
  mockVersion = "e1.aa";
  mockApiFetch.mockClear();
});

describe("shared in-flight version checks", () => {
  it("coalesces concurrent gates without retaining a completed version", async () => {
    const a = reloadGate(), b = reloadGate();
    await Promise.all([a.check("u1|"), b.check("u1|")]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    mockVersion = "e1.bb";
    expect(await readChangeVersion()).toBe("e1.bb");
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  it("does not join another session's pending read or retain a failed request", async () => {
    let done: (value: { version: unknown }) => void = () => {};
    mockApiFetch.mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
    const old = reloadGate().check("u1|");
    bumpAuthGeneration();
    mockVersion = "e2.bb";
    expect(await readChangeVersion()).toBe("e2.bb");
    done({ version: "e1.aa" });
    expect(await old).toEqual({ v: null, fresh: false });
    mockApiFetch.mockRejectedValueOnce(new Error("offline"));
    await expect(readChangeVersion()).rejects.toThrow("offline");
    expect(await readChangeVersion()).toBe("e2.bb");
    expect(mockApiFetch).toHaveBeenCalledTimes(4);
  });
});

describe("the gate", () => {
  it("is fresh only for the same key and version, recently, after a good load", async () => {
    const g = reloadGate();
    expect((await g.check("u1|")).fresh).toBe(false); // nothing loaded yet
    g.loaded("u1|", "e1.aa");
    expect(await g.check("u1|")).toEqual({ v: "e1.aa", fresh: true });
    expect((await g.check("u1|DB")).fresh).toBe(false); // another acting dealership
    mockVersion = "e1.bb";
    expect((await g.check("u1|")).fresh).toBe(false); // something changed
    mockVersion = null;
    expect((await g.check("u1|")).fresh).toBe(false); // no signal for this session
    mockVersion = "e1.aa";
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + FRESH_MS + 1);
    expect((await g.check("u1|")).fresh).toBe(false); // too long ago: read again
    clock.mockRestore();
    g.loaded("u1|", null); // a failed load
    expect((await g.check("u1|")).fresh).toBe(false);
    mockApiFetch.mockRejectedValueOnce(new Error("offline"));
    expect(await g.check("u1|")).toEqual({ v: null, fresh: false });
  });
});

describe("useScopedLoad with skipUnchanged", () => {
  it("publishes the cold primary result while the version request is still pending", async () => {
    let baseline!: (v: { version: unknown }) => void;
    mockApiFetch.mockImplementationOnce(() => new Promise((resolve) => { baseline = resolve; }));
    const loader = jest.fn(async () => "usable");
    const { result } = await renderHook(() => useScopedLoad(loader, { skipUnchanged: true }));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBe("usable");
    await act(async () => { baseline({ version: "e1.aa" }); });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe("usable");
  });

  it("skips an automatic reload while nothing changed, never one the person asks for", async () => {
    let onState: ((s: string) => void) | undefined;
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_t: string, fn: (s: string) => void) => {
      onState = fn;
      return { remove: () => {} };
    }) as any);
    const loader = jest.fn(async () => "rows");
    const { result } = await renderHook(() => useScopedLoad(loader, { skipUnchanged: true }));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2); // immediate cold read and one pre-baselined reconciliation
    expect(result.current.data).toBe("rows");

    await act(async () => { onState?.("active"); });
    expect(loader).toHaveBeenCalledTimes(2);
    mockVersion = "e1.bb";
    await act(async () => { onState?.("active"); });
    expect(loader).toHaveBeenCalledTimes(3);
    await act(async () => { result.current.reload(); });
    expect(loader).toHaveBeenCalledTimes(4);
  });

  it("never cancels a load under way, and a new question is never answered by the old one (#574 review)", async () => {
    let onState: ((s: string) => void) | undefined;
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_t: string, fn: (s: string) => void) => {
      onState = fn;
      return { remove: () => {} };
    }) as any);
    const pending: { q: string; signal: AbortSignal; done: (v: string) => void }[] = [];
    const { result, rerender } = await renderHook(({ q }: { q: string }) => useScopedLoad(
      (signal) => new Promise<string>((done) => { pending.push({ q, signal, done }); }),
      { skipUnchanged: true, key: () => q }), { initialProps: { q: "this month" } });
    await act(async () => {});
    await act(async () => { pending[0].done("this month's cars"); });
    expect(result.current.data).toBe("this month's cars");
    await act(async () => { pending[1].done("this month's cars"); }); // initial reconciliation
    pending.splice(0, 1);

    // A wider question, asked by the person; the app comes back meanwhile: the wider load is left to finish.
    await rerender({ q: "all time" });
    await act(async () => { result.current.reload(); });
    expect(pending.map((p) => p.q)).toEqual(["this month", "all time"]);
    await act(async () => { onState?.("active"); });
    expect(pending).toHaveLength(2);
    expect(pending[1].signal.aborted).toBe(false);
    await act(async () => { pending[1].done("every car"); });
    expect(result.current.data).toBe("every car");

    // Back to a question asked before, nothing changed: not read again. Another question: read, never skipped.
    await rerender({ q: "this month" });
    await act(async () => { onState?.("active"); });
    expect(pending).toHaveLength(3); // "this month" was last loaded under another key: the gate keys on the question
    await act(async () => { pending[2].done("this month's cars"); });
    await act(async () => { onState?.("active"); });
    expect(pending).toHaveLength(3); // now it is the last good load, unchanged: skipped
  });
});
