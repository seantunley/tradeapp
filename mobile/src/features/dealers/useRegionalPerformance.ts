import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { apiFetch } from "@/src/api";

export type Metrics = { submissions: number; priced: number; deals_done: number; no_deal: number; unanswered: number;
  conversion_pct: number | null };
export type Analytics = { days: number; as_of: string; active_dealerships: number; active_users: number; inactive_dealerships: number;
  current: Metrics; previous: Metrics; dealerships_with_activity: number; dealerships: (Metrics & { id: string; name: string })[] };
export const metrics: { key: keyof Metrics; label: string; suffix?: string }[] = [
  { key: "submissions", label: "Valuations" }, { key: "priced", label: "With a trade value" },
  { key: "deals_done", label: "Deals completed" }, { key: "no_deal", label: "No deal" },
  { key: "unanswered", label: "No outcome recorded" }, { key: "conversion_pct", label: "Conversion", suffix: "%" },
];
export const format = (value: number | null, suffix = "") => value === null ? "Not available" : value.toLocaleString("en-ZA") + suffix;

export function useRegionalPerformance() {
  const [days, setDays] = useState<30 | 60 | 90>(30);
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setLoading(true); setData(null); setError("");
    try {
      const r = await apiFetch("/api/admin/dealer-directory/analytics?days=" + days, { signal });
      if (!signal.aborted) setData(r);
    } catch (e: any) { if (!signal.aborted) setError(e?.message || "Performance report unavailable"); }
    finally { if (!signal.aborted) setLoading(false); }
  }, [days]);
  useFocusEffect(useCallback(() => { void load(); return () => { request.current?.abort(); }; }, [load]));
  return { days, setDays, data, loading, error, load };
}
