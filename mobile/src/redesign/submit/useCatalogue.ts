/**
 * The Vehicle step's catalogue selects in the design's order (year of production, make, model, derivative, fuel,
 * gearbox). Each list is filtered by the fields chosen before it. Picking a value clears the later fields it rules out
 * and fills any later field left with a single answer (a derivative usually settles fuel and gearbox).
 */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { CATALOGUE, type CatalogueKey } from "./model";

type Lists = Record<string, (string | number)[]>;
type Value = string | number | null;

const cache = new Map<string, Promise<Lists>>();
function load(q: string): Promise<Lists> {
  if (!cache.has(q)) {
    const p = apiFetch(`/api/vehicles/options${q ? `?${q}` : ""}`) as Promise<Lists>;
    cache.set(q, p);
    p.catch(() => cache.delete(q));
  }
  return cache.get(q)!;
}

/** After field `i` is picked: the later fields to change, given the catalogue filtered up to `i`. A field the pick
 * rules out is cleared with everything after it; a field left with a single answer is filled. */
export function settleAfter(i: number, vals: Record<CatalogueKey, Value>, r: Lists): Partial<Record<CatalogueKey, Value>> {
  const out: Partial<Record<CatalogueKey, Value>> = {};
  let ruledOut = false;
  for (const f of CATALOGUE.slice(i + 1)) {
    const opts = r[f.list] ?? [];
    const cur = vals[f.key];
    if (ruledOut || (cur != null && !opts.some((x) => String(x) === String(cur)))) {
      ruledOut = true;
      if (cur != null) out[f.key] = null;
    } else if (cur == null && opts.length === 1) {
      out[f.key] = opts[0];
    }
  }
  return out;
}

const queryFor = (i: number, vals: Record<CatalogueKey, Value>) => {
  const p = new URLSearchParams();
  for (const f of CATALOGUE.slice(0, i)) if (vals[f.key] != null && vals[f.key] !== "") p.set(f.key, String(vals[f.key]));
  return p.toString();
};

export function useCatalogue(vm: SubmitVehicleVM) {
  const values: Record<CatalogueKey, Value> = {
    year_of_production: vm.yearOfProduction, make: vm.make, model: vm.model,
    derivative: vm.derivative, fuel_type: vm.fuelType, transmission: vm.transmission,
  };
  const setters: Record<CatalogueKey, (v: any) => void> = {
    year_of_production: (v) => vm.setYearOfProduction(v == null ? null : Number(v)), make: vm.setMake, model: vm.setModel,
    derivative: vm.setDerivative, fuel_type: vm.setFuelType, transmission: vm.setTransmission,
  };
  const queries = CATALOGUE.map((_, i) => queryFor(i, values));
  const key = queries.join("|");
  const [lists, setLists] = useState<Record<string, Lists>>({});
  useEffect(() => {
    if (vm.manualEntry) return;
    let live = true;
    for (const q of new Set(key.split("|"))) {
      load(q).then((r) => live && setLists((l) => (l[q] ? l : { ...l, [q]: r }))).catch(() => {});
    }
    return () => { live = false; };
  }, [key, vm.manualEntry]);

  /** A field's choices; the current value stays listed even before the list loads or if the catalogue lacks it. */
  const options = (i: number): (string | number)[] => {
    const list = lists[queries[i]]?.[CATALOGUE[i].list] ?? [];
    const cur = values[CATALOGUE[i].key];
    return cur != null && !list.some((x) => String(x) === String(cur)) ? [cur, ...list] : list;
  };

  const pick = async (i: number, v: Value) => {
    const vals = { ...values, [CATALOGUE[i].key]: v };
    setters[CATALOGUE[i].key](v);
    let r: Lists;
    try { r = await load(queryFor(i + 1, vals)); } catch { return; }
    for (const [k, v] of Object.entries(settleAfter(i, vals, r))) setters[k as CatalogueKey](v);
  };

  /** The chosen derivative's M&M code, from the list that offered it. */
  const mmCode = vm.derivative ? (lists[queries[3]] as any)?.derivative_mm_codes?.[vm.derivative] ?? null : null;

  return { values, setters, options, pick, mmCode: mmCode as string | null };
}
