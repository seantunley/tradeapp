/** The signed-in admin's own name and mobile number, opened from their name at the foot of the cockpit's menu. The
 *  mobile number is where the cockpit's test SMS goes. Mounted only while open, so it always starts from the account. */
import React, { useState } from "react";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { toast } from "@/src/components/feedback/toast";
import { Field } from "@/src/features/admin-users/Field";
import { ActionDialog } from "./ActionDialog";
import { FormGrid, FullRow } from "./AdminDialog";

export function MyDetailsDialog({ onClose }: { onClose: () => void }) {
  const { user, refreshUser } = useAuth();
  const [form, setForm] = useState({
    first_name: user?.dealer_info?.first_name ?? "",
    last_name: user?.dealer_info?.last_name ?? "",
    phone: user?.dealer_info?.phone ?? "",
  });
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  return (
    <ActionDialog visible size="form" title="My details" confirmLabel="Save" testPrefix="my-details" onClose={onClose}
      confirmDisabled={!form.first_name.trim() || !form.last_name.trim()}
      run={async (generation) => {
        await apiFetch("/api/auth/me", { method: "PATCH", body: JSON.stringify(form), generation });
        await refreshUser();
        toast.success("Details saved");
      }}>
      <FormGrid>
        <Field label="First name" value={form.first_name} onChangeText={set("first_name")} maxLength={80} testID="my-details-first" />
        <Field label="Last name" value={form.last_name} onChangeText={set("last_name")} maxLength={80} testID="my-details-last" />
        <FullRow><Field label="Mobile number" value={form.phone} onChangeText={set("phone")} keyboardType="phone-pad" maxLength={30}
          placeholder="082 555 0142" hint="Test SMS messages go to this number." testID="my-details-phone" /></FullRow>
      </FormGrid>
    </ActionDialog>
  );
}
