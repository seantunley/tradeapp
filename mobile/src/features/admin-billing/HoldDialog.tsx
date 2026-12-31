/** The confirmation for putting a payer on hold or taking it off, from Overdue and holds and from Clients and payers. */
import React from "react";
import { toast } from "@/src/components/feedback/toast";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { send } from "./api";

export type HoldAsk = { payer: string; name: string; action: "suspend" | "reinstate" };

export function HoldDialog({ ask, onClose, onDone }: { ask: HoldAsk | null; onClose: () => void; onDone: () => Promise<unknown> }) {
  const suspend = ask?.action === "suspend";
  return (
    <ActionDialog visible={!!ask} testPrefix="billing-hold" onClose={onClose}
      title={suspend ? `Put ${ask?.name} on hold?` : `Reinstate ${ask?.name ?? ""}?`}
      confirmLabel={suspend ? "Put on hold" : "Reinstate"}
      message={suspend
        ? "Its dealerships can still sign in and see everything, but can't submit or change cars, order reports, give covers or download PDFs until it is reinstated. The client is told."
        : "Its dealerships can work as normal again. The client is told."}
      run={async () => {
        if (!ask) return;
        await send(`/payers/${encodeURIComponent(ask.payer)}/${ask.action}`, "POST");
        toast.success(suspend ? "Account put on hold" : "Account reinstated", ask.name);
        await onDone();
      }} />
  );
}
