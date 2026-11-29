// Vehicle make → brand-icon lookup.
//
// Source pack: Dave's `TradeApp_Make_Icons_128px.zip` (prepared 22 Oct 2026).
// Manifest copy saved at `/app/mobile/assets/make-icons/map.json`.
//
// The pack ships 105 PNGs — 63 verified brand emblems and 42 temporary
// plain name-label placeholders. Only the 63 real emblems are registered
// here: showing a text-label PNG next to the make string (which we already
// render as text on both surfaces) would be redundant at best and, since
// those labels were not sourced from verified artwork, visually noisy.
// Missing / placeholder-only makes fall through to `null` so the caller
// can render text-only.
//
// All PNGs are 128×128 RGBA with transparent backgrounds and white emblems
// designed for the charcoal UI — no tint, no pill, no border needed at the
// call site. Called only from dealer web-desktop branches (gated by
// `Platform.OS === "web" && width >= 1024 && !isAdmin`). Native + narrow
// web + admin surfaces never pull from this module.
//
// Normalisation: lowercase, trim, collapse whitespace/underscores to single
// hyphens, strip leading/trailing hyphens. The hyphen inside names like
// "Mercedes-Benz" and "Rolls-Royce" is preserved because the input already
// contains it and the collapse step never introduces a double hyphen.

const ICONS: Record<string, number> = {
  "abarth": require("../../assets/make-icons/abarth.png"),
  "alfa-romeo": require("../../assets/make-icons/alfa-romeo.png"),
  "aston-martin": require("../../assets/make-icons/aston-martin.png"),
  "audi": require("../../assets/make-icons/audi.png"),
  "baic": require("../../assets/make-icons/baic.png"),
  "baw": require("../../assets/make-icons/baw.png"),
  "bentley": require("../../assets/make-icons/bentley.png"),
  "bmw": require("../../assets/make-icons/bmw.png"),
  "byd": require("../../assets/make-icons/byd.png"),
  "changan": require("../../assets/make-icons/changan.png"),
  "chery": require("../../assets/make-icons/chery.png"),
  "chevrolet": require("../../assets/make-icons/chevrolet.png"),
  "chrysler": require("../../assets/make-icons/chrysler.png"),
  "citroen": require("../../assets/make-icons/citroen.png"),
  "dfsk": require("../../assets/make-icons/dfsk.png"),
  "dodge": require("../../assets/make-icons/dodge.png"),
  "dongfeng": require("../../assets/make-icons/dongfeng.png"),
  "faw": require("../../assets/make-icons/faw.png"),
  "ferrari": require("../../assets/make-icons/ferrari.png"),
  "fiat": require("../../assets/make-icons/fiat.png"),
  "ford": require("../../assets/make-icons/ford.png"),
  "foton": require("../../assets/make-icons/foton.png"),
  "geely": require("../../assets/make-icons/geely.png"),
  "haval": require("../../assets/make-icons/haval.png"),
  "honda": require("../../assets/make-icons/honda.png"),
  "hyundai": require("../../assets/make-icons/hyundai.png"),
  "ineos": require("../../assets/make-icons/ineos.png"),
  "infiniti": require("../../assets/make-icons/infiniti.png"),
  "isuzu": require("../../assets/make-icons/isuzu.png"),
  "iveco": require("../../assets/make-icons/iveco.png"),
  "jac": require("../../assets/make-icons/jac.png"),
  "jaecoo": require("../../assets/make-icons/jaecoo.png"),
  "jaguar": require("../../assets/make-icons/jaguar.png"),
  "jeep": require("../../assets/make-icons/jeep.png"),
  "jetour": require("../../assets/make-icons/jetour.png"),
  "kia": require("../../assets/make-icons/kia.png"),
  "ktm": require("../../assets/make-icons/ktm.png"),
  "lamborghini": require("../../assets/make-icons/lamborghini.png"),
  "land-rover": require("../../assets/make-icons/land-rover.png"),
  "lexus": require("../../assets/make-icons/lexus.png"),
  "lotus": require("../../assets/make-icons/lotus.png"),
  "mahindra": require("../../assets/make-icons/mahindra.png"),
  "maserati": require("../../assets/make-icons/maserati.png"),
  "mazda": require("../../assets/make-icons/mazda.png"),
  "mclaren": require("../../assets/make-icons/mclaren.png"),
  "mercedes-benz": require("../../assets/make-icons/mercedes-benz.png"),
  "mg": require("../../assets/make-icons/mg.png"),
  "mini": require("../../assets/make-icons/mini.png"),
  "mitsubishi": require("../../assets/make-icons/mitsubishi.png"),
  "nissan": require("../../assets/make-icons/nissan.png"),
  "opel": require("../../assets/make-icons/opel.png"),
  "peugeot": require("../../assets/make-icons/peugeot.png"),
  "porsche": require("../../assets/make-icons/porsche.png"),
  "renault": require("../../assets/make-icons/renault.png"),
  "rolls-royce": require("../../assets/make-icons/rolls-royce.png"),
  "smart": require("../../assets/make-icons/smart.png"),
  "ssangyong": require("../../assets/make-icons/ssangyong.png"),
  "subaru": require("../../assets/make-icons/subaru.png"),
  "suzuki": require("../../assets/make-icons/suzuki.png"),
  "tata": require("../../assets/make-icons/tata.png"),
  "toyota": require("../../assets/make-icons/toyota.png"),
  "volkswagen": require("../../assets/make-icons/volkswagen.png"),
  "volvo": require("../../assets/make-icons/volvo.png"),
};

function normaliseMakeKey(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Resolve a vehicle make string to its brand-icon require() module id.
 *
 * - Case-, space-, underscore- and leading/trailing-hyphen-insensitive.
 * - Returns `null` for unknown makes, placeholder-only makes (the 42
 *   name-label PNGs are not registered), empty strings, `null` or
 *   `undefined`. The caller renders nothing in that case.
 * - Safe to call from any surface, but intended for dealer web-desktop
 *   usage only.
 */
export function getMakeIcon(makeName: string | null | undefined): number | null {
  if (!makeName) return null;
  const key = normaliseMakeKey(makeName);
  if (!key) return null;
  return ICONS[key] ?? null;
}
