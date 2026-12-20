import { useEffect, useRef, useState } from "react";
import { readDealerList } from "@/src/redesign/submissions/listThumbnails";

export type AdminPage<T> = { path: string; rows: T[]; next: number | null; version?: string | null };
type Tail<T> = { first: AdminPage<T>; rows: T[]; next: number | null; busy: boolean; failed: boolean; denied: boolean };

/** More pages belong to the exact first response. A new filter, dealership or refresh discards the tail. */
export function useAdminPages<T extends { id?: string }>(first: AdminPage<T> | null, reload: () => void) {
  const [tail, setTail] = useState<Tail<T> | null>(null);
  if (tail && tail.first !== first) setTail(null);
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => {
    flight.current?.abort();
    flight.current = null;
  }, [first]);
  const active = tail?.first === first ? tail : null;
  const rows = active?.rows ?? first?.rows ?? [];
  const next = active ? active.next : first?.next;
  const more = async () => {
    if (!first || !next || flight.current) return;
    const controller = new AbortController();
    flight.current = controller;
    setTail({ first, rows, next, busy: true, failed: false, denied: false });
    try {
      const data = await readDealerList(`${first.path}&offset=${next}`, "front_photo", controller.signal);
      if (controller.signal.aborted) return;
      const added: T[] = data.submissions;
      const ids = new Set(rows.map(row => row.id));
      if (first.version !== data.change_version || added.some(row => ids.has(row.id))) {
        // A changing queue can shift an offset. Never append a different version or repeat a vehicle.
        setTail({ first, rows, next, busy: false, failed: true, denied: false });
        reload();
        return;
      }
      setTail({ first, rows: rows.concat(added), next: data.next_offset > next ? data.next_offset : null,
        busy: false, failed: false, denied: false });
    } catch (error) {
      if (controller.signal.aborted) return;
      const denied = [401, 403, 404].includes((error as { status?: number })?.status ?? 0);
      setTail({ first, rows: denied ? [] : rows, next, busy: false, failed: true, denied });
    } finally {
      if (flight.current === controller) flight.current = null;
    }
  };
  return { rows, denied: !!active?.denied, onEnd: next && !active?.failed && !active?.busy ? more : undefined,
    more: next ? (active?.denied ? reload : more) : undefined,
    moreLabel: active?.failed ? "Retry loading vehicles" : active?.busy ? "Loading vehicles…" : "Load more vehicles" };
}
