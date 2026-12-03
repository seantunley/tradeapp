/** The outcome draft shared by the desktop rail (1a) and the phone sheet (1d), and its save. */
import { useState } from "react";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import {
  buyerOptions, canSave, chosenBuyer, EMPTY_DRAFT, finalPrice, saveLabel, toPatch, type Draft,
} from "@/src/features/vehicle/trade/tradeModel";

export type SheetStep = "outcome" | "buyer" | "price" | "reason";

export function useTradeOutcome(view: VehicleDetailView) {
  const { sub, coverOffers, setSub, setDealDoneOptimistic, effectiveDealDone, canEditDealerOffer } = view;
  const [draft, setDraftState] = useState<Draft>(EMPTY_DRAFT);
  const [reopened, setReopened] = useState(false);
  const [saving, setSaving] = useState(false);
  const [step, setStep] = useState<SheetStep>("outcome");
  const [sheetOpen, setSheetOpen] = useState(false);

  const options = buyerOptions(coverOffers);
  const chosen = chosenBuyer(draft, options);
  const final = finalPrice(draft, chosen);
  const committed = (effectiveDealDone === true || effectiveDealDone === false) && !reopened;
  const setDraft = (p: Partial<Draft>) => setDraftState((d) => ({ ...d, ...p }));

  const save = async () => {
    if (!canSave(draft, final) || !sub) return;
    const done = draft.outcome === "done";
    setSaving(true);
    setDealDoneOptimistic(done); // the board, counters and this screen move at once (README: optimistic outcomes)
    try {
      const data = await apiFetch(`/api/submissions/${sub.id}/deal`, {
        method: "PATCH", body: JSON.stringify(toPatch(draft, chosen, final)),
      });
      setSub((prev) => (prev ? { ...prev, deal: data.deal, deal_profit: data.profit } : prev));
      setDraftState(EMPTY_DRAFT);
      setReopened(false);
      setSheetOpen(false);
      setStep("outcome");
    } catch (e) {
      toast.error("Couldn't save the outcome", e);
    } finally {
      setDealDoneOptimistic(undefined);
      setSaving(false);
    }
  };

  return {
    draft, setDraft, options, chosen, final, committed, saving,
    canRecord: !!canEditDealerOffer, // the backend lets managers on the owning dealership record outcomes
    cantSave: !canSave(draft, final) || saving,
    saveLabel: saveLabel(draft, chosen),
    save,
    reopen: () => { setReopened(true); setDraftState(EMPTY_DRAFT); },
    sheet: { open: sheetOpen, step, setStep, show: () => { setStep("outcome"); setSheetOpen(true); },
      close: () => { setSheetOpen(false); setStep("outcome"); setDraftState(EMPTY_DRAFT); } },
  };
}

export type TradeOutcome = ReturnType<typeof useTradeOutcome>;
