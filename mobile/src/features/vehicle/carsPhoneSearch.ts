import { CARSCOZA_CATALOGUE } from "@/src/data/carscozaCatalogue";
import { safeListingUrl, SITE_SEARCH } from "./liveListingsNames";

type VehicleNames = { make: string; model: string };

function validYear(year: unknown): year is number {
  return typeof year === "number" && Number.isInteger(year) && year >= 1950 && year <= new Date().getFullYear() + 1;
}

/** The phone's direct link and optional provider view share the same fixed public destination.
 * Never copy the API query, submission ID, VIN, free-form derivative or arbitrary response URL. */
export function carsPhoneSearch(names: VehicleNames, carYear?: number | null, from?: number | null,
  to?: number | null, transmission?: string | null, derivative?: string | null) {
  const make = names.make.trim();
  // Some records split the Sport badge off the model and put it first in the derivative.
  const model = make === "Land Rover" && names.model === "Range Rover" && /^sport\b/i.test(derivative?.trim() || "")
    ? "Range Rover Sport" : names.model.trim();
  // siteNames can fall back to free text for cars outside the catalogue.
  if (!Object.prototype.hasOwnProperty.call(CARSCOZA_CATALOGUE, make) || !CARSCOZA_CATALOGUE[make].includes(model)) return null;
  const year = validYear(carYear) ? carYear : from;
  if (!validYear(year)) return null;
  const end = !validYear(carYear) && validYear(to) && to >= year ? to : year;
  const yearLabel = year === end ? String(year) : `${year}–${end}`;
  const raw = transmission || "";
  const gear = /man/i.test(raw) ? "Manual" : /auto|cvt|dct|dsg|tiptronic|steptronic|amt|pdk/i.test(raw) ? "Automatic" : "";
  // Cars.co.za ignores fuel on its public search page. Never claim its results were fuel-filtered.
  const filters = new URLSearchParams({ make_model: `${make}[${model}]`, year: `${year}-${end}` });
  if (gear) filters.set("transmission", gear);
  const url = safeListingUrl(`${SITE_SEARCH.carscoza}?${filters}`, "carscoza");
  return url ? { url, yearLabel, gear, model } : null;
}

/** Same phone and PWA detection as phoneMotion, independent of motion preferences. */
export function offerCarsPhoneSearch(site: string, result: { status: string; reason?: string } | undefined,
  wide: boolean, userAgent: string, coarse: boolean) {
  return site === "carscoza" && result?.status === "unavailable" && result.reason !== "busy" &&
    !wide && coarse && /iPhone|iPod|Android.+Mobile/i.test(userAgent);
}
