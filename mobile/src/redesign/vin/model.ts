/** VIN reports: the checks before an order is sent, and what to make of an order whose answer was lost. */
export const CARTRUST = "kredo_cartrust";

export type Order = { id: string; make?: string; vin?: string; report_type?: string; report_label?: string; status?: string; ordered_at?: string; error?: string | null };
export type Report = { id: string; label: string; blurb: string };

type Form = { vin: string; make: string; pick: string | null; plate: string; km: string; reports: Report[] };

/** What the order form is missing as [title, message], or null when it can be sent. The report must be one the
 * chosen make offers now (the list loaded for that make). */
export function missing(f: Form) {
  if (f.vin.trim().length < 6) return ["VIN required", "Enter or scan a valid VIN before ordering a report."];
  if (!f.make) return ["Make required", "Choose the vehicle's make."];
  if (!f.pick || !f.reports.some((r) => r.id === f.pick)) return ["Report required", "Choose a report."];
  if (f.pick === CARTRUST && f.plate.replace(/\s+/g, "").length < 4) return ["Registration required", "Enter the licence plate: the ownership report needs it to find the NaTIS record."];
  if (f.pick === CARTRUST && !(Number(f.km.replace(/\D/g, "")) > 0)) return ["Mileage required", "Enter the current odometer reading in km."];
  return null;
}

/** A failure that may still have placed the order (timeout, network, 5xx): the list must be checked before a retry. */
export const ambiguous = (e: any) => {
  const status = e?.status;
  return typeof status !== "number" || status === 408 || status >= 500;
};

/** After an ambiguous failure: the order that appeared in the reloaded list for this VIN and report, if any. */
export function reconciled(before: Order[], after: Order[], vin: string, type: string): Order | null {
  const known = new Set(before.map((o) => o.id));
  return after.find((o) => !known.has(o.id) && (o.vin || "").toUpperCase() === vin.toUpperCase() && o.report_type === type) ?? null;
}
