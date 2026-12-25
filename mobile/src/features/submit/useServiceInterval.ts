/** How often this car is serviced, in km (#1569): the "service interval distance" on the page of an AutoTrader advert for the
 *  same version. It starts with the search the car's own page runs after Submit, so that search is made once for both, and
 *  then reads one advert, which is kept a day for every dealer. */
import { useEffect, useState } from "react";

import { authGeneration } from "@/src/context/authGeneration";
import type { AdvertDetails } from "@/src/features/vehicle/advertDetails";
import { listingsQuery, safeListingUrl } from "@/src/features/vehicle/liveListingsNames";
import { readLiveListings } from "@/src/features/vehicle/readLiveListings";

/** The shortest interval the server takes as one (models/submission INTERVAL_KM): a car below it has no service due yet. */
export const SHORTEST_KM = 5000;

type Advert = { url?: string; match?: string };
type Car = Parameters<typeof listingsQuery>[0];

async function lookUp(path: string, controller: AbortController): Promise<number | null> {
  const generation = authGeneration();
  const found = await readLiveListings<{ status?: string; listings?: Advert[] }>(path, controller, generation);
  const rows = found?.status === "ok" ? found.listings ?? [] : [];
  // This version only: another engine of the same model can be serviced at another distance. "wider" is the same trim
  // with something about it not stated.
  const urls = ["exact", "wider"].flatMap((match) => rows.filter((row) => row.match === match))
    .map((row) => safeListingUrl(row.url, "autotrader")).filter((url) => !!url) as string[];
  for (const url of urls.slice(0, 3)) { // the next one only when an advert has gone
    const answer = await readLiveListings<{ adverts?: Record<string, AdvertDetails | null> }>(
      `/api/live-listings/details?advert=${encodeURIComponent(url)}`, controller, generation);
    const details = answer?.adverts?.[url];
    if (details) return details.interval_km ?? null;
  }
  return null;
}

/** undefined: still being looked up. null: the car has no fixed interval, or none was found. */
export function useServiceInterval(car: Car, enabled: boolean): number | null | undefined {
  const query = enabled && car?.derivative_name ? listingsQuery(car, "autotrader") : null;
  const path = query && `/api/live-listings?${query}${car.year_of_production ? `&car_year=${car.year_of_production}` : ""}`;
  const [found, setFound] = useState<{ path: string; km: number | null } | null>(null);
  const known = found?.path === path;
  useEffect(() => {
    if (!path || known) return;
    const controller = new AbortController();
    lookUp(path, controller).catch(() => null).then((km) => { // silent-ok: the step is complete without these blocks
      if (!controller.signal.aborted) setFound({ path, km });
    });
    return () => controller.abort();
  }, [path, known]);
  return !path ? null : known ? found!.km : undefined;
}
