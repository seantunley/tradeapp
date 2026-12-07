/**
 * History (#481, prototype app.js `vHistory`): the timeframes, the status each car shows, the summary line, the covers
 * given and the CSV, worked out from /api/history and /api/cover/mine. Statuses: Awaiting valuation (a legacy car not
 * yet valued), Ready to sell (valued, no outcome yet), No valuation (declined), and once an outcome is recorded Deal
 * done / No deal.
 */
import { titleOf } from "../vehicle/model";

export type Row = Record<string, any>;
export type Status = "Ready to sell" | "Awaiting valuation" | "Deal done" | "No deal" | "No valuation";
export type Timeframe = "this" | "last" | "3m" | "year" | "all" | "custom";

export const TIMEFRAMES: { key: Timeframe; label: string }[] = [
  { key: "this", label: "This month" }, { key: "last", label: "Last month" }, { key: "3m", label: "Last 3 months" },
  { key: "year", label: "This year" }, { key: "all", label: "All time" }, { key: "custom", label: "Custom" },
];

export const CHIPS = ["All", "Ready to sell", "Awaiting valuation", "Deal done", "No deal", "No valuation"] as const;
export type Chip = (typeof CHIPS)[number];

/** The status tag's colour (prototype `histTable`): green once sold, amber while it's your call, mist while it waits. */
export const TONE: Record<Status, "green" | "amber" | "dim" | "line"> = {
  "Deal done": "green", "Ready to sell": "amber", "Awaiting valuation": "dim", "No deal": "line", "No valuation": "line",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function statusOf(s: Row): Status {
  if (s?.deal?.done === true) return "Deal done";
  if (s?.deal?.done === false) return "No deal";
  return s?.status === "priced" ? "Ready to sell" : s?.status === "declined" ? "No valuation" : "Awaiting valuation";
}

const inChip = (chip: Chip, st: Status) => chip === "All" || st === chip;

/** A month as a number (year * 12 + month), so ranges are simple comparisons. */
export const monthOf = (d: Date) => d.getFullYear() * 12 + d.getMonth();
export const monthLabel = (m: number) => `${MONTHS[m % 12]} ${Math.floor(m / 12)}`;

/** The months a timeframe covers, inclusive (null: all time), and how the summary names it. */
export function range(tf: Timeframe, now: Date, custom: [number, number]): { span: [number, number] | null; label: string } {
  const m = monthOf(now);
  const y = now.getFullYear();
  if (tf === "all") return { span: null, label: "All time" };
  if (tf === "year") return { span: [y * 12, y * 12 + 11], label: String(y) };
  if (tf === "this" || tf === "last") {
    const k = tf === "this" ? m : m - 1;
    return { span: [k, k], label: `${LONG[k % 12]} ${Math.floor(k / 12)}` };
  }
  const [a, b] = tf === "3m" ? [m - 2, m] : [Math.min(...custom), Math.max(...custom)];
  const label = tf === "3m" && Math.floor(a / 12) === Math.floor(b / 12)
    ? `${MONTHS[a % 12]} – ${monthLabel(b)}` : `${monthLabel(a)} – ${monthLabel(b)}`;
  return { span: [a, b], label };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

const inSpan = (iso: unknown, span: [number, number] | null) => {
  if (!span) return true;
  const d = new Date(String(iso ?? ""));
  return !Number.isNaN(d.getTime()) && monthOf(d) >= span[0] && monthOf(d) <= span[1];
};

/** What became of a cover this dealer gave (prototype "Result"). */
export function resultOf(status: string | undefined): string {
  return status === "declined" ? "Declined by the dealer" : status === "accepted" ? "Accepted" : status === "closed" ? "Closed" : "Open";
}

/** Covers this dealer gave in the timeframe (from /api/cover/mine: each car with `my_cover`), newest first. */
export function givenIn(given: Row[], tf: Timeframe, now: Date, custom: [number, number]) {
  const { span } = range(tf, now, custom);
  return given
    .filter((s) => s.my_cover && inSpan(s.my_cover.created_at, span))
    .map((s) => ({ raw: s, amount: s.my_cover.price_zar as number, at: s.my_cover.created_at as string, result: resultOf(s.my_cover.status) }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/**
 * Everything the screen shows for the chosen timeframe, chip and search, newest first. `given` (cover agents only)
 * adds the covers given in the timeframe to the summary.
 */
export function view(rows: Row[], tf: Timeframe, chip: Chip, q: string, now: Date, custom: [number, number], given?: Row[] | null) {
  const { span, label } = range(tf, now, custom);
  const inTime = rows
    .filter((s) => !s.retracted)
    .filter((s) => inSpan(s.created_at, span))
    .map((s) => ({ raw: s, status: statusOf(s) }))
    .sort((a, b) => String(b.raw.created_at).localeCompare(String(a.raw.created_at)));
  const counts = Object.fromEntries(CHIPS.map((c) => [c, inTime.filter((r) => inChip(c, r.status)).length])) as Record<Chip, number>;
  const t = q.trim().toLowerCase();
  const shown = inTime
    .filter((r) => inChip(chip, r.status))
    .filter((r) => !t || [titleOf(r.raw), r.raw.reference, r.raw.vin].join(" ").toLowerCase().includes(t));
  const done = inTime.filter((r) => r.status === "Deal done").length;
  const covers = given ? givenIn(given, tf, now, custom) : null;
  return { shown, counts, covers,
    summary: `${label} · ${plural(counts.All, "vehicle")} submitted · ${plural(done, "deal")} done${covers ? ` · ${plural(covers.length, "cover")} given` : ""}` };
}

/**
 * One CSV cell. Text that a spreadsheet would run as a formula (starting with = + - @, a tab or a CR, also after
 * leading spaces) gets a leading apostrophe; numbers stay numbers. Quotes, commas, CR and LF are quoted.
 */
export const cell = (v: unknown) => {
  let s = v == null ? "" : String(v);
  if (typeof v !== "number" && /^\s*[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The rows on screen as CSV: plain numbers and ISO dates so a spreadsheet reads them. */
export function toCsv(shown: { raw: Row; status: Status }[]) {
  const head = ["Reference", "Vehicle", "VIN", "Mileage (km)", "Submitted", "Valuation (R)", "Top cover (R)", "Status"];
  const lines = shown.map(({ raw: s, status }) => [
    s.reference, titleOf(s), s.vin, s.mileage, String(s.created_at ?? "").slice(0, 10),
    s.status === "priced" ? s.price : "", s.highest_cover_zar ?? "", status,
  ].map(cell).join(","));
  return [head.join(","), ...lines].join("\n");
}
