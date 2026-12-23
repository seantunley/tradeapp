/**
 * A list read as it is scrolled; the server finds, sorts and counts it (#1444). A refresh reads again as far as the
 * list had come. A page read after something changed never joins rows from before it: they are read again together.
 */
import { useRef } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import type { ChangeChannel } from "../useChangeWatch";
import { useScopedLoad } from "../useScopedLoad";
import { useSearchTerm } from "./useListPages";

const PAGE = 40;
const MOST = 200; // the server's limit for one read

type Page<T> = { submissions: T[]; total: number; next_offset: number | null; change_version?: string | null };

/** `again`: sent as well with a read that isn't a visit (a change, a retry, the next rows). */
export function useListWindow<T extends { id: string }, P extends Page<T> = Page<T>>(path: string, query: object,
  { channel, skipUnchanged, watch = true, again }: { channel?: ChangeChannel; skipUnchanged?: boolean; watch?: boolean; again?: object } = {}) {
  const { q, setQ, term, pending } = useSearchTerm();
  const key = JSON.stringify({ ...query, q: term || undefined });
  const growing = useRef(false);

  const read = async (signal: AbortSignal, visit: boolean, held: P | null, target: number): Promise<P & { key: string }> => {
    let list = held;
    do {
      const offset: number = list?.next_offset ?? 0;
      const body = { ...JSON.parse(key), offset, limit: Math.min(MOST, Math.max(PAGE, target - offset)), ...(visit ? {} : again) };
      const page: P = await apiFetch(path, { method: "POST", body: JSON.stringify(body), signal, generation: authGeneration() });
      if (list && (page.change_version !== list.change_version || page.total !== list.total)) {
        if (held) return read(signal, visit, null, target);
        break;
      }
      const seen = new Set(list?.submissions.map(row => row.id));
      list = { ...page, submissions: [...(list?.submissions ?? []), ...page.submissions.filter(row => !seen.has(row.id))] };
    } while (list.next_offset != null && list.next_offset < target);
    return { ...list, key };
  };
  const load = useScopedLoad<P & { key: string }>((signal, visit, _publish, previous) =>
    read(signal, visit, null, previous ? previous.next_offset ?? previous.total : PAGE),
  { requestKey: key, key: () => key, watch, channel, skipUnchanged, clearOnDenied: true, versionOf: page => page.change_version });

  const data = !pending && load.data?.key === key ? load.data : null;
  const error = pending ? null : load.error;
  const next = data?.next_offset;
  return {
    q, setQ, data, last: load.data, error, reload: load.reload,
    more: next == null ? undefined : () => {
      if (growing.current) return;
      growing.current = true;
      load.retryWith(signal => read(signal, false, data, next + PAGE).finally(() => { growing.current = false; }));
    },
  };
}
