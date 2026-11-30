// The make and model as each listings site names them, from our (Kredo) names, e.g. Kredo "COROLLA (E210)" ->
// AutoTrader "Corolla". Uses the curated site catalogues; Cars.co.za uses the same display names as WeBuyCars.
import { guessAtModel, resolveAtMake } from "@/src/data/autotraderCatalogue";
import { guessWbcModel, resolveWbcMake } from "@/src/data/webuycarsCatalogue";

export type ListingsSite = "autotrader" | "webuycars" | "carscoza";

const clean = (s?: string | null) => (s || "").replace(/\([^)]*\)/g, "").replace(/\s{2,}/g, " ").trim();
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s-])\S/g, (c) => c.toUpperCase());

function guessModel(guess: (make: string, kw: string) => string | null, make: string, model: string, derivative: string) {
  // The model first, then the derivative; each also by its first 3, 2 and 1 words ("3 SERIES 320i" -> "3 SERIES").
  for (const g of [model, derivative].filter(Boolean)) {
    const words = g.split(/\s+/);
    for (let n = words.length; n >= 1; n--) {
      const hit = guess(make, words.slice(0, n).join(" "));
      if (hit) return hit;
    }
  }
  return null;
}

export function siteNames(
  site: ListingsSite, rawMake?: string | null, rawModel?: string | null, rawDerivative?: string | null,
): { make: string; model: string } | null {
  const make0 = clean(rawMake);
  const model0 = clean(rawModel);
  if (!make0 || !model0) return null;
  const at = site === "autotrader";
  const make = (at ? resolveAtMake(make0) : resolveWbcMake(make0)) || titleCase(make0);
  const model = guessModel(at ? guessAtModel : guessWbcModel, make, model0, clean(rawDerivative)) || titleCase(model0);
  return { make, model };
}
