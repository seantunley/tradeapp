/** My submissions: the dealer's cars as board cards, search, and the quick Deal done / No deal (updated at once). */
import { useEffect, useMemo, useState } from "react";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { card, quickBody, type Row } from "./board";

export function useBoard() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    let live = true;
    apiFetch("/api/submissions/my")
      .then((r: any) => live && setRows((Array.isArray(r) ? r : r?.submissions ?? []).filter((s: Row) => !s.retracted)))
      .catch((e: any) => { if (live) { setRows([]); toast.error("Couldn't load your submissions", e); } });
    return () => { live = false; };
  }, []);
  const cards = useMemo(() => (rows ?? []).map(card), [rows]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? cards.filter((c) => c.search.includes(t)) : cards;
  }, [cards, q]);
  /** README §7: an outcome updates the board and counters straight away; put back if the server refuses. */
  const quick = async (s: Row, done: boolean) => {
    const before = rows;
    const body = quickBody(s, done);
    setRows((x) => (x ?? []).map((r) => (r.id === s.id ? { ...r, deal: { ...(r.deal || {}), ...body } } : r)));
    try {
      const data = await apiFetch(`/api/submissions/${s.id}/deal`, { method: "PATCH", body: JSON.stringify(body) });
      setRows((x) => (x ?? []).map((r) => (r.id === s.id ? { ...r, deal: data.deal } : r)));
    } catch (e: any) {
      setRows(before);
      toast.error("Couldn't record the outcome", e);
    }
  };
  return { loading: rows === null, cards, shown, q, setQ, quick };
}

export type Board = ReturnType<typeof useBoard>;
