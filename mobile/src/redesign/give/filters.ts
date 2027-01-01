/** Give cover browse (05): the prototype's filters, counts, sort and "new since your last visit", on the API's cards. */
import { carValues, valueSource } from "@/src/features/vehicle/tuAnswer";
import { parseTime } from "@/src/utils/sast";
import { km, plateSortValue, vehicleMatchesSearch } from "../format";
import { sortTableRows } from "../Table";
import { conditionLabel } from "../vehicle/model";

export type GiveCar = {
  opening_revision?: number;
  unseen?: boolean;
  reconditioning_total_zar?: number | null;
  id: string; reference?: string; make_name?: string; model_name?: string; derivative_name?: string;
  year_registered?: number; year_of_production?: number; mileage?: number; colour?: string; fuel_type?: string;
  transmission?: string; created_at?: string; body_type?: string; dealership_province?: string; open_until?: string;
  license_number?: string | null; vin?: string | null; mm_code?: string | null; tu_values_mm_code?: string | null;
  thumbnail?: string | null; my_cover?: { price_zar: number; status?: string } | null; declined_at?: string;
  has_trust_report?: boolean;
  viewed_before?: boolean;
  needs_new_cover?: boolean;
  [k: string]: any;
};

export const BODY_TYPES = ["Hatchback", "Sedan", "SUV", "Bakkie"];
export const TRANSMISSIONS = ["Manual", "Automatic"];
export const FUELS = ["Petrol", "Diesel", "Hybrid", "Electric"];
export const CONDITIONS = ["Excellent", "Very good", "Good", "Fair"];
export const BAND_LABELS = ["Very low", "Low", "Average", "High", "Very high"];
export type ReportFilter = "with" | "without";
export const REPORT_FILTERS: { value: ReportFilter; label: string }[] = [
  { value: "with", label: "With Trust Report" },
  { value: "without", label: "Without Trust Report" },
];

export type Filters = {
  q: string; make: string[]; body: string | null; trans: string | null; fuel: string | null; cond: string | null;
  mil: number[]; prov: string | null; y0: number | null; y1: number | null; newOnly: boolean; reports: ReportFilter | null;
};
export const NO_FILTERS: Filters = { q: "", make: [], body: null, trans: null, fuel: null, cond: null, mil: [], prov: null, y0: null, y1: null, newOnly: false, reports: null };

export const yearOf = (c: GiveCar) => c.year_registered ?? c.year_of_production ?? null;

/** Give cover uses the same year in the list heading and the detail heading. */
export function giveVehicleIdentity(car: GiveCar) {
  const { make_name, model_name, derivative_name } = car;
  return { year: yearOf(car), make_name, model_name, derivative_name };
}

export const fuelOf = (c: GiveCar) => {
  const f = (c.fuel_type || "").toLowerCase();
  return /hybrid|petrol.?electric|diesel.?electric/.test(f) ? "Hybrid" : /electric/.test(f) ? "Electric" : /diesel/.test(f) ? "Diesel"
    : /petrol/.test(f) ? "Petrol" : c.fuel_type || "";
};
export const transOf = (c: GiveCar) => (/auto|cvt|dct|dsg/i.test(c.transmission || "") ? "Automatic" : /manual/i.test(c.transmission || "") ? "Manual" : c.transmission || "");

const MILEAGE_THRESHOLDS = [10_000, 15_000, 20_000, 25_000];

/** Mileage for its age: km against 10k / 15k / 20k / 25k per year of age (the prototype's bands). */
export function bandOf(c: GiveCar, now = new Date()) {
  const y = yearOf(c);
  if (y == null || c.mileage == null) return 2;
  const age = Math.max(0.5, now.getFullYear() + now.getMonth() / 12 - y);
  const i = MILEAGE_THRESHOLDS.findIndex((p) => c.mileage! < p * age);
  return i < 0 ? 4 : i;
}

export function mileageScale(c: GiveCar, now: Date) {
  const year = yearOf(c);
  if (year == null || c.mileage == null) return null;
  const age = Math.max(0.5, now.getFullYear() + now.getMonth() / 12 - year);
  const band = bandOf(c, now);
  const lower = (MILEAGE_THRESHOLDS[band - 1] ?? 0) * age;
  const upper = (MILEAGE_THRESHOLDS[band] ?? 30_000) * age;
  const withinBand = Math.max(0, Math.min(1, (c.mileage - lower) / (upper - lower)));
  return { band, position: (band + withinBand) / 5 };
}

export const isNew = (c: GiveCar, lastVisit: string | null | undefined) =>
  !!lastVisit && !!c.created_at && Date.parse(c.created_at) > Date.parse(lastVisit);

/** Does a car pass the filters (all but `skip`, for the counts beside each make)? */
export function matches(c: GiveCar, f: Filters, lastVisit: string | null | undefined, skip?: "make") {
  const y = yearOf(c);
  return (!f.q || vehicleMatchesSearch(f.q, [y, c.make_name, c.model_name, c.derivative_name].filter(Boolean).join(" "), c, c.body_type))
    && (skip === "make" || !f.make.length || f.make.includes(c.make_name || ""))
    && (!f.body || c.body_type === f.body)
    && (!f.trans || transOf(c) === f.trans)
    && (!f.fuel || fuelOf(c) === f.fuel)
    && (!f.prov || c.dealership_province === f.prov)
    && (!f.reports || (c.has_trust_report === true) === (f.reports === "with"))
    && (!f.cond || conditionLabel(c) === f.cond)
    && (!f.mil.length || f.mil.includes(bandOf(c)))
    && (f.y0 == null || (y != null && y >= f.y0))
    && (f.y1 == null || (y != null && y <= f.y1))
    && (!f.newOnly || isNew(c, lastVisit));
}

export const filtersOn = (f: Filters) =>
  (f.trans ? 1 : 0) + (f.fuel ? 1 : 0) + f.make.length + (f.body ? 1 : 0) + (f.prov ? 1 : 0) + (f.cond ? 1 : 0)
  + f.mil.length + (f.y0 != null ? 1 : 0) + (f.y1 != null ? 1 : 0) + (f.newOnly ? 1 : 0) + (f.q.trim() ? 1 : 0) + (f.reports ? 1 : 0);

/** Waiting cars with a declined or cancelled cover can take another price (#460). */
export const redoPriority = (c: GiveCar) => c.needs_new_cover === true || c.my_cover?.status === "declined" ? 1 : 0;

export function browse(cars: GiveCar[], f: Filters, lastVisit: string | null | undefined) {
  const res = cars.filter((c) => matches(c, f, lastVisit))
    .sort((a, b) => redoPriority(b) - redoPriority(a) || Date.parse(b.created_at || "") - Date.parse(a.created_at || ""));
  return { res, fresh: res.filter((c) => isNew(c, lastVisit)), older: res.filter((c) => !isNew(c, lastVisit)) };
}

/** The desktop table's sortable columns (prototype GCOLS) and the sort a column head sets: 1 ascending, -1 descending.
 * `created` is the phone's "Newest first": the table has no such column. */
export type GiveSortKey = "created" | "car" | "ref" | "plate" | "prov" | "km" | "trade" | "retail" | "source" | "covers" | "left" | "status";
export type GiveSort = { key: GiveSortKey; dir: 1 | -1 };
/** The prototype's first sort: the car leaving the live feed soonest at the top. */
export const FIRST_SORT: GiveSort = { key: "left", dir: 1 };

/** A column head pressed (prototype `gsort`): the same column again turns the order round; another starts ascending. */
export const nextSort = (s: GiveSort, key: GiveSortKey): GiveSort => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 });

const sortValue = (c: GiveCar, key: GiveSortKey, title: (c: GiveCar) => string): string | number | null => {
  switch (key) {
    case "created": return parseTime(c.created_at)?.getTime() ?? null;
    case "car": return title(c).toLowerCase();
    case "ref": return c.reference?.trim() || null;
    case "plate": return plateSortValue(c.license_number) || null;
    case "prov": return c.dealership_province || null;
    case "km": return c.mileage ?? null;
    case "trade": return carValues(c).trade; // TransUnion's, or the estimate when it stands in (#704)
    case "retail": return carValues(c).retail;
    case "source": return valueSource(carValues(c));
    case "covers": return c.open_cover_count ?? null;
    case "status": return c.my_cover ? c.my_cover.price_zar : c.declined_at ? -2 : c.viewed_before ? -1 : 0;
    case "left": return parseTime(c.open_until)?.getTime() ?? null;
  }
};

/** The rows in a column's order. A car without the value (no trade value, out of the feed) goes last either way;
 * ties keep the list's own order (declined-and-back first, then newest). */
export function sortGive(rows: GiveCar[], s: GiveSort, title: (c: GiveCar) => string): GiveCar[] {
  if (s.key === "ref" || s.key === "plate") return sortTableRows(rows, c => sortValue(c, s.key, title), s.dir);
  return rows.map((c, i) => ({ c, i, v: sortValue(c, s.key, title) }))
    .sort((a, b) => {
      if (a.v == null || b.v == null) return a.v == null && b.v == null ? a.i - b.i : a.v == null ? 1 : -1;
      const d = a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
      return d * s.dir || a.i - b.i;
    })
    .map((x) => x.c);
}

/** Makes in this tab, with how many cars each would show under the other filters. */
export function makeCounts(cars: GiveCar[], f: Filters, lastVisit: string | null | undefined) {
  const counts = new Map<string, number>();
  for (const car of cars) {
    const make = car.make_name;
    if (make) counts.set(make, (counts.get(make) ?? 0) + Number(matches(car, f, lastVisit, "make")));
  }
  return [...counts.keys()].sort().map(make => ({ make, n: counts.get(make)! }));
}

/** "13d 4h left" / "18h left": until the car stops taking covers. */
export function timeLeft(c: { id: string; open_until?: string | null; can_place_cover?: boolean | null }, now = Date.now()) {
  const end = parseTime(c.open_until)?.getTime();
  if (c.can_place_cover === false || (end != null && end <= now)) return "Covers closed";
  if (end == null || !Number.isFinite(end)) return "Deadline unavailable";
  const minutes = Math.ceil((end - now) / 60_000);
  const h = Math.floor((end - now) / 3_600_000);
  if (!h) return `${Math.min(minutes, 59)}m left`;
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h left` : `${h}h left`;
}

export const countLine = (n: number, on: number, tab: string) =>
  `${n} car${n === 1 ? "" : "s"}${on ? ` · ${on} filter${on > 1 ? "s" : ""} on` : ""}${tab === "waiting" ? " waiting for your cover" : ""}`;

export const kmText = (c: GiveCar) => km(c.mileage);

/** The channels that reach the dealer. `whatsappOff`: why WhatsApp doesn't, or null when it does (#1613). */
export const reaching = <T extends string>(channels: T[] | undefined, whatsappOff?: string | null) =>
  (channels ?? []).filter((c) => c !== "WhatsApp" || !whatsappOff);

/** A saved search's alert wording (#235): an empty channel choice is never a quiet fallback to Push. Its matches still
 *  show in the alert centre while its switch is on, and a WhatsApp choice that can't be sent says so (#1613). */
export function alertsLabel(alerts: boolean, channels: string[] | undefined, whatsappOff?: string | null) {
  if (!alerts) return "Alerts off";
  const sent = reaching(channels, whatsappOff);
  return (sent.length ? `Alerts: ${sent.join(", ")}` : "No messages, only shown in Alerts")
    + (sent.length < (channels?.length ?? 0) ? " · WhatsApp isn't sent" : "");
}

export const savedMessage = (channels: string[]) =>
  channels.length
    ? `Search saved. We'll ping you by ${channels.join(" and ")} when a matching car arrives.`
    : "Search saved. New matches show in Alerts, with no messages.";
