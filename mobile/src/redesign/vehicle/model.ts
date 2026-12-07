/** Vehicle detail (07) and covers received (04): what the screens show, worked out from the submission and covers. */
import { dayMonth, daysLeft, expiry, km, rand, randK } from "../format";

export type Cover = {
  id: string;
  price_zar: number;
  status?: string;
  created_at?: string;
  updated_at?: string;
  expires_at?: string | null;
  agent_name?: string | null;
  agent_phone?: string | null;
  agent_dealership_name?: string | null;
  agent_dealership_province?: string | null;
};

export type Stage = "await" | "decide" | "done" | "nodeal";
export const STAGE_LABEL: Record<Stage, string> = { await: "Awaiting valuation", decide: "Your call", done: "Deal done", nodeal: "No deal" };

export const NO_DEAL_REASONS = ["Kept it for stock", "Sold to a dealer elsewhere", "Covers too low", "Trade-in fell through", "Other"];

/**
 * Stages as the prototype draws them. A car is valued at its TransUnion trade value when it is submitted (#331), so
 * it starts at your call; only a legacy pending car shows Awaiting valuation (even with a cover in, #1e). Then the outcome.
 */
export function stageOf(sub: any, _coverCount?: number): Stage {
  if (sub?.deal?.done === true) return "done";
  if (sub?.deal?.done === false) return "nodeal";
  return sub?.status === "pending" ? "await" : "decide";
}

export const titleOf = (sub: any) =>
  [sub?.year_registered ?? sub?.year, sub?.make_name, sub?.model_name, sub?.derivative_name].filter(Boolean).join(" ");

/** The four 1-10 condition ratings as one word, on the scale the TransUnion lookup uses (kredo_support.py). */
export function conditionLabel(sub: any): string | null {
  if (sub?.overall_condition) return sub.overall_condition; // the dealer's own word from Submit (#211)
  const scores = ["mechanical_condition", "cosmetic_condition", "interior_condition", "history_condition"]
    .map((k) => sub?.[k]).filter((v) => typeof v === "number");
  if (!scores.length) return null;
  const s = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  return s >= 9 ? "Excellent" : s >= 7 ? "Very good" : s >= 5 ? "Good" : s >= 3 ? "Fair" : "Poor";
}

const SERVICE: Record<string, string> = {
  "Full Service History with Agents": "Full, with agents",
  "Full Service History with Agents & Non-Agents": "Full, agents and others",
  "Partial Service History": "Partial",
  "No Service History": "None",
};
export const serviceLabel = (sub: any) => SERVICE[sub?.service_history] ?? null;

export const valuationOf = (sub: any): number | null => (sub?.status === "priced" && typeof sub?.price === "number" ? sub.price : null);

export const metaLine = (sub: any) =>
  [sub?.mileage != null ? km(sub.mileage) : null, conditionLabel(sub), sub?.dealership_province,
    sub?.created_at ? `Submitted ${dayMonth(sub.created_at)}` : null].filter(Boolean).join(" · ");

/** TransUnion gives one trade and one retail value. */
export function marketLine(sub: any) {
  const v = valuationOf(sub);
  const parts = [v != null ? `Valuation ${rand(v)}` : null,
    typeof sub?.tu_values_trade === "number" ? `trade ${rand(sub.tu_values_trade)}` : null,
    typeof sub?.tu_values_retail === "number" ? `retail ${rand(sub.tu_values_retail)}` : null];
  return parts.filter(Boolean).join(" · ");
}

export function validLine(sub: any, now = Date.now()) {
  if (sub?.status === "declined") return "No valuation for this vehicle";
  if (sub?.status !== "priced") return "Awaiting valuation";
  const n = daysLeft(sub?.valuation_valid_until, now);
  if (n == null) return "";
  return n > 0 ? `Valuation valid ${n} more day${n === 1 ? "" : "s"}` : "Valuation has expired";
}

export function steps(sub: any, covers: Cover[], stage: Stage) {
  return [
    { label: "Submitted", sub: dayMonth(sub?.created_at), on: true },
    { label: "Valued", sub: sub?.status === "priced" ? dayMonth(sub?.priced_at) : sub?.status === "declined" ? "No valuation" : "In progress",
      on: sub?.status === "priced" || sub?.status === "declined" },
    { label: "Covers", sub: `${covers.length} received`, on: covers.length > 0 },
    { label: "Outcome", sub: STAGE_LABEL[stage], on: stage === "done" || stage === "nodeal" },
  ];
}

/** "+R 8 000 vs valuation" (long) or "+R 8k" (short). */
export function versus(price: number, valuation: number | null, short = false) {
  if (valuation == null) return short ? "" : "No TransUnion valuation";
  const d = price - valuation;
  const sign = d >= 0 ? "+" : "−";
  return short ? `${sign}${randK(Math.abs(d))}` : `${sign}${rand(Math.abs(d))} vs valuation`;
}

export const coverPlace = (c: Cover) => [c.agent_dealership_name, c.agent_dealership_province].filter(Boolean).join(" · ");

/** Every cover on the car, highest first. */
export const liveCovers = (covers: Cover[]) => [...covers].sort((a, b) => b.price_zar - a.price_zar);

/** A cover the owner can still act on: active, and not past its expiry time even before the expiry sweep marks it
 *  (#443 review). Declined, closed, accepted and expired covers are not. */
export const isOpen = (c: Cover, now = Date.now()) =>
  (!c.status || c.status === "active") && !(c.expires_at && Date.parse(c.expires_at) <= now);

/** The cover marked "Highest": the highest open one (#442, #443 review); a declined or closed price never is. */
export const bestCoverId = (covers: Cover[], now = Date.now()) => liveCovers(covers).find((c) => isOpen(c, now))?.id ?? null;

/** Covers still open: highest first. These can be accepted. */
export const openCovers = (covers: Cover[], now = Date.now()) => liveCovers(covers).filter((c) => isOpen(c, now));

/** Covers received banner (README §5): the soonest-expiring cover, and when the highest one expires. */
export function expiryBanner(covers: Cover[], now = Date.now()) {
  const open = openCovers(covers, now);
  if (!open.length) return null;
  const left = (c: Cover) => (c.expires_at ? Date.parse(c.expires_at) : Infinity);
  const soonest = [...open].sort((a, b) => left(a) - left(b))[0];
  const best = open[0];
  const fmt = (c: Cover) => expiry(c.expires_at, now).text.replace(/^Expires in /, "");
  const soonText = expiry(soonest.expires_at, now);
  return {
    title: soonText.expired ? `${soonest.agent_name}'s cover has expired` : `${soonest.agent_name}'s cover expires in ${fmt(soonest)}`,
    sub: `Highest cover (${best.agent_name}, ${rand(best.price_zar)}) expires in ${fmt(best)}. Covers stay open 14 days.`,
  };
}

// ---- Recording an outcome (README §5) ----

/** `version`: the chosen cover's version (its updated_at) when it was chosen. A cover re-priced or changed since makes
 *  the choice stale, to be confirmed again (#443 review). */
export type Draft = {
  outcome: "done" | "nodeal" | null; buyer: string | null; final: number | null; reason: string | null; version?: string | null;
};
export const EMPTY_DRAFT: Draft = { outcome: null, buyer: null, final: null, reason: null, version: null };

export type BuyerOption = { key: string; name: string; sub: string; price: number | null; version?: string | null };

export function buyerOptions(covers: Cover[], now = Date.now()): BuyerOption[] {
  return [
    ...openCovers(covers, now).map((c) => ({ key: c.id, name: c.agent_name || "Dealer", sub: coverPlace(c),
      price: c.price_zar, version: c.updated_at || c.created_at || null })),
    { key: "outside", name: "A dealer outside TradeAPP", sub: "Sold dealer-to-dealer, off platform", price: null },
    { key: "stock", name: "Kept for my stock", sub: "Not traded", price: null },
  ];
}

/** The chosen buyer (the highest open cover unless another was picked) and the agreed price (its cover unless typed).
 *  A picked buyer that is no longer offered (declined, closed or expired since) is never swapped for another: `stale`
 *  is set, nothing is chosen and nothing can be saved until the owner chooses again (#443 review). */
export function resolveDraft(draft: Draft, options: BuyerOption[]) {
  const found = draft.buyer ? options.find((o) => o.key === draft.buyer) ?? null : null;
  // The same cover re-priced or changed since it was chosen counts as gone too: the owner confirms it again.
  const picked = found && draft.version && found.version && found.version !== draft.version ? null : found;
  const stale = !!draft.buyer && !picked;
  const chosen = draft.buyer ? picked : options[0] ?? null;
  const final = stale ? null : draft.final ?? chosen?.price ?? null;
  const canSave = draft.outcome === "done" ? !!final && !!chosen : draft.outcome === "nodeal" ? !!draft.reason : false;
  return { chosen, final, canSave, stale };
}

/** The PATCH /deal body for a draft (owner's decision: deal done = sold at the agreed price, to the buyer). */
export function outcomeBody(draft: Draft, options: BuyerOption[]) {
  const { chosen, final } = resolveDraft(draft, options);
  if (draft.outcome === "nodeal") return { done: false, no_deal_reason: draft.reason };
  if (!chosen) throw new Error("Choose who bought it."); // canSave is false then: never reached from the screens
  const kind = chosen.key === "outside" || chosen.key === "stock" ? chosen.key : "cover";
  // The cover's price as the dealer saw it: the server refuses the sale if that cover has since changed or closed (#231).
  return { done: true, sold: true, sale_price_zar: final,
    buyer: kind === "cover"
      ? { kind, cover_id: chosen.key, expected_price_zar: chosen.price, expected_version: chosen.version ?? null }
      : { kind, cover_id: null } };
}

/** The recorded outcome, for the committed card: "Deal done · R 338 000" / "Sold to …". */
export function recordedOutcome(sub: any, covers: Cover[]) {
  const deal = sub?.deal || {};
  if (deal.done === false) return { title: "No deal", sub: deal.no_deal_reason || "Not specified" };
  if (deal.done !== true) return null;
  const b = deal.buyer || {};
  const who = b.kind === "outside" ? "a dealer outside TradeAPP" : b.kind === "stock" ? "my stock" :
    covers.find((c) => c.id === b.cover_id)?.agent_name || "a dealer";
  const price = deal.sale_price_zar ?? deal.purchase_price_zar;
  return { title: `Deal done${price ? ` · ${rand(price)}` : ""}`, sub: b.kind === "stock" ? "Kept for my stock" : `Sold to ${who}` };
}
