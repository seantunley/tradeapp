/**
 * The submissions board's data (#193): the dealership's cars (/api/submissions/my, which leaves out archived ones),
 * search, and the "Your call" quick buttons. Quick Deal done accepts the top cover (the dealer is told, as in Get
 * cover); quick No deal records no deal without a reason. Both are the managers' to make, as the server says.
 */
import { useCallback, useState } from "react";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import type { BoardSub } from "@/src/features/board/boardModel";

export function useBoard() {
  const [subs, setSubs] = useState<BoardSub[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  const request = useCallback(async () => {
    void version;
    const r = await apiFetch("/api/submissions/my");
    return (r?.submissions || []) as BoardSub[];
  }, [version]);
  const loading = useLoadOnOpen(request, { apply: (l) => { setSubs(l); setError(null); }, fail: (e) => setError(e?.message || "Couldn't load your submissions.") });

  const quick = async (s: BoardSub, done: boolean) => {
    setBusyId(s.id);
    try {
      if (done && s.top_cover_id) await apiFetch(`/api/submissions/${s.id}/covers/${s.top_cover_id}/accept`, { method: "POST" });
      else await apiFetch(`/api/submissions/${s.id}/deal`, { method: "PATCH", body: JSON.stringify({ done: false }) });
      toast.success(done ? "Deal done. The dealer has been told." : "Recorded as no deal.");
      setVersion((v) => v + 1);
    } catch (e) {
      toast.error("That didn't go through", e);
    } finally {
      setBusyId(null);
    }
  };

  return { subs, error, loading, query, setQuery, busyId, quickDone: (s: BoardSub) => quick(s, true), quickNo: (s: BoardSub) => quick(s, false) };
}

export type Board = ReturnType<typeof useBoard>;
