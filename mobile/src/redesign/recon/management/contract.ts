import { sastDate } from "@/src/utils/sast";

type Work = {
  revision: number;
  operation: string;
  repairer: "approved" | "independent";
  as_of: string;
  paint?: "standard" | "metallic" | "pearl" | null;
  parts?: "original" | "alternative" | null;
  tyre_size?: string | null;
  supplier_id?: string | null;
};
export type Rate = Work & {
  id: string;
  low: number;
  high: number;
  panel?: string | null;
  source: "supplier" | "dealer";
  reference?: string | null;
  make?: string | null;
  model?: string | null;
  derivative?: string | null;
  year?: number | null;
  province?: string | null;
};
type Actual = Work & { amount: number; invoice: string; supplier_name?: string | null };
export type Line = {
  index: number; panel?: string | null; category: string; area?: string | null; estimate: number;
  supplier_id?: string | null; supplier_name?: string | null; actual?: Actual | null;
};
export type Choices = {
  operations: Record<string, string>;
  panel_operations: Record<string, string[]>;
  suppliers: { id: string; name: string }[];
};
export type Network = { enabled: boolean; revision: number };
export type Rates = Choices & { rates: Rate[]; panels: Record<string, string>; provinces: string[]; network?: Network };
export type Invoices = Choices & { condition_revision: number; lines: Line[] };
export type Totals = {
  name: string; count: number; vehicles: number; estimated: number; actual: number;
  variance: number; average: number; margin_impact: number; overruns: number;
};
export type Summary = {
  overall: Totals; by_vehicle: Totals[]; by_supplier: Totals[]; by_agent: Totals[]; truncated: boolean;
};
export type Editor = { book: Rates; rate?: Rate } | { book: Invoices; line: Line };

export const workName = (line: Line) => [line.category, line.area].filter(Boolean).join(" · ");
export const today = () => sastDate(new Date());

/** The workshops to choose from: the list, and the one a saved invoice names even if it was deleted since. */
export function workshops(edit: Editor) {
  const saved = "line" in edit ? edit.line.actual : undefined;
  const { suppliers } = edit.book;
  return saved?.supplier_id && !suppliers.some(s => s.id === saved.supplier_id)
    ? [...suppliers, { id: saved.supplier_id, name: (saved.supplier_name || "Supplier") + " (deleted)" }] : suppliers;
}

export function initialForm(edit: Editor) {
  const rate = "line" in edit ? undefined : edit.rate;
  const line = "line" in edit ? edit.line : undefined;
  const saved = rate ?? line?.actual;
  const panel = line?.panel ?? rate?.panel ?? "";
  const options = edit.book.panel_operations[panel] ?? [];
  const supplier = saved ? saved.supplier_id : line?.supplier_id;
  return {
    operation: saved?.operation ?? (options.length === 1 ? options[0] : ""),
    repairer: saved?.repairer ?? "",
    supplier_id: workshops(edit).some(s => s.id === supplier) ? supplier! : "",
    as_of: saved?.as_of ?? today(), paint: saved?.paint ?? "", parts: saved?.parts ?? "",
    tyre_size: saved?.tyre_size ?? "", panel, source: rate?.source ?? "dealer",
    low: String(rate?.low ?? ""), high: rate && rate.high !== rate.low ? String(rate.high) : "",
    make: rate?.make ?? "", model: rate?.model ?? "", derivative: rate?.derivative ?? "",
    year: String(rate?.year ?? ""), province: rate?.province ?? "",
    reference: line?.actual?.invoice ?? rate?.reference ?? "", amount: String(line?.actual?.amount ?? ""),
  };
}
export type Draft = ReturnType<typeof initialForm>;
const tidy = (value: string) => value.trim() || null;
const amount = (value: string) => {
  const digits = value.replace(/\s/g, "");
  if (!/^\d+$/.test(digits) || +digits < 1 || +digits > 10_000_000) return 0;
  return +digits;
};
export const endpoint = (vehicle?: string) => vehicle ? "/api/recon/actuals/" + encodeURIComponent(vehicle) : "/api/recon/rates";

export const needsVehicle = (f: Draft) =>
  f.source === "supplier" && f.operation !== "tyre_replace" && f.operation.endsWith("_replace");

export function input(edit: Editor, f: Draft) {
  const errors: Partial<Record<keyof Draft, string>> = {};
  if (!f.operation) errors.operation = "Choose the repair.";
  if (!f.repairer) errors.repairer = "Choose the repairer type.";
  if (tidy(f.tyre_size) && !/^[0-9A-Za-z ./+-]+$/.test(f.tyre_size)) errors.tyre_size = "Use a tyre size such as 225/45 R18.";
  const date = Date.parse(f.as_of);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== f.as_of ||
      f.as_of > today() || date < Date.parse(today()) - 730 * 86400000) {
    errors.as_of = "Use YYYY-MM-DD within the last 730 days, up to today.";
  }
  const common = {
    operation: f.operation, repairer: f.repairer, as_of: f.as_of, paint: tidy(f.paint), parts: tidy(f.parts),
    tyre_size: tidy(f.tyre_size), supplier_id: tidy(f.supplier_id),
  };
  const amountHint = "Use whole rand from R1 to R10 000 000.";
  if ("line" in edit) {
    if (!tidy(f.reference)) errors.reference = "Enter the invoice number.";
    if (!amount(f.amount)) errors.amount = amountHint;
    return { errors, payload: {
      ...common, revision: edit.line.actual?.revision ?? 0, condition_revision: edit.book.condition_revision,
      invoice: f.reference.trim(), amount: amount(f.amount),
    }};
  }
  if (f.source === "supplier") {
    if (!f.supplier_id) errors.supplier_id = "Choose the supplier that quoted.";
    if (!tidy(f.reference)) errors.reference = "Enter the quote reference.";
  }
  if (f.operation === "tyre_replace" && !tidy(f.tyre_size)) errors.tyre_size = "Enter the tyre size for this rate.";
  if (needsVehicle(f)) {
    if (!f.panel) errors.panel = "Select the part being replaced.";
    if (!tidy(f.make)) errors.make = "Enter the make for this part.";
    if (!tidy(f.model)) errors.model = "Enter the vehicle range for this part.";
  }
  const low = amount(f.low);
  const high = tidy(f.high) ? amount(f.high) : low;
  if (!low) errors.low = amountHint;
  if (!high || high < low) errors.high = "Enter an upper price at least as high as the first price.";
  if (tidy(f.model) && !tidy(f.make)) errors.make = "Enter the make for this range.";
  if (tidy(f.derivative) && !tidy(f.model)) errors.model = "Enter the range for this derivative.";
  if (f.year && (!/^\d{4}$/.test(f.year) || +f.year < 1900 || +f.year > Number(today().slice(0, 4)) + 1))
    errors.year = "Enter a valid four-digit year.";
  return { errors, payload: {
    ...common, revision: edit.rate?.revision, source: f.source, supplier_id: f.source === "supplier" ? tidy(f.supplier_id) : null,
    low, high, panel: tidy(f.panel), reference: tidy(f.reference), make: tidy(f.make), model: tidy(f.model),
    derivative: tidy(f.derivative), year: f.year ? +f.year : null, province: tidy(f.province),
  }};
}
