import { useEffect, useState } from "react";
import { useScopedLoad } from "../useScopedLoad";
import type { TableSort } from "../Table";
import { readDealerList } from "./listThumbnails";
import type { Filter, Row } from "./board";

type Options = { outcome: Filter; sort?: TableSort; history?: boolean; start?: string; end?: string };
export const VEHICLE_PAGE = "/api/vehicle-page";

/** A page replaces its predecessor. Search terms are private, in-memory request keys, never URLs. */
export function useListPages({ outcome, sort, history = false, start, end }: Options) {
  const [q, setText] = useState("");
  const term = q.trim();
  const [settled, setSettled] = useState("");
  const setQ = (value: string) => {
    setText(value);
    if (!value.trim()) setSettled("");
  };
  useEffect(() => {
    if (!term) return;
    const timer = setTimeout(() => setSettled(term), 250);
    return () => clearTimeout(timer);
  }, [term]);

  const query = { history, outcome, start, end, q: settled, sort: sort?.key, direction: sort?.dir };
  const key = JSON.stringify(query);
  const [position, setPosition] = useState({ key, offset: 0 });
  const offset = position.key === key ? position.offset : 0;
  if (position.key !== key) setPosition({ key, offset });
  const body = JSON.stringify({ ...query, offset });
  const load = useScopedLoad(async signal => {
    const page = await readDealerList(VEHICLE_PAGE, "front_photo", signal, "shared", body);
    return { body, rows: page.submissions as Row[], total: page.total as number, limit: page.limit as number,
      facets: page.facets as Record<Filter, number>, next: page.next_offset as number | null,
      version: page.change_version as string | null };
  }, { requestKey: body, key: () => body, watch: !history, skipUnchanged: true, clearOnDenied: true,
    versionOf: result => result.version });
  const pending = term !== settled;
  const data = !pending && load.data?.body === body ? load.data : null;
  const limit = data?.limit ?? 40;
  const total = data?.total ?? 0;
  // A refresh can remove the entire last page.
  if (data && offset && offset >= total) setPosition({ key, offset: 0 });
  const error = pending ? null : load.error;
  return { q, setQ, data, query, loading: !data && !error, error, reload: load.reload,
    offset, total, limit,
    previous: offset ? () => setPosition({ key, offset: Math.max(0, offset - limit) }) : undefined,
    more: data?.next != null ? () => setPosition({ key, offset: data.next! }) : undefined };
}
