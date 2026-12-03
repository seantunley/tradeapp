/**
 * History 2a (docs/design/README.md): each car's status, the five filter pills with their counts, and the CSV
 * export. Pure, so it is tested without rendering.
 */
import { formatZAR } from "@/src/utils/format";

export type HistoryRow = {
  id: string; reference?: string; year?: number; make_name?: string; model_name?: string; derivative_name?: string;
  vin?: string; mileage?: number; status: "pending" | "priced" | "declined"; price?: number | null;
  highest_cover_zar?: number | null; created_at: string; front_photo?: string | null; retracted?: boolean;
  deal?: { done?: boolean | null } | null;
};

export type HistoryStatus = "Pending" | "Valued" | "Deal done" | "No deal" | "No valuation" | "Retracted";

export function historyStatus(r: HistoryRow): HistoryStatus {
  if (r.retracted) return "Retracted";
  if (r.deal?.done === true) return "Deal done";
  if (r.deal?.done === false) return "No deal";
  if (r.status === "declined") return "No valuation";
  return r.status === "priced" ? "Valued" : "Pending";
}

export const FILTERS = {
  All: () => true,
  Pending: (s: HistoryStatus) => s === "Pending",
  Valued: (s: HistoryStatus) => s === "Valued",
  Closed: (s: HistoryStatus) => s === "Deal done" || s === "No deal",
  "No valuation": (s: HistoryStatus) => s === "No valuation",
} as const;
export type FilterKey = keyof typeof FILTERS;

/** Each filter pill's label with its count, e.g. "Valued · 12". */
export function filterPills(rows: HistoryRow[]): { key: FilterKey; label: string }[] {
  const st = rows.map(historyStatus);
  return (Object.keys(FILTERS) as FilterKey[]).map((key) => ({ key, label: `${key} · ${st.filter(FILTERS[key]).length}` }));
}

export const applyFilter = (rows: HistoryRow[], key: FilterKey) => rows.filter((r) => FILTERS[key](historyStatus(r)));

export const titleOf = (r: HistoryRow) => [r.year, r.make_name, r.model_name, r.derivative_name].filter(Boolean).join(" ") || "Vehicle";
export const valuationOf = (r: HistoryRow) => (r.status === "priced" && r.price != null ? formatZAR(r.price) : "—");
export const topCoverOf = (r: HistoryRow) => (r.highest_cover_zar ? formatZAR(r.highest_cover_zar) : "—");
export const kmOf = (r: HistoryRow) => (r.mileage != null ? `${r.mileage.toLocaleString("en-ZA")} km` : "");
export const dateOf = (iso: string) => new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });

export function historyCsv(rows: HistoryRow[]): string {
  const head = ["Reference", "Vehicle", "VIN", "Mileage (km)", "Submitted", "Valuation (R)", "Top cover (R)", "Status"];
  const body = rows.map((r) => [
    r.reference ?? "", titleOf(r), r.vin ?? "", r.mileage ?? "", r.created_at.slice(0, 10),
    r.status === "priced" && r.price != null ? r.price : "", r.highest_cover_zar ?? "", historyStatus(r),
  ]);
  return [head, ...body].map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n");
}
