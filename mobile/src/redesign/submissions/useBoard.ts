/** Submissions for the current dealership, with refresh and retry scoped to that dealership. */
import { useMemo, useState } from "react";

import { readMyVehicles } from "./readMyVehicles";
import { useScopedLoad } from "../useScopedLoad";
import { card } from "./board";

async function loadBoard(signal: AbortSignal, auto: boolean) {
  const result = await readMyVehicles(signal, auto);
  return { rows: result.submissions.filter(row => !row.retracted), cut: result.truncated, version: result.changeVersion };
}

export function useBoard() {
  const { data, error, loading, reload } = useScopedLoad(loadBoard, {
    watch: true, skipUnchanged: true, clearOnDenied: true, versionOf: result => result.version,
  });
  const [q, setQ] = useState("");
  const cards = useMemo(() => data?.rows.map(card) ?? [], [data]);
  return { loading, error, reload, hasData: data !== null, cards, q, setQ, cut: data?.cut ?? false };
}

export type Board = ReturnType<typeof useBoard>;
