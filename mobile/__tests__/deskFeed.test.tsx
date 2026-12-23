/** The Trading desk's lists (#1499): a change reported while a list is being read is read once more, never dropped. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

type Read = { path: string; signal: AbortSignal; resolve: (value: unknown) => void; reject: (error: unknown) => void };
let mockReads: Read[] = [];
let mockBlur: (() => void) | void;
jest.mock("@/src/redesign/submissions/listThumbnails", () => ({
  readDealerList: (path: string, _photo: string, signal: AbortSignal) => new Promise((resolve, reject) => { mockReads.push({ path, signal, resolve, reject }); }),
}));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => { useEffect(() => { mockBlur = fn(); return mockBlur; }, [fn]); } };
});

const { useDeskFeed } = require("@/src/redesign/trading-desk/useDeskFeed");

const page = (price: number, next: object | null = null) => ({ submissions: [{ id: "v" + price }], next, truncated: false });
const open = async () => (await renderHook(() => useDeskFeed("receiving", true))).result as { current: any };
const ids = (result: { current: any }) => result.current.rows.map((row: { id: string }) => row.id);

beforeEach(() => { mockReads = []; });

it("reads once more when changes arrive during a refresh, and shows the newer answer", async () => {
  const result = await open();
  await act(async () => { result.current.refresh(); result.current.refresh(); }); // two changes while the first read runs
  expect(mockReads).toHaveLength(1);
  await act(async () => mockReads[0].resolve(page(1)));
  expect(mockReads).toHaveLength(2);
  expect(result.current.loading).toBe(true);
  await act(async () => mockReads[1].resolve(page(2)));
  expect(ids(result)).toEqual(["v2"]);
  expect(mockReads).toHaveLength(2); // both changes, one more read
  expect(result.current.loading).toBe(false);
});

it("catches a change reported while more vehicles load, and after a failed read", async () => {
  const result = await open();
  await act(async () => mockReads[0].resolve(page(1, { after: "v1" })));
  await act(async () => { result.current.more(); });
  await act(async () => { result.current.refresh(); });
  await act(async () => mockReads[1].resolve(page(2)));
  expect(mockReads).toHaveLength(3);
  await act(async () => { result.current.refresh(); });
  await act(async () => mockReads[2].reject(new Error("offline")));
  expect(mockReads).toHaveLength(4);
  await act(async () => mockReads[3].reject(new Error("offline")));
  expect(mockReads).toHaveLength(4); // no loop
  expect(result.current.error).toBe(true);
});

it("owes nothing once the desk is left", async () => {
  const result = await open();
  await act(async () => { result.current.refresh(); });
  await act(async () => { mockBlur?.(); });
  expect(mockReads[0].signal.aborted).toBe(true);
  await act(async () => mockReads[0].resolve(page(1)));
  expect(mockReads).toHaveLength(1);
});
