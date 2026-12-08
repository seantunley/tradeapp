/** Submissions: the dealer's cars as rows, and the search. An outcome is recorded on the car itself. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { reloadGate } from "../reloadGate";
import { useChangeWatch } from "../useChangeWatch";
import { card, type Row } from "./board";

/** Rows belong to the user and acting dealership they were loaded for: another context shows nothing until its own
 * list arrives, and answers meant for an old context are dropped (#236). */
export function useBoard() {
  const { user } = useAuth();
  const acting = useActingDealership();
  const ctx = `${user?.id ?? ""}|${acting ?? ""}`;
  const ctxRef = useRef(ctx);
  const [held, setHeld] = useState<{ ctx: string; rows: Row[]; cut?: boolean } | null>(null);
  const rows = held && held.ctx === ctx ? held.rows : null;
  const [q, setQ] = useState("");
  const loads = useRef(0);

  const [gate] = useState(reloadGate);
  /** `auto` (on focus): skipped while nothing changed since the last good load (#556). */
  const load = useCallback((auto = false) => {
    const at = ctxRef.current;
    void gate.check(at).then((g) => {
      // Skipped before it takes a turn, so a skipped focus load never cancels a load under way (#574 review).
      if (auto && g.fresh) return;
      const n = ++loads.current;
      apiFetch("/api/submissions/my")
        .then((r: any) => {
          if (n === loads.current && at === ctxRef.current) {
            gate.loaded(at, g.v);
            setHeld({ ctx: at, rows: (Array.isArray(r) ? r : r?.submissions ?? []).filter((s: Row) => !s.retracted), cut: !!r?.truncated });
          }
        })
        .catch((e: any) => {
          if (n !== loads.current || at !== ctxRef.current) return;
          gate.loaded(at, null);
          setHeld((h) => (h && h.ctx === at ? h : { ctx: at, rows: [] }));
          toast.error("Couldn't load your submissions", e);
        });
    });
  }, [gate]);
  useEffect(() => { ctxRef.current = ctx; }, [ctx]); // before the reload below, which reads it
  useFocusEffect(useCallback(() => { load(true); return () => { loads.current++; }; }, [load]));
  useChangeWatch(load); // covers and changes show without a refresh (#332)
  const seen = useRef(false);
  useEffect(() => {
    if (seen.current) load(); // another user or acting dealership: the focus load above covered the first one
    seen.current = true;
  }, [load, ctx]);

  const cards = useMemo(() => (rows ?? []).map((s) => card(s)), [rows]);
  /** The server listed only its newest cars (MY_CAP): the counts are "at least", and the screen says so. */
  const cut = !!(held && held.ctx === ctx && held.cut);
  return { loading: rows === null, cards, q, setQ, cut };
}

export type Board = ReturnType<typeof useBoard>;
