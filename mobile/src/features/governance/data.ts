/**
 * Audit and logs (#291, #292, #293): what the screens share. Paged lists from the admin endpoints, the date ranges
 * the filters offer, and the CSV download. Nothing here swallows an error: a failed load is returned to the panel,
 * which shows it, and apiFetch has already reported a server failure (#290).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";

export type Params = Record<string, string | number | boolean | null | undefined>;

export function toQuery(params: Params): string {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== null && v !== undefined && v !== "" && v !== false) q.set(k, String(v));
  });
  const s = q.toString();
  return s ? `?${s}` : "";
}

export type RangeKey = "24h" | "today" | "7d" | "30d" | "all" | "custom";
export const RANGES: { value: RangeKey; label: string }[] = [
  { value: "24h", label: "24 hours" }, { value: "today", label: "Today" }, { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" }, { value: "all", label: "All time" }, { value: "custom", label: "Custom" },
];
export type Range = { key: RangeKey; from: string; to: string };

/** The `since` and `until` a range means, as ISO instants (empty: no bound). Custom dates are whole local days. */
export function rangeBounds(range: Range, now = new Date()): { since: string; until: string } {
  const back = (ms: number) => new Date(now.getTime() - ms).toISOString();
  if (range.key === "24h") return { since: back(24 * 3600e3), until: "" };
  if (range.key === "7d") return { since: back(7 * 24 * 3600e3), until: "" };
  if (range.key === "30d") return { since: back(30 * 24 * 3600e3), until: "" };
  if (range.key === "today") return { since: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(), until: "" };
  if (range.key === "custom") {
    const day = (text: string, end: boolean) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
      if (!m) return "";
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (end ? 1 : 0));
      return Number.isNaN(d.getTime()) ? "" : d.toISOString();
    };
    return { since: day(range.from, false), until: day(range.to, true) };
  }
  return { since: "", until: "" };
}

export const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");

type Page<T> = { items: T[]; next_before?: number | null };

/** A list from a paged admin endpoint: loads when it opens and whenever `params` change, appends on `more`, and keeps
 * the error. A failed load empties the list: old rows are never left on screen as if they matched the new filters.
 *
 * An answer is used only if it is still the one being waited for. Every load (opening, new filters, Refresh) takes
 * the next number in `turn`; an answer for an earlier turn, or for filters that have since changed, is dropped, so a
 * slow old response can never overwrite or add to the rows for the filters now on screen. One "Load more" runs at a
 * time, and rows already listed are not added twice. */
export function usePaged<T = any>(path: string, params: Params) {
  const [items, setItems] = useState<T[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = path + toQuery(params);
  const turn = useRef(0);
  const shown = useRef(key);  // the filters on screen now
  const loadingMore = useRef(false);
  useEffect(() => {
    shown.current = key;
    turn.current += 1;  // new filters: whatever was asked for before is no longer wanted
  }, [key]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const request = useCallback((): Promise<Page<T>> => apiFetch(`${path}${toQuery({ ...params, limit: 50 })}`), [key]);
  const apply = (res: Page<T>) => { setItems(res?.items || []); setNext(res?.next_before ?? null); setError(null); };
  const fail = (e: any) => { setItems([]); setNext(null); setError(e?.message || "Couldn't load. Try again."); };
  const opening = useLoadOnOpen<Page<T>>(request, { apply, fail });

  const reload = async () => {
    const mine = (turn.current += 1);
    const wanted = () => mine === turn.current && shown.current === key;
    setBusy(true);
    try {
      const res = await request();
      if (wanted()) apply(res);
    } catch (e) {
      if (wanted()) fail(e);
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };
  const more = async () => {
    if (!next || loadingMore.current) return;
    loadingMore.current = true;
    const mine = turn.current;
    const wanted = () => mine === turn.current && shown.current === key;
    setBusy(true);
    try {
      const res: Page<T> = await apiFetch(`${path}${toQuery({ ...params, limit: 50, before: next })}`);
      if (!wanted()) return;  // the filters changed, or the list was refreshed, while this page was on its way
      setItems((prev) => {
        const have = new Set(prev.map((row: any) => row?.id).filter((id) => id !== undefined && id !== null));
        return [...prev, ...(res?.items || []).filter((row: any) => row?.id === undefined || row?.id === null || !have.has(row.id))];
      });
      setNext(res?.next_before ?? null);
    } catch (e: any) {
      if (wanted()) setError(e?.message || "Couldn't load more. Try again.");
    } finally {
      loadingMore.current = false;
      if (mine === turn.current) setBusy(false);
    }
  };
  return { items, setItems, next, loading: opening || busy, error, reload, more };
}

/** Whether this device can save a downloaded file from here. Only the web admin can. */
export const canDownload = () => Platform.OS === "web" && typeof document !== "undefined";

/**
 * Download a CSV the server builds (web). Returns false, without asking the server for anything, where there is
 * nowhere to save it (a phone): the server records every export on the audit trail, so asking and then not saving
 * would leave a record of an export that never happened. Throws if what comes back is not a CSV to save, so an empty
 * or broken export is an error, never a "downloaded" file with nothing in it.
 */
export async function downloadCsv(path: string, params: Params, filename: string): Promise<boolean> {
  if (!canDownload()) return false;
  const res = await apiFetch(`${path}${toQuery(params)}`);
  const text = res?.raw;
  if (typeof text !== "string" || !text.trim()) throw new Error("The export came back empty, so nothing was saved. Try again.");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}
