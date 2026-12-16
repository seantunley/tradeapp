/**
 * The reads behind the regional Overview (#972): every dealership in reach, their results for a period, and one team.
 * Each is read again when the page is shown. What is on screen stays until the answer arrives, and goes when a read
 * fails: access may have been taken away.
 */
import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";

import { apiFetch } from "@/src/api";
import type { Analytics, Metrics } from "@/src/features/dealers/useRegionalPerformance";

export type Days = 30 | 60 | 90;
export type Member = { id: string; dealer_info?: { first_name?: string; last_name?: string; job_title?: string }; active?: boolean; archived_at?: string | null };
type Dealership = { id: string; name: string; province?: string | null; active_users: number; groups: { name: string }[] };
export type Site = Dealership & Metrics;

const NOTHING: Metrics = { submissions: 0, priced: 0, deals_done: 0, no_deal: 0, unanswered: 0, conversion_pct: null };

function useRead<T>(read: (signal: AbortSignal) => Promise<T>) {
  const [got, setGot] = useState<{ read: unknown; data?: T; error?: string }>();
  const [again, setAgain] = useState(0);
  useFocusEffect(useCallback(() => {
    const request = new AbortController();
    read(request.signal).then(
      (data) => { if (!request.signal.aborted) setGot({ read, data }); },
      (e) => { if (!request.signal.aborted) setGot({ read, error: e?.message || "Couldn’t load regional reporting." }); },
    );
    return () => request.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `again` is Retry
  }, [read, again]));
  const here = got?.read === read ? got : undefined;
  return { data: here?.data, error: here?.error, reload: () => setAgain((n) => n + 1) };
}

/** Every page of a list. A dealer group holds at most 200 dealerships, so this is three small reads at the most. */
async function all<T>(path: string, list: "dealerships" | "users", signal: AbortSignal) {
  const rows: T[] = [];
  for (let after = ""; ;) {
    const r = await apiFetch(`${path}&limit=100${after && "&after=" + encodeURIComponent(after)}`, { signal });
    rows.push(...(r?.[list] ?? []));
    after = r?.next_after ?? "";
    if (!after) return rows;
  }
}

const directory = (signal: AbortSignal) => all<Dealership>("/api/admin/dealer-directory?status=active", "dealerships", signal);

/** The dealerships with their results, busiest first, and the totals. Numbers are missing until the period has loaded. */
export function useNetwork(days: Days) {
  const list = useRead(directory);
  const report = useRead<Analytics>(useCallback((signal) => apiFetch(`/api/admin/dealer-directory/analytics?days=${days}`, { signal }), [days]));
  const results = new Map(report.data?.dealerships.map((d) => [d.id, d]));
  const sites: Site[] = (list.data ?? []).map((d) => ({ ...NOTHING, ...results.get(d.id), ...d }))
    .sort((a, b) => b.submissions - a.submissions || a.name.localeCompare(b.name));
  const error = list.error ?? report.error;
  return { sites: error ? [] : sites, report: error ? undefined : report.data, loaded: !!list.data, error, group: list.data?.[0]?.groups?.[0]?.name,
    reload: () => { list.reload(); report.reload(); } };
}

export function useTeam(id: string) {
  return useRead(useCallback((signal: AbortSignal) =>
    all<Member>(`/api/admin/dealer-directory/team?dealership_id=${encodeURIComponent(id)}`, "users", signal), [id]));
}
