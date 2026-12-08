/**
 * The admin lists never show rows for filters that are no longer on screen (#291): answers that arrive out of order
 * are dropped, a refresh in flight is superseded by a newer one, "Load more" runs once at a time and never adds a row
 * twice, and a page that arrives after the filters changed is not appended. Backend mocked, answers released by hand.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react-native";

type Waiting = { path: string; resolve: (v: any) => void; reject: (e: any) => void };
const mockWaiting: Waiting[] = [];
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn((path: string) => new Promise((resolve, reject) => { mockWaiting.push({ path, resolve, reject }); })),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { usePaged } = require("@/src/features/governance/data");
const page = (ids: string[], next: number | null = null) => ({ items: ids.map((id) => ({ id })), next_before: next });
const ids = (result: any) => result.current.items.map((row: any) => row.id);
const asked = (fragment: string) => mockWaiting.filter((w) => w.path.includes(fragment));
const answer = async (w: Waiting, value: any) => { await act(async () => { w.resolve(value); await Promise.resolve(); }); };

describe("paged admin lists", () => {
  beforeEach(() => { mockWaiting.length = 0; });

  test("a slow answer for the old filters never replaces the rows for the new ones", async () => {
    const { result, rerender } = await renderHook(({ event }: { event: string }) => usePaged("/api/admin/audit", { event }), { initialProps: { event: "cover.placed" } });
    await waitFor(() => expect(asked("event=cover.placed")).toHaveLength(1));
    await rerender({ event: "cover.reduced" });
    await waitFor(() => expect(asked("event=cover.reduced")).toHaveLength(1));
    await answer(asked("event=cover.reduced")[0], page(["reduced-1"]));
    await answer(asked("event=cover.placed")[0], page(["placed-1", "placed-2"]));  // arrives last, for filters no longer shown
    expect(ids(result)).toEqual(["reduced-1"]);
  });

  test("a refresh started under old filters is dropped, and of two refreshes the newer wins whatever order they answer in", async () => {
    const { result, rerender } = await renderHook(({ event }: { event: string }) => usePaged("/api/admin/audit", { event }), { initialProps: { event: "a" } });
    await waitFor(() => expect(asked("event=a")).toHaveLength(1));
    await answer(asked("event=a")[0], page(["a-1"]));
    let oldRefresh: Promise<void> = Promise.resolve();
    await act(async () => { oldRefresh = result.current.reload(); });
    await rerender({ event: "b" });
    await waitFor(() => expect(asked("event=b")).toHaveLength(1));
    await answer(asked("event=b")[0], page(["b-1"]));
    await answer(asked("event=a")[1], page(["a-stale"]));
    await act(async () => { await oldRefresh; });
    expect(ids(result)).toEqual(["b-1"]);

    let first: Promise<void> = Promise.resolve(), second: Promise<void> = Promise.resolve();
    await act(async () => { first = result.current.reload(); second = result.current.reload(); });
    const [one, two] = asked("event=b").slice(1);
    await answer(two, page(["b-newer"]));
    await answer(one, page(["b-older"]));  // the earlier refresh answers last
    await act(async () => { await Promise.all([first, second]); });
    expect(ids(result)).toEqual(["b-newer"]);
    expect(result.current.loading).toBe(false);
  });

  test("Load more runs once at a time, adds no row twice, and is dropped if the filters changed meanwhile", async () => {
    const { result, rerender } = await renderHook(({ event }: { event: string }) => usePaged("/api/admin/audit", { event }), { initialProps: { event: "a" } });
    await waitFor(() => expect(asked("event=a")).toHaveLength(1));
    await answer(asked("event=a")[0], page(["a-1", "a-2"], 40));
    let m1: Promise<void> = Promise.resolve(), m2: Promise<void> = Promise.resolve();
    await act(async () => { m1 = result.current.more(); m2 = result.current.more(); });  // a double tap
    expect(asked("before=40")).toHaveLength(1);
    await answer(asked("before=40")[0], page(["a-2", "a-3"], 20));  // a-2 again (the pages overlapped): listed once
    await act(async () => { await Promise.all([m1, m2]); });
    expect(ids(result)).toEqual(["a-1", "a-2", "a-3"]);

    let m3: Promise<void> = Promise.resolve();
    await act(async () => { m3 = result.current.more(); });
    await rerender({ event: "b" });
    await waitFor(() => expect(asked("event=b")).toHaveLength(1));
    await answer(asked("event=b")[0], page(["b-1"]));
    await answer(asked("before=20")[0], page(["a-4"]));  // the old list's next page arrives after the filters changed
    await act(async () => { await m3; });
    expect(ids(result)).toEqual(["b-1"]);
  });

  test("a refresh that fails empties the list and shows why; a superseded failure shows nothing", async () => {
    const { result } = await renderHook(() => usePaged("/api/admin/audit", { event: "a" }));
    await waitFor(() => expect(asked("event=a")).toHaveLength(1));
    await answer(asked("event=a")[0], page(["a-1"]));
    let first: Promise<void> = Promise.resolve(), second: Promise<void> = Promise.resolve();
    await act(async () => { first = result.current.reload(); second = result.current.reload(); });
    const [one, two] = asked("event=a").slice(1);
    await act(async () => { one.reject(new Error("older refresh failed")); await Promise.resolve(); });
    await answer(two, page(["a-fresh"]));
    await act(async () => { await Promise.all([first, second]); });
    expect(ids(result)).toEqual(["a-fresh"]);
    expect(result.current.error).toBeNull();

    let third: Promise<void> = Promise.resolve();
    await act(async () => { third = result.current.reload(); });
    await act(async () => { asked("event=a")[3].reject(new Error("The server is not answering.")); await Promise.resolve(); });
    await act(async () => { await third; });
    expect(ids(result)).toEqual([]);
    expect(result.current.error).toBe("The server is not answering.");
  });

  test("changing the filters empties the list and stops the spinner belonging to a load that was left behind", async () => {
    const { result, rerender } = await renderHook(({ event }: { event: string }) => usePaged("/api/admin/audit", { event }), { initialProps: { event: "a" } });
    await waitFor(() => expect(asked("event=a")).toHaveLength(1));
    await answer(asked("event=a")[0], page(["a-1", "a-2"], 40));
    expect(result.current.loading).toBe(false);
    let slowRefresh: Promise<void> = Promise.resolve(), slowMore: Promise<void> = Promise.resolve();
    await act(async () => { slowRefresh = result.current.reload(); });           // a refresh that will answer late
    expect(result.current.loading).toBe(true);
    await rerender({ event: "b" });                                               // the filters change under it
    expect(ids(result)).toEqual([]);                                              // the old rows are gone at once
    expect(result.current.next).toBeNull();                                       // and so is the old "more" cursor
    await waitFor(() => expect(asked("event=b")).toHaveLength(1));
    await answer(asked("event=b")[0], page(["b-1"], 30));
    expect(result.current.loading).toBe(false);                                   // not held on by the refresh left behind
    expect(ids(result)).toEqual(["b-1"]);
    await act(async () => { slowMore = result.current.more(); });                 // Load more works on the new list straight away
    expect(asked("event=b").filter((w) => w.path.includes("before=30"))).toHaveLength(1);
    await answer(asked("event=a")[1], page(["a-late"]));                          // the old refresh finally answers
    await act(async () => { await slowRefresh; });
    expect(ids(result)).toEqual(["b-1"]);
    expect(result.current.loading).toBe(true);                                    // still loading: the new list's own "more"
    await answer(asked("before=30")[0], page(["b-2"]));
    await act(async () => { await slowMore; });
    expect(ids(result)).toEqual(["b-1", "b-2"]);
    expect(result.current.loading).toBe(false);
  });

  test("a refresh sent after the opening load wins even when the opening load answers last", async () => {
    const { result } = await renderHook(() => usePaged("/api/admin/audit", { event: "a" }));
    await waitFor(() => expect(asked("event=a")).toHaveLength(1));
    let refresh: Promise<void> = Promise.resolve();
    await act(async () => { refresh = result.current.reload(); });   // pressed before the first load came back
    await answer(asked("event=a")[1], page(["newer"]));
    await answer(asked("event=a")[0], page(["older"]));              // the opening load answers afterwards
    await act(async () => { await refresh; });
    expect(ids(result)).toEqual(["newer"]);
    expect(result.current.loading).toBe(false);
  });
});
