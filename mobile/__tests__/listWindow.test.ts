/** A long list read as it is scrolled (#1444): no row is dropped, repeated or out of date when the list changes between two reads. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { useFeedDeadlines } from "@/src/redesign/give/feedDeadlines";
import { useListWindow } from "@/src/redesign/submissions/useListWindow";

type Body = { offset: number; limit: number; q?: string; snapshot?: boolean };
const mockFetch = jest.fn<(path: string, init: { body: string }) => Promise<unknown>>();
let mockUpdate: (version: string) => void;
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: { body: string }) => mockFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: (fn: typeof mockUpdate) => { mockUpdate = fn; } }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); } };
});

let cars: string[];
let version: string | null;
const answer = ({ offset, limit }: Body) => ({ submissions: cars.slice(offset, offset + limit).map(id => ({ id })),
  total: cars.length, next_offset: offset + limit < cars.length ? offset + limit : null, change_version: version });
const asked = () => mockFetch.mock.calls.map(([, init]) => JSON.parse(init.body) as Body);
const reads = () => asked().map(({ offset, limit }) => [offset, limit]);

beforeEach(() => {
  cars = Array.from({ length: 450 }, (_, i) => `car${i}`);
  version = "a.1";
  mockFetch.mockReset().mockImplementation(async (_, init) => answer(JSON.parse(init.body)));
});

async function open() {
  const hook = await renderHook(() => useListWindow("/api/list", { bucket: "pending" }, { again: { snapshot: true } }));
  await act(async () => {});
  const ids = () => hook.result.current.data?.submissions.map(row => row.id);
  const more = () => act(async () => { hook.result.current.more?.(); hook.result.current.more?.(); });
  return { hook, ids, more };
}

it("reads the list to its end, each car once", async () => {
  const { hook, ids, more } = await open();
  expect(ids()).toEqual(cars.slice(0, 40));
  while (hook.result.current.more) await more();
  expect(ids()).toEqual(cars);
  expect(reads()).toEqual(Array.from({ length: 12 }, (_, i) => [i * 40, 40])); // two calls at once ask once
  expect(asked().map(({ snapshot }) => snapshot)).toEqual([undefined, ...Array(11).fill(true)]);
});

it.each([["added", () => { cars.unshift("new"); }], ["removed", () => { cars.splice(3, 1); }],
  ["moved", () => { cars.push(...cars.splice(0, 1)); }]])("reads all of it again when a car was %s since the last page", async (_, change) => {
  const { ids, more } = await open();
  change();
  version = "a.2";
  await more();
  expect(ids()).toEqual(cars.slice(0, 80));
  expect(reads()).toEqual([[0, 40], [40, 40], [0, 80]]);
});

it("refreshes as far as it was read, in the server's largest pages, and never joins two states of the list", async () => {
  const { hook, ids, more } = await open();
  for (let i = 0; i < 6; i++) await more();
  mockFetch.mockClear();
  cars.unshift("new");
  version = "a.2";
  await act(async () => mockUpdate("a.2"));
  expect(reads()).toEqual([[0, 200], [200, 80]]);
  expect(ids()).toEqual(cars.slice(0, 280));

  mockFetch.mockImplementationOnce(async (_, init) => {
    const first = answer(JSON.parse(init.body));
    cars.unshift("newer");
    version = "a.4";
    return first;
  });
  await act(async () => mockUpdate("a.3"));
  expect(ids()).toEqual(cars.slice(1, 201)); // the first page whole; the rest follows on scrolling
  await act(async () => { hook.result.current.more?.(); });
  expect(ids()).toEqual(cars.slice(0, 240));
});

it.each(["a.1", null])("keeps the rows when the next ones fail, says so, and Retry brings them (version %s)", async (now) => {
  version = now;
  const { hook, ids, more } = await open();
  mockFetch.mockRejectedValueOnce(new Error("offline"));
  await more();
  expect(ids()).toEqual(cars.slice(0, 40));
  expect(hook.result.current.error).toBe("offline");
  await act(async () => hook.result.current.reload());
  expect(hook.result.current.error).toBeNull();
  expect(ids()).toEqual(cars.slice(0, 80));
  mockFetch.mockClear();
  await act(async () => hook.result.current.reload());
  expect(reads()).toEqual([[0, 80]]); // no further than it had come
});

it("reads the pages together when versions are unknown, so a car that moved is neither lost nor repeated", async () => {
  version = null;
  cars = cars.slice(0, 100);
  const { hook, ids, more } = await open();
  cars.push(...cars.splice(0, 1));
  while (hook.result.current.more) await more();
  expect(ids()).toEqual(cars);
  expect(new Set(ids()).size).toBe(hook.result.current.data?.total);
  expect(reads()).toEqual([[0, 40], [0, 80], [0, 120]]);
});

it("says the list is incomplete when it is too long for one read and versions are unknown, until Retry can prove it", async () => {
  const { hook, ids, more } = await open();
  for (let i = 0; i < 4; i++) await more();
  version = null;
  await more();
  expect(hook.result.current.error).toBe("Couldn't load the whole list.");
  expect(ids()).toEqual(cars.slice(0, 200));
  await act(async () => hook.result.current.reload());
  expect(hook.result.current.error).toBe("Couldn't load the whole list.");
  version = "a.1";
  await act(async () => hook.result.current.reload());
  expect(hook.result.current.error).toBeNull();
  expect(ids()).toEqual(cars.slice(0, 240));
});

it("reads the pages together when time alone moved a car between them", async () => {
  let changes_at = "2026-12-10T10:00:00Z";
  mockFetch.mockImplementation(async (_, init) => ({ ...answer(JSON.parse(init.body)), changes_at }));
  const { ids, more } = await open();
  cars.push(...cars.splice(0, 1));
  changes_at = "2026-12-10T11:00:00Z";
  await more();
  expect(ids()).toEqual(cars.slice(0, 80));
});

it("shows nothing of another search's answer", async () => {
  const { hook, ids } = await open();
  await act(async () => { hook.result.current.setQ("polo"); });
  expect(ids()).toBeUndefined();
  expect(hook.result.current.last?.submissions).toHaveLength(40);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 260)); });
  expect(asked().at(-1)).toMatchObject({ q: "polo", offset: 0 });
  expect(ids()).toEqual(cars.slice(0, 40));
});

it("reads cover deadlines again when the next one changes group, then once a minute until it has", async () => {
  mockFetch.mockImplementation(async (_, init) => ({ ...answer(JSON.parse(init.body)), submissions: [], changes_at: "2026-12-10T10:00:00Z" }));
  const at = Date.parse("2026-12-10T10:00:00Z");
  const { rerender } = await renderHook(({ now }: { now: number }) => useFeedDeadlines(false, "standing", now), { initialProps: { now: at - 1 } });
  await act(async () => {});
  expect(mockFetch.mock.calls[0][0]).toBe("/api/cover/deadlines");
  for (const [now, times] of [[at - 1, 1], [at, 2], [at, 2], [at + 60_000, 3]]) {
    await rerender({ now });
    await act(async () => {});
    expect(mockFetch).toHaveBeenCalledTimes(times);
  }
});
