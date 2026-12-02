/** The AI page's confirmation for every change: the shared cockpit ActionDialog (step-up and retry included). */
import React from "react";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import type { ConfirmAsk } from "./useAiSettings";

export function ConfirmDialog({ ask, onClose }: { ask: ConfirmAsk | null; onClose: () => void }) {
  return (
    <ActionDialog visible={!!ask} title={ask?.title} message={ask?.message} confirmLabel={ask?.confirmLabel || "Confirm"}
      run={() => (ask ? ask.run() : Promise.resolve())} onClose={onClose} testPrefix="ai"
      note="AI changes need a security operator who used a passkey or authenticator code in the last 10 minutes." />
  );
}
