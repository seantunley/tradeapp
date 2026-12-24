import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useAdminDashboardData } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";
import { adminVehicleRequests, mergeAdminVehicle } from "@/src/features/admin-dashboard/hooks/adminVehicleRequests";

import { useAdminSubmissionActions } from "@/src/features/admin-dashboard/hooks/useAdminSubmissionActions";

const mockFetch = jest.fn<any>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: { method?: string }) => mockFetch(path, ...(init?.method ? [init.method] : [])) }));
jest.mock("@/src/components/feedback/dialog", () => ({ useDialog: () => ({ confirm: async () => true }) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() } }));
beforeEach(() => { mockFetch.mockReset(); });

test("the Overview reads counts only; the queue pages inside a state and exports the complete search (#1126)", async () => {
  const row = (id: string, state = "live") => ({ id, state, attention: false, make_name: "VW", reference: id });
  const counts = { live: 41, no_outcome: 2, done: 0, nodeal: 0, archived: 0, attention: 1 };
  mockFetch.mockImplementation(async (path: string) => {
    if (path === "/api/admin/submissions/counts") return { state_counts: counts, attention_reasons: { no_value: 1, check: 0 } };
    if (path.endsWith("&limit=40&omit_images=1")) return { submissions: [row("first")], next_offset: 40, state_counts: counts };
    if (path.endsWith("&offset=40")) return { submissions: [row("last")], next_offset: null };
    return { submissions: [row("first"), row("last"), row("gone", "no_outcome")] };
  });
  const { result } = await renderHook(() => useAdminDashboardData());
  await act(async () => {});
  expect(mockFetch.mock.calls.map(([p]) => p)).toEqual(["/api/admin/submissions/counts"]); // no rows, no photos
  expect(result.current.subs).toEqual([]);
  expect(result.current.counts.attention).toBe(1);
  expect(result.current.reasons).toEqual({ no_value: 1, check: 0 });
  expect(result.current.countsTruncated).toBe(false);
  await act(async () => { result.current.setView("submissions"); });
  expect(mockFetch).toHaveBeenLastCalledWith("/api/admin/submissions?state=live&limit=40&omit_images=1");
  expect(result.current.counts.live).toBe(41);
  expect(result.current.filtered.map(s => s.id)).toEqual(["first"]);
  await act(async () => { await result.current.pages.more?.(); });
  expect(result.current.filtered.map(s => s.id)).toEqual(["first", "last"]);
  await act(async () => { result.current.setSearch("last"); });
  expect(result.current.filtered.map(s => s.id)).toEqual(["last"]);
  expect((await result.current.exportRows(0)).map(s => s.id)).toEqual(["last"]);
  expect(mockFetch).toHaveBeenLastCalledWith("/api/admin/submissions?state=live&omit_images=1");
  await act(async () => { result.current.setSearch(""); result.current.setQueueState("no_outcome"); });
  expect(mockFetch).toHaveBeenLastCalledWith("/api/admin/submissions?state=no_outcome&limit=40&omit_images=1");
});

test("core vehicle opens without waiting for media or VIN", async () => {
  let finishMedia: (v: any) => void = () => {};
  let finishVin: (v: any) => void = () => {};
  mockFetch.mockImplementation((path: string) => path.endsWith("?light=1&recon_links=1")
    ? Promise.resolve({ submission: { id: "car", reference: "TA-1" } })
    : path.endsWith("/media") ? new Promise((r) => { finishMedia = r; })
      : new Promise((r) => { finishVin = r; }));
  const r = adminVehicleRequests("car");
  const core = r.record(), media = r.media(), vin = r.vin();
  expect(await core).toMatchObject({ id: "car" });
  finishMedia({ media: { photos: { front: "photo" } } });
  finishVin({ matches: [{ id: "old" }] });
  expect(await media).toEqual({ photos: { front: "photo" } });
  expect(await vin).toEqual([{ id: "old" }]);
});

test("optional failures do not fail the core record", async () => {
  mockFetch.mockImplementation((path: string) => path.endsWith("?light=1&recon_links=1")
    ? Promise.resolve({ submission: { id: "car" } }) : Promise.reject(new Error("offline")));
  const r = adminVehicleRequests("car");
  expect(await r.record()).toMatchObject({ id: "car" });
  expect(await r.media()).toBeNull();
  expect(await r.vin()).toEqual([]);
});

test("media cannot overwrite record identity and omitted photos clear old values", () => {
  const record = { id: "car", reference: "TA-1", photos: { front: "old" } } as any;
  const merged = mergeAdminVehicle(record, { id: "other", reference: "bad" });
  expect(merged.id).toBe("car");
  expect(merged.reference).toBe("TA-1");
  expect(merged.photos).toBeUndefined();
});

test("switching A to B to A ignores late reads and actions, and never opens VIN compare on its own", async () => {
  const reads: { path: string; resolve: (value: unknown) => void }[] = [];
  mockFetch.mockImplementation((path: string) => path.startsWith("/api/admin/submissions?") || path === "/api/admin/submissions/counts" || path.endsWith("/covers")
    ? Promise.resolve({}) : new Promise(resolve => reads.push({ path, resolve })));
  const hook = await renderHook(() => useAdminDashboardData());
  const select = (id: string) => act(() => hook.result.current.setSelectedId(id));
  const finish = async (id: string) => {
    const requests = reads.splice(0);
    await act(() => {
      for (const r of requests) r.resolve(r.path.endsWith("/media") ? { media: {} } :
        r.path.endsWith("/vin-history") ? { matches: [{ id: "previous" }] } : { submission: { id } });
    });
  };
  await select("A");
  const oldA = reads.splice(0);
  const lateAction = hook.result.current.patchSelected;
  await select("B");
  await select("A");
  expect(hook.result.current.selectionLoading).toBe(true);
  await act(() => {
    for (const r of oldA) r.resolve({ submission: { id: "obsolete" } });
    lateAction("obsolete", { reference: "TA-OLD" });
    lateAction("A", { reference: "TA-OLD" });
  });
  expect(hook.result.current.selected).toBeNull();
  await finish("A");
  expect(hook.result.current.selected?.id).toBe("A");
  expect(hook.result.current.selectionLoading).toBe(false);
  expect(hook.result.current.vinCompareOpen).toBe(false);  // never opened on its own (#1126): the admin asks for it
  await act(() => hook.result.current.setVinCompareOpen(true));
  expect(hook.result.current.vinCompareOpen).toBe(true);
  await act(() => hook.result.current.setVinCompareOpen(false));
  expect(hook.result.current.selected?.id).toBe("A");  // closing the compare keeps the car open
  await select("B");
  await select("A");
  await finish("A");
  expect(hook.result.current.vinCompareOpen).toBe(false);
  await hook.unmount();
});

describe("a slow action on a car (#1499)", () => {
  const slow: Record<string, (value: unknown) => void> = {};
  beforeEach(() => {
    mockFetch.mockImplementation((path: string, method?: string) => {
      if (method) return new Promise((resolve) => { slow[`${method} ${path}`] = resolve; });
      const car = /^\/api\/submissions\/(\w+)\?light=1/.exec(path)?.[1];
      if (car) return Promise.resolve({ submission: { id: car, reference: `TA-${car}` } });
      return Promise.resolve({});
    });
  });
  const open = async () => {
    const hook = await renderHook(() => {
      const data = useAdminDashboardData();
      return { ...data, ...useAdminSubmissionActions(data) };
    });
    await act(async () => { hook.result.current.setSelectedId("A"); });
    expect(hook.result.current.selected?.id).toBe("A");
    return hook;
  };

  test("two paid answers that overlap both stay on the page", async () => {
    const { result } = await open();
    await act(async () => { void result.current.handleAnalyse(); void result.current.handleTyreEstimate(); });
    await act(async () => { slow["POST /api/submissions/A/tyre-estimate"]({ total: 8000 }); });
    await act(async () => { slow["POST /api/submissions/A/market-analysis"]({ summary: "steady" }); });
    expect(result.current.selected).toMatchObject({ tyre_estimate: { total: 8000 }, market_analysis: { summary: "steady" } });
  });

  test("its answer is not put on another car", async () => {
    const { result } = await open();
    await act(async () => { void result.current.handleAnalyse(); });
    await act(async () => { result.current.setSelectedId("B"); });
    await act(async () => { slow["POST /api/submissions/A/market-analysis"]({ summary: "steady" }); });
    expect(result.current.selected).toEqual({ id: "B", reference: "TA-B" });
  });

  test("a delete closes the deleted car only, not one opened since", async () => {
    const { result } = await open();
    await act(async () => { void result.current.handleDelete(); });
    await act(async () => { result.current.setSelectedId("B"); });
    await act(async () => { slow["DELETE /api/admin/submissions/A"]({}); });
    expect(result.current.selectedId).toBe("B");
    expect(result.current.selected?.id).toBe("B");
    await act(async () => { void result.current.handleDelete(); });
    await act(async () => { slow["DELETE /api/admin/submissions/B"]({}); });
    expect(result.current.selectedId).toBeNull();
  });
});
