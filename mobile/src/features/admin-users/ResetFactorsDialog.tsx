/** Resetting someone's two-factor (a lost phone or passkey), from a dealer's, a help desk user's or a regional manager's
 *  page. Not offered for an admin (#1611): it also signs them out, and acting on an admin takes two people. Mounted only
 *  while open. */
import React, { useState } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";
import { ActionDialog } from "../admin-shell/ActionDialog";

export function ResetFactorsDialog({ person, onClose, onDone }: {
  person: { id: string; name: string }; onClose: () => void; onDone?: () => void;
}) {
  const [asked] = useState(authGeneration); // the session the reset was asked under
  return <ActionDialog visible generation={asked} testPrefix="person-factors" title={"Reset two-factor for " + person.name + "?"}
    confirmLabel="Reset two-factor"
    message="Their passkeys and authenticator app are removed and they are signed out. They set up a new one straight after their next password sign-in."
    note="Needs your passkey or authenticator code from the last 10 minutes."
    run={async (generation) => {
      await apiFetch("/api/admin/users/" + encodeURIComponent(person.id) + "/mfa", { method: "DELETE", generation });
      if (generation === authGeneration()) { toast.success("Two-factor reset for " + person.name); onDone?.(); }
    }}
    onClose={onClose} />;
}
