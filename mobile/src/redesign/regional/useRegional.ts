/**
 * The reads behind the regional screens: every dealership in reach, their results for a period and one team (#972),
 * and a dealership's cars (#1054).
 * Each is read again when the page is shown. What is on screen stays until the answer arrives, and goes when a read
 * fails: access may have been taken away.
 */
import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";

import { apiFetch } from "@/src/api";
import { photosFrom } from "../ListPhoto";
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

export type Outcome = "all" | "deal" | "none" | "open";
export type Recorded = { kind: "deal"; buyer?: "cover" | "outside" | "stock" | null; sale_price_zar?: number | null } | { kind: "none"; reason?: string | null } | null;
export type Car = { id: string; reference?: string; make_name?: string; model_name?: string; derivative_name?: string; mileage?: number; created_at?: string;
  thumbnail?: string | null; tu_values_trade?: number; covers: number; highest_cover_zar?: number | null; outcome: Recorded };
export type Cover = { dealership: string; price_zar: number | null; status: string; placed_at?: string | null; bought?: boolean };

const PHOTOS = "/api/admin/dealer-directory/car-photos";

/** A dealership's cars for the Overview's period, newest first, a page at a time. */
export function useCars(id: string, days: Days, outcome: Outcome) {
  const path = `/api/admin/dealer-directory/cars?dealership_id=${encodeURIComponent(id)}&days=${days}&outcome=${outcome}&pictures=0`;
  const first = useRead<{ cars: Car[]; next_offset: number | null }>(useCallback(async (signal) => {
    const page = await apiFetch(path, { signal });
    return { ...page, cars: photosFrom<Car>(PHOTOS, page.cars) };
  }, [path]));
  const [more, setMore] = useState<{ after: unknown; cars: Car[]; next: number | null; error?: string; busy?: boolean }>();
  const later = more?.after === first.data ? more : undefined; // a fresh first page starts again
  const next = later ? later.next : first.data?.next_offset;
  const loadMore = async () => {
    if (next == null || later?.busy || !first.data) return;
    const after = first.data, had = later?.cars ?? [];
    setMore({ after, cars: had, next, busy: true });
    try {
      const r = await apiFetch(`${path}&offset=${next}`);
      setMore((now) => (now?.after === after ? { after, cars: [...had, ...photosFrom<Car>(PHOTOS, r.cars)], next: r.next_offset } : now));
    } catch (e: any) {
      setMore((now) => (now?.after === after ? { after, cars: had, next, error: e?.message || "Couldn’t load more cars." } : now));
    }
  };
  // A car added while paging moves the pages along by one: keep each car once.
  const cars = [...new Map([...(first.data?.cars ?? []), ...(later?.cars ?? [])].map((c) => [c.id, c])).values()];
  return { cars, loaded: !!first.data, error: first.error, reload: first.reload, more: next != null, moreError: later?.error, loadMore };
}

/** One car, view only. The server records that it was opened. */
export function useCar(id: string) {
  return useRead<{ car: any; covers: Cover[] }>(useCallback((signal) => apiFetch(`/api/admin/dealer-directory/car?id=${encodeURIComponent(id)}`, { signal }), [id]));
}
