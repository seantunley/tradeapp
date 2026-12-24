/** VIN reports: the checks before an order is sent, the key for one press of Order, and what an order's state means. */
import { ownershipMessage, type OwnershipSchedule } from "@/src/utils/ownershipSchedule";
import { SOURCE_NAMES, withoutSource } from "@/src/utils/dataSources";
import { isVin, typedVin, VIN_RULE } from "@/src/utils/vin";
import { dayMonthYear, km } from "../format";

export const CARTRUST = "kredo_cartrust";

export type Order = OwnershipSchedule & { id: string; make?: string; vin?: string; report_type?: string; report_label?: string; status?: string; ordered_at?: string; error?: string | null };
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

const same = (a: string, b: string) => !!a && a.toUpperCase().replace(/[^A-Z0-9]/g, "") === b.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The order form after a disc scan, by the TransUnion lookup's rule (home afterScan): one disc is one car. What the
 * form held stays only for the same car (its VIN, or its plate when either VIN is missing) or when no VIN or plate was
 * entered yet; another car's plate, mileage or make never goes out with this VIN. */
export function afterDisc<F extends { vin: string; plate: string; km: string; make: string }>(form: F, disc: { vin: string; plate: string; make: string }) {
  const { vin, plate } = disc;
  const sameCar = vin && form.vin ? same(vin, form.vin) : same(plate, form.plate) || (!form.vin && !form.plate);
  const kept = sameCar ? form : { vin: "", plate: "", km: "", make: "" };
  return { vin: vin || kept.vin, plate: plate || kept.plate, km: kept.km, make: kept.make || disc.make, sameCar };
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
  if (o.ownership_stage === "scheduled") return { label: "Scheduled", tone: "dim" };
  return { label: "Processing", tone: "dim" };
}

/** One block of a report's lines in the report sheet (`.rows`): an optional heading, then label and value pairs. */
export type Lines = { title?: string; rows: [string, string][] };

const plain = (v: unknown) => (typeof v === "string" || typeof v === "number") && String(v).trim() !== "";
const words = (k: string) => k.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** A finished report's lines as the report sheet shows them (prototype `reportSheet`), and notes said under them.
 * Only approved fields per report type are shown, never a whole record or an unknown key; the server's dealer view
 * allowlists the same (core.cover_view vin_order_view: ID numbers, contacts and links hidden, #466), and a line naming
 * a data source is dropped as well. Every detail is in the PDF. */
export function reportLines(o: { report_type?: string; result_data?: any }): { blocks: Lines[]; notes: string[] } {
  const r = linesOf(o);
  const named = (t?: string) => !!t && SOURCE_NAMES.test(t);
  return { notes: r.notes, blocks: r.blocks.map((b) => ({ title: named(b.title) ? "Details" : b.title, rows: b.rows.filter(([k, v]) => !named(`${k} ${v}`)) })) };
}

function linesOf(o: OwnershipSchedule & { report_type?: string; result_data?: any }): { blocks: Lines[]; notes: string[] } {
  const d = o.result_data;
  if (!d || typeof d !== "object") return { blocks: [], notes: ["No details came back for this report."] };
  if (o.report_type === "vin_history") {
    const claims: any[] = Array.isArray(d.claims) ? d.claims : [];
    const rows: [string, string][] = [["Claims on file", String(claims.length)]];
    for (const c of claims.slice(0, 10)) {
      const what = [Array.isArray(c?.damage_locations) ? c.damage_locations.filter(plain).map((x: string) => words(String(x))).join(", ") : "",
        Number(c?.mileage_at_claim) > 0 ? km(Number(c.mileage_at_claim)).replace(/ /g, " ") : ""].filter(Boolean).join(" · "); // a mileage never splits
      rows.push([c?.accident_date || c?.creation_date ? `Claim · ${dayMonthYear(c.accident_date || c.creation_date)}` : "Claim · undated", what || "Recorded"]);
    }
    return { blocks: [{ rows }], notes: claims.length > 10 ? [`The PDF lists all ${claims.length} claims.`] : [] };
  }
  if (o.report_type === CARTRUST) {
    const sum = d.ownership_summary || {};
    const NOTE: Record<string, string> = {
      pending: "NaTIS owners query pending.", no_record: "No ownership record returned.",
      not_included: "Ownership history not included in this report.", unknown: "Ownership details aren’t available to display.",
    };
    const populated = d.ownership_status === "populated";
    const note = populated ? [] : [ownershipMessage(o.ownership_stage ? o : d) ?? NOTE[d.ownership_status] ?? NOTE.unknown];
    // Not populated: only title holders are listed (#1087), with the status note; never owners, a count or a date.
    const timeline: unknown[] = (Array.isArray(sum.timeline) ? sum.timeline : [])
      .filter((e: any) => populated || e?.role === "title_holder");
    if (!populated && !timeline.length) return { blocks: [], notes: note };
    const rows: [string, string][] = [];
    if (populated && Number(sum.count) > 0) rows.push(["Owners on record", `${sum.complete === false ? "At least " : ""}${sum.count}`]);
    if (populated && sum.last_change) rows.push(["Last change of ownership", dayMonthYear(sum.last_change)]);
    const owners = timeline.flatMap<[string, string]>(entry => {
      if (!entry || typeof entry !== "object") return [];
      const e = entry as Record<string, unknown>;
      const date = typeof e.date_iso === "string" ? dayMonthYear(e.date_iso) : null;
      const value = [plain(e.name) ? e.name : null, date].filter(Boolean).join(" · ");
      if (!value) return [];
      const role = e.role === "title_holder" ? "title holder" : "owner"; // title holders are listed too (#1087)
      const label = e.kind === "current" ? `Current ${role}` : e.kind === "previous" ? `Previous ${role}` : role === "owner" ? "Owner" : "Title holder";
      return [[label, value]];
    });
    const summary = [...rows, ...owners];
    return { blocks: summary.length ? [{ rows: summary }] : [], notes: owners.length || !populated ? note : ["Individual ownership entries aren’t available to display."] };
  }
  if (o.report_type === "kredo_service_history") {
    // The server's cleaned view (core.cover_view.service_history_view), section by section (#434); a part that
    // couldn't be retrieved is said, never shown as an empty report.
    const PARTS: Record<string, string> = { history: "service records", vehicle: "vehicle details" };
    const blocks: Lines[] = ["history", "vehicle"].flatMap((p) => (Array.isArray(d.reports?.[p]?.sections) ? d.reports[p].sections : []))
      .map((sec: any) => ({ title: sec?.title || "Details", rows: (Array.isArray(sec?.rows) ? sec.rows : []).map((r: any) => [String(r?.label ?? ""), plain(r?.value) ? String(r.value) : "—"] as [string, string]) }));
    const notes = (Array.isArray(d.unavailable) ? d.unavailable : []).filter((p: string) => PARTS[p])
      .map((p: string) => `The ${PARTS[p]} couldn't be retrieved for this VIN. Please contact TradeAPP if you need them.`);
    if (!blocks.length && !notes.length) notes.push("No service records came back for this VIN.");
    if (d.shortened) notes.push("Part of this report could not be shown in full. Contact TradeAPP if you need it.");
    return { blocks, notes };
  }
  // Spec decodes: only the approved fields of the server's allowlist (core.cover_view _spec_view, _VIN_DECODE).
  const fields = SPEC_FIELDS[o.report_type ?? ""];
  if (!fields) return { blocks: [], notes: ["Download the PDF for this report's details."] };
  const rows = fields.filter(([k]) => plain(d[k])).map(([k, label, unit]) => [label, `${d[k]}${unit ?? ""}`] as [string, string]);
  return rows.length ? { blocks: [{ rows }], notes: [] } : { blocks: [], notes: ["No details came back for this report."] };
}

/** The approved spec lines per report type: [field, label, unit]. Anything else in a result is never shown. */
const SPEC_FIELDS: Record<string, [string, string, string?][]> = {
  outvin: [["make", "Make"], ["model", "Model"], ["series", "Series"], ["generation", "Generation"], ["body_type", "Body type"],
    ["production_date", "Production date"], ["engine_code", "Engine code"], ["power_kw", "Power", " kW"], ["fuel_type", "Fuel"],
    ["transmission", "Transmission"], ["drive_type", "Drive"], ["colour", "Colour"], ["interior", "Interior"],
    ["options_total", "Factory options"]],
  porsche_vin: [["model", "Model"], ["generation", "Generation"], ["model_year", "Model year"], ["market", "Market"],
    ["factory", "Factory"], ["country", "Country"]],
  ferrari_vin: [["model", "Model"], ["era", "Era"], ["model_year", "Model year"], ["market", "Market"], ["plant", "Plant"],
    ["country", "Country"]],
};

/** The orders a search matches: car (make), VIN or report, any case; an empty search keeps them all. */
export function matching(orders: Order[], q: string) {
  const s = q.trim().toLowerCase();
  if (!s) return orders;
  return orders.filter((o) => `${o.make ?? ""} ${o.vin ?? ""} ${o.report_label || o.report_type || ""}`.toLowerCase().includes(s));
}
