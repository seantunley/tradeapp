/** Covers received (04): which cover is picked, and Accept / Record no deal / Undo (README §6). */
import { useState } from "react";

import { useAuth } from "@/src/context/AuthContext";
import { rand } from "../format";
import { openCovers } from "../vehicle/model";
import { useOutcome } from "../vehicle/useOutcome";
import { useOutcomeSheet } from "../vehicle/useOutcomeSheet";
import { useCarCovers } from "./useCarCovers";


export function useCoversScreen(id: string | undefined, focus?: string) {
  const { user } = useAuth();
  const { sub, setSub, covers, reloadCovers, error, unavailable } = useCarCovers(id);
  const o = useOutcome(sub, setSub, covers, reloadCovers);
  const sheet = useOutcomeSheet(o);
  const open = openCovers(covers);
  // The dealer chooses the buyer: nobody is picked on arrival, and nobody takes the place of a pick that closed (#1499).
  const [pickId, setPick] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const pick = open.find((c) => c.id === pickId) ?? null;
  if (pickId && !pick) { setPick(null); setConfirm(false); }
  const deal = sub?.deal || {};
  const state: "open" | "done" | "nodeal" = deal.done === true ? "done" : deal.done === false ? "nodeal" : "open";
  const winner = covers.find((c) => c.id === deal.buyer?.cover_id) ?? null;
  const kind = deal.buyer?.kind;
  return {
    sub, covers, open, error, unavailable, reload: reloadCovers, pick, setPick, confirm, setConfirm, state, winner,
    focusedCover: focus && open.some(c => c.id === focus) ? focus : null,
    focusMissing: !!focus && !open.some(c => c.id === focus),
    saving: o.saving,
    canEdit: !!(user?.is_manager ?? user?.is_pricing_agent),
    doneTitle: `${winner ? "Cover accepted" : "Deal done"} · ${rand(deal.sale_price_zar)}`,
    doneWho: winner ? [winner.agent_name, winner.agent_dealership_name].filter(Boolean).join(" · ")
      : kind === "stock" ? "Kept for my stock" : "A dealer outside TradeApp",
    outcome: o, sheet,
    reason: deal.no_deal_reason || "Not specified",
    // The cover as shown, version included: re-priced or closed since, and the owner is asked to choose again (#443).
    accept: () => (pick ? o.record({ outcome: "done", buyer: pick.id, final: pick.price_zar, reason: null,
      version: pick.updated_at || pick.created_at || null }) : Promise.resolve(false)),
    undo: o.reopen,
  };
}

export type CoversScreen = ReturnType<typeof useCoversScreen>;
