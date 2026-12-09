/** Bounded in-memory read store. All keys are supplied by a trusted resource adapter, never a raw URL.
 * An entry may hold one upstream request, with independent cancellation per consumer.
 * No persistent storage, authorization decisions or mutation requests belong here.
 */
export const READ_FRESH_MS = 15_000;
export const READ_MAX_AGE_MS = 120_000;
export const READ_MAX_ENTRIES = 8;
// Conservative serialized UTF-16 storage estimate, not JS heap measurement.
export const READ_MAX_ENTRY_BYTES = 8 * 1024 * 1024;
export const READ_MAX_TOTAL_BYTES = 24 * 1024 * 1024;
export const DETAIL_MAX_ENTRY_BYTES = 512 * 1024;
function retainedBytes(value: unknown): number {
  try { return (JSON.stringify(value)?.length ?? Infinity) * 2; } catch { return Infinity; }
}
export type ReadSnapshot<T> = Readonly<{ value: T; at: number }>;
type Flight<T> = { controller: AbortController; promise: Promise<T>; consumers: number };
type Entry<T> = { dirty?: boolean; bytes?: number; snapshot: ReadSnapshot<T> | null; flight?: Flight<T>; expiry?: ReturnType<typeof setTimeout> };

export function readCancelled() {
  return Object.assign(new Error("Read cancelled"), { name: "AbortError", cancelled: true });
}

export class SessionReadStore<T> {
  private entries = new Map<string, Entry<T>>();
  constructor(private readonly entryLimit = READ_MAX_ENTRY_BYTES, private readonly totalLimit = READ_MAX_TOTAL_BYTES) {}
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  private notify() { this.listeners.forEach((fn) => fn()); }
  private clearSnapshot(e: Entry<T>) {
    if (e.expiry) clearTimeout(e.expiry);
    e.expiry = undefined;
    e.snapshot = null;
    e.bytes = 0;
  }
  private retain(key: string, e: Entry<T>, value: T, started: number) {
    this.clearSnapshot(e);
    const bytes = retainedBytes(value);
    const age = Date.now() - started;
    if (bytes > this.entryLimit || bytes > this.totalLimit) {
      this.notify();
      throw new Error("Response exceeds the safe retained-data limit. Narrow the view or retry.");
    }
    if (age >= READ_MAX_AGE_MS) {
      this.notify();
      throw readCancelled();
    }
    let total = [...this.entries.values()].reduce((n, entry) => n + (entry.bytes ?? 0), 0);
    for (const [other, entry] of this.entries) {
      if (total + bytes <= this.totalLimit) break;
      if (other === key || !entry.snapshot) continue;
      total -= entry.bytes ?? 0;
      this.clearSnapshot(entry); // do not cancel another consumer's pending request
      if (!entry.flight) this.entries.delete(other);
    }
    if (total + bytes > this.totalLimit) throw new Error("Read retention capacity exceeded. Retry.");
    e.bytes = bytes;
    e.snapshot = { value, at: started };
    e.expiry = setTimeout(() => {
      this.clearSnapshot(e);
      if (!e.flight && this.entries.get(key) === e) this.entries.delete(key);
      this.notify();
    }, READ_MAX_AGE_MS - age);
  }
  peek(key: string): ReadSnapshot<T> | null {
    const snapshot = this.entries.get(key)?.snapshot ?? null;
    return snapshot && Date.now() - snapshot.at < READ_MAX_AGE_MS ? snapshot : null;
  }
  private drop(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.clearSnapshot(entry);
    entry.flight?.controller.abort();
  }
  invalidate(key: string) { this.drop(key); this.notify(); }
  clear() { for (const key of this.entries.keys()) this.drop(key); this.notify(); }
  /** Keep the last authorized value, but never publish a read begun before an invalidation. */
  markStale(matches: (key: string) => boolean = () => true) {
    for (const [key, e] of this.entries) {
      if (!matches(key)) continue;
      e.dirty = true;
      const flight = e.flight;
      e.flight = undefined;
      flight?.controller.abort();
    }
    this.notify();
  }

  read(key: string, load: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal, force = false): Promise<T> {
    if (signal?.aborted) return Promise.reject(readCancelled());
    let entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
      if (!force && !entry.dirty && entry.snapshot && Date.now() - entry.snapshot.at < READ_FRESH_MS) {
        return Promise.resolve(entry.snapshot.value);
      }
    } else {
      if (this.entries.size >= READ_MAX_ENTRIES) {
        const idle = [...this.entries].find(([, e]) => !e.flight);
        if (!idle) return Promise.reject(new Error("Too many concurrent list reads"));
        this.drop(idle[0]); this.notify();
      }
      entry = { snapshot: null };
      this.entries.set(key, entry);
    }
    const e = entry;
    if (!e.flight) {
      const controller = new AbortController();
      const started = Date.now();
      const flight: Flight<T> = { controller, consumers: 0, promise: Promise.resolve().then(() => {
        if (controller.signal.aborted) throw readCancelled();
        return load(controller.signal);
      }).then((value) => {
        if (controller.signal.aborted || this.entries.get(key) !== e || e.flight !== flight) throw readCancelled();
        e.dirty = false;
        this.retain(key, e, value, started);
        this.notify();
        return value;
      }).catch((error) => {
        if (this.entries.get(key) === e && e.flight === flight && [401, 403, 404].includes(error?.status)) {
          this.clearSnapshot(e);
          this.notify();
        }
        throw error;
      }).finally(() => {
        if (e.flight === flight) e.flight = undefined;
        if (!e.snapshot && this.entries.get(key) === e && !e.flight) this.entries.delete(key);
      }) };
      e.flight = flight;
      void flight.promise.catch(() => {});
    }
    const flight = e.flight;
    flight.consumers++;
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        signal?.removeEventListener("abort", abort);
        flight.controller.signal.removeEventListener("abort", abort);
        flight.consumers--;
        fn();
        if (!flight.consumers && e.flight === flight) {
          e.flight = undefined;
          flight.controller.abort();
          if (!e.snapshot && this.entries.get(key) === e) this.entries.delete(key);
        }
      };
      const abort = () => finish(() => reject(readCancelled()));
      signal?.addEventListener("abort", abort);
      flight.controller.signal.addEventListener("abort", abort);
      if (signal?.aborted || flight.controller.signal.aborted) { abort(); return; }
      flight.promise.then((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)));
    });
  }
}
