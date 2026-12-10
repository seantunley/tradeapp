/** Covers received (04): which cover is picked, and Accept / Decline all / Undo (README §6). */
import { useState } from "react";

import { useAuth } from "@/src/context/AuthContext";
import { rand } from "../format";
import { openCovers } from "../vehicle/model";
import { useOutcome } from "../vehicle/useOutcome";
import { useCarCovers } from "./useCarCovers";

/** Decline all records no deal with this reason (as in the prototype). */
const DECLINE_ALL = "Covers too low";

export function useCoversScreen(id: string | undefined, focus?: string) {
  const { user } = useAuth();
  const { sub, setSub, covers, reloadCovers, error, unavailable } = useCarCovers(id);
  const o = useOutcome(sub, setSub, covers, reloadCovers);
  const open = openCovers(covers);
  const [pickId, setPick] = useState<string | null>(focus ?? null);
  const pick = open.find((c) => c.id === pickId) ?? open[0] ?? null;
  const deal = sub?.deal || {};
  const state: "open" | "done" | "nodeal" = deal.done === true ? "done" : deal.done === false ? "nodeal" : "open";
  const winner = covers.find((c) => c.id === deal.buyer?.cover_id) ?? null;
  const kind = deal.buyer?.kind;
  return {
    sub, covers, open, error, unavailable, reload: reloadCovers, pick, setPick, state, winner,
    focusedCover: focus && open.some(c => c.id === focus) ? focus : null,
    focusMissing: !!focus && !open.some(c => c.id === focus),
    saving: o.saving,
    canEdit: !!(user?.is_manager ?? user?.is_pricing_agent),
    doneTitle: `${winner ? "Cover accepted" : "Deal done"} · ${rand(deal.sale_price_zar)}`,
    doneWho: winner ? [winner.agent_name, winner.agent_dealership_name].filter(Boolean).join(" · ")
      : kind === "stock" ? "Kept for my stock" : "A dealer outside TradeAPP",
    declinedAll: deal.no_deal_reason === DECLINE_ALL,
    reason: deal.no_deal_reason || "Not specified",
    // The cover as shown, version included: re-priced or closed since, and the owner is asked to choose again (#443).
    accept: () => (pick ? o.record({ outcome: "done", buyer: pick.id, final: pick.price_zar, reason: null,
      version: pick.updated_at || pick.created_at || null }) : Promise.resolve(false)),
    declineAll: () => o.record({ outcome: "nodeal", buyer: null, final: null, reason: DECLINE_ALL }),
    undo: o.reopen,
  };
}

export type CoversScreen = ReturnType<typeof useCoversScreen>;
