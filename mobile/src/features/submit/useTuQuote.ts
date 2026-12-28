/**
 * The TransUnion trade value of the car being submitted (#331). TradeAPP doesn't value cars: the last step looks the
 * car up (POST /api/kredo/tu-values) and shows the trade value; submitting names the lookup (`quote_id`) and so
 * accepts it as the valuation. With no VIN, registration or mileage, or no value from TransUnion, the car still goes
 * straight to cover, without a valuation.
 *
 * - A value is shown ("ok") only with a recorded quote id: a value the submission couldn't carry is never offered.
 * - The lookup is made for the dealership the car is for (X-Dealership-Id, as the submit sends it), pinned to the
 *   session it started in (apiFetch `generation`), and its answer must name that dealership.
 * - TransUnion is paid: answers are kept per car, sign-in and dealership (at most MAX_KEPT, forgotten at any change
 *   of session and after a refused submit), a request already in flight is shared, and an answer older than the
 *   quote's life (24 h on the server) is asked again. The server also reuses identical lookups, serialises them and
 *   caps them per hour (services/tu_valuation).
 */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { guideMonth } from "@/src/features/vehicle/tuAnswer";
import { isVin, typedVin } from "@/src/utils/vin";

/** `other`: the variant TransUnion matched the VIN to, when it isn't the one picked (#1591). `guide`: the month of the
 *  guide the value is from, "January 2027" (#1593). */
export type TuQuote = { other?: string } & (
  | { state: "missing" | "loading" | "none" | "error"; trade: null; id: null }
  | { state: "ok"; trade: number; retail?: number | null; id: string; guide?: string | null });

/** `mm`: the car's M&M code. The server asks TransUnion by it only when the VIN finds no car (#1120), or another
 *  variant (#1591). */
export type QuoteInputs = {
  vin?: string | null; plate?: string | null; mileage?: string | number | null; year?: number | null; mm?: string | null;
};

const FRESH_MS = 23 * 3600 * 1000; // under the server's 24 h quote life
const MAX_KEPT = 50;
const answers = new Map<string, { quote: TuQuote; at: number }>();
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

/** Forget every kept answer: a change of session, or a submit refused because its quote no longer fits. */
export function forgetQuotes() {
  answers.clear();
  inFlight.clear();
}

subscribeAuthGeneration(forgetQuotes);

function keep(full: string, quote: TuQuote) {
  answers.delete(full);
  answers.set(full, { quote, at: Date.now() });
  while (answers.size > MAX_KEPT) answers.delete(answers.keys().next().value as string);
}

/** One lookup per car, session and dealership, shared by everyone asking for it meanwhile. */
export function lookUp(key: string, dealership: string | null): Promise<TuQuote> {
  const generation = authGeneration();
  const full = `${generation}|${dealership ?? ""}#${key}`;
  const kept = answers.get(full);
  if (kept && Date.now() - kept.at < FRESH_MS) return Promise.resolve(kept.quote);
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
      const guide = guideMonth(r?.guide);
      const other = r?.vin_vehicle ? { other: String(r.vin_vehicle.name || "another variant") } : {};
      const quote: TuQuote = !trade ? { state: "none", trade: null, id: null, ...other }
        : typeof r?.quote_id === "string" && r.quote_id ? { state: "ok", trade, retail, id: r.quote_id, ...(guide ? { guide } : {}), ...other }
          : ERROR; // a value without a recorded quote can't be accepted: not offered
      if (quote.state !== "error") keep(full, quote);
      return quote;
    })
    .catch((): TuQuote => ERROR) // not kept: asked again next time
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
    return () => { live = false; };
  }, [key, scope]); // eslint-disable-line react-hooks/exhaustive-deps -- dealership is part of scope
  if (!key) return MISSING;
  return held?.key === key && held.scope === scope ? held.quote : { state: "loading", trade: null, id: null };
}
