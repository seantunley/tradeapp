/** Bounded in-memory read store. All keys are supplied by a trusted resource adapter, never a raw URL.
 * An entry may hold one upstream request, with independent cancellation per consumer.
 * No persistent storage, authorization decisions or mutation requests belong here.
 */
export const READ_FRESH_MS = 15_000;
export const READ_MAX_AGE_MS = 120_000;
export const READ_MAX_ENTRIES = 8;
export type ReadSnapshot<T> = Readonly<{ value: T; at: number }>;
type Flight<T> = { controller: AbortController; promise: Promise<T>; consumers: number };
type Entry<T> = { dirty?: boolean; snapshot: ReadSnapshot<T> | null; flight?: Flight<T>; expiry?: ReturnType<typeof setTimeout> };

export function readCancelled() {
  return Object.assign(new Error("Read cancelled"), { name: "AbortError", cancelled: true });
}

export class SessionReadStore<T> {
  private entries = new Map<string, Entry<T>>();
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  private notify() { this.listeners.forEach((fn) => fn()); }
  peek(key: string): ReadSnapshot<T> | null {
    const snapshot = this.entries.get(key)?.snapshot ?? null;
    return snapshot && Date.now() - snapshot.at < READ_MAX_AGE_MS ? snapshot : null;
  }
  private drop(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    if (entry.expiry) clearTimeout(entry.expiry);
    entry.snapshot = null;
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
      const flight: Flight<T> = { controller, consumers: 0, promise: Promise.resolve().then(() => {
        if (controller.signal.aborted) throw readCancelled();
        return load(controller.signal);
      }).then((value) => {
        if (controller.signal.aborted || this.entries.get(key) !== e || e.flight !== flight) throw readCancelled();
        if (e.expiry) clearTimeout(e.expiry);
        e.dirty = false;
        e.snapshot = { value, at: Date.now() };
        e.expiry = setTimeout(() => {
          e.expiry = undefined;
          e.snapshot = null;
          if (!e.flight && this.entries.get(key) === e) this.entries.delete(key);
          this.notify();
        }, READ_MAX_AGE_MS);
        this.notify();
        return value;
      }).catch((error) => {
        if (this.entries.get(key) === e && e.flight === flight && (error?.status === 401 || error?.status === 403)) {
          if (e.expiry) clearTimeout(e.expiry);
          e.expiry = undefined;
          e.snapshot = null;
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
