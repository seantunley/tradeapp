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

export function useBoard() {
  const router = useRouter();
  const { user } = useAuth();
  const acting = useActingDealership();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState("");
  const loads = useRef(0);
  /** The list, again on every visit and when the user or acting dealership changes (#236); a newer load wins. */
  const load = useCallback(() => {
    const n = ++loads.current;
    apiFetch("/api/submissions/my")
      .then((r: any) => n === loads.current && setRows((Array.isArray(r) ? r : r?.submissions ?? []).filter((s: Row) => !s.retracted)))
      .catch((e: any) => { if (n === loads.current) { setRows((x) => x ?? []); toast.error("Couldn't load your submissions", e); } });
  }, []);
  useFocusEffect(useCallback(() => { load(); return () => { loads.current++; }; }, [load]));
  const seen = useRef(false);
  useEffect(() => {
    if (seen.current) load(); // a different user or acting dealership: the focus load above covered the first one
    seen.current = true;
  }, [load, user?.id, acting]);
  const cards = useMemo(() => (rows ?? []).map(card), [rows]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? cards.filter((c) => c.search.includes(t)) : cards;
  }, [cards, q]);
  /** README §7: an outcome updates the board straight away; only that card is put back if the server refuses. */
  const quick = async (s: Row, done: boolean) => {
    const body = quickBody(s, done);
    if (!body) {
      router.push(`/vehicle/${s.id}` as never); // no open cover to sell to: record it on the car
      return;
    }
    if (!(await confirm(quickQuestion(s, done)))) return;
    const before = s.deal;
    setRows((x) => (x ?? []).map((r) => (r.id === s.id ? { ...r, deal: { ...(r.deal || {}), ...body } } : r)));
    try {
      const data = await apiFetch(`/api/submissions/${s.id}/deal`, { method: "PATCH", body: JSON.stringify(body) });
      setRows((x) => (x ?? []).map((r) => (r.id === s.id ? { ...r, deal: data.deal } : r)));
      if (done) load(); // the buyer's name and the covers' statuses come from the server
    } catch (e: any) {
      setRows((x) => (x ?? []).map((r) => (r.id === s.id ? { ...r, deal: before } : r)));
      toast.error("Couldn't record the outcome", e);
      if (e?.status === 409) load(); // a cover changed or closed meanwhile
    }
  };
  return { loading: rows === null, cards, shown, q, setQ, quick };
}

export type Board = ReturnType<typeof useBoard>;
