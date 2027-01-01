/** Give cover browse state: the three tabs' cars, the filters, sort and the sidebar (prototype #6a / #6b). */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useFocusEffect } from "expo-router";
import { Platform } from "react-native";
import type { PhotoNetwork } from "../photoPlan";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { clock } from "@/src/utils/clientPerformance";
import { readDealerList } from "../submissions/listThumbnails";
import { useDesk } from "../tokens";
import { hasWindow, orderFor, queryFor, readingCar, useGiveWindow, type GiveWindow } from "./useGiveWindow";
import { useScopedLoad } from "../useScopedLoad";
import { browse, countLine, filtersOn, isNew, FIRST_SORT, makeCounts, nextSort, NO_FILTERS, type Filters, type GiveCar, type GiveSort, type GiveSortKey } from "./filters";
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

function phonePreview() {
  if (Platform.OS !== "web" || typeof navigator === "undefined") return false;
  const network = (navigator as Navigator & { connection?: PhotoNetwork }).connection;
  return !network?.saveData && network?.effectiveType !== "2g" && network?.effectiveType !== "slow-2g";
}

type TabResult = Awaited<ReturnType<typeof readDealerList>>;
type Batch = { generation: number; desktop: boolean; started: number; visit: boolean };
type Results = Partial<Record<Tab, TabResult>>;

function snapshotOf(batch: Batch, results: Results, failed: Tab[]) {
  const { generation, desktop, started } = batch;
  const all = TAB_LIST.map(tab => results[tab]);
  const windows: Partial<Record<Tab, GiveWindow>> = {};
  const lists = {} as Record<Tab, GiveCar[]>;
  const next = {} as Record<Tab | "saved", number | null>;
  const cut = {} as Record<Tab, number | null>; // the server's row limit, when the list was cut at it
  TAB_LIST.forEach((k, i) => {
    if (hasWindow(all[i])) windows[k] = all[i];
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
  return { batch, results, failed, lists, windows, desktop, generation, next, cut, version, picks, learning: all[0]?.learning === true,
    updatedAt: Date.now(), lastVisit: (all[0]?.last_visit_at ?? null) as string | null, saved: (all[0]?.saved_ids ?? []) as string[], started };
}

type Snapshot = ReturnType<typeof snapshotOf>;

/** Publish each first page independently. Only a complete, matching set can skip a later change poll. */
export async function loadGive(signal: AbortSignal, visit: boolean, desktop = false, publish?: (data: Snapshot) => void,
  { previous, retryTab }: { previous?: Snapshot | null; retryTab?: Tab } = {}) {
  // A retry keeps the earlier start so a late answer cannot overwrite newer saved-car presses (#688).
  const retry = retryTab ? previous : null;
  const batch = { generation: authGeneration(), desktop, visit, started: retry?.started ?? Date.now() };
  const results = { ...retry?.results };
  const failed = retry?.failed.filter(k => k !== retryTab) ?? [];
  const reads = TAB_LIST.filter(tab => !results[tab] && !failed.includes(tab));
  let remaining = reads.length;
  let waitingError: unknown;
  let refreshError: unknown;
  await Promise.all(reads.map(async tab => {
    const visiting = tab === "waiting" && visit;
    const picture = visiting && !desktop && phonePreview() ? "&first_picture=1" : "";
    try {
      const value = await readDealerList(pathFor(tab, visiting) + picture + orderFor(tab, desktop), "thumbnail", signal, tab);
      if (!Array.isArray(value?.submissions)) throw new Error("Couldn’t load these cars.");
      results[tab] = value;
    } catch (e: any) {
      // A permission change invalidates the entire scoped snapshot, including any preview already shown.
      if (signal.aborted || batch.generation !== authGeneration() || [401, 403, 404].includes(e?.status)) throw e;
      if (tab === "waiting") waitingError = e;
      if (previous?.generation === batch.generation && previous.results[tab]) refreshError = e || new Error("temporarily unavailable");
      failed.push(tab);
    }
    if (--remaining && Object.keys(results).length) publish?.(snapshotOf(batch, { ...results }, [...failed]));
  }));
  // Wait for every sibling so a late refusal always clears the whole scope, even after a 503.
  // Once loaded, no tab (including Waiting's saves and personal order) should disappear on refresh.
  if (refreshError) throw refreshError;
  if (!Object.keys(results).length) throw waitingError; // full outage: keep the last complete load and show Retry
  return snapshotOf(batch, results, failed);
}

export function useGiveCover() {
  const flight = useRef<AbortController | null>(null);
  const desktop = useDesk();
  const [focused, setFocused] = useState(true);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => { setFocused(false); flight.current?.abort(); flight.current = null; };
  }, []));
  // Skip matching poll notifications only. Focus must still record the visit and reread saved cars.
  const session = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const { data: snapshot, error: listError, loading: listLoading, reload, retryWith } = useScopedLoad<Snapshot>((signal, visit, publish, previous) => loadGive(signal, visit, desktop, publish, { previous }), {
    requestKey: String(session), watch: true, clearOnDenied: true, versionOf: result => result.version,
  });
  // Even signing back in as the same user must discard pages and timers from the earlier session.
  const outdated = snapshot?.generation != null && snapshot.generation !== session;
  const data = outdated ? null : snapshot;
  const [tab, setTab] = useState<Tab>("waiting");
  // Until the visit answers, another tab's own baseline keeps its first page usable without an extra query.
  const lastVisit = data?.results.waiting ? data.lastVisit : data?.windows[tab]?.last_visit_at ?? null;
  const [sort, setSort] = useState<GiveSort>(FIRST_SORT); // the order the dealer chose; it counts only while `manual`
  const [f, setF] = useState<Filters>(NO_FILTERS);
  // Only live keystrokes need grouping. A committed filter sheet or saved
  // search is already complete, even when it contains a text query.
  const typingUntil = useRef(0);
  const [sideShut, setSideShut] = useState(false);

  const [savedOnly, setSavedOnly] = useState(false);
  const [manual, setManual] = useState(false);
  const active = savedOnly ? "saved" : tab;
  // Older servers omit the whole-list totals. Keep their local filters and continuation protocol.
  const key = savedOnly ? "waiting" : tab;
  const source = data?.windows?.[key];
  const failedTab = data?.failed.includes(key) ? key : savedOnly && !source ? data?.failed[0] : undefined;
  const awaiting = !!data && !failedTab && (!data.results[key] || (savedOnly && !source && TAB_LIST.some(t => !data.results[t])));
  const retry = () => {
    if (!data || !failedTab || listError || data.generation !== authGeneration()) return reload();
    const visiting = data.batch.visit && !data.results.waiting && !data.failed.includes("waiting");
    retryWith(signal => loadGive(signal, visiting, data.desktop, undefined, { previous: data, retryTab: failedTab }));
  };
  const remote = !!source;
  const order = orderFor(active, desktop, sort, manual);
  const initial = source && active !== "saved" && !filtersOn(f) && order === orderFor(active, !!data?.desktop)
    && (source.last_visit_at ?? null) === lastVisit ? source : undefined;
  const query = pathFor(active) + order + queryFor(f, lastVisit);
  const listed = JSON.stringify([active, order, queryFor(f, null), data?.picks, data?.learning]); // new picks start the list again
  const [reading] = useState(readingCar);
  const remoteList = useGiveWindow(remote && data ? data.batch : null, active, query, listed, initial, focused, typingUntil, reload, reading);
  const page = remote ? remoteList.page : undefined;
  const loading = listLoading || (!listError && (outdated || awaiting || (remote && !page && !remoteList.error)));
  const error = listError ?? (failedTab || (remoteList.kept && remoteList.error) ? "temporarily unavailable" : !page ? remoteList.error ?? null : null);
  type Pages = { base: Snapshot; lists: Snapshot["lists"]; next: Snapshot["next"]; saved: GiveCar[] };
  const [pages, setPages] = useState<Pages | null>(null);
  const [pending, setPending] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState<{ base: Snapshot; tab: typeof active } | null>(null);
  // A new first page or a scope change immediately supersedes the previous continuation.
  const fetching = remote ? remoteList.fetching : !!pending && pending === data;
  const pageError = remote ? (page && remoteList.error) || null : failed && failed.base === data && failed.tab === active ? "Couldn’t load more cars. Try again." : null;
  if (pages && pages.base !== data) setPages(null);
  if (failed && failed.base !== data) setFailed(null);
  useEffect(() => () => { flight.current?.abort(); flight.current = null; }, [data, active]);
  const extra = pages && pages.base === data ? pages : null;
  const lists = extra?.lists ?? data?.lists;
  const next = extra?.next ?? data?.next;
  const more = remote ? page?.next_start != null : next?.[active] != null;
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
    if (remote || !savedOnly || next?.saved !== 0 || pageError) return;
    // Let a superseding scope or tab cancel the automatic Saved request before it starts.
    let cancelled = false;
    void Promise.resolve().then(() => { if (!cancelled) return loadMore(); });
    return () => { cancelled = true; };
  }, [remote, savedOnly, next, pageError, loadMore]);
  const [tuning, tune] = useState<string | null>(null);
  const [editing, edit] = useState(false);
  const [local, setLocal] = useState<{ picks: Picks; learning: boolean; at: number } | null>(null);
  const awaitingWindow = !!local && !!data && local.at >= data.started;
  const settings = awaitingWindow ? local : data;
  const picks = settings?.picks;
  const learning = !!settings?.learning;
  const waiting = !savedOnly && tab === "waiting";
  const personalised = waiting && !!picks && ((awaitingWindow ? undefined : source?.personalised)
    ?? (Object.keys(picks).length > 0 || (learning && !!lists?.waiting.some(c => c.preference_bonus > 0))));
  const forYou = personalised && !manual;
  const savePicks = (value: Picks, learn: boolean, fromFeed = false) => {
    setLocal({ picks: value, learning: learn, at: Date.now() });
    edit(false);
    if (!fromFeed) setManual(false);
    tune(null);
    reload();
  };
  // Saved is a standalone tab on desktop and phones. Use the already scoped lists, once per vehicle.
  const { combined, byId, provinces: localProvinces } = useMemo(() => {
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
    for (const car of page?.submissions ?? []) all.set(car.id, car);
    return { combined: [...all.values()], byId: all, provinces: [...regions].sort() };
  }, [lists, extra, page]);
  const cars = useMemo(() => remote ? page?.submissions ?? [] : savedOnly ? combined : lists?.[tab] ?? [],
    [remote, page, savedOnly, combined, lists, tab]);
  const provinces = page?.provinces ?? source?.provinces ?? localProvinces;
  const years = useMemo(() => page?.years ?? source?.years ?? [...new Set(cars.map((c) => c.year_registered ?? c.year_of_production)
    .filter(Boolean) as number[])].sort(), [cars, page, source]);
  const makes = useMemo(() => page?.makes ?? source?.makes ?? makeCounts(cars, f, lastVisit), [cars, f, lastVisit, page, source]);
  const base = useMemo(() => {
    if (remote) {
      // The server selected and ordered the whole matching set before taking this page.
      return { res: cars, fresh: cars.filter(car => isNew(car, lastVisit)), older: cars.filter(car => !isNew(car, lastVisit)),
        recommendations: personalised && picks ? preferred(cars, picks, learning).recommendations : null };
    }
    const result = browse(cars, f, lastVisit);
    if (personalised && picks) return { ...result, ...preferred(result.res, picks, learning) };
    return { ...result, recommendations: null };
  }, [remote, cars, f, lastVisit, personalised, picks, learning]);
  const on = filtersOn(f);
  const saved = useSaved(f, lists?.waiting ?? [], lastVisit, data?.windows?.waiting?.next_start != null);
  const savedList = (remoteList.kept ? undefined : page?.saved_ids) ?? data?.saved; // never an older list than `started`
  const savedCars = useSavedCars(savedList ?? null, data?.started ?? null); // cars saved for later (#687)
  const isSaved = (c: GiveCar) => savedCars.has(c.id);
  const savedIds = new Set(savedList ?? []);
  const removed = savedOnly && remote ? cars.filter(car => !isSaved(car)).length : 0;
  const savedN = remote ? (savedOnly && page ? Math.max(0, (page.saved_total ?? page.unfiltered_total) - removed) : undefined)
    ?? [...savedIds].filter(savedCars.has).length + combined.filter(car => !savedIds.has(car.id) && isSaved(car)).length
    : combined.reduce((n, car) => n + Number(isSaved(car)), 0);
  const savedLabel = !remote && next?.saved != null ? savedN + "+" : savedN;
  const view = savedOnly ? { res: base.res.filter(isSaved), fresh: base.fresh.filter(isSaved), older: base.older.filter(isSaved) } : base;
  // Saved cars that are in none of the three lists any more (sold, out of the live feed with no cover from this user,
  // withdrawn): said, with a way to remove them. Only said when no list was cut, since then it could just be hidden.
  const uncut = !!data && TAB_LIST.every(k => data.results[k]) && (!Object.values(data.cut).some(Boolean) || (!!extra && data.next.saved === 0 && next?.saved == null));
  const unavailable = remote ? (page?.unavailable_saved_ids ?? []).filter(savedCars.has) : uncut ? (data?.saved ?? []).filter((id) => savedCars.has(id) && !byId.has(id)) : [];
  const [flashText, setFlashText] = useState<string | null>(null);
  const count = (key: Tab) => !lists || !data?.results[key] ? "–" : (key === active ? page?.unfiltered_total : undefined)
    ?? data?.windows?.[key]?.unfiltered_total ?? (next?.[key] != null ? lists[key].length + "+" : lists[key].length);
  const total = page ? Math.max(0, page.total - removed) : view.res.length;
  return {
    remote, total, freshTotal: page?.fresh_total, more, fetching, loadMore: remote ? remoteList.loadMore : loadMore, pageError,
    /** Tell the list which car is being read: a refresh keeps it while it is still in the list. */
    reading: reading.set,
    // A save or a successful cover can move a car to another list while its detail is still open.
    listedCar: (id: string) => byId.get(id),
    // Gone from all three lists. Only known when each was read to its end: past the first page a car is just not loaded.
    leftLists: (id: string) => !!data && TAB_LIST.every(k => data.results[k] && next?.[k] == null && !data.cut[k]) && !byId.has(id),
    tuning, tune, waitingCars: lists?.waiting ?? [],
    picks, learning, editing, edit, savePicks, personalised, forYou, restoreOrder: () => setManual(false),
    // Restart the phone's list once the personalised window arrives. An older favourite may have been
    // beyond the previous read cap. Routine refreshes must still keep the current car by identity.
    preferenceKey: JSON.stringify([picks, learning, awaitingWindow]),
    cars, updatedAt: data?.updatedAt, loading, error, hasData: !!lists && !awaiting && !failedTab && (!remote || !!page), tab, setTab, sort,
    /** An order was chosen on a phone; `restoreOrder` goes back to the list's own. */
    manual, sortTo: (next: GiveSort) => { setManual(true); setSort(next); },
    sortBy: (key: GiveSortKey) => {
      setManual(true);
      setSort(s => forYou ? { key, dir: 1 } : nextSort(s, key));
    },
    f, lastVisit, sideShut, setSideShut, saved, savedCars,
    savedOnly, setSavedOnly, savedN, savedLabel, unavailable, forgetUnavailable: () => savedCars.forget(unavailable, reload),
    cut: remote ? null : data?.next && Object.values(data.next).some(n => n != null) ? null : savedOnly && data ? Object.values(data.cut).find(Boolean) ?? null : data?.cut[tab] ?? null,
    flashText, flash: setFlashText, unflash: () => setFlashText(null),
    setAll: (x: Filters) => { typingUntil.current = 0; setF(x); },
    set: (p: Partial<Filters>) => {
      if (p.q !== undefined) typingUntil.current = p.q.trim() ? clock() + 280 : 0;
      setF((x) => ({ ...x, ...p }));
    },
    toggleIn: (k: "make" | "mil", v: any) => setF((x) => ({ ...x, [k]: (x[k] as any[]).includes(v) ? (x[k] as any[]).filter((y) => y !== v) : [...x[k], v] })),
    clear: () => { typingUntil.current = 0; setF(NO_FILTERS); setSavedOnly(false); },
    // Before the lists load (or when they fail) the tabs show a dash, not a reassuring zero.
    counts: { waiting: count("waiting"), given: count("given"), declined: count("declined") },
    on,
    countLine: lists && !awaiting && !failedTab && (!remote || page) ? countLine(total, on, active) : "",
    makes, provinces, years,
    ...view,
    recommendations: base.recommendations,
    reload, retry,
  };
}

export type Give = ReturnType<typeof useGiveCover>;
