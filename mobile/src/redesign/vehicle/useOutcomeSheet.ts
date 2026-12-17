/**
 * Which outcome dialog is open (Deal done, or No deal). It lives in useVehicleScreen, above the desktop
 * and phone layouts (review on #506): a resize that swaps the layout keeps the dialog open, and the draft (buyer,
 * agreed price, reason) and any save in flight stay in useOutcome, so nothing is lost or sent twice.
 */
import { useState } from "react";

import type { Cover } from "./model";
import type { Outcome } from "./useOutcome";

export type SheetKind = "sale" | "nodeal" | null;

export function useOutcomeSheet(o: Outcome) {
  const [which, setWhich] = useState<SheetKind>(null);
  return {
    which,
    close: () => setWhich(null),
    /** Deal done: the dialog opens with nobody chosen; the owner picks who covered it (owner, 9 Dec 2026). */
    record: () => { o.setDraft({ outcome: "done", buyer: null, final: null, reason: null }); setWhich("sale"); },
    reviewBuyer: (amount: number, revision?: string, reason?: string) => {
      o.setDraft({ outcome: "done", buyer: "outside", final: amount, reason: null });
      o.reviewEvidence(revision, reason);
      setWhich("sale");
    },
    recordCover: (cover: Cover) => {
      o.setDraft({
        outcome: "done", buyer: cover.id, final: null, reason: null, version: cover.updated_at || cover.created_at || null,
      });
      setWhich("sale");
    },
    noDeal: () => { o.setDraft({ outcome: "nodeal", buyer: null, final: null, reason: null }); setWhich("nodeal"); },
  };
}

export type OutcomeSheetState = ReturnType<typeof useOutcomeSheet>;
