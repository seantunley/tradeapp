/**
 * Audit and logs (#291, #292, #293): what the screens share. Paged lists from the admin endpoints, the date ranges
 * the filters offer, and the CSV download. Nothing here swallows an error: a failed load is returned to the panel,
 * which shows it, and apiFetch has already reported a server failure (#290).
 */
import { sastDayStart, sastLocaleString, sastParts, sastStartOfDay } from "@/src/utils/sast";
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

/** The start of a typed SAST day (or of the day after it, `end`) as an ISO instant; "" when it isn't a real day. */
function typedDay(text: string, end = false): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!m) return "";
  const [y, mo, dd] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const start = sastDayStart(y, mo, dd); // a real calendar day only: "2027-02-31" is no day, not 3 March (#672)
  const p = sastParts(start);
  if (Number.isNaN(start.getTime()) || p.year !== y || p.month + 1 !== mo || p.day !== dd) return "";
  return sastDayStart(y, mo, dd + (end ? 1 : 0)).toISOString(); // SAST days (#671)
}

/** Which custom dates can't be read, or null. Until they are blank or real, nothing is loaded or exported: without
 *  one of its dates the period would quietly be a much wider one. */
export function rangeProblem(range: Range): { from: boolean; to: boolean } | null {
  const bad = (text: string) => range.key === "custom" && !!text.trim() && !typedDay(text);
  const found = { from: bad(range.from), to: bad(range.to) };
  return found.from || found.to ? found : null;
}

/** The `since` and `until` a range means, as ISO instants (empty: no bound). Custom dates are whole local days. */
export function rangeBounds(range: Range, now = new Date()): { since: string; until: string } {
  const back = (ms: number) => new Date(now.getTime() - ms).toISOString();
  if (range.key === "24h") return { since: back(24 * 3600e3), until: "" };
  if (range.key === "7d") return { since: back(7 * 24 * 3600e3), until: "" };
  if (range.key === "30d") return { since: back(30 * 24 * 3600e3), until: "" };
  if (range.key === "today") return { since: sastStartOfDay(now).toISOString(), until: "" }; // today in SAST (#671)
  if (range.key === "custom") return { since: typedDay(range.from), until: typedDay(range.to, true) };
  return { since: "", until: "" };
}

/** A stored time in SAST; "" when it isn't one (never the raw value, #672 re-review). */
export const when = (iso?: string | null) =>
  sastLocaleString(iso, undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

type Page<T> = { items: T[]; next_before?: number | null };
type Loaded<T> = { key: string; items: T[]; next: number | null; error: string | null };
type Answer<T> = { turn: number; key: string; page?: Page<T>; error?: any };

/** A list from a paged admin endpoint: loads when it opens and whenever `params` change, appends on `more`, and keeps
 * the error. A failed load empties the list: old rows are never left on screen as if they matched the new filters.
 *
 * One rule decides whose answer is used. Every load, whether from opening, new filters or Refresh, takes the next
 * number in `turn` when it is sent, and its answer is applied only if that is still the newest number and the
 * filters are still the ones it was sent for. So of any two loads the later one wins, whichever answers first, and a
 * slow answer for old filters is dropped.
 *
 * What is on screen always belongs to the filters on screen: the rows, the "more" cursor and the error are stored
 * with the filters they were loaded for, and read back only while those are current. Changing the filters therefore
 * empties the list and forgets the old cursor at once, without waiting for the new answer. "Loading" is tied to the
 * filters too, so a load left behind by a filter change can never keep the spinner on. One "Load more" runs at a
 * time, and rows already listed are not added twice.
 *
 * `hold`: a filter can't be read yet, so the list is empty and nothing is asked for. */
export function usePaged<T = any>(path: string, params: Params, hold = false) {
  const key = (hold ? "held:" : "") + path + toQuery(params);
  const [loaded, setLoaded] = useState<Loaded<T>>({ key, items: [], next: null, error: null });
  const [busy, setBusy] = useState<{ key: string; token: object } | null>(null);
  const turn = useRef(0);
  const shown = useRef(key);  // the filters on screen now
  const loadingMore = useRef<string | null>(null);
  useEffect(() => { shown.current = key; }, [key]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const request = useCallback(async (): Promise<Answer<T>> => {
    const mine = (turn.current += 1);
    if (hold) return { turn: mine, key, page: { items: [] } };
    try {
      return { turn: mine, key, page: await apiFetch(`${path}${toQuery({ ...params, limit: 50 })}`) };
    } catch (error) {
      return { turn: mine, key, error };
    }
  }, [key]);
  const apply = (a: Answer<T>) => {
    if (a.turn !== turn.current || a.key !== shown.current) return;  // a later load was sent, or the filters changed
    if (a.error !== undefined) setLoaded({ key: a.key, items: [], next: null, error: a.error?.message || "Couldn't load. Try again." });
    else setLoaded({ key: a.key, items: a.page?.items || [], next: a.page?.next_before ?? null, error: null });
  };
  const opening = useLoadOnOpen<Answer<T>>(request, { apply });

  const current = loaded.key === key;
  const next = current ? loaded.next : null;
  const working = async (work: () => Promise<void>) => {
    const token = {};
    setBusy({ key, token });
    try { await work(); } finally { setBusy((b) => (b?.token === token ? null : b)); }
  };
  const reload = () => working(async () => { apply(await request()); });
  const more = async () => {
    if (next === null || loadingMore.current === key) return;
    loadingMore.current = key;
    const mine = turn.current;
    try {
      await working(async () => {
        const wanted = () => mine === turn.current && shown.current === key;
        try {
          const res: Page<T> = await apiFetch(`${path}${toQuery({ ...params, limit: 50, before: next })}`);
          if (!wanted()) return;  // the filters changed, or the list was refreshed, while this page was on its way
          setLoaded((prev) => {
            if (prev.key !== key) return prev;
            const have = new Set(prev.items.map((row: any) => row?.id).filter((id) => id !== undefined && id !== null));
            const fresh = (res?.items || []).filter((row: any) => row?.id === undefined || row?.id === null || !have.has(row.id));
            return { key, items: [...prev.items, ...fresh], next: res?.next_before ?? null, error: null };
          });
        } catch (e: any) {
          if (wanted()) setLoaded((prev) => (prev.key === key ? { ...prev, error: e?.message || "Couldn't load more. Try again." } : prev));
        }
      });
    } finally {
      if (loadingMore.current === key) loadingMore.current = null;
    }
  };
  const setItems = (change: T[] | ((items: T[]) => T[])) =>
    setLoaded((prev) => (prev.key === key ? { ...prev, items: typeof change === "function" ? change(prev.items) : change } : prev));
  return { items: current ? loaded.items : [], setItems, next, loading: opening || busy?.key === key,
    error: current ? loaded.error : null, reload, more };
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
