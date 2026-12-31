import type { Entry, Summary } from "./model";

// The shared journal also contains earlier deployments' runs. Only these two
// kinds of run-less events are produced by the Cape Town observer.
export function capeReceipt(e: Entry, now: number) {
  return e.source === "aws" && !e.run && e.result === "passed" &&
    (e.kind === "copy" || e.kind === "restore") &&
    Number.isSafeInteger(e.occurred) && e.occurred > 0 && e.occurred <= now;
}

// Display only. A previous receipt must never repair a failed or missing observation.
export function lastCapeReceipts(s: Summary) {
  const c = s.cape ?? {};
  const valid = (at?: number) => at && at > 0 && at <= s.now ? at : undefined;
  const copy = valid(c.copy), restore = valid(c.restore);
  let previousCopy: Entry | undefined, previousRestore: Entry | undefined;
  if (s.cape && (!copy || !restore)) {
    for (const e of s.history) {
      if (!capeReceipt(e, s.now)) continue;
      if (!copy && e.kind === "copy" && e.occurred > (previousCopy?.occurred ?? 0)) previousCopy = e;
      if (!restore && e.kind === "restore" && e.occurred > (previousRestore?.occurred ?? 0)) previousRestore = e;
    }
  }
  return {
    copy: copy ?? previousCopy?.occurred, restore: restore ?? previousRestore?.occurred,
    media: copy ? c.media : previousCopy?.detail.objects, bytes: copy ? c.bytes : undefined,
    previousCopy: !!previousCopy, previousRestore: !!previousRestore,
  };
}
