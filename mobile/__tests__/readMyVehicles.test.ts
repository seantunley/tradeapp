import { beforeEach, expect, it, jest } from "@jest/globals";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { readMyVehicles } from "@/src/redesign/submissions/readMyVehicles";

let mockWriteVersion = 0;
const mockRequests: { signal: AbortSignal; answer: (data: unknown) => void }[] = [];
jest.mock("@/src/api", () => ({
  get committedWriteVersion() { return mockWriteVersion; },
  apiFetch: (_path: string, { signal }: { signal: AbortSignal }) =>
    new Promise(resolve => mockRequests.push({ signal, answer: resolve })),
}));

beforeEach(() => { mockRequests.length = 0; bumpAuthGeneration(); });
const read = () => readMyVehicles(new AbortController().signal, true);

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
