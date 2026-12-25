// The make and model as each listings site names them, from our (Kredo) names, e.g. Kredo "COROLLA (E210)" ->
// AutoTrader "Corolla". Uses the curated site catalogues; Cars.co.za uses the same display names as WeBuyCars.
import { guessAtModel, resolveAtMake } from "@/src/data/autotraderCatalogue";
import { guessWbcModel, resolveWbcMake } from "@/src/data/webuycarsCatalogue";
import { modelLabel } from "@/src/utils/carName";

export type ListingsSite = "autotrader" | "webuycars" | "carscoza";
export const LISTING_ORDER: ListingsSite[] = ["autotrader", "webuycars", "carscoza"];

const clean = (s?: string | null) => (s || "").replace(/\([^)]*\)/g, "").replace(/\s{2,}/g, " ").trim();
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s-])\S/g, (c) => c.toUpperCase());

const norm = (s: string) => s.toLowerCase().replace(/[\s-]+/g, " ").trim();

function guessModel(guess: (make: string, kw: string) => string | null, make: string, model: string, derivative: string) {
  // The model first, then the derivative; each also by its first 3, 2 and 1 words ("3 SERIES 320i" -> "3 SERIES").
  let hit: string | null = null;
  for (const g of [model, derivative].filter(Boolean)) {
    const words = g.split(/\s+/);
    for (let n = words.length; n >= 1 && !hit; n--) hit = guess(make, words.slice(0, n).join(" "));
    if (hit) break;
  }
  if (!hit) return null;
  // WeBuyCars files open-top cars under a model of their own ("E Class Cabriolet", "Cooper Convertible"), and its
  // plain "E Class" holds none (#1397, checked 20 Dec 2026). Only open tops: its "C Class Coupe" and "C Class Sedan"
  // hold older cars while current coupes and sedans sit under plain "C Class", so those words keep the plain model.
  // Only an exact catalogue name counts, never a prefix guess.
  if (/\b(cabrio(let)?|convertible)\b/i.test(derivative)) {
    for (const body of ["Cabriolet", "Convertible"]) {
      const named = `${hit} ${body}`;
      const got = guess(make, named);
      if (got && norm(got) === norm(named)) return got;
    }
  }
  return hit;
}

export function siteNames(
  site: ListingsSite, rawMake?: string | null, rawModel?: string | null, rawDerivative?: string | null,
): { make: string; model: string } | null {
  const make0 = clean(rawMake);
  const model0 = modelLabel(clean(rawModel), clean(rawDerivative), make0); // titles' rules (#662): one source
  if (!make0 || !model0) return null;
  const at = site === "autotrader";
  const make = (at ? resolveAtMake(make0) : resolveWbcMake(make0)) || titleCase(make0);
  const model = guessModel(at ? guessAtModel : guessWbcModel, make, model0, clean(rawDerivative)) || titleCase(model0);
  return { make, model };
}

/** Same criteria as the listings popup: the derivative's production years, fuel and gearbox, and the car itself
 *  (`submission_id`), so the server reads its drive from the catalogue for both (#519 review). */
export function listingsQuery(sub: any, site: ListingsSite) {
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
