import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Modal, ScrollView, TextInput, Platform, KeyboardAvoidingView } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { PopupModal } from "@/src/components/PopupModal";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import type { DealersVM } from "@/src/features/dealers/useDealers";
import { ADDRESS_LINES, PROVINCES } from "@/src/features/dealers/addressLines";

/** Form for creating a new dealership. */
export function CreateDealershipModal({ view }: { view: DealersVM }) {
  const {
    styles,
    setNewDealershipForm,
    setCreatingDealership,
    colors,
    creatingDealership,
    newDealershipForm,
    newDealershipError,
    newDealershipSubmitting,
    submitCreateDealership,
  } = view;
  return (
    <PopupModal
        visible={creatingDealership}
        transparent
        onRequestClose={() => setCreatingDealership(false)}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          keyboardVerticalOffset={0}
        >
          <View style={[styles.modalCard, Platform.OS === "web" && { borderColor: "#3E3E3E" }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>New Dealership</Text>
              <TouchableOpacity onPress={() => setCreatingDealership(false)} testID="new-dealership-close" accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <ScrollView
              contentContainerStyle={{ paddingBottom: spacing.lg }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.modalHint}>
                Create a new dealership record. You&apos;ll be prompted to add its first
                user immediately after.
              </Text>
              {[["Dealership Name", "name", "e.g. Hatfield Ford Bryanston"], ...ADDRESS_LINES.map(([key, label, hint]) => [label, key, hint])].map(([label, key, placeholder]) => (
                <View key={key} style={styles.modalField}>
                  <Text style={styles.modalLabel}>{label}</Text>
                  <TextInput
                    style={styles.modalInput}
                    value={(newDealershipForm as any)[key]}
                    onChangeText={(v) => setNewDealershipForm((f) => ({ ...f, [key]: v }))}
                    autoCapitalize={key === "postal_code" ? "none" : "words"}
                    keyboardType={key === "postal_code" ? "number-pad" : "default"}
                    placeholder={placeholder}
                    placeholderTextColor={colors.textDisabled}
                    testID={`new-dealership-${key}`}
                    returnKeyType="next"
                  />
                </View>
              ))}
              <View style={styles.modalField}>
                <Text style={styles.modalLabel}>Province</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }} accessibilityRole="radiogroup">
                  {PROVINCES.map((p) => {
                    const on = newDealershipForm.province === p;
                    return (
                      <TouchableOpacity key={p} testID={`new-dealership-province-${p}`} accessibilityRole="radio" accessibilityState={{ checked: on }}
                        onPress={() => setNewDealershipForm((f) => ({ ...f, province: on ? "" : p }))}
                        style={{ paddingVertical: 6, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1,
                          borderColor: on ? colors.primary : colors.border, backgroundColor: on ? colors.primary : "transparent" }}>
                        <Text style={{ fontSize: 12, fontWeight: "700", color: on ? colors.onPrimary : colors.textSecondary }}>{p}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
              {[
                ["Company Reg No (optional)", "company_reg_no", "e.g. 2020/123456/07"],
                ["VAT No (optional)", "vat_no", "e.g. 4520123456"],
                // Accounts contact — the person who will receive monthly
                // invoices, statements and deposit-request emails. Blank
                // is fine at create time; admin can edit later.
                ["Accounts Contact Name (optional)", "accounts_contact_name", "e.g. Jane Smith"],
                ["Accounts Contact Phone (optional)", "accounts_contact_phone", "e.g. +27 82 123 4567"],
                ["Accounts Contact Email (optional)", "accounts_contact_email", "accounts@hatfieldford.co.za"],
              ].map(([label, key, placeholder]) => (
                <View key={key} style={styles.modalField}>
                  <Text style={styles.modalLabel}>{label}</Text>
                  <TextInput
                    style={styles.modalInput}
                    value={(newDealershipForm as any)[key]}
                    onChangeText={(v) => setNewDealershipForm((f) => ({ ...f, [key]: v }))}
                    autoCapitalize={
                      key === "accounts_contact_name"
                        ? "words"
                        : key === "accounts_contact_email"
                          ? "none"
                          : "characters"
                    }
                    keyboardType={
                      key === "accounts_contact_email"
                        ? "email-address"
                        : key === "accounts_contact_phone"
                          ? "phone-pad"
                          : "default"
                    }
                    placeholder={placeholder}
                    placeholderTextColor={colors.textDisabled}
                    testID={`new-dealership-${key}`}
                    returnKeyType="next"
                  />
                </View>
              ))}
              {newDealershipError ? <Text style={styles.modalError}>{newDealershipError}</Text> : null}
              <View style={styles.modalActions}>
                <TouchableOpacity
                  style={[styles.modalBtn, styles.modalBtnGhost]}
                  onPress={() => setCreatingDealership(false)}
                  disabled={newDealershipSubmitting}
                >
                  <Text style={styles.modalBtnGhostText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  testID="new-dealership-submit"
                  style={[styles.modalBtn, styles.modalBtnPrimary]}
                  onPress={submitCreateDealership}
                  disabled={newDealershipSubmitting}
                >
                  {newDealershipSubmitting ? (
                    <TradeAppLoading color={colors.onPrimary} />
                  ) : (
                    <Text style={styles.modalBtnPrimaryText}>Create &amp; Add User</Text>
                  )}
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </PopupModal>
  );
}
