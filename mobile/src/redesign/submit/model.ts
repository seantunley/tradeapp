/** Submit (03, prototype #5a): the steps, the condition pills, the catalogue's order and the summary's wording. */
import type { User } from "@/src/context/AuthContext";

/** The owner's order (23 Dec 2026): photos and recon come before service, and condition is its own step. The phone
 * reviews and submits on its last step; the desktop has a separate Review & submit. */
export const STEPS = ["Vehicle", "Photos", "Recon", "Service history & plans", "Condition & submit"] as const;
export const DSTEPS = ["Vehicle", "Photos", "Recon", "Service history & plans", "Condition", "Review & submit"] as const;
/** The steps that hold the form (validateStep takes one of these). */
export const FORM_STEPS = [1, 2, 3, 4, 5] as const;
export type FormStep = (typeof FORM_STEPS)[number];
export type Step = FormStep | 6;
export const stepsFor = (desk: boolean): readonly string[] => (desk ? DSTEPS : STEPS);
export const draftStep = (value: unknown): Step =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= DSTEPS.length ? value as Step : 1;

export const BODY_TYPES = ["Hatchback", "Sedan", "SUV", "Bakkie"];

export const OVERALL: [string, string][] = [
  ["Excellent", "Looks new. No faults."],
  ["Very good", "Minor wear. Nothing to fix."],
  ["Good", "Scratches or dents. Small repairs."],
  ["Fair", "Visible damage or mechanical problems."],
];

/** The pills stand for the 1-10 ratings the valuation reads (owner's decision, 3 December 2026). */
export type Pill = "Poor" | "Fair" | "Good" | "Excellent";
export const PILLS: Pill[] = ["Poor", "Fair", "Good", "Excellent"];
export const PILL_SCORE: Record<Pill, number> = { Poor: 3, Fair: 6, Good: 9, Excellent: 10 };
export const pillOf = (n: number | null): Pill | null => (n == null ? null : n <= 3 ? "Poor" : n <= 6 ? "Fair" : n < 10 ? "Good" : "Excellent");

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
  Excellent: ["Excellent", "Excellent", "Excellent", "Excellent"],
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

/** The province a car starts with, until the dealer picks another (#1558): that of the dealership it is for (#239). For a group manager, the dealership they act for, or the one
 * chosen for this car in "all" view (null until chosen); for anyone else, their dealership. */
export function provinceFor(user: User | null, acting: string | null, chosen: string | null): string | null {
  const group = user?.dealer_group;
  if (!group) return user?.dealership?.province ?? null;
  const id = acting === "all" ? chosen : acting;
  return group.dealerships.find((d) => d.id === id)?.province ?? null;
}

export const blank = (v: string | null | undefined) => (!v || v === "TBC" ? "" : v);
