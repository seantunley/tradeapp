import { act, renderHook } from "@testing-library/react-native";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { useSessionList } from "@/src/redesign/useSessionLists";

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
