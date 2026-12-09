import { afterEach, expect, jest, test } from "@jest/globals";
import { SessionReadStore, READ_MAX_AGE_MS, READ_MAX_ENTRIES, READ_FRESH_MS, READ_MAX_ENTRY_BYTES, READ_MAX_TOTAL_BYTES } from "@/src/redesign/sessionReadStore";
afterEach(() => { jest.useRealTimers(); });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

test("identical reads share a flight; one departing consumer does not cancel the other", async () => {
  const store = new SessionReadStore<number>();
  const d = deferred<number>(), a = new AbortController(), b = new AbortController();
  let upstream: AbortSignal | undefined;
  const load = jest.fn((signal: AbortSignal) => { upstream = signal; return d.promise; });
  const one = store.read("a", load, a.signal), two = store.read("a", load, b.signal);
  await Promise.resolve();
  a.abort();
  await expect(one).rejects.toMatchObject({ name: "AbortError" });
  expect(upstream?.aborted).toBe(false);
  d.resolve(42);
  await expect(two).resolves.toBe(42);
  await expect(store.read("a", load)).resolves.toBe(42);
  expect(load).toHaveBeenCalledTimes(1);
  store.clear();
});

test("clearing all entries aborts old session work and cannot publish its late response", async () => {
  const store = new SessionReadStore<number>();
  const d = deferred<number>();
  const old = store.read("g1/a", () => d.promise);
  await Promise.resolve();
  store.clear();
  await expect(old).rejects.toMatchObject({ name: "AbortError" });
  d.resolve(1);
  await expect(store.read("g2/a", async () => 2)).resolves.toBe(2);
  expect(store.peek("g1/a")).toBeNull();
  store.clear();
});

test("last consumer cancellation aborts upstream and later reads can retry", async () => {
  const store = new SessionReadStore<number>();
  const d = deferred<number>(), a = new AbortController();
  let upstream: AbortSignal | undefined;
  const result = store.read("a", (signal) => { upstream = signal; return d.promise; }, a.signal);
  await Promise.resolve();
  a.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(upstream?.aborted).toBe(true);
  d.resolve(1);
  await expect(store.read("a", async () => 3)).resolves.toBe(3);
  expect(store.peek("a")?.value).toBe(3);
  store.clear();
});

test("refusal evicts data, transient failure retries and hard expiry removes snapshots", async () => {
  jest.useFakeTimers();
  const store = new SessionReadStore<number>();
  await store.read("a", async () => 1);
  await jest.advanceTimersByTimeAsync(READ_FRESH_MS);
  await expect(store.read("a", async () => { throw new Error("offline"); })).rejects.toThrow("offline");
  expect(store.peek("a")?.value).toBe(1);
  await expect(store.read("a", async () => { throw Object.assign(new Error("denied"), { status: 403 }); }, undefined, true)).rejects.toThrow("denied");
  expect(store.peek("a")).toBeNull();
  await store.read("a", async () => 2);
  await jest.advanceTimersByTimeAsync(READ_MAX_AGE_MS);
  expect(store.peek("a")).toBeNull();
  store.clear();
});

test("LRU is bounded and distinct resource keys are never merged", async () => {
  const store = new SessionReadStore<number>();
  for (let i = 0; i <= READ_MAX_ENTRIES; i++) await store.read(String(i), async () => i);
  expect(store.peek("0")).toBeNull();
  expect(store.peek(String(READ_MAX_ENTRIES))?.value).toBe(READ_MAX_ENTRIES);
  store.clear();
});

test("oversized primary results are returned but never retained; aggregate budget evicts older snapshots", async () => {
  const store = new SessionReadStore<string>();
  const oversized = "x".repeat(READ_MAX_ENTRY_BYTES);
  await expect(store.read("large", async () => oversized)).resolves.toBe(oversized);
  expect(store.peek("large")).toBeNull();
  const value = "x".repeat(READ_MAX_ENTRY_BYTES / 2 - 10);
  const count = Math.floor(READ_MAX_TOTAL_BYTES / READ_MAX_ENTRY_BYTES);
  for (let i = 0; i <= count; i++) await store.read(String(i), async () => value);
  expect(store.peek("0")).toBeNull();
  expect(store.peek(String(count))?.value).toBe(value);
  store.clear();
});

test("expiry is measured from upstream start and record disappearance clears retained data", async () => {
  jest.useFakeTimers();
  const store = new SessionReadStore<number>();
  const d = deferred<number>();
  const pending = store.read("a", () => d.promise);
  await jest.advanceTimersByTimeAsync(READ_MAX_AGE_MS - 100);
  d.resolve(42);
  await pending;
  expect(store.peek("a")?.value).toBe(42);
  await jest.advanceTimersByTimeAsync(100);
  expect(store.peek("a")).toBeNull();
  await store.read("a", async () => 1);
  await expect(store.read("a", async () => { throw Object.assign(new Error("gone"), { status: 404 }); }, undefined, true)).rejects.toThrow("gone");
  expect(store.peek("a")).toBeNull();
  store.clear();
});
