/** A query is scoped to one visit snapshot and one tab. Only the active query requests more rows. A refresh of the same
 * list (a live update, the app coming back) keeps the rows on screen until as many are loaded again, so the car being
 * read never drops out of the list (#1499). That reads each page the dealer had opened again, one after the other;
 * with only the first page open, nothing extra. */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { clock } from "@/src/utils/clientPerformance";
import { readDealerList } from "../submissions/listThumbnails";
import { FIRST_SORT, filtersOn, type Filters, type GiveCar, type GiveSort } from "./filters";
import type { Tab } from "./useGiveCover";

type List = Tab | "saved";
export type GiveWindow = {
  submissions: GiveCar[]; total: number; unfiltered_total: number; fresh_total: number;
  next_start?: number | null; change_version?: string | null; last_visit_at?: string | null;
  years: number[]; makes: { make: string; n: number }[]; provinces: string[];
  personalised?: boolean; saved_ids?: string[]; unavailable_saved_ids?: string[]; saved_total?: number;
};

export function hasWindow(value: any): value is GiveWindow {
  return typeof value?.unfiltered_total === "number" && typeof value.total === "number" && Array.isArray(value.submissions);
}

export function orderFor(tab: List, desktop: boolean, sort = FIRST_SORT, manual = false) {
  // The other consumer of /mine (Home) keeps its newest-cover order. Give uses the car's date.
  if (!desktop) return tab === "given" || tab === "declined" ? "&sort_key=created&sort_dir=-1" : "";
  const auto = tab === "waiting" && !manual;
  const order = auto ? FIRST_SORT : sort;
  return `&sort_key=${order.key}&sort_dir=${order.dir}` + (auto ? "&auto_sort=1" : "");
}

export function queryFor(filters: Filters, since: string | null) {
  let query = since ? "&since=" + encodeURIComponent(since) : "";
  if (filtersOn(filters)) {
    const values = Object.fromEntries(Object.entries(filters).filter(([, v]) =>
      Array.isArray(v) ? v.length : v !== null && v !== "" && v !== false));
    query += "&filters=" + encodeURIComponent(JSON.stringify(values));
    if (filters.mil.length) {
      const now = new Date();
      query += `&month=${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    }
  }
  return query;
}

type Request = { base: { generation: number }; path: string; list: string };
/** `kept`: the rows are the last refresh's, on screen while this one loads (or after it failed). */
type Answer = Request & { page?: GiveWindow; error?: string; loading?: boolean; kept?: boolean };
/** Rows to load before a refreshed list replaces `kept`: as many, and as many more as cars were added. */
const refilled = (page: GiveWindow, kept: GiveWindow) => page.next_start == null
  || page.submissions.length >= kept.submissions.length + Math.max(0, page.total - kept.total);

/** `list` names what the dealer is looking at (tab, order, filters, picks), whatever the snapshot. */
export function useGiveWindow(base: { generation: number } | null, tab: List, path: string, list: string, initial: GiveWindow | undefined,
  focused: boolean, typingUntil: RefObject<number>, reload: () => void) {
  const [answer, setAnswer] = useState<Answer>();
  const flight = useRef<AbortController | null>(null);
  const current = answer?.base === base && answer?.path === path ? answer : undefined;
  const before = !current && answer?.base.generation === base?.generation && answer?.list === list ? answer.page : undefined;
  const keep = before && !(initial && refilled(initial, before)) ? before : undefined;
  if (answer && !current && !keep) setAnswer(undefined);
  const page = current ? current.page : keep ?? initial;
  const refreshing = keep ?? (current?.kept ? current.page : undefined);
  const kept = useRef(refreshing);
  useEffect(() => { kept.current = refreshing; });

  const request = useCallback(async (previous?: GiveWindow, refresh?: GiveWindow) => {
    if (!base || !focused || flight.current || base.generation !== authGeneration()) return;
    if (previous && previous.next_start == null) return;
    const controller = new AbortController();
    flight.current = controller;
    const { signal } = controller;
    const at = { base, path, list };
    const shown = { ...at, page: refresh ?? previous, kept: !!refresh };
    setAnswer({ ...shown, loading: true });
    try {
      let loaded = previous;
      let nextCar: GiveCar | undefined;
      do {
        const start = loaded?.next_start;
        const result = await readDealerList(path + (start ? "&start=" + start : ""), "thumbnail", signal,
          tab === "saved" ? "shared" : tab);
        if (signal.aborted) return;
        if (!hasWindow(result)) throw new Error("Invalid page");
        if (loaded && (loaded.change_version !== result.change_version || loaded.total !== result.total)) {
          if (!refresh) setAnswer({ ...shown, error: "The list changed. Refresh to see the latest cars." });
          reload();
          return;
        }
        if (result.next_start != null && (!Number.isInteger(result.next_start) || result.next_start <= (start ?? 0)))
          throw new Error("Invalid continuation");
        const rows = new Map(loaded?.submissions.map(car => [car.id, car]));
        nextCar = result.submissions.find(car => !rows.has(car.id));
        for (const car of result.submissions) rows.set(car.id, car);
        loaded = { ...result, submissions: [...rows.values()] };
      } while (refresh && !refilled(loaded, refresh));
      setAnswer({ ...at, page: loaded });
      return nextCar;
    } catch (e: any) {
      if (signal.aborted) return;
      const denied = [401, 403, 404].includes(e?.status);
      setAnswer({ ...shown, ...(denied && { page: undefined, kept: false }), error: "Couldn’t load these cars. Try again." });
      if (denied) reload();
    } finally {
      if (flight.current === controller) flight.current = null;
    }
  }, [base, path, list, tab, focused, reload]);

  useEffect(() => {
    if (!base || !focused) return;
    // A changed query or Saved starts at zero. The other tabs can finish without replacing this query.
    // Changing tabs, sorting or refreshing must not restart a completed debounce.
    const delay = Math.max(0, typingUntil.current - clock());
    const refresh = kept.current;
    const timer = initial && !refresh ? undefined : setTimeout(() => { void request(initial, refresh); }, delay);
    const cancel = () => {
      clearTimeout(timer);
      flight.current?.abort();
      flight.current = null;
    };
    const unsubscribe = subscribeAuthGeneration(cancel);
    return () => { unsubscribe(); cancel(); };
  }, [base, request, focused, initial, typingUntil]);

  const loadMore = useCallback(() => request(page), [request, page]);
  return { page, kept: !!refreshing, fetching: !!current?.loading, error: current?.error, loadMore };
}
