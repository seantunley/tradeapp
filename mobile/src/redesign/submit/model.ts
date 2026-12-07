/** Submit (03, prototype #5a): the four steps, the condition pills, the catalogue's order and the summary's wording. */
import type { User } from "@/src/context/AuthContext";

/** The phone's four steps (app.js STEPS); the desktop splits the last into Recon and Review & submit (DSTEPS). */
export const STEPS = ["Vehicle", "Service history & plans", "Condition & photos", "Recon & submit"] as const;
export const DSTEPS = ["Vehicle", "Service history & plans", "Condition & photos", "Recon", "Review & submit"] as const;
export type Step = 1 | 2 | 3 | 4 | 5;
export const stepsFor = (desk: boolean): readonly string[] => (desk ? DSTEPS : STEPS);

/** The VIN rule (ISO 3779, as the server checks it): 17 letters and digits, never I, O or Q. Not known yet (empty or
 * "TBC") is allowed, as before; anything else typed must fit, or Submit doesn't move on. */
export const VIN_RULE = "The VIN must be 17 characters, without I, O or Q.";
export function vinProblem(v: string | null | undefined): string | null {
  const s = (v ?? "").replace(/\s+/g, "").toUpperCase();
  return !s || s === "TBC" || /^[A-HJ-NPR-Z0-9]{17}$/.test(s) ? null : VIN_RULE;
}

export const BODY_TYPES = ["Hatchback", "Sedan", "SUV", "Bakkie"];

export const OVERALL: [string, string][] = [
  ["Excellent", "Looks new. No faults."],
  ["Very good", "Minor wear. Nothing to fix."],
  ["Good", "Scratches or dents. Small repairs."],
  ["Fair", "Visible damage or mechanical problems."],
];

/** The pills stand for the 1-10 ratings the valuation reads (owner's decision, 3 December 2026). */
export type Pill = "Poor" | "Fair" | "Good";
export const PILLS: Pill[] = ["Poor", "Fair", "Good"];
export const PILL_SCORE: Record<Pill, number> = { Poor: 3, Fair: 6, Good: 9 };
export const pillOf = (n: number | null): Pill | null => (n == null ? null : n <= 3 ? "Poor" : n <= 6 ? "Fair" : "Good");

/** The four areas in the design's order. */
export const AREAS = [
  ["cosmetic", "Cosmetic appearance"],
  ["interior", "Interior condition"],
  ["mechanical", "Mechanical health"],
  ["history", "General condition"],
] as const;
export type Area = (typeof AREAS)[number][0];

/** Picking an Overall word pre-sets the pills, paired as the prototype's sample cars pair them (cosmetic, interior,
 * mechanical, general). */
export const PRESET: Record<string, Pill[]> = {
  Excellent: ["Good", "Good", "Good", "Good"],
  "Very good": ["Good", "Good", "Good", "Good"],
  Good: ["Fair", "Good", "Good", "Good"],
  Fair: ["Fair", "Fair", "Poor", "Fair"],
};

/** Stored service-history values with the design's chip wording (app.js step 2), and the summary's short form. */
export const SERVICE: [string, string, string][] = [
  ["Full Service History with Agents", "Full, with agents", "Full, agents"],
  ["Full Service History with Agents & Non-Agents", "Full, agents and non-agents", "Full, agents & non-agents"],
  ["Partial Service History", "Partial", "Partial"],
  ["No Service History", "None", "None"],
];

/** Catalogue fields in the design's order. Each list is filtered by the fields before it (/api/vehicles/options takes
 * any of them). */
export const CATALOGUE = [
  { key: "year_of_production", list: "years", label: "Year of production" },
  { key: "make", list: "makes", label: "Make" },
  { key: "model", list: "models", label: "Model" },
  { key: "derivative", list: "derivatives", label: "Derivative" },
  { key: "fuel_type", list: "fuel_types", label: "Fuel type" },
  { key: "transmission", list: "transmissions", label: "Transmission" },
] as const;
export type CatalogueKey = (typeof CATALOGUE)[number]["key"];

export const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
/** "86000" or "86,000" → "86 000". */
export const grouped = (s: string | null | undefined) => digits(s).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** "2027-03-31" → "03 / 2027". */
export function monthYear(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[2]} / ${m[1]}` : "";
}

/** The province of the dealership the car is for (#239): for a group manager, the dealership they act for, or the one
 * chosen for this car in "all" view (null until chosen); for anyone else, their dealership. */
export function provinceFor(user: User | null, acting: string | null, chosen: string | null): string | null {
  const group = user?.dealer_group;
  if (!group) return user?.dealership?.province ?? null;
  const id = acting === "all" ? chosen : acting;
  return group.dealerships.find((d) => d.id === id)?.province ?? null;
}

export const blank = (v: string | null | undefined) => (!v || v === "TBC" ? "" : v);
