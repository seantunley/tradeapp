/** Give cover browse state: the three tabs' cars, the filters, sort and the sidebar (prototype #6a / #6b). */
import { useMemo, useState } from "react";

import { apiFetch } from "@/src/api";
import { useScopedLoad } from "../useScopedLoad";
import { browse, countLine, filtersOn, FIRST_SORT, makeCounts, nextSort, NO_FILTERS, type Filters, type GiveCar, type GiveSort, type GiveSortKey } from "./filters";
import { useSaved } from "./useSaved";
import { useSavedCars } from "./useSavedCars";

export type Tab = "waiting" | "given" | "declined";
const TAB_LIST: Tab[] = ["waiting", "given", "declined"];

/** The three lists. A load the person did not start (focus, foreground) is a visit, for "New since your last visit". */
export async function loadGive(signal: AbortSignal, visit: boolean) {
  const all = await Promise.all([
    apiFetch(`/api/cover/submissions${visit ? "?visit=1" : ""}`, { signal }),
    apiFetch("/api/cover/mine", { signal }),
    apiFetch("/api/cover/declined-submissions", { signal }),
  ]);
  const lists = {} as Record<Tab, GiveCar[]>;
  const cut = {} as Record<Tab, number | null>; // the server's row limit, when the list was cut at it
  TAB_LIST.forEach((k, i) => {
    lists[k] = all[i]?.submissions ?? [];
    cut[k] = all[i]?.truncated ? all[i].limit ?? null : null;
  });
  return { lists, cut, lastVisit: (all[0]?.last_visit_at ?? null) as string | null };
}

export function useGiveCover() {
  const { data, error, loading, reload } = useScopedLoad(loadGive, { watch: true }); // a new car shows without a refresh (#332)
  const lists = data?.lists;
  const lastVisit = data?.lastVisit ?? null;
  const [tab, setTab] = useState<Tab>("waiting");
  const [sort, setSort] = useState<GiveSort>(FIRST_SORT); // the desktop table's column sort; the phone's feed keeps the list order
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [sideShut, setSideShut] = useState(false);

  const cars = useMemo(() => lists?.[tab] ?? [], [lists, tab]);
  const view = useMemo(() => browse(cars, f, lastVisit), [cars, f, lastVisit]);
  const on = filtersOn(f);
  const saved = useSaved(f, lists?.waiting ?? [], lastVisit);
  const savedCars = useSavedCars(); // cars saved for later (#687)
  const [flashText, setFlashText] = useState<string | null>(null);
  return {
    loading, error, hasData: !!lists, tab, setTab, sort, sortBy: (k: GiveSortKey) => setSort((s) => nextSort(s, k)), f, lastVisit, sideShut, setSideShut, saved, savedCars,
    cut: data?.cut[tab] ?? null,
    flashText, flash: setFlashText, unflash: () => setFlashText(null),
    setAll: (x: Filters) => setF(x),
    set: (p: Partial<Filters>) => setF((x) => ({ ...x, ...p })),
    toggleIn: (k: "make" | "mil", v: any) => setF((x) => ({ ...x, [k]: (x[k] as any[]).includes(v) ? (x[k] as any[]).filter((y) => y !== v) : [...x[k], v] })),
    clear: () => setF(NO_FILTERS),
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
