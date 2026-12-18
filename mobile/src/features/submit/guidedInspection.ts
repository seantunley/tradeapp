/** #1350: local inspection guide and strict boundary for untrusted spoken observations.
 * Never infer missing observations, costs, or a mechanically sound vehicle. No provider or persistence here.
 */
import { PANELS, PHOTO_ORDER, statesFor, OTHER_MAX, TREAD_MAX, type MarkedPanel } from "./options";

export const PHOTO_GUIDANCE: Record<(typeof PHOTO_ORDER)[number]["key"], string> = {
  front_quarter: "Stand diagonally in front of the vehicle. Include the complete front and side, with space around the edges.",
  front: "Stand directly in front. Include both headlights, bumper and bonnet.",
  driver_side: "Photograph the full driver's side, from bumper to bumper, with both wheels visible.",
  passenger_side: "Photograph the full passenger side, from bumper to bumper, with both wheels visible.",
  rear: "Stand directly behind the vehicle. Include both rear lights, bumper and boot or tailgate.",
  interior: "Show the dashboard, steering wheel and front seats clearly. Keep personal belongings and documents out of view.",
};
export function nextRequiredPhoto(photos: Partial<Record<(typeof PHOTO_ORDER)[number]["key"], string>>) {
  return PHOTO_ORDER.find(({ key }) => !photos[key]) ?? null;
}
export const INSPECTION_STAGES = [
  { title: "Bodywork", instruction: "Walk around the vehicle. Check panels, glass, lights and mirrors. Record only damage you actually observe." },
  { title: "Interior", instruction: "Check seats, trim, carpets, dashboard, steering wheel and controls." },
  { title: "Tyres & rims", instruction: "Check each wheel separately. Measure tread if possible; do not guess." },
  { title: "Mechanical", instruction: "Record observed symptoms in suspension, gearbox, drivetrain, engine, electrical and brakes. Do not certify untested systems." },
  { title: "Detailing", instruction: "Record any cleaning or detailing needed and known repair costs." },
  { title: "Photos", instruction: "Capture all six required views. Keep each photograph landscape, clear and well lit." },
] as const;

const ids = new Set(PANELS.map(([id]) => id));
const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const maxCost = 10_000_000;

/** All-or-nothing validation. Missing optional fields stay missing; existing marks are never overwritten. */
export function validateInspectionMarks(value: unknown): MarkedPanel[] {
  if (!Array.isArray(value) || value.length > PANELS.length) throw new Error("Invalid observations");
  const seen = new Set<string>();
  return value.map(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid observation");
    const p = raw as Record<string, unknown>;
    const panel = p.panel;
    if (typeof panel !== "string" || !ids.has(panel) || seen.has(panel)) throw new Error("Unknown or repeated vehicle part");
    seen.add(panel);
    if (typeof p.state !== "string" || !statesFor(panel).includes(p.state)) throw new Error("Unknown condition");
    const extra = own(p, "additional_states") ? p.additional_states : [];
    if (!Array.isArray(extra) || extra.some(v => typeof v !== "string" || !statesFor(panel).includes(v))
      || new Set([p.state, ...extra]).size !== extra.length + 1) throw new Error("Invalid additional conditions");
    if ([p.state, ...extra].includes("No issues found") && extra.length) throw new Error("Conflicting observations");
    const mark: MarkedPanel = { panel, state: p.state, microns: null };
    if (extra.length) mark.additional_states = extra as string[];
    if ([p.state, ...extra].includes("Other")) {
      if (typeof p.other !== "string" || !p.other.trim() || p.other.length > OTHER_MAX) throw new Error("Describe other condition");
      mark.other = p.other.trim().replace(/</g, "‹").replace(/>/g, "›");
    }
    if (own(p, "recon_zar")) {
      if (typeof p.recon_zar !== "number" || !Number.isSafeInteger(p.recon_zar) || p.recon_zar < 0 || p.recon_zar > maxCost) throw new Error("Invalid repair cost");
      if (p.recon_zar > 0 && [p.state, ...extra].includes("No issues found")) throw new Error("Conflicting repair cost");
      mark.recon_zar = p.recon_zar;
    }
    if (own(p, "tread_mm")) {
      if (!panel.endsWith("_tyre") || typeof p.tread_mm !== "number" || !Number.isFinite(p.tread_mm) || p.tread_mm < 0 || p.tread_mm > TREAD_MAX || Math.round(p.tread_mm * 10) / 10 !== p.tread_mm) throw new Error("Invalid tread measurement");
      mark.tread_mm = p.tread_mm;
    }
    return mark;
  });
}

/** Preserve dealer-entered data, even when an observation refers to the same panel. */
export function appendNewInspectionMarks(existing: MarkedPanel[], proposed: unknown): MarkedPanel[] {
  const next = validateInspectionMarks(proposed);
  const occupied = new Set(existing.map(m => m.panel));
  return [...existing, ...next.filter(m => !occupied.has(m.panel))];
}
