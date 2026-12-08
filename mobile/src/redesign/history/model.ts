/**
 * History (#481, prototype app.js `vHistory`): the timeframes, the status each car shows, the summary line and the
 * CSV, worked out from /api/history. Statuses: Awaiting valuation (a legacy car not
 * yet valued), Ready to sell (valued, no outcome yet), No valuation (declined), and once an outcome is recorded Deal
 * done / No deal.
 */
import { parseTime, sastDay, sastMonth } from "@/src/utils/sast";
import { titleOf } from "../vehicle/model";

export type Row = Record<string, any>;
export type Status = "Ready to sell" | "Awaiting valuation" | "Deal done" | "No deal" | "No valuation";
export type Timeframe = "this" | "last" | "3m" | "year" | "all";

export const TIMEFRAMES: { key: Timeframe; label: string }[] = [
  { key: "this", label: "This month" }, { key: "last", label: "Last month" }, { key: "3m", label: "Last 3 months" },
  { key: "year", label: "This year" }, { key: "all", label: "All time" },
];

export const CHIPS = ["All", "Ready to sell", "Awaiting valuation", "Deal done", "No deal", "No valuation"] as const;
export type Chip = (typeof CHIPS)[number];

/** The status tag's colour (prototype `histTable`): green once sold, amber while it's your call, mist while it waits. */
export const TONE: Record<Status, "green" | "amber" | "dim" | "line"> = {
  "Deal done": "green", "Ready to sell": "amber", "Awaiting valuation": "dim", "No deal": "line", "No valuation": "line",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function statusOf(s: Row): Status {
  if (s?.deal?.done === true) return "Deal done";
  if (s?.deal?.done === false) return "No deal";
  return s?.status === "priced" ? "Ready to sell" : s?.status === "declined" ? "No valuation" : "Awaiting valuation";
}

const inChip = (chip: Chip, st: Status) => chip === "All" || st === chip;

/** A month as a number (year * 12 + month), so ranges are simple comparisons. */
export const monthOf = (d: Date) => sastMonth(d); // SAST months (#671)
export const monthLabel = (m: number) => `${MONTHS[m % 12]} ${Math.floor(m / 12)}`;

/** The months a timeframe covers, inclusive (null: all time), and how the summary names it: as its chip does. */
export function range(tf: Timeframe, now: Date): { span: [number, number] | null; label: string } {
  const m = monthOf(now);
  const y = Math.floor(sastMonth(now) / 12);
  const label = TIMEFRAMES.find((t) => t.key === tf)?.label ?? "";
  if (tf === "all") return { span: null, label };
  if (tf === "year") return { span: [y * 12, y * 12 + 11], label };
  if (tf === "this" || tf === "last") {
    const k = tf === "this" ? m : m - 1;
    return { span: [k, k], label };
  }
  return { span: [m - 2, m], label };
}

export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Is a date inside the timeframe's months (null: all time)? */
export const inSpan = (iso: unknown, span: [number, number] | null) => {
  if (!span) return true;
  const d = parseTime(iso);
  return !!d && monthOf(d) >= span[0] && monthOf(d) <= span[1];
};

/** Everything the screen shows for the chosen timeframe, chip and search, newest first. */
export function view(rows: Row[], tf: Timeframe, chip: Chip, q: string, now: Date) {
  const { span, label } = range(tf, now);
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
  return { shown, counts, summary: `${label} · ${plural(counts.All, "vehicle")} submitted · ${plural(done, "deal")} done` };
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
    s.reference, titleOf(s), s.vin, s.mileage, sastDay(s.created_at), // the SAST date (#671)
    s.status === "priced" ? s.price : "", s.highest_cover_zar ?? "", status,
  ].map(cell).join(","));
  return [head.join(","), ...lines].join("\n");
}
