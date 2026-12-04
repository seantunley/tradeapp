// South African licence disc (PDF417) decoder, for offline use: the server parser
// (backend/core/licence_disc_parser.py) is the authority and this mirrors it, with the same
// field names and values. Both are tested against backend/tests_docstore/fixtures/licence_discs.json
// (__tests__/licenseDiskFixture.test.ts and the backend's test_licence_disc_fixture.py), so a
// difference between them fails CI. Change both together.
//
// A standard string (MVL1CC header) is read by position; the pattern matching fills only the
// fields the positions left empty, never with another field's value. Any other string uses the
// pattern matching alone.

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
type Key = keyof Fields;

const HEADER = "MVL1CC";
const POSITIONS: [Key, number][] = [
  ["discNumber", 5], ["licenseNumber", 6], ["registerNumber", 7], ["description", 8], ["make", 9], ["model", 10],
  ["colour", 11], ["vin", 12], ["engineNo", 13], ["expiryDate", 14],
];
const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/i;
const DATE_RE = /^\d{4}[-/]\d{2}[-/]\d{2}$/;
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

function byPosition(raw: string): Fields {
  const fields = raw.split("%").map(squash);
  const start = fields.slice(0, 2).findIndex((f) => f.toUpperCase().startsWith(HEADER));
  if (start < 0 || fields.length < start + 14) return {};
  const got = Object.fromEntries(POSITIONS.map(([k, p]) => [k, fields[p + start - 1]])) as Record<Key, string>;
  if (!VIN_RE.test(got.vin) && !DATE_RE.test(got.expiryDate)) return {}; // a header but not this layout
  const out: Fields = {};
  for (const [k] of POSITIONS) {
    let v = got[k];
    if ((k === "vin" && !VIN_RE.test(v)) || (k === "expiryDate" && !DATE_RE.test(v))) continue;
    if (k === "description" || k === "colour") v = title(english(v));
    else if (k === "make") v = makeDisplay(v);
    else if (k === "expiryDate") v = v.replace(/\//g, "-");
    else v = v.toUpperCase();
    if (v) out[k] = v;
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
  const dates = Array.from(new Set(tokens.filter((t) => DATE_RE.test(t)).map((t) => t.replace(/\//g, "-"))));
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
    try { s = decodeURIComponent(s); } catch { /* keep the original */ }
  }
  let out = byPattern(s);
  const pos = byPosition(s);
  if (Object.keys(pos).length) {
    const taken = new Set(Object.values(pos));
    out = Object.fromEntries(Object.entries(out).filter(([k, v]) => !taken.has(v) && k !== "registration"));
    Object.assign(out, pos);
    if (out.registerNumber) out.registration = out.registerNumber;
  }
  return { raw, ...out };
}
