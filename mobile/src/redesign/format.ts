import { parseTime, sastParts } from "@/src/utils/sast";
/** Display formats from the design (README §4): money "R 338 000" / "R 338k", "86 000 km", short dates and ages. */

export const group = (n: number) => Math.round(Math.abs(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");

export const rand = (n: number | null | undefined) => (n == null || Number.isNaN(n) ? "—" : `${n < 0 ? "−" : ""}R ${group(n)}`);

export function reconRand(n: number) {
  const [rands, cents] = n.toFixed(2).split(".");
  return cents === "00" ? rand(Number(rands)) : `${rand(Number(rands))}.${cents}`;
}

/** Cents as rands and cents, always both: "R 1 234.56" (invoices). */
export const cents = (c: number | null | undefined) =>
  c == null || Number.isNaN(c) ? "—" : `${c < 0 ? "−" : ""}R ${group(Math.trunc(Math.abs(c) / 100))}.${String(Math.abs(c) % 100).padStart(2, "0")}`;

export const randK = (n: number) => `R ${Math.round(n / 1000)}k`;

export const km = (n: number | null | undefined) => (n == null ? "—" : `${group(n)} km`);

export const plateSortValue = (plate?: string | null) => plate?.replace(/[\s-]/g, "").toUpperCase() ?? "";

export function plateMatches(plate: string | null | undefined, query: string): boolean {
  const part = plateSortValue(query);
  return !!part && plateSortValue(plate).includes(part);
}

export const VEHICLE_SEARCH_PLACEHOLDER = "Search vehicle, registration, TA number or VIN";

export function vehicleMatchesSearch(query: string, title: string, car: {
  reference?: string | null;
  license_number?: string | null;
  vin?: string | null;
}, extra?: string | null): boolean {
  const term = query.trim().toLowerCase();
  return !term || [title, car.reference, car.vin, extra].join(" ").toLowerCase().includes(term) || plateMatches(car.license_number, term);
}

/** A signed difference: "+R 8 000", "−R 8 000" (long) or "+R 8k" (short). */
export const signed = (n: number, short = false) => `${n >= 0 ? "+" : "−"}${short ? randK(Math.abs(n)) : rand(Math.abs(n))}`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const dayMonth = (iso?: string | null) => {
  const d = parseTime(iso); // a stored time: UTC when it has no zone (#671)
  if (!d || Number.isNaN(d.getTime())) return "—";
  const { day, month } = sastParts(d); // SAST (#671)
  return `${day} ${MONTHS[month]}`;
};

/** "3 Dec 2026" */
export const dayMonthYear = (iso?: string | null) => {
  const d = parseTime(iso); // a stored time: UTC when it has no zone (#671)
  return d && !Number.isNaN(d.getTime()) ? `${dayMonth(iso)} ${sastParts(d).year}` : "—";
};

/** "28 Nov · 11:02" */
export const dayMonthTime = (iso?: string | null) => {
  const d = parseTime(iso); // a stored time: UTC when it has no zone (#671)
  if (!d || Number.isNaN(d.getTime())) return "—";
  const { hours, minutes } = sastParts(d);
  return `${dayMonth(iso)} · ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
};

const HOUR = 3_600_000;

/** "2h ago", "Yesterday", "3d ago". */
export function ago(iso: string | null | undefined, now = Date.now()) {
  const t = parseTime(iso)?.getTime() ?? NaN;
  if (Number.isNaN(t)) return "";
  const h = Math.max(0, Math.floor((now - t) / HOUR));
  if (h < 1) return "Just now";
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "Yesterday" : `${d}d ago`;
}

/** Whole days left until a date (never negative). */
export const daysLeft = (iso: string | null | undefined, now = Date.now()) => {
  const t = parseTime(iso)?.getTime() ?? NaN;
  return Number.isNaN(t) ? null : Math.max(0, Math.ceil((t - now) / (24 * HOUR)));
};

/** Cents at the end of an amount: up to two digits after a point or comma. Three are a thousands group ("250,000"). */
const CENTS = /[.,]\d{0,2}\s*$/;

/** Digits typed into a money field, as whole rand (null when empty). Cents are dropped, never read as rands (#1499). */
export const parseRand = (s: string) => {
  const digits = s.replace(CENTS, "").replace(/\D/g, "");
  return digits ? parseInt(digits, 10) : null;
};

/** The amount regrouped while it is typed. Its cents stay in view, so the next digit isn't added to the rands. */
export const typedRand = (s: string) => {
  const n = parseRand(s);
  return n == null ? "" : group(n) + (CENTS.exec(s)?.[0].trim() ?? "");
};

/** An amount as a money field shows it: grouped, without the R (empty for none). */
export const rands = (n: number | null | undefined) => (n ? group(n) : "");
