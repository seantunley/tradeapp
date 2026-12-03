/** Give cover car detail (#6c / #6d): the car as a cover agent may see it, your cover, its terms, give or decline. */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";

export type Terms = "subject_to_view" | "firm";

/** Where a cover sits against the TransUnion values (the prototype's hint, with one trade value). */
export function coverHint(val: number | null, trade: number | null, retail: number | null) {
  if (!val) return "Inside the band is where most covers land";
  if (retail && val > retail) return "Above retail. Double-check.";
  if (trade && val > trade * 1.05) return "Above the trade value";
  if (trade && val < trade * 0.95) return "Below the trade value";
  return trade ? "Close to the trade value" : "";
}

export function useCarDetail(id: string | null) {
  const [data, setData] = useState<{ id: string; sub: any; reports: any[]; mine: any } | null>(null);
  const [val, setVal] = useState<number | null>(null);
  const [terms, setTerms] = useState<Terms>("subject_to_view");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!id) return;
    let live = true;
    apiFetch(`/api/cover/submissions/${id}`)
      .then((r: any) => {
        if (!live) return;
        setData({ id, sub: r?.submission, reports: r?.report_orders ?? [], mine: r?.my_cover ?? null });
        setVal(r?.my_cover?.price_zar ?? null);
        setTerms(r?.my_cover?.terms ?? "subject_to_view");
      })
      .catch((e: any) => { if (live) setFailed({ id, message: e?.message || "Couldn't open this car" }); });
    return () => { live = false; };
  }, [id, attempt]);

  const current = data && data.id === id ? data : null;
  const error = !current && failed && failed.id === id ? failed.message : null;
  const sub = current?.sub ?? null;
  return {
    sub, reports: current?.reports ?? [], mine: current?.mine ?? null, loading: !!id && !current && !error, error,
    retry: () => { setFailed(null); setAttempt((n) => n + 1); },
    val, setVal, adjust: (n: number) => setVal((v) => Math.max(0, (v ?? sub?.tu_values_trade ?? 0) + n)),
    terms, setTerms, busy,
    hint: coverHint(val, sub?.tu_values_trade ?? null, sub?.tu_values_retail ?? null),
    give: async () => {
      if (!id || !val) return false;
      setBusy(true);
      try {
        await apiFetch(`/api/submissions/${id}/covers`, { method: "POST", body: JSON.stringify({ price_zar: Math.round(val), terms }) });
        return true;
      } catch (e: any) {
        toast.error("Couldn't give the cover", e);
        return false;
      } finally {
        setBusy(false);
      }
    },
    decline: async () => {
      if (!id) return false;
      setBusy(true);
      try {
        await apiFetch(`/api/cover/submissions/${id}/decline`, { method: "POST" });
        return true;
      } catch (e: any) {
        toast.error("Couldn't decline", e);
        return false;
      } finally {
        setBusy(false);
      }
    },
  };
}

export type CarDetail = ReturnType<typeof useCarDetail>;
