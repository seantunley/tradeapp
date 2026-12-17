/** #556: a list's automatic reloads are skipped while the server's change version is the one its last good load started
 * with (same user and dealership, within FRESH_MS); a new version, another key, a failure, no version, or a reload the
 * person asks for always loads. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";

import { FRESH_MS, reloadGate } from "@/src/redesign/reloadGate";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { useScopedLoad } from "@/src/redesign/useScopedLoad";

let mockVersion: unknown = "e1.aa";
const mockApiFetch = jest.fn(async (path: string) => {
  if (path === "/api/changes") return { version: mockVersion };
  throw new Error(`unexpected ${path}`);
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
let mockActing: string | null = null;
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
let mockWatch: (v: string | null) => void;
let mockHealth: (healthy: boolean) => void;
jest.mock("@/src/redesign/useChangeWatch", () => ({
  useChangeWatch: (fn: typeof mockWatch, _on: boolean, health: typeof mockHealth) => { mockWatch = fn; mockHealth = health; },
}));
jest.mock("expo-router", () => {
  const R = require("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, [fn]) };
});

beforeEach(() => {
  mockActing = null;
  mockVersion = "e1.aa";
  mockApiFetch.mockClear();
});

describe("the gate", () => {
  it("shares one immediate check across channels, with no reuse after the turn or a scope switch", async () => {
    mockApiFetch.mockResolvedValueOnce({ version: "a.1", dealer_version: "b.2", activity_version: "c.3" } as any);
    const reads = await Promise.all([
      reloadGate().check("a"), reloadGate().check("b", "dealer_version"), reloadGate().check("c", "activity_version"),
    ]);
    expect(reads.map(r => r.v)).toEqual(["a.1", "b.2", "c.3"]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const old = reloadGate().check("a");
    bumpAuthGeneration();
    const next = reloadGate().check("a");
    expect((await old).v).toBeNull();
    expect((await next).v).toBe("e1.aa");
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });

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
  it("reloads A after a partial B replaced A, even when both dealerships have the same version", async () => {
    const loads: string[] = [];
    let finishB!: (value: string) => void;
    mockActing = "A";
    const { result, rerender } = await renderHook(() => useScopedLoad<string>(
      async (_signal, _auto, publish) => {
        loads.push(mockActing!);
        if (mockActing === "B") {
          publish("B preview");
          return new Promise<string>(resolve => { finishB = resolve; });
        }
        return "A complete";
      }, { watch: true, skipUnchanged: true, versionOf: () => "e1.aa" }));
    expect(result.current.data).toBe("A complete");
    mockActing = "B";
    await rerender({});
    expect(result.current.data).toBe("B preview");
    mockActing = "A";
    await rerender({});
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBe("A complete");
    await act(async () => { finishB("B complete"); mockWatch("e1.aa"); });
    expect(result.current.data).toBe("A complete");
    expect(loads).toEqual(["A", "B", "A"]);
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it("does not interrupt a slow read and catches up if a write landed during it", async () => {
    const pending: { signal: AbortSignal; done: (version: string | null) => void }[] = [];
    const { result } = await renderHook(() => useScopedLoad(
      signal => new Promise<string | null>(done => pending.push({ signal, done })),
      { watch: true, skipUnchanged: true, versionOf: v => v }));
    expect(mockApiFetch).not.toHaveBeenCalled();
    await act(async () => mockWatch("e1.aa"));
    expect(pending[0].signal.aborted).toBe(false);
    await act(async () => pending[0].done("e1.aa"));
    expect(pending).toHaveLength(1);
    await act(async () => result.current.reload());
    await act(async () => mockWatch("e1.bb"));
    expect(pending).toHaveLength(2);
    await act(async () => pending[1].done("e1.aa"));
    expect(pending).toHaveLength(3);
    await act(async () => pending[2].done("e1.bb"));
    await act(async () => mockWatch(null));
    expect(pending).toHaveLength(4);
    await act(async () => pending[3].done(null)); // no version on an older server
    await act(async () => mockWatch("e1.bb"));
    expect(pending).toHaveLength(5);
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  describe("a read that fails while a change is owed (#915 review)", () => {
    type Read = { signal: AbortSignal; done: (version: string) => void; fail: (e: unknown) => void };
    const setup = async () => {
      const reads: Read[] = [];
      const view = await renderHook(() => useScopedLoad(
        signal => new Promise<string>((done, fail) => reads.push({ signal, done, fail })),
        { watch: true, skipUnchanged: true, versionOf: v => v }));
      await act(async () => reads[0].done("e1.aa"));
      return { reads, ...view };
    };
    const poll = () => act(async () => mockHealth(true)); // a healthy check that reports nothing new

    it("shows the change once the server answers, then reads no more", async () => {
      const { reads, result } = await setup();
      await act(async () => result.current.reload());
      await act(async () => mockWatch("e1.bb")); // arrives during the read
      await act(async () => reads[1].fail(new Error("Network error")));
      expect(reads).toHaveLength(2); // not at once
      expect(result.current.data).toBe("e1.aa");
      expect(result.current.error).toBe("Network error");
      await act(async () => mockHealth(false)); // still offline
      expect(reads).toHaveLength(2);
      await poll();
      await poll(); // the retry is still under way
      expect(reads).toHaveLength(3);
      await act(async () => reads[2].done("e1.bb"));
      expect(result.current.data).toBe("e1.bb");
      expect(result.current.error).toBeNull();
      for (let i = 0; i < 4; i++) await poll();
      expect(reads).toHaveLength(3);
    });

    it("also when the read the change started fails, and stops after three more", async () => {
      const { reads } = await setup();
      await act(async () => mockWatch("e1.bb"));
      for (let i = 1; i < 8; i++) {
        await act(async () => reads[i]?.fail(Object.assign(new Error("Unavailable"), { status: 503 })));
        await poll();
      }
      expect(reads).toHaveLength(5); // the first, the change's, and three more
    });

    it.each([401, 403, 404, 429])("does not try again after a %s", async status => {
      const { reads } = await setup();
      await act(async () => mockWatch("e1.bb"));
      await act(async () => reads[1].fail(Object.assign(new Error("No"), { status })));
      await poll();
      expect(reads).toHaveLength(2);
    });

    // Give cover's options: coming back to the app replaces a read under way (no skipUnchanged).
    describe.each(["the app coming back", "a reload"])("replaced by %s", how => {
      const start = async () => {
        let onState: ((s: string) => void) | undefined;
        jest.spyOn(AppState, "addEventListener").mockImplementation(((_t: string, fn: (s: string) => void) => {
          onState = fn;
          return { remove: () => {} };
        }) as any);
        const reads: Read[] = [];
        const view = await renderHook(() => useScopedLoad(
          signal => new Promise<string>((done, fail) => reads.push({ signal, done, fail })), { watch: true, versionOf: v => v }));
        await act(async () => reads[0].done("e1.aa"));
        const replace = () => act(async () => { if (how === "a reload") view.result.current.reload(); else onState?.("active"); });
        return { reads, replace, ...view };
      };

      it("the new read takes over the change, and its failure is tried again", async () => {
        const { reads, replace, result } = await start();
        await act(async () => mockWatch("e1.bb"));
        await replace();
        expect(reads[1].signal.aborted).toBe(true);
        await act(async () => reads[2].fail(new Error("Network error")));
        expect(result.current.error).toBe("Network error");
        await poll();
        expect(reads).toHaveLength(4);
        await act(async () => reads[3].done("e1.bb"));
        expect(result.current.data).toBe("e1.bb");
        for (let i = 0; i < 4; i++) await poll();
        expect(reads).toHaveLength(4);
      });

      it("so does one queued behind the read it replaces", async () => {
        const { reads, replace, result } = await start();
        await act(async () => mockWatch("e1.bb"));
        await act(async () => mockWatch("e1.cc")); // newer, while B is being read
        await replace();
        await act(async () => reads[2].fail(new Error("Network error")));
        await poll();
        await act(async () => reads[3].done("e1.cc"));
        expect(result.current.data).toBe("e1.cc");
        await poll();
        expect(reads).toHaveLength(4);
      });

      it("keeps the count of tries, and a good or refused read ends it", async () => {
        const { reads, replace } = await start();
        await act(async () => mockWatch("e1.bb"));
        for (let i = 1; i <= 3; i++) { // the change's read and two more fail
          await act(async () => reads[i].fail(new Error("Network error")));
          await poll();
        }
        await replace(); // during the third and last try
        await act(async () => reads[5].fail(new Error("Network error")));
        await poll();
        expect(reads).toHaveLength(6);
        await act(async () => mockWatch("e1.cc")); // a new change starts its own count
        await replace();
        await act(async () => reads[7].fail(Object.assign(new Error("No"), { status: 403 })));
        await poll();
        expect(reads).toHaveLength(8);
      });
    });

    it("leaves the change behind when the dealership changes", async () => {
      const { reads, rerender } = await setup();
      await act(async () => mockWatch("e1.bb"));
      await act(async () => reads[1].fail(new Error("Network error")));
      mockActing = "B";
      await rerender({}); // loads B on its own
      await act(async () => reads[2].done("e1.bb"));
      await poll();
      expect(reads).toHaveLength(3);
    });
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
    expect(loader).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBe("rows");

    await act(async () => { onState?.("active"); }); // back to the app, nothing changed: not read again
    expect(loader).toHaveBeenCalledTimes(1);
    mockVersion = "e1.bb";
    await act(async () => { onState?.("active"); }); // a car or cover changed: read
    expect(loader).toHaveBeenCalledTimes(2);
    await act(async () => { result.current.reload(); }); // the person's reload: always read
    expect(loader).toHaveBeenCalledTimes(3);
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
