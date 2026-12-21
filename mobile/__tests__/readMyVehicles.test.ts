import { beforeEach, expect, it, jest } from "@jest/globals";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { readDealerList } from "@/src/redesign/submissions/listThumbnails";
import { readMyVehicles } from "@/src/redesign/submissions/readMyVehicles";

let mockWriteVersion = 0;
const mockRequests: { signal: AbortSignal; accept: string; answer: (data: unknown) => void }[] = [];
jest.mock("@/src/api", () => ({
  get committedWriteVersion() { return mockWriteVersion; },
  apiFetch: (_path: string, { signal, headers }: { signal: AbortSignal; headers: { Accept: string } }) =>
    new Promise(resolve => mockRequests.push({ signal, accept: headers.Accept, answer: resolve })),
}));

beforeEach(() => { mockRequests.length = 0; bumpAuthGeneration(); });
const read = () => readMyVehicles(new AbortController().signal, true);
const desk = () => readDealerList("/api/trading-desk/receiving", "thumbnail", new AbortController().signal);
const prefix = "application/json; thumbs=v1";
const key = "a".repeat(32);
const image = "data:image/jpeg;base64,YQ==";

it("reuses only confirmed images, with fresh list fields and no image after removal", async () => {
  const first = read();
  expect(mockRequests[0].accept).toBe(prefix);
  mockRequests[0].answer({ submissions: [{ id: "1", front_photo: image, thumbnail_key: key, cover_count: 1 }] });
  expect((await first).submissions).toEqual([{ id: "1", front_photo: image, cover_count: 1 }]);
  const next = read();
  expect(mockRequests[1].accept).toBe(prefix + "." + key);
  mockRequests[1].answer({ submissions: [{ id: "1", front_photo: null, thumbnail_key: key, cover_count: 2 }], change_version: "new" });
  expect(await next).toEqual({ submissions: [{ id: "1", front_photo: image, cover_count: 2 }], truncated: false, changeVersion: "new" });
  const removed = read();
  mockRequests[2].answer({ submissions: [{ id: "1", front_photo: null }] });
  expect((await removed).submissions).toEqual([{ id: "1", front_photo: null }]);
});

it("uses the offered images for a delayed desk page even after eviction and bounds the next header", async () => {
  const first = desk();
  mockRequests[0].answer({ submissions: [{ id: "1", thumbnail: image, thumbnail_key: key }] });
  await first;
  const delayed = desk();
  const batch = read();
  mockRequests[2].answer({ submissions: Array.from({ length: 96 }, (_, i) => ({
    id: String(i + 2), front_photo: image, thumbnail_key: i.toString(16).padStart(32, "0"),
  })) });
  await batch;
  const bounded = read();
  expect(mockRequests[3].accept).toHaveLength(prefix.length + 96 * 33);
  expect(mockRequests[3].accept).not.toContain(key);
  mockRequests[3].answer([]);
  await bounded;
  mockRequests[1].answer({ submissions: [{ id: "1", thumbnail: null, thumbnail_key: key }], next: null });
  expect(await delayed).toEqual({ submissions: [{ id: "1", thumbnail: image }], next: null });
});

it("shares the 4 MiB limit with other pages and lends unused space back to Waiting", async () => {
  const groups = ["waiting", "given", "declined", "shared"] as const;
  const large = image.padEnd(256 * 1024, "A");
  const page = async (i: number, clear = false) => {
    const result = readDealerList("/list", "thumbnail", new AbortController().signal, groups[i]);
    const request = mockRequests[mockRequests.length - 1];
    request.answer({ submissions: clear ? [] : Array.from({ length: 16 }, (_, j) => ({
      id: String(i * 16 + j), thumbnail: large, thumbnail_key: (i * 16 + j).toString(16).padStart(32, "0"),
    })) });
    await result;
    return request.accept.split(".").length - 1;
  };
  for (const i of [0, 1, 2, 3]) await page(i);
  expect(await Promise.all(groups.map((_, i) => page(i)))).toEqual([10, 2, 2, 2]);
  await page(1, true);
  await page(2, true);
  await page(0);
  expect(await page(0)).toBe(14);
  bumpAuthGeneration();
  for (const i of [0, 1, 2, 3]) expect(await page(i, true)).toBe(0);
});

it("rejects another row's key and clears images and late results on a scope switch", async () => {
  const first = read();
  mockRequests[0].answer({ submissions: [{ id: "1", front_photo: image, thumbnail_key: key }] });
  await first;
  const mismatch = read();
  mockRequests[1].answer({ submissions: [{ id: "2", front_photo: null, thumbnail_key: key }] });
  await expect(mismatch).rejects.toThrow("Unrecognised list thumbnail");
  const late = desk();
  bumpAuthGeneration();
  mockRequests[2].answer({ submissions: [{ id: "1", thumbnail: image, thumbnail_key: key }] });
  await expect(late).rejects.toMatchObject({ name: "AbortError" });
  const switched = read();
  expect(mockRequests[3].accept).toBe(prefix);
  mockRequests[3].answer([]);
  await switched;
});

it("serves a post-save reader from a separate request in the same session", async () => {
  const original = read();
  mockWriteVersion++;
  const later = read(), joined = read();
  expect(mockRequests).toHaveLength(2);
  mockRequests[1].answer([{ id: "updated" }]);
  mockRequests[0].answer([{ id: "original" }]);
  expect((await later).submissions).toEqual([{ id: "updated" }]);
  expect(await joined).toBe(await later);
  expect((await original).submissions).toEqual([{ id: "original" }]);
});

it("allows a board to join a complete read but never gives Home a partial board", async () => {
  const page = () => readMyVehicles(new AbortController().signal, true, "/api/submissions/my?worklist=1");
  const firstPage = page(), home = read(), joined = page();
  expect(mockRequests).toHaveLength(2);
  mockRequests[0].answer({ submissions: [{ id: "one" }], facets: { all: 41 }, next_offset: 40 });
  mockRequests[1].answer({ submissions: [{ id: "one" }, { id: "two" }] });
  expect((await firstPage).next).toBe(40);
  expect((await home).submissions).toHaveLength(2);
  expect(await joined).toBe(await home);
});

it("shares a simultaneous read, delivers large rows, and retains no completed response", async () => {
  const left = read(), right = read();
  expect(mockRequests).toHaveLength(1);
  const rows = [{ license_number: "TEST123", tu_values_trade: 200000, last_cover_activity: "raised", thumbnail: "x".repeat(600000) }];
  mockRequests[0].answer({ submissions: rows, truncated: true, change_version: "e1.aa" });
  expect(await left).toEqual({ submissions: rows, truncated: true, changeVersion: "e1.aa" });
  expect(await right).toBe(await left);
  const next = read();
  expect(mockRequests).toHaveLength(2);
  mockRequests[1].answer([]);
  expect(await next).toEqual({ submissions: [], truncated: false });
});

it("keeps another reader alive on blur and aborts the underlying request when the last one leaves", async () => {
  const a = new AbortController(), b = new AbortController();
  const first = readMyVehicles(a.signal, true), second = readMyVehicles(b.signal, true);
  a.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(mockRequests[0].signal.aborted).toBe(false);
  b.abort();
  await expect(second).rejects.toMatchObject({ name: "AbortError" });
  expect(mockRequests[0].signal.aborted).toBe(true);
  mockRequests[0].answer([]);
});

it("starts new reads after a write or manual refresh and rejects late responses after account changes", async () => {
  const before = read();
  mockWriteVersion++;
  const after = read();
  const forced = readMyVehicles(new AbortController().signal, false);
  bumpAuthGeneration();
  const otherDealer = read();
  expect(mockRequests).toHaveLength(4);
  mockRequests.forEach((request, i) => request.answer([{ id: i }]));
  for (const stale of [before, after, forced]) await expect(stale).rejects.toMatchObject({ name: "AbortError" });
  expect((await otherDealer).submissions).toEqual([{ id: 3 }]);
});

it("reuses an authorised image as a car changes outcome, retaining fresh fields and all buckets", async () => {
  const path = "/api/stats/deal-outcomes/list";
  const report = () => readDealerList(path + "?snapshot=1", "front_photo", new AbortController().signal);
  const initial = readDealerList(path, "front_photo", new AbortController().signal);
  mockRequests[0].answer({ pending: [{ id: "car", thumbnail_key: key, front_photo: image }], deal_done: [], no_deal: [] });
  await initial;
  const moved = report();
  expect(mockRequests[1].accept).toBe(prefix + "." + key);
  mockRequests[1].answer({ pending: [], deal_done: [{ id: "car", thumbnail_key: key, front_photo: null, sold: true }], no_deal: [] });
  expect(await moved).toEqual({ pending: [], deal_done: [{ id: "car", front_photo: image, sold: true }], no_deal: [] });
  const switched = report();
  bumpAuthGeneration();
  mockRequests[2].answer({ pending: [], deal_done: [], no_deal: [] });
  await expect(switched).rejects.toMatchObject({ name: "AbortError" });
});
