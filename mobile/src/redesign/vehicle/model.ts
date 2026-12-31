/** Vehicle detail (07) and covers received (04): what the screens show, worked out from the submission and covers. */
import { ownershipMessage } from "@/src/utils/ownershipSchedule";
import { carName } from "@/src/utils/carName";
import { latestNoPrice, tuFigures } from "@/src/features/vehicle/tuAnswer";
import type { CoverPriceRevision } from "@/src/features/vehicle/vehicleTypes";
import { submissionStatusOf, SUBMISSION_STATUS } from "../carStatus";
import { dayMonth, daysLeft, group, rand, randK } from "../format";

export type Cover = {
  id: string;
  price_zar: number;
  status?: string;
  created_at?: string;
  updated_at?: string;
  price_revision?: CoverPriceRevision | null;
  price_history_incomplete?: boolean;
  history?: { price_zar?: number | null; at?: string | null }[];
  agent_name?: string | null;
  agent_phone?: string | null;
  agent_dealership_name?: string | null;
  agent_dealership_province?: string | null;
  closed_reason?: string | null;
  account_removed?: boolean;
};

export type Stage = "await" | "decide" | "done" | "nodeal";

export const NO_DEAL_REASONS = ["Kept it for stock", "Sold to a dealer elsewhere", "Covers too low", "Trade-in fell through", "Loaded by mistake", "Other"];

/**
 * Stages as the prototype draws them. A car is valued at its TransUnion trade value when it is submitted (#331), so
 * it starts at your call; a legacy pending submission is still in progress. Then the outcome.
 */
export function stageOf(sub: any, _coverCount?: number): Stage {
  const status = submissionStatusOf(sub);
  if (status !== "progress") return status;
  return sub?.status === "pending" ? "await" : "decide";
}

export const titleOf = (sub: any) =>
  carName(sub?.year_registered ?? sub?.year, sub?.make_name, sub?.model_name, sub?.derivative_name);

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

/** No services are listed for a car beyond this: the server and the Trust Report stop here too (models/submission.py). */
export const SERVICED_KM_MAX = 1_000_000;

/** The services a car should have had by this mileage: 15 000, 30 000 and 45 000 at 47 300 km, every 15 000 (#1569).
 *  `first`: where they start, when that isn't the interval itself. */
export const dueServices = (every: number | null | undefined, mileage: number | null | undefined, first = every): number[] =>
  (every && first && mileage && mileage >= first && mileage <= SERVICED_KM_MAX
    ? Array.from({ length: Math.floor((mileage - first) / every) + 1 }, (_, i) => first + i * every) : []);

/** Those services as the dealer ticked them, for every screen that shows the service history: how many are in the service
 *  book, and which aren't. Nothing when the dealer skipped it. The Trust Report words them the same way
 *  (backend/pdf_valuation/service.py). */
export function serviceRows(sub: any): [string, string][] {
  if (!sub?.service_record || sub.service_history === "No Service History") return [];
  const due = dueServices(sub.service_record.interval_km, sub.mileage, sub.service_record.first_km);
  const missing = due.filter((km) => !sub.service_record.done?.includes(km));
  if (missing.length === due.length) return [];
  return [["Services done", `${due.length - missing.length} of ${due.length}`],
    ...(missing.length ? [["Not in the book", `${missing.map(group).join(", ")} km`] as [string, string]] : [])];
}

/** A code as stored: a string or number, not empty or a placeholder ("[]", "0"); anything else is no code. */
const mmCode = (v: unknown): string | null => {
  const s = typeof v === "string" || (typeof v === "number" && Number.isFinite(v)) ? String(v).trim() : "";
  return s && s !== "[]" && s !== "0" ? s : null;
};

/** The car's M&M code for its details strip (owner, 9 Dec 2026, #707): who the car is now. Its own catalogue row's code
 *  (the details as they are now) first. TransUnion's stored code only when the car has none of its own and TransUnion's
 *  latest answer hasn't superseded it: after corrected details the older code is history (#571), never this car's
 *  (#708 review). None for an empty or placeholder code. */
export function mmCodeOf(sub: any): string | null {
  return mmCode(sub?.mm_code) ?? (latestNoPrice(sub) ? null : mmCode(sub?.tu_values_mm_code));
}

export type StripItem = { k: string; v: string; mono?: boolean };

/** The desktop car page's details strip: the specs without Condition, then the VIN and the car's M&M code (in place of
 *  Body type, #707), each only when there is one. */
export function stripItems(specs: StripItem[], sub: any): StripItem[] {
  const mm = mmCodeOf(sub);
  return [...specs.filter((sp) => sp.k !== "Condition"), ...(sub?.vin ? [{ k: "VIN", v: String(sub.vin), mono: true }] : []),
    ...(mm ? [{ k: "M&M code", v: mm, mono: true }] : [])];
}

export const valuationOf = (sub: any): number | null => (sub?.status === "priced" && typeof sub?.price === "number" ? sub.price : null);

/** My offer, as the car's page reads it: the deal's, else an older car's own field. */
export const offerOf = (sub: any): number | null => sub?.deal?.dealer_offer_zar ?? sub?.dealer_offer_zar ?? null;

/** Under the phone car page's title. Mileage and condition are in the four facts just below (#1220), so not here (#1242). */
export const metaLine = (sub: any) =>
  [sub?.dealership_province,
    sub?.created_at ? `Submitted ${dayMonth(sub.created_at)}` : null].filter(Boolean).join(" · ");

/** TransUnion gives one trade and one retail value. */
export function marketLine(sub: any) {
  const v = valuationOf(sub);
  const tu = tuFigures(sub, rand);  // after a no-price answer the older price is labelled, never current (#571)
  const parts = [v != null ? `Valuation ${rand(v)}` : null,
    tu.trade !== null ? `${tu.estimate ? "estimated trade" : "trade"} ${rand(tu.trade)}` : null,  // #704
    tu.retail !== null ? `${tu.estimate ? "estimated retail" : "retail"} ${rand(tu.retail)}` : null, tu.previous];
  return parts.filter(Boolean).join(" · ");
}

export function validLine(sub: any, now = Date.now()) {
  if (sub?.status === "declined") return "TransUnion trade unavailable";
  if (sub?.status !== "priced") return "In progress";
  const n = daysLeft(sub?.valuation_valid_until, now);
  if (n == null) return "";
  return n > 0 ? `Valuation valid ${n} more day${n === 1 ? "" : "s"}` : "Valuation has expired";
}

export function steps(sub: any, covers: Cover[], stage: Stage) {
  return [
    { label: "Submitted", sub: dayMonth(sub?.created_at), on: true },
    { label: "Checks", sub: sub?.status === "priced" ? dayMonth(sub?.priced_at) : sub?.status === "declined" ? "Check valuation" : "In progress",
      on: sub?.status === "priced" || sub?.status === "declined" },
    { label: "Covers", sub: `${covers.length} received`, on: covers.length > 0 },
    { label: "Outcome", sub: SUBMISSION_STATUS[submissionStatusOf(sub)].label, on: stage === "done" || stage === "nodeal" },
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

/** A cover the owner can still act on: active. Covers have no timer (#454); declined, closed and accepted ones are
 *  not open. */
export const isOpen = (c: Cover) => !c.status || c.status === "active";

/** The cover marked "Highest": the highest open one (#442, #443 review); a declined or closed price never is, and
 *  none once the outcome is recorded (`deal`), even if a stale cover still reads active (#465 review). */
export const bestCoverId = (covers: Cover[], deal?: any) =>
  deal?.done != null ? null : liveCovers(covers).find(isOpen)?.id ?? null;

/** Covers still open: highest first. These can be accepted. */
export const openCovers = (covers: Cover[]) => liveCovers(covers).filter(isOpen);

/** Covers received banner (#454): the car is in the live feed for its own days from loading; covers given stay open after
 *  that, until the outcome is recorded. `feedUntil`: the submission's feed_until. */
export function feedBanner(feedUntil: string | null | undefined, now = Date.now()) {
  const t = feedUntil ? Date.parse(feedUntil) : NaN;
  if (Number.isNaN(t)) return null;
  return t > now
    ? { title: `Open for covers until ${dayMonth(feedUntil)}`,
        sub: "Dealers can give and change covers until then. The covers you have stay open until you record the outcome." }
    : { title: "No longer open for covers",
        sub: "No new covers come in now. The covers you have stay open until you record the outcome." };
}

// ---- Recording an outcome (README §5) ----

/** `version`: the chosen cover's version (its updated_at) when it was chosen. A cover re-priced or changed since makes
 *  the choice stale, to be confirmed again (#443 review). */
export type Draft = {
  outcome: "done" | "nodeal" | null; buyer: string | null; final: number | null; reason: string | null; version?: string | null;
};
export const EMPTY_DRAFT: Draft = { outcome: null, buyer: null, final: null, reason: null, version: null };

export type BuyerOption = { key: string; name: string; sub: string; price: number | null; version?: string | null };

/** A cover its car's own outcome closed. A car that closed by itself after its 30 days keeps its covers closed, but the
 *  sale made to one of them can still be recorded (#1616). Not one of a dealer whose account was removed. */
const settled = (c: Cover) => !c.account_removed
  && (c.status === "accepted" || (c.status === "closed" && (c.closed_reason ?? "outcome") === "outcome"));

/** `undecided`: the outcome was cleared ("Change outcome"), so the covers it closed can be chosen again. */
export function buyerOptions(covers: Cover[], undecided = false): BuyerOption[] {
  return [
    ...liveCovers(covers).filter((c) => isOpen(c) || (undecided && settled(c))).map((c) => ({ key: c.id, name: c.agent_name || "Dealer", sub: coverPlace(c),
      price: c.price_zar, version: c.updated_at || c.created_at || null })),
    { key: "outside", name: "A dealer outside TradeApp", sub: "Sold dealer-to-dealer, off platform", price: null },
    { key: "stock", name: "Kept for my stock", sub: "Not traded", price: null },
  ];
}

/** The chosen buyer (only one the owner picked: nothing is pre-chosen, owner 9 Dec 2026, so Deal done always records
 *  who covered it) and the agreed price (its cover unless typed).
 *  A picked buyer that is no longer offered (declined, closed or expired since) is never swapped for another: `stale`
 *  is set, nothing is chosen and nothing can be saved until the owner chooses again (#443 review). */
export function resolveDraft(draft: Draft, options: BuyerOption[]) {
  const found = draft.buyer ? options.find((o) => o.key === draft.buyer) ?? null : null;
  // The same cover re-priced or changed since it was chosen counts as gone too: the owner confirms it again.
  const picked = found && draft.version !== undefined && (found.version ?? null) !== draft.version ? null : found;
  const stale = !!draft.buyer && !picked;
  const chosen = draft.buyer ? picked : null;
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

/** What became of a cover once the deal is closed (#462, #465 review), from the recorded outcome. Null while the deal
 *  is open, and for a cover the owner declined (its own tag says so).
 *  - The buyer's cover: bought. Only a sale to this cover counts, never a stale "accepted".
 *  - A cover the old 14-day timer expired: "Expired before the outcome", whatever the outcome.
 *  - Otherwise by outcome: another cover bought it, sold outside TradeAPP, kept for stock, or no deal.
 *  A legacy cover with no status reads as an open one. */
export function coverResult(c: Cover, deal: any): { bought: boolean; text: string } | null {
  if (c.status === "cancelled") return { bought: false, text: "Cancelled · vehicle changed" };
  if (deal?.done == null || c.status === "declined") return null;
  const buyer = deal.done === true ? deal.buyer ?? null : null;
  if (buyer?.kind === "cover" && buyer.cover_id === c.id) {
    return { bought: true, text: `Bought for ${rand(deal.sale_price_zar ?? c.price_zar)}` };
  }
  if (c.status === "expired") return { bought: false, text: "Expired before the outcome" };
  if (deal.done === false) return { bought: false, text: "Closed, no deal" };
  if (buyer?.kind === "cover") return { bought: false, text: "Closed: sold to another dealer's cover" };
  if (buyer?.kind === "outside") return { bought: false, text: "Closed: sold outside TradeApp" };
  if (buyer?.kind === "stock") return { bought: false, text: "Closed: kept for stock" };
  return { bought: false, text: deal.sold ? "Closed with the sale" : "Closed: deal done" };
}

/** The recorded outcome, for the committed card: "Deal done · R 338 000" / "Sold to …". */
export function recordedOutcome(sub: any, covers: Cover[]) {
  const deal = sub?.deal || {};
  if (deal.done === false) return { title: SUBMISSION_STATUS.nodeal.label, sub: deal.no_deal_reason || "Not specified" };
  if (deal.done !== true) return null;
  const b = deal.buyer || {};
  const who = b.kind === "outside" ? "a dealer outside TradeApp" : b.kind === "stock" ? "my stock" :
    covers.find((c) => c.id === b.cover_id)?.agent_name || "a dealer";
  const price = deal.sale_price_zar;
  return { title: `${SUBMISSION_STATUS.done.label}${price ? ` · ${rand(price)}` : ""}`, sub: b.kind === "stock" ? "Kept for my stock" : `Sold to ${who}` };
}

/** What a completed ownership report says about owners, for its row on My car (#527; the classic card's chips,
 *  VinLinkedReportsCard): null leaves the row's usual description. */
export function ownershipNote(ct: any): string | null {
  const message = ownershipMessage(ct);
  if (message && ct.ownership_stage !== "received") return message;
  if (ct?.can_reorder) return "The ownership report never arrived. You can order it again.";
  if (ct?.status === "failed") return "The ownership report couldn't be completed. You can order it again.";
  if (ct?.status !== "completed") return null;
  switch (ct.ownership_status) {
    case "pending": return "Awaiting ownership information";
    case "no_record": return "No ownership record returned";
    case "not_included": return "Ownership history not included in this report";
    case "unknown": return "Ownership details couldn't be read: open the report";
    case "populated": {
      const n = ct.ownership_summary?.count;
      // complete false: the report was read in part (or had more owners than are kept), so the count is a minimum (#473)
      const atLeast = ct.ownership_summary?.complete === false ? "At least " : "";
      const count = typeof n === "number" && n > 0 ? `${atLeast}${n} owner${n === 1 ? "" : "s"} on record` : null;
      return message && count ? `${message} · ${count}` : count ?? message;
    }
    default: return message;
  }
}
