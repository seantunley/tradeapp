/**
 * The Vehicle step's catalogue selects in the design's order (year of production, make, model, derivative, fuel,
 * gearbox). Each list is filtered by the fields chosen before it. Picking a value clears the later fields at once,
 * then checks each of them against its own filtered list: a field still offered comes back, a field the pick rules out
 * stays cleared with everything after it, and a field left with a single answer is filled (a derivative usually
 * settles fuel and gearbox). Only the latest pick's answer is applied (#239): a slower answer to an earlier pick is
 * dropped, and so is any answer once the form was replaced meanwhile (reset, a draft loaded, a disc applied: the
 * form's epoch moved) or the dealer switched to typing it in (invalidate). check() re-validates the whole selection
 * before submitting.
 */
import { useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { CATALOGUE, type CatalogueKey } from "./model";

type Lists = Record<string, (string | number)[]>;
type Value = string | number | null;
type Values = Record<CatalogueKey, Value>;

const cache = new Map<string, Promise<Lists>>();
export function loadOptions(q: string): Promise<Lists> {
  if (!cache.has(q)) {
    const p = apiFetch(`/api/vehicles/options${q ? `?${q}` : ""}`) as Promise<Lists>;
    cache.set(q, p);
    p.catch(() => cache.delete(q));
  }
  return cache.get(q)!;
}

const queryFor = (i: number, vals: Values) => {
  const p = new URLSearchParams();
  for (const f of CATALOGUE.slice(0, i)) if (vals[f.key] != null && vals[f.key] !== "") p.set(f.key, String(vals[f.key]));
  return p.toString();
};

/** After field `i` is picked: the values of every field, each later one checked against the catalogue filtered by
 * all the fields before it. A field that is no longer offered is cleared with everything after it; an empty field
 * with a single answer is filled. */
export async function settle(i: number, vals: Values, get: (q: string) => Promise<Lists> = loadOptions): Promise<Values> {
  const out = { ...vals };
  for (let j = i + 1; j < CATALOGUE.length; j++) {
    const f = CATALOGUE[j];
    const opts = (await get(queryFor(j, out)))[f.list] ?? [];
    const cur = out[f.key];
    if (cur != null && !opts.some((x) => String(x) === String(cur))) {
      for (const g of CATALOGUE.slice(j)) out[g.key] = null;
      break;
    }
    if (cur == null && opts.length === 1) out[f.key] = opts[0];
  }
  return out;
}

export function useCatalogue(vm: SubmitVehicleVM) {
  const values: Values = {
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
      loadOptions(q).then((r) => live && setLists((l) => (l[q] ? l : { ...l, [q]: r }))).catch(() => {});  // silent-ok: apiFetch reports a failed request; the list loads again when the choices change
    }
    return () => { live = false; };
  }, [key, vm.manualEntry]);

  /** A field's choices; the current value stays listed even before the list loads or if the catalogue lacks it. */
  const options = (i: number): (string | number)[] => {
    const list = lists[queries[i]]?.[CATALOGUE[i].list] ?? [];
    const cur = values[CATALOGUE[i].key];
    return cur != null && !list.some((x) => String(x) === String(cur)) ? [cur, ...list] : list;
  };

  const latest = useRef(0);
  /** Drop every answer still on its way (the dealer switched to typing the vehicle in). */
  const invalidate = () => { latest.current += 1; vm.bumpForm(); };
  const pick = async (i: number, v: Value) => {
    const n = ++latest.current;
    const epoch = vm.formEpoch.current;
    const vals = { ...values, [CATALOGUE[i].key]: v };
    const later = CATALOGUE.slice(i + 1);
    setters[CATALOGUE[i].key](v);
    // Nothing the pick may rule out stays selectable while its list loads (it comes back below if still offered).
    for (const f of later) if (values[f.key] != null) setters[f.key](null);
    let out: Values;
    try { out = await settle(i, vals); } catch { return; }
    // A newer pick decides, and a replaced form or a switch to typing it in keeps what it now holds.
    if (n !== latest.current || epoch !== vm.formEpoch.current) return;
    for (const f of later) if (out[f.key] != null) setters[f.key](out[f.key]);
  };

  /** Before submitting: every catalogue field checked against its filtered list. Returns null when the selection holds
   * as it is. Otherwise it clears what is no longer offered, fills what has a single answer, and returns a message:
   * the car is not sent with values the dealer hasn't seen (the submit pressed held the old ones). */
  const check = async (): Promise<string | null> => {
    if (vm.manualEntry) return null;
    const n = ++latest.current;
    const epoch = vm.formEpoch.current;
    let out: Values;
    try { out = await settle(-1, values); } catch { return "Couldn't check the vehicle against the catalogue. Try again."; }
    if (n !== latest.current || epoch !== vm.formEpoch.current) return "The vehicle changed while it was being checked. Submit again.";
    const changed = CATALOGUE.filter((f) => out[f.key] !== values[f.key]);
    for (const f of changed) setters[f.key](out[f.key]);
    const cleared = changed.filter((f) => out[f.key] == null);
    if (cleared.length) return `${cleared[0].label} no longer matches the catalogue. Choose it again.`;
    return changed.length ? `${changed[0].label} was filled in from the catalogue. Check it and submit again.` : null;
  };

  /** The field the catalogue has no value for on the chosen car (an electric car without a gearbox, say), or null. The
   * list can't complete such a car, so the step offers typing it in. */
  const missing = vm.manualEntry || !vm.derivative ? null : CATALOGUE.find((f, i) => {
    const l = i > 3 ? (lists[queries[i]] as any) : null;
    return l?.count > 0 && !l[f.list]?.length;
  })?.label ?? null;

  /** The chosen derivative's M&M code, from the list that offered it. */
  const mmCode = vm.derivative ? (lists[queries[3]] as any)?.derivative_mm_codes?.[vm.derivative] ?? null : null;

  return { values, setters, options, pick, invalidate, check, missing, mmCode: mmCode as string | null };
}
