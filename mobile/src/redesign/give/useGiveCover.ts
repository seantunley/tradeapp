/** Give cover browse state: the three tabs' cars, the filters, sort and the sidebar (prototype #6a / #6b). */
import { useCallback, useEffect, useMemo, useState } from "react";

import { apiFetch } from "@/src/api";
import { browse, countLine, filtersOn, makeCounts, NO_FILTERS, type Filters, type GiveCar } from "./filters";
import { useSaved } from "./useSaved";

export type Tab = "waiting" | "given" | "declined";

export function useGiveCover() {
  const [lists, setLists] = useState<Record<Tab, GiveCar[]> | null>(null);
  const [lastVisit, setLastVisit] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("waiting");
  const [sort, setSort] = useState<"new" | "km">("new");
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [sideShut, setSideShut] = useState(false);

  const apply = useCallback(([w, g, d]: any[]) => {
    setLists({ waiting: w?.submissions ?? [], given: g?.submissions ?? [], declined: d?.submissions ?? [] });
    setLastVisit(w?.last_visit_at ?? null);
  }, []);
  const fetchAll = (visit: boolean) => Promise.all([
    apiFetch(`/api/cover/submissions${visit ? "?visit=1" : ""}`),
    apiFetch("/api/cover/mine"),
    apiFetch("/api/cover/declined-submissions"),
  ]);
  useEffect(() => {
    let live = true;
    fetchAll(true).then((r) => live && apply(r)).catch((e: any) => live && setError(e?.message || "Couldn't load cars"));
    return () => { live = false; };
  }, [apply]);
  const load = (visit: boolean) => fetchAll(visit).then(apply).catch(() => {});

  const cars = useMemo(() => lists?.[tab] ?? [], [lists, tab]);
  const view = useMemo(() => browse(cars, f, sort, lastVisit), [cars, f, sort, lastVisit]);
  const on = filtersOn(f);
  const saved = useSaved(f, lists?.waiting ?? [], lastVisit);
  const [flashText, setFlashText] = useState<string | null>(null);
  return {
    loading: !lists, error, tab, setTab, sort, setSort, f, lastVisit, sideShut, setSideShut, saved,
    flashText, flash: setFlashText, unflash: () => setFlashText(null),
    setAll: (x: Filters) => setF(x),
    set: (p: Partial<Filters>) => setF((x) => ({ ...x, ...p })),
    toggleIn: (k: "make" | "mil", v: any) => setF((x) => ({ ...x, [k]: (x[k] as any[]).includes(v) ? (x[k] as any[]).filter((y) => y !== v) : [...x[k], v] })),
    clear: () => setF(NO_FILTERS),
    counts: { waiting: lists?.waiting.length ?? 0, given: lists?.given.length ?? 0, declined: lists?.declined.length ?? 0 },
    on,
    countLine: countLine(view.res.length, on, tab),
    makes: makeCounts(cars, f, lastVisit),
    provinces: [...new Set((lists?.waiting ?? []).concat(lists?.given ?? [], lists?.declined ?? []).map((c) => c.dealership_province).filter(Boolean) as string[])].sort(),
    years: [...new Set(cars.map((c) => c.year_registered ?? c.year_of_production).filter(Boolean) as number[])].sort(),
    ...view,
    reload: () => load(false),
  };
}

export type Give = ReturnType<typeof useGiveCover>;
