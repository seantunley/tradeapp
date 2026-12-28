/**
 * The TransUnion trade value of the car being submitted (#331). TradeAPP doesn't value cars: the last step looks the
 * car up (POST /api/kredo/tu-values) and shows the trade value; submitting names the lookup (`quote_id`) and so
 * accepts it as the valuation. With no VIN, registration or mileage, or no value from TransUnion, the car still goes
 * straight to cover, without a valuation.
 *
 * - A value is shown ("ok") only with a recorded quote id: a value the submission couldn't carry is never offered.
 * - The lookup is made for the dealership the car is for (X-Dealership-Id, as the submit sends it), pinned to the
 *   session it started in (apiFetch `generation`), and its answer must name that dealership.
 * - No answer is kept here: each time the last step is opened the server is asked, and Submit waits for it. The server
 *   reuses the lookups already paid for, but not one from an older TransUnion guide (#1592 review), serialises them and
 *   caps them per hour (services/tu_valuation). A request already in flight is shared.
 */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { isVin, typedVin } from "@/src/utils/vin";

/** `other`: the variant TransUnion matched the VIN to, when it isn't the one picked (#1591). */
export type TuQuote = { other?: string } & (
  | { state: "missing" | "loading" | "none" | "error"; trade: null; id: null }
  | { state: "ok"; trade: number; retail?: number | null; id: string });

/** `mm`: the car's M&M code. The server asks TransUnion by it only when the VIN finds no car (#1120), or another
 *  variant (#1591). */
export type QuoteInputs = {
  vin?: string | null; plate?: string | null; mileage?: string | number | null; year?: number | null; mm?: string | null;
};

const inFlight = new Map<string, Promise<TuQuote>>();
const ERROR: TuQuote = { state: "error", trade: null, id: null };

/** The lookup's key, or null when TransUnion can't be asked (no VIN, registration or mileage). */
export function quoteKey({ vin, plate, mileage, year, mm }: QuoteInputs): string | null {
  // Only a VIN that passes the one rule on its raw text is asked about, in its canonical form (#456): upper-casing
  // first could turn "ß" into "SS" and ask TransUnion about a VIN nobody typed.
  if (!isVin(vin)) return null;
  const v = typedVin(vin);
  const p = String(plate ?? "").replace(/\s+/g, "").toUpperCase();
  const km = parseInt(String(mileage ?? "").replace(/[^\d]/g, ""), 10);
  if (!p || !Number.isFinite(km) || km <= 0) return null;
  const code = /^\d{6,8}$/.test(String(mm ?? "").trim()) ? String(mm).trim() : "";
  return [v, p, km, year ?? "", ...(code ? [code] : [])].join("|");
}

/** One lookup at a time per car, session and dealership, shared by everyone asking for it meanwhile. */
export function lookUp(key: string, dealership: string | null): Promise<TuQuote> {
  const generation = authGeneration();
  const full = `${generation}|${dealership ?? ""}#${key}`;
  const going = inFlight.get(full);
  if (going) return going;
  const [vin, reg, mileage, year, mm] = key.split("|");
  const p = apiFetch("/api/kredo/tu-values", {
    method: "POST",
    generation,
    headers: dealership ? { "X-Dealership-Id": dealership } : undefined,
    body: JSON.stringify({ vin, reg, mileage: Number(mileage), ...(year ? { manufacture_year: Number(year) } : {}),
      ...(mm ? { mm_code: mm } : {}) }),
  })
    .then((r: any): TuQuote => {
      if (generation !== authGeneration()) return ERROR; // answered for another session: never shown
      if (dealership && r?.dealership_id && r.dealership_id !== dealership) return ERROR; // another dealership's
      const trade = typeof r?.trade === "number" && Number.isFinite(r.trade) && r.trade > 0 ? r.trade : null;
      const retail = typeof r?.retail === "number" && Number.isFinite(r.retail) && r.retail > 0 ? r.retail : null;
      const other = r?.vin_vehicle ? { other: String(r.vin_vehicle.name || "another variant") } : {};
      return !trade ? { state: "none", trade: null, id: null, ...other }
        : typeof r?.quote_id === "string" && r.quote_id ? { state: "ok", trade, retail, id: r.quote_id, ...other }
          : ERROR; // a value without a recorded quote can't be accepted: not offered
    })
    .catch((): TuQuote => ERROR)
    .finally(() => inFlight.delete(full));
  inFlight.set(full, p);
  return p;
}

const MISSING: TuQuote = { state: "missing", trade: null, id: null };

/** `dealership`: the dealership the car is for (a quote belongs to one). */
export function useTuQuote(inputs: QuoteInputs, on: boolean, dealership: string | null = null): TuQuote {
  const key = on ? quoteKey(inputs) : null;
  const scope = `${authGeneration()}|${dealership ?? ""}`;
  const [held, setHeld] = useState<{ key: string; scope: string; quote: TuQuote } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    void lookUp(key, dealership).then((quote) => { if (live) setHeld({ key, scope, quote }); });
    // Forgotten when the step is left: coming back is "loading", so Submit waits, until the server has answered again.
    return () => { live = false; setHeld(null); };
  }, [key, scope]); // eslint-disable-line react-hooks/exhaustive-deps -- dealership is part of scope
  if (!key) return MISSING;
  return held?.key === key && held.scope === scope ? held.quote : { state: "loading", trade: null, id: null };
}
