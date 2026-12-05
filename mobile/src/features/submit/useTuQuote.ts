/**
 * The TransUnion trade value of the car being submitted (#331). TradeAPP doesn't value cars: the last step looks the
 * car up (POST /api/kredo/tu-values) and shows the trade value; submitting names the lookup (`quote_id`) and so
 * accepts it as the valuation. With no VIN, registration or mileage, or no value from TransUnion, the car still goes
 * straight to cover, without a valuation.
 *
 * TransUnion is paid, so a lookup is asked once per car (VIN, registration, mileage, year), sign-in and dealership:
 * answers are kept for the session (not just the last one), a request already in flight is shared (StrictMode, going
 * back and forth), and an answer older than the quote's life (24 h on the server) is asked again. The server also
 * reuses a fresh identical lookup and caps lookups per hour (services/tu_valuation).
 */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

export type TuQuote =
  | { state: "missing" | "loading" | "none" | "error"; trade: null; id: null }
  | { state: "ok"; trade: number; id: string | null };

export type QuoteInputs = { vin?: string | null; plate?: string | null; mileage?: string | number | null; year?: number | null };

const FRESH_MS = 23 * 3600 * 1000; // under the server's 24 h quote life
const answers = new Map<string, { quote: TuQuote; at: number }>();
const inFlight = new Map<string, Promise<TuQuote>>();

/** The lookup's key, or null when TransUnion can't be asked (no VIN, registration or mileage). */
export function quoteKey({ vin, plate, mileage, year }: QuoteInputs): string | null {
  const v = String(vin ?? "").trim().toUpperCase();
  const p = String(plate ?? "").replace(/\s+/g, "").toUpperCase();
  const km = parseInt(String(mileage ?? "").replace(/[^\d]/g, ""), 10);
  if (!v || v === "TBC" || !p || !Number.isFinite(km) || km <= 0) return null;
  return [v, p, km, year ?? ""].join("|");
}

/** One lookup per key, shared by everyone asking for it meanwhile. */
export function lookUp(key: string, scope: string): Promise<TuQuote> {
  const full = `${scope}#${key}`;
  const kept = answers.get(full);
  if (kept && Date.now() - kept.at < FRESH_MS) return Promise.resolve(kept.quote);
  const going = inFlight.get(full);
  if (going) return going;
  const [vin, reg, mileage, year] = key.split("|");
  const p = apiFetch("/api/kredo/tu-values", {
    method: "POST",
    body: JSON.stringify({ vin, reg, mileage: Number(mileage), ...(year ? { manufacture_year: Number(year) } : {}) }),
  })
    .then((r: any): TuQuote => {
      const trade = typeof r?.trade === "number" && Number.isFinite(r.trade) && r.trade > 0 ? r.trade : null;
      const quote: TuQuote = trade ? { state: "ok", trade, id: r?.quote_id ?? null } : { state: "none", trade: null, id: null };
      answers.set(full, { quote, at: Date.now() });
      return quote;
    })
    .catch((): TuQuote => ({ state: "error", trade: null, id: null })) // not kept: asked again next time
    .finally(() => inFlight.delete(full));
  inFlight.set(full, p);
  return p;
}

/** For tests: forget every answer. */
export function forgetQuotes() {
  answers.clear();
  inFlight.clear();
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
    void lookUp(key, scope).then((quote) => { if (live) setHeld({ key, scope, quote }); });
    return () => { live = false; };
  }, [key, scope]);
  if (!key) return MISSING;
  return held?.key === key && held.scope === scope ? held.quote : { state: "loading", trade: null, id: null };
}
