/** Give cover browse state: the three tabs' cars, the filters, sort and the sidebar (prototype #6a / #6b). */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useFocusEffect } from "expo-router";
import { readDealerList } from "../submissions/listThumbnails";
import { useScopedLoad } from "../useScopedLoad";
import { browse, countLine, filtersOn, FIRST_SORT, makeCounts, nextSort, NO_FILTERS, type Filters, type GiveCar, type GiveSort, type GiveSortKey } from "./filters";
import { useSaved } from "./useSaved";
import { useSavedCars } from "./useSavedCars";
import { preferred, type Picks } from "./picks";

export type Tab = "waiting" | "given" | "declined";
const TAB_LIST: Tab[] = ["waiting", "given", "declined"];

const pathFor = (tab: Tab | "saved", visit = false, start = 0) => {
  const path = tab === "waiting" ? `/api/cover/submissions?worklist=1&personal=1${visit ? "&visit=1" : ""}&`
    : tab === "saved" ? "/api/cover/submissions?worklist=1&saved_only=1&"
    : tab === "given" ? "/api/cover/mine?" : "/api/cover/declined-submissions?";
  return path + "window=40" + (start ? "&start=" + start : "");
};

/** The three lists. A load the person did not start (focus, foreground) is a visit, for "New since your last visit". */
export async function loadGive(signal: AbortSignal, visit: boolean) {
  const started = Date.now(); // before the reads: a save answered after this is newer than what they return (#688)
  const all = await Promise.all([
    readDealerList(pathFor("waiting", visit), "thumbnail", signal, "waiting"),
    readDealerList(pathFor("given"), "thumbnail", signal, "given"),
    readDealerList(pathFor("declined"), "thumbnail", signal, "declined"),
  ]);
  const lists = {} as Record<Tab, GiveCar[]>;
  const next = {} as Record<Tab | "saved", number | null>;
  const cut = {} as Record<Tab, number | null>; // the server's row limit, when the list was cut at it
  TAB_LIST.forEach((k, i) => {
    lists[k] = all[i]?.submissions ?? [];
    next[k] = all[i]?.next_start ?? null;
    cut[k] = all[i]?.truncated ? all[i].limit ?? null : null;
  });
  // The cars this user saved for later (#687), with the cars: always the signed-in user's, in this same scoped load.
  const first = all[0]?.change_version;
  const version = typeof first === "string" && all.every(r => r?.change_version === first) ? first : null;
  const picks = all[0]?.picks as Picks | null | undefined; // undefined on an older server, null on first visit
  // Saved has its own indexed list when some saved cars are beyond the first three pages.
  next.saved = TAB_LIST.some(k => next[k] != null) && all[0]?.saved_ids?.length ? 0 : null;
  return { lists, next, cut, version, picks, learning: all[0]?.learning === true, updatedAt: Date.now(), lastVisit: (all[0]?.last_visit_at ?? null) as string | null, saved: (all[0]?.saved_ids ?? []) as string[], started };
}

export function useGiveCover() {
  const flight = useRef<AbortController | null>(null);
  useFocusEffect(useCallback(() => () => {
    flight.current?.abort();
    flight.current = null;
  }, []));
  // Skip matching poll notifications only. Focus must still record the visit and reread saved cars.
  const { data, error, loading, reload } = useScopedLoad(loadGive, {
    watch: true, clearOnDenied: true, versionOf: result => result.version,
  });
  const lastVisit = data?.lastVisit ?? null;
  const [tab, setTab] = useState<Tab>("waiting");
  const [sort, setSort] = useState<GiveSort>(FIRST_SORT); // the desktop table's column sort; the phone's feed keeps the list order
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [sideShut, setSideShut] = useState(false);

  const [savedOnly, setSavedOnly] = useState(false);
  const active = savedOnly ? "saved" : tab;
  type Snapshot = NonNullable<typeof data>;
  type Pages = { base: Snapshot; lists: Snapshot["lists"]; next: Snapshot["next"]; saved: GiveCar[] };
  const [pages, setPages] = useState<Pages | null>(null);
  const [pending, setPending] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState<{ base: Snapshot; tab: typeof active } | null>(null);
  // A new first page or a scope change immediately supersedes the previous continuation.
  const fetching = !!pending && pending === data;
  const pageError = failed && failed.base === data && failed.tab === active ? "Couldn’t load more cars. Try again." : null;
  if (pages && pages.base !== data) setPages(null);
  if (failed && failed.base !== data) setFailed(null);
  useEffect(() => () => { flight.current?.abort(); flight.current = null; }, [data]);
  const extra = pages && pages.base === data ? pages : null;
  const lists = extra?.lists ?? data?.lists;
  const next = extra?.next ?? data?.next;
  const more = next?.[active] != null;
  const loadMore = useCallback(async () => {
    const start = next?.[active];
    if (!data || !lists || !next || start == null || flight.current) return;
    const controller = new AbortController();
    flight.current = controller;
    setPending(data);
    setFailed(null);
    controller.signal.addEventListener("abort", () => setPending(null), { once: true });
    try {
      const result = await readDealerList(pathFor(active, false, start), "thumbnail", controller.signal,
        active === "saved" ? "shared" : active);
      if (controller.signal.aborted) return;
      if (data.version && result?.change_version !== data.version) { reload(); return; }
      if (!Array.isArray(result?.submissions) || (result?.next_start != null && result.next_start <= start))
        throw new Error("Invalid page");
      const saved = extra?.saved ?? [];
      const previous = active === "saved" ? saved : lists[active];
      const merged = new Map(previous.map(car => [car.id, car]));
      for (const car of result.submissions) merged.set(car.id, car);
      const rows = [...merged.values()];
      setPages({ base: data, next: { ...next, [active]: result.next_start ?? null },
        lists: active === "saved" ? lists : { ...lists, [active]: rows },
        saved: active === "saved" ? rows : saved });
    } catch (e: any) {
      if (!controller.signal.aborted) {
        if ([401, 403, 404].includes(e?.status)) { setPages(null); reload(); }
        else setFailed({ base: data, tab: active });
      }
    } finally {
      if (flight.current === controller) { flight.current = null; setPending(null); }
    }
  }, [active, data, lists, next, extra, reload]);
  useEffect(() => {
    if (!savedOnly || next?.saved !== 0 || pageError) return;
    // Let a superseding scope or tab cancel the automatic Saved request before it starts.
    let cancelled = false;
    void Promise.resolve().then(() => { if (!cancelled) return loadMore(); });
    return () => { cancelled = true; };
  }, [savedOnly, next, pageError, loadMore]);
  const [tuning, tune] = useState<string | null>(null);
  const [editing, edit] = useState(false);
  const [manual, setManual] = useState(false);
  const [local, setLocal] = useState<{ picks: Picks; learning: boolean; at: number } | null>(null);
  const awaitingWindow = !!local && !!data && local.at >= data.started;
  const settings = awaitingWindow ? local : data;
  const picks = settings?.picks;
  const learning = !!settings?.learning;
  const waiting = !savedOnly && tab === "waiting";
  const personalised = waiting && !!picks && (Object.keys(picks).length > 0 || (learning && !!lists?.waiting.some(c => c.preference_bonus > 0)));
  const forYou = personalised && !manual;
  const savePicks = (value: Picks, learn: boolean, fromFeed = false) => {
    setLocal({ picks: value, learning: learn, at: Date.now() });
    edit(false);
    if (!fromFeed) setManual(false);
    tune(null);
    reload();
  };
  // Saved is a standalone tab on desktop and phones. Use the already scoped lists, once per vehicle.
  const { combined, byId, provinces } = useMemo(() => {
    const all = new Map<string, GiveCar>();
    const regions = new Set<string>();
    if (lists) for (const key of TAB_LIST) {
      for (const car of lists[key]) {
        if (!all.has(car.id)) all.set(car.id, car);
        if (car.dealership_province) regions.add(car.dealership_province);
      }
    }
    for (const car of extra?.saved ?? []) {
      if (!all.has(car.id)) all.set(car.id, car);
      if (car.dealership_province) regions.add(car.dealership_province);
    }
    return { combined: [...all.values()], byId: all, provinces: [...regions].sort() };
  }, [lists, extra]);
  const cars = useMemo(() => savedOnly ? combined : lists?.[tab] ?? [], [savedOnly, combined, lists, tab]);
  const years = useMemo(() => [...new Set(cars.map((c) => c.year_registered ?? c.year_of_production)
    .filter(Boolean) as number[])].sort(), [cars]);
  const makes = useMemo(() => makeCounts(cars, f, lastVisit), [cars, f, lastVisit]);
  const base = useMemo(() => {
    const result = browse(cars, f, lastVisit);
    if (personalised && picks) return { ...result, ...preferred(result.res, picks, learning) };
    return { ...result, recommendations: null };
  }, [cars, f, lastVisit, personalised, picks, learning]);
  const on = filtersOn(f);
  const saved = useSaved(f, lists?.waiting ?? [], lastVisit);
  const savedCars = useSavedCars(data?.saved ?? null, data?.started ?? null); // cars saved for later (#687)
  const isSaved = (c: GiveCar) => savedCars.has(c.id);
  const savedN = combined.reduce((n, car) => n + Number(isSaved(car)), 0);
  const savedLabel = next?.saved != null ? savedN + "+" : savedN;
  const view = savedOnly ? { res: base.res.filter(isSaved), fresh: base.fresh.filter(isSaved), older: base.older.filter(isSaved) } : base;
  // Saved cars that are in none of the three lists any more (sold, out of the live feed with no cover from this user,
  // withdrawn): said, with a way to remove them. Only said when no list was cut, since then it could just be hidden.
  const uncut = !!data && (!Object.values(data.cut).some(Boolean) || (!!extra && data.next.saved === 0 && next?.saved == null));
  const unavailable = uncut ? (data?.saved ?? []).filter((id) => savedCars.has(id) && !byId.has(id)) : [];
  const [flashText, setFlashText] = useState<string | null>(null);
  const count = (key: Tab) => !lists ? "–" : next?.[key] != null ? lists[key].length + "+" : lists[key].length;
  return {
    more, fetching, loadMore, pageError,
    // A save or a successful cover can move a car to another list while its detail is still open.
    listedCar: (id: string) => byId.get(id),
    tuning, tune, waitingCars: lists?.waiting ?? [],
    picks, learning, editing, edit, savePicks, personalised, forYou, restoreOrder: () => setManual(false),
    // Restart the phone pager once the personalised window arrives. An older favourite may have been
    // beyond the previous read cap. Routine refreshes must still keep the current car by identity.
    preferenceKey: JSON.stringify([picks, learning, awaitingWindow]),
    cars, updatedAt: data?.updatedAt, loading, error, hasData: !!lists, tab, setTab, sort,
    sortBy: (key: GiveSortKey) => {
      if (personalised) setManual(true);
      setSort(s => forYou ? { key, dir: 1 } : nextSort(s, key));
    },
    f, lastVisit, sideShut, setSideShut, saved, savedCars,
    savedOnly, setSavedOnly, savedN, savedLabel, unavailable, forgetUnavailable: () => savedCars.forget(unavailable, reload),
    cut: data?.next && Object.values(data.next).some(n => n != null) ? null : savedOnly && data ? Object.values(data.cut).find(Boolean) ?? null : data?.cut[tab] ?? null,
    flashText, flash: setFlashText, unflash: () => setFlashText(null),
    setAll: (x: Filters) => setF(x),
    set: (p: Partial<Filters>) => setF((x) => ({ ...x, ...p })),
    toggleIn: (k: "make" | "mil", v: any) => setF((x) => ({ ...x, [k]: (x[k] as any[]).includes(v) ? (x[k] as any[]).filter((y) => y !== v) : [...x[k], v] })),
    clear: () => { setF(NO_FILTERS); setSavedOnly(false); },
    // Before the lists load (or when they fail) the tabs show a dash, not a reassuring zero.
    counts: { waiting: count("waiting"), given: count("given"), declined: count("declined") },
    on,
    countLine: lists ? countLine(view.res.length, on, tab) : "",
    makes, provinces, years,
    ...view,
    recommendations: base.recommendations,
    reload,
  };
}

export type Give = ReturnType<typeof useGiveCover>;
