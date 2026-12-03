/**
 * Give cover 1g / 1h (docs/design/README.md) as pure functions: the mileage band, where your number sits against
 * TransUnion's trade and retail, and the queue rows' wording. Only fields a cover dealer may see are used
 * (core/cover_view.py): no registration, no licence-disc expiry, no TradeAPP valuation, no other dealer's cover.
 */
import { formatKm, formatZAR } from "@/src/utils/format";
import { kf } from "@/src/features/vehicle/trade/tradeModel";

export const MILEAGE_BANDS = [
  { label: "Very low", max: 10_000, colour: "#3BA3D4" },
  { label: "Low", max: 15_000, colour: "#4FC3A1" },
  { label: "Average", max: 20_000, colour: "#E2B33C" },
  { label: "High", max: 25_000, colour: "#E57A3B" },
  { label: "Very high", max: Infinity, colour: "#E04A5F" },
] as const;
const SCALE_MAX = 30_000; // km a year at the right-hand end of the bar

/** The car's mileage against its age: km a year, the band, and the marker's position (0..1) on the bar. */
export function mileageBand(km: number | null | undefined, year: number | null | undefined, now = new Date()) {
  if (km == null || !year) return null;
  const age = Math.max(1, now.getFullYear() - year);
  const perYear = Math.round(km / age);
  const index = MILEAGE_BANDS.findIndex((b) => perYear < b.max);
  return {
    age, perYear, index, band: MILEAGE_BANDS[index],
    position: Math.min(1, perYear / SCALE_MAX),
    typical: `Typical for a ${age}-year-old car: ${formatKm(age * 15_000)}–${formatKm(age * 20_000)}`,
  };
}

/** Where a cover sits against TransUnion's trade and retail values (the only market figures a cover dealer sees). */
export function coverHint(value: number | null, trade?: number | null, retail?: number | null): string {
  if (!value) return "Enter your cover.";
  if (retail && value > retail) return "Above retail. Double-check.";
  if (trade && value < trade) return "Below the trade value.";
  if (trade && retail) return "Between trade and retail.";
  return trade ? "At or above the trade value." : "No TransUnion values for this car yet.";
}

/** The band's ends and the marks on it, as fractions of its width: trade, retail and your number. */
export function rangeMarks(value: number | null, trade?: number | null, retail?: number | null) {
  const points = [trade, retail, value].filter((x): x is number => !!x);
  if (points.length < 2) return null;
  const lo = Math.min(...points) * 0.97, hi = Math.max(...points) * 1.03;
  const at = (x?: number | null) => (x ? (x - lo) / (hi - lo) : null);
  return { trade: at(trade), retail: at(retail), value: at(value) };
}

export const STEPS = [-5000, -1000, 1000, 5000] as const;
export const stepLabel = (d: number) => `${d < 0 ? "−" : "+"}${Math.abs(d) / 1000}k`;

type Row = { year_of_production?: number; year?: number | string; make_name?: string; model_name?: string; derivative_name?: string;
  mileage?: number; fuel_type?: string; transmission?: string; my_cover?: { price_zar: number; status?: string } | null };

export const rowTitle = (r: Row) => [r.year_of_production ?? r.year, r.make_name, r.model_name, r.derivative_name].filter(Boolean).join(" ");
export const rowMeta = (r: Row) => [r.mileage != null ? formatKm(r.mileage) : null, r.transmission, r.fuel_type].filter(Boolean).join(" · ");

/** The queue row's money line: your cover once given, else the TransUnion trade value when known. */
export function rowMoney(r: Row & { tu_values_trade?: number | null }): string {
  if (r.my_cover?.price_zar) return `Your cover ${formatZAR(r.my_cover.price_zar)}`;
  return r.tu_values_trade ? `Trade ${kf(r.tu_values_trade)}` : "";
}

/** A given cover's state, as the owner's decision left it (routes/cover_accept.py). */
export const COVER_STATE: Record<string, string> = { accepted: "Accepted", not_taken: "Not taken", declined: "Not taken", active: "Open" };
