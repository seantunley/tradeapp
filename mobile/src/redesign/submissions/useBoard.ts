/** Submissions for the current dealership, with refresh and retry scoped to that dealership. */
import { useMemo, useState } from "react";

import { readMyVehicles, VEHICLES } from "./readMyVehicles";
import { useScopedLoad } from "../useScopedLoad";
import { useListPages } from "./useListPages";
import { card, type Filter } from "./board";

export function useBoard(filter: Filter = "all", customOrder = false) {
  const [q, setQ] = useState("");
  // The full search and alternative sorts need the whole window. Never send a VIN or plate in a query.
  const path = customOrder || q.trim() ? VEHICLES : `${VEHICLES}&worklist=1&outcome=${filter}`;
  const load = useScopedLoad(async (signal, auto) => {
    const result = await readMyVehicles(signal, auto, path);
    return { path, rows: result.submissions.filter(row => !row.retracted), cut: result.truncated,
      version: result.changeVersion, facets: result.facets, next: result.next ?? null };
  }, {
    requestKey: path, key: () => path,
    watch: true, skipUnchanged: true, clearOnDenied: true, versionOf: result => result.version,
  });
  const data = load.data?.path === path ? load.data : null;
  const pages = useListPages(data, load.reload);
  const cards = useMemo(() => pages.rows.filter(row => !row.retracted).map(card), [pages.rows]);
  return { ...pages, loading: !data && !load.error, error: load.error, reload: load.reload,
    hasData: !!data && !pages.denied, cards, q, setQ, cut: data?.cut ?? false, facets: pages.denied ? undefined : data?.facets };
}

export type Board = ReturnType<typeof useBoard>;
