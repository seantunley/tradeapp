/**
 * My submissions as a pipeline board (docs/design/README.md 1e / 1f): the stage of each car, its card lines, the four
 * columns and the phone's three tabs. Stages follow the README: await (no valuation yet), decide (valued or covers
 * in, outcome pending), done (deal.done === true), nodeal (deal.done === false).
 */
import type { DealInfo } from "@/src/types/vehicle";
import { formatZAR } from "@/src/utils/format";
import { kf, stageOf, type Stage } from "@/src/features/vehicle/trade/tradeModel";

export type BoardSub = {
  id: string; reference?: string; status?: string; price?: number | null; year_of_production?: number; year?: number;
  make_name?: string; model_name?: string; derivative_name?: string; mileage?: number | null; vin?: string;
  front_photo?: string | null; cover_count?: number; highest_cover_zar?: number | null;
  top_cover_id?: string | null; top_cover_name?: string | null;
  deal?: DealInfo | null;
};

export const COLUMNS: { stage: Stage; label: string; hint: string }[] = [
  { stage: "await", label: "Awaiting valuation", hint: "TradeAPP is valuing" },
  { stage: "decide", label: "Your call", hint: "Offers are in. Record what happened." },
  { stage: "done", label: "Deal done", hint: "Sold to a dealer" },
  { stage: "nodeal", label: "No deal", hint: "Closed without a trade" },
];

export const boardStage = (s: BoardSub): Stage => stageOf(s, s.deal?.done === true ? true : s.deal?.done === false ? false : null);

export const cardTitle = (s: BoardSub) => [s.year_of_production ?? s.year, s.make_name, s.model_name].filter(Boolean).join(" ");

const covers = (n: number) => `${n} cover${n === 1 ? "" : "s"}`;

/** The card's context line, by stage. */
export function contextLine(s: BoardSub): string {
  const n = s.cover_count || 0;
  switch (boardStage(s)) {
    case "await": return n ? `${covers(n)} in · TradeAPP valuing` : "TradeAPP valuing";
    case "decide": return s.price && s.status === "priced" ? `Valuation ${formatZAR(s.price)} · ${covers(n)}` : `No valuation · ${covers(n)}`;
    case "done": {
      const b = s.deal?.buyer;
      const who = b?.kind === "stock" ? "Kept for stock" : `Sold to ${b?.kind === "other" ? "a dealer outside TradeAPP" : b?.name || "a cover dealer"}`;
      return s.deal?.final_price_zar ? `${who} · ${formatZAR(s.deal.final_price_zar)}` : who;
    }
    default: return s.deal?.no_deal_reason || "No deal";
  }
}

export const topCoverLine = (s: BoardSub) => (s.top_cover_name || s.highest_cover_zar ? `Top cover: ${s.top_cover_name || "a dealer"}` : "No covers yet");

/** The phone's three cells: Valuation | Top cover | Covers. */
export function phoneCells(s: BoardSub): [string, string][] {
  return [
    ["Valuation", s.status === "priced" && s.price ? kf(s.price) : s.status === "declined" ? "None" : "…"],
    ["Top cover", s.highest_cover_zar ? kf(s.highest_cover_zar) : "—"],
    ["Covers", String(s.cover_count || 0)],
  ];
}

export function matches(s: BoardSub, q: string): boolean {
  const t = q.trim().toLowerCase();
  if (!t) return true;
  return [cardTitle(s), s.derivative_name, s.reference, s.vin].some((v) => (v || "").toLowerCase().includes(t));
}

export function needLine(subs: BoardSub[]): string {
  const n = subs.filter((s) => boardStage(s) === "decide").length;
  return n ? `${n} vehicle${n > 1 ? "s" : ""} need${n > 1 ? "" : "s"} your answer` : "All outcomes recorded";
}

export type PhoneTab = "decide" | "await" | "closed";
export const phoneTabMatch = (s: BoardSub, t: PhoneTab) => {
  const st = boardStage(s);
  return t === "closed" ? st === "done" || st === "nodeal" : st === t;
};
