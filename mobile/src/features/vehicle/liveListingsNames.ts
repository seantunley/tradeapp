// The make and model as each listings site names them, from our (Kredo) names, e.g. Kredo "COROLLA (E210)" ->
// AutoTrader "Corolla". Uses the curated site catalogues.
import { AUTOTRADER_CATALOGUE, resolveAtMake } from "@/src/data/autotraderCatalogue";
import { CARSCOZA_CATALOGUE, resolveCarsMake } from "@/src/data/carscozaCatalogue";
import { WEBUYCARS_CATALOGUE, resolveWbcMake } from "@/src/data/webuycarsCatalogue";
import { modelLabel } from "@/src/utils/carName";

import { filedMake, siteModel } from "./siteModel";

export type ListingsSite = "autotrader" | "webuycars" | "carscoza";
export const LISTING_ORDER: ListingsSite[] = ["autotrader", "webuycars", "carscoza"];

const clean = (s?: string | null) => (s || "").replace(/\([^)]*\)/g, "").replace(/\s{2,}/g, " ").trim();
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s-])\S/g, (c) => c.toUpperCase());

const CATALOGUES: Record<ListingsSite, [(raw?: string | null) => string | null, Record<string, string[]>]> = {
  autotrader: [resolveAtMake, AUTOTRADER_CATALOGUE],
  webuycars: [resolveWbcMake, WEBUYCARS_CATALOGUE],
  carscoza: [resolveCarsMake, CARSCOZA_CATALOGUE],
};

// The server names cars the same way for the market estimate (backend/services/site_names.py), from a copy of these
// tables: siteNamesShared.test.ts checks both.
export function siteNames(
  site: ListingsSite, rawMake?: string | null, rawModel?: string | null, rawDerivative?: string | null,
): { make: string; model: string } | null {
  const make0 = clean(rawMake);
  const model0 = modelLabel(clean(rawModel), clean(rawDerivative), make0); // titles' rules (#662): one source
  if (!make0 || !model0) return null;
  const derivative = clean(rawDerivative);
  const [resolve, catalogue] = CATALOGUES[site];
  const ours = resolve(make0) || titleCase(make0);
  const pick = (make: string) => ({ make, model: siteModel(catalogue[make] ?? [], make, model0, rawDerivative ?? "") });
  const { make, model } = [filedMake(site, ours, derivative), ours].map(pick)
    .find((n) => n.model) ?? { make: ours, model: null };
  // The catalogue can store Sport at the start of the derivative. Keep the tile and sheet on one search.
  if (make === "Land Rover" && (model === "Range Rover" || model === "Discovery") && /^sport\b/i.test(derivative)) {
    return { make, model: `${model} Sport` };
  }
  // A model the site doesn't list today keeps our name. One listing several cars is named by its derivative.
  return { make, model: model ?? (model0.includes("/") && derivative ? derivative.replace(/^(AMG|MAYBACH) /i, "").split(" ")[0] : titleCase(model0)) };
}

// Hosts each site's adverts and photos live on. The server already drops anything else; the app checks again
// before opening a link (defence in depth), so a bad record is never opened.
const SITE_HOSTS: Record<ListingsSite, string[]> = {
  autotrader: ["www.autotrader.co.za"],
  webuycars: ["www.webuycars.co.za"],
  carscoza: ["www.cars.co.za"],
};
/** Where each site's photos live: a photo is loaded only from these (never a page host, never anywhere else). */
const IMAGE_HOSTS: Record<ListingsSite, string[]> = {
  autotrader: ["img.autotrader.co.za"],
  webuycars: ["photos.webuycars.co.za"],
  carscoza: ["img-ik.cars.co.za"],
};

/** The URL if it is HTTPS on one of the site's own hosts (no credentials, default port), else null. */
export function safeListingUrl(url: unknown, site: ListingsSite, hosts: Record<ListingsSite, string[]> = SITE_HOSTS): string | null {
  if (typeof url !== "string" || url.length > 2048) return null;
  try {
    const u = new URL(url);
    const ok = u.protocol === "https:" && !u.username && !u.password && (u.port === "" || u.port === "443")
      && hosts[site].includes(u.hostname);
    return ok ? url : null;
  } catch {
    return null;
  }
}

/** A photo URL if it is HTTPS on the site's own image host, else null: the app loads nothing else. */
export const safeListingPhoto = (url: unknown, site: ListingsSite) => safeListingUrl(url, site, IMAGE_HOSTS);

/** The site's own search page: the fallback when its results can't be read. */
export const SITE_SEARCH: Record<ListingsSite, string> = {
  autotrader: "https://www.autotrader.co.za/cars-for-sale",
  webuycars: "https://www.webuycars.co.za/buy-a-car",
  carscoza: "https://www.cars.co.za/usedcars/",
};

/** Each site's label, logo and brand accent, for the listings tabs, tiles and headers. */
export const SITE_META: Record<ListingsSite, { label: string; logo: number; accent: string }> = {
  autotrader: { label: "AutoTrader", logo: require("@/assets/brands/autotrader.png"), accent: "#0A84E3" },
  webuycars: { label: "WeBuyCars", logo: require("@/assets/brands/webuycars.png"), accent: "#F7931E" },
  carscoza: { label: "Cars.co.za", logo: require("@/assets/brands/carscoza_appicon.png"), accent: "#D7262E" },
};
