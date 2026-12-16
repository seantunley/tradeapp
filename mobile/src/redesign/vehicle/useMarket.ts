/** Live listings for the Market tab: one summary per site (price and count), from the existing /api/live-listings. */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { applyFilters, defaultFilters, otherYears, summarise, yearSpan } from "@/src/components/vehicle/LiveListingsResults";
import { siteNames, type ListingsSite } from "@/src/features/vehicle/liveListingsNames";

export const SITES: { site: ListingsSite; label: string }[] = [
  { site: "autotrader", label: "AutoTrader" },
  { site: "carscoza", label: "Cars.co.za" },
  { site: "webuycars", label: "WeBuyCars" },
];

/** `unstated`: how many of the `count` exact matches leave a generation, drive or body unstated (#519 review).
 *  `close`: same trim, this car's year, but its engine size, fuel or gearbox isn't stated (#662).
 *  `similar`: another trim of this model with the same engine, fuel and gearbox, this car's year (#712). */
export type SiteSummary = {
  site: ListingsSite; label: string; price: number | null; count: number | null; unstated?: number | null;
  close?: number | null; similar?: number | null; other?: { n: number; from: number; to: number } | null; year?: number | null;
  loading: boolean;
};
type Found = { price: number | null; count: number | null; unstated: number | null; close: number | null; similar: number | null;
  other: { n: number; from: number; to: number } | null; year: number | null };

/** A site's count as a car card says it: "3 exact matches", or "0 exact · 16 close" when none is exact but some
 *  are close (#662, owner's choice), with "· 40 similar" for other trims of this model with the same engine, fuel and
 *  gearbox (#712): never a bare 0 while adverts to compare with exist. */
export function countText(x: SiteSummary): string {
  const n = x.count ?? 0;
  const similar = x.similar ? `${x.similar} similar` : "";
  // none for this car's year, but exact ones from other years: "0 exact for 2025 · 8 exact in 2022–2024" (#718)
  const other = !n && x.other ? `${x.other.n} exact in ${yearSpan(x.other)}` : "";
  if (!n && (x.close || similar || other)) {
    return [x.year && other ? `0 exact for ${x.year}` : "0 exact", x.close ? `${x.close} close` : "", similar, other].filter(Boolean).join(" · ");
  }
  return [`${n} exact match${n === 1 ? "" : "es"}`, similar].filter(Boolean).join(" · "); // similar is said beside exact too
}

/** Same criteria as the listings popup: the derivative's production years, fuel and gearbox, and the car itself
 *  (`submission_id`), so the server reads its drive from the catalogue for both (#519 review). */
function query(sub: any, site: ListingsSite) {
  const names = siteNames(site, sub?.make_name, sub?.model_name, sub?.derivative_name);
  const yf = sub?.variant_manufacture_range?.min ?? null;
  const yt = sub?.variant_manufacture_range?.max ?? null;
  const year = yf && yt ? yf : sub?.year_of_production ?? sub?.year ?? yf;
  if (!names || !year) return null;
  return new URLSearchParams({
    source: site, make: names.make, model: names.model, year: String(year), year_to: String(yf && yt ? yt : year),
    fuel: sub?.fuel_type || "", transmission: sub?.transmission || "", derivative: sub?.derivative_name || "",
    model_name: sub?.model_name || "", ...(sub?.id ? { submission_id: String(sub.id) } : {}),
  }).toString();
}

export function useMarket(sub: any, enabled: boolean): SiteSummary[] {
  // A valuation can be corrected in place. Only changes to the search or comparison year require new figures.
  const [found, setFound] = useState<{ key?: string; sites: Record<string, Found> }>({ sites: {} });
  const key = sub?.id ? JSON.stringify([sub.id, sub.make_name, sub.model_name, sub.derivative_name,
    sub.year_of_production ?? sub.year, sub.variant_manufacture_range?.min, sub.variant_manufacture_range?.max,
    sub.fuel_type, sub.transmission, sub.mm_code]) : undefined;
  useEffect(() => {
    if (!enabled || !key) return;
    const controller = new AbortController();
    const { signal } = controller;
    const put = (site: string, v: Found) =>
      setFound((f) => ({ key, sites: { ...(f.key === key ? f.sites : {}), [site]: v } }));
    const unavailable = (site: string) => {
      if (!signal.aborted) put(site, { price: null, count: null, unstated: null, close: null, similar: null, other: null, year: null });
    };
    for (const { site } of SITES) {
      // Cars.co.za is link-only. Its full popup still requests the server-built link when tapped.
      if (site === "carscoza") continue;
      const qs = query(sub, site);
      if (!qs) { unavailable(site); continue; }
      apiFetch(`/api/live-listings?${qs}&card=1`, { signal })
        .then((r: any) => {
          if (signal.aborted) return;
          // The listings pop-up's default view: the confirmed exact adverts of this car's year only (#377). Without
          // the car's own reading (an older server), nothing: the broad summary is never shown as this car's figure.
          const all = r?.status === "ok" && r.car ? r.listings || [] : null;
          const year = defaultFilters(sub?.year_of_production ?? sub?.year);
          const rows = all ? applyFilters(all, year) : null;
          // Close (#662): the same year's "Same trim, not confirmed" view less the exact ones.
          const wider = all ? applyFilters(all, { ...year, match: "wider" }).length : 0;
          const close = all ? wider - (rows?.length ?? 0) : null;
          const s = rows ? summarise(rows) : null;
          const unstated = rows ? rows.filter((l: any) => l.unconfirmed?.length).length : null;
          // Similar (#712): other trims of this model with the same engine, fuel and gearbox, beyond the close ones.
          const similar = all ? applyFilters(all, { ...year, match: "similar" }).length - wider : null;
          // Exact adverts of other years (#718): said when this car's own year has none.
          const carYear = sub?.year_of_production ?? sub?.year ?? null;
          const other = all ? otherYears(all, carYear) : null;
          put(site, { price: s?.price?.median ?? null, count: s ? s.count : null, unstated, close, similar, other, year: carYear });
        })
        .catch(() => unavailable(site));
    }
    return () => controller.abort();
    // The key covers all query inputs, and mm_code, which the server reads the drive from.
    // A new object with the same fields must not restart the searches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);
  const mine = found.key === key ? found.sites : {};
  return SITES.map(({ site, label }) => ({ site, label, ...(mine[site] ?? { price: null, count: null, unstated: null, close: null, similar: null, other: null, year: null }), loading: site !== "carscoza" && !(site in mine) }));
}
