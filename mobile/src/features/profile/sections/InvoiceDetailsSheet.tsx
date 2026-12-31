import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, TextInput } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Ionicons } from "@expo/vector-icons";
import type { ProfileVM } from "@/src/features/profile/useProfile";
import { isManager, MANAGER_NOTE } from "@/src/redesign/profile/model";

/** Invoice details form as a bottom sheet (phone). */
export function InvoiceDetailsSheet({ view }: { view: ProfileVM }) {
  const {
    styles,
    colors,
    setInvoiceOpen,
    invoiceForm,
    setInvoiceForm,
    invoiceSaving,
    saveInvoiceDetails,
  } = view;
  const manages = isManager(view.user); // the server's rule: the bank details, address, email and notes are a manager's
  const locked = manages ? null : { opacity: 0.55 };
  return (
    <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Company Invoice Details</Text>
              <TouchableOpacity
                onPress={() => setInvoiceOpen(false)}
                style={styles.modalClose}
                testID="profile-invoice-close"
               accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.text} />
              </TouchableOpacity>
            </View>
            <ScrollView
              contentContainerStyle={{ paddingBottom: 24 }}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={styles.modalHelper}>
                These details appear on the un-branded PDF you can send to
                suppliers and customers. Leave any field blank to hide it.
              </Text>
              {manages ? null : <Text style={styles.modalHelper}>{MANAGER_NOTE}</Text>}

              <Text style={styles.modalGroupTitle}>Business address</Text>
              <TextInput
                style={[styles.modalInput, { minHeight: 68 }, locked]}
                editable={manages}
                value={invoiceForm.address || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, address: v })}
                placeholder="Street address, suburb, city, postcode"
                placeholderTextColor={colors.textSecondary}
                multiline
              />

              <Text style={styles.modalGroupTitle}>Contact</Text>
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.contact_person || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_person: v })}
                placeholder="Contact person (e.g. John Smith)"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={[styles.modalInput, locked]}
                editable={manages}
                value={invoiceForm.contact_email || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_email: v })}
                placeholder="Email"
                autoCapitalize="none"
                keyboardType="email-address"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.contact_phone || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_phone: v })}
                placeholder="Phone"
                keyboardType="phone-pad"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={styles.modalInput}
                value={invoiceForm.website || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, website: v })}
                placeholder="Website (e.g. www.example.co.za)"
                autoCapitalize="none"
                placeholderTextColor={colors.textSecondary}
              />

              <Text style={styles.modalGroupTitle}>Banking</Text>
              <TextInput
                style={[styles.modalInput, locked]}
                editable={manages}
                value={invoiceForm.bank_name || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_name: v })}
                placeholder="Bank name"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={[styles.modalInput, locked]}
                editable={manages}
                value={invoiceForm.bank_account_holder || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_holder: v })}
                placeholder="Account holder"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={[styles.modalInput, locked]}
                editable={manages}
                value={invoiceForm.bank_account_no || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_no: v })}
                placeholder="Account number"
                keyboardType="number-pad"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={[styles.modalInput, locked]}
                editable={manages}
                value={invoiceForm.bank_branch_code || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_branch_code: v })}
                placeholder="Branch / universal code"
                keyboardType="number-pad"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={[styles.modalInput, locked]}
                editable={manages}
                value={invoiceForm.bank_account_type || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_type: v })}
                placeholder="Account type (e.g. Business Cheque)"
                placeholderTextColor={colors.textSecondary}
              />
              <TextInput
                style={[styles.modalInput, locked]}
                editable={manages}
                value={invoiceForm.bank_swift || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_swift: v })}
                placeholder="SWIFT / BIC (for international)"
                autoCapitalize="characters"
                placeholderTextColor={colors.textSecondary}
              />

              <Text style={styles.modalGroupTitle}>Notes</Text>
              <TextInput
                style={[styles.modalInput, { minHeight: 90 }, locked]}
                editable={manages}
                value={invoiceForm.invoice_notes || ""}
                onChangeText={(v) => setInvoiceForm({ ...invoiceForm, invoice_notes: v })}
                placeholder="e.g. Payment terms: 30 days. Quote invoice number as reference."
                placeholderTextColor={colors.textSecondary}
                multiline
              />

              <TouchableOpacity
                style={[styles.modalPrimaryBtn, invoiceSaving && { opacity: 0.6 }]}
                onPress={saveInvoiceDetails}
                disabled={invoiceSaving}
                testID="profile-invoice-save"
              >
                {invoiceSaving ? (
                  <TradeAppLoading size="small" color={colors.onPrimary} />
                ) : (
                  <Text style={styles.modalPrimaryBtnText}>Save</Text>
                )}
              </TouchableOpacity>
            </ScrollView>
          </View>
  );
}
