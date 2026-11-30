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
