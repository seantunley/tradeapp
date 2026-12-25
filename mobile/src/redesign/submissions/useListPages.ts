import { useEffect, useState } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useScopedLoad } from "../useScopedLoad";
import type { TableSort } from "../Table";
import type { Filter, Row } from "./board";

type Options = { outcome: Filter; sort?: TableSort; history?: boolean; finished?: boolean; start?: string; end?: string };
export const VEHICLE_PAGE = "/api/vehicle-page";

/** What is typed, and the term to ask the server for once typing rests. */
export function useSearchTerm() {
  const [q, setText] = useState("");
  const term = q.trim();
  const [settled, setSettled] = useState("");
  const setQ = (value: string) => {
    setText(value.slice(0, 160));
    if (!value.trim()) setSettled("");
  };
  useEffect(() => {
    if (!term) return;
    const timer = setTimeout(() => setSettled(term), 250);
    return () => clearTimeout(timer);
  }, [term]);
  return { q, setQ, term: settled, pending: term !== settled };
}

/** A page replaces its predecessor. Search terms are private, in-memory request keys, never URLs. */
export function useListPages({ outcome, sort, history = false, finished, start, end }: Options) {
  const { q, setQ, term: settled, pending } = useSearchTerm();
  const query = { history, finished, outcome, start, end, q: settled, sort: sort?.key, direction: sort?.dir };
  const key = JSON.stringify(query);
  const [position, setPosition] = useState({ key, offset: 0, revision: 0 });
  const offset = position.key === key ? position.offset : 0;
  if (position.key !== key) setPosition({ ...position, key, offset });
  // A page button starts at the top. Resetting offset on a search must keep the focused phone input mounted.
  const move = (to: number) => setPosition({ key, offset: to, revision: position.revision + 1 });
  // On opening, let a short list bring the visible photos in the same response. Larger pages
  // and older servers still defer them to ListPhoto. Never load a gallery on navigation.
  const opening = !history && !offset && !settled && outcome === "progress";
  const body = JSON.stringify({ ...query, offset, pictures: false, inline_small_page: opening || undefined });
  const load = useScopedLoad(async signal => {
    const page = await apiFetch(VEHICLE_PAGE, { method: "POST", body, signal, generation: authGeneration() });
    return { body, rows: page.submissions as Row[], total: page.total as number, limit: page.limit as number,
      facets: page.facets as Record<Filter, number>, next: page.next_offset as number | null,
      version: page.change_version as string | null };
  }, { requestKey: body, key: () => body, watch: true, channel: history ? "dealer_version" : "version",
    skipUnchanged: true, clearOnDenied: true,
    versionOf: result => result.version });
  const data = !pending && load.data?.body === body ? load.data : null;
  const limit = data?.limit ?? 40;
  const total = data?.total ?? 0;
  // A refresh can remove the entire last page.
  if (data && offset && offset >= total) move(0);
  const error = pending ? null : load.error;
  return { q, setQ, data, query, loading: !data && !error, error, reload: load.reload,
    offset, total, limit, revision: position.revision,
    previous: offset ? () => move(Math.max(0, offset - limit)) : undefined,
    more: data?.next != null ? () => move(data.next!) : undefined };
}
