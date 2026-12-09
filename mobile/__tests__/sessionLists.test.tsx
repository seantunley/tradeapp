import { act, renderHook } from "@testing-library/react-native";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { useAuthenticatedHomePrefetch } from "@/src/redesign/useAuthenticatedHomePrefetch";
import { useSessionHomeCore, useSessionList } from "@/src/redesign/useSessionLists";

let mockActing: string | null = "dealer-a";
let mockUser = { id: "user", role: "dealer", is_cover_agent: false };
const mockPending: { path: string; resolve: (v: any) => void; reject: (e: unknown) => void }[] = [];
const mockApiFetch = jest.fn((path: string, _opts?: unknown) => new Promise((resolve, reject) => mockPending.push({ path, resolve, reject })));
jest.mock("@/src/api", () => ({ apiFetch: (path: string, opts: unknown) => mockApiFetch(path, opts) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
const original = process.env.EXPO_PUBLIC_SHARED_LISTS;
beforeEach(() => { process.env.EXPO_PUBLIC_SHARED_LISTS = "true"; mockPending.splice(0); mockApiFetch.mockClear(); mockActing = "dealer-a"; mockUser = { id: "user", role: "dealer", is_cover_agent: false }; bumpAuthGeneration(); });
afterEach(() => { bumpAuthGeneration(); if (original === undefined) delete process.env.EXPO_PUBLIC_SHARED_LISTS; else process.env.EXPO_PUBLIC_SHARED_LISTS = original; });

test("enabled consumers join one fetch and receive a retained snapshot on remount", async () => {
  const first = await renderHook(() => useSessionList("/api/submissions/my"));
  const second = await renderHook(() => useSessionList("/api/submissions/my"));
  let a!: Promise<unknown>, b!: Promise<unknown>;
  await act(async () => { a = first.result.current.read(); b = second.result.current.read(); });
  expect(mockPending).toHaveLength(1);
  await act(async () => { mockPending[0].resolve({ submissions: [{ id: "car" }] }); await Promise.all([a, b]); });
  expect(first.result.current.snapshot?.value).toEqual({ submissions: [{ id: "car" }] });
  expect(second.result.current.snapshot).toBe(first.result.current.snapshot);
  await first.unmount(); await second.unmount();
  const warm = await renderHook(() => useSessionList("/api/submissions/my"));
  expect(warm.result.current.snapshot?.value).toEqual({ submissions: [{ id: "car" }] });
  await warm.unmount();
});

test("dealership generation changes drop snapshots and late old reads; A-B-A cannot resurrect A", async () => {
  const view = await renderHook(() => useSessionList("/api/submissions/my"));
  let a!: Promise<unknown>;
  await act(async () => { a = view.result.current.read(); });
  const refused = a.catch((e) => e);
  await act(async () => { mockActing = "dealer-b"; bumpAuthGeneration(); });
  await view.rerender(undefined);
  expect(view.result.current.snapshot).toBeNull();
  await act(async () => { mockPending[0].resolve({ submissions: [{ id: "old" }] }); await refused; });
  expect(view.result.current.snapshot).toBeNull();
  await act(async () => { mockActing = "dealer-a"; bumpAuthGeneration(); });
  await view.rerender(undefined);
  expect(view.result.current.snapshot).toBeNull();
  await view.unmount();
});

test("403 removes a previous authorized snapshot, including from other consumers", async () => {
  const view = await renderHook(() => useSessionList("/api/submissions/my"));
  let a!: Promise<unknown>;
  await act(async () => { a = view.result.current.read(); });
  await act(async () => { mockPending[0].resolve({ submissions: [{ id: "car" }] }); await a; });
  expect(view.result.current.snapshot).not.toBeNull();
  let b!: Promise<unknown>;
  await act(async () => { b = view.result.current.read(undefined, true); });
  const denied = b.catch((e) => e);
  await act(async () => { mockPending[1].reject(Object.assign(new Error("denied"), { status: 403 })); await denied; });
  expect(view.result.current.snapshot).toBeNull();
  await view.unmount();
});

test("authenticated Home startup shares the real resource, and a deep link or unrestored scope does not fetch", async () => {
  const flags = [process.env.EXPO_PUBLIC_HOME_CORE, process.env.EXPO_PUBLIC_PERF_PREFETCH];
  process.env.EXPO_PUBLIC_HOME_CORE = "true";
  process.env.EXPO_PUBLIC_PERF_PREFETCH = "true";
  try {
    const view = await renderHook(({ ready, path }: { ready: boolean; path: string }) => {
      useAuthenticatedHomePrefetch(ready, path);
      return useSessionHomeCore();
    }, { initialProps: { ready: false, path: "/" } });
    expect(mockPending).toHaveLength(0);
    await view.rerender({ ready: true, path: "/vehicle/abc" });
    expect(mockPending).toHaveLength(0);
    // A fresh scope opening Home, not a speculative read for the prior deep link.
    await act(async () => { bumpAuthGeneration(); });
    await view.rerender({ ready: true, path: "/" });
    // The hook can see the new scope on the deep link first; either way, Home's actual read owns the same key.
    let primary!: Promise<unknown>;
    await act(async () => { primary = view.result.current.read(); });
    expect(mockPending).toHaveLength(1);
    await act(async () => {
      mockPending[0].resolve({ as_of: "2026-12-09T10:00:00Z", mine: [], queue: null,
        coverage: { submissions_truncated: false, queue_truncated: null, cover_details_pending: false, history_complete: false } });
      await primary;
    });
    expect(view.result.current.snapshot?.value.mine).toEqual([]);
    await view.unmount();
    await act(async () => { bumpAuthGeneration(); });
    mockPending.splice(0);
    const home = await renderHook(() => {
      useAuthenticatedHomePrefetch(true, "/");
      return useSessionHomeCore();
    });
    await act(async () => {});
    expect(mockPending).toHaveLength(1);
    let joined!: Promise<unknown>;
    await act(async () => { joined = home.result.current.read(); });
    expect(mockPending).toHaveLength(1);
    await act(async () => {
      mockPending[0].resolve({ as_of: "2026-12-09T10:00:00Z", mine: [], queue: null,
        coverage: { submissions_truncated: false, queue_truncated: null, cover_details_pending: false, history_complete: false } });
      await joined;
    });
    await home.unmount();
  } finally {
    for (const [i, name] of ["EXPO_PUBLIC_HOME_CORE", "EXPO_PUBLIC_PERF_PREFETCH"].entries()) {
      const original = flags[i];
      if (original === undefined) delete process.env[name]; else process.env[name] = original;
    }
  }
});

test("enabled Home accepts the actual monthly summary from the dashboard API, including zero and unknown", async () => {
  const old = process.env.EXPO_PUBLIC_HOME_CORE;
  process.env.EXPO_PUBLIC_HOME_CORE = "true";
  try {
    const home = await renderHook(() => useSessionHomeCore());
    const stamp = "2026-12-09T10:00:00Z";
    const reply = { as_of: stamp, mine: { submissions: [{ id: "car" }], truncated: true,
      month_summary: { month: "2026-12", as_of: stamp, submitted: 1250, done: 0 } }, queue: null,
      coverage: { submissions_truncated: true, queue_truncated: null, cover_details_pending: false, history_complete: false } };
    let read!: Promise<unknown>;
    await act(async () => { read = home.result.current.read(); });
    await act(async () => { mockPending[0].resolve(reply); await read; });
    expect(home.result.current.snapshot?.value.mine).toEqual(reply.mine);
    let next!: Promise<unknown>;
    await act(async () => { next = home.result.current.read(undefined, true); });
    const invalid = next.catch(e => e);
    await act(async () => {
      mockPending[1].resolve({ ...reply, mine: { ...reply.mine, month_summary: { ...reply.mine.month_summary, month: "2026-13" } } });
      expect(await invalid).toEqual(new Error("Invalid Home month summary"));
    });
    await home.unmount();
  } finally {
    if (old === undefined) delete process.env.EXPO_PUBLIC_HOME_CORE;
    else process.env.EXPO_PUBLIC_HOME_CORE = old;
  }
});
