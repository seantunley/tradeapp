import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, TextInput } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Ionicons } from "@expo/vector-icons";
import { webDesktopStyles } from "@/src/features/profile/styles";
import type { ProfileVM } from "@/src/features/profile/useProfile";
import { isManager, MANAGER_NOTE } from "@/src/redesign/profile/model";

/** Invoice details form as a centred card (desktop web). */
export function InvoiceDetailsCard({ view }: { view: ProfileVM }) {
  const {
    setInvoiceOpen,
    invoiceForm,
    setInvoiceForm,
    invoiceSaving,
    saveInvoiceDetails,
  } = view;
  const manages = isManager(view.user); // the server's rule: the bank details, address, email and notes are a manager's
  const locked = manages ? null : { opacity: 0.55 };
  return (
    <View style={webDesktopStyles.invoiceModalCard} testID="profile-invoice-modal-web">
              <View style={webDesktopStyles.invoiceModalHead}>
                <Ionicons name="document-text-outline" size={18} color="#F5F5F5" />
                <Text style={webDesktopStyles.invoiceModalTitle}>Company Invoice Details</Text>
                <TouchableOpacity
                  onPress={() => setInvoiceOpen(false)}
                  style={webDesktopStyles.invoiceModalCloseBtn}
                  testID="profile-invoice-close-web"
                 accessibilityRole="button" accessibilityLabel="Close">
                  <Ionicons name="close" size={22} color="#F5F5F5" />
                </TouchableOpacity>
              </View>
              <ScrollView
                contentContainerStyle={webDesktopStyles.invoiceModalBody}
                keyboardShouldPersistTaps="handled"
              >
                <Text style={webDesktopStyles.cardBody}>
                  These details appear on the un-branded PDF you can send to suppliers and customers. Leave any field blank to hide it.
                </Text>
                {manages ? null : <Text style={webDesktopStyles.cardBody}>{MANAGER_NOTE}</Text>}

                {/* BUSINESS ADDRESS */}
                <View style={webDesktopStyles.invoiceGroupBody}>
                  <Text style={webDesktopStyles.invoiceGroupLabel}>BUSINESS ADDRESS</Text>
                  <View style={webDesktopStyles.invoiceFieldFull}>
                    <Text style={webDesktopStyles.invoiceFieldLabel}>Business address</Text>
                    <TextInput
                      style={[webDesktopStyles.invoiceInput, webDesktopStyles.invoiceTextarea, locked]}
                      editable={manages}
                      value={invoiceForm.address || ""}
                      onChangeText={(v) => setInvoiceForm({ ...invoiceForm, address: v })}
                      placeholder="Street address, suburb, city, postcode"
                      placeholderTextColor="#6B6E74"
                      multiline
                    />
                  </View>
                </View>

                {/* CONTACT */}
                <View style={webDesktopStyles.invoiceGroupBody}>
                  <Text style={webDesktopStyles.invoiceGroupLabel}>CONTACT</Text>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Contact person</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.contact_person || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_person: v })}
                        placeholder="e.g. John Smith"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Email</Text>
                      <TextInput
                        style={[webDesktopStyles.invoiceInput, locked]}
                        editable={manages}
                        value={invoiceForm.contact_email || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_email: v })}
                        placeholder="name@company.co.za"
                        autoCapitalize="none"
                        keyboardType="email-address"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Phone</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.contact_phone || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, contact_phone: v })}
                        placeholder="+27 ..."
                        keyboardType="phone-pad"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Website</Text>
                      <TextInput
                        style={webDesktopStyles.invoiceInput}
                        value={invoiceForm.website || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, website: v })}
                        placeholder="www.example.co.za"
                        autoCapitalize="none"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                </View>

                {/* BANKING */}
                <View style={webDesktopStyles.invoiceGroupBody}>
                  <Text style={webDesktopStyles.invoiceGroupLabel}>BANKING</Text>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Bank name</Text>
                      <TextInput
                        style={[webDesktopStyles.invoiceInput, locked]}
                        editable={manages}
                        value={invoiceForm.bank_name || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_name: v })}
                        placeholder="e.g. FNB"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Account holder</Text>
                      <TextInput
                        style={[webDesktopStyles.invoiceInput, locked]}
                        editable={manages}
                        value={invoiceForm.bank_account_holder || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_holder: v })}
                        placeholder="Company (Pty) Ltd"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Account number</Text>
                      <TextInput
                        style={[webDesktopStyles.invoiceInput, locked]}
                        editable={manages}
                        value={invoiceForm.bank_account_no || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_no: v })}
                        placeholder="123456789"
                        keyboardType="number-pad"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Branch / universal code</Text>
                      <TextInput
                        style={[webDesktopStyles.invoiceInput, locked]}
                        editable={manages}
                        value={invoiceForm.bank_branch_code || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_branch_code: v })}
                        placeholder="250655"
                        keyboardType="number-pad"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                  <View style={webDesktopStyles.invoiceGroupTwoCol}>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>Account type</Text>
                      <TextInput
                        style={[webDesktopStyles.invoiceInput, locked]}
                        editable={manages}
                        value={invoiceForm.bank_account_type || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_account_type: v })}
                        placeholder="e.g. Business Cheque"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                    <View style={webDesktopStyles.invoiceFieldHalf}>
                      <Text style={webDesktopStyles.invoiceFieldLabel}>SWIFT / BIC</Text>
                      <TextInput
                        style={[webDesktopStyles.invoiceInput, locked]}
                        editable={manages}
                        value={invoiceForm.bank_swift || ""}
                        onChangeText={(v) => setInvoiceForm({ ...invoiceForm, bank_swift: v })}
                        placeholder="e.g. FIRNZAJJ"
                        autoCapitalize="characters"
                        placeholderTextColor="#6B6E74"
                      />
                    </View>
                  </View>
                </View>

                {/* NOTES */}
                <View style={webDesktopStyles.invoiceGroupBody}>
                  <Text style={webDesktopStyles.invoiceGroupLabel}>NOTES</Text>
                  <View style={webDesktopStyles.invoiceFieldFull}>
                    <Text style={webDesktopStyles.invoiceFieldLabel}>Invoice notes</Text>
                    <TextInput
                      style={[webDesktopStyles.invoiceInput, webDesktopStyles.invoiceTextarea, { minHeight: 90 }, locked]}
                      editable={manages}
                      value={invoiceForm.invoice_notes || ""}
                      onChangeText={(v) => setInvoiceForm({ ...invoiceForm, invoice_notes: v })}
                      placeholder="e.g. Payment terms: 30 days. Quote invoice number as reference."
                      placeholderTextColor="#6B6E74"
                      multiline
                    />
                  </View>
                </View>
              </ScrollView>
              <View style={webDesktopStyles.invoiceModalFoot}>
                <TouchableOpacity
                  style={[webDesktopStyles.primaryBtnWhite, invoiceSaving && { opacity: 0.6 }]}
                  onPress={saveInvoiceDetails}
                  disabled={invoiceSaving}
                  testID="profile-invoice-save-web"
                >
                  {invoiceSaving ? (
                    <TradeAppLoading size="small" color="#0D0F11" />
                  ) : (
                    <Text style={webDesktopStyles.primaryBtnWhiteText}>Save</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
  );
}
