import { Text, View } from "react-native";
import { AdminDialog, FormGrid, FormHeading, FullRow } from "@/src/features/admin-shell/AdminDialog";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import type { DealersVM } from "@/src/features/dealers/useDealers";
import { ADDRESS_LINES } from "@/src/features/dealers/addressLines";
import { ProvincePicker } from "./ProvincePicker";

/** Form for creating a new dealership. */
export function CreateDealershipModal({ view }: { view: DealersVM }) {
  const {
    setNewDealershipForm,
    setCreatingDealership,
    creatingDealership,
    newDealershipForm,
    newDealershipError,
    newDealershipSubmitting,
    submitCreateDealership,
  } = view;
  const { c } = useAdminUi();
  const close = () => setCreatingDealership(false);
  const field = (label: string, key: string, placeholder: string, more: object = {}) => (
    <Field key={key} label={label} testID={`new-dealership-${key}`} value={(newDealershipForm as any)[key]} placeholder={placeholder}
      onChangeText={(v) => setNewDealershipForm((f) => ({ ...f, [key]: v }))} autoCapitalize="words" returnKeyType="next" {...more} />
  );
  return (
    <AdminDialog visible={creatingDealership} size="form" title="New dealership" onClose={close} closeTestID="new-dealership-close"
      description="Create the dealership's record. You add its first person straight after."
      footer={<>
        <Button label="Cancel" onPress={close} disabled={newDealershipSubmitting} />
        <Button testID="new-dealership-submit" variant="primary" label="Create and add a person" loading={newDealershipSubmitting}
          onPress={submitCreateDealership} />
      </>}>
      <FormGrid>
        <FullRow>{field("Dealership name", "name", "e.g. Hatfield Ford Bryanston")}</FullRow>
        {ADDRESS_LINES.map(([key, label, hint]) => field(label, key, hint, key === "postal_code" ? { autoCapitalize: "none", keyboardType: "number-pad" } : {}))}
        <FullRow>
          <ProvincePicker value={newDealershipForm.province} testID="new-dealership-province"
            onChange={(province) => setNewDealershipForm((f) => ({ ...f, province }))} />
        </FullRow>
        {field("Company registration number (optional)", "company_reg_no", "e.g. 2020/123456/07", { autoCapitalize: "characters" })}
        {field("VAT number (optional)", "vat_no", "e.g. 4520123456", { autoCapitalize: "characters" })}
        <FullRow>
          <View style={{ gap: 2 }}>
            <FormHeading>Accounts contact (optional)</FormHeading>
            <Text style={{ color: c.textSecondary, fontSize: 13 }}>The person who receives invoices and statements.</Text>
          </View>
        </FullRow>
        {field("Name", "accounts_contact_name", "e.g. Jane Smith")}
        {field("Phone", "accounts_contact_phone", "e.g. +27 82 123 4567", { keyboardType: "phone-pad" })}
        <FullRow>{field("Email", "accounts_contact_email", "accounts@hatfieldford.co.za", { autoCapitalize: "none", keyboardType: "email-address" })}</FullRow>
      </FormGrid>
      {newDealershipError ? <Text accessibilityRole="alert" style={{ color: c.danger, fontSize: 13 }}>{newDealershipError}</Text> : null}
    </AdminDialog>
  );
}
