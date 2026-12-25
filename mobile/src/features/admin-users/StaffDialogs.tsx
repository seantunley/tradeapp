/** The two protected changes on Users & permissions: adding an admin, and granting or removing the security operator
 *  permission. Both need a reason; ActionDialog asks for a passkey or authenticator code when the server does. */
import React, { useState } from "react";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { FormGrid, FullRow } from "@/src/features/admin-shell/AdminDialog";
import { Field } from "./Field";
import type { NewAdmin, StaffRow } from "./useAdminStaff";

const NOTE = "Needs a security operator who used a passkey or authenticator code in the last 10 minutes.";
const EMPTY: NewAdmin = { email: "", first_name: "", last_name: "", password: "", reason: "" };

export function AddAdminDialog({ visible, onClose, onAdd }: {
  visible: boolean; onClose: () => void; onAdd: (body: NewAdmin) => Promise<void>;
}) {
  const [form, setForm] = useState<NewAdmin>(EMPTY);
  const set = (k: keyof NewAdmin) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const ready = form.email.includes("@") && !!form.first_name.trim() && !!form.last_name.trim()
    && form.password.length >= 12 && !!form.reason.trim();
  const close = () => { setForm(EMPTY); onClose(); };
  return (
    <ActionDialog visible={visible} size="form" title="Add an admin" confirmLabel="Add admin" confirmDisabled={!ready}
      run={() => onAdd({ ...form, email: form.email.trim(), reason: form.reason.trim() })} onClose={close}
      testPrefix="staff-add" note={NOTE}
      message="The new admin signs in with this password and must set up a passkey or authenticator app before they can do anything.">
      <FormGrid>
        <Field label="First name" value={form.first_name} onChangeText={set("first_name")} testID="staff-add-first" />
        <Field label="Last name" value={form.last_name} onChangeText={set("last_name")} testID="staff-add-last" />
        <Field label="Email" value={form.email} onChangeText={set("email")} autoCapitalize="none" keyboardType="email-address"
          testID="staff-add-email" />
        <Field label="Temporary password" value={form.password} onChangeText={set("password")} secureTextEntry
          hint="At least 12 characters. Share it privately; they can change it after signing in." testID="staff-add-password" />
        <FullRow><Field label="Reason" value={form.reason} onChangeText={set("reason")} placeholder="Why this person needs admin access"
          testID="staff-add-reason" /></FullRow>
      </FormGrid>
    </ActionDialog>
  );
}

export function OperatorDialog({ target, onClose, onChange }: {
  target: StaffRow | null; onClose: () => void; onChange: (row: StaffRow, enabled: boolean, reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const granting = !target?.security_operator;
  const close = () => { setReason(""); onClose(); };
  return (
    <ActionDialog visible={!!target} testPrefix="staff-operator" note={NOTE} onClose={close}
      title={granting ? "Grant security operator" : "Remove security operator"}
      confirmLabel={granting ? "Grant" : "Remove"} confirmDisabled={!reason.trim()}
      run={() => (target ? onChange(target, granting, reason.trim()) : Promise.resolve())}
      message={granting
        ? `${target?.name} will be able to change AI settings, operations thresholds and take security actions.`
        : `${target?.name} will no longer be able to change AI settings, thresholds or take security actions.`}>
      <Field label="Reason" value={reason} onChangeText={setReason} placeholder="Recorded in the audit trail"
        testID="staff-operator-reason" />
    </ActionDialog>
  );
}
