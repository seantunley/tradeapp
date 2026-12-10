/** Submissions for the current dealership, with refresh and retry scoped to that dealership. */
import { useMemo, useState } from "react";

import { apiFetch } from "@/src/api";
import { useScopedLoad } from "../useScopedLoad";
import { card, type Row } from "./board";

async function loadBoard(signal: AbortSignal) {
  const result: Row[] | { submissions?: Row[]; truncated?: boolean } | null = await apiFetch("/api/submissions/my", { signal });
  const rows = Array.isArray(result) ? result : result?.submissions ?? [];
  return { rows: rows.filter(row => !row.retracted), cut: !Array.isArray(result) && !!result?.truncated };
}

export function useBoard() {
  const { data, error, loading, reload } = useScopedLoad(loadBoard, { watch: true, skipUnchanged: true });
  const [q, setQ] = useState("");
  const cards = useMemo(() => data?.rows.map(card) ?? [], [data]);
  return { loading, error, reload, hasData: data !== null, cards, q, setQ, cut: data?.cut ?? false };
}

export type Board = ReturnType<typeof useBoard>;
