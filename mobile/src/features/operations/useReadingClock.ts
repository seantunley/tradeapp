import { useLayoutEffect, useState } from "react";

// Only the clock labels display seconds. A wall needs a new time sample when
// a reading crosses a freshness boundary, including on resume from sleep.
export function useReadingClock(primary: number | null, db: number | null = null, edge: number | null = null) {
  const [sample, setSample] = useState(Date.now);
  useLayoutEffect(() => {
    const deadlines = [primary, db, edge].filter((at): at is number => at != null && Number.isFinite(at));
    if (!deadlines.length) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const now = Date.now();
      if (deadlines.some(at => (now > at) !== (sample > at))) {
        setSample(now);
        return;
      }
      // Preserve the five-second check for system clock changes. Wake sooner
      // for the first millisecond beyond a deadline (the limit is inclusive).
      const next = Math.min(...deadlines.filter(at => at >= now));
      timer = setTimeout(check, Math.min(5000, next - now + 1));
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [primary, db, edge, sample]);
  return sample;
}

export function useSnapshotStale(receivedAt: number | null, manual: boolean) {
  const deadline = receivedAt ? receivedAt + (manual ? 300000 : 120000) : null;
  const now = useReadingClock(deadline);
  return deadline == null || now > deadline;
}
