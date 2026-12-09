/** Give cover browse state: the three tabs' cars, the filters, sort and the sidebar (prototype #6a / #6b). */
import { useMemo, useState } from "react";
import { READ_MAX_AGE_MS } from "../sessionReadStore";
import { affects, type MutationHint } from "../listInvalidation";

import { apiFetch } from "@/src/api";
import { useScopedLoad } from "../useScopedLoad";
import { listReadStarted, useSessionList } from "../useSessionLists";
import { browse, countLine, filtersOn, FIRST_SORT, makeCounts, nextSort, NO_FILTERS, type Filters, type GiveCar, type GiveSort, type GiveSortKey } from "./filters";
import { useSaved } from "./useSaved";
import { useSavedCars } from "./useSavedCars";

export type Tab = "waiting" | "given" | "declined";
const TAB_LIST: Tab[] = ["waiting", "given", "declined"];

/** The three lists. A load the person did not start (focus, foreground) is a visit, for "New since your last visit". */
type Read = (signal?: AbortSignal, force?: boolean) => Promise<any>;
type FeedReads = { waiting: Read; given: Read; declined: Read };
const FEED_PROJECTIONS = ["waiting", "given", "declined"] as const;
export async function loadGive(signal: AbortSignal, visit: boolean, reads?: FeedReads, hint?: MutationHint) {
  const started = Date.now(); // before the reads: a save answered after this is newer than what they return (#688)
  const all = await Promise.all([
    // A visit advances server-side visit state: never cache or deduplicate it with a normal read.
    !visit && reads ? reads.waiting(signal, affects(hint, ["waiting"])) : apiFetch(`/api/cover/submissions${visit ? "?visit=1" : ""}`, { signal }),
    reads ? reads.given(signal, affects(hint, ["given"])) : apiFetch("/api/cover/mine", { signal }),
    reads ? reads.declined(signal, affects(hint, ["declined"])) : apiFetch("/api/cover/declined-submissions", { signal }),
  ]);
  return composeGive(all, started);
}
/** Pure validation is shared by network responses and an already authorized warm composite. */
export function composeGive(all: any[], started: number) {
  const lists = {} as Record<Tab, GiveCar[]>;
  const cut = {} as Record<Tab, number | null>; // the server's row limit, when the list was cut at it
  TAB_LIST.forEach((k, i) => {
    const reply = all[i];
    if (!Array.isArray(reply?.submissions) || reply.submissions.some((row: any) => typeof row?.id !== "string") ||
        (reply.truncated !== undefined && typeof reply.truncated !== "boolean") ||
        (reply.truncated === true && (!Number.isSafeInteger(reply.limit) || reply.limit <= 0))) {
      throw new Error("Invalid Cover Feed response");
    }
    lists[k] = reply.submissions;
    cut[k] = reply.truncated ? reply.limit : null;
  });
  if ((all[0]?.saved_ids !== undefined && (!Array.isArray(all[0].saved_ids) || all[0].saved_ids.some((id: any) => typeof id !== "string"))) ||
      (all[0]?.last_visit_at != null && typeof all[0].last_visit_at !== "string")) throw new Error("Invalid Cover Feed metadata");
  // The cars this user saved for later (#687), with the cars: always the signed-in user's, in this same scoped load.
  return { lists, cut, lastVisit: (all[0]?.last_visit_at ?? null) as string | null, saved: (all[0]?.saved_ids ?? []) as string[], started: listReadStarted(all[0], started),
    expiresAt: Math.min(...all.map((reply) => listReadStarted(reply, started))) + READ_MAX_AGE_MS };
}

export function useGiveCover() {
  const waiting = useSessionList("/api/cover/submissions");
  const given = useSessionList("/api/cover/mine");
  const declined = useSessionList("/api/cover/declined-submissions");
  const { data: loaded, error, loading, reload } = useScopedLoad<Awaited<ReturnType<typeof loadGive>>>((signal, visit, _publish, hint) => loadGive(signal, visit,
    waiting.enabled ? { waiting: waiting.read, given: given.read, declined: declined.read } : undefined, hint),
    { watch: true, watchLocalWrites: waiting.enabled, projections: FEED_PROJECTIONS, expiresAt: waiting.enabled ? (value) => value.expiresAt : undefined }); // preserve visit semantics and focused reconciliation
  const warm = useMemo(() => {
    if (!waiting.enabled || !waiting.snapshot || !given.snapshot || !declined.snapshot) return null;
    const all = [waiting.snapshot, given.snapshot, declined.snapshot];
    try { return composeGive(all.map((x) => x.value), Math.min(...all.map((x) => x.at))); }
    catch { return null; } // the primary loader reports malformed/partial responses
  }, [waiting.enabled, waiting.snapshot, given.snapshot, declined.snapshot]);
  // Never substitute a cached composite for a refused, expired or failed primary result.
  const data = loaded ?? (!error ? warm : null);
  const lists = data?.lists;
  const lastVisit = data?.lastVisit ?? null;
  const [tab, setTab] = useState<Tab>("waiting");
  const [sort, setSort] = useState<GiveSort>(FIRST_SORT); // the desktop table's column sort; the phone's feed keeps the list order
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [sideShut, setSideShut] = useState(false);
  const [filterScope, setFilterScope] = useState(waiting.scope);

  const cars = useMemo(() => lists?.[tab] ?? [], [lists, tab]);
  const base = useMemo(() => browse(cars, f, lastVisit), [cars, f, lastVisit]);
  const on = filtersOn(f);
  const saved = useSaved(f, lists?.waiting ?? [], lastVisit);
  const savedCars = useSavedCars(data?.saved ?? null, data?.started ?? null, waiting.enabled); // cars saved for later (#687)
  const [savedOnly, setSavedOnly] = useState(false); // the Saved filter, on top of the others
  const isSaved = (c: GiveCar) => savedCars.has(c.id);
  const savedN = base.res.filter(isSaved).length;
  const view = savedOnly ? { res: base.res.filter(isSaved), fresh: base.fresh.filter(isSaved), older: base.older.filter(isSaved) } : base;
  // Saved cars that are in none of the three lists any more (sold, out of the live feed with no cover from this user,
  // withdrawn): said, with a way to remove them. Only said when no list was cut, since then it could just be hidden.
  const inLists = new Set([...(lists?.waiting ?? []), ...(lists?.given ?? []), ...(lists?.declined ?? [])].map((c) => c.id));
  const uncut = !!data && !Object.values(data.cut).some(Boolean);
  const unavailable = uncut ? (data?.saved ?? []).filter((id) => savedCars.has(id) && !inLists.has(id)) : [];
  const [flashText, setFlashText] = useState<string | null>(null);
  if (filterScope !== waiting.scope) {
    setFilterScope(waiting.scope); setTab("waiting"); setSort(FIRST_SORT); setF(NO_FILTERS);
    setSideShut(false); setSavedOnly(false); setFlashText(null);
  }
  return {
    scope: waiting.scope, loading: loading && !lists, error, hasData: !!lists, tab, setTab, sort, sortBy: (k: GiveSortKey) => setSort((s) => nextSort(s, k)), f, lastVisit, sideShut, setSideShut, saved, savedCars,
    savedOnly, setSavedOnly, savedN, unavailable, forgetUnavailable: () => savedCars.forget(unavailable, reload),
    cut: data?.cut[tab] ?? null,
    flashText, flash: setFlashText, unflash: () => setFlashText(null),
    setAll: (x: Filters) => setF(x),
    set: (p: Partial<Filters>) => setF((x) => ({ ...x, ...p })),
    toggleIn: (k: "make" | "mil", v: any) => setF((x) => ({ ...x, [k]: (x[k] as any[]).includes(v) ? (x[k] as any[]).filter((y) => y !== v) : [...x[k], v] })),
    clear: () => { setF(NO_FILTERS); setSavedOnly(false); },
    // Before the lists load (or when they fail) the tabs show a dash, not a reassuring zero.
    counts: { waiting: lists?.waiting.length ?? "–", given: lists?.given.length ?? "–", declined: lists?.declined.length ?? "–" },
    on,
    countLine: lists ? countLine(view.res.length, on, tab) : "",
    makes: makeCounts(cars, f, lastVisit),
    provinces: [...new Set((lists?.waiting ?? []).concat(lists?.given ?? [], lists?.declined ?? []).map((c) => c.dealership_province).filter(Boolean) as string[])].sort(),
    years: [...new Set(cars.map((c) => c.year_registered ?? c.year_of_production).filter(Boolean) as number[])].sort(),
    ...view,
    reload,
  };
}

export type Give = ReturnType<typeof useGiveCover>;
