// The model name a listings site files a car under (#1582). Our catalogue groups cars its own way ("RANGE ROVER"
// holds the Sport) and each site names them its own way again. A wrong name finds nothing, or another car's adverts,
// so only a name the site really has is ever picked: no "starts like it" guesses.

/** Letters and digits only, so "MX-5", "MX 5" and "MX5" are one name. */
const key = (s: string) => s.toLowerCase().replace(/\+/g, "and").replace(/[^a-z0-9]/g, "");

/** The site's name for exactly this, if it has one. A name listing two ("Atos/Atoz") answers to either. */
const find = (names: string[], name: string) =>
  names.find((n) => key(n) === key(name)) ?? names.find((n) => n.split("/").some((half) => key(half) === key(name))) ?? null;

/** The site's name the text starts with, in whole words, longest first: "TIGGO 7 PRO 1.5T" is "Tiggo 7 Pro". */
function startOf(names: string[], text: string): string | null {
  const words = text.split(/[\s/]+/).filter((w) => key(w));
  for (let n = Math.min(words.length, 6); n > 0; n--) {
    const hit = find(names, words.slice(0, n).join(""));
    if (hit) return hit;
  }
  return null;
}

// Cars whose own name doesn't say which model a site files them under. [make, "MODEL | DERIVATIVE", names to try]:
// the first name the site has wins, so one row serves every site. Read from the sites' own lists on 28 Dec 2026.
export const FILED: [make: string, car: RegExp, names: string[]][] = [
  ["Abarth", /\| (?:ABARTH )?(500|595|695)\b/, ["$1", "500/695"]],
  ["BMW", /\| GRAN TURISMO/, ["5 Series Gran Turismo", "5 Series GT", "5 Series"]],
  ["BMW", /\| 6\d\d\w* GRAN TURISMO/, ["6 Series Gran Turismo", "6 Series"]],
  ["BMW", /\| 3\d\d\w* GT\b/, ["3 Series GT"]],
  ["BMW", /ACTIVE TOURER/, ["2 Series Active Tourer", "2 Series Active Tour"]],
  ["BMW", /\| 1 M COUPE/, ["1 Series"]],
  ["Baic", /\| B40/, ["B40", "B40 Plus"]],
  ["BYD", /\| SHARK/, ["Shark", "Shark 6"]],
  ["Chery", /TIGGO (4 )?CROSS/, ["Tiggo Cross"]],
  ["Chery", /\| TIGGO 4\b/, ["Tiggo 4", "Tiggo 4 Pro"]],
  ["DFSK", /\bP\/U\b/, ["Pick-Up"]],
  ["DFSK", /\bP\/V\b/, ["Panel Van"]],
  ["GWM", /\| 2\.\d .*HOVER/, ["Hover"]],
  ["GWM", /\| ORA [34]00/, ["Ora 03", "Ora"]],
  ["Geely", /\| RD6/, ["Riddara"]],
  ["Hyundai", /\| GRAND I10/, ["Grand i10", "i10"]],
  ["Hyundai", /\| BAKKIE/, ["H-100", "H100", "H100 Bakkie"]],
  ["Hyundai", /\| H100/, ["H100 Bakkie"]],
  ["iCaur", /\| O3T/, ["03T"]],
  ["Ineos", /./, ["Grenadier"]],
  ["Infiniti", /\| M\d.*Q70/, ["Q70"]],
  ["Infiniti", /\| FX/, ["FX", "FX/QX70", "QX70"]],
  ["Jaguar", /\| XKR/, ["XKR", "XK"]],
  ["KIA", /\| GRAND SEDONA/, ["Grand Sedona", "Sedona"]],
  ["KIA", /\| K ?2[57]00/, ["K-Series Pick-Up"]],
  ["Land Rover", /\| DEFENDER PUMA (90|110|130)/, ["Defender", "Defender $1"]],
  ["Land Rover", /EVOQUE/, ["Range Rover Evoque", "Evoque"]],
  ["Land Rover", /VELAR/, ["Range Rover Velar", "Velar"]],
  ["Land Rover", /\| FREELANDER (II|2)\b/, ["Freelander 2"]],
  ["Lexus", /\| RC\b/, ["RC", "IS"]],
  ["Mahindra", /\| .*SCORPIO.*(P\/U|PIK)/, ["Scorpio Pik Up", "Scorpio"]],
  ["Mahindra", /\| .*SCORPIO (?!-?N)/, ["Scorpio"]],
  ["Mazda", /\| BT-50/, ["BT-50", "BT 50 Series"]],
  ["Mercedes-Benz", /\| \d+ VITO/, ["Vito"]],
  ["Mercedes-Benz", /\| CLC/, ["CLC", "CLC Coupe"]],
  ["Mercedes-Benz", /\| ((AMG|MAYBACH) )?GLS/, ["GLS", "GL Class"]],
  ["MG", /\| ZS ?PRO/, ["ZS Pro", "MG ZS"]],
  ["MG", /\| ZS\b/, ["ZS", "MG ZS"]],
  ["Mini", /CLUBMAN/, ["Clubman"]],
  ["Mini", /COUNTRYMAN/, ["Countryman", "Cooper Countryman"]],
  ["Mini", /PACEMAN/, ["Paceman", "Cooper Paceman"]],
  ["Mini", /CABRIO|CONVERT/, ["Convertible", "Cooper Convertible"]],
  ["Mini", /\bCOUPE\b/, ["Coupe"]],
  // AutoTrader files the shape sold from 2024 under Cooper, and the hatches before it under Hatch.
  ["Mini", /\| COOPER (C|E|60|ESSENTIAL)\b|\(F6[56]\)/, ["Cooper"]],
  ["Mini", /\| (MINI )?(COOPER|ONE|JCW)\b/, ["Hatch"]],
  ["Nissan", /\| HARDBODY/, ["Hardbody", "NP300 Hardbody"]],
  ["Opel", /\| CORSA LITE 1\.2T/, ["Corsa"]], // the 2023 car; "Corsa Lite" is an older one
  ["Opel", /\| CROSSLAND (?!X)/, ["Crossland"]],
  ["Opel", /\| GRANDLAND (?!X)/, ["Grandland"]],
  ["Porsche", /\| 718 (BOXS?TER|SPYDER)/, ["718 Boxster", "Boxster"]],
  ["Porsche", /\| BOXS?TER/, ["Boxster"]],
  ["Porsche", /CAYENNE/, ["Cayenne"]],
  ["Renault", /\| GRAND SCENIC/, ["Grand Scenic", "Scenic"]],
  ["Smart", /\| (?:SMART )?(COUPE|CABRIO)\b/, ["$1", "Fortwo"]],
  ["Subaru", /\bWRX\b/, ["WRX", "Impreza"]],
  ["Suzuki", /\| .*DZIRE/, ["Dzire", "Swift"]],
  ["Toyota", /\| (L\/CRUISER FJ 4|FJ CRUISER)/, ["FJ Cruiser", "Land Cruiser"]],
  ["Toyota", /\| L\/CRUISER FJ/, ["Land Cruiser FJ", "Land Cruiser"]],
  ["Toyota", /\bPRADO\b/, ["Prado", "Land Cruiser Prado"]],
  ["Volkswagen", /\| (T\d|TRANSPORTER).*KOMBI/, ["Kombi", "Kombi AND Microbus"]],
  ["Volkswagen", /\| (T\d|TRANSPORTER).*CARAVELLE/, ["Caravelle"]],
  ["Volkswagen", /\| (T\d|TRANSPORTER).*CALIFORNIA/, ["California"]],
  ["Volkswagen", /\| T([567])/, ["T$1", "Transporter"]],
  ["Volkswagen", /\| .*\bUP!/, ["Up"]],
  ["Volkswagen", /\| (VELOCITI|CHICO|TENACITI)/, ["Citi Golf", "Citi"]],
  ["Volkswagen", /\| CADDY.*P\/U/, ["Caddy Pick-Up"]],
  ["Volkswagen", /VIVO/, ["Polo Vivo"]],
  ["Volkswagen", /\| POLO CROSS/, ["Cross Polo", "Polo"]],
  ["Volkswagen", /\| GOLF (VIII|8)\b/, ["Golf 8"]],
  ["Volkswagen", /\| GOLF (VII|7)\b/, ["Golf 7"]],
  ["Volkswagen", /\| GOLF (VI|6)\b/, ["Golf 6"]],
  ["Volvo", /\| V40 CC\b/, ["V40 Cross Country"]],
  ["Volvo", /\| V60 CC\b/, ["V60 Cross Country"]],
];

/** The class or series a bare badge belongs to: "C180" is a C-Class, "ML 350" an M Class, "M340i" a 3 Series. A site with no M3 of its own files it with the 3 Series too. */
function ofBadge(names: string[], make: string, derivative: string): string | null {
  if (make === "BMW") {
    const n = /^M?([1-8])\d\d|^M([1-8])\b/i.exec(derivative)?.slice(1).find(Boolean);
    return n ? find(names, `${n} Series`) : null;
  }
  if (!make.startsWith("Mercedes")) return null;
  const c = /^(?:(?:AMG|MAYBACH) )*([A-Z]{1,3}) ?\d{2,3}/i.exec(derivative)?.[1];
  if (!c) return null;
  const tries = c.toUpperCase() === "ML" ? ["ML", "M Class"] : [c, `${c} Class`, `${c} Class Cabriolet`, `${c} Sedan`];
  return tries.reduce<string | null>((hit, t) => hit ?? find(names, t), null);
}

/** The site's own name for the car, or null when it has none. The derivative says which car it is, so it leads; its
 *  bracketed codes ("(F66)") only count in the table above. */
export function siteModel(names: string[], make: string, model: string, fullDerivative: string): string | null {
  const derivative = fullDerivative.replace(/\([^)]*\)/g, " ").replace(/\s{2,}/g, " ").trim();
  const own = derivative.replace(new RegExp(`^${make.replace(/[^\w\s-]/g, "")}\\b\\s*`, "i"), "").trim();
  const car = `${model} | ${fullDerivative}`.toUpperCase();
  for (const [forMake, re, tries] of FILED) {
    const m = key(forMake) === key(make) ? re.exec(car) : null; // "KIA" is "Kia" on Cars.co.za
    const hit = m && tries.reduce<string | null>((got, t) => got ?? find(names, t.replace("$1", m[1] ?? "")), null);
    if (hit) return hit;
  }
  const amg = own.replace(/^(AMG|MAYBACH)\s+/i, "");
  // "Omoda" is a model name on WeBuyCars too: the car's own name ("C5") says more than its make.
  const said = startOf(names, derivative);
  const named = said && key(said) === key(make) ? startOf(names, own) ?? said : said;
  let hit = named ?? startOf(names, amg) ?? ofBadge(names, make, own);
  // The model's own name when it says more ("A3" in "A3 SPORTBACK"). One that lists several cars ("i3/i8/iX") counts
  // only when the derivative starts with it too: the first of a list is another car.
  const label = startOf(names, model);
  if (label && (model.includes("/") ? !hit && key(own).startsWith(key(label)) : !hit || key(label).startsWith(key(hit)))) hit = label;
  if (!hit) return null;
  // WeBuyCars files open-top cars under a model of their own ("E Class Cabriolet"), and its plain "E Class" holds
  // none (#1397). Only open tops: its coupes and sedans also sit under the plain model.
  if (/\b(cabrio(let)?|convertible)\b/i.test(derivative)) {
    return find(names, `${hit} Cabriolet`) ?? find(names, `${hit} Convertible`) ?? hit;
  }
  return hit;
}

/** The make a site files the car under when it isn't ours: Omoda is a make of its own, and on AutoTrader and Cars.co.za so are AMG
 *  and Maybach (an "AMG Line" is a plain Mercedes). */
export function filedMake(site: string, make: string, derivative: string): string {
  if (make === "Chery" && /^OMODA\b/i.test(derivative)) return "Omoda";
  if (site === "webuycars" || make !== "Mercedes-Benz") return make;
  if (/\bMAYBACH\b/i.test(derivative)) return "Mercedes-Maybach";
  return /^AMG |^[A-Z]{1,3} ?(35|43|45|53|55|63|65)\b/i.test(derivative) ? "Mercedes-AMG" : make;
}
