/** Submissions: the dealer's cars as rows, and the search. An outcome is recorded on the car itself. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useSessionBoard, rowsOf, cutOf } from "../useSessionLists";
import { authGeneration } from "@/src/context/authGeneration";
import { reloadGate } from "../reloadGate";
import { useChangeWatch } from "../useChangeWatch";
import { subscribeListInvalidation } from "../listInvalidation";
import { card, type Row } from "./board";

/** Rows belong to the user and acting dealership they were loaded for: another context shows nothing until its own
 * list arrives, and answers meant for an old context are dropped (#236). */
const BOARD_PROJECTIONS = ["submissions"] as const;
export function useBoard() {
  const resource = useSessionBoard();
  const { scope: ctx, enabled, snapshot, read, generation } = resource;
  const ctxRef = useRef(ctx);
  const [held, setHeld] = useState<{ ctx: string; rows: Row[]; cut?: boolean } | null>(null);
  const rows = useMemo(() => enabled ? (snapshot ? rowsOf(snapshot.value).filter((s: Row) => !s.retracted) : null) : held && held.ctx === ctx ? held.rows : null, [enabled, snapshot, held, ctx]);
  const [search, setSearch] = useState({ ctx, text: "" });
  const q = search.ctx === ctx ? search.text : "";
  const setQ = (text: string) => setSearch({ ctx, text });
  const [failure, setFailure] = useState<{ ctx: string; message: string } | null>(null);
  const loads = useRef(0);
  const flight = useRef<AbortController | null>(null);
  const reconcile = useRef(false);

  const [gate] = useState(reloadGate);
  /** `auto` (on focus): skipped while nothing changed since the last good load (#556). */
  const load = useCallback(function runLoad(auto = false) {
    const at = ctxRef.current;
    const requested = loads.current;
    if (auto && flight.current) return;
    if (!auto && enabled && flight.current) { reconcile.current = true; return; }
    void (enabled ? Promise.resolve({ v: null, fresh: false }) : gate.check(at)).then((g) => {
      if (requested !== loads.current || at !== ctxRef.current || generation !== authGeneration()) return;
      // Skipped before it takes a turn, so a skipped focus load never cancels a load under way (#574 review).
      if (auto && g.fresh) return;
      const n = ++loads.current;
      flight.current?.abort();
      const controller = new AbortController();
      flight.current = controller;
      (enabled ? read(controller.signal, !auto) : apiFetch("/api/submissions/my", { signal: controller.signal, generation }))
        .then((r: any) => {
          if (!controller.signal.aborted && generation === authGeneration() && n === loads.current && at === ctxRef.current) {
            gate.loaded(at, g.v);
            setFailure(null);
            // The shared snapshot is authoritative in enabled builds. Do not
            // copy every row into an unused second local list on cache hits.
            if (!enabled) setHeld({ ctx: at, rows: (Array.isArray(r) ? r : r?.submissions ?? []).filter((s: Row) => !s.retracted), cut: !!r?.truncated });
          }
        })
        .catch((e: any) => {
          if (controller.signal.aborted || generation !== authGeneration() || n !== loads.current || at !== ctxRef.current) return;
          if (e?.cancelled || e?.name === "AbortError") return;
          gate.loaded(at, null);
          setHeld((h) => (e?.status === 401 || e?.status === 403 ? null : h && h.ctx === at ? h : null));
          setFailure({ ctx: at, message: "Couldn’t load your submissions" });
          toast.error("Couldn't load your submissions", e);
        }).finally(() => {
          if (flight.current !== controller) return;
          flight.current = null;
          if (reconcile.current && !controller.signal.aborted && generation === authGeneration()) {
            reconcile.current = false;
            runLoad(false);
          }
        });
    });
  }, [gate, enabled, read, generation]);
  useEffect(() => { ctxRef.current = ctx; }, [ctx]); // before the reload below, which reads it
  useFocusEffect(useCallback(() => { load(true); return () => { loads.current++; flight.current?.abort(); flight.current = null; reconcile.current = false; }; }, [load]));
  useEffect(() => subscribeListInvalidation((mode) => {
    if (mode !== "clear") return;
    loads.current++; flight.current?.abort(); flight.current = null; reconcile.current = false;
    gate.loaded(ctx, null); setHeld(null);
  }), [ctx, gate]);
  useChangeWatch(() => load(false), true, enabled, BOARD_PROJECTIONS); // covers and changes show without a refresh (#332)
  const seen = useRef(false);
  useEffect(() => {
    if (seen.current) load(); // another user or acting dealership: the focus load above covered the first one
    seen.current = true;
  }, [load, ctx]);

  const cards = useMemo(() => (rows ?? []).map((s) => card(s)), [rows]);
  /** The server listed only its newest cars (MY_CAP): the counts are "at least", and the screen says so. */
  const cut = enabled ? cutOf(snapshot?.value) : !!(held && held.ctx === ctx && held.cut);
  const error = failure?.ctx === ctx ? failure.message : null;
  return { scope: ctx, ready: rows !== null, loading: rows === null && !error, error, reload: () => load(false), cards, q, setQ, cut };
}

export type Board = ReturnType<typeof useBoard>;
