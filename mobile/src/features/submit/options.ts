import { type Palette } from "@/src/theme/ThemeContext";

export type PhotoKey = "front_quarter" | "front" | "driver_side" | "passenger_side" | "rear" | "interior";

export const PHOTO_ORDER: { key: PhotoKey; label: string }[] = [
  { key: "front_quarter", label: "Front Quarter" },
  { key: "front", label: "Front" },
  { key: "driver_side", label: "Driver's Side" },
  { key: "passenger_side", label: "Passenger Side" },
  { key: "rear", label: "Rear" },
  { key: "interior", label: "Interior" },
];

export const SERVICE_HISTORY = [
  "Full Service History with Agents",
  "Full Service History with Agents & Non-Agents",
  "Partial Service History",
  "No Service History",
] as const;

export type ServiceHistory = typeof SERVICE_HISTORY[number];

export const COLOURS = ["White", "Black", "Silver", "Grey", "Blue", "Red", "Green", "Yellow", "Orange", "Brown", "Beige", "Gold", "Maroon"];

export const PAINT_QUALITY_OPTIONS = ["Excellent", "Fair", "Poor"] as const;

export type PaintQuality = typeof PAINT_QUALITY_OPTIONS[number];

export const ACCIDENT_DAMAGE_OPTIONS = [
  "Cosmetic",
  "Structural",
  "Mechanical",
  "Glass",
  "Electrical / Functional",
] as const;

export type AccidentDamageType = typeof ACCIDENT_DAMAGE_OPTIONS[number];

/** Submit's Extras fitted (#631, the server's models/submission.py EXTRAS, in its order). */
export const EXTRAS = ["Canopy", "Tonneau cover", "Tow bar", "Nudge bar", "Roll bar", "Aftermarket wheels", "Lift kit",
  "Aftermarket sound", "Non-factory leather", "Sunroof"] as const;
export const EXTRAS_OTHER_MAX = 60;
export const WHEEL_POSITIONS = ["left_front", "right_front", "left_rear", "right_rear", "spare"];
export const MECHANICAL: Record<string, readonly string[]> = {
  suspension: ["Knocking", "Leaking shock", "Worn bushes", "Uneven ride height"],
  gearbox: ["Slipping", "Rough changes", "Fluid leak", "Delayed engagement"],
  drivetrain: ["CV joints", "Differential noise", "Vibration", "Shaft wear"],
  engine: ["Smoke", "Misfire", "Oil leak", "Overheating"],
  electrical: ["Warning lights", "Battery", "Alternator", "Wiring fault"],
  brakes: ["Worn pads", "Worn discs", "Vibration", "Brake noise"],
};
export const WHEELS = WHEEL_POSITIONS.flatMap(pos => [pos + "_tyre", pos + "_rim"]);
export const DETAILING = {
  detail_valet: "Valet", detail_polish: "Polish", detail_underbody: "Underbody wash", detail_engine: "Engine bay clean",
  detail_odour: "Odour removal", detail_seats: "Seat shampoo", detail_headlights: "Headlight polish", detail_other: "Other",
};
export const isDetail = (id?: string | null): id is keyof typeof DETAILING =>
  !!id && Object.prototype.hasOwnProperty.call(DETAILING, id);

export function manualValet(lines: { body_panel?: string; category?: string | null; label?: string | null; amount_zar?: number | null }[]) {
  const valet = lines.filter(line => !line.body_panel && (line.category || line.label) === "Valet");
  return valet.length ? valet.reduce((total, line) => total + Number(line.amount_zar || 0), 0) : undefined;
}

export const OTHER_MAX = 120;
export const TREAD_MAX = 50;

const otherLabels = { body: "exterior", interior: "interior", wheels: "wheel item", mechanical: "mechanical item" };
export type OtherSection = keyof typeof otherLabels;
export function otherParts(section: OtherSection): string[] {
  return Array.from({ length: 12 }, (_, index) => section + "_other" + (index ? "_" + (index + 1) : ""));
}
// Stable slots keep photos and prices with their own observation when a different item is removed.
export const OTHER_PARTS: Record<string, string> = Object.fromEntries(
  (Object.keys(otherLabels) as OtherSection[]).flatMap(section => otherParts(section).map((key, i) =>
    [key, "Other " + otherLabels[section] + (i ? " " + (i + 1) : "")])),
);
export const isOtherPart = (id?: string | null) => !!id && Object.prototype.hasOwnProperty.call(OTHER_PARTS, id);

/** Submit's Body panels (#631): the server's PANELS ids with the design's names, front to back. */
export const PANELS: [string, string][] = [
  ["front_bumper", "Front bumper"], ["bonnet", "Bonnet"], ["windscreen", "Windscreen"], ["roof", "Roof"],
  ["rear_window", "Rear window"], ["boot", "Boot or tailgate"], ["rear_bumper", "Rear bumper"],
  ["left_front_fender", "Left front fender"], ["left_front_door", "Left front door"], ["left_rear_door", "Left rear door"],
  ["left_rear_quarter", "Left rear quarter"], ["right_front_fender", "Right front fender"],
  ["right_front_door", "Right front door"], ["right_rear_door", "Right rear door"], ["right_rear_quarter", "Right rear quarter"],
  ["left_headlight", "Left headlight"], ["right_headlight", "Right headlight"],
  ["left_taillight", "Left taillight"], ["right_taillight", "Right taillight"],
  ["left_mirror", "Left mirror"], ["right_mirror", "Right mirror"],
  ["left_front_seat", "Left front seat"], ["right_front_seat", "Right front seat"],
  ["left_front_trim", "Left front door trim"], ["right_front_trim", "Right front door trim"],
  ["left_rear_trim", "Left rear door trim"], ["right_rear_trim", "Right rear door trim"],
  ["rear_seats", "Rear seats"], ["boot_lining", "Boot lining"], ["carpets", "Carpets"],
  ["dashboard", "Dashboard"], ["steering_wheel", "Steering wheel"], ["centre_console", "Centre console"],
  ["infotainment", "Infotainment"], ["glovebox", "Glovebox"], ["roof_lining", "Roof lining"],
  ...[...WHEELS, ...Object.keys(MECHANICAL)].map((key): [string, string] =>
    [key, key[0].toUpperCase() + key.slice(1).replace(/_/g, " ")]),
  ...Object.entries(DETAILING).map(([key, label]): [string, string] => [key, key === "detail_other" ? "Other detailing" : label]),
  ...Object.entries(OTHER_PARTS),
];
export const PANEL_STATES = ["Scratches", "Dents", "Resprayed", "Needs replacing"] as const;
/** Same order as clean_panels so a photo-only change leaves the assessment untouched. */
export function statesFor(panel?: string | null): readonly string[] {
  if (isOtherPart(panel)) return ["Other"];
  if (isDetail(panel)) return panel === "detail_other" ? ["Other"] : ["Required"];
  const options = [...partStates(panel), "Other"];
  if (panel && Object.prototype.hasOwnProperty.call(MECHANICAL, panel)) options.push("No issues found");
  return options;
}
function partStates(panel?: string | null): readonly string[] {
  if (panel?.endsWith("_tyre")) return ["Uneven wear", "Puncture", "Sidewall damage", "Needs replacing"];
  if (panel?.endsWith("_rim")) return ["Kerb rash", "Bent", "Cracked", "Needs replacing"];
  if (panel && Object.prototype.hasOwnProperty.call(MECHANICAL, panel)) return [...MECHANICAL[panel], "Requires diagnosis"];
  if (panel?.endsWith("light")) return ["Cracked", "Cloudy", "Moisture", "Not working", "Needs replacing"];
  if (panel?.endsWith("_mirror")) return ["Cracked", "Scratches", "Broken", "Not working", "Needs replacing"];
  if (panel?.endsWith("_seat") || panel === "rear_seats") return ["Torn", "Stained", "Worn", "Burn mark", "Needs replacing"];
  if (panel?.endsWith("_trim") || panel === "centre_console" || panel === "glovebox")
    return ["Scratches", "Broken", "Worn", "Missing", "Needs replacing"];
  switch (panel) {
    case "windscreen": case "rear_window": return [...PANEL_STATES, "Chipped", "Cracked"];
    case "carpets": return ["Stained", "Torn", "Missing", "Needs replacing"];
    case "boot_lining": return ["Torn", "Stained", "Missing", "Needs replacing"];
    case "roof_lining": return ["Sagging", "Stained", "Torn", "Needs replacing"];
    case "dashboard": return ["Cracked", "Scratches", "Worn", "Peeling", "Needs replacing"];
    case "steering_wheel": return ["Worn", "Peeling", "Scratches", "Damaged trim", "Needs replacing"];
    case "infotainment": return ["Cracked", "Scratches", "Not working", "Needs replacing"];
    default: return PANEL_STATES;
  }
}

export type MarkedPanel = { panel: string; state: string | null; additional_states?: string[]; other?: string; note?: string; tread_mm?: number; recon_zar?: number; microns: number | null };

export function panelConditions(mark?: Partial<MarkedPanel>): string[] {
  return statesFor(mark?.panel).filter(state => state === mark?.state || mark?.additional_states?.includes(state));
}

export function panelDetails(mark: Partial<MarkedPanel>) {
  if (isOtherPart(mark.panel) && mark.other) return [mark.other];
  const values = panelConditions(mark).map(item => item === "Other" && mark.other ? "Other – " + mark.other : item);
  if (mark.tread_mm != null) values.push(mark.tread_mm.toFixed(1) + " mm tread");
  return values;
}

export function panelError(marks: MarkedPanel[]) {
  const missing = marks.find(m => panelConditions(m).includes("Other") && !m.other?.trim());
  if (missing?.panel === "detail_other") return "Describe the other detailing service.";
  if (isOtherPart(missing?.panel)) return "Add a description to the other item.";
  return missing ? "Describe the other issue on " + panelName(missing.panel) + "." : null;
}

export function panelCosts(marks: MarkedPanel[] = []) {
  return marks.flatMap(mark => mark.recon_zar ? [{ panel: mark.panel,
    name: (isOtherPart(mark.panel) && mark.other) || panelName(mark.panel), amount: mark.recon_zar }] : []);
}

export function panelCostTotal(marks: MarkedPanel[] = []) {
  return marks.reduce((total, mark) => total + (mark.recon_zar ?? 0), 0);
}

export const photoSlots = (panel: string) => [panel, panel + "__2", panel + "__3"];
export const photographedParts = (slots: string[]) => [...new Set(slots.map(key => key.split("__")[0]))];

export function photosOfMarkedPanels(photos: Record<string, string>, marks: MarkedPanel[]): Record<string, string> {
  return Object.fromEntries(marks.flatMap(({ panel }) => photoSlots(panel).filter(key => photos[key]).map(key => [key, photos[key]])));
}

function panelName(id: string) { return PANELS.find(([k]) => k === id)?.[1] ?? id; }
/** "Canopy, Tow bar, Spotlights"; "None" when the car was submitted with none; "" for a car from before #631. */
export function extrasText(sub: { extras_fitted?: string[] | null; extras_other?: string | null } | null | undefined): string {
  if (!sub || !Array.isArray(sub.extras_fitted)) return "";
  return [...sub.extras_fitted, sub.extras_other].filter(Boolean).join(", ") || "None";
}
/** A marked panel as the design's review writes it: "Bonnet (scratches)", "Left front door (180 microns)". */
export function panelText(p: Partial<MarkedPanel>) {
  if (isOtherPart(p.panel) && p.other) return panelName(p.panel ?? "") + " – " + p.other;
  const details = panelDetails(p).map(state => state.startsWith("Other") ? state : state.toLowerCase());
  if (p.microns) details.push(`${p.microns} microns`);
  return [panelName(p.panel ?? ""), details.length ? "(" + details.join(", ") + ")" : ""].filter(Boolean).join(" ");
}
/** Every marked panel, "None marked" when none was, "" for a car from before #631. */
export function panelsText(sub: { marked_panels?: Partial<MarkedPanel>[] | null } | null | undefined): string {
  if (!sub || !Array.isArray(sub.marked_panels)) return "";
  return sub.marked_panels.map(panelText).join(", ") || "None marked";
}

// Reconditioning categories — each recon line item is tagged with one of
// these so admins/valuers can see at a glance what area of the vehicle
// needs money spent. "Windscreen" lives here (rather than as its own
// condition-rating field) because chipped/cracked screens are always a
// spend line, never just a rating.
export const RECON_CATEGORIES = [
  "Bodywork",
  "Interior / Trim",
  "Mechanical",
  "Rims",
  "Tyres",
  "Valet",
  "Windscreen",
] as const;

// Old Valet lines can still be read and edited. New services start on the Detailing tab.
export const manualCategories = (current?: string | null) => RECON_CATEGORIES.filter(c => c !== "Valet" || c === current);
export type ReconCategory = typeof RECON_CATEGORIES[number];

// Max photos a dealer can attach per recon line item.
export const MAX_RECON_PHOTOS = 5;

// Colour-code a 1-10 condition rating: 1-3 red, 4-6 yellow, 7-10 green.
// Kept muted so it plays well with the strict monochrome theme.
export const ratingColor = (n: number | null, colors: Palette): string => {
  if (n == null || n <= 0) return colors.border;
  if (n <= 3) return "#C0392B"; // red
  if (n <= 6) return "#D4AC0D"; // yellow
  return "#27AE60"; // green
};

export const ratingLabelFor = (n: number | null): string => {
  if (n == null || n <= 0) return "Not rated";
  if (n <= 3) return "Poor";
  if (n <= 6) return "Fair";
  return "Good";
};
