import type { Glyph } from "../wall/Icon";

type Counts = Record<string, number>;
type Job = { health: "healthy" | "failed" | "unknown" | "disabled"; last: string | null; next: string | null; running: boolean };
export type Cycle = { month: string; gross: number; collected: number; count: number };
export type Invoice = {
  number: string; payer: string; issued: string; due: string | null; selected: boolean;
  net: number; vat: number; total: number; paid: number; balance: number; trigger: boolean;
  state: "partial" | "paid" | "unpaid"; age: string; hold_on: string | null; pdf: string;
  settlement_refused?: boolean; check_incomplete?: boolean; settlement_pending?: boolean; check_pending?: boolean;
  credit?: boolean; // a credit bundle's invoice: never chased, never a reason for a hold
  lines: [string, number, number][];
};
export type Conflict = "missing_group" | "duplicate_payer" | "missing_held_group";
export type Payer = { conflicts?: Conflict[]; id: string; name: string; sites: string[]; held: boolean; since: string | null;
  risk: number; balance: number; fee?: number; custom?: boolean; synced?: boolean };
export type Receipt = { day: string; number: string; amount: number; payer: string };
export type Register = { people: Payer[]; invoices: Invoice[]; receipts: Receipt[] };
export type Reading = {
  enabled: true; anomalies: number; today: string; cycle: string; invoices: Counts; history: Cycle[]; plans: Counts;
  debt: { total: number; payers: number; open: number; held: number; sites: number; held_due: number;
    at_risk: number; risk_due: number; next_check: string | null; buckets: Record<string, { count: number; amount: number }> };
  daily: Counts; payments: Counts; mix: { code: string; units: number; amount: number }[];
  unallocated: number; marks: Counts; pdf: Counts; checks: Counts;
  /** `credits`: paid with prepaid credits, so never sent to Lago and not in `total`. */
  charges: { code: string; total: number; sent: number; rejected: number; pending: number; credits?: number }[];
  backlog: { pending: number; rejected: number; oldest: string | null; oldest_rejected?: string | null; exhausted: number; late: number; carried: number; late_failed: number };
  hooks: { available: boolean; received: number; latest: string | null; created: number; changes: number };
  mail: Counts;
  // The previous cycle as it stood on the same day. Only sent for the running month.
  base?: { day: string; gross: number; collected: number | null };
  jobs: { sync: Job; checks: Job; circuit_open: boolean; webhook_ready: boolean; seller_ready: boolean };
  register?: Register;
};
export type Snapshot = Reading | { enabled: false; today: string };
export type Select = (key: string) => void;
export type Tone = "mint" | "sky" | "gold" | "rose" | "aqua" | "violet" | "dim" | "text";
export const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
export const monthLabel = (value: string) => months[Number(value.slice(5, 7)) - 1] + " " + value.slice(0, 4);
export const dateLabel = (value?: string | null) => value ? Number(value.slice(8, 10)) + " " + monthLabel(value) : "Unknown";
export const fromSast = (date: string, ago: number) => {
  const first = new Date(date.slice(0, 7) + "-01T00:00:00Z");
  first.setUTCMonth(first.getUTCMonth() - ago);
  return first.toISOString().slice(0, 7);
};
export function stamp(value?: string | null) {
  if (!value) return "No reading";
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return "Unknown";
  const iso = new Date(parsed + 7200000).toISOString();
  return dateLabel(iso) + " · " + iso.slice(11, 16);
}
export const count = (n = 0) => n.toLocaleString("en-US").replace(/,/g, " ");
export const rand = (n = 0, exact = false) => {
  const abs = Math.abs(n);
  const places = exact && abs % 100 ? "." + String(abs % 100).padStart(2, "0") : "";
  const short = !exact && abs >= 100000000 ? (abs / 100000000).toFixed(2) + "m" : count((exact ? Math.floor : Math.round)(abs / 100));
  return (n < 0 ? "−" : "") + "R " + short + places;
};
export const exact = (n = 0) => rand(n, true);
export const share = (n = 0, total = 0) => total > 0 ? (100 * n / total).toFixed(1) + "%" : "—";
export const labels: Record<string, string> = {
  subscription: "Subscriptions", trust_report: "Trust Report", ownership_report: "Ownership history",
  vin_report: "VIN reports", accident_report: "Accident & claims", service_report: "Service history",
  finance_history: "Finance history", tyres_recall: "Tyres & recalls", other: "Other fees",
};
/** The invoice breakdown's rows: the six items that brought in most, in the usual order where they are equal. */
export const topItems = (d: Reading) => {
  const billed = (code: string) => d.mix.find(m => m.code === code)?.amount ?? 0;
  return Object.keys(labels).filter(code => code !== "other").sort((a, b) => billed(b) - billed(a)).slice(0, 6);
};
export const bands: [string, string, Tone][] = [
  ["current", "Not past due", "mint"], ["week", "1–7 days", "sky"], ["month", "8–30 days", "aqua"],
  ["two_months", "31–60 days", "gold"], ["older", "61+ days", "rose"], ["unknown", "Due unknown", "dim"],
];
const reasons: Record<Conflict, string> = {
  duplicate_payer: "Overlapping billing clients. Duplicate fee excluded.",
  missing_group: "Billing group missing. Fee excluded.",
  missing_held_group: "Held group missing. Dealership count unknown.",
};
export const conflictText = (payer: Payer) => payer.conflicts?.map(code => reasons[code]).join(" ") || "";
export const stateName = { paid: "Paid", partial: "Part paid", unpaid: "Unpaid" };
export const isReport = (key: string) => key !== "subscription" && key !== "other";
export const units = (d: Reading) => d.mix.filter(r => isReport(r.code)).reduce((n, r) => n + r.units, 0);
export const usage = (d: Reading, key: "total" | "sent" | "pending" | "rejected" | "credits") =>
  d.charges.reduce((n, r) => n + (r[key] ?? 0), 0);
export const pendingMarks = (d: Reading) => (d.marks.pending || 0) + (d.marks.sending || 0);
/** Change against the previous cycle. A running month is compared with the same day last month, never with all of it. */
export function change(d: Reading, key: "gross" | "collected"): { by: number; label: string } | null {
  const before = d.base ? d.base[key] : d.history[4][key];
  if (!before) return null;
  return { by: (d.history[5][key] - before) / before,
    label: d.base ? Number(d.base.day.slice(8)) + " " + monthLabel(d.base.day).slice(0, 3) : monthLabel(d.history[4].month).slice(0, 3) };
}
export const outstanding = (d: Reading) => d.debt.total - d.debt.buckets.current.amount - d.debt.buckets.unknown.amount;
export type AlertRow = [string, Tone, Glyph, string, string, string];
export function exceptions(d: Reading) {
  const alerts: AlertRow[] = [];
  const { jobs: j, debt: a, backlog: b, pdf, marks, checks } = d;
  if (d.anomalies) alerts.push(["conflicts", "rose", "CircleAlert", "Billing client conflict",
    "Review affected payers", count(d.anomalies)]);
  if (j.sync.health === "failed" || j.circuit_open)
    alerts.push(["sync", "rose", "CloudOff", "Lago sync failed", "Review the last completed pass", count(b.pending) + " waiting"]);
  if (j.checks.health === "failed")
    alerts.push(["schedule", "rose", "Clock3", "Billing checks failed", "Review the daily worker", "Inspect"]);
  if (a.held) alerts.push(["held", "rose", "LockKeyhole", count(a.held) + " on hold", count(a.sites) + (d.anomalies ? " known sites affected" : a.sites === 1 ? " dealership affected" : " dealerships affected"), rand(a.held_due)]);
  if (a.at_risk) alerts.push(["risk", "gold", "BellRing", count(a.at_risk) + " at risk", "Hold date · " + dateLabel(a.next_check), rand(a.risk_due)]);
  if (b.rejected) alerts.push(["rejected", "gold", "TriangleAlert", "Charges refused", "All months · " + count(b.exhausted) + " out of retries", count(b.rejected)]);
  if (b.late_failed || b.late)
    alerts.push(["recon", "gold", "RefreshCw", "Carry-over issues", count(b.late_failed) + " refused", count(b.late) + " pending"]);
  if (pdf.blocked || !j.seller_ready)
    alerts.push(["pdf", "gold", "FileText", "Invoice PDFs", !j.seller_ready ? "Seller details missing" : "Generation blocked", count(pdf.blocked)]);
  if (!j.webhook_ready) alerts.push(["hooks", "gold", "Webhook", "Webhook setup", "Delivery settings incomplete", "Inspect"]);
  else if (!d.hooks.available) alerts.push(["hooks", "gold", "Webhook", "Webhook history unavailable", "No delivery register", "Inspect"]);
  if (marks.refused) alerts.push(["marks", "rose", "CircleAlert", "Settlement refused", "Review paid invoices", count(marks.refused)]);
  if (d.mail.failed) alerts.push(["mail", "gold", "Mail", "Email failures", "Last 30 days · Review the outbox", count(d.mail.failed)]);
  if (checks.incomplete || d.unallocated)
    alerts.push(["mix", "gold", "FileSearch", checks.incomplete ? "Incomplete invoice checks" : "Invoice line difference",
      monthLabel(d.cycle) + " · Check the item breakdown", checks.incomplete ? count(checks.incomplete) : rand(d.unallocated)]);
  if (a.buckets.unknown.count) alerts.push(["outstanding", "gold", "Clock3", "Missing due date", "Review open balances", count(a.buckets.unknown.count)]);
  return alerts;
}

export const lineDifference = (r: Invoice) => r.net - r.lines.reduce((sum, line) => sum + line[2], 0);
export function filterInvoices(rows: Invoice[], key: string) {
  if (key === "settling") return rows.filter(r => r.selected && r.settlement_pending);
  if (key === "checking") return rows.filter(r => r.selected && r.check_pending);
  if (key === "difference") return rows.filter(r => r.selected && lineDifference(r) !== 0);
  if (key === "refused") return rows.filter(r => r.selected && r.settlement_refused);
  if (key === "incomplete") return rows.filter(r => r.selected && r.check_incomplete);
  if (key === "blocked" || key === "waiting") return rows.filter(r => r.selected && r.pdf === key);
  if (key === "open") return rows.filter(r => r.balance > 0);
  if (key.startsWith("age/")) return rows.filter(r => r.balance > 0 && r.age === key.slice(4));
  if (key.startsWith("item/")) return rows.filter(r => r.selected && r.lines.some(l => l[0] === key.slice(5)));
  return rows.filter(r => r.selected && (key === "all" || r.state === key));
}

// Treat every text field as untrusted, including invoice numbers supplied by a provider.
export function csv(rows: (string | number)[][]) {
  return "\ufeff" + rows.map(row => row.map(value => {
    const text = Array.from(String(value), char => char.charCodeAt(0) < 32 ? " " : char).join("");
    const prefix = typeof value === "string" && /^[\s\uFEFF]*[=+@\-]/.test(text) ? "'" : "";
    return '"' + prefix + text.replace(/"/g, '""') + '"';
  }).join(",")).join("\r\n");
}
