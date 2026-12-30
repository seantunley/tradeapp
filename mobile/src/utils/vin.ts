/** A VIN as a dealer types it (#456): 17 characters, letters and digits, never I, O or Q. Spaces don't count and
 *  lower case is read as upper. The server checks the same (backend/core/vin.py). */
export const VIN_RULE = "A VIN is 17 characters: letters and numbers only, with no I, O or Q.";

/** Upper case only for plain ASCII: "ß" would otherwise become "SS" and pass; non-ASCII stays and fails. */
export const typedVin = (v: string | null | undefined) => {
  const s = (v ?? "").replace(/\s+/g, "");
  return /^[\x00-\x7F]*$/.test(s) ? s.toUpperCase() : s;
};

/** No VIN yet: nothing typed, or the "TBC" placeholder (any case, any spaces). */
export const vinUnknown = (v: string | null | undefined) => {
  const t = typedVin(v);
  return !t || t === "TBC";
};

/** The police give a car a new VIN, starting AAPV, when its own is missing or was tampered with (#1632). The server
 *  checks the same for the Trust Report (backend/core/vin.py). */
export const policeVin = (v: string | null | undefined) => typedVin(v).startsWith("AAPV");

export const isVin = (v: string | null | undefined) => /^[A-HJ-NPR-Z0-9]{17}$/.test(typedVin(v));

/** What is wrong with a VIN that may not be known yet (empty or "TBC" is fine), or null. */
export const vinProblem = (v: string | null | undefined) => {
  return vinUnknown(v) || isVin(v) ? null : VIN_RULE;
};
