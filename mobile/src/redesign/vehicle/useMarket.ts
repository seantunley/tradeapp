/** Live listings for the Market tab: one summary per site (price and count), from the existing /api/live-listings. */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { applyFilters, defaultFilters, summarise } from "@/src/components/vehicle/LiveListingsResults";
import { siteNames, type ListingsSite } from "@/src/features/vehicle/liveListingsNames";

export const SITES: { site: ListingsSite; label: string }[] = [
  { site: "autotrader", label: "AutoTrader" },
  { site: "carscoza", label: "Cars.co.za" },
  { site: "webuycars", label: "WeBuyCars" },
];

/** `unstated`: how many of the `count` exact matches leave a generation, drive or body unstated (#519 review).
 *  `close`: same trim, this car's year, but its engine size, fuel or gearbox isn't stated (#662). */
export type SiteSummary = {
  site: ListingsSite; label: string; price: number | null; count: number | null; unstated?: number | null;
  close?: number | null; loading: boolean;
};
type Found = { price: number | null; count: number | null; unstated: number | null; close: number | null };

/** A site's count as a car card says it: "3 exact matches", or "0 exact · 16 close" when none is exact but some
 *  are close (#662, owner's choice): never a bare 0 while close adverts exist. */
export function countText(x: SiteSummary): string {
  const n = x.count ?? 0;
  if (!n && x.close) return `0 exact · ${x.close} close`;
  return `${n} exact match${n === 1 ? "" : "es"}`;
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
  // Figures belong to one vehicle: another vehicle's are never shown while this one's load.
  const [found, setFound] = useState<{ id?: string; sites: Record<string, Found> }>({ sites: {} });
  const subId = sub?.id;
  useEffect(() => {
    if (!enabled || !subId) return;
    let live = true;
    const put = (site: string, v: Found) =>
      setFound((f) => ({ id: subId, sites: { ...(f.id === subId ? f.sites : {}), [site]: v } }));
    for (const { site } of SITES) {
      const qs = query(sub, site);
      if (!qs) continue;
      apiFetch(`/api/live-listings?${qs}`)
        .then((r: any) => {
          // The listings pop-up's default view: the confirmed exact adverts of this car's year only (#377). Without
          // the car's own reading (an older server), nothing: the broad summary is never shown as this car's figure.
          const all = r?.status === "ok" && r.car ? r.listings || [] : null;
          const year = defaultFilters(sub?.year_of_production ?? sub?.year);
          const rows = all ? applyFilters(all, year) : null;
          // Close (#662): the same year's "Same trim, not confirmed" view less the exact ones.
          const close = all ? applyFilters(all, { ...year, match: "wider" }).length - (rows?.length ?? 0) : null;
          const s = rows ? summarise(rows) : null;
          const unstated = rows ? rows.filter((l: any) => l.unconfirmed?.length).length : null;
          if (live) put(site, { price: s?.price?.median ?? null, count: s ? s.count : null, unstated, close });
        })
        .catch(() => live && put(site, { price: null, count: null, unstated: null, close: null }));
    }
    return () => { live = false; };
    // the vehicle's identity is folded into subId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, subId]);
  const mine = found.id === subId ? found.sites : {};
  return SITES.map(({ site, label }) => ({ site, label, ...(mine[site] ?? { price: null, count: null, unstated: null, close: null }), loading: !(site in mine) }));
}
