// South African licence disc (PDF417) decoder, for offline use: the server parser
// (backend/core/licence_disc_parser.py) is the authority and this mirrors it, with the same
// field names and values. Both are tested against backend/tests_docstore/fixtures/licence_discs.json
// (__tests__/licenseDiskFixture.test.ts and the backend's test_licence_disc_fixture.py), so a
// difference between them fails CI. Change both together.
//
// A string in the exact standard layout is read by position only: a field that is empty or the
// wrong shape stays absent. Any other string uses the pattern matching.

export type LicenseDiskInfo = {
  raw: string;
  discNumber?: string;     // the printed disc "NO."
  licenseNumber?: string;  // the number plate ("Licence no."), e.g. "ML37YVGP", "CA 123-456"
  registerNumber?: string; // the eNaTIS vehicle register number, e.g. "FGX388X"
  registration?: string;   // legacy alias of registerNumber
  description?: string;    // English half, e.g. "Hatch Back"
  make?: string;
  model?: string;
  colour?: string;         // English half, e.g. "White"
  vin?: string;
  engineNo?: string;
  expiryDate?: string;     // YYYY-MM-DD
  dateOfTest?: string;     // YYYY-MM-DD, non-standard strings only (not in the standard barcode)
  /** Written by app versions before #264 and still in stored drafts and submissions
   *  (`license_disk_info`); the decoder no longer sets them. */
  licenceDiscNo?: string;
  licenceNo?: string;
  vehicleRegisterNo?: string;
  vehicleDescription?: string;
};

type Fields = Omit<LicenseDiskInfo, "raw" | "licenceDiscNo" | "licenceNo" | "vehicleRegisterNo" | "vehicleDescription">;
type Key = Exclude<keyof Fields, "registration" | "dateOfTest">;

const HEADER = "MVL1CC";
const POSITIONS: [Key, number][] = [
  ["discNumber", 5], ["licenseNumber", 6], ["registerNumber", 7], ["description", 8], ["make", 9], ["model", 10],
  ["colour", 11], ["vin", 12], ["engineNo", 13], ["expiryDate", 14],
];
const FIELD_COUNT = 16;
const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/i;
const DATE_RE = /^\d{4}[-/]\d{2}[-/]\d{2}$/;
const FIELD_RE: Record<Exclude<Key, "expiryDate">, RegExp> = {
  discNumber: /^[A-Z0-9]{4,20}$/i,
  licenseNumber: /^[A-Z0-9][A-Z0-9 -]{1,11}$/i,
  registerNumber: /^[A-Z0-9]{4,12}$/i,
  description: /^[A-Z][A-Z0-9 ().,-]{0,59}$/i,
  make: /^[A-Z][A-Z0-9 .&-]{0,29}$/i,
  model: /^[A-Z0-9][A-Z0-9 ./()+&-]{0,39}$/i,
  colour: /^[A-Z][A-Z -]{1,29}$/i,
  vin: VIN_RE,
  engineNo: /^[A-Z0-9][A-Z0-9-]{2,24}$/i,
};
const CAPITAL_MAKES = new Set(["BMW", "VW", "GWM", "MINI", "DS", "BYD", "JAC", "BAIC", "MG", "GAC", "DAF", "MAN", "UD"]);
const REGISTER_RE = /^[A-Z]{3}\d{3}[A-Z]$/i;
const PLATE_RES = [/^[A-Z]{2}\d{2}[A-Z]{2}GP$/i, /^[A-Z]{2,3}[- ]?\d{3}(?:[- ]?\d{1,3})?(?:[- ]?[A-Z]{1,3})?$/i];
const COLOURS = new Set([
  "WHITE", "BLACK", "SILVER", "GREY", "GRAY", "RED", "BLUE", "GREEN", "YELLOW", "GOLD", "BROWN", "BEIGE", "ORANGE",
  "PURPLE", "MAROON", "BURGUNDY", "PINK", "BRONZE", "NAVY", "CHAMPAGNE", "CREAM", "TAN",
]);
const KNOWN_MAKES = new Set([
  "TOYOTA", "VOLKSWAGEN", "VW", "FORD", "BMW", "MERCEDES", "HYUNDAI", "KIA", "NISSAN", "MAZDA", "HONDA", "SUZUKI", "AUDI",
  "SUBARU", "MITSUBISHI", "LEXUS", "PORSCHE", "MINI", "JEEP", "JAGUAR", "VOLVO", "PEUGEOT", "RENAULT", "CITROEN", "FIAT",
  "OPEL", "CHEVROLET", "ISUZU", "DAIHATSU", "HAVAL", "GWM", "CHERY", "TATA", "MAHINDRA", "SEAT", "SKODA", "DODGE", "CADILLAC",
  "FERRARI", "LAMBORGHINI", "MASERATI", "BENTLEY", "BYD", "OMODA", "JAECOO", "JAC", "BAIC", "FOTON", "CHANGAN", "GEELY",
  "JETOUR", "PROTON", "MG", "GAC", "CUPRA", "SMART", "IVECO", "HINO", "SCANIA", "MAN", "DAF", "UD", "FUSO",
  "LAND ROVER", "RANGE ROVER", "MERCEDES BENZ", "MERCEDES-BENZ", "ALFA ROMEO", "GREAT WALL", "ASTON MARTIN", "ROLLS ROYCE",
  "ROLLS-ROYCE", "MINI COOPER",
]);
const BODY_STYLES = /^(SEDAN|HATCH[- ]?BACK|HATCH|SUV|COUPE|COUP[EÉ]|CONVERTIBLE|PICKUP|BAKKIE|STATION[- ]?WAGON|WAGON|VAN|MPV|CROSSOVER|MOTOR CAR).*$/i;

/** Python's str.title(): the first letter after any non-letter upper case, the rest lower case. */
const title = (s: string) => s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, p: string, c: string) => p + c.toUpperCase());
const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
const english = (s: string) => s.split("/")[0].trim();
const makeDisplay = (m: string) => {
  const up = squash(m.toUpperCase());
  return CAPITAL_MAKES.has(up) ? up : title(up);
};

/** `YYYY-MM-DD` (or with slashes) when it is a real calendar date, else null (2026-02-30 is not). */
function realDate(s: string): string | null {
  if (!DATE_RE.test(s)) return null;
  const [y, m, d] = [Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10))];
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  if (y < 1 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${s.slice(0, 4)}-${s.slice(5, 7)}-${s.slice(8, 10)}`;
}

/** The 16 fields of a string in the exact standard layout (the header in field 1, empty fields at both
 *  ends, a VIN-shaped field 12, a real date in field 14), else null. */
function standardFields(raw: string): string[] | null {
  const f = raw.trim().split("%").map(squash);
  if (f.length !== FIELD_COUNT || f[0] || f[FIELD_COUNT - 1] || !f[1].toUpperCase().startsWith(HEADER)
      || !VIN_RE.test(f[12]) || !realDate(f[14])) return null;
  return f;
}

/** Read by position, each field checked against its shape and left out if it doesn't fit; null when
 *  the string is not in the standard layout. */
function byPosition(raw: string): Fields | null {
  const fields = standardFields(raw);
  if (!fields) return null;
  const out: Fields = {};
  for (const [k, p] of POSITIONS) {
    let v = fields[p];
    if (k === "description" || k === "colour") v = english(v);
    if (k === "expiryDate") {
      out.expiryDate = realDate(v)!;
      continue;
    }
    if (!v || !FIELD_RE[k].test(v)) continue;
    out[k] = k === "description" || k === "colour" ? title(v) : k === "make" ? makeDisplay(v) : v.toUpperCase();
  }
  return out;
}

function byPattern(raw: string): Fields {
  const tokens = raw.split("%").map((t) => t.trim()).filter(Boolean);
  const out: Fields = {};

  const vin = tokens.find((t) => VIN_RE.test(t));
  if (vin) out.vin = vin.toUpperCase();

  const reg = tokens.find((t) => REGISTER_RE.test(t) && t.toUpperCase() !== (out.vin ?? ""));
  if (reg) out.registerNumber = out.registration = reg.toUpperCase();
  const plate = tokens.find((t) => {
    const up = t.toUpperCase();
    if (up === out.vin || up === out.registerNumber || REGISTER_RE.test(t)) return false;
    return PLATE_RES.some((re) => re.test(t));
  });
  if (plate) out.licenseNumber = plate.toUpperCase();

  // A disc carries the date of test (earlier) and the expiry (later), or the expiry alone.
  const dates = Array.from(new Set(tokens.map(realDate).filter((d): d is string => !!d))); // real calendar dates only
  if (dates.length >= 2) {
    dates.sort();
    out.dateOfTest = dates[0];
    out.expiryDate = dates[dates.length - 1];
  } else if (dates.length === 1) {
    out.expiryDate = dates[0];
  }

  const colour = tokens.map((t) => english(t).toUpperCase()).find((h) => COLOURS.has(h));
  if (colour) out.colour = title(colour);

  const makeIdx = tokens.findIndex((t) => KNOWN_MAKES.has(squash(t.toUpperCase())));
  if (makeIdx >= 0) {
    out.make = makeDisplay(tokens[makeIdx]);
    for (const t of tokens.slice(makeIdx + 1)) {
      const head = english(t);
      if (/^\d+$/.test(head) || head.length < 2 || COLOURS.has(head.toUpperCase())) continue;
      out.model = head.toUpperCase();
      break;
    }
  }

  const desc = tokens.map(english).find((h) => BODY_STYLES.test(h));
  if (desc) out.description = title(desc);

  // The engine number is the token right after the VIN.
  if (out.vin) {
    const cand = tokens[tokens.findIndex((t) => t.toUpperCase() === out.vin) + 1];
    if (cand && cand.length >= 4 && cand.length <= 20 && cand.toUpperCase() !== out.vin && !DATE_RE.test(cand)
        && cand.toUpperCase() !== out.licenseNumber && cand.toUpperCase() !== out.registerNumber) {
      out.engineNo = cand.toUpperCase();
    }
  }
  return out;
}

/**
 * Decode a raw SA licence disc PDF417 string. Every field is optional: a field the barcode
 * doesn't carry is simply absent, and the caller falls back to manual entry.
 */
export function decodeLicenseDisk(raw: string): LicenseDiskInfo {
  if (!raw || typeof raw !== "string") return { raw };
  // Some scanners hand the `%` delimiters back URL-encoded (`%25`).
  let s = raw;
  if (s.includes("%25")) {
    try { s = decodeURIComponent(s); } catch { /* silent-ok: not URL-encoded after all: the original is kept */ }
  }
  const pos = byPosition(s);
  if (!pos) return { raw, ...byPattern(s) };
  if (pos.registerNumber) pos.registration = pos.registerNumber; // legacy alias
  return { raw, ...pos };
}
