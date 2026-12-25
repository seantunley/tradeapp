/**
 * History (#481, prototype app.js `vHistory`): the timeframes, the status each car shows, the summary line and the
 * CSV, worked out from /api/history.
 */
import { parseTime, sastDay, sastMonth } from "@/src/utils/sast";
import { CHECK_SUBMISSION, needsSubmissionCheck, submissionStatusOf, SUBMISSION_STATUS } from "../carStatus";
import { titleOf } from "../vehicle/model";

export type Row = Record<string, any>;
export type Timeframe = "this" | "last" | "3m" | "year" | "all";

export const TIMEFRAMES: { key: Timeframe; label: string }[] = [
  { key: "this", label: "This month" }, { key: "last", label: "Last month" }, { key: "3m", label: "Last 3 months" },
  { key: "year", label: "This year" }, { key: "all", label: "All time" },
];

/** A car archived without a deal or a no deal recorded. The cars still in progress are in My Valuations (#1536). */
export const NO_OUTCOME = "No outcome";
export const CHIPS = ["All", SUBMISSION_STATUS.done.label, SUBMISSION_STATUS.nodeal.label, NO_OUTCOME] as const;
export type Status = Exclude<(typeof CHIPS)[number], "All">;
export type Chip = (typeof CHIPS)[number] | typeof CHECK_SUBMISSION;
export const OUTCOME = { All: "all", [NO_OUTCOME]: "progress", "Deal done": "done", "No deal": "nodeal",
  [CHECK_SUBMISSION]: "check" } as const satisfies Record<Chip, string>;
export type HistoryFacets = Record<(typeof OUTCOME)[Chip], number>;

export const TONE = { [NO_OUTCOME]: "dim", [SUBMISSION_STATUS.done.label]: SUBMISSION_STATUS.done.tone,
  [SUBMISSION_STATUS.nodeal.label]: SUBMISSION_STATUS.nodeal.tone } as const satisfies Record<Status, string>;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function statusOf(s: Row): Status {
  const status = submissionStatusOf(s);
  return status === "progress" ? NO_OUTCOME : SUBMISSION_STATUS[status].label;
}

/** When the outcome was recorded, by the server's rule (core/vehicle_page `_ENDED`). Null for a car without one: it
 *  is placed by the date it was loaded. */
export const closedAt = (s: Row): string | null =>
  (s.deal?.done === true ? s.deal.sold_at || s.deal.purchased_at || s.deal.updated_at : s.deal?.done === false ? s.deal.updated_at : null) || null;
const endedAt = (s: Row) => closedAt(s) ?? s.created_at;

const inChip = (chip: Chip, st: Status) => chip === "All" || st === chip;

/** A month as a number (year * 12 + month), so ranges are simple comparisons. */
export const monthOf = (d: Date) => sastMonth(d); // SAST months (#671)
export const monthLabel = (m: number) => `${MONTHS[m % 12]} ${Math.floor(m / 12)}`;

/** The months a timeframe covers, inclusive (null: all time), and how the summary names it: as its chip does. */
export function range(tf: Timeframe, now: Date): { span: [number, number] | null; label: string } {
  const m = monthOf(now);
  const y = Math.floor(m / 12);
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
  if (!d) return false;
  const month = monthOf(d);
  return month >= span[0] && month <= span[1];
};

/** Date parsing, sorting and counts belong to the loaded timeframe, not each search keystroke. */
const searchText = (raw: Row) => [titleOf(raw), raw.reference, raw.vin].join(" ").toLowerCase();

export function historyPeriod(rows: Row[], tf: Timeframe, now: Date, facets?: HistoryFacets, searching = false) {
  const { span, label } = range(tf, now);
  const inTime = rows
    .filter((s) => !s.retracted && inSpan(endedAt(s), span))
    .map((s) => ({ raw: s, status: statusOf(s), needsCheck: needsSubmissionCheck(s) }))
    .sort((a, b) => String(endedAt(b.raw)).localeCompare(String(endedAt(a.raw))));
  const counts = facets ? Object.fromEntries(Object.entries(OUTCOME).map(([label, key]) => [label, facets[key]])) as Record<Chip, number> : {
    ...Object.fromEntries(CHIPS.map(chip => [chip, inTime.filter(row => inChip(chip, row.status)).length])),
    [CHECK_SUBMISSION]: inTime.filter(row => row.needsCheck).length,
  } as Record<Chip, number>;
  const done = counts[SUBMISSION_STATUS.done.label];
  // Build the title once per loaded row while the search box has text. The index
  // belongs only to this scoped period and is discarded when the user clears it.
  const index = searching ? new Map(inTime.map(r => [r.raw, searchText(r.raw)] as const)) : null;
  return { inTime, counts, index, summary: `${label} · ${plural(counts.All, "vehicle")} closed · ${plural(done, "deal")} done` };
}

export function filterHistory({ inTime, counts, index, summary }: ReturnType<typeof historyPeriod>, chip: Chip, q: string) {
  const t = q.trim().toLowerCase();
  const shown = inTime.filter(r => (chip === CHECK_SUBMISSION ? r.needsCheck : inChip(chip, r.status))
    && (!t || (index?.get(r.raw) ?? searchText(r.raw)).includes(t)));
  return { shown, counts, summary };
}

export function view(rows: Row[], tf: Timeframe, chip: Chip, q: string, now: Date, facets?: HistoryFacets) {
  return filterHistory(historyPeriod(rows, tf, now, facets), chip, q);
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
  const head = ["Reference", "Vehicle", "VIN", "Mileage (km)", "Submitted", "Closed", "Valuation (R)", "Highest cover (R)", "Status"];
  const lines = shown.map(({ raw: s, status }) => [
    s.reference, titleOf(s), s.vin, s.mileage, sastDay(s.created_at), closedAt(s) ? sastDay(closedAt(s)) : "", // the SAST date (#671)
    s.status === "priced" ? s.price : "", s.highest_cover_zar ?? "", status,
  ].map(cell).join(","));
  return [head.join(","), ...lines].join("\n");
}
