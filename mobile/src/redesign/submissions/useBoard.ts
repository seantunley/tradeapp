/** My submissions: the dealer's cars as board cards, search, and the quick Deal done / No deal (updated at once). */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { card, quickBody, quickQuestion, type Row } from "./board";

function confirm(question: string): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(typeof window === "undefined" || window.confirm(question));
  return new Promise((done) => Alert.alert("Record the outcome", question, [
    { text: "Cancel", style: "cancel", onPress: () => done(false) },
    { text: "Record", onPress: () => done(true) },
  ], { cancelable: true, onDismiss: () => done(false) }));
}

/** Rows belong to the user and acting dealership they were loaded for: another context shows nothing until its own
 * list arrives, and answers meant for an old context are dropped (#236). */
export function useBoard() {
  const router = useRouter();
  const { user } = useAuth();
  const acting = useActingDealership();
  const ctx = `${user?.id ?? ""}|${acting ?? ""}`;
  const ctxRef = useRef(ctx);
  const [held, setHeld] = useState<{ ctx: string; rows: Row[] } | null>(null);
  const rows = held && held.ctx === ctx ? held.rows : null;
  const [q, setQ] = useState("");
  const loads = useRef(0);
  const busy = useRef(new Set<string>());

  const load = useCallback(() => {
    const n = ++loads.current;
    const at = ctxRef.current;
    apiFetch("/api/submissions/my")
      .then((r: any) => {
        if (n === loads.current && at === ctxRef.current) {
          setHeld({ ctx: at, rows: (Array.isArray(r) ? r : r?.submissions ?? []).filter((s: Row) => !s.retracted) });
        }
      })
      .catch((e: any) => {
        if (n !== loads.current || at !== ctxRef.current) return;
        setHeld((h) => (h && h.ctx === at ? h : { ctx: at, rows: [] }));
        toast.error("Couldn't load your submissions", e);
      });
  }, []);
  useEffect(() => { ctxRef.current = ctx; }, [ctx]); // before the reload below, which reads it
  useFocusEffect(useCallback(() => { load(); return () => { loads.current++; }; }, [load]));
  const seen = useRef(false);
  useEffect(() => {
    if (seen.current) load(); // another user or acting dealership: the focus load above covered the first one
    seen.current = true;
  }, [load, ctx]);

  const cards = useMemo(() => (rows ?? []).map(card), [rows]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? cards.filter((c) => c.search.includes(t)) : cards;
  }, [cards, q]);

  const patchRow = (at: string, id: string, deal: any) =>
    setHeld((h) => (h && h.ctx === at ? { ...h, rows: h.rows.map((r) => (r.id === id ? { ...r, deal } : r)) } : h));

  /** README §7: an outcome updates the board straight away; only that card is put back if the server refuses. One
   * action per card at a time, so a second tap can't confirm twice or roll back over a newer result. */
  const quick = async (s: Row, done: boolean) => {
    if (busy.current.has(s.id)) return;
    const body = quickBody(s, done);
    if (!body) {
      router.push(`/vehicle/${s.id}` as never); // no open cover to sell to: record it on the car
      return;
    }
    busy.current.add(s.id);
    const at = ctxRef.current;
    try {
      if (!(await confirm(quickQuestion(s, done))) || at !== ctxRef.current) return;
      const before = s.deal;
      patchRow(at, s.id, { ...(s.deal || {}), ...body });
      try {
        const data = await apiFetch(`/api/submissions/${s.id}/deal`, { method: "PATCH", body: JSON.stringify(body) });
        patchRow(at, s.id, data.deal);
        if (done && at === ctxRef.current) load(); // the buyer's name and the covers' statuses come from the server
      } catch (e: any) {
        patchRow(at, s.id, before);
        if (at !== ctxRef.current) return;
        toast.error("Couldn't record the outcome", e);
        if (e?.status === 409) load(); // a cover changed or closed meanwhile
      }
    } finally {
      busy.current.delete(s.id);
    }
  };
  return { loading: rows === null, cards, shown, q, setQ, quick };
}

export type Board = ReturnType<typeof useBoard>;
