/**
 * The admin Submissions queue (#1126): its tabs, and what each row says, from the states the server works out
 * (routes/admin_submissions.queue_state). TradeAPP does not price cars (#331), so nothing here waits for a price.
 * Pure, so the wording is tested without rendering anything.
 */
import { QUEUE_WINDOW } from "../submissions/queueCounts";
import { carName } from "@/src/utils/carName";
import { dayMonth } from "@/src/redesign/format";
import { latestNoPrice } from "@/src/features/vehicle/tuAnswer";
import type { AttentionReasons, QueueCounts, QueueState, Submission } from "./types";

export const QUEUE_TABS: { value: QueueState; label: string }[] = [
  { value: "live", label: "Open for covers" },
  { value: "no_outcome", label: "No outcome yet" },
  { value: "done", label: "Deal done" },
  { value: "nodeal", label: "No deal" },
  { value: "archived", label: "Archived" },
  { value: "attention", label: "Needs attention" },
];

export const EMPTY_COUNTS: QueueCounts = { live: 0, no_outcome: 0, done: 0, nodeal: 0, archived: 0, attention: 0 };

export const QUEUE_EMPTY: Record<QueueState, string> = {
  live: "No cars are open for covers.",
  no_outcome: "Every car closed for covers has an outcome.",
  done: "No deals recorded yet.",
  nodeal: "No cars recorded as no deal.",
  archived: "The archive is empty. Cars move here 30 days after they are loaded, or later if their days open for covers run longer.",
  attention: "Nothing needs attention.",
};

/** The server's counts, with any it did not send as zero. */
export function readCounts(raw: unknown): QueueCounts {
  const r = (raw ?? {}) as Partial<Record<QueueState, unknown>>;
  const out = { ...EMPTY_COUNTS };
  for (const k of Object.keys(out) as QueueState[]) out[k] = typeof r[k] === "number" ? (r[k] as number) : 0;
  return out;
}

/** The server's reasons, or null when it sent none or not both (never read as zero). */
export function readReasons(raw: unknown): AttentionReasons | null {
  const r = (raw ?? {}) as Partial<Record<keyof AttentionReasons, unknown>>;
  return typeof r.no_value === "number" && typeof r.check === "number" ? { no_value: r.no_value, check: r.check } : null;
}

/** Whether a row belongs on a tab: "attention" overlaps the others. */
export const inQueue = (s: Submission, tab: QueueState) => (tab === "attention" ? s.attention === true : s.state === tab);

/** Search over reference, VIN, registration, car and dealer. */
export function matchesSearch(s: Submission, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [s.reference, s.vin, s.license_number, s.year, s.make_name, s.model_name, s.derivative_name,
    s.submitter_name, s.dealer_name, s.dealership_name, s.company_name].filter(Boolean).join(" ").toLowerCase();
  return hay.includes(q) || (!!s.license_number && s.license_number.replace(/[\s-]/g, "").toLowerCase().includes(q.replace(/[\s-]/g, "")));
}

export type Tone = "neutral" | "ok" | "warn" | "danger" | "info";

const BUYER: Record<string, string> = { cover: "cover", outside: "sold elsewhere", stock: "stock" };

/** The Outcome column: the recorded outcome, or where the car stands without one. */
export function outcomeBadge(s: Submission): { label: string; tone: Tone } {
  const o = s.outcome ?? {};
  if (o.done === true) return { label: "Deal done" + (o.buyer_kind && BUYER[o.buyer_kind] ? " · " + BUYER[o.buyer_kind] : ""), tone: "ok" };
  if (o.done === false) {
    const reason = (o.no_deal_reason ?? "").trim();
    return { label: "No deal" + (reason ? " · " + (reason.length > 28 ? reason.slice(0, 27) + "…" : reason) : ""), tone: "danger" };
  }
  if (s.state === "live") return { label: "In progress", tone: "neutral" };
  if (s.state === "archived") return { label: "No outcome recorded", tone: "neutral" };
  return { label: "Waiting for outcome", tone: "warn" };
}

/** The Live feed column: "Until 29 Dec" while the car takes covers, otherwise out of the feed. */
export function feedCell(s: Submission): { live: true; label: string } | { live: false; label: string } {
  if (s.state === "live") {
    const until = dayMonth(s.feed_until);
    return { live: true, label: until && until !== "—" ? "Until " + until : "Open for covers" };
  }
  return { live: false, label: "Covers closed" };
}

/** The Covers · highest column: how many covers, and the highest standing one. */
export function coversCell(s: Submission, money: (n: number) => string): string {
  const n = s.cover_count ?? 0;
  const top = s.top_cover_zar ?? s.highest_cover_zar;
  return n && top != null ? `${n} · ${money(top)}` : String(n);
}

/** The TransUnion trade value that stands now, from the server (#1126 review): a newer answer without a price
 *  supersedes the stored figure. A server from before the field still sends the latest answer and the valuation's time
 *  (its state fields), so the app's own rule (tuAnswer.latestNoPrice) is applied to them before the stored figure. */
export function currentTrade(s: Submission): number | null {
  if (s.tu_trade_current !== undefined) return s.tu_trade_current ?? null;
  return latestNoPrice(s) ? null : s.tu_values_trade ?? null;
}

/** An empty tab or search, said only of the cars the server counted when older ones were left out (#1126 review). */
export function emptyText(tab: QueueState, search: string, truncated: boolean): string {
  if (search) return `No submissions match “${search}”` + (truncated ? ` among ${QUEUE_WINDOW}; older cars are not searched.` : ".");
  return QUEUE_EMPTY[tab] + (truncated ? ` This covers ${QUEUE_WINDOW} only; older cars are not checked here.` : "");
}

/** The counts cover the newest 4,000 cars; `counts_truncated` says older ones were left out. */
export { QUEUE_WINDOW };

export const rowCar =(s: Submission) => carName(s.year, s.make_name, s.model_name) || "Vehicle details missing";
export const rowDealership = (s: Submission) => s.dealership_name || s.company_name || null;
export const rowPerson = (s: Submission) => s.submitter_name || s.submitted_by_name || s.dealer_name || null;

/** The Overview's rows: what needs the admin, each opening its queue tab. Empty rows are left out. */
export type AttentionTask = { key: "no_value" | "check" | "no_outcome" | "attention"; count: number; title: string; detail: string; tab: QueueState };

/** `reasons` null: the server sent no reasons (an older server during a deploy), so the cars that need attention are
 *  one row, never left out. */
export function attentionTasks(reasons: AttentionReasons | null, counts: QueueCounts): AttentionTask[] {
  if (!reasons) {
    return [
      { key: "attention" as const, count: counts.attention, tab: "attention" as QueueState, title: counts.attention === 1 ? "Car that needs attention" : "Cars that need attention",
        detail: "No current TransUnion value, or marked “Check valuation”, with no outcome yet." },
      { key: "no_outcome" as const, count: counts.no_outcome, tab: "no_outcome" as QueueState, title: "Covers closed without an outcome",
        detail: "Their days open for covers ended; the dealer has not recorded deal done or no deal." },
    ].filter((t) => t.count > 0);
  }
  const all: AttentionTask[] = [
    { key: "no_value", count: reasons.no_value, tab: "attention", title: reasons.no_value === 1 ? "Car without a TransUnion value" : "Cars without a TransUnion value",
      detail: "TransUnion has no current trade value for the car. Look it up again by VIN or M&M code on the car page." },
    { key: "check", count: reasons.check, tab: "attention", title: reasons.check === 1 ? "Valuation to check" : "Valuations to check",
      detail: "Marked “Check valuation” for the dealer, no outcome yet." },
    { key: "no_outcome", count: counts.no_outcome, tab: "no_outcome", title: "Covers closed without an outcome",
      detail: "Their days open for covers ended; the dealer has not recorded deal done or no deal." },
  ];
  return all.filter((t) => t.count > 0);
}
