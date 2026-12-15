import { useCallback, useState } from "react";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";

export type Lazy<T> = { value: T | null; loading: boolean; failed: boolean; reload: () => void };

/**
 * One read, made once its tab has been opened (`wanted`) and kept while the car stays open. Nothing is read before
 * then, and nothing polls: the speed-and-cost rule for the car page's heavy parts (records, history, panel photos).
 * `reload` reads again after the admin changed something (a read not yet wanted stays unread).
 * `read` must be a stable function (declared outside the component).
 */
export function useLazyRead<T>(path: string | null, wanted: boolean, read: (raw: any) => T): Lazy<T> {
  const [done, setDone] = useState<{ path: string; value: T | null; failed: boolean } | null>(null);
  const [round, setRound] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `round` asks for the same read again
  const request = useCallback(async () => (wanted && path ? ({ path, raw: await apiFetch(path) }) : null), [wanted, path, round]);
  useLoadOnOpen(request, {
    apply: (r) => { if (r) setDone({ path: r.path, value: read(r.raw), failed: false }); },
    fail: () => { if (path) setDone({ path, value: null, failed: true }); },
  });
  const reload = useCallback(() => setRound((n) => n + 1), []);
  const mine = done && done.path === path ? done : null;
  return { value: mine?.value ?? null, failed: !!mine?.failed, loading: wanted && !!path && !mine, reload };
}
