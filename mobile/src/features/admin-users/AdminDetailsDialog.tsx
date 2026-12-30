/** A name and mobile number (#1610): your own, opened from your name at the foot of the cockpit's menu, or another
 *  admin's, a help desk user's or a regional manager's (`target`), which needs a recent passkey or code. Your own mobile
 *  number is where the cockpit's test SMS goes. Mounted only while open, so it always starts from the account. */
import React, { useState } from "react";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { toast } from "@/src/components/feedback/toast";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { FormGrid, FullRow } from "@/src/features/admin-shell/AdminDialog";
import { Field } from "./Field";

export type Details = { first_name: string; last_name: string; phone: string };

export function AdminDetailsDialog({ target, onClose, onSaved }: {
  target?: Details & { id: string; name: string; me?: boolean }; onClose: () => void; onSaved?: (saved: Details) => void;
}) {
  const { user, refreshUser } = useAuth();
  const other = target && !target.me ? target : null;
  const from = target ?? user?.dealer_info;
  const [form, setForm] = useState<Details>({ first_name: from?.first_name ?? "", last_name: from?.last_name ?? "", phone: from?.phone ?? "" });
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  return (
    <ActionDialog visible size="form" title={other ? `Edit ${other.name}` : "My details"} confirmLabel="Save" testPrefix="admin-details"
      onClose={onClose} confirmDisabled={!form.first_name.trim() || !form.last_name.trim()}
      note={other ? "Needs a passkey or authenticator code used in the last 10 minutes." : undefined}
      run={async (generation) => {
        await apiFetch(other ? `/api/admin/staff/${other.id}` : "/api/auth/me", { method: "PATCH", body: JSON.stringify(form), generation });
        if (!other) await refreshUser();
        onSaved?.(form);
        toast.success("Details saved");
      }}>
      <FormGrid>
        <Field label="First name" value={form.first_name} onChangeText={set("first_name")} maxLength={80} testID="admin-details-first" />
        <Field label="Last name" value={form.last_name} onChangeText={set("last_name")} maxLength={80} testID="admin-details-last" />
        <FullRow><Field label="Mobile number" value={form.phone} onChangeText={set("phone")} keyboardType="phone-pad" maxLength={30}
          placeholder="082 555 0142" hint={other ? undefined : "Test SMS messages go to this number."} testID="admin-details-phone" /></FullRow>
      </FormGrid>
    </ActionDialog>
  );
}
