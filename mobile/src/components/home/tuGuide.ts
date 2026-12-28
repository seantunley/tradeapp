import { parseTime, sastLocaleDateString, sastLocaleTimeString } from "@/src/utils/sast";

// ISO 3779 VIN: 17 chars, excludes I/O/Q.
export const VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;

/** A year a car can have been built in, as typed. */
export const isYear = (v: string) => /^\d{4}$/.test(v) && Number(v) >= 1950 && Number(v) <= new Date().getFullYear() + 1;

export type LookupState =
  | "idle"
  | "loading"
  | "ok"
  | "catalogued_no_values"
  | "not_in_catalogue"
  | "error";

export type LookupResponse = {
  trade: number | null;
  retail: number | null;
  list_price: number | null;
  mm_code: string | null;
  result_code: string | null;
  result_description: string | null;
  make: string | null;
  model: string | null;
  derivative: string | null;
  year: number | null;
  fetched_at: string | null;
  /** The guide month the values are from, "2027-01" (#1593). */
  guide?: string | null;
};

export const fmtZar = (n: number | null): string | null => {
  if (n === null || n === undefined || Number.isNaN(n)) return null;
  return "R " + Math.round(n).toLocaleString("en-ZA").replace(/,/g, " ");
};

export const fmtWhen = (iso: string | null): string => {
  if (!iso) return "Last updated now";
  try {
    const d = parseTime(iso) ?? new Date(NaN); // no zone = UTC (#672)
    return (
      "Last updated " +
      sastLocaleDateString(d, "en-ZA", { year: "numeric", month: "short", day: "2-digit" }) +
      " · " +
      sastLocaleTimeString(d, "en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false })
    );
  } catch {
    return "Last updated now";
  }
};

export const resolveState = (r: LookupResponse): LookupState => {
  // MSG039 — Kredo's "no vehicle code linked to the input provided".
  // Returns a non-empty result_code (string "MSG039") and empty mm_code.
  if (r.result_code && (r.result_code || "").toUpperCase().includes("MSG039")) {
    return "not_in_catalogue";
  }
  if (!r.mm_code) {
    // No MM resolved → treat as not_in_catalogue even if Kredo didn't
    // send MSG039 explicitly. Direct-form lookups return null for
    // every price field in this case so the UX would be a 4-dash
    // card either way — the "please double-check" note is correct.
    return "not_in_catalogue";
  }
  // We have an MM. Trade + retail both null ⇒ catalogued, no values yet.
  if (r.trade === null && r.retail === null) return "catalogued_no_values";
  return "ok";
};

export const noteFor = (state: LookupState): string | null => {
  switch (state) {
    case "catalogued_no_values":
      return (
        "TransUnion recognises this vehicle but hasn't published trade/retail " +
        "values yet. This can happen for newer or low-volume models."
      );
    case "not_in_catalogue":
      return (
        "TransUnion couldn't match this VIN and registration to a vehicle. " +
        "Check both against the licence disc."
      );
    default:
      return null;
  }
};
