/**
 * Which outcome dialog is open (Record a sale / Sell to, or No deal). It lives in useVehicleScreen, above the desktop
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
    /** Sell to one cover: the sale dialog with that cover chosen. */
    sell: (c: Cover) => { o.setDraft({ outcome: "done", buyer: c.id, final: null }); setWhich("sale"); },
    /** Record a sale: the highest open cover chosen, as before. */
    record: () => { o.setDraft({ outcome: "done", buyer: null, final: null, reason: null }); setWhich("sale"); },
    noDeal: () => { o.setDraft({ outcome: "nodeal", buyer: null, final: null, reason: null }); setWhich("nodeal"); },
  };
}

export type OutcomeSheetState = ReturnType<typeof useOutcomeSheet>;
