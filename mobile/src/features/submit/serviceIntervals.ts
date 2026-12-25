/** How often a car is serviced, in km, by make, model and engine (#1569). A list, so nothing is looked up when a car is
 *  loaded. Checked on 25 December 2026 against each maker's South African pages and booklets; where the maker publishes no
 *  figure, against dealers and motoring press ("press" below). Used-car adverts are not a source (owner, 25 Dec 2026).
 *  The sources are in docs/architecture/integrations-architecture.md, "Service intervals". The dealer can always change it.
 *
 *  A 5 000 km run-in service is left out: the makers that ask for one still service at 15 000, 30 000 and so on.
 *  To add a car, add a rule with its source to that document. A car with no rule asks the dealer. */
export type ServiceInterval = {
  every: number;
  /** The first service, when it isn't at `every`: 10 000, then 25 000, 40 000 for a car serviced every 15 000 km. */
  first?: number;
  /** The dashboard sets this car's distance, so the figure is a guide. */
  about?: boolean;
};

const km = (every: number, first?: number): ServiceInterval => (first ? { every, first } : { every });
const guide = (every: number): ServiceInterval => ({ every, about: true });

/** The first rule that matches "MODEL DERIVATIVE FUEL Y2024" wins. null: no figure found, so the dealer is asked. */
type Rule = [RegExp, ServiceInterval | null];
const ALL = /^/;
const MAKES: Record<string, Rule[]> = {
  "ABARTH": [[ALL, km(15000)]], // press
  "ALFA ROMEO": [[ALL, km(15000)]], // press
  "AUDI": [[ALL, guide(15000)]],
  "BAIC": [[ALL, km(15000)]],
  "BMW": [[ALL, guide(15000)]],
  "BYD": [[ALL, km(20000)]], // press
  "CHANGAN": [[ALL, km(15000)]],
  "CHERY": [[ALL, km(15000)]], // dealer
  "FORD": [[/\bCARGO\b|\bTRANSIT\b/, null], [ALL, km(15000)]], // press
  "FOTON": [[/TUNLAND/, km(15000)]], // press
  "GWM": [[ALL, km(15000)]],
  "HAVAL": [[ALL, km(15000)]],
  "HONDA": [[/\bCR-?V\b.*1[.,]5\s?T/, km(10000)], [ALL, km(15000)]], // press
  // its light commercial vehicles; the booklet doesn't say which of the two the H-1 and Staria people carriers are
  "HYUNDAI": [[/\bH-?100\b|\bHD ?\d|MIGHTY|(H-?1\b|STARIA).*\bP\/V\b/, km(10000)], [/\bH-?1\b|STARIA/, null],
    [/TUCSON.*1[.,]7.*(CRDI|DIESEL)/, km(30000)], [ALL, km(15000)]],
  "ISUZU": [[/D-?MAX|MU-?X|\bKB\b/, km(15000)]], // its trucks have schedules of their own
  // the 2.0 turbodiesels: every 10 000 km until July 2024; the T9 was then 20 000 km for a while. No figure for the plug-in hybrid
  "JAC": [[/\bT[89]\b.*(PHEV|HYBRID)/, null], [/\bT[89]\b.*2[.,]0.*Y20(1\d|2[0-3])$/, km(10000)],
    [/\bT9\b(?!.*HUNTER).*2[.,]0.*Y2024$/, km(20000, 10000)], [/\bT[89]\b.*2[.,]0/, km(15000, 10000)]],
  "JAECOO": [[ALL, km(15000, 10000)]],
  "JEEP": [[/WRANGLER/, km(15000)]], // press
  "JETOUR": [[/DASHING|\bX ?70\b/, km(10000)]], // dealer
  "KIA": [[/\bK ?2[57]00\b/, null], [ALL, km(15000)]],
  "LAND ROVER": [[/DEFENDER.*2[.,]2/, km(20000)], [/\bSI4\b/, guide(16000)], [ALL, guide(26000)]],
  "LDV": [[ALL, km(15000)]],
  "LEXUS": [[ALL, km(15000)]], // press
  "MAHINDRA": [[/PIK ?-?UP \d/, km(20000, 10000)], [/XUV ?3XO/, km(15000)]], // the XUV: press
  "MAZDA": [[ALL, km(15000)]], // press
  "MERCEDES-BENZ": [[ALL, guide(15000)]],
  "MG": [[ALL, km(15000)]],
  "MINI": [[ALL, guide(20000)]], // press
  "MITSUBISHI": [[ALL, km(15000)]],
  "NISSAN": [[/MAGNITE/, km(10000)], [ALL, km(15000)]],
  "OMODA": [[ALL, km(15000, 10000)]],
  "OPEL": [[/VIVARO|MOVANO|COMBO/, null], [ALL, km(15000)]],
  "PEUGEOT": [[/BOXER|EXPERT|PARTNER/, null], [ALL, km(15000)]], // press
  "PROTON": [[/X50/, km(15000)]], // press
  "RENAULT": [[/TRAFIC|MASTER/, null], [ALL, km(15000)]], // press
  "SUBARU": [[ALL, km(15000)]],
  "SUZUKI": [[ALL, km(15000)]],
  // press; the Land Cruiser 70 and Dyna have no published figure
  "TOYOTA": [[/\b70 ?SERIES|\bL\/?C ?7\d|LAND ?CRUISER (PICK|7\d)|DYNA|COASTER/, null],
    [/HILUX|QUANTUM|HI-?ACE|PRADO|FJ CRUISER|LAND ?CRUISER|ETIOS|FORTUNER.*(GD-?6|D-?4D|DIESEL)/, km(10000)], [ALL, km(15000)]],
  "VOLKSWAGEN": [[/CRAFTER/, null], [ALL, km(15000)]],
  "VOLVO": [[ALL, km(20000)]], // press
};
/** Electric cars: an engine's interval says nothing about them. */
const ELECTRIC: Record<string, ServiceInterval> = {
  "AUDI": km(30000), "BYD": km(20000), "GWM": km(15000), "MERCEDES-BENZ": km(20000), "PORSCHE": km(30000), "VOLVO": km(30000),
};

/** What the dealer can change it to. */
export const INTERVAL_CHOICES = [10000, 15000, 20000, 25000, 30000];

export type ServicedCar = { make_name?: string | null; model_name?: string | null; derivative_name?: string | null; fuel_type?: string | null;
  year_of_production?: number | string | null };

export function serviceInterval(car: ServicedCar): ServiceInterval | null {
  const make = (car.make_name ?? "").trim().toUpperCase();
  if (/^electric$/i.test((car.fuel_type ?? "").trim())) return ELECTRIC[make] ?? null;
  const name = `${car.model_name ?? ""} ${car.derivative_name ?? ""} ${car.fuel_type ?? ""} Y${car.year_of_production ?? ""}`.toUpperCase();
  return MAKES[make]?.find(([when]) => when.test(name))?.[1] ?? null;
}
