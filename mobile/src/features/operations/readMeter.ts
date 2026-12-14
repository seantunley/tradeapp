/** Optional, in-memory diagnostic for this console session. No paths, records or identities are stored. */
export type ReadStats = { reads: number; failed: number; ms: number; bytes: number; sized: number };
export class ReadMeter {
  active = false;
  totals = new Map<string, ReadStats>();
  private generation = 0;
  private watchers = new Set<() => void>();
  subscribe = (notify: () => void) => {
    this.watchers.add(notify);
    return () => {
      this.watchers.delete(notify);
    };
  };
  toggle() {
    this.active = !this.active;
    this.generation++;
    if (this.active) this.totals.clear();
    this.watchers.forEach((fn) => fn());
  }
  async track<T>(view: string, read: () => Promise<T>): Promise<T> {
    if (!this.active) return read();
    const gen = this.generation;
    const start = Date.now();
    let value: T | undefined;
    let ok = false;
    try {
      value = await read();
      ok = true;
      return value;
    } finally {
      if (gen === this.generation) {
        const elapsed = Math.max(0, Date.now() - start);
        const row = this.totals.get(view) ?? { reads: 0, failed: 0, ms: 0, bytes: 0, sized: 0 };
        row.reads++;
        row.ms += elapsed;
        if (!ok) row.failed++;
        if (ok && typeof TextEncoder !== "undefined") {
          try {
            row.bytes += new TextEncoder().encode(JSON.stringify(value)).length;
            row.sized++;
          } catch {
            // Byte size is optional. A platform limitation must never fail the read.
          }
        }
        this.totals.set(view, row);
        this.watchers.forEach((fn) => fn());
      }
    }
  }
}

export type MeterScope = { meter: ReadMeter; view: string };
export function trackRead<T>(scope: MeterScope | undefined, read: () => Promise<T>) {
  return scope ? scope.meter.track(scope.view, read) : read();
}
