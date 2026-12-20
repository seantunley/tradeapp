import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useAdminPages } from "@/src/features/admin-dashboard/hooks/useAdminPages";

const mockFetch = jest.fn<(path: string) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));
const page = { path: "/api/admin/submissions?state=incoming&limit=40", rows: [{ id: "one" }], next: 40, version: "v1" };
const reload = jest.fn<() => void>();
beforeEach(() => { mockFetch.mockReset(); reload.mockClear(); });

it("drops late pages after a filter switch and starts one read for simultaneous scroll events", async () => {
  let finish!: (value: unknown) => void;
  mockFetch.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const { result, rerender } = await renderHook((first: typeof page) => useAdminPages(first, reload), { initialProps: page });
  await act(() => { result.current.onEnd?.(); result.current.onEnd?.(); });
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(mockFetch).toHaveBeenCalledWith("/api/admin/submissions?state=incoming&limit=40&offset=40");
  await rerender({ ...page, rows: [{ id: "another" }] });
  await act(async () => { finish({ submissions: [{ id: "stale" }], change_version: "v1" }); });
  expect(result.current.rows).toEqual([{ id: "another" }]);
});

it("preserves rows on a network failure, refreshes shifted pages and hides rows on denial", async () => {
  const { result } = await renderHook(() => useAdminPages(page, reload));
  mockFetch.mockRejectedValueOnce(new Error("offline"));
  await act(async () => { await result.current.more?.(); });
  expect(result.current.rows).toEqual(page.rows);
  expect(result.current.onEnd).toBeUndefined();
  mockFetch.mockResolvedValueOnce({ submissions: [{ id: "new" }], change_version: "v2" });
  await act(async () => { await result.current.more?.(); });
  expect(reload).toHaveBeenCalledTimes(1);
  expect(result.current.rows).toEqual(page.rows);
  mockFetch.mockRejectedValueOnce({ status: 403 });
  await act(async () => { await result.current.more?.(); });
  expect(result.current.rows).toEqual([]);
  expect(result.current.denied).toBe(true);
});
