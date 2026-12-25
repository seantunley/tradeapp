import { useCallback, useState } from "react";
import { Text } from "react-native";
import { useFocusEffect } from "expo-router";
import { toast } from "@/src/components/feedback/toast";
import { AdminDialog, FormGrid, FullRow } from "@/src/features/admin-shell/AdminDialog";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { type Dealer } from "@/src/features/dealers/model";

// -----------------------------------------------------------------------------
// Edit dealer modal
// -----------------------------------------------------------------------------
export function EditDealerModal({
  dealer,
  onClose,
  onSaved,
}: {
  dealer: Dealer | null;
  onClose: () => void;
  onSaved: (fresh: Dealer) => void;
}) {
  const { c } = useAdminUi();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [email, setEmail] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [companyAddress, setCompanyAddress] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stepUp = useStepUp(); // the server asks only when the email they sign in with changes

  // Reset fields whenever a new dealer is opened.
  useFocusEffect(
    useCallback(() => {
      if (!dealer) return;
      setFirstName(dealer.dealer_info.first_name || "");
      setLastName(dealer.dealer_info.last_name || "");
      setPhone(dealer.dealer_info.phone || "");
      setJobTitle(dealer.dealer_info.job_title || "");
      setEmail(dealer.email || "");
      setCompanyName(dealer.company_info.company_name || "");
      setCompanyAddress(dealer.company_info.company_address || "");
      setError(null);
    }, [dealer])
  );

  const save = async () => {
    if (!dealer) return;
    setSaving(true);
    setError(null);
    try {
      const res = await stepUp.send(authGeneration(), (generation) => apiFetch(`/api/admin/dealers/${dealer.id}`, {
        method: "PATCH", generation,
        body: JSON.stringify({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          phone: phone.trim(),
          job_title: jobTitle.trim(),
          email: email.trim().toLowerCase(),
          company_name: companyName.trim(),
          company_address: companyAddress.trim(),
        }),
      }));
      if (!res) return; // cancelled: nothing was saved, and the form stays as it was typed
      onSaved(res.dealer);
      toast.success("Dealer saved", `${firstName.trim()} ${lastName.trim()}'s details are updated.`);
    } catch (e: any) {
      setError(e.message || "Could not save changes");
    } finally {
      setSaving(false);
    }
  };

  return (<>
    <AdminDialog visible={!!dealer} size="form" title="Edit details" description={dealer?.email} onClose={onClose} closeDisabled={saving}
      closeTestID="edit-dealer-close"
      footer={<>
        <Button label="Cancel" onPress={onClose} disabled={saving} />
        <Button testID="edit-dealer-save" variant="primary" label="Save" loading={saving} onPress={save} />
      </>}>
      <FormGrid>
        <Field label="First name" value={firstName} onChangeText={setFirstName} testID="edit-first-name" />
        <Field label="Last name" value={lastName} onChangeText={setLastName} testID="edit-last-name" />
        <Field label="Email (their sign-in)" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" testID="edit-email" />
        <Field label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" testID="edit-phone" />
        <Field label="Job title" value={jobTitle} onChangeText={setJobTitle} testID="edit-job-title" placeholder="e.g. Sales Manager" />
        <Field label="Company name" value={companyName} onChangeText={setCompanyName} testID="edit-company-name" />
        <FullRow><Field label="Company address" value={companyAddress} onChangeText={setCompanyAddress} testID="edit-company-address" multiline /></FullRow>
      </FormGrid>
      {error ? <Text accessibilityRole="alert" style={{ color: c.danger, fontSize: 13 }}>{error}</Text> : null}
    </AdminDialog>
    {stepUp.prompt}
  </>);
}
