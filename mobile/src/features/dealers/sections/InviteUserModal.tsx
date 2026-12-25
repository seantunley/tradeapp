import { Text } from "react-native";
import { AdminDialog, FormGrid } from "@/src/features/admin-shell/AdminDialog";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import type { DealersVM } from "@/src/features/dealers/useDealers";

const FIELDS: [label: string, key: string, more: object][] = [
  ["First name", "first_name", { autoCapitalize: "words" }],
  ["Last name", "last_name", { autoCapitalize: "words" }],
  ["Email (their sign-in)", "email", { autoCapitalize: "none", keyboardType: "email-address" }],
  ["Phone", "phone", { keyboardType: "phone-pad" }],
  ["Password", "password", { secureTextEntry: true, placeholder: "At least 12 characters" }],
  ["Job title (optional)", "job_title", { autoCapitalize: "words" }],
  ["SA ID number (optional)", "sa_id_number", { keyboardType: "number-pad", maxLength: 13, placeholder: "13 digits" }],
  ["Referral code (optional)", "referred_by_code", { autoCapitalize: "characters", maxLength: 6, placeholder: "e.g. A7X9K2" }],
];

/** Form for inviting a user to a dealership. */
export function InviteUserModal({ view }: { view: DealersVM }) {
  const { setInvitingDealership, invitingDealership, inviteForm, setInviteForm, inviteError, inviteSubmitting, submitInvite, inviteStepUp } = view;
  const { c } = useAdminUi();
  // Not while it is being saved: the answer would close the next dealership's form.
  const close = () => { if (!inviteSubmitting) setInvitingDealership(null); };
  return (<>
    <AdminDialog visible={!!invitingDealership} size="form" title={`Add a person to ${invitingDealership?.name ?? ""}`} onClose={close}
      closeDisabled={inviteSubmitting} description="They share this dealership's submissions."
      footer={<>
        <Button testID="invite-cancel" label="Cancel" onPress={close} disabled={inviteSubmitting} />
        <Button testID="invite-submit" variant="primary" label="Add person" loading={inviteSubmitting} onPress={() => { void submitInvite(); }} />
      </>}>
      <FormGrid>
        {FIELDS.map(([label, key, more]) => (
          <Field key={key} label={label} testID={`invite-${key}`} value={(inviteForm as any)[key]} returnKeyType="next"
            onChangeText={(v) => setInviteForm((f) => ({ ...f, [key]: v }))} {...more} />
        ))}
      </FormGrid>
      {inviteError ? <Text accessibilityRole="alert" style={{ color: c.danger, fontSize: 13 }}>{inviteError}</Text> : null}
    </AdminDialog>
    {inviteStepUp}
  </>);
}
