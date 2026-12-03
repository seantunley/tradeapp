/** My submissions (06): the board's cards and columns (prototype #1e / #1f), from /api/submissions/my. */
import { km, rand, randK } from "../format";
import { stageOf, titleOf, type Stage } from "../vehicle/model";

export type Row = Record<string, any>;

export const COLUMNS: { key: Stage; label: string; hint: string }[] = [
  { key: "await", label: "Awaiting valuation", hint: "TradeAPP is valuing" },
  { key: "decide", label: "Your call", hint: "Offers are in. Record what happened." },
  { key: "done", label: "Deal done", hint: "Sold to a dealer" },
  { key: "nodeal", label: "No deal", hint: "Closed without a trade" },
];
export const SHORT_STAGE: Record<Stage, string> = { await: "Valuing", decide: "Your call", done: "Done", nodeal: "No deal" };

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function soldTo(s: Row) {
  const b = s.deal?.buyer;
  if (b?.kind === "stock") return "Kept for my stock";
  if (b?.kind === "outside") return "A dealer outside TradeAPP";
  return (b?.cover_id && s.deal_buyer_name) || "a dealer";
}

export function card(s: Row) {
  const n = s.cover_count ?? 0;
  const stage = stageOf(s, n);
  const price = s.status === "priced" ? s.price : null;
  // A car still to decide shows the cover the quick sale would take (open: active and in date); a decided one shows
  // the highest it was offered (#236).
  const open = stage === "await" || stage === "decide";
  const best = open ? s.top_cover_zar : s.highest_cover_zar;
  const by = open ? s.top_cover_by : s.highest_cover_by;
  const line2 = stage === "await" ? (n ? `${plural(n, "cover")} in · TradeAPP valuing` : "TradeAPP valuing")
    : stage === "decide" ? `${price ? `Valuation ${rand(price)}` : "No valuation"} · ${plural(n, "cover")}`
      : stage === "done" ? `Sold to ${soldTo(s)}${s.deal?.sale_price_zar ? ` · ${rand(s.deal.sale_price_zar)}` : ""}`
        : s.deal?.no_deal_reason || "No deal";
  return {
    id: s.id as string, stage, raw: s,
    title: [s.year_registered ?? s.year, s.make_name, s.model_name].filter(Boolean).join(" "),
    deriv: s.derivative_name ?? "", ref: s.reference ?? "",
    meta: [s.derivative_name, s.mileage != null ? km(s.mileage) : null].filter(Boolean).join(" · "),
    best: best ? rand(best) : "—",
    bestKey: best ? `Top cover: ${by || "a dealer"}` : n && open ? "No open covers" : "No covers yet",
    valuation: price ? randK(price) : s.status === "declined" ? "None" : "…",
    topCover: best ? randK(best) : "—",
    covers: String(n),
    line2,
    thumbnail: s.thumbnail as string | null,
    search: [titleOf(s), s.reference, s.vin].join(" ").toLowerCase(),
  };
}

export type Card = ReturnType<typeof card>;

export const needLine = (cards: Card[]) => {
  const n = cards.filter((c) => c.stage === "decide").length;
  return n ? `${n} vehicle${n > 1 ? "s" : ""} need${n > 1 ? "" : "s"} your answer` : "All outcomes recorded";
};

/** The quick buttons. Deal done sells to the top cover still open (active and in date, from the server) at its price,
 * and says which price the dealer confirmed, so the server refuses it if that cover changed (#236). With no open
 * cover there is no quick sale: the dealer records it on the car. No deal takes no reason. */
export const quickBody = (s: Row, done: boolean) =>
  done
    ? (s.top_cover_id && s.top_cover_zar
      ? { done: true, sold: true, sale_price_zar: s.top_cover_zar,
        buyer: { kind: "cover", cover_id: s.top_cover_id, expected_price_zar: s.top_cover_zar, expected_version: s.top_cover_version ?? null } }
      : null)
    : { done: false, no_deal_reason: null };

/** What the dealer is asked to confirm before a quick outcome. */
export const quickQuestion = (s: Row, done: boolean) =>
  done ? `Sold to ${s.top_cover_by || "the top cover"} at ${rand(s.top_cover_zar)}?` : "Record no deal for this car?";
