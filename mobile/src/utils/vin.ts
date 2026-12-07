/** A VIN as a dealer types it (#456): 17 characters, letters and digits, never I, O or Q. Spaces don't count and
 *  lower case is read as upper. The server checks the same (backend/core/vin.py). */
export const VIN_RULE = "A VIN is 17 characters: letters and numbers only, with no I, O or Q.";

export const typedVin = (v: string | null | undefined) => (v ?? "").replace(/\s+/g, "").toUpperCase();

export const isVin = (v: string | null | undefined) => /^[A-HJ-NPR-Z0-9]{17}$/.test(typedVin(v));

/** What is wrong with a VIN that may not be known yet (empty or "TBC" is fine), or null. */
export const vinProblem = (v: string | null | undefined) => {
  const t = typedVin(v);
  return !t || t === "TBC" || isVin(t) ? null : VIN_RULE;
};
