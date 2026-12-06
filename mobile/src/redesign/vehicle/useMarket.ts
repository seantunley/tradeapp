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

export type SiteSummary = { site: ListingsSite; label: string; price: number | null; count: number | null; loading: boolean };

/** Same criteria as the listings popup: the derivative's production years, fuel and gearbox. */
function query(sub: any, site: ListingsSite) {
  const names = siteNames(site, sub?.make_name, sub?.model_name, sub?.derivative_name);
  const yf = sub?.variant_manufacture_range?.min ?? null;
  const yt = sub?.variant_manufacture_range?.max ?? null;
  const year = yf && yt ? yf : sub?.year_of_production ?? sub?.year ?? yf;
  if (!names || !year) return null;
  return new URLSearchParams({
    source: site, make: names.make, model: names.model, year: String(year), year_to: String(yf && yt ? yt : year),
    fuel: sub?.fuel_type || "", transmission: sub?.transmission || "", derivative: sub?.derivative_name || "",
    model_name: sub?.model_name || "",
  }).toString();
}

export function useMarket(sub: any, enabled: boolean): SiteSummary[] {
  const [found, setFound] = useState<Record<string, { price: number | null; count: number | null }>>({});
  const subId = sub?.id;
  useEffect(() => {
    if (!enabled || !subId) return;
    let live = true;
    setFound({});  // another vehicle: never show the last one's figures meanwhile
    for (const { site } of SITES) {
      const qs = query(sub, site);
      if (!qs) continue;
      apiFetch(`/api/live-listings?${qs}`)
        .then((r: any) => {
          // The listings pop-up's default view: the confirmed exact adverts of this car's year only (#377). Without
          // the car's own reading (an older server), nothing: the broad summary is never shown as this car's figure.
          const s = r?.status === "ok" && r.car
            ? summarise(applyFilters(r.listings || [], defaultFilters(sub?.year_of_production ?? sub?.year)))
            : null;
          if (live) setFound((f) => ({ ...f, [site]: { price: s?.price?.median ?? null, count: s ? s.count : null } }));
        })
        .catch(() => live && setFound((f) => ({ ...f, [site]: { price: null, count: null } })));
    }
    return () => { live = false; };
    // the vehicle's identity is folded into subId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, subId]);
  return SITES.map(({ site, label }) => ({ site, label, ...(found[site] ?? { price: null, count: null }), loading: !(site in found) }));
}
