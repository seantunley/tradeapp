/**
 * The trade-flow redesign's vehicle detail (docs/design/README.md, 1a / 1d), as pure functions: the stage, ranked
 * covers, the outcome draft and what it saves. Wording follows the design; values come only from the submission and
 * its covers (no province, no "firm" terms: neither is recorded).
 */
import type { CoverOffer } from "@/src/features/vehicle/vehicleTypes";
import type { DealInfo } from "@/src/types/vehicle";
import { formatKm, formatZAR } from "@/src/utils/format";

export const NO_DEAL_REASONS = ["Kept it for stock", "Sold to a dealer elsewhere", "Covers too low", "Trade-in fell through", "Other"] as const;
/** A valuation is acted on for this long after submission (backend core.config.ARCHIVE_AFTER_DAYS). */
export const VALUATION_VALID_DAYS = 30;

export type Stage = "await" | "decide" | "done" | "nodeal";
export const STAGE_LABEL: Record<Stage, string> = { await: "Awaiting valuation", decide: "Your call", done: "Deal done", nodeal: "No deal" };

type Sub = {
  status?: string | null; price?: number | null; created_at?: string | null; priced_at?: string | null;
  year_of_production?: number | null; year?: number | null; make_name?: string; model_name?: string;
  derivative_name?: string; mileage?: number | null; condition?: number | null; colour?: string | null;
  transmission?: string | null; fuel_type?: string | null; service_history?: string | null;
  tu_values_trade?: number | null; tu_values_retail?: number | null; deal?: DealInfo | null;
};

export function stageOf(sub: Sub, done: boolean | null): Stage {
  if (done === true) return "done";
  if (done === false) return "nodeal";
  return sub.status === "pending" || !sub.status ? "await" : "decide";
}

export const titleOf = (s: Sub) =>
  [s.year_of_production ?? s.year, s.make_name, s.model_name, s.derivative_name].filter(Boolean).join(" ");

const day = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : null;

export function metaLine(s: Sub): string {
  return [s.mileage != null ? formatKm(s.mileage) : null, s.condition ? `Condition ${s.condition}/10` : null,
    s.created_at ? `Submitted ${day(s.created_at)}` : null].filter(Boolean).join(" · ");
}

/** "R 338k": the short money form the design uses in tight cells. */
export const kf = (n: number) => (Math.abs(n) >= 1000 ? `R ${Math.round(n / 1000)}k` : formatZAR(n));

export function rangeLine(s: Sub): string {
  return [s.status === "priced" && s.price ? `TradeAPP valuation ${formatZAR(s.price)}` : null,
    s.tu_values_trade ? `trade ${formatZAR(s.tu_values_trade)}` : null,
    s.tu_values_retail ? `retail ${formatZAR(s.tu_values_retail)}` : null].filter(Boolean).join(" · ");
}

export const rankCovers = (covers: CoverOffer[]) => [...covers].sort((a, b) => b.price_zar - a.price_zar);

export function delta(price: number, valuation?: number | null): string {
  if (!valuation) return "No TradeAPP valuation";
  const x = price - valuation;
  return `${x >= 0 ? "+" : "−"}${formatZAR(Math.abs(x))} vs valuation`;
}

export function deltaShort(price: number, valuation?: number | null): string {
  if (!valuation) return "";
  const x = price - valuation;
  return `${x >= 0 ? "+" : "−"}${kf(Math.abs(x))}`;
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const min = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)}h ago`;
  const days = Math.floor(min / (24 * 60));
  return days === 1 ? "Yesterday" : `${days} days ago`;
}

export function validLine(s: Sub, now = Date.now()): string {
  if (s.status === "declined") return "TradeAPP could not value this vehicle";
  if (s.status !== "priced") return "TradeAPP is still valuing it";
  if (!s.created_at) return "Valuation valid";
  const left = Math.ceil((new Date(s.created_at).getTime() + VALUATION_VALID_DAYS * 864e5 - now) / 864e5);
  return left > 0 ? `Valuation valid ${left} more day${left === 1 ? "" : "s"}` : "Valuation has expired";
}

export function statusTrack(s: Sub, coverCount: number, stage: Stage) {
  return [
    { label: "Submitted", detail: day(s.created_at) ?? "", done: true },
    { label: "Valued", detail: s.status === "priced" ? (day(s.priced_at) ?? "Valued") : s.status === "declined" ? "No valuation" : "In progress", done: s.status === "priced" || s.status === "declined" },
    { label: "Covers", detail: `${coverCount} received`, done: coverCount > 0 },
    { label: "Outcome", detail: STAGE_LABEL[stage], done: stage === "done" || stage === "nodeal" },
  ];
}

export function specs(s: Sub) {
  return [
    { k: "Year", v: String(s.year_of_production ?? s.year ?? "—") },
    { k: "Mileage", v: s.mileage != null ? formatKm(s.mileage) : "—" },
    { k: "Transmission", v: s.transmission || "—" },
    { k: "Fuel", v: s.fuel_type || "—" },
    { k: "Colour", v: s.colour || "—" },
    { k: "Condition", v: s.condition ? `${s.condition}/10` : "—" },
    { k: "Service history", v: s.service_history || "—" },
    { k: "Valuation", v: s.status === "priced" && s.price ? formatZAR(s.price) : "—" },
  ];
}

// ---------- The outcome draft ----------

export type BuyerKey = string; // a cover id, "other" or "stock"
export type Draft = { outcome: "done" | "nodeal" | null; buyer: BuyerKey | null; final: number | null; reason: string | null };
export const EMPTY_DRAFT: Draft = { outcome: null, buyer: null, final: null, reason: null };
export type BuyerOption = { key: BuyerKey; name: string; sub: string; price: number | null };

export function buyerOptions(covers: CoverOffer[]): BuyerOption[] {
  return [
    ...rankCovers(covers).map((c) => ({ key: c.id, name: c.agent_name || "Cover dealer", sub: c.agent_dealership_name || "", price: c.price_zar })),
    { key: "other", name: "A dealer outside TradeAPP", sub: "Sold dealer-to-dealer, off platform", price: null },
    { key: "stock", name: "Kept for my stock", sub: "Not traded", price: null },
  ];
}

/** The buyer the draft points at: the one chosen, else the highest cover, else "outside TradeAPP". */
export function chosenBuyer(draft: Draft, options: BuyerOption[]): BuyerOption {
  return options.find((o) => o.key === draft.buyer) ?? options[0];
}

export const finalPrice = (draft: Draft, chosen: BuyerOption) => (draft.final != null ? draft.final : chosen.price);

export function canSave(draft: Draft, final: number | null): boolean {
  if (draft.outcome === "nodeal") return !!draft.reason;
  return draft.outcome === "done" && !!final && final > 0;
}

export function saveLabel(draft: Draft, chosen: BuyerOption): string {
  if (draft.outcome === "done") return `Save: sold to ${chosen.name}`;
  if (draft.outcome === "nodeal") return "Save: no deal";
  return "Choose an outcome";
}

/** The PATCH /api/submissions/{id}/deal body for a saved draft. */
export function toPatch(draft: Draft, chosen: BuyerOption, final: number | null) {
  if (draft.outcome === "nodeal") return { done: false, no_deal_reason: draft.reason };
  const buyer = chosen.key === "other" || chosen.key === "stock" ? { kind: chosen.key } : { kind: "cover", cover_id: chosen.key };
  return { done: true, buyer, final_price_zar: final };
}

/** The committed outcome, as the rail and the sticky bar show it. */
export function outcomeSummary(deal: DealInfo | null | undefined, done: boolean | null) {
  if (done === true) {
    const b = deal?.buyer;
    const who = !b ? "Buyer not recorded" : b.kind === "other" ? "A dealer outside TradeAPP" : b.kind === "stock" ? "Kept for my stock"
      : [b.name, b.dealership].filter(Boolean).join(" · ") || "A cover dealer";
    return { title: deal?.final_price_zar ? `Deal done · ${formatZAR(deal.final_price_zar)}` : "Deal done",
      sub: b?.kind === "stock" ? who : `Sold to ${who}` };
  }
  if (done === false) return { title: "No deal", sub: deal?.no_deal_reason || "Not specified" };
  return null;
}
