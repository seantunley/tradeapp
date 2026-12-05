/**
 * The TransUnion trade value of the car being submitted (#331). TradeAPP doesn't value cars: the last step looks the
 * car up once (POST /api/kredo/tu-values) and shows the trade value; submitting names the lookup (`quote_id`) and so
 * accepts it as the valuation. With no VIN, registration or mileage, or no value from TransUnion, the car still goes
 * straight to cover, without a valuation. One lookup per VIN, registration, mileage and year: TransUnion is paid.
 */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";

export type TuQuote =
  | { state: "missing" | "loading" | "none" | "error"; trade: null; id: null }
  | { state: "ok"; trade: number; id: string | null };

export type QuoteInputs = { vin?: string | null; plate?: string | null; mileage?: string | number | null; year?: number | null };

/** The lookup's key, or null when TransUnion can't be asked (no VIN, registration or mileage). */
export function quoteKey({ vin, plate, mileage, year }: QuoteInputs): string | null {
  const v = String(vin ?? "").trim().toUpperCase();
  const p = String(plate ?? "").replace(/\s+/g, "").toUpperCase();
  const km = parseInt(String(mileage ?? "").replace(/[^\d]/g, ""), 10);
  if (!v || v === "TBC" || !p || !Number.isFinite(km) || km <= 0) return null;
  return [v, p, km, year ?? ""].join("|");
}

const MISSING: TuQuote = { state: "missing", trade: null, id: null };

export function useTuQuote(inputs: QuoteInputs, on: boolean): TuQuote {
  const key = on ? quoteKey(inputs) : null;
  const [held, setHeld] = useState<{ key: string; quote: TuQuote } | null>(null);
  useEffect(() => {
    if (!key || held?.key === key) return;
    let live = true;
    const [vin, reg, mileage, year] = key.split("|");
    // "loading" is derived below (no answer held for this key yet), not set here.
    apiFetch("/api/kredo/tu-values", {
      method: "POST",
      body: JSON.stringify({ vin, reg, mileage: Number(mileage), ...(year ? { manufacture_year: Number(year) } : {}) }),
    })
      .then((r: any) => {
        if (!live) return;
        const trade = typeof r?.trade === "number" && r.trade > 0 ? r.trade : null;
        setHeld({ key, quote: trade ? { state: "ok", trade, id: r?.quote_id ?? null } : { state: "none", trade: null, id: null } });
      })
      .catch(() => { if (live) setHeld({ key, quote: { state: "error", trade: null, id: null } }); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- once per key
  if (!key) return MISSING;
  return held?.key === key ? held.quote : { state: "loading", trade: null, id: null };
}
