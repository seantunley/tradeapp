/** VIN reports: the checks before an order is sent, the key for one press of Order, and what an order's state means. */
import { withoutSource } from "@/src/utils/dataSources";
import { isVin, typedVin, VIN_RULE } from "@/src/utils/vin";

export const CARTRUST = "kredo_cartrust";

export type Order = { id: string; make?: string; vin?: string; report_type?: string; report_label?: string; status?: string; ordered_at?: string; error?: string | null };
export type Report = { id: string; label: string; blurb: string };

type Form = { vin: string; make: string; pick: string | null; plate: string; km: string; reports: Report[] };

/** What the order form is missing as [title, message], or null when it can be sent. The report must be one the
 * chosen make offers now (the list loaded for that make). */
export function missing(f: Form) {
  if (!typedVin(f.vin)) return ["VIN required", "Enter or scan the VIN before ordering a report."];
  if (!isVin(f.vin)) return ["Check the VIN", VIN_RULE]; // #456
  if (!f.make) return ["Make required", "Choose the vehicle's make."];
  if (!f.pick || !f.reports.some((r) => r.id === f.pick)) return ["Report required", "Choose a report."];
  if (f.pick === CARTRUST && f.plate.replace(/\s+/g, "").length < 4) return ["Registration required", "Enter the licence plate: the ownership report needs it to find the NaTIS record."];
  if (f.pick === CARTRUST && !(Number(f.km.replace(/\D/g, "")) > 0)) return ["Mileage required", "Enter the current odometer reading in km."];
  return null;
}

/** A failure that may still have placed the order (timeout, network, 408, 5xx): its outcome must be looked up. */
export const ambiguous = (e: any) => {
  const status = e?.status;
  return typeof status !== "number" || status === 408 || status >= 500;
};

/** A refused order (a 4xx: no records, not covered, details rejected) as the dealer reads it: the server's own
 * words, which say why and that nothing was charged and never name a supplier (#509); a plain fallback otherwise. */
export function refusal(e: any): [string, string] {
  const raw = String(e?.message || "");
  return e?.status === 404
    ? ["No report available", withoutSource(raw, "No records were found for this VIN. Nothing was charged.")]
    : ["Report couldn't be ordered", withoutSource(raw, "The order was refused. Nothing was charged.")];
}

/** The key for one press of Order (the server's request_id: letters, digits and dashes). A retry of that press
 * sends the same key, so the server returns the order already made instead of ordering again (#244). */
export const newRequestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** What the form shows for an order the server has: done (ready or processing), or the provider's failure. */
export function outcomeOf(o: Order): { done: "ready" | "pending" } | { failed: string } {
  if (o.status === "failed" || o.status === "expired") return { failed: `The order failed: ${withoutSource(o.error, "the provider returned no report.")}` };
  return { done: o.status === "completed" ? "ready" : "pending" };
}

/** The field a missing() title is about, so its message shows under that field (the VIN hint only on a problem). */
export const GAP_FIELD: Record<string, "vin" | "make" | "report" | "plate" | "km"> = {
  "VIN required": "vin", "Check the VIN": "vin", "Make required": "make", "Report required": "report",
  "Registration required": "plate", "Mileage required": "km",
};

/** An order's status as the list shows it: the tag's words and tone. */
export function statusOf(o: Order): { label: string; tone: "green" | "dim" | "red" } {
  if (o.status === "completed") return { label: "Ready", tone: "green" };
  if (o.status === "failed") return { label: "Failed", tone: "red" };
  if (o.status === "expired") return { label: "Expired", tone: "red" };
  return { label: "Processing", tone: "dim" };
}

/** The orders a search matches: car (make), VIN or report, any case; an empty search keeps them all. */
export function matching(orders: Order[], q: string) {
  const s = q.trim().toLowerCase();
  if (!s) return orders;
  return orders.filter((o) => `${o.make ?? ""} ${o.vin ?? ""} ${o.report_label || o.report_type || ""}`.toLowerCase().includes(s));
}
