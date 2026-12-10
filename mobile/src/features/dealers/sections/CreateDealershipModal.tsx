import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Modal, ScrollView, TextInput, Platform, KeyboardAvoidingView } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { PopupModal } from "@/src/components/PopupModal";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import type { DealersVM } from "@/src/features/dealers/useDealers";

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
              {[
                ["Dealership Name", "name", "e.g. Hatfield Ford Bryanston"],
                ["Address (optional)", "address", "e.g. 123 Main Rd, Bryanston"],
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
                      key === "name" || key === "address" || key === "accounts_contact_name"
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
